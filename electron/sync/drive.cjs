// Every Google Drive call sync makes, behind one small async interface
// (design 3.3 and chapter 10). `createGoogleDrive` talks to Drive v3 over
// fetch, only inside the hidden app data folder. `createFakeDrive` keeps the
// same files in a local folder so engine tests (and two- or three-device e2e
// runs) can share one "Drive", and it can misbehave on purpose: late listing,
// transient errors, an invalid change token, a corrupted upload.
//
// A file, as both implementations return it:
//   { id, name, size: number, modifiedTime: ISO string, md5Checksum }

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { writeFileAtomic } = require("../atomicWrite.cjs");

const GOOGLE_API_BASE = "https://www.googleapis.com";
const FILE_FIELDS = "id,name,size,createdTime,modifiedTime,md5Checksum";
const RESUMABLE_THRESHOLD = 5 * 1024 * 1024;
// Resumable chunks must be multiples of 256 KiB.
const CHUNK_SIZE = 8 * 1024 * 1024;
const RETRY_DELAYS_MS = Object.freeze([1000, 2000, 4000, 8000, 16000]);
const RATE_LIMIT_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);
const QUOTA_REASONS = new Set(["storageQuotaExceeded", "quotaExceeded"]);

class DriveError extends Error {
  constructor(message, { status = 0, reason = "", cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = "DriveError";
    this.status = status;
    this.reason = reason;
  }
}

class DriveNetworkError extends DriveError {
  constructor(message = "Could not reach Google Drive", options) {
    super(message, { reason: "network", ...options });
    this.name = "DriveNetworkError";
  }
}

class DriveAuthError extends DriveError {
  constructor(message = "Google sign-in is needed again", options) {
    super(message, { status: 401, ...options });
    this.name = "DriveAuthError";
  }
}

class DriveQuotaError extends DriveError {
  constructor(message = "Google Drive storage is full", options) {
    super(message, { status: 403, reason: "storageQuotaExceeded", ...options });
    this.name = "DriveQuotaError";
  }
}

class DriveNotFoundError extends DriveError {
  constructor(id) {
    super(`Drive file ${id} was not found`, { status: 404, reason: "notFound" });
    this.name = "DriveNotFoundError";
    this.fileId = id;
  }
}

class DriveConflictError extends DriveError {
  constructor(id) {
    super(`Drive file ${id} already exists with other content`, { status: 409, reason: "fileIdInUse" });
    this.name = "DriveConflictError";
    this.fileId = id;
  }
}

class DriveChecksumError extends DriveError {
  constructor(file, expectedMd5) {
    super(`Drive stored ${file.id} with MD5 ${file.md5Checksum}, expected ${expectedMd5}`, {
      reason: "md5Mismatch",
    });
    this.name = "DriveChecksumError";
    this.file = file;
    this.expectedMd5 = expectedMd5;
  }
}

class InvalidPageTokenError extends DriveError {
  constructor(pageToken) {
    super(`Drive change token ${pageToken} is no longer valid`, { status: 400, reason: "invalidPageToken" });
    this.name = "InvalidPageTokenError";
    this.pageToken = pageToken;
  }
}

function isRetryableStatus(status, reason = "") {
  return status === 429 || (status >= 500 && status <= 599) || (status === 403 && RATE_LIMIT_REASONS.has(reason));
}

// True for errors worth trying again on a later sync round.
function isRetryable(error) {
  if (!(error instanceof DriveError)) {
    return false;
  }
  return error.status === 0 ? error.reason === "network" : isRetryableStatus(error.status, error.reason);
}

function md5Hex(data) {
  return crypto.createHash("md5").update(data).digest("hex");
}

function verifyUpload(file, data) {
  const expected = md5Hex(data);
  if (file.md5Checksum !== expected) {
    throw new DriveChecksumError(file, expected);
  }
  return file;
}

function normalizeFile(raw) {
  return {
    id: raw.id,
    name: raw.name,
    size: Number(raw.size ?? 0),
    createdTime: raw.createdTime,
    modifiedTime: raw.modifiedTime,
    md5Checksum: raw.md5Checksum,
  };
}

function defaultSleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

// ---------------------------------------------------------------------------
// Google Drive v3

function createGoogleDrive({
  getAccessToken,
  fetch: fetchImpl = globalThis.fetch,
  baseUrl = GOOGLE_API_BASE,
  sleep = defaultSleep,
  retryDelaysMs = RETRY_DELAYS_MS,
  resumableThreshold = RESUMABLE_THRESHOLD,
  chunkSize = CHUNK_SIZE,
} = {}) {
  if (typeof getAccessToken !== "function" || typeof fetchImpl !== "function") {
    throw new TypeError("createGoogleDrive needs getAccessToken and fetch");
  }

  function backoff(attempt, response) {
    const retryAfter = Number(response?.headers?.get("retry-after"));
    const base = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : retryDelaysMs[attempt];
    // Up to 25% jitter so devices that failed together do not retry together.
    return Math.round(base * (1 + Math.random() * 0.25));
  }

  async function readError(response) {
    let reason = "";
    let message = `Drive request failed with ${response.status}`;
    try {
      const body = await response.json();
      reason = body?.error?.errors?.[0]?.reason || body?.error?.status || "";
      message = body?.error?.message || message;
    } catch {
      // Not JSON; the status is enough.
    }
    return { status: response.status, reason, message };
  }

  function errorFor({ status, reason, message }) {
    if (status === 401) {
      return new DriveAuthError(message, { reason });
    }
    if (status === 403 && QUOTA_REASONS.has(reason)) {
      return new DriveQuotaError(message, { reason });
    }
    return new DriveError(message, { status, reason });
  }

  async function send(method, url, { headers = {}, body, forceRefresh = false } = {}) {
    const token = await getAccessToken({ forceRefresh });
    try {
      return await fetchImpl(url, { method, headers: { ...headers, authorization: `Bearer ${token}` }, body });
    } catch (cause) {
      throw new DriveNetworkError(`Could not reach Google Drive: ${cause?.message || cause}`, { cause });
    }
  }

  // One Drive call with retries: a 401 gets one forced token refresh, rate
  // limits, 5xx and network failures back off and try again. Statuses listed
  // in `allow` come back to the caller instead of failing.
  async function request(method, url, { headers, body, allow = [] } = {}) {
    let refreshed = false;
    for (let attempt = 0; ; attempt += 1) {
      let response;
      try {
        response = await send(method, url, { headers, body, forceRefresh: refreshed });
      } catch (error) {
        if (error.reason === "network" && attempt < retryDelaysMs.length) {
          await sleep(backoff(attempt));
          continue;
        }
        throw error;
      }
      if (response.ok || allow.includes(response.status)) {
        return response;
      }
      const failure = await readError(response);
      if (failure.status === 401 && !refreshed) {
        refreshed = true;
        attempt -= 1;
        continue;
      }
      if (isRetryableStatus(failure.status, failure.reason) && attempt < retryDelaysMs.length) {
        await sleep(backoff(attempt, response));
        continue;
      }
      throw errorFor(failure);
    }
  }

  const api = (pathname, query = {}) => {
    const url = new URL(pathname, baseUrl);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null) {
        url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  };

  async function json(method, url, options) {
    const response = await request(method, url, options);
    return response.json();
  }

  async function about() {
    const body = await json(
      "GET",
      api("/drive/v3/about", { fields: "user(permissionId,emailAddress,displayName,photoLink),storageQuota(usage,limit)" }),
    );
    return {
      accountId: body.user.permissionId,
      email: body.user.emailAddress,
      // The account's name and picture, for the profile button in the sidebar.
      name: body.user.displayName ?? null,
      photo: body.user.photoLink ?? null,
      quota: {
        usage: Number(body.storageQuota?.usage ?? 0),
        // An unlimited account has no limit.
        limit: body.storageQuota?.limit === undefined ? null : Number(body.storageQuota.limit),
      },
    };
  }

  async function generateIds(count) {
    const ids = [];
    while (ids.length < count) {
      const batch = Math.min(1000, count - ids.length);
      const body = await json(
        "GET",
        api("/drive/v3/files/generateIds", { count: batch, space: "appDataFolder", type: "files" }),
      );
      ids.push(...body.ids);
    }
    return ids;
  }

  async function list({ pageToken } = {}) {
    const body = await json(
      "GET",
      api("/drive/v3/files", {
        spaces: "appDataFolder",
        pageSize: 1000,
        pageToken,
        fields: `nextPageToken,files(${FILE_FIELDS})`,
      }),
    );
    return { files: (body.files || []).map(normalizeFile), nextPageToken: body.nextPageToken || null };
  }

  async function get(id) {
    const response = await request("GET", api(`/drive/v3/files/${encodeURIComponent(id)}`, { alt: "media" }), {
      allow: [404],
    });
    if (response.status === 404) {
      throw new DriveNotFoundError(id);
    }
    return Buffer.from(await response.arrayBuffer());
  }

  async function metadata(id) {
    const response = await request("GET", api(`/drive/v3/files/${encodeURIComponent(id)}`, { fields: FILE_FIELDS }), {
      allow: [404],
    });
    if (response.status === 404) {
      throw new DriveNotFoundError(id);
    }
    return normalizeFile(await response.json());
  }

  async function multipart(method, url, meta, data) {
    const boundary = `notepane-${crypto.randomBytes(12).toString("hex")}`;
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
          `--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`,
      ),
      data,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    return request(method, url, {
      headers: { "content-type": `multipart/related; boundary=${boundary}` },
      body,
      allow: [404, 409],
    });
  }

