// Device sync through the user's Google Drive (docs/superpowers/specs/2026-12-02-remote-sync-design.md,
// 3장, 4장 2단계, 5장, 6장, 7장, 9장): connecting, the vault and its recovery code, and the sync
// round that checks the vault, reads what changed on Drive, uploads this device's edits, takes in
// and merges the versions of other devices, and keeps assets, devices and deletions in order.
//
// The store (electron/store.cjs) owns the working copy; the merge rules are electron/sync/merge.cjs,
// the encryption electron/sync/vault.cjs and Drive electron/sync/drive.cjs (or its fake in tests).
// This device's own sync files are electron/sync/syncLocal.cjs.
//
// Time rules (24 hours, 30 days, 90 days, 1 year, lock age) use Drive's server time (11장): file
// times Drive wrote, and "now" as the device clock corrected by the gap seen on the last write.

const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const defaultVault = require("./vault.cjs");
const {
  DriveAuthError,
  DriveChecksumError,
  DriveError,
  DriveNetworkError,
  DriveNotFoundError,
  DriveQuotaError,
  InvalidPageTokenError,
  isRetryable,
} = require("./drive.cjs");
const {
  AccountMismatchError,
  SignInCancelledError,
  SignInRequiredError,
  SignInTimeoutError,
} = require("./googleAuth.cjs");
const { compareVersions, mergeHeads, mergeNote, nextVector, planNote, primaryMerger, selectHeads, versionNoteId } = require("./merge.cjs");
const { canonicalJson, noteHash } = require("./noteFile.cjs");
const { FILE_FORMAT, NOTE_SCHEMA, writeJsonFile } = require("./workspace.cjs");
const { keysBetween } = require("./orderKey.cjs");
const { AssetStore, parseAssetUrl } = require("../assetStore.cjs");
const { writeFileAtomic } = require("../atomicWrite.cjs");
const { createSyncLocal } = require("./syncLocal.cjs");

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Polling (3.3). While a NotePane window is in front: 3 seconds, doubling while nothing changes,
// up to 10 seconds. In the background: 15 seconds, doubling up to 2 minutes. An idle round is
// one Drive changes request.
const POLL_FOCUSED_MIN_MS = 3 * SECOND;
const POLL_FOCUSED_MAX_MS = 10 * SECOND;
const POLL_MIN_MS = 15 * SECOND;
const POLL_MAX_MS = 2 * MINUTE;
// An edit goes up once typing in its note has paused this long, and at the latest this long after
// the first edit not yet uploaded, so a burst of small edits is one upload.
const UPLOAD_IDLE_MS = 4 * SECOND;
const UPLOAD_MAX_WAIT_MS = 30 * SECOND;
// A note is uploaded again no sooner than this after its last upload, unless sync is flushed.
const UPLOAD_GAP_MS = 5 * SECOND;
// The first device lists Drive again this long after making vault.bin (5.5).
const VAULT_SETTLE_MS = 3 * SECOND;
const MERGER_GRACE_MS = DAY;
const ASSET_UNUSED_MS = 30 * DAY;
const DEVICE_STALE_MS = 90 * DAY;
const DEVICE_REFRESH_MS = 7 * DAY;
const CORRUPT_KEEP_MS = 7 * DAY;
const DELETION_KEEP_MS = 365 * DAY;
const RECENTLY_DELETED_KEEP_MS = 30 * DAY;
const FULL_LIST_EVERY_MS = DAY;
const ROTATE_LOCK_LIVE_MS = 10 * MINUTE;
const ROTATE_LOCK_REFRESH_MS = 5 * MINUTE;
const OFFLINE_AFTER_MS = 10 * MINUTE;
const STORAGE_REFRESH_MS = HOUR;
// Mass deletion pause (6.2): this many notes and this share of all notes in one check.
const MASS_DELETE_MIN = 5;
const MASS_DELETE_SHARE = 0.2;
const ENVELOPE_FORMAT = 1;
const FILE_ID_BATCH = 20;
const DOWNLOAD_BATCH = 8;

const VAULT_FILE = "vault.bin";
const VAULT_CLOSED_FILE = "vault-closed.bin";
const ROTATE_LOCK_FILE = "rotate-lock.bin";

const LABELS = Object.freeze({
  unavailable: "Sync is not available in this build",
  off: "Sync is off",
  "signing-in": "Signing in…",
  "save-code": "Save your recovery code",
  "needs-code": "Enter recovery code",
  synced: "Synced",
  syncing: "Syncing…",
  offline: "Offline",
  "sign-in-again": "Sign in again",
  "new-code": "Enter new recovery code",
  "drive-full": "Google Drive is full",
  "update-to-sync": "Update to sync",
  "turned-off": "Sync is off",
  "data-missing": "Sync data is missing",
});

const systemClock = Object.freeze({
  now: () => Date.now(),
  setTimeout: (callback, delay) => setTimeout(callback, delay),
  clearTimeout: (handle) => clearTimeout(handle),
});

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

