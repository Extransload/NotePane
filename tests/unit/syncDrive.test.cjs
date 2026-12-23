// Drive access for device sync (docs/superpowers/specs/2026-12-02-remote-sync-design.md, 3.3, 9, 10장):
// the Google Drive v3 client against a local stand-in for Google's HTTP API, and the fake Drive the
// engine tests share, with its fault injection.

const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const test = require("node:test");
const assert = require("node:assert/strict");
const {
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
} = require("../../electron/sync/drive.cjs");

const temporaryDirectories = [];

function createTemporaryDirectory() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "notepane-drive-"));
  temporaryDirectories.push(directory);
  return directory;
}

test.after(() => {
  while (temporaryDirectories.length > 0) {
    fs.rmSync(temporaryDirectories.pop(), { recursive: true, force: true });
  }
});

const md5 = (data) => crypto.createHash("md5").update(data).digest("hex");

// ---------------------------------------------------------------------------
// A small stand-in for Drive v3 with the calls the client makes.

async function startFakeGoogle() {
  const state = {
    files: new Map(),
    changes: [],
    sessions: new Map(),
    // [{ match: (request) => boolean, status, reason?, headers? }] answered once, in order.
    failures: [],
    requests: [],
    corruptMd5: false,
    tokensSeen: [],
    validToken: "token-1",
    listPageSize: 2,
    sessionCount: 0,
  };

  function fileJson(id) {
    const file = state.files.get(id);
    return {
      id,
      name: file.name,
      size: String(file.data.length),
      createdTime: file.createdTime,
      modifiedTime: file.modifiedTime,
      md5Checksum: state.corruptMd5 ? md5(Buffer.from("other")) : md5(file.data),
    };
  }

  function store(id, name, data) {
    const now = new Date().toISOString();
    const existing = state.files.get(id);
    state.files.set(id, { name, data, createdTime: existing?.createdTime || now, modifiedTime: now });
    state.changes.push({ fileId: id, removed: false });
  }

  function sendJson(response, status, body, headers = {}) {
    response.writeHead(status, { "content-type": "application/json", ...headers });
    response.end(JSON.stringify(body));
  }

  function sendError(response, status, reason = "", headers = {}) {
    sendJson(response, status, { error: { code: status, message: `fake ${status}`, errors: [{ reason }] } }, headers);
  }

  function parseMultipart(request, body) {
    const boundary = /boundary=(.+)$/.exec(request.headers["content-type"])[1];
    const marker = Buffer.from(`--${boundary}`);
    const first = body.indexOf(marker);
    const second = body.indexOf(marker, first + marker.length);
    const last = body.indexOf(Buffer.from(`\r\n--${boundary}--`));
    const metaPart = body.subarray(first + marker.length, second).toString();
    const meta = JSON.parse(metaPart.slice(metaPart.indexOf("\r\n\r\n") + 4).trim());
    const dataPart = body.subarray(second + marker.length, last);
    const data = dataPart.subarray(dataPart.indexOf(Buffer.from("\r\n\r\n")) + 4);
    return { meta, data: Buffer.from(data) };
  }

  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) {
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    const url = new URL(request.url, "http://127.0.0.1");
    const entry = { method: request.method, path: url.pathname, query: url.searchParams, headers: request.headers, body };
    state.requests.push(entry);

    const failureAt = state.failures.findIndex((failure) => failure.match(entry));
    if (failureAt !== -1) {
      const [failure] = state.failures.splice(failureAt, 1);
      if (failure.apply) {
        failure.apply(entry);
      }
      sendError(response, failure.status, failure.reason, failure.headers);
      return;
    }
    if (!url.pathname.startsWith("/session/")) {
      const token = (request.headers.authorization || "").replace("Bearer ", "");
      state.tokensSeen.push(token);
      if (token !== state.validToken) {
        sendError(response, 401, "authError");
        return;
      }
    }

    const fileMatch = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
    const uploadMatch = /^\/upload\/drive\/v3\/files(?:\/([^/]+))?$/.exec(url.pathname);
    if (url.pathname === "/drive/v3/about") {
      sendJson(response, 200, {
        user: {
          permissionId: "perm-1",
          emailAddress: "you@gmail.com",
          displayName: "You",
          photoLink: "https://lh3.googleusercontent.com/a/you",
        },
        storageQuota: { usage: "1234", limit: "16106127360" },
      });
    } else if (url.pathname === "/drive/v3/files/generateIds") {
      const count = Number(url.searchParams.get("count"));
      assert.equal(url.searchParams.get("space"), "appDataFolder");
      sendJson(response, 200, { ids: Array.from({ length: count }, (_, index) => `gen-${state.requests.length}-${index}`) });
    } else if (url.pathname === "/drive/v3/files" && request.method === "GET") {
      assert.equal(url.searchParams.get("spaces"), "appDataFolder");
      const ids = [...state.files.keys()].sort();
      const start = Number(url.searchParams.get("pageToken") || 0);
      const page = ids.slice(start, start + state.listPageSize).map(fileJson);
      const next = start + state.listPageSize < ids.length ? String(start + state.listPageSize) : undefined;
      sendJson(response, 200, { files: page, nextPageToken: next });
    } else if (fileMatch && request.method === "GET") {
      const id = decodeURIComponent(fileMatch[1]);
      if (!state.files.has(id)) {
        sendError(response, 404, "notFound");
      } else if (url.searchParams.get("alt") === "media") {
        response.writeHead(200, { "content-type": "application/octet-stream" });
        response.end(state.files.get(id).data);
      } else {
        sendJson(response, 200, fileJson(id));
      }
    } else if (fileMatch && request.method === "DELETE") {
      const id = decodeURIComponent(fileMatch[1]);
      if (!state.files.delete(id)) {
        sendError(response, 404, "notFound");
      } else {
        state.changes.push({ fileId: id, removed: true });
        response.writeHead(204).end();
      }
    } else if (uploadMatch && url.searchParams.get("uploadType") === "multipart") {
      const { meta, data } = parseMultipart(request, body);
      const id = uploadMatch[1] ? decodeURIComponent(uploadMatch[1]) : meta.id;
      if (request.method === "POST") {
        assert.deepEqual(meta.parents, ["appDataFolder"]);
        if (state.files.has(id)) {
          sendError(response, 409, "fileIdInUse");
          return;
        }
        store(id, meta.name, data);
      } else {
        if (!state.files.has(id)) {
          sendError(response, 404, "notFound");
          return;
        }
        store(id, state.files.get(id).name, data);
      }
      sendJson(response, 200, fileJson(id));
    } else if (uploadMatch && url.searchParams.get("uploadType") === "resumable") {
      const meta = JSON.parse(body.toString() || "{}");
      const id = uploadMatch[1] ? decodeURIComponent(uploadMatch[1]) : meta.id;
      const total = Number(request.headers["x-upload-content-length"]);
      state.sessionCount += 1;
      const sessionId = `s${state.sessionCount}`;
      state.sessions.set(sessionId, { id, name: meta.name || state.files.get(id)?.name, total, received: Buffer.alloc(0) });
      response.writeHead(200, { location: `http://127.0.0.1:${server.address().port}/session/${sessionId}` });
      response.end();
    } else if (url.pathname.startsWith("/session/") && request.method === "PUT") {
      const session = state.sessions.get(url.pathname.slice("/session/".length));
      if (!session) {
        sendError(response, 404, "notFound");
        return;
      }
      const range = request.headers["content-range"];
      const chunkMatch = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
      if (chunkMatch) {
        assert.equal(Number(chunkMatch[1]), session.received.length, "chunk continues where the last one ended");
        session.received = Buffer.concat([session.received, body]);
      }
      if (session.received.length < session.total) {
        const headers = session.received.length > 0 ? { range: `bytes=0-${session.received.length - 1}` } : {};
        response.writeHead(308, headers).end();
        return;
      }
      store(session.id, session.name, session.received);
      sendJson(response, 200, fileJson(session.id));
    } else if (url.pathname === "/drive/v3/changes/startPageToken") {
      sendJson(response, 200, { startPageToken: String(state.changes.length + 1) });
    } else if (url.pathname === "/drive/v3/changes") {
      assert.equal(url.searchParams.get("spaces"), "appDataFolder");
      const from = Number(url.searchParams.get("pageToken"));
      if (!Number.isInteger(from) || from < 1 || from > state.changes.length + 1) {
        sendError(response, 404, "notFound");
        return;
      }
      const slice = state.changes.slice(from - 1, from - 1 + 2);
      const next = from + slice.length;
      const changes = slice.map((change) => ({
        fileId: change.fileId,
        removed: change.removed || !state.files.has(change.fileId),
        ...(state.files.has(change.fileId) && !change.removed ? { file: fileJson(change.fileId) } : {}),
      }));
      sendJson(
        response,
        200,
        next <= state.changes.length ? { changes, nextPageToken: String(next) } : { changes, newStartPageToken: String(next) },
      );
    } else {
      sendError(response, 400, "badRequest");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { state, baseUrl, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function withGoogle(run, options = {}) {
  const google = await startFakeGoogle();
  const tokenCalls = [];
  const sleeps = [];
  const drive = createGoogleDrive({
    baseUrl: google.baseUrl,
    getAccessToken: async ({ forceRefresh } = {}) => {
      tokenCalls.push(Boolean(forceRefresh));
      return forceRefresh ? "token-1" : options.firstToken || "token-1";
    },
    sleep: async (milliseconds) => {
      sleeps.push(milliseconds);
    },
    retryDelaysMs: [10, 20, 40],
    ...options.drive,
  });
  try {
    await run({ drive, google, state: google.state, tokenCalls, sleeps });
  } finally {
    await google.close();
  }
}

test("Google client: about, generated IDs, create with that ID, get, list paging and remove", async () => {
  await withGoogle(async ({ drive, state }) => {
    assert.deepEqual(await drive.about(), {
      accountId: "perm-1",
      email: "you@gmail.com",
      name: "You",
      photo: "https://lh3.googleusercontent.com/a/you",
      quota: { usage: 1234, limit: 16106127360 },
    });
    const ids = await drive.generateIds(3);
    assert.equal(ids.length, 3);
    for (const [index, id] of ids.entries()) {
      const data = Buffer.from(`content ${index}`);
      const file = await drive.create({ id, name: `note-${index}.bin`, data });
      assert.equal(file.id, id);
      assert.equal(file.size, data.length);
      assert.equal(file.md5Checksum, md5(data));
      assert.match(file.modifiedTime, /^\d{4}-/);
      assert.match(file.createdTime, /^\d{4}-/);
    }
    const first = await drive.list();
    assert.equal(first.files.length, 2);
    assert.ok(first.nextPageToken);
    const second = await drive.list({ pageToken: first.nextPageToken });
    assert.equal(second.files.length, 1);
    assert.equal(second.nextPageToken, null);
    assert.deepEqual((await drive.listAll()).map((file) => file.name).sort(), ["note-0.bin", "note-1.bin", "note-2.bin"]);
    assert.equal((await drive.get(ids[1])).toString(), "content 1");

    await drive.remove(ids[0]);
    await drive.remove(ids[0]); // already gone: still fine
    await assert.rejects(drive.get(ids[0]), DriveNotFoundError);
    assert.equal(state.files.size, 2);
  });
});

test("Google client: a create retried after a lost response returns the file the first try made", async () => {
  await withGoogle(async ({ drive, state }) => {
    const data = Buffer.from("same bytes");
    // The first upload reaches Drive, but the answer is a 503.
    state.failures.push({
      match: (request) => request.path === "/upload/drive/v3/files",
      status: 503,
      apply: () => state.files.set("id-1", { name: "a.bin", data, createdTime: "t", modifiedTime: "t" }),
    });
    const file = await drive.create({ id: "id-1", name: "a.bin", data });
    assert.equal(file.md5Checksum, md5(data));
    assert.equal(state.files.size, 1);
    await assert.rejects(drive.create({ id: "id-1", name: "a.bin", data: Buffer.from("other") }), DriveConflictError);
  });
});

test("Google client: an MD5 that does not match the bytes sent fails the upload", async () => {
  await withGoogle(async ({ drive, state }) => {
    state.corruptMd5 = true;
    const error = await drive.create({ id: "id-2", name: "b.bin", data: Buffer.from("payload") }).catch((caught) => caught);
    assert.ok(error instanceof DriveChecksumError);
    assert.equal(error.file.id, "id-2");
    assert.equal(error.expectedMd5, md5(Buffer.from("payload")));
    await assert.rejects(drive.update("id-2", Buffer.from("again")), DriveChecksumError);
  });
});

test("Google client: a large file goes up in resumable chunks and resumes after a failed chunk", async () => {
  await withGoogle(
    async ({ drive, state, sleeps }) => {
      const data = crypto.randomBytes(5000);
      let chunkPuts = 0;
      state.failures.push({
        match: (request) => request.path.startsWith("/session/") && /^bytes \d/.test(request.headers["content-range"]) && ++chunkPuts === 2,
        status: 503,
      });
      const file = await drive.create({ id: "big", name: "asset-big.bin", data });
      assert.equal(file.md5Checksum, md5(data));
      assert.ok(state.files.get("big").data.equals(data));
      const statusQueries = state.requests.filter((request) => request.headers["content-range"] === "bytes */5000");
      assert.equal(statusQueries.length, 1, "asked the session how much arrived");
      assert.ok(sleeps.length >= 1);
      assert.ok(state.requests.some((request) => request.query.get("uploadType") === "resumable"));

      const replacement = crypto.randomBytes(3000);
      const updated = await drive.update("big", replacement);
      assert.equal(updated.md5Checksum, md5(replacement));
      assert.ok(state.files.get("big").data.equals(replacement));
    },
    { drive: { resumableThreshold: 1024, chunkSize: 1024 } },
  );
});

test("Google client: 429 and 5xx are retried with backoff, then reported", async () => {
  await withGoogle(async ({ drive, state, sleeps }) => {
    state.failures.push(
      { match: (request) => request.path === "/drive/v3/about", status: 429, headers: {} },
      { match: (request) => request.path === "/drive/v3/about", status: 500 },
      { match: (request) => request.path === "/drive/v3/about", status: 403, reason: "userRateLimitExceeded" },
    );
    assert.equal((await drive.about()).accountId, "perm-1");
    assert.equal(sleeps.length, 3);
    assert.ok(sleeps[1] >= 20 && sleeps[2] >= 40, "the wait grows");

    for (let attempt = 0; attempt < 4; attempt += 1) {
      state.failures.push({ match: (request) => request.path === "/drive/v3/files", status: 503 });
    }
    const error = await drive.list().catch((caught) => caught);
    assert.ok(error instanceof DriveError);
    assert.equal(error.status, 503);
    assert.equal(isRetryable(error), true);

    state.failures.push({ match: (request) => request.path.startsWith("/upload"), status: 403, reason: "storageQuotaExceeded" });
    await assert.rejects(drive.create({ id: "q", name: "q.bin", data: Buffer.from("x") }), DriveQuotaError);
  });
});

test("Google client: an expired token is refreshed once; a refused refresh means sign in again", async () => {
  await withGoogle(
    async ({ drive, tokenCalls, state }) => {
      assert.equal((await drive.about()).email, "you@gmail.com");
      assert.deepEqual(tokenCalls, [false, true]);
      state.validToken = "token-never";
      await assert.rejects(drive.about(), DriveAuthError);
    },
    { firstToken: "stale-token" },
  );
});

test("Google client: a network failure is retried, then reported as offline", async () => {
  let calls = 0;
  const drive = createGoogleDrive({
    getAccessToken: async () => "token",
    fetch: async () => {
      calls += 1;
      throw new TypeError("fetch failed");
    },
    sleep: async () => {},
    retryDelaysMs: [1, 1],
  });
  const error = await drive.about().catch((caught) => caught);
  assert.ok(error instanceof DriveNetworkError);
  assert.equal(isRetryable(error), true);
  assert.equal(calls, 3);
});

test("Google client: change paging, removed files and an invalid page token", async () => {
  await withGoogle(async ({ drive }) => {
    const start = await drive.startPageToken();
    for (const id of ["c1", "c2", "c3"]) {
      await drive.create({ id, name: `${id}.bin`, data: Buffer.from(id) });
    }
    await drive.remove("c1");

    const first = await drive.changes(start);
    assert.equal(first.changes.length, 2);
    assert.ok(first.nextPageToken);
    assert.equal(first.newStartPageToken, null);
    const second = await drive.changes(first.nextPageToken);
    assert.equal(second.nextPageToken, null);
    assert.ok(second.newStartPageToken);
    const all = [...first.changes, ...second.changes];
    assert.deepEqual(all.at(-1), { fileId: "c1", removed: true, file: null });
    assert.equal(all[1].file.name, "c2.bin");
    assert.equal(all[0].removed, true, "c1 is gone by now");

    await assert.rejects(drive.changes("999"), InvalidPageTokenError);
  });
});

// ---------------------------------------------------------------------------
// The fake Drive.

function fakePair(options = {}) {
  const directory = createTemporaryDirectory();
  let now = Date.parse("2026-12-01T00:00:00Z");
  const clock = () => now;
  const advance = (milliseconds) => {
    now += milliseconds;
  };
  const a = createFakeDrive(directory, { clock, ...options });
  const b = createFakeDrive(directory, { clock, ...options });
  return { a, b, advance, directory };
}

test("fake Drive: two devices share one folder; server times come from the clock", async () => {
  const { a, b, advance } = fakePair({ pageSize: 2 });
  const [id1, id2, id3] = await a.generateIds(3);
  assert.notEqual(id1, id2);
  const created = await a.create({ id: id1, name: "one.bin", data: Buffer.from("1") });
  assert.equal(created.modifiedTime, "2026-12-01T00:00:00.000Z");
  assert.equal(created.createdTime, "2026-12-01T00:00:00.000Z");
  advance(1000);
  await b.create({ id: id2, name: "two.bin", data: Buffer.from("22") });
  await b.create({ id: id3, name: "three.bin", data: Buffer.from("333") });
  assert.equal((await a.get(id2)).toString(), "22");
  const page = await a.list();
  assert.equal(page.files.length, 2);
  assert.ok(page.nextPageToken);
  assert.equal((await a.listAll()).length, 3);
  advance(1000);
  const updated = await a.update(id1, Buffer.from("one again"));
  assert.equal(updated.modifiedTime, "2026-12-01T00:00:02.000Z");
  assert.equal(updated.createdTime, "2026-12-01T00:00:00.000Z");
  assert.deepEqual((await b.about()).quota.usage, 9 + 2 + 3);
  await a.remove(id1);
  await a.remove(id1);
  await assert.rejects(b.get(id1), DriveNotFoundError);
  await assert.rejects(b.update(id1, Buffer.from("x")), DriveNotFoundError);
  // Same ID again: identical content is the earlier file, other content is refused.
  assert.equal((await b.create({ id: id2, name: "two.bin", data: Buffer.from("22") })).id, id2);
  await assert.rejects(b.create({ id: id2, name: "two.bin", data: Buffer.from("other") }), DriveConflictError);
});

test("fake Drive: changes page through, mark removals and reject unknown tokens", async () => {
  const { a, b } = fakePair({ pageSize: 2 });
  const token = await b.startPageToken();
  for (const id of ["x", "y", "z"]) {
    await a.create({ id, name: `${id}.bin`, data: Buffer.from(id) });
  }
  await a.remove("y");
  const first = await b.changes(token);
  assert.equal(first.changes.length, 2);
  assert.ok(first.nextPageToken);
  const second = await b.changes(first.nextPageToken);
  assert.deepEqual(
    second.changes.map((change) => [change.fileId, change.removed]),
    [
      ["z", false],
      ["y", true],
    ],
  );
  assert.equal(first.changes[1].removed, true, "y was removed later");
  const idle = await b.changes(second.newStartPageToken);
  assert.deepEqual(idle.changes, []);
  assert.equal(idle.newStartPageToken, second.newStartPageToken);
  await assert.rejects(b.changes("nonsense"), InvalidPageTokenError);
  await assert.rejects(b.changes("9999"), InvalidPageTokenError);
});

test("fake Drive faults: late listing, transient errors, invalid page token", async () => {
  const { a, b, advance } = fakePair();
  const token = await b.startPageToken();
  a.setFaults({ listingDelayMs: 5000 });
  await a.create({ id: "late", name: "late.bin", data: Buffer.from("late") });
  assert.deepEqual(await b.listAll(), []);
  assert.deepEqual((await b.changes(token)).changes, []);
  assert.equal((await b.get("late")).toString(), "late", "fetching by ID works at once");
  advance(5000);
  assert.equal((await b.listAll()).length, 1);
  assert.equal((await b.changes(token)).changes[0].fileId, "late");

  b.setFaults({ failNext: [{ method: "list", status: 503 }, { method: "get", status: 0 }] });
  const transient = await b.list().catch((caught) => caught);
  assert.equal(transient.status, 503);
  assert.equal(isRetryable(transient), true);
  await assert.rejects(b.get("late"), DriveNetworkError);
  assert.equal((await b.list()).files.length, 1, "only the next call fails");

  b.setFaults({ invalidPageToken: true });
  await assert.rejects(b.changes(token), InvalidPageTokenError);
  assert.equal((await b.changes(token)).changes.length, 1);
});

test("fake Drive faults: corrupted upload, lost response, quota, expired sign-in", async () => {
  const { a, b } = fakePair({ quotaLimit: 100 });
  a.setFaults({ corruptNextUploads: 1 });
  const error = await a.create({ id: "c", name: "c.bin", data: Buffer.from("clean") }).catch((caught) => caught);
  assert.ok(error instanceof DriveChecksumError);
  assert.notEqual((await b.get("c")).toString(), "clean");
  assert.ok(await a.update("c", Buffer.from("clean")), "next upload is fine");

  a.setFaults({ failNext: [{ method: "create", status: 503, afterWrite: true }] });
  await assert.rejects(a.create({ id: "d", name: "d.bin", data: Buffer.from("dd") }), DriveError);
  assert.equal((await b.get("d")).toString(), "dd", "the file was made before the answer was lost");
  assert.equal((await a.create({ id: "d", name: "d.bin", data: Buffer.from("dd") })).id, "d");

  await assert.rejects(a.create({ id: "e", name: "e.bin", data: Buffer.alloc(200) }), DriveQuotaError);
  a.setFaults({ quotaExceeded: true });
  await assert.rejects(a.create({ id: "f", name: "f.bin", data: Buffer.from("f") }), DriveQuotaError);
  a.setFaults({ quotaExceeded: false, authExpired: true });
  await assert.rejects(a.about(), DriveAuthError);
  assert.equal((await b.about()).accountId, "fake-account", "faults belong to one device");
});