  function parseRangeEnd(response) {
    const match = /bytes=0-(\d+)/.exec(response.headers.get("range") || "");
    return match ? Number(match[1]) + 1 : 0;
  }

  // Sends the bytes of an open resumable session. A failed chunk asks the
  // session how much arrived and continues from there.
  async function uploadSession(sessionUrl, data) {
    const total = data.length;
    let offset = 0;
    let failures = 0;
    for (;;) {
      const end = Math.min(offset + chunkSize, total);
      let response;
      try {
        response = await send("PUT", sessionUrl, {
          headers: { "content-range": total === 0 ? "bytes */0" : `bytes ${offset}-${end - 1}/${total}` },
          body: data.subarray(offset, end),
        });
      } catch (error) {
        response = null;
        if (failures >= retryDelaysMs.length) {
          throw error;
        }
      }
      if (response && (response.status === 200 || response.status === 201)) {
        return response;
      }
      if (response && response.status === 308) {
        offset = parseRangeEnd(response);
        failures = 0;
        continue;
      }
      if (response && response.status === 404) {
        return response; // the session expired; the caller starts over
      }
      if (response) {
        const failure = await readError(response);
        if (!isRetryableStatus(failure.status, failure.reason) || failures >= retryDelaysMs.length) {
          throw errorFor(failure);
        }
      }
      await sleep(backoff(failures, response));
      failures += 1;
      const status = await send("PUT", sessionUrl, { headers: { "content-range": `bytes */${total}` } }).catch(
        () => null,
      );
      if (status && (status.status === 200 || status.status === 201)) {
        return status;
      }
      if (status && status.status === 308) {
        offset = parseRangeEnd(status);
      } else if (status && status.status === 404) {
        return status;
      }
    }
  }