function timeOf(value) {
  const time = Date.parse(value ?? "");
  return Number.isFinite(time) ? time : 0;
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Whether every count of `a` is at most the count of `b`: `a` is contained in or the same as `b`.
function vectorWithin(a, b) {
  return Object.entries(a ?? {}).every(([device, count]) => count <= (b?.[device] ?? 0));
}

function sameVector(a, b) {
  return vectorWithin(a, b) && vectorWithin(b, a);
}

function vectorSum(vector) {
  return Object.values(vector ?? {}).reduce((sum, count) => sum + count, 0);
}

function isReadOnlyItem(item) {
  return (Number.isInteger(item?.format) && item.format > FILE_FORMAT) ||
    (Number.isInteger(item?.schema) && item.schema > NOTE_SCHEMA);
}

// What a Drive file name says it is (3장).
function parseFileName(name) {
  let match;
  if (name === VAULT_FILE) return { kind: "vault" };
  if (name === VAULT_CLOSED_FILE) return { kind: "vault-closed" };
  if (name === ROTATE_LOCK_FILE) return { kind: "rotate-lock" };
  if ((match = /^note-(.+)\.([0-9a-f]{64})\.bin$/.exec(name))) return { kind: "note", itemId: match[1], hash: match[2] };
  if ((match = /^folder-(.+)\.([0-9a-f]{64})\.bin$/.exec(name))) return { kind: "folder", itemId: match[1], hash: match[2] };
  if ((match = /^asset-([0-9a-f]{64})\.bin$/.exec(name))) return { kind: "asset", itemId: match[1] };
  if ((match = /^deleted-folder-(.+)\.bin$/.exec(name))) return { kind: "deleted-folder", itemId: match[1] };
  if ((match = /^deleted-(.+)\.bin$/.exec(name))) return { kind: "deleted", itemId: match[1] };
  if ((match = /^device-(.+)\.bin$/.exec(name))) return { kind: "device", itemId: match[1] };
  if ((match = /^revoked-(.+)\.bin$/.exec(name))) return { kind: "revoked", itemId: match[1] };
  return { kind: "other" };
}

// Files whose content is one JSON object, read once and remembered in the file table.
const CONTROL_KINDS = new Set(["device", "revoked", "deleted", "deleted-folder", "vault-closed", "rotate-lock"]);
const VERSION_KINDS = new Set(["note", "folder"]);

// The asset URLs a note's content refers to.
function assetUrlsOf(content) {
  return AssetStore.referencedUrls(`${content?.blocksJSON ?? ""}\n${content?.markdown ?? ""}`);
}

class SyncEngine {
  constructor({
    store,
    drive = null,
    auth = null,
    secrets,
    vault = defaultVault,
    clock = systemClock,
    sleep = null,
    events = {},
    available = true,
    localDirectory = store.paths.localDirectory,
    safetyCopyDirectory = path.join(store.directoryPath, "sync-safety-copies"),
    log = console,
    // Set when the app could not even set sync up (its secrets file, sign-in): sync stays off
    // and the status says why.
    startError = null,
  }) {
    this.store = store;
    this.drive = drive;
    this.auth = auth;
    this.secrets = secrets;
    this.vault = vault;
    this.clock = clock;
    this.sleep = sleep ?? ((milliseconds) => new Promise((resolve) => clock.setTimeout(resolve, milliseconds)));
    this.events = events;
    this.available = available;
    this.safetyCopyDirectory = safetyCopyDirectory;
    this.log = log;
    this.startError = startError;
    this.local = createSyncLocal(localDirectory);
    this.listeners = new Set();
    // Rounds and the user's sync actions run one after another in this queue, so an action never
    // lands in the middle of a round (removing a device, changing the key, choosing a version).
    this.queue = Promise.resolve();
    // The connect in progress, and whether Disconnect asked to stop it.
    this.connecting = null;
    this.connectCancelled = false;

    this.state = null;
    this.keyring = null;
    this.recoveryCode = null;
    // What stops sync, when something does: "signing-in", "needs-code", "new-code",
    // "turned-off", "data-missing", "update-to-sync", "sign-in-again", "drive-full", "offline".
    this.phase = null;
    this.message = null;
    this.error = null;
    // While joining: { account, vaultFileId } until the recovery code is entered.
    this.pendingJoin = null;
    // A vault of the account replaced this one during a round: joined once the round ends.
    this.joinAfterRound = false;
    // An empty account another than the last one, signed in and waiting for the user's yes (7.3).
    this.pendingEmptyAccount = null;
    this.running = null;
    this.runAgain = false;
    this.flushRequested = false;
    this.lastRoundOk = false;
    this.failingSince = null;
    this.fileIdPool = [];
    // A new nonce every run (7.1): a device file with another one is a copy of this device.
    this.nonce = randomUUID();
    this.deviceFileMd5 = null;
    this.serverOffset = 0;
    this.lastUploadAt = new Map();
    this.contentCache = new Map();
    this.vaultKeyring = null;
    this.waiting = new Set();
    this.unreadableCount = 0;
    this.missingAssetCount = 0;
    this.storage = null;
    this.profile = null;
    this.storageCheckedAt = 0;
    this.pollDelay = POLL_MIN_MS;
    this.focused = false;
    this.uploadDueAt = null;
    // Per note: when it was last edited here, when its first edit not yet uploaded was, and the
    // notes going up right now.
    this.lastEditAt = new Map();
    this.firstEditAt = new Map();
    this.uploadingIds = new Set();
    this.transferring = false;
    this.timer = null;
    this.started = false;
    this.stopped = false;
    this.timerAt = null;
    // Set when this device was removed elsewhere: the round ends by disconnecting (7.1).
    this.leaving = null;
    // Set when a file names a key this device lacks: vault.bin is read again first.
    this.vaultRecheck = false;
    this.rotateLockWrittenAt = 0;
  }

  // ---- Lifecycle ------------------------------------------------------------------------------

  // Picks up a connection left by the last run and starts polling. Nothing here may stop the app
  // from opening: a failure leaves sync off with the error in the status.
  start() {
    this.started = true;
    try {
      if (this.startError) {
        throw this.startError;
      }
      this.loadSecrets();
      const state = this.local.readState();
      if (state && this.keyring && this.keyring.vaultId === state.vaultId) {
        this.state = state;
        this.schedule(0);
      } else if (state) {
        this.local.clearConnection();
      }
    } catch (error) {
      this.log.error?.("[NotePane] Sync could not start:", error);
      this.state = null;
      this.keyring = null;
      this.error = { code: "start-failed", message: `Sync could not start: ${error?.message ?? String(error)}` };
    }
    this.emitStatus();
  }

  stop() {
    this.stopped = true;
    if (this.timer) {
      this.clock.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  isConnected() {
    return Boolean(this.state && this.keyring);
  }

  loadSecrets() {
    const secrets = this.secrets.read() ?? {};
    this.keyring = null;
    if (secrets.syncKeyring) {
      try {
        this.keyring = this.vault.parseKeyring(secrets.syncKeyring);
      } catch (error) {
        this.log.error?.("[NotePane] The sync keyring could not be read:", error);
      }
    }
    this.recoveryCode = typeof secrets.syncRecoveryCode === "string" ? secrets.syncRecoveryCode : null;
  }

  saveKeys(keyring, recoveryCode) {
    this.secrets.update({
      syncKeyring: this.vault.serializeKeyring(keyring),
      syncRecoveryCode: recoveryCode,
      syncVaultId: keyring.vaultId,
    });
    this.keyring = keyring;
    this.recoveryCode = recoveryCode;
  }

  serverNow() {
    return this.clock.now() + this.serverOffset;
  }

  noteServerTime(file) {
    const time = timeOf(file?.modifiedTime);
    if (time) {
      this.serverOffset = time - this.clock.now();
    }
  }

  // ---- Status (9장) ---------------------------------------------------------------------------

  onStatus(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emitStatus() {
    const status = this.getStatus();
    for (const listener of this.listeners) {
      try {
        listener(status);
      } catch (error) {
        this.log.error?.("[NotePane] A sync status listener failed:", error);
      }
    }
    return status;
  }

  deviceNames() {
    const names = {};
    for (const record of this.recordsOfKind("device")) {
      if (record.meta?.name) {
        names[record.itemId] = record.meta.name;
      }
    }
    names[this.store.getDeviceId()] = this.store.getDeviceName();
    return names;
  }

  // Edits not yet on Drive: notes and folders whose content differs from their base. Example
  // notes that never were uploaded do not count (5.5).
  pendingItems() {
    const pending = [];
    for (const note of this.store.listAllNotes()) {
      const base = this.validBase(note);
      if (base ? base.hash !== note.hash : !note.seedDemoContent) {
        pending.push(note.id);
      }
    }
    for (const folder of this.store.listAllFolders()) {
      const base = this.validBase(folder);
      if (!base || base.hash !== folder.hash) {
        pending.push(folder.id);
      }
    }
    return pending;
  }

  notesToCheck(names) {
    const notes = this.store.listAllNotes();
    const versionsByNote = new Map();
    for (const note of notes) {
      const originalId = note.versionOf?.noteId;
      if (typeof originalId === "string" && !note.trashedAt) {
        versionsByNote.set(originalId, [...(versionsByNote.get(originalId) ?? []), note]);
      }
    }
    const result = [];
    for (const [noteId, versions] of versionsByNote) {
      const original = this.store.getStoredNote(noteId);
      if (!original) {
        continue;
      }
      result.push({
        noteId,
        title: original.title,
        versions: [original, ...versions].map((note) => ({
          noteId: note.id,
          device: names[note === original ? note.writtenBy : note.versionOf.device] ?? null,
          updatedAt: note.updatedAt ?? null,
        })),
      });
    }
    return result;
  }

  getStatus() {
    const connected = this.isConnected();
    const names = connected ? this.deviceNames() : {};
    const notes = this.store.listAllNotes();
    const pending = connected ? this.pendingItems() : [];
    const pendingCount = pending.length;
    const intents = connected ? this.currentIntents() : [];
    const notesToCheck = connected ? this.notesToCheck(names) : [];
    const keptNotes = connected
      ? (this.state.kept ?? [])
        .filter((entry) => this.store.getStoredNote(entry.noteId))
        .map((entry) => ({
          noteId: entry.noteId,
          title: this.store.getStoredNote(entry.noteId).title,
          device: names[entry.deviceId] ?? entry.deviceName ?? null,
        }))
      : [];
    const pendingDeletions = connected && this.state.pendingDeletions
      ? {
        device: names[this.state.pendingDeletions.deviceId] ?? this.state.pendingDeletions.deviceName ?? null,
        notes: this.state.pendingDeletions.noteIds
          .map((id) => this.store.getStoredNote(id))
          .filter(Boolean)
          .map((note) => ({ id: note.id, title: note.title })),
      }
      : null;

    let state;
    let label;
    if (!this.available) {
      state = "unavailable";
    } else if (this.phase === "signing-in" || this.phase === "needs-code") {
      state = this.phase;
    } else if (!connected) {
      state = this.phase === "turned-off" ? "turned-off" : "off";
    } else if (this.phase) {
      state = this.phase;
    } else if (!this.state.codeSaved) {
      state = "save-code";
    } else if (pendingDeletions?.notes.length) {
      state = "deletions-to-confirm";
      label = plural(pendingDeletions.notes.length, "deletion", "deletions") + " to confirm";
    } else if (notesToCheck.length || keptNotes.length) {
      state = "to-check";
      label = plural(notesToCheck.length + keptNotes.length, "note", "notes") + " to check";
    } else if (this.unreadableCount) {
      state = "cant-read";
      label = `${plural(this.unreadableCount, "file", "files")} can't be read`;
    } else if (this.waiting.size) {
      state = "waiting-to-merge";
      label = `${plural(this.waiting.size, "note", "notes")} waiting to merge`;
    } else if (this.lastRoundOk && pendingCount === 0 && intents.length === 0 && !this.transferring) {
      state = "synced";
    } else {
      state = "syncing";
    }

    return {
      state,
      label: label ?? LABELS[state],
      available: this.available,
      account: connected || this.pendingJoin
        ? {
          email: (this.state ?? this.pendingJoin.account).email ?? null,
          accountId: (this.state ?? this.pendingJoin.account).accountId ?? null,
          name: connected ? this.profile?.name ?? null : null,
          photo: connected ? this.profile?.photo ?? null : null,
        }
        : null,
      deviceId: this.store.getDeviceId(),
      deviceName: this.store.getDeviceName(),
      deviceNames: names,
      devices: connected ? this.listDevicesNow() : [],
      noteCount: notes.filter((note) => !note.trashedAt).length,
      trashCount: notes.filter((note) => note.trashedAt).length,
      folderCount: this.store.listAllFolders().length,
      // `appUsage`: the bytes of NotePane's own files on Drive, for the Storage gauge.
      storage: connected && this.storage
        ? { ...this.storage, appUsage: Object.values(this.state?.files ?? {}).reduce((sum, file) => sum + (Number(file.size) || 0), 0) }
        : null,
      pendingCount,
      // For the open editor's own sync chip: notes with edits not uploaded yet, and whether this
      // round is moving anything.
      pendingNoteIds: pending.filter((id) => this.store.getStoredNote(id)),
      uploadingNoteIds: [...this.uploadingIds],
      transferring: this.transferring,
      // Deletions, choices and merges written down but not done yet (shown before a disconnect, 3.3).
      pendingIntentCount: intents.length,
      missingAssetCount: connected ? this.missingAssetCount : 0,
      notesToCheck,
      keptNotes,
      waitingCount: connected ? this.waiting.size : 0,
      unreadableCount: connected ? this.unreadableCount : 0,
      pendingDeletions: pendingDeletions?.notes.length ? pendingDeletions : null,
      lastSyncedAt: this.state?.lastSyncedAt ?? null,
      error: this.error,
      message: this.message,
      prompt: this.available && !connected && !this.pendingJoin && !this.local.promptDismissed()
        ? (this.store.listAllNotes().some((note) => !note.seedDemoContent) ? "update" : "welcome")
        : null,
      joinFrom: null,
      recoveryCode: state === "save-code" ? this.recoveryCode : null,
      // "code": extra protection, only a recovery code opens the notes; "account": the Google
      // sign-in does.
      protection: connected ? (this.recoveryCode ? "code" : "account") : null,
      joinResult: connected ? this.state.joinResult ?? null : null,
    };
  }

  // ---- The file table ------------------------------------------------------------------------

  records() {
    return Object.values(this.state?.files ?? {});
  }

  recordsOfKind(kind) {
    return this.records().filter((record) => record.kind === kind);
  }

  recordsOf(kind, itemId) {
    return this.records().filter((record) => record.kind === kind && record.itemId === itemId);
  }

  // The file Drive holds under `name`, leaving out any this device found it cannot read.
  recordByName(name) {
    return this.records()
      .filter((record) => record.name === name && (!record.status || record.status === "ok"))
      .sort((a, b) => compareText(a.id, b.id))[0] ?? null;
  }

  upsertRecord(file, extra = {}) {
    const files = this.state.files;
    const previous = files[file.id];
    const parsed = parseFileName(file.name);
    const sameContent = previous && previous.md5 === file.md5Checksum && previous.name === file.name;
    files[file.id] = {
      ...(sameContent ? previous : {}),
      id: file.id,
      name: file.name,
      ...parsed,
      size: Number(file.size) || 0,
      md5: file.md5Checksum ?? null,
      modifiedTime: timeOf(file.modifiedTime),
      createdTime: timeOf(file.createdTime ?? file.modifiedTime),
      ...extra,
    };
    if (!sameContent) {
      this.contentCache.delete(file.id);
    }
    return files[file.id];
  }

  dropRecord(fileId) {
    delete this.state.files[fileId];
    delete this.state.assetUnusedSince?.[fileId];
    this.contentCache.delete(fileId);
  }

  async takeFileId() {
    if (!this.fileIdPool.length) {
      this.fileIdPool = await this.drive.generateIds(FILE_ID_BATCH);
    }
    return this.fileIdPool.shift();
  }

  // Brings the file table up to date from Drive's change list, or a full listing when there is
  // no position yet, it is no longer valid, or once a day (3.3, 6.4 다시 확인).
  async refreshFiles() {
    const fullListDue = !this.state.pageToken || this.state.needsFullList ||
      this.serverNow() - (this.state.lastFullListAt ?? 0) >= FULL_LIST_EVERY_MS;
    let changed = false;
    if (!fullListDue) {
      try {
        let token = this.state.pageToken;
        for (;;) {
          const page = await this.drive.changes(token);
          for (const change of page.changes) {
            // This device's own uploads and removals come back here too; only what it did not
            // know already counts as something moving (and shows "Syncing").
            const known = this.state.files[change.fileId];
            if (change.removed || !change.file) {
              changed ||= Boolean(known);
              this.dropRecord(change.fileId);
            } else {
              changed ||= !known || known.md5 !== change.file.md5Checksum || known.name !== change.file.name;
              this.upsertRecord(change.file);
            }
          }
          if (page.nextPageToken) {
            token = page.nextPageToken;
          } else {
            this.state.pageToken = page.newStartPageToken ?? token;
            break;
          }
        }
        return changed;
      } catch (error) {
        if (!(error instanceof InvalidPageTokenError)) {
          throw error;
        }
      }
    }
    const token = await this.drive.startPageToken();
    const files = await this.drive.listAll();
    const listed = new Set(files.map((file) => file.id));
    const before = canonicalJson(Object.keys(this.state.files).sort());
    for (const record of this.records()) {
      // A file this device made a moment ago may not be listed yet; it stays until Drive says
      // it was removed.
      if (!listed.has(record.id) && !(record.ownUntil && this.serverNow() < record.ownUntil)) {
        this.dropRecord(record.id);
      }
    }
    for (const file of files) {
      this.upsertRecord(file);
    }
    this.state.pageToken = token;
    this.state.needsFullList = false;
    this.state.lastFullListAt = this.serverNow();
    return before !== canonicalJson(Object.keys(this.state.files).sort()) || changed;
  }

  // Records a file this device just wrote, so it counts before Drive lists it.
  recordOwnFile(file, extra = {}) {
    this.noteServerTime(file);
    return this.upsertRecord(file, { ownUntil: this.serverNow() + 10 * MINUTE, status: "ok", ...extra });
  }

  async removeFile(fileId) {
    await this.drive.remove(fileId);
    this.dropRecord(fileId);
  }

  // ---- Reading files --------------------------------------------------------------------------

  markUnreadable(record, error) {
    if (error?.name === "VaultOtherVaultError") {
      record.status = "other-vault";
    } else if (error?.name === "VaultUnknownKeyError") {
      record.status = "unknown-key";
      this.vaultRecheck = true;
    } else if (error?.newerFormat) {
      record.status = "newer";
    } else {
      record.status = "corrupt";
    }
  }

  // Downloads and decrypts one file into the table: a version's vector, parents and writer (its
  // content in contentCache), or a control file's value. Returns false when it cannot be read.
  async readRecord(record) {
    if (record.status === "ok" && (record.meta || !VERSION_KINDS.has(record.kind))) {
      return true;
    }
    if (record.status && record.status !== "ok") {
      return false;
    }
    let data;
    try {
      data = await this.drive.get(record.id);
    } catch (error) {
      if (error instanceof DriveNotFoundError) {
        this.dropRecord(record.id);
        return false;
      }
      throw error;
    }
    record.keyId = this.vault.fileKeyId(data);
    const id = record.kind === "vault-closed" ? this.state.vaultId : record.kind === "rotate-lock" ? "rotate-lock" : record.itemId;
    let value;
    try {
      value = this.vault.decryptJson(this.keyring, { kind: record.kind, id }, data);
    } catch (error) {
      this.markUnreadable(record, error);
      return false;
    }
    if (VERSION_KINDS.has(record.kind)) {
      const valid = value.hash === record.hash && value.content && typeof value.content === "object" &&
        value.content.id === record.itemId && noteHash(value.content) === record.hash &&
        value.vv && typeof value.vv === "object" && Object.values(value.vv).every(Number.isInteger);
      if (!valid) {
        record.status = "corrupt";
        return false;
      }
      record.meta = {
        vv: value.vv,
        parents: Array.isArray(value.parents) ? value.parents : [],
        writtenBy: typeof value.writtenBy === "string" ? value.writtenBy : null,
        // Written by a newer app (8.1): taken in, never merged.
        ...(isReadOnlyItem(value.content) ? { readOnly: true } : {}),
      };
      this.contentCache.set(record.id, value.content);
    } else {
      record.meta = value;
    }
    record.status = "ok";
    return true;
  }

  async readRecords(records) {
    const unread = records.filter((record) => !record.status || (record.status === "ok" && VERSION_KINDS.has(record.kind) && !record.meta));
    for (let start = 0; start < unread.length; start += DOWNLOAD_BATCH) {
      await Promise.all(unread.slice(start, start + DOWNLOAD_BATCH).map((record) => this.readRecord(record)));
    }
  }

  async versionContent(fileId) {
    if (this.contentCache.has(fileId)) {
      return this.contentCache.get(fileId);
    }
    const record = this.state.files[fileId];
    if (!record) {
      return null;
    }
    record.status = null;
    record.meta = null;
    return (await this.readRecord(record)) ? this.contentCache.get(fileId) : null;
  }

  // ---- Intents (3장) --------------------------------------------------------------------------

  // Intents of this vault; any other vault's are dropped unread.
  currentIntents() {
    const intents = this.local.readIntents();
    const current = intents.filter((intent) => intent.vaultId === this.state?.vaultId);
    if (current.length !== intents.length) {
      this.local.writeIntents(current);
    }
    return current;
  }

  addIntent(intent) {
    return this.local.addIntent({ ...intent, vaultId: this.state.vaultId });
  }

  // ---- Connecting (3.3, 3.4, 5.5) ---------------------------------------------------------------

  // `startEmpty`: the user confirmed starting with an account that has no NotePane data although
  // this device synced with another account before (7.3); the account signed in a moment ago is used.
  // Disconnect while this runs cancels it (disconnect waits for it to stop, see there).
  async connect(options = {}) {
    if (this.connecting) {
      return this.connecting;
    }
    this.connectCancelled = false;
    this.connecting = this.connectNow(options);
    try {
      return await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  async connectNow({ startEmpty = false }) {
    if (!this.available) {
      return { ok: false, error: { code: "unavailable", message: LABELS.unavailable } };
    }
    if (this.isConnected() && this.phase !== "sign-in-again") {
      return { ok: true };
    }
    if (startEmpty && this.pendingEmptyAccount) {
      const account = this.pendingEmptyAccount;
      this.pendingEmptyAccount = null;
      try {
        return await this.startWithAccount(account, { startEmpty: true });
      } catch (error) {
        this.error = roundError(error);
        this.emitStatus();
        return { ok: false, error: this.error };
      }
    }
    const pinned = this.state?.accountId ?? null;
    this.phase = "signing-in";
    this.error = null;
    this.message = null;
    this.emitStatus();
    let account;
    try {
      account = await this.auth.signIn(pinned ? { expectedAccountId: pinned, loginHint: this.state.email } : {});
    } catch (error) {
      this.phase = this.isConnected() ? "sign-in-again" : null;
      this.error = signInError(error);
      this.emitStatus();
      return { ok: false, error: this.error };
    }
    if (this.isConnected()) {
      // Signed in again as the pinned account: sync goes on.
      this.phase = null;
      this.schedule(0);
      this.emitStatus();
      return { ok: true };
    }
    try {
      return await this.startWithAccount(account);
    } catch (error) {
      this.phase = null;
      this.pendingJoin = null;
      this.error = roundError(error);
      this.emitStatus();
      return { ok: false, error: this.error };
    }
  }

  async startWithAccount(account, { startEmpty = false } = {}) {
    const files = await this.drive.listAll();
    const vaults = files.filter((file) => file.name === VAULT_FILE);
    let creating = this.readCreatingVault();
    // A vault.bin this device made before it was stopped (quit, Cancel, a failure): it goes on
    // with the keyring and code it kept for it.
    const ownLeftover = Boolean(creating) && vaults.some((file) => file.id === creating.vaultFileId);
    if (vaults.length && !ownLeftover) {
      if (creating) {
        this.secrets.update({ syncCreatingVault: null });
      }
      return this.joinOrAskForCode(account, firstVault(vaults), null);
    }
    const lastAccountId = this.local.lastAccountId();
    if (!creating && !startEmpty && lastAccountId && lastAccountId !== account.accountId) {
      // Another account than this device synced with, and an empty one: asked once more (7.3).
      this.pendingEmptyAccount = account;
      this.phase = null;
      this.error = {
        code: "empty-account",
        message: "This Google account has no NotePane data. Start syncing with it?",
        email: account.email,
      };
      this.emitStatus();
      return { ok: false, error: this.error };
    }
    // The first device (5.5): the keyring is kept before vault.bin exists, so a vault.bin on Drive
    // always has its keyring on this device; then wait, and look again. A new vault is the
    // account's, with no recovery code; extra protection is turned on later in Settings › Sync.
    if (!creating) {
      const created = this.vault.createVault();
      const [vaultFileId] = await this.drive.generateIds(1);
      creating = {
        vaultFileId,
        keyring: this.vault.serializeKeyring(created.keyring),
        recoveryCode: created.recoveryCode,
        vaultFile: created.vaultFile.toString("base64"),
      };
      this.secrets.update({ syncCreatingVault: creating });
    }
    try {
      if (!ownLeftover) {
        const vaultFile = await this.drive.create({
          id: creating.vaultFileId,
          name: VAULT_FILE,
          data: Buffer.from(creating.vaultFile, "base64"),
        });
        this.noteServerTime(vaultFile);
      }
      await this.sleep(VAULT_SETTLE_MS);
      if (this.connectCancelled) {
        await this.abandonVault(creating);
        this.phase = null;
        this.error = { code: "sign-in-cancelled", message: "Connecting was cancelled." };
        return { ok: false, error: this.error };
      }
      const winner = firstVault((await this.drive.listAll()).filter((file) => file.name === VAULT_FILE));
      if (winner && winner.id !== creating.vaultFileId) {
        await this.abandonVault(creating);
        return this.joinOrAskForCode(account, winner, "Another device just started syncing. Enter that device's recovery code.");
      }
    } catch (error) {
      // Nobody else can open this vault.bin yet: it goes. When even that fails, the kept keyring
      // and code finish it on the next connect.
      await this.abandonVault(creating).catch(() => {});
      throw error;
    }
    const keyring = this.vault.parseKeyring(creating.keyring);
    const recoveryCode = creating.recoveryCode ?? null;
    this.saveKeys(keyring, recoveryCode);
    this.secrets.update({ syncCreatingVault: null });
    // Only a vault with a recovery code waits for the code to be saved.
    this.beginConnection(account, keyring.vaultId, creating.vaultFileId, { codeSaved: recoveryCode === null });
    await this.runRound({ flush: true });
    return { ok: true };
  }

  // The first vault this device began making, as kept in secrets.json, or null.
  readCreatingVault() {
    const creating = this.secrets.read()?.syncCreatingVault;
    return creating && typeof creating.vaultFileId === "string" && creating.keyring && creating.vaultFile
      && (creating.recoveryCode === null || creating.recoveryCode === undefined || typeof creating.recoveryCode === "string")
      ? creating
      : null;
  }

  async abandonVault(creating) {
    await this.drive.remove(creating.vaultFileId);
    this.secrets.update({ syncCreatingVault: null });
  }

  askForCode(account, vaultFile, message) {
    this.pendingJoin = { account, vaultFileId: vaultFile.id };
    this.phase = "needs-code";
    this.message = message;
    this.emitStatus();
    return { ok: true, needsCode: true };
  }

  // Joins an existing vault: at once when it is the account's, or after its recovery code when it
  // has extra protection.
  async joinOrAskForCode(account, vaultFile, message) {
    let header;
    try {
      header = this.vault.readVaultHeader(await this.drive.get(vaultFile.id));
    } catch (error) {
      if (!error?.newerFormat) {
        throw error;
      }
      this.pendingJoin = { account, vaultFileId: vaultFile.id };
      this.phase = "update-to-sync";
      this.emitStatus();
      return { ok: false, error: { code: "update", message: LABELS["update-to-sync"] } };
    }
    if (header.protected) {
      return this.askForCode(account, vaultFile, message);
    }
    this.pendingJoin = { account, vaultFileId: vaultFile.id };
    return this.enterRecoveryCode(null);
  }

  // A fresh connection to `vaultId`: a new device ID so no old record of this device applies
  // (7.1), no bases from any earlier vault (7.3), and a safety copy of this device's notes (5.5).
  beginConnection(account, vaultId, vaultFileId, { codeSaved }) {
    this.local.clearConnection();
    this.local.rememberAccount(account.accountId);
    this.store.setDeviceId(randomUUID());
    this.state = {
      vaultId,
      accountId: account.accountId,
      email: account.email,
      vaultFileId,
      pageToken: null,
      files: {},
      bases: {},
      assetUnusedSince: {},
      kept: [],
      pendingDeletions: null,
      approvedDeletions: [],
      joining: true,
      joinReport: emptyJoinReport(this.writeSafetyCopy()),
      codeSaved,
      lastSyncedAt: null,
    };
    this.deviceFileMd5 = null;
    this.pendingJoin = null;
    this.phase = null;
    this.message = null;
    this.error = null;
    this.saveState();
  }

  writeSafetyCopy() {
    const stamp = new Date(this.clock.now()).toISOString().replaceAll(":", "-");
    const filePath = path.join(this.safetyCopyDirectory, `NotePane before sync ${stamp}.json`);
    try {
      fs.mkdirSync(this.safetyCopyDirectory, { recursive: true });
      writeJsonFile(filePath, this.store.createBackup());
      return filePath;
    } catch (error) {
      this.log.error?.("[NotePane] The safety copy before sync could not be written:", error);
      return null;
    }
  }

  // The recovery code: joining a vault, or the new code after another device changed the key or
  // turned on extra protection. `null` joins a vault of the account, which needs no code.
  async enterRecoveryCode(text) {
    let code = null;
    if (text !== null) {
      try {
        code = this.vault.normalizeRecoveryCode(text);
      } catch {
        return { ok: false, error: "wrong-code" };
      }
    }
    const vaultFileId = this.pendingJoin?.vaultFileId ?? this.state?.vaultFileId;
    if (!vaultFileId) {
      return { ok: false, error: "not-connected" };
    }
    let opened;
    try {
      opened = this.vault.openVault(await this.drive.get(vaultFileId), code);
    } catch (error) {
      if (error instanceof this.vault.VaultCodeError) {
        return { ok: false, error: "wrong-code" };
      }
      if (error?.newerFormat) {
        this.phase = "update-to-sync";
        this.emitStatus();
        return { ok: false, error: "update" };
      }
      this.error = roundError(error);
      this.emitStatus();
      return { ok: false, error: this.error.code };
    }
    // The code is kept only for a vault that needs it.
    const keptCode = opened.protected ? code : null;
    if (this.isConnected() && opened.vaultId === this.state.vaultId) {
      // A key change elsewhere (3.4-5): the new keyring joins the old keys kept here.
      this.saveKeys(this.vault.mergeKeyrings(this.keyring, opened.keyring), keptCode);
      this.phase = null;
      this.message = null;
      await this.runRound({ flush: true });
      return { ok: true };
    }
    const account = this.pendingJoin?.account ?? { accountId: this.state?.accountId, email: this.state?.email };
    this.saveKeys(opened.keyring, keptCode);
    this.beginConnection(account, opened.vaultId, vaultFileId, { codeSaved: true });
    await this.runRound({ flush: true });
    return { ok: true, joinResult: this.state?.joinResult ?? null };
  }

  confirmCodeSaved() {
    if (this.isConnected()) {
      this.state.codeSaved = true;
      this.saveState();
    }
    return this.emitStatus();
  }

  showRecoveryCode() {
    return this.isConnected() ? { code: this.recoveryCode } : { code: null };
  }

  dismissPrompt() {
    this.local.dismissPrompt();
    return this.emitStatus();
  }

  // Forgets this device's connection; the notes stay (3.3). Google's token is not revoked, and with
  // `keepTokens` (another vault took this one's place) it stays to join that vault.
  forgetConnection({ phase = null, message = null, keepTokens = false } = {}) {
    if (!keepTokens) {
      this.auth?.forgetTokens?.();
    }
    this.secrets.update({ syncKeyring: null, syncRecoveryCode: null, syncVaultId: null });
    this.local.clearConnection();
    this.state = null;
    this.keyring = null;
    this.recoveryCode = null;
    this.pendingJoin = null;
    this.vaultKeyring = null;
    this.contentCache.clear();
    this.waiting.clear();
    this.unreadableCount = 0;
    this.missingAssetCount = 0;
    this.lastRoundOk = false;
    this.phase = phase;
    this.message = message;
    this.error = null;
  }

  async disconnect() {
    if (this.connecting) {
      // A connect in progress stops first: during sign-in, or after it, when it takes back the
      // vault.bin it just made. Its tokens go only once it has stopped.
      this.connectCancelled = true;
      this.auth?.cancelSignIn?.();
      await this.connecting.catch(() => {});
    }
    if (this.isConnected() && !this.phase) {
      try {
        await this.runRound({ flush: true });
      } catch {
        // Disconnecting does not wait for Drive.
      }
    }
    await this.enqueue(() => this.forgetConnection());
    this.emitStatus();
    return { ok: true };
  }

  // ---- Rounds ---------------------------------------------------------------------------------

  // Runs a round after `delay`, unless one is due sooner already.
  schedule(delay) {
    if (this.stopped || !this.started) {
      return;
    }
    const at = this.clock.now() + Math.max(0, delay);
    if (this.timer && this.timerAt <= at) {
      return;
    }
    if (this.timer) {
      this.clock.clearTimeout(this.timer);
    }
    this.timerAt = at;
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      this.runRound().catch((error) => this.log.error?.("[NotePane] Sync failed:", error));
    }, Math.max(0, delay));
    this.timer?.unref?.();
  }

  // How often to look at Drive, by whether a NotePane window is in front.
  pollRange() {
    return this.focused ? [POLL_FOCUSED_MIN_MS, POLL_FOCUSED_MAX_MS] : [POLL_MIN_MS, POLL_MAX_MS];
  }

  // The app came forward or went back (3.3).
  setFocused(focused) {
    this.focused = focused;
    if (focused) {
      this.pollDelay = POLL_FOCUSED_MIN_MS;
      this.schedule(0);
    } else {
      this.pollDelay = Math.max(this.pollDelay, POLL_MIN_MS);
      this.flush();
    }
  }

  // Something was saved here: sync once typing pauses. `noteId` names the note whose content
  // changed, so its upload waits for the pause (UPLOAD_IDLE_MS); other changes go up then too.
  noteChanged(noteId = null) {
    if (!this.isConnected()) {
      return;
    }
    if (noteId) {
      const now = this.clock.now();
      this.lastEditAt.set(noteId, now);
      if (!this.firstEditAt.has(noteId)) {
        this.firstEditAt.set(noteId, now);
      }
    }
    this.pollDelay = this.pollRange()[0];
    this.schedule(UPLOAD_IDLE_MS);
    this.emitStatus();
  }

  // Uploads every pending edit now (note switched, window went back, quitting).
  flush() {
    return this.isConnected() ? this.runRound({ flush: true }) : Promise.resolve();
  }

  async syncNow() {
    if (!this.isConnected()) {
      return this.getStatus();
    }
    this.phase = ["offline", "drive-full", "data-missing"].includes(this.phase) ? null : this.phase;
    await this.runRound({ flush: true });
    return this.getStatus();
  }

  // Runs `action` after everything already in the queue (rounds and user actions).
  enqueue(action) {
    const run = this.queue.then(action);
    this.queue = run.catch(() => {});
    return run;
  }

  // A user's sync action in the queue, with the status and polling picked up after it.
  async runAction(action) {
    try {
      return await this.enqueue(action);
    } finally {
      this.afterRounds();
    }
  }

  afterRounds() {
    if (this.joinAfterRound) {
      // A vault of the account took this one's place: joined without a code (checkVault).
      this.joinAfterRound = false;
      this.enterRecoveryCode(null).catch((error) => this.log.error?.("[NotePane] Joining the new vault failed:", error));
    }
    this.emitStatus();
    if (this.isConnected() && !["needs-code", "new-code", "turned-off", "update-to-sync"].includes(this.phase)) {
      // An edit held back by UPLOAD_GAP_MS goes up the moment its gap ends, not at the next poll.
      const uploadIn = this.uploadDueAt === null ? Infinity : Math.max(0, this.uploadDueAt - this.clock.now());
      this.schedule(Math.min(this.pollDelay, uploadIn));
    }
  }

  // One round at a time; a request during a round runs another one after it.
  runRound({ flush = false } = {}) {
    this.flushRequested ||= flush;
    if (this.running) {
      this.runAgain = true;
      return this.running;
    }
    this.running = this.enqueue(async () => {
      do {
        this.runAgain = false;
        const roundFlush = this.flushRequested;
        this.flushRequested = false;
        await this.round({ flush: roundFlush });
      } while (this.runAgain && this.isConnected() && !this.phase);
    }).finally(() => {
      this.running = null;
      this.afterRounds();
    });
    return this.running;
  }

  saveState() {
    if (this.state) {
      this.local.writeState(this.state);
    }
  }

  async round({ flush }) {
    if (!this.isConnected() || ["needs-code", "new-code", "turned-off", "update-to-sync", "signing-in"].includes(this.phase)) {
      return;
    }
    // "Syncing…" shows only once this round has something to move, not for every idle look at Drive.
    this.transferring = false;
    const context = {
      flush,
      changedNoteIds: new Set(),
      createdNoteIds: new Set(),
      removedNoteIds: new Set(),
      changedFolders: false,
      pendingDeletes: [],
      activity: false,
      uploadLater: false,
      uploadDueAt: null,
    };
    try {
      context.activity = await this.refreshFiles();
      if (context.activity) {
        this.transferring = true;
        this.emitStatus();
      }
      if (!(await this.checkVault())) {
        return;
      }
      await this.readControlFiles(context);
      if (!this.isConnected()) {
        return;
      }
      await this.resumeIntents(context);
      await this.syncKind("folder", context);
      await this.syncKind("note", context);
      await this.applyDeletions(context);
      await this.syncAssets(context);
      await this.writeDeviceFile();
      await this.continueRotation();
      await this.reencryptOwnFiles();
      await this.cleanUp();
      await this.refreshStorage();
      if (this.state.joining) {
        this.finishJoin();
      }
      if (this.leaving) {
        const message = this.leaving;
        this.leaving = null;
        this.forgetConnection({ message });
        return;
      }
      this.lastRoundOk = true;
      this.failingSince = null;
      this.phase = null;
      this.error = null;
      this.state.lastSyncedAt = this.clock.now();
      const [pollMin, pollMax] = this.pollRange();
      this.pollDelay = context.activity ? pollMin : Math.min(this.pollDelay * 2, pollMax);
      this.uploadDueAt = context.uploadLater ? context.uploadDueAt : null;
    } catch (error) {
      this.handleRoundError(error);
    } finally {
      this.transferring = false;
      if (this.state) {
        this.saveState();
      }
      this.contentCache.clear();
      this.notifyNotes(context);
    }
  }

  handleRoundError(error) {
    this.lastRoundOk = false;
    if (error instanceof DriveAuthError || error instanceof SignInRequiredError) {
      this.phase = "sign-in-again";
    } else if (error instanceof DriveQuotaError) {
      this.phase = "drive-full";
    } else if (error instanceof DriveNetworkError) {
      this.phase = "offline";
      this.failingSince ??= this.clock.now();
    } else if (isRetryable(error) || error instanceof DriveChecksumError) {
      this.failingSince ??= this.clock.now();
      if (this.clock.now() - this.failingSince >= OFFLINE_AFTER_MS) {
        this.phase = "offline";
      }
      this.pollDelay = this.pollRange()[0];
    } else {
      this.error = roundError(error);
      this.log.error?.("[NotePane] Sync round failed:", error);
    }
  }

  notifyNotes(context) {
    const noteIds = [...new Set([...context.changedNoteIds, ...context.createdNoteIds, ...context.removedNoteIds])];
    if (noteIds.length || context.changedFolders) {
      this.events.notesChanged?.({
        noteIds,
        createdNoteIds: [...context.createdNoteIds],
        removedNoteIds: [...context.removedNoteIds],
      });
    }
  }

  // ---- The vault (3.4, 7.2) ---------------------------------------------------------------------

  // Checked before anything is uploaded in a round. Returns false when sync has to stop.
  async checkVault() {
    for (const record of this.recordsOfKind("vault-closed")) {
      await this.readRecord(record);
      if (record.status === "ok" && record.meta?.id === this.state.vaultId) {
        this.forgetConnection({
          phase: "turned-off",
          message: "Sync was turned off from another device. Your notes are still here.",
        });
        return false;
      }
    }
    let data = await this.getOrNull(this.state.vaultFileId);
    if (!data) {
      const listed = this.recordByName(VAULT_FILE);
      if (listed) {
        this.state.vaultFileId = listed.id;
        data = await this.getOrNull(listed.id);
      }
    }
    if (!data) {
      // Looked at twice by its file ID before sync stops; the keys stay (7.2).
      data = await this.getOrNull(this.state.vaultFileId);
      if (!data) {
        this.phase = "data-missing";
        this.message = "The sync data on Google Drive is missing. Restore it from this device, or disconnect.";
        return false;
      }
    }
    let header;
    try {
      header = this.vault.readVaultHeader(data);
    } catch (error) {
      if (error?.newerFormat) {
        this.phase = "update-to-sync";
        return false;
      }
      throw error;
    }
    if (header.vaultId !== this.state.vaultId) {
      // Another vault took this one's place (its data was deleted and sync started again): one of
      // the account is joined once this round ends, one with extra protection asks for its code.
      const account = { accountId: this.state.accountId, email: this.state.email };
      const vaultFileId = this.state.vaultFileId;
      this.forgetConnection({ keepTokens: true });
      this.pendingJoin = { account, vaultFileId };
      if (header.protected) {
        this.phase = "needs-code";
        this.message = "Sync was started again from another device. Enter its recovery code.";
      } else {
        this.phase = "signing-in";
        this.joinAfterRound = true;
      }
      return false;
    }
    let opened;
    try {
      opened = this.vault.openVault(data, this.recoveryCode);
    } catch (error) {
      if (error instanceof this.vault.VaultCodeError) {
        this.phase = "new-code";
        this.message = this.recoveryCode
          ? "The encryption key was changed on another device. Enter the new recovery code."
          : "Extra protection was turned on on another device. Enter its recovery code to keep syncing.";
        return false;
      }
      if (error?.newerFormat) {
        this.phase = "update-to-sync";
        return false;
      }
      throw error;
    }
    this.vaultKeyring = opened.keyring;
    const merged = this.vault.mergeKeyrings(this.keyring, opened.keyring);
    // Extra protection turned off on another device: the code is no longer needed here.
    const code = opened.protected ? this.recoveryCode : null;
    if (code !== this.recoveryCode
      || canonicalJson(this.vault.serializeKeyring(merged)) !== canonicalJson(this.vault.serializeKeyring(this.keyring))) {
      this.saveKeys(merged, code);
    }
    if (this.vaultRecheck) {
      this.vaultRecheck = false;
      for (const record of this.records().filter((item) => item.status === "unknown-key")) {
        record.status = null;
      }
    }
    if (this.phase === "data-missing") {
      this.phase = null;
      this.message = null;
    }
    return true;
  }

  async getOrNull(fileId) {
    if (!fileId) {
      return null;
    }
    try {
      return await this.drive.get(fileId);
    } catch (error) {
      if (error instanceof DriveNotFoundError) {
        return null;
      }
      throw error;
    }
  }

  // "Restore sync data" (7.2): vault.bin again under the same vault ID, and this device's notes
  // uploaded again as the round finds their files missing.
  async restoreSyncData() {
    return this.runAction(async () => {
      if (!this.isConnected() || this.phase !== "data-missing") {
        return { ok: false };
      }
      const sealed = this.vault.rewrapVault({ keyring: this.keyring, recoveryCode: this.recoveryCode, protect: this.recoveryCode !== null });
      const vaultFileId = await this.takeFileId();
      const file = await this.drive.create({ id: vaultFileId, name: VAULT_FILE, data: sealed.vaultFile });
      this.recordOwnFile(file);
      this.state.vaultFileId = vaultFileId;
      this.state.needsFullList = true;
      for (const note of this.store.listAllNotes()) {
        // Every note goes up again from this device.
        this.lastUploadAt.delete(note.id);
      }
      this.phase = null;
      this.message = null;
      await this.round({ flush: true });
      return { ok: true };
    });
  }

  // ---- Devices (7.1) and other control files ------------------------------------------------

  async readControlFiles(context) {
    await this.readRecords(this.records().filter((record) => CONTROL_KINDS.has(record.kind) && record.kind !== "vault-closed"));
    const myId = this.store.getDeviceId();
    if (this.recordsOf("revoked", myId).some((record) => record.status === "ok")) {
      // Removed from another device: this round still uploads what it can, then disconnects.
      this.leaving = "This device was removed from sync on another device. Your notes are still here.";
    }
    const own = this.recordsOf("device", myId)[0];
    if (own && this.deviceFileMd5 && own.md5 !== this.deviceFileMd5 && own.status === "ok" && own.meta?.nonce !== this.nonce) {
      // Another copy of this device is running with the same ID: this one takes a new ID.
      this.adoptNewDeviceId();
    }
  }

  adoptNewDeviceId() {
    this.store.setDeviceId(randomUUID());
    this.deviceFileMd5 = null;
    this.state.deviceFileId = null;
  }

  revokedDeviceIds() {
    return new Set(this.recordsOfKind("revoked").filter((record) => record.status === "ok").map((record) => record.itemId));
  }

  listDevicesNow() {
    const revoked = this.revokedDeviceIds();
    const myId = this.store.getDeviceId();
    const devices = this.recordsOfKind("device")
      .filter((record) => record.status === "ok" && !revoked.has(record.itemId) && record.itemId !== myId)
      .map((record) => ({
        id: record.itemId,
        name: record.meta.name ?? "Unknown device",
        isThisDevice: false,
        lastSyncedAt: record.modifiedTime || null,
      }));
    devices.unshift({
      id: myId,
      name: this.store.getDeviceName(),
      isThisDevice: true,
      lastSyncedAt: this.state?.lastSyncedAt ?? null,
    });
    return devices;
  }

  listDevices() {
    return this.isConnected() ? this.listDevicesNow() : [];
  }

  async removeDevice(deviceId) {
    return this.runAction(async () => {
      if (!this.isConnected() || deviceId === this.store.getDeviceId()) {
        return { ok: false, error: "not-allowed" };
      }
      const data = this.vault.encryptJson(this.keyring, { kind: "revoked", id: deviceId }, { id: deviceId, by: this.store.getDeviceId() });
      const file = await this.drive.create({ id: await this.takeFileId(), name: `revoked-${deviceId}.bin`, data });
      this.recordOwnFile(file, { meta: { id: deviceId, by: this.store.getDeviceId() } });
      this.saveState();
      return { ok: true };
    });
  }

  // The assets this device uses (6.4): its notes, trash, recently deleted notes, history and
  // settings, as sha256 hashes with their extensions.
  usedAssets() {
    const urls = new Set(this.store.listReferencedAssetUrls());
    const assets = new Map();
    for (const url of urls) {
      const parsed = parseAssetUrl(url);
      if (parsed) {
        assets.set(parsed.hash, url);
      }
    }
    return assets;
  }

  // device-<id>.bin: written on the first round of every run (a new nonce), when this device's
  // asset list changes, and at least weekly (3.3).
  async writeDeviceFile() {
    const myId = this.store.getDeviceId();
    const assets = [...this.usedAssets().keys()].sort();
    const own = this.state.deviceFileId ? this.state.files[this.state.deviceFileId] : null;
    const due = !this.deviceFileMd5 || !own || canonicalJson(assets) !== canonicalJson(this.state.deviceAssets ?? []) ||
      this.serverNow() - (own?.modifiedTime ?? 0) >= DEVICE_REFRESH_MS;
    if (!due) {
      return;
    }
    const value = { id: myId, name: this.store.getDeviceName(), nonce: this.nonce, assets };
    const data = this.vault.encryptJson(this.keyring, { kind: "device", id: myId }, value);
    let file;
    if (own && own.itemId === myId) {
      try {
        file = await this.drive.update(own.id, data);
      } catch (error) {
        if (!(error instanceof DriveNotFoundError)) {
          throw error;
        }
      }
    }
    if (!file) {
      file = await this.drive.create({ id: await this.takeFileId(), name: `device-${myId}.bin`, data });
    }
    this.recordOwnFile(file, { meta: value, keyId: this.keyring.currentKeyId });
    this.state.deviceFileId = file.id;
    this.state.deviceAssets = assets;
    this.deviceFileMd5 = file.md5Checksum;
  }

  // ---- Intents left from an earlier round (6.1, 6.3, 5.4) ----------------------------------------

  async resumeIntents(context) {
    for (const intent of this.currentIntents()) {
      if (intent.type === "purge") {
        await this.executeDeletion(intent, "deleted");
      } else if (intent.type === "deleteFolder") {
        await this.executeDeletion(intent, "deleted-folder");
      } else if (intent.type === "undelete") {
        for (const record of this.recordsOf(intent.kind === "folder" ? "deleted-folder" : "deleted", intent.itemId)) {
          await this.removeFile(record.id);
        }
        this.local.removeIntent(intent.id);
      } else if (intent.type === "choose") {
        this.executeChoice(intent, context);
        this.local.removeIntent(intent.id);
      }
    }
  }

  // Called just before the user deletes a note for good here (6.1): the intent is written first.
  recordPurge(note) {
    const base = this.validBase(note);
    if (!this.isConnected() || !base) {
      return;
    }
    this.addIntent({ type: "purge", itemId: note.id, vv: base.vv, hash: base.hash });
    this.schedule(0);
  }

  // Called just before the user deletes a folder here (6.3).
  recordFolderDelete(folder) {
    const base = this.validBase(folder);
    if (!this.isConnected() || !base) {
      return;
    }
    this.addIntent({ type: "deleteFolder", itemId: folder.id, vv: base.vv, hash: base.hash, parentId: folder.parentId ?? null });
    this.schedule(0);
  }

  // The deletion record, then the removal of the versions it holds, then the intent (6.1).
  async executeDeletion(intent, kind) {
    const existing = this.recordsOf(kind, intent.itemId).filter((record) => record.status === "ok");
    const vv = existing.reduce((vector, record) => maxVector(vector, record.meta.vv), intent.vv);
    const value = {
      id: intent.itemId,
      vv,
      hash: intent.hash,
      device: this.store.getDeviceId(),
      ...(kind === "deleted-folder" ? { parentId: intent.parentId ?? null } : {}),
    };
    const data = this.vault.encryptJson(this.keyring, { kind, id: intent.itemId }, value);
    let file = null;
    if (existing[0]) {
      try {
        file = await this.drive.update(existing[0].id, data);
      } catch (error) {
        if (!(error instanceof DriveNotFoundError)) {
          throw error;
        }
      }
    }
    if (!file) {
      file = await this.drive.create({ id: await this.takeFileId(), name: `${kind}-${intent.itemId}.bin`, data });
    }
    this.recordOwnFile(file, { meta: value, keyId: this.keyring.currentKeyId });
    const versionKind = kind === "deleted" ? "note" : "folder";
    await this.readRecords(this.recordsOf(versionKind, intent.itemId));
    for (const record of this.recordsOf(versionKind, intent.itemId)) {
      if (record.status === "ok" && vectorWithin(record.meta.vv, vv)) {
        await this.removeFile(record.id);
      }
    }
    this.local.removeIntent(intent.id);
  }

  // Whether Drive holds a deletion record for a note ID (6.5: a backup brings that ID in anew).
  isDeletedNoteId(noteId) {
    return this.isConnected() && this.deletionOf("deleted", noteId) !== null;
  }

  // The deletion record of an item: their vectors' maximum when there are several.
  deletionOf(kind, itemId) {
    const records = this.recordsOf(kind, itemId).filter((record) => record.status === "ok");
    if (!records.length) {
      return null;
    }
    const newest = [...records].sort((a, b) => b.modifiedTime - a.modifiedTime)[0];
    return {
      records,
      vv: records.reduce((vector, record) => maxVector(vector, record.meta.vv), {}),
      device: newest.meta.device ?? null,
      parentId: newest.meta.parentId ?? null,
    };
  }

  // ---- Notes and folders (5.1) ------------------------------------------------------------------

  adapter(kind) {
    const { store } = this;
    return kind === "note"
      ? {
        kind,
        deletedKind: "deleted",
        get: (id) => store.getStoredNote(id),
        list: () => store.listAllNotes(),
        content: (item) => store.syncedNoteContent(item),
        apply: (content, options) => store.applySyncedNote(content, options),
        setBase: (id, base) => store.setNoteSyncBase(id, base),
      }
      : {
        kind,
        deletedKind: "deleted-folder",
        get: (id) => store.getFolder(id),
        list: () => store.listAllFolders(),
        content: (item) => store.syncedFolderContent(item),
        apply: (content, options) => store.applySyncedFolder(content, options),
        setBase: (id, base) => store.setFolderSyncBase(id, base),
      };
  }

  // A base counts only for the vault it was made in (3.1).
  validBase(item) {
    const base = item?.base;
    return base && base.vaultId === this.state?.vaultId && typeof base.hash === "string" && base.vv && typeof base.vv === "object"
      ? base
      : null;
  }

  async syncKind(kind, context) {
    const adapter = this.adapter(kind);
    await this.readRecords(this.records().filter((record) => record.kind === kind || record.kind === adapter.deletedKind));
    if (this.state.joining) {
      await this.prepareJoin(kind, context);
    }
    const done = new Set();
    // Items made during the round (version notes, renamed notes) are processed in the next pass.
    for (let pass = 0; pass < 3; pass += 1) {
      const ids = new Set([
        ...adapter.list().map((item) => item.id),
        ...this.records().filter((record) => record.kind === kind || record.kind === adapter.deletedKind).map((record) => record.itemId),
      ]);
      const todo = [...ids].filter((id) => !done.has(id)).sort(compareText);
      if (!todo.length) {
        break;
      }
      for (const id of todo) {
        done.add(id);
        await this.processItem(adapter, id, context);
      }
    }
  }

  // The heads among an item's readable version files, after dropping duplicates (5.1-1): of
  // files with the same hash and vector the one under the current key stays, else the smallest ID.
  // A version a head file holds is removed too: the head has all of it, so this finishes a merge
  // or upload that stopped before its old files went (5.1-5).
  async headsOf(kind, itemId) {
    const records = this.recordsOf(kind, itemId).filter((record) => record.status === "ok" && record.meta);
    const byVersion = new Map();
    for (const record of [...records].sort((a, b) => compareText(a.id, b.id))) {
      const key = `${record.hash}:${canonicalJson(record.meta.vv)}`;
      const kept = byVersion.get(key);
      if (!kept) {
        byVersion.set(key, record);
      } else if (kept.keyId !== this.keyring.currentKeyId && record.keyId === this.keyring.currentKeyId) {
        byVersion.set(key, record);
        await this.removeFile(kept.id);
      } else {
        await this.removeFile(record.id);
      }
    }
    const all = [...byVersion.values()].map((record) => ({
      fileId: record.id,
      hash: record.hash,
      vv: record.meta.vv,
      parents: record.meta.parents,
      writtenBy: record.meta.writtenBy,
      readOnly: record.meta.readOnly === true,
      modifiedTime: record.modifiedTime,
    }));
    const { heads } = selectHeads(all);
    const versions = [];
    for (const version of all) {
      if (heads.some((head) => !head.collapsed && compareVersions(head, version) === "contains")) {
        await this.removeFile(version.fileId);
      } else {
        versions.push(version);
      }
    }
    return { versions, heads };
  }

  // Whether this device wrote a version (3.1): one it uploaded or began uploading or merging.
  isOwnVersion(kind, itemId, hash, vv) {
    const own = this.state.ownVersions?.[`${kind}:${itemId}`] ?? [];
    return own.some((entry) => entry.hash === hash && sameVector(entry.vv, vv));
  }

  rememberOwnVersion(kind, itemId, hash, vv) {
    const key = `${kind}:${itemId}`;
    this.state.ownVersions ??= {};
    this.state.ownVersions[key] = [
      ...(this.state.ownVersions[key] ?? []).filter((entry) => !(entry.hash === hash && sameVector(entry.vv, vv))),
      { hash, vv },
    ];
  }

  // Own versions the base already holds need no record any more.
  forgetHeldOwnVersions(kind, itemId, base) {
    const key = `${kind}:${itemId}`;
    const own = this.state.ownVersions?.[key];
    if (!own) {
      return;
    }
    const rest = base ? own.filter((entry) => !vectorWithin(entry.vv, base.vv)) : own;
    if (rest.length) {
      this.state.ownVersions[key] = rest;
    } else {
      delete this.state.ownVersions[key];
    }
  }

  // An item whose deletion or undeletion this device wrote down while a round ran, not carried out
  // yet (6.1): left alone until its intent runs at the start of the next round, so a note deleted
  // here for good is not taken in again from Drive meanwhile.
  hasPendingDeletionIntent(kind, itemId) {
    return this.currentIntents().some((intent) => intent.itemId === itemId && (
      intent.type === "undelete" ||
      (intent.type === "purge" && kind === "note") ||
      (intent.type === "deleteFolder" && kind === "folder")));
  }

  async processItem(adapter, id, context) {
    const { kind } = adapter;
    if (this.hasPendingDeletionIntent(kind, id)) {
      return;
    }
    let local = adapter.get(id);
    const versionRecords = this.recordsOf(kind, id);
    if (versionRecords.some((record) => record.status === "newer" || record.status === "unknown-key")) {
      // A version this app cannot read yet: nothing is merged into or over it (8.1).
      return;
    }
    if (local && isReadOnlyItem(local)) {
      return;
    }
    let { versions, heads } = await this.headsOf(kind, id);

    // A version of this device it has no record of (3.1): one it began uploading is its own;
    // any other means a copy of this device wrote it, and this device takes a new ID.
    let base = this.validBase(local);
    const myId = this.store.getDeviceId();
    const ownCount = base?.vv?.[myId] ?? 0;
    this.settleLeftIntents(kind, id);
    const unknownOwn = versions.filter((version) => version.writtenBy === myId && (version.vv[myId] ?? 0) > ownCount &&
      !this.isOwnVersion(kind, id, version.hash, version.vv));
    if (unknownOwn.length) {
      this.adoptNewDeviceId();
    }
    this.forgetHeldOwnVersions(kind, id, base);

    const deletion = this.deletionOf(adapter.deletedKind, id);
    if (deletion) {
      const handled = await this.handleDeletion(adapter, id, local, base, versions, deletion, context);
      if (handled) {
        return;
      }
      ({ versions, heads } = await this.headsOf(kind, id));
    }

    if (!local) {
      if (heads.length) {
        // A note new here, or one with heads still to merge: the first head comes in as the
        // working copy, and the heads are merged as usual.
        await this.receive(adapter, id, heads[0], null, context, "interval");
        local = adapter.get(id);
        if (heads.length > 1 && local) {
          await this.mergeAllHeads(adapter, id, context);
        }
      }
      return;
    }

    if (kind === "note" && local.seedDemoContent && !base && !heads.length) {
      // Example content is not uploaded (5.5, 11장).
      return;
    }

    // Heads with the same hash and different vectors become one version (5.1-1).
    const collapsed = heads.find((head) => head.collapsed);
    if (collapsed) {
      await this.uploadCollapsed(adapter, id, collapsed);
      ({ versions, heads } = await this.headsOf(kind, id));
    }

    base = this.validBase(local);
    const edited = !base || local.hash !== base.hash;
    if (heads.some((head) => head.readOnly)) {
      // A version from a newer app (8.1) comes in when nothing here differs; it is never merged.
      if (heads.length === 1 && !edited && compareVersions(heads[0], base) === "contains") {
        await this.receive(adapter, id, heads[0], local.hash, context, "interval");
      }
      return;
    }
    // Another device already holds exactly this content: it becomes the base (5.5 같은 내용).
    if (edited) {
      const same = heads.find((head) => head.hash === local.hash && (!base || compareVersions(head, base) !== "contained"));
      if (same) {
        this.writeBaseRecord(kind, id, same, adapter.content(local).content);
        adapter.setBase(id, { vaultId: this.state.vaultId, hash: same.hash, vv: same.vv });
        if (heads.length > 1) {
          await this.mergeAllHeads(adapter, id, context);
        }
        return;
      }
    }
    const lastUploadAt = this.lastUploadAt.get(id) ?? -Infinity;
    if (edited && !context.flush && this.clock.now() - lastUploadAt < UPLOAD_GAP_MS) {
      context.uploadLater = true;
      context.uploadDueAt = Math.min(context.uploadDueAt ?? Infinity, lastUploadAt + UPLOAD_GAP_MS);
      return;
    }

    const planBase = base ?? { hash: null, vv: {} };
    const baseOnDrive = Boolean(base) && versions.some((version) => version.hash === base.hash && sameVector(version.vv, base.vv));
    const steps = planNote({ heads, base: planBase, localHash: local.hash, deviceId: this.store.getDeviceId(), baseOnDrive });
    // While the user is still typing in a note, a plain upload of it waits until the typing pauses
    // for UPLOAD_IDLE_MS, but never longer than UPLOAD_MAX_WAIT_MS after the first edit not yet
    // uploaded, so a burst of small edits goes up once. Anything that brings another device's
    // version in runs at once.
    const lastEditAt = this.lastEditAt.get(id);
    const firstEditAt = this.firstEditAt.get(id) ?? lastEditAt;
    if (
      !context.flush && lastEditAt !== undefined && steps.length === 1 && steps[0].type === "upload" &&
      this.clock.now() - lastEditAt < UPLOAD_IDLE_MS && this.clock.now() - firstEditAt < UPLOAD_MAX_WAIT_MS
    ) {
      context.uploadLater = true;
      const dueAt = Math.min(lastEditAt + UPLOAD_IDLE_MS, firstEditAt + UPLOAD_MAX_WAIT_MS);
      context.uploadDueAt = Math.min(context.uploadDueAt ?? Infinity, dueAt);
      return;
    }
    for (const step of steps) {
      if (step.type === "receive") {
        await this.receive(adapter, id, step.head, local.hash, context, "interval");
      } else if (step.type === "upload") {
        // The editor's own sync icon turns busy only while its note is really going up.
        this.uploadingIds.add(id);
        this.emitStatus();
        try {
          await this.uploadItem(adapter, id, base ? step.parents : [], step.vv, context);
          this.firstEditAt.delete(id);
        } finally {
          this.uploadingIds.delete(id);
        }
      } else if (step.type === "reupload") {
        await this.reuploadBase(adapter, id, base, context);
      } else if (step.type === "mergeLocal") {
        await this.mergeLocal(adapter, id, step, base, context);
      } else if (step.type === "mergeHeads") {
        await this.mergeAllHeads(adapter, id, context);
      }
      local = adapter.get(id);
      if (!local) {
        break;
      }
    }
  }

  // Upload and merge intents of an item left by an interrupted round (3.1 올린 뒤 기록하기 전에
  // 끊긴 것): the version may be on Drive, so it counts as this device's own; the item is planned
  // again from what Drive holds, which finishes the merge.
  settleLeftIntents(kind, id) {
    for (const intent of this.currentIntents()) {
      if ((intent.type === "upload" || intent.type === "merge") && intent.kind === kind && intent.itemId === id) {
        if (intent.hash && intent.vv) {
          this.rememberOwnVersion(kind, id, intent.hash, intent.vv);
        }
        this.local.removeIntent(intent.id);
      }
    }
  }

  // A deletion record for an item (6.1, 6.3). Returns true when nothing more is to be done.
  async handleDeletion(adapter, id, local, base, versions, deletion, context) {
    const notHeld = versions.filter((version) => !vectorWithin(version.vv, deletion.vv));
    if (!local) {
      if (!notHeld.length) {
        for (const version of versions) {
          await this.removeFile(version.fileId);
        }
        return true;
      }
      await this.cancelDeletion(adapter, id, deletion, notHeld[0].writtenBy, context);
      return false;
    }
    if (!base) {
      // A note without a base whose ID was deleted for good elsewhere comes back under a new ID
      // (6.1 같은 ID로 다시 생긴 노트), so its fresh vector is not read as one the record holds.
      if (adapter.kind === "note") {
        const newId = randomUUID();
        this.store.renameNote(id, newId);
        context.removedNoteIds.add(id);
        context.createdNoteIds.add(newId);
        this.state.joinReport?.revived.push(local.title);
        return true;
      }
      return false;
    }
    const edited = local.hash !== base.hash;
    if (!edited && vectorWithin(base.vv, deletion.vv) && !notHeld.length) {
      for (const version of versions) {
        await this.removeFile(version.fileId);
      }
      if (adapter.kind === "note") {
        context.pendingDeletes.push({ noteId: id, deletion, hash: local.hash });
      } else {
        this.store.deleteFolder(id);
        context.changedFolders = true;
      }
      return true;
    }
    await this.cancelDeletion(adapter, id, deletion, edited ? this.store.getDeviceId() : notHeld[0]?.writtenBy, context);
    return false;
  }

  // Keeps an item another device deleted, because it was edited since (6.1 삭제 취소): the record
  // goes, the item stays (and is uploaded by the round), and the user is told.
  async cancelDeletion(adapter, id, deletion, editedBy, context) {
    for (const record of deletion.records) {
      await this.removeFile(record.id);
    }
    if (adapter.kind === "note" && this.store.getStoredNote(id)) {
      this.state.kept = [...(this.state.kept ?? []).filter((entry) => entry.noteId !== id), { noteId: id, deviceId: editedBy ?? null }];
      context.changedNoteIds.add(id);
    }
  }

  // Notes deleted for good elsewhere, moved to recently deleted, unless there are so many that
  // the user is asked first (6.2).
  async applyDeletions(context) {
    const approved = new Set(this.state.approvedDeletions ?? []);
    const deletes = context.pendingDeletes;
    if (!deletes.length) {
      if (this.state.pendingDeletions) {
        this.state.pendingDeletions = null;
      }
      return;
    }
    const total = this.store.listAllNotes().length;
    const unapproved = deletes.filter((entry) => !approved.has(entry.noteId));
    if (unapproved.length >= MASS_DELETE_MIN && unapproved.length >= MASS_DELETE_SHARE * total) {
      const deviceCounts = new Map();
      for (const entry of unapproved) {
        deviceCounts.set(entry.deletion.device, (deviceCounts.get(entry.deletion.device) ?? 0) + 1);
      }
      const deviceId = [...deviceCounts.entries()].sort((a, b) => b[1] - a[1])[0][0];
      this.state.pendingDeletions = { deviceId, noteIds: unapproved.map((entry) => entry.noteId) };
      for (const entry of deletes.filter((item) => approved.has(item.noteId))) {
        await this.moveToRecentlyDeleted(entry, context);
      }
      return;
    }
    for (const entry of deletes) {
      await this.moveToRecentlyDeleted(entry, context);
    }
    this.state.pendingDeletions = null;
    this.state.approvedDeletions = [];
    const created = this.store.ensureActiveNote();
    if (created) {
      context.createdNoteIds.add(created.id);
    }
  }

  // `hash` is the note's content when the deletion was decided: an edit saved since calls the
  // deletion off instead (6.1), so it is uploaded rather than kept only in recently deleted.
  async moveToRecentlyDeleted({ noteId, deletion, hash }, context) {
    const local = this.store.getStoredNote(noteId);
    if (!local) {
      return;
    }
    if (local.hash !== hash) {
      await this.cancelDeletion(this.adapter("note"), noteId, deletion, this.store.getDeviceId(), context);
      return;
    }
    const note = this.store.removeSyncedNote(noteId);
    const { bounds, alwaysOnTop, sortOrder, bodyHash, ...kept } = note;
    this.local.putRecentlyDeleted({ note: kept, deletedAt: this.clock.now(), deviceId: deletion.device ?? null });
    context.removedNoteIds.add(noteId);
  }

  // "Delete here too" or "Keep them here" for a paused mass deletion (6.2).
  async confirmDeletions({ deleteHere }) {
    return this.runAction(async () => {
      const pending = this.state?.pendingDeletions;
      if (!pending) {
        return { ok: false };
      }
      if (deleteHere) {
        this.state.approvedDeletions = [...pending.noteIds];
      } else {
        for (const noteId of pending.noteIds) {
          this.addIntent({ type: "undelete", kind: "note", itemId: noteId });
        }
      }
      this.state.pendingDeletions = null;
      this.saveState();
      await this.round({ flush: true });
      return { ok: true };
    });
  }

  listRecentlyDeleted() {
    const names = this.isConnected() ? this.deviceNames() : {};
    return this.local.listRecentlyDeleted()
      .map((record) => ({
        noteId: record.note.id,
        title: record.note.title,
        device: names[record.deviceId] ?? null,
        deletedAt: record.deletedAt,
        expiresAt: record.deletedAt + RECENTLY_DELETED_KEEP_MS,
      }))
      .sort((a, b) => b.deletedAt - a.deletedAt);
  }

  // Restore from "Deleted on other devices": the note comes back under its ID and is uploaded
  // again once its deletion record is gone (6.1).
  async restoreDeleted(noteId) {
    return this.runAction(async () => {
      const note = this.reviveDeleted(noteId);
      if (!note) {
        return { ok: false };
      }
      if (this.isConnected()) {
        await this.round({ flush: true });
      }
      return { ok: true, noteId: note.id };
    });
  }

  // A note in "Deleted on other devices" back in the workspace with an undelete intent, so the
  // next round takes its deletion record off Drive and uploads it again (6.1). Also used when an
  // open editor saves into a note deleted elsewhere: that edit calls the deletion off.
  reviveDeleted(noteId) {
    const record = this.local.getRecentlyDeleted(noteId);
    if (!record) {
      return null;
    }
    if (this.isConnected()) {
      this.addIntent({ type: "undelete", kind: "note", itemId: noteId });
    }
    const note = this.store.addSyncedNote(record.note);
    this.local.removeRecentlyDeleted(noteId);
    this.events.notesChanged?.({ noteIds: [note.id], createdNoteIds: [note.id], removedNoteIds: [] });
    this.schedule(0);
    return note;
  }

  // ---- Writing versions -------------------------------------------------------------------------

  writeBaseRecord(kind, itemId, version, content) {
    this.state.bases ??= {};
    this.local.writeBase(this.state.bases, {
      kind,
      itemId,
      hash: version.hash,
      vv: version.vv,
      parents: version.parents ?? [],
      writtenBy: version.writtenBy ?? null,
      content,
    }, this.clock.now());
  }

  // Uploads one version (3.3): its assets first, its base content saved, an intent, the file under
  // a file ID taken beforehand, checked by Drive's MD5; then the versions it holds are removed.
  async uploadVersion({ kind, itemId, hash, vv, parents, content, writtenBy = this.store.getDeviceId() }) {
    const existing = this.recordsOf(kind, itemId).find((record) =>
      record.hash === hash && record.status === "ok" && record.meta && sameVector(record.meta.vv, vv));
    this.writeBaseRecord(kind, itemId, { hash, vv, parents, writtenBy }, content);
    if (existing) {
      return existing;
    }
    if (kind === "note") {
      await this.uploadAssetsOf(content);
    }
    const fileId = await this.takeFileId();
    const intent = this.addIntent({ type: "upload", kind, itemId, hash, vv, fileId });
    const envelope = { format: ENVELOPE_FORMAT, id: itemId, hash, vv, parents, writtenBy, content };
    const data = this.vault.encryptJson(this.keyring, { kind, id: itemId }, envelope);
    let file;
    try {
      file = await this.drive.create({ id: fileId, name: `${kind}-${itemId}.${hash}.bin`, data });
    } catch (error) {
      if (error instanceof DriveChecksumError) {
        // Drive holds something else than was sent: it goes, and the upload is tried again later.
        await this.drive.remove(fileId);
      }
      this.local.removeIntent(intent.id);
      throw error;
    }
    const record = this.recordOwnFile(file, { meta: { vv, parents, writtenBy }, keyId: this.keyring.currentKeyId });
    this.rememberOwnVersion(kind, itemId, hash, vv);
    this.contentCache.set(file.id, content);
    this.local.removeIntent(intent.id);
    // Versions the new one holds are removed only now that it is on Drive (5.1, 3.3).
    for (const other of this.recordsOf(kind, itemId)) {
      if (other.id !== file.id && other.status === "ok" && other.meta && vectorWithin(other.meta.vv, vv) &&
        !(sameVector(other.meta.vv, vv) && other.hash !== hash)) {
        await this.removeFile(other.id);
      }
    }
    return record;
  }

  // This device's working copy as a new version on top of `parents`.
  async uploadItem(adapter, id, parents, vv, context) {
    const local = adapter.get(id);
    const { hash, content } = adapter.content(local);
    await this.uploadVersion({ kind: adapter.kind, itemId: id, hash, vv, parents, content });
    adapter.setBase(id, { vaultId: this.state.vaultId, hash, vv });
    this.lastUploadAt.set(id, this.clock.now());
    context.activity = true;
    if (this.state.joining && adapter.kind === "note") {
      this.state.joinReport.added += 1;
    }
  }

  // The base version again, when Drive lost or never showed its file (5.1-3, 6.2).
  async reuploadBase(adapter, id, base, context) {
    const local = adapter.get(id);
    const record = this.local.readBase(base.hash);
    const current = adapter.content(local);
    const content = record?.content ?? (current.hash === base.hash ? current.content : null);
    if (!content) {
      // The base content is gone here: the working copy goes up as an edit on top of it.
      await this.uploadItem(adapter, id, [{ hash: base.hash, vv: base.vv }], nextVector([base.vv], this.store.getDeviceId()), context);
      return;
    }
    await this.uploadVersion({
      kind: adapter.kind,
      itemId: id,
      hash: base.hash,
      vv: base.vv,
      parents: record?.parents ?? [],
      content,
      writtenBy: record?.writtenBy ?? this.store.getDeviceId(),
    });
    context.activity = true;
  }

  // Heads with one hash and different vectors as one version with their maximum vector (5.1-1).
  async uploadCollapsed(adapter, id, head) {
    const content = await this.versionContent(head.sources[0].fileId);
    if (!content) {
      return;
    }
    await this.uploadVersion({
      kind: adapter.kind,
      itemId: id,
      hash: head.hash,
      vv: head.vv,
      parents: head.sources.map((source) => ({ hash: source.hash, vv: source.vv })),
      content,
    });
    const local = adapter.get(id);
    const base = this.validBase(local);
    if (local && base && base.hash === head.hash) {
      adapter.setBase(id, { vaultId: this.state.vaultId, hash: head.hash, vv: head.vv });
    }
  }

  // Takes a head in as the working copy and base (5.1-3 받는다). Nothing is written when the
  // working copy changed while the head was downloaded; the next round looks again.
  async receive(adapter, id, head, expectedHash, context, history) {
    const content = await this.versionContent(head.collapsed ? head.sources[0].fileId : head.fileId);
    if (!content) {
      return false;
    }
    const local = adapter.get(id);
    if ((local?.hash ?? null) !== expectedHash || this.hasPendingDeletionIntent(adapter.kind, id)) {
      return false;
    }
    this.writeBaseRecord(adapter.kind, id, head, content);
    // This device's content went to a version note elsewhere: what is replaced here is kept
    // whatever the interval (5.1 버전 기록).
    const replacedId = local?.hash && adapter.kind === "note" ? versionNoteId(id, local.hash) : null;
    const replaced = replacedId && (this.recordsOf("note", replacedId).length > 0 || this.store.getStoredNote(replacedId));
    const result = adapter.apply(content, {
      base: { vaultId: this.state.vaultId, hash: head.hash, vv: head.vv },
      writtenBy: head.writtenBy ?? null,
      history: replaced ? "always" : history,
    });
    this.markApplied(adapter, id, result, context);
    return true;
  }

  markApplied(adapter, id, result, context) {
    if (adapter.kind === "note") {
      if (result.created) {
        context.createdNoteIds.add(id);
        this.local.removeRecentlyDeleted(id);
      } else {
        context.changedNoteIds.add(id);
      }
    } else {
      context.changedFolders = true;
    }
    context.activity = true;
  }

  // This device's edit and one head that holds its base, merged here (5.1-3): the earlier and
  // later version in hash order; when they cannot be merged the later one becomes a version note.
  async mergeLocal(adapter, id, step, base, context) {
    const localHash = adapter.get(id)?.hash ?? null;
    const headContent = await this.versionContent(step.head.collapsed ? step.head.sources[0].fileId : step.head.fileId);
    const local = adapter.get(id);
    if (!headContent || !local || local.hash !== localHash) {
      return;
    }
    const mine = adapter.content(local);
    const baseContent = base ? this.local.readBase(base.hash)?.content ?? null : null;
    const localSide = { hash: mine.hash, note: mine.content, local: true };
    const headSide = { hash: step.head.hash, note: headContent, local: false };
    const [front, back] = [localSide, headSide].sort((a, b) => compareText(a.hash, b.hash));
    const merged = mergeNote(baseContent, front.note, back.note);
    if (!merged.conflict) {
      const content = this.cleanMerged(adapter.kind, merged.note);
      const hash = noteHash(content);
      if (hash === step.head.hash) {
        await this.receive(adapter, id, step.head, localHash, context, "interval");
        return;
      }
      const intent = this.addIntent({ type: "merge", kind: adapter.kind, itemId: id, hash, vv: step.vv });
      await this.uploadVersion({ kind: adapter.kind, itemId: id, hash, vv: step.vv, parents: step.parents, content });
      if (adapter.get(id)?.hash === localHash) {
        const result = adapter.apply(content, {
          base: { vaultId: this.state.vaultId, hash, vv: step.vv },
          writtenBy: this.store.getDeviceId(),
          history: "interval",
        });
        this.markApplied(adapter, id, result, context);
      }
      this.local.removeIntent(intent.id);
      this.lastUploadAt.set(id, this.clock.now());
      return;
    }
    // Not mergeable: the later version becomes a version note (5.4).
    if (back.local) {
      const versionNote = this.store.addVersionNote(local);
      context.createdNoteIds.add(versionNote.id);
      this.recordJoinVersion(local.title);
      await this.receive(adapter, id, step.head, localHash, context, "always");
    } else {
      await this.addVersionNoteFromHead(id, step.head, headContent, context);
      await this.uploadItem(adapter, id, step.parents, step.vv, context);
    }
  }

  recordJoinVersion(title) {
    if (this.state.joining) {
      this.state.joinReport.twoVersions.push(title);
    }
  }

  // A head that could not be merged, kept as a version note here (5.4); the round uploads it.
  async addVersionNoteFromHead(noteId, head, content, context) {
    const versionNote = this.store.addVersionNote({
      ...content,
      id: noteId,
      hash: head.hash,
      writtenBy: head.writtenBy ?? null,
      order: this.store.getStoredNote(noteId)?.order ?? content.order,
    });
    context.createdNoteIds.add(versionNote.id);
    this.recordJoinVersion(content.title);
  }

  // A merge result as version content: version fields out, and no note fields on a folder.
  cleanMerged(kind, note) {
    const { hash, vv, writtenBy, parents, base, ...content } = note;
    if (kind === "folder") {
      delete content.blocksJSON;
      delete content.markdown;
      delete content.markdownStale;
    } else if (content.markdownStale !== true) {
      delete content.markdownStale;
    }
    return content;
  }

  // Two or more heads (5.1-4): one device merges, the writer of the head made where they forked;
  // the others wait, for at most 24 hours of Drive time, after which a device that has the content
  // they forked from (or any, when none could have it) merges.
  async mergeAllHeads(adapter, id, context) {
    const { heads } = await this.headsOf(adapter.kind, id);
    if (heads.length < 2 || heads.some((head) => head.readOnly)) {
      this.waiting.delete(id);
      return;
    }
    const myId = this.store.getDeviceId();
    const forkParent = heads.flatMap((head) => head.parents ?? [])
      .find((parent) => heads.every((head) => ["same", "contains"].includes(compareVersions(head, parent))));
    let baseRecord = forkParent ? this.local.readBase(forkParent.hash) : null;
    if (!baseRecord) {
      const candidates = Object.entries(this.state.bases ?? {})
        .filter(([, entry]) => entry.itemId === id && entry.kind === adapter.kind &&
          heads.every((head) => vectorWithin(entry.vv, head.vv)))
        .sort(([hashA, a], [hashB, b]) => vectorSum(b.vv) - vectorSum(a.vv) || compareText(hashA, hashB));
      for (const [hash] of candidates) {
        baseRecord = this.local.readBase(hash);
        if (baseRecord) {
          break;
        }
      }
    }
    const merger = primaryMerger(heads);
    const newest = Math.max(...heads.map((head) => head.modifiedTime ?? 0));
    const graceOver = this.serverNow() - newest >= MERGER_GRACE_MS;
    if (merger !== myId && !(graceOver && (baseRecord || !forkParent))) {
      this.waiting.add(id);
      return;
    }
    this.waiting.delete(id);
    const contents = [];
    for (const head of heads) {
      const content = await this.versionContent(head.collapsed ? head.sources[0].fileId : head.fileId);
      if (!content) {
        this.waiting.add(id);
        return;
      }
      contents.push({ hash: head.hash, vv: head.vv, writtenBy: head.writtenBy, note: content });
    }
    const hashBefore = adapter.get(id)?.hash ?? null;
    const result = mergeHeads({ base: baseRecord?.content ?? null, heads: contents, deviceId: myId });
    const content = this.cleanMerged(adapter.kind, { ...result.note, ...(result.updatedAt !== undefined ? { updatedAt: result.updatedAt } : {}) });
    const hash = noteHash(content);
    const intent = this.addIntent({ type: "merge", kind: adapter.kind, itemId: id, hash, vv: result.vv });
    // Version notes first, then the result, then the versions it holds (5.1-5).
    for (const versionNote of result.versionNotes) {
      const { vv, conflict, ...note } = versionNote;
      const noteContent = this.cleanMerged("note", note);
      const versionHash = noteHash(noteContent);
      await this.uploadVersion({ kind: "note", itemId: note.id, hash: versionHash, vv, parents: [], content: noteContent });
      const local = this.store.getStoredNote(note.id);
      if (!local || local.hash !== versionHash) {
        const applied = this.store.applySyncedNote(noteContent, {
          base: { vaultId: this.state.vaultId, hash: versionHash, vv },
          writtenBy: myId,
          history: "always",
        });
        context.createdNoteIds.add(applied.note.id);
      }
      this.recordJoinVersion(noteContent.title);
    }
    await this.uploadVersion({ kind: adapter.kind, itemId: id, hash, vv: result.vv, parents: result.parents, content });
    const local = adapter.get(id);
    if ((local?.hash ?? null) === hashBefore && (!local || heads.some((head) => head.hash === local.hash))) {
      const applied = adapter.apply(content, {
        base: { vaultId: this.state.vaultId, hash, vv: result.vv },
        writtenBy: myId,
        history: result.versionNotes.length ? "always" : "interval",
      });
      this.markApplied(adapter, id, applied, context);
    }
    this.local.removeIntent(intent.id);
    context.activity = true;
  }

  // ---- Joining (5.5) ----------------------------------------------------------------------------

  // Before the first round of a joining device takes in Drive's items: a folder here with the
  // name and parent of a folder on Drive becomes that folder, and this device's notes go after
  // the ones on Drive.
  async prepareJoin(kind, context) {
    const report = this.state.joinReport;
    if (kind === "folder") {
      const driveFolders = [];
      for (const folderId of new Set(this.recordsOfKind("folder").map((record) => record.itemId))) {
        const { heads } = await this.headsOf("folder", folderId);
        if (heads[0]) {
          const content = await this.versionContent(heads[0].fileId);
          if (content) {
            driveFolders.push(content);
          }
        }
      }
      for (const folder of this.store.listAllFolders()) {
        if (this.validBase(folder) || driveFolders.some((item) => item.id === folder.id)) {
          continue;
        }
        const match = driveFolders.find((item) => item.name === folder.name && (item.parentId ?? null) === (folder.parentId ?? null));
        if (!match) {
          continue;
        }
        let noteCount = 0;
        for (const note of this.store.listAllNotes().filter((item) => item.folderId === folder.id)) {
          this.store.updateSyncedNote(note.id, { folderId: match.id });
          noteCount += 1;
        }
        for (const child of this.store.listAllFolders().filter((item) => item.parentId === folder.id)) {
          child.parentId = match.id;
          this.store.writeFolder(child);
        }
        this.store.deleteFolder(folder.id);
        // The Drive folder must exist before the notes that now name it are shown.
        const { heads } = await this.headsOf("folder", match.id);
        await this.receive(this.adapter("folder"), match.id, heads[0], null, context, "none");
        report.combinedFolders.push({ name: folder.name, noteCount });
      }
      return;
    }
    const driveNotes = [];
    for (const noteId of new Set(this.recordsOfKind("note").map((record) => record.itemId))) {
      const { heads } = await this.headsOf("note", noteId);
      const content = heads[0] ? await this.versionContent(heads[0].fileId) : null;
      if (content) {
        driveNotes.push(content);
      }
    }
    if (!driveNotes.length) {
      return;
    }
    const driveIds = new Set(driveNotes.map((note) => note.id));
    const titles = new Map();
    for (const note of driveNotes) {
      titles.set(note.title, [...(titles.get(note.title) ?? []), note.id]);
    }
    const joining = this.store.listNotes().filter((note) => !this.validBase(note) && !driveIds.has(note.id) && !note.seedDemoContent);
    const maxDriveOrder = driveNotes.filter((note) => !note.trashedAt).map((note) => note.order).filter(Boolean).sort().at(-1) ?? null;
    const keys = keysBetween(maxDriveOrder, null, joining.length);
    joining.forEach((note, index) => {
      this.store.updateSyncedNote(note.id, { order: keys[index] });
      const sameTitle = titles.get(note.title);
      if (sameTitle) {
        report.sameTitles.push({ title: note.title, noteIds: [note.id, ...sameTitle] });
      }
    });
    for (const note of this.store.listAllNotes()) {
      const driveNote = driveNotes.find((item) => item.id === note.id);
      // The same note by its content: its place in the list may differ (a backup gives it a new one).
      if (driveNote && driveNote.blocksJSON === note.blocksJSON && driveNote.title === note.title) {
        report.alreadySame.push(note.title);
      }
    }
  }

  finishJoin() {
    const report = this.state.joinReport;
    this.state.joining = false;
    this.state.joinResult = {
      safetyCopyPath: report.safetyCopyPath,
      totalNotes: this.store.listAllNotes().filter((note) => !note.trashedAt).length,
      added: report.added,
      alreadySame: report.alreadySame,
      twoVersions: report.twoVersions,
      sameTitles: report.sameTitles,
      combinedFolders: report.combinedFolders,
      revived: report.revived,
    };
    delete this.state.joinReport;
  }

  // ---- Choosing between versions (5.4) ----------------------------------------------------------

  async chooseVersion({ noteId, keep }) {
    return this.runAction(async () => {
      if (!this.store.getStoredNote(noteId)) {
        return { ok: false, error: "missing" };
      }
      const intent = this.isConnected() ? this.addIntent({ type: "choose", noteId, keep }) : null;
      const context = { changedNoteIds: new Set(), createdNoteIds: new Set(), removedNoteIds: new Set() };
      this.executeChoice({ noteId, keep }, context);
      if (intent) {
        this.local.removeIntent(intent.id);
      }
      this.notifyNotes(context);
      this.noteChanged();
      return { ok: true };
    });
  }

  executeChoice({ noteId, keep }, context) {
    const original = this.store.getStoredNote(noteId);
    if (!original) {
      return;
    }
    const versions = this.store.listAllNotes().filter((note) => note.versionOf?.noteId === noteId && !note.trashedAt);
    const names = this.isConnected() ? this.deviceNames() : {};
    if (keep === "all") {
      for (const version of versions) {
        const device = names[version.versionOf.device] ?? "other device";
        this.store.updateSyncedNote(version.id, {
          versionOf: undefined,
          title: `${version.title} (${device})`,
          titleManuallyEdited: true,
        });
        context.changedNoteIds.add(version.id);
      }
      if (this.state) {
        this.state.kept = (this.state.kept ?? []).filter((entry) => entry.noteId !== noteId);
      }
      return;
    }
    const chosen = versions.find((version) => version.id === keep);
    if (chosen) {
      // The chosen content as a new version of the original note, so its ID and links stay.
      this.store.updateSyncedNote(noteId, {
        blocksJSON: chosen.blocksJSON,
        markdown: chosen.markdown,
        markdownStale: chosen.markdownStale === true ? true : undefined,
        title: chosen.title,
        titleManuallyEdited: chosen.titleManuallyEdited,
        tags: chosen.tags,
        updatedAt: Date.now(),
      }, { history: "always" });
      context.changedNoteIds.add(noteId);
    } else if (keep !== noteId) {
      return;
    }
    for (const version of versions) {
      this.store.deleteNote(version.id);
      context.changedNoteIds.add(version.id);
    }
  }

  dismissKept(noteId) {
    if (this.state) {
      this.state.kept = (this.state.kept ?? []).filter((entry) => entry.noteId !== noteId);
      this.saveState();
    }
    return this.emitStatus();
  }

  // ---- Assets (6.4) -----------------------------------------------------------------------------

  assetName(sha256, keyId) {
    return `asset-${this.vault.assetFileName(this.keyring, sha256, keyId)}.bin`;
  }

  // Uploads an asset unless Drive has it under the current key. One this device does not have
  // (it has not arrived yet) is left to the device that has it.
  async uploadAsset(sha256, url) {
    const name = this.assetName(sha256);
    if (this.recordByName(name)) {
      return;
    }
    const asset = this.store.assets.read(url);
    if (!asset) {
      return;
    }
    const data = this.vault.encryptAsset(this.keyring, sha256, asset.buffer);
    const file = await this.drive.create({ id: await this.takeFileId(), name, data });
    this.recordOwnFile(file, { keyId: this.keyring.currentKeyId });
  }

  async uploadAssetsOf(content) {
    for (const url of assetUrlsOf(content)) {
      const parsed = parseAssetUrl(url);
      if (parsed) {
        await this.uploadAsset(parsed.hash, url);
      }
    }
  }

  // Every asset this device uses is on Drive (6.4 다시 확인), and every asset its notes use is
  // here, downloaded when Drive has it.
  async syncAssets(context) {
    const used = this.usedAssets();
    for (const [sha256, url] of used) {
      await this.uploadAsset(sha256, url);
    }
    let missing = 0;
    const arrived = new Set();
    for (const [sha256, url] of used) {
      const filePath = this.store.assets.filePathFor(url);
      if (!filePath || fs.existsSync(filePath)) {
        continue;
      }
      const record = this.recordByName(this.assetName(sha256)) ??
        this.keyring.keys.map((key) => this.recordByName(this.assetName(sha256, key.keyId))).find(Boolean);
      if (!record) {
        missing += 1;
        continue;
      }
      try {
        const data = await this.drive.get(record.id);
        writeFileAtomic(filePath, this.vault.decryptAsset(this.keyring, sha256, data));
        arrived.add(url);
      } catch (error) {
        if (error instanceof DriveNotFoundError) {
          // Removed since it was listed: missing until a device that has it uploads it again.
          this.dropRecord(record.id);
          missing += 1;
          continue;
        }
        if (error instanceof DriveError) {
          throw error;
        }
        // Not readable: left out from now on, uploaded again by a device that has it, and removed
        // after 7 days like any damaged file (6.2).
        record.status = "corrupt";
        missing += 1;
      }
    }
    this.missingAssetCount = missing;
    if (arrived.size) {
      for (const note of this.store.listAllNotes()) {
        if ([...assetUrlsOf(note)].some((url) => arrived.has(url))) {
          context.changedNoteIds.add(note.id);
        }
      }
    }
  }

  // ---- Clean-up ---------------------------------------------------------------------------------

  async cleanUp() {
    const now = this.serverNow();
    for (const record of this.records()) {
      if (record.status === "other-vault") {
        // A file of another vault (6.2): nothing here can use it.
        await this.removeFile(record.id);
      } else if (record.status === "corrupt" && (VERSION_KINDS.has(record.kind) || record.kind === "asset") &&
        now - record.modifiedTime >= CORRUPT_KEEP_MS) {
        await this.removeFile(record.id);
      } else if ((record.kind === "deleted" || record.kind === "deleted-folder") && record.status === "ok" &&
        now - record.modifiedTime >= DELETION_KEEP_MS) {
        await this.removeFile(record.id);
      }
    }
    this.unreadableCount = this.records().filter((record) => record.status === "newer" || record.status === "unknown-key").length;
    await this.cleanUpAssets(now);
    for (const record of this.local.listRecentlyDeleted()) {
      if (this.clock.now() - record.deletedAt >= RECENTLY_DELETED_KEEP_MS) {
        this.local.removeRecentlyDeleted(record.note.id);
      }
    }
    this.pruneBases();
  }

  // An asset on Drive no device lists, for 30 days of Drive time, goes (6.4). Nothing goes while
  // any device file cannot be read or a key change is under way.
  async cleanUpAssets(now) {
    const devices = this.recordsOfKind("device");
    if (devices.some((record) => record.status !== "ok") || (this.vaultKeyring?.keys.length ?? 1) > 1) {
      return;
    }
    const revoked = this.revokedDeviceIds();
    const myId = this.store.getDeviceId();
    const used = new Set([...this.usedAssets().keys()].map((sha256) => this.assetName(sha256)));
    for (const record of devices) {
      if (record.itemId === myId || revoked.has(record.itemId) || now - record.modifiedTime >= DEVICE_STALE_MS) {
        continue;
      }
      for (const sha256 of record.meta.assets ?? []) {
        used.add(this.assetName(sha256));
      }
    }
    this.state.assetUnusedSince ??= {};
    for (const record of this.recordsOfKind("asset")) {
      if (used.has(record.name)) {
        delete this.state.assetUnusedSince[record.id];
        continue;
      }
      const since = this.state.assetUnusedSince[record.id] ??= now;
      if (now - since >= ASSET_UNUSED_MS) {
        await this.removeFile(record.id);
      }
    }
  }

  // Bases still needed: every item's base and the parents of this device's versions not merged
  // yet (3장); the rest beyond the newest few per item goes.
  pruneBases() {
    const keep = new Set();
    for (const item of [...this.store.listAllNotes(), ...this.store.listAllFolders()]) {
      const base = this.validBase(item);
      if (base) {
        keep.add(base.hash);
      }
    }
    const myId = this.store.getDeviceId();
    for (const record of this.records()) {
      if (VERSION_KINDS.has(record.kind) && record.meta?.writtenBy === myId) {
        for (const parent of record.meta.parents ?? []) {
          keep.add(parent.hash);
        }
      }
    }
    this.local.pruneBases(this.state.bases ?? {}, keep);
  }

  async refreshStorage() {
    if (this.clock.now() - this.storageCheckedAt < STORAGE_REFRESH_MS && this.storage) {
      return;
    }
    const about = await this.drive.about();
    this.storage = about?.quota ? { usage: Number(about.quota.usage) || 0, limit: Number(about.quota.limit) || null } : null;
    this.profile = about ? { name: about.name ?? null, photo: about.photo ?? null } : null;
    this.storageCheckedAt = this.clock.now();
  }

  // ---- Deleting the data on Drive (7.2) ---------------------------------------------------------

  async deleteDriveData() {
    return this.runAction(async () => {
      if (!this.isConnected()) {
        return { ok: false };
      }
      const value = { id: this.state.vaultId, by: this.store.getDeviceId() };
      const data = this.vault.encryptJson(this.keyring, { kind: "vault-closed", id: this.state.vaultId }, value);
      const closed = await this.drive.create({ id: await this.takeFileId(), name: VAULT_CLOSED_FILE, data });
      await this.drive.remove(this.state.vaultFileId);
      for (const file of await this.drive.listAll()) {
        if (file.id !== closed.id && file.name !== VAULT_CLOSED_FILE) {
          await this.drive.remove(file.id);
        }
      }
      this.forgetConnection();
      return { ok: true };
    });
  }

  // ---- Changing the key (3.4) -------------------------------------------------------------------

  async rotateKey() {
    return this.runAction(async () => {
      if (!this.isConnected()) {
        return { ok: false, error: { code: "not-connected" } };
      }
      await this.refreshFiles();
      if (!(await this.checkVault())) {
        return { ok: false, error: { code: "failed", message: LABELS[this.phase] ?? "Sync is not ready" } };
      }
      const lock = await this.takeRotateLock();
      if (!lock) {
        return { ok: false, error: { code: "busy", message: "The key is being changed on another device." } };
      }
      // A vault with extra protection gets a new code with its new key; the account's needs none.
      const sealed = this.vault.rewrapVault({
        keyring: this.vault.mergeKeyrings(this.vaultKeyring, this.keyring),
        rotate: true,
        protect: this.recoveryCode !== null,
      });
      const file = await this.drive.update(this.state.vaultFileId, sealed.vaultFile);
      this.recordOwnFile(file);
      this.vaultKeyring = sealed.keyring;
      this.saveKeys(this.vault.mergeKeyrings(this.keyring, sealed.keyring), sealed.recoveryCode);
      this.saveState();
      await this.continueRotation();
      this.saveState();
      return { ok: true, code: sealed.recoveryCode };
    });
  }

  // Extra protection on or off (Settings › Sync). On: vault.bin is sealed with a new recovery code
  // and the key changes too, since the old one sat in Drive where the account could read it; every
  // other device asks for the code once. Off: vault.bin is sealed for the account again, keeping the
  // key, and the other devices go on without the code. Returns { ok, code } (the new code when on).
  async setProtection(on) {
    return this.runAction(async () => {
      if (!this.isConnected()) {
        return { ok: false, error: { code: "not-connected" } };
      }
      await this.refreshFiles();
      if (!(await this.checkVault())) {
        return { ok: false, error: { code: "failed", message: LABELS[this.phase] ?? "Sync is not ready" } };
      }
      if ((this.recoveryCode !== null) === on) {
        return { ok: true, code: this.recoveryCode };
      }
      const lock = await this.takeRotateLock();
      if (!lock) {
        return { ok: false, error: { code: "busy", message: "The key is being changed on another device." } };
      }
      const sealed = this.vault.rewrapVault({
        keyring: this.vault.mergeKeyrings(this.vaultKeyring, this.keyring),
        rotate: on,
        protect: on,
      });
      const file = await this.drive.update(this.state.vaultFileId, sealed.vaultFile);
      this.recordOwnFile(file);
      this.vaultKeyring = sealed.keyring;
      this.saveKeys(this.vault.mergeKeyrings(this.keyring, sealed.keyring), sealed.recoveryCode);
      this.saveState();
      if (on) {
        await this.continueRotation();
      } else {
        for (const record of this.recordsOfKind("rotate-lock")) {
          await this.removeFile(record.id);
        }
      }
      this.saveState();
      return { ok: true, code: sealed.recoveryCode };
    });
  }

  // The rotate lock (3.4-1): made under a file ID taken beforehand; a live lock of another device
  // stops this one, and of two made at once the smaller file ID goes on.
  async takeRotateLock() {
    const myId = this.store.getDeviceId();
    const now = this.serverNow();
    for (const record of this.recordsOfKind("rotate-lock")) {
      await this.readRecord(record);
      if (record.meta?.device !== myId && now - record.modifiedTime < ROTATE_LOCK_LIVE_MS) {
        return null;
      }
    }
    const value = { id: "rotate-lock", device: myId };
    const data = this.vault.encryptJson(this.keyring, { kind: "rotate-lock", id: "rotate-lock" }, value);
    const own = this.recordsOfKind("rotate-lock").find((record) => record.meta?.device === myId);
    let file;
    if (own) {
      file = await this.drive.update(own.id, data);
    } else {
      file = await this.drive.create({ id: await this.takeFileId(), name: ROTATE_LOCK_FILE, data });
    }
    this.recordOwnFile(file, { meta: value });
    const locks = (await this.drive.listAll()).filter((item) => item.name === ROTATE_LOCK_FILE).sort((a, b) => compareText(a.id, b.id));
    if (locks.length && locks[0].id !== file.id) {
      const first = this.upsertRecord(locks[0]);
      await this.readRecord(first);
      if (first.meta?.device !== myId && this.serverNow() - first.modifiedTime < ROTATE_LOCK_LIVE_MS) {
        await this.removeFile(file.id);
        return null;
      }
    }
    this.rotateLockWrittenAt = this.serverNow();
    return this.state.files[file.id];
  }

  // Re-encrypts what Drive still holds under an old key, then drops the old keys from vault.bin
  // (3.4-3, 4). Runs on the device holding the lock, or on any device once a lock is 10 minutes old.
  async continueRotation() {
    const vaultKeyring = this.vaultKeyring;
    if (!vaultKeyring || vaultKeyring.keys.length < 2 || vaultKeyring.currentKeyId !== this.keyring.currentKeyId) {
      return;
    }
    const myId = this.store.getDeviceId();
    const lock = this.recordsOfKind("rotate-lock")[0];
    if (lock) {
      await this.readRecord(lock);
    }
    if (!lock || (lock.meta?.device !== myId && this.serverNow() - lock.modifiedTime >= ROTATE_LOCK_LIVE_MS)) {
      if (!(await this.takeRotateLock())) {
        return;
      }
    } else if (lock.meta?.device !== myId) {
      return;
    }
    const current = this.keyring.currentKeyId;
    await this.reencryptAll(current);
    // Done only when Drive holds no file under an old key (3.4-4).
    this.state.needsFullList = true;
    await this.refreshFiles();
    if (await this.reencryptAll(current)) {
      return;
    }
    const sealed = this.vault.rewrapVault({
      keyring: this.vault.dropOldKeys(vaultKeyring),
      recoveryCode: this.recoveryCode,
      protect: this.recoveryCode !== null,
    });
    const file = await this.drive.update(this.state.vaultFileId, sealed.vaultFile);
    this.recordOwnFile(file);
    this.vaultKeyring = sealed.keyring;
    for (const record of this.recordsOfKind("rotate-lock")) {
      await this.removeFile(record.id);
    }
  }

  // Every file under a key other than `current` again under `current`. Returns whether any was
  // found. Assets are found by their names under each old key, or by reading their header.
  async reencryptAll(current) {
    let found = false;
    const known = new Map();
    const shas = new Set(this.usedAssets().keys());
    for (const record of this.recordsOfKind("device")) {
      for (const sha256 of record.meta?.assets ?? []) {
        shas.add(sha256);
      }
    }
    for (const sha256 of shas) {
      for (const key of this.keyring.keys) {
        known.set(this.assetName(sha256, key.keyId), sha256);
      }
    }
    for (const record of this.records()) {
      if (["vault", "rotate-lock", "other"].includes(record.kind) || !this.state.files[record.id]) {
        continue;
      }
      await this.refreshRotateLock();
      if (record.kind === "asset") {
        if (known.has(record.name) && record.name === this.assetName(known.get(record.name))) {
          continue;
        }
        const data = await this.getOrNull(record.id);
        if (!data) {
          continue;
        }
        const keyId = this.vault.fileKeyId(data);
        if (keyId === current) {
          continue;
        }
        found = true;
        const sha256 = known.get(record.name);
        if (sha256) {
          const plain = this.vault.decryptAsset(this.keyring, sha256, data);
          const name = this.assetName(sha256);
          if (!this.recordByName(name)) {
            const file = await this.drive.create({ id: await this.takeFileId(), name, data: this.vault.encryptAsset(this.keyring, sha256, plain) });
            this.recordOwnFile(file, { keyId: current });
          }
        }
        // An old-key asset no device lists cannot be named again and is dropped.
        await this.removeFile(record.id);
        continue;
      }
      if (!record.keyId) {
        if (!record.status) {
          await this.readRecord(record);
        } else {
          const data = await this.getOrNull(record.id);
          record.keyId = data ? this.vault.fileKeyId(data) : null;
        }
      }
      if (!this.state.files[record.id] || record.keyId === current || record.status !== "ok") {
        continue;
      }
      found = true;
      await this.reencryptRecord(record);
    }
    return found;
  }

  async refreshRotateLock() {
    if (this.serverNow() - (this.rotateLockWrittenAt ?? 0) < ROTATE_LOCK_REFRESH_MS) {
      return;
    }
    await this.takeRotateLock();
  }

  // One note, folder or control file again under the current key: a version as a new file of the
  // same version (then the old file goes), anything else in place.
  async reencryptRecord(record) {
    if (VERSION_KINDS.has(record.kind)) {
      const content = await this.versionContent(record.id);
      if (!content) {
        return;
      }
      const envelope = { format: ENVELOPE_FORMAT, id: record.itemId, hash: record.hash, ...record.meta, content };
      const data = this.vault.encryptJson(this.keyring, { kind: record.kind, id: record.itemId }, envelope);
      const file = await this.drive.create({ id: await this.takeFileId(), name: record.name, data });
      this.recordOwnFile(file, { meta: record.meta, keyId: this.keyring.currentKeyId });
      await this.removeFile(record.id);
      return;
    }
    const id = record.kind === "vault-closed" ? this.state.vaultId : record.itemId;
    const data = this.vault.encryptJson(this.keyring, { kind: record.kind, id }, record.meta);
    const file = await this.drive.update(record.id, data);
    this.recordOwnFile(file, { meta: record.meta, keyId: this.keyring.currentKeyId });
  }

  // Files this device wrote under a key other than the current one, written again (3.4-5).
  async reencryptOwnFiles() {
    const myId = this.store.getDeviceId();
    const current = this.keyring.currentKeyId;
    for (const record of this.records()) {
      const mine = (VERSION_KINDS.has(record.kind) && record.meta?.writtenBy === myId) ||
        (record.kind === "device" && record.itemId === myId);
      if (mine && record.status === "ok" && record.keyId && record.keyId !== current && this.state.files[record.id]) {
        await this.reencryptRecord(record);
      }
    }
  }
}

function maxVector(a, b) {
  const result = { ...(a ?? {}) };
  for (const [device, count] of Object.entries(b ?? {})) {
    result[device] = Math.max(result[device] ?? 0, count);
  }
  return result;
}

// Of two vault.bin made at once, the one Drive made first, then the smaller file ID (5.5).
function firstVault(files) {
  return [...files].sort((a, b) => timeOf(a.createdTime) - timeOf(b.createdTime) || compareText(a.id, b.id))[0] ?? null;
}

function emptyJoinReport(safetyCopyPath) {
  return { safetyCopyPath, added: 0, alreadySame: [], twoVersions: [], sameTitles: [], combinedFolders: [], revived: [] };
}

function signInError(error) {
  if (error instanceof AccountMismatchError) {
    return { code: "wrong-account", message: `Sign in as ${error.expectedEmail}`, email: error.expectedEmail };
  }
  if (error instanceof SignInCancelledError) {
    return { code: "sign-in-cancelled", message: "Sign-in was cancelled." };
  }
  if (error instanceof SignInTimeoutError) {
    return { code: "sign-in-timeout", message: "Sign-in took too long. Try again." };
  }
  return roundError(error);
}

function roundError(error) {
  if (error instanceof DriveNetworkError) {
    return { code: "network", message: "Google Drive could not be reached." };
  }
  return { code: "failed", message: error?.message ?? String(error) };
}

function createSyncEngine(options) {
  return new SyncEngine(options);
}

module.exports = {
  LABELS,
  SyncEngine,
  createSyncEngine,
  parseFileName,
};