  async function resumable(method, url, meta, data) {
    for (let session = 0; ; session += 1) {
      const start = await request(method, url, {
        headers: {
          "content-type": "application/json; charset=UTF-8",
          "x-upload-content-type": "application/octet-stream",
          "x-upload-content-length": String(data.length),
        },
        body: JSON.stringify(meta),
        allow: [404, 409],
      });
      if (start.status === 404 || start.status === 409) {
        return start;
      }
      const sessionUrl = start.headers.get("location");
      if (!sessionUrl) {
        throw new DriveError("Drive did not open an upload session", { reason: "noUploadSession" });
      }
      const done = await uploadSession(sessionUrl, data);
      if (done.status !== 404) {
        return done;
      }
      if (session >= 1) {
        throw new DriveError("Drive upload session expired twice", { status: 404, reason: "uploadSessionExpired" });
      }
    }
  }

  async function upload(method, pathname, meta, data) {
    const fields = FILE_FIELDS;
    if (data.length > resumableThreshold) {
      return resumable(method, api(pathname, { uploadType: "resumable", fields }), meta, data);
    }
    return multipart(method, api(pathname, { uploadType: "multipart", fields }), meta, data);
  }

  async function create({ id, name, data }) {
    const response = await upload("POST", "/upload/drive/v3/files", { id, name, parents: ["appDataFolder"] }, data);
    if (response.status === 409) {
      // A retry after a lost response: the first try already made the file.
      const existing = await metadata(id);
      if (existing.name === name && existing.md5Checksum === md5Hex(data)) {
        return existing;
      }
      throw new DriveConflictError(id);
    }
    if (response.status === 404) {
      throw new DriveNotFoundError(id);
    }
    return verifyUpload(normalizeFile(await response.json()), data);
  }

  async function update(id, data) {
    const response = await upload("PATCH", `/upload/drive/v3/files/${encodeURIComponent(id)}`, {}, data);
    if (response.status === 404) {
      throw new DriveNotFoundError(id);
    }
    return verifyUpload(normalizeFile(await response.json()), data);
  }

  async function remove(id) {
    // Already gone counts as removed, so a repeated delete is harmless.
    await request("DELETE", api(`/drive/v3/files/${encodeURIComponent(id)}`), { allow: [404] });
  }

  async function startPageToken() {
    const body = await json("GET", api("/drive/v3/changes/startPageToken"));
    return body.startPageToken;
  }

  async function changes(pageToken) {
    const response = await request(
      "GET",
      api("/drive/v3/changes", {
        pageToken,
        spaces: "appDataFolder",
        pageSize: 1000,
        includeRemoved: true,
        fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS},trashed))`,
      }),
      { allow: [400, 404, 410] },
    );
    if (!response.ok) {
      throw new InvalidPageTokenError(pageToken);
    }
    const body = await response.json();
    return {
      changes: (body.changes || []).map((change) => {
        const removed = Boolean(change.removed || change.file?.trashed);
        return { fileId: change.fileId, removed, file: removed || !change.file ? null : normalizeFile(change.file) };
      }),
      newStartPageToken: body.newStartPageToken || null,
      nextPageToken: body.nextPageToken || null,
    };
  }

  return withListAll({ about, generateIds, list, get, create, update, remove, startPageToken, changes });
}

function withListAll(drive) {
  drive.listAll = async () => {
    const files = [];
    let pageToken;
    do {
      const page = await drive.list({ pageToken });
      files.push(...page.files);
      pageToken = page.nextPageToken;
    } while (pageToken);
    return files;
  };
  return drive;
}

// ---------------------------------------------------------------------------
// Fake Drive: one shared folder per "Google account".
//
//   <directory>/index.json   files, change log, counters
//   <directory>/blobs/<id>   file contents
//
// Several fake drives opened on the same folder see one Drive. Index updates
// hold a lock folder, so separate processes (Electron e2e) can share it too.
// Faults belong to one instance, so one device can misbehave alone:
//   listingDelayMs     files this instance writes show in list()/changes()
//                      for everyone only that long after the write (get() at
//                      once), like Drive's late listing
//   failNext           [{ method, status, reason?, afterWrite? }] the next call
//                      of `method` fails; afterWrite on create/update stores the
//                      file first, as when the response is lost
//   invalidPageToken   the next changes() throws InvalidPageTokenError
//   corruptNextUploads n uploads store damaged bytes (MD5 check fails)
//   quotaExceeded      create/update fail with DriveQuotaError
//   authExpired        every call fails with DriveAuthError

const DEFAULT_QUOTA_LIMIT = 15 * 1024 * 1024 * 1024;
const LOCK_STALE_MS = 10000;
const lockSleepCell = new Int32Array(new SharedArrayBuffer(4));

function createFakeDrive(
  directory,
  {
    faults: initialFaults = {},
    clock = () => Date.now(),
    account = { id: "fake-account", email: "you@example.com" },
    quotaLimit = DEFAULT_QUOTA_LIMIT,
    pageSize = 100,
  } = {},
) {
  const indexPath = path.join(directory, "index.json");
  const blobDirectory = path.join(directory, "blobs");
  const lockPath = path.join(directory, ".lock");
  fs.mkdirSync(blobDirectory, { recursive: true });

  const faults = {
    listingDelayMs: 0,
    failNext: [],
    invalidPageToken: false,
    corruptNextUploads: 0,
    quotaExceeded: false,
    authExpired: false,
    ...initialFaults,
  };
  faults.failNext = [...(faults.failNext || [])];

  function readIndex() {
    try {
      return JSON.parse(fs.readFileSync(indexPath, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error;
      }
      return { nextChange: 1, files: {}, changes: [] };
    }
  }

  function withLock(change) {
    for (;;) {
      try {
        fs.mkdirSync(lockPath);
        break;
      } catch (error) {
        if (error.code !== "EEXIST") {
          throw error;
        }
        try {
          if (Date.now() - fs.statSync(lockPath).mtimeMs > LOCK_STALE_MS) {
            fs.rmSync(lockPath, { recursive: true, force: true });
            continue;
          }
        } catch {
          continue;
        }
        Atomics.wait(lockSleepCell, 0, 0, 2);
      }
    }
    try {
      const index = readIndex();
      const result = change(index);
      writeFileAtomic(indexPath, JSON.stringify(index));
      return result;
    } finally {
      fs.rmSync(lockPath, { recursive: true, force: true });
    }
  }

  function takeFault(method) {
    if (faults.authExpired) {
      throw new DriveAuthError();
    }
    const at = faults.failNext.findIndex((entry) => entry.method === method);
    if (at === -1) {
      return null;
    }
    const [entry] = faults.failNext.splice(at, 1);
    return entry;
  }

  function faultError({ status = 503, reason = "" }) {
    if (status === 401) {
      return new DriveAuthError();
    }
    if (status === 403 && QUOTA_REASONS.has(reason)) {
      return new DriveQuotaError();
    }
    if (status === 0) {
      return new DriveNetworkError("Could not reach Google Drive: fake network failure");
    }
    return new DriveError(`Fake Drive failure ${status}`, { status, reason });
  }

  // Runs one call, honouring a planned failure before (or, for uploads, after) it.
  async function call(method, run) {
    const fault = takeFault(method);
    if (fault && !fault.afterWrite) {
      throw faultError(fault);
    }
    const result = run();
    if (fault) {
      throw faultError(fault);
    }
    return result;
  }

  function publicFile(id, entry) {
    return {
      id,
      name: entry.name,
      size: entry.size,
      createdTime: entry.createdTime,
      modifiedTime: entry.modifiedTime,
      md5Checksum: entry.md5Checksum,
    };
  }

  function blobPath(id) {
    return path.join(blobDirectory, encodeURIComponent(id));
  }

  function usage(index) {
    return Object.values(index.files).reduce((sum, entry) => sum + entry.size, 0);
  }

  function store(index, id, name, data) {
    if (faults.quotaExceeded || usage(index) - (index.files[id]?.size || 0) + data.length > quotaLimit) {
      throw new DriveQuotaError();
    }
    let stored = data;
    if (faults.corruptNextUploads > 0) {
      faults.corruptNextUploads -= 1;
      stored = Buffer.from(data);
      if (stored.length === 0) {
        stored = Buffer.from([0]);
      } else {
        stored[stored.length - 1] ^= 0xff;
      }
    }
    writeFileAtomic(blobPath(id), stored);
    const now = clock();
    const entry = {
      name,
      createdTime: index.files[id]?.createdTime || new Date(now).toISOString(),
      size: stored.length,
      md5Checksum: md5Hex(stored),
      modifiedTime: new Date(now).toISOString(),
      visibleAt: now + faults.listingDelayMs,
    };
    index.files[id] = entry;
    index.changes.push({ seq: index.nextChange, fileId: id, removed: false, visibleAt: entry.visibleAt });
    index.nextChange += 1;
    return publicFile(id, entry);
  }

  async function about() {
    return call("about", () => ({
      accountId: account.id,
      email: account.email,
      name: account.name ?? null,
      photo: account.photo ?? null,
      quota: { usage: usage(readIndex()), limit: quotaLimit },
    }));
  }

  async function generateIds(count) {
    return call("generateIds", () =>
      Array.from({ length: count }, () => `f${crypto.randomBytes(16).toString("base64url")}`),
    );
  }

  async function list({ pageToken } = {}) {
    return call("list", () => {
      const now = clock();
      const visible = Object.entries(readIndex().files)
        .filter(([, entry]) => entry.visibleAt <= now)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      const start = pageToken ? Number(pageToken) : 0;
      if (!Number.isInteger(start) || start < 0) {
        throw new DriveError(`Fake Drive bad list page token ${pageToken}`, { status: 400, reason: "invalid" });
      }
      const page = visible.slice(start, start + pageSize).map(([id, entry]) => publicFile(id, entry));
      return { files: page, nextPageToken: start + pageSize < visible.length ? String(start + pageSize) : null };
    });
  }

  async function get(id) {
    return call("get", () => {
      if (!readIndex().files[id]) {
        throw new DriveNotFoundError(id);
      }
      return fs.readFileSync(blobPath(id));
    });
  }

  async function create({ id, name, data }) {
    const file = await call("create", () =>
      withLock((index) => {
        const existing = index.files[id];
        if (existing) {
          if (existing.name === name && existing.md5Checksum === md5Hex(data)) {
            return publicFile(id, existing);
          }
          throw new DriveConflictError(id);
        }
        return store(index, id, name, data);
      }),
    );
    return verifyUpload(file, data);
  }

  async function update(id, data) {
    const file = await call("update", () =>
      withLock((index) => {
        if (!index.files[id]) {
          throw new DriveNotFoundError(id);
        }
        return store(index, id, index.files[id].name, data);
      }),
    );
    return verifyUpload(file, data);
  }

  async function remove(id) {
    await call("remove", () =>
      withLock((index) => {
        if (!index.files[id]) {
          return;
        }
        delete index.files[id];
        fs.rmSync(blobPath(id), { force: true });
        index.changes.push({ seq: index.nextChange, fileId: id, removed: true, visibleAt: clock() });
        index.nextChange += 1;
      }),
    );
  }

  async function startPageToken() {
    return call("startPageToken", () => String(readIndex().nextChange));
  }

  async function changes(pageToken) {
    return call("changes", () => {
      if (faults.invalidPageToken) {
        faults.invalidPageToken = false;
        throw new InvalidPageTokenError(pageToken);
      }
      const index = readIndex();
      const from = Number(pageToken);
      if (!Number.isInteger(from) || from < 1 || from > index.nextChange) {
        throw new InvalidPageTokenError(pageToken);
      }
      const now = clock();
      const result = [];
      let next = from;
      for (const change of index.changes) {
        if (change.seq < from) {
          continue;
        }
        // A change not yet visible holds back everything after it, so the
        // token never skips past it.
        if (change.visibleAt > now || result.length === pageSize) {
          break;
        }
        const entry = index.files[change.fileId];
        const removed = change.removed || !entry;
        result.push({ fileId: change.fileId, removed, file: removed ? null : publicFile(change.fileId, entry) });
        next = change.seq + 1;
      }
      const more = index.changes.some((change) => change.seq >= next && change.visibleAt <= now);
      return more && result.length === pageSize
        ? { changes: result, newStartPageToken: null, nextPageToken: String(next) }
        : { changes: result, newStartPageToken: String(next), nextPageToken: null };
    });
  }

  const drive = withListAll({ about, generateIds, list, get, create, update, remove, startPageToken, changes });
  drive.faults = faults;
  drive.setFaults = (patch) => {
    Object.assign(faults, patch);
    faults.failNext = [...(faults.failNext || [])];
  };
  return drive;
}

module.exports = {
  createFakeDrive,
  createGoogleDrive,
  DriveAuthError,
  DriveChecksumError,
  DriveConflictError,
  DriveError,
  DriveNetworkError,
  DriveNotFoundError,
  DriveQuotaError,
  InvalidPageTokenError,
  isRetryable,
  md5Hex,
};
