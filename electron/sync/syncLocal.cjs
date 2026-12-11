// This device's own files for device sync (docs/superpowers/specs/2026-12-02-remote-sync-design.md,
// 3장): local/sync-state.json, local/intents.json, local/sync-base/<hash>.json and
// local/recently-deleted/<id>.json. Plain files on this device, never uploaded. The engine
// (syncEngine.cjs) decides what goes in them; this module owns their shapes and places.

const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const { itemFileName, readJsonFile, writeJsonFile } = require("./workspace.cjs");

const STATE_FORMAT = 1;
// Base versions kept per note or folder besides the ones still needed (3장 sync-base).
const RECENT_BASES_PER_ITEM = 20;

function readJsonOrNull(filePath) {
  try {
    const value = readJsonFile(filePath);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function createSyncLocal(localDirectory) {
  const stateFile = path.join(localDirectory, "sync-state.json");
  const intentsFile = path.join(localDirectory, "intents.json");
  const promptFile = path.join(localDirectory, "sync-prompt.json");
  const baseDirectory = path.join(localDirectory, "sync-base");
  const recentlyDeletedDirectory = recentlyDeletedDirectoryOf(localDirectory);

  // ---- sync-state.json: the vault, account, change-list position and the Drive file table ----

  function readState() {
    const value = readJsonOrNull(stateFile);
    return value?.format === STATE_FORMAT && typeof value.vaultId === "string" ? value : null;
  }

  function writeState(state) {
    writeJsonFile(stateFile, { ...state, format: STATE_FORMAT });
  }

  // ---- intents.json: what the files cannot tell, written before it is done (3장) ----------------

  function readIntents() {
    const value = readJsonOrNull(intentsFile);
    return Array.isArray(value?.intents) ? value.intents.filter((intent) => intent && typeof intent === "object") : [];
  }

  function writeIntents(intents) {
    writeJsonFile(intentsFile, { format: STATE_FORMAT, intents });
  }

  function addIntent(intent) {
    const entry = { id: randomUUID(), ...intent };
    writeIntents([...readIntents(), entry]);
    return entry;
  }

  function removeIntent(id) {
    const intents = readIntents();
    const rest = intents.filter((intent) => intent.id !== id);
    if (rest.length !== intents.length) {
      writeIntents(rest);
    }
  }

  // ---- sync-base/: the content of base versions, by hash -----------------------------------------
  // `index` (kept in sync-state.json) lists them by hash: { itemId, kind, vv, savedAt }.

  function baseFile(hash) {
    return path.join(baseDirectory, `${hash}.json`);
  }

  function writeBase(index, { kind, itemId, hash, vv, parents, writtenBy, content }, savedAt) {
    if (!fs.existsSync(baseFile(hash))) {
      writeJsonFile(baseFile(hash), { kind, itemId, hash, vv, parents, writtenBy, content });
    }
    index[hash] = { kind, itemId, vv, savedAt };
  }

  function readBase(hash) {
    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) {
      return null;
    }
    const value = readJsonOrNull(baseFile(hash));
    return value?.hash === hash ? value : null;
  }

  // Keeps the bases in `keep` and the RECENT_BASES_PER_ITEM newest of each item; removes the rest.
  function pruneBases(index, keep) {
    const byItem = new Map();
    for (const [hash, entry] of Object.entries(index)) {
      byItem.set(entry.itemId, [...(byItem.get(entry.itemId) ?? []), { hash, ...entry }]);
    }
    for (const entries of byItem.values()) {
      entries.sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
      entries.forEach((entry, position) => {
        if (position >= RECENT_BASES_PER_ITEM && !keep.has(entry.hash)) {
          fs.rmSync(baseFile(entry.hash), { force: true });
          delete index[entry.hash];
        }
      });
    }
  }

  // ---- recently-deleted/: notes another device deleted for good, kept 30 days (6.1) -------------

  function recentlyDeletedFile(noteId) {
    return path.join(recentlyDeletedDirectory, itemFileName(noteId));
  }

  function putRecentlyDeleted(record) {
    fs.mkdirSync(recentlyDeletedDirectory, { recursive: true });
    writeJsonFile(recentlyDeletedFile(record.note.id), record);
  }

  function listRecentlyDeleted() {
    let names;
    try {
      names = fs.readdirSync(recentlyDeletedDirectory);
    } catch {
      return [];
    }
    return names
      .filter((name) => name.endsWith(".json"))
      .map((name) => readJsonOrNull(path.join(recentlyDeletedDirectory, name)))
      .filter((record) => typeof record?.note?.id === "string");
  }

  function getRecentlyDeleted(noteId) {
    const record = readJsonOrNull(recentlyDeletedFile(noteId));
    return record?.note?.id === noteId ? record : null;
  }

  function removeRecentlyDeleted(noteId) {
    fs.rmSync(recentlyDeletedFile(noteId), { force: true });
  }

  // ---- The one-time "Sync with Google / Later" prompt (4장 2단계-2) and the account this device
  // last synced with (7.3) ------------------------------------------------------------------------

  function readPrompt() {
    return readJsonOrNull(promptFile) ?? {};
  }

  function writePrompt(patch) {
    writeJsonFile(promptFile, { ...readPrompt(), ...patch, format: STATE_FORMAT });
  }

  function promptDismissed() {
    return readPrompt().dismissed === true;
  }

  function dismissPrompt() {
    writePrompt({ dismissed: true });
  }

  function lastAccountId() {
    const value = readPrompt().lastAccountId;
    return typeof value === "string" ? value : null;
  }

  // Connecting answers the prompt too.
  function rememberAccount(accountId) {
    writePrompt({ dismissed: true, lastAccountId: accountId });
  }

  // Disconnecting forgets the vault: its state, intents and bases (3.3). Recently deleted notes
  // stay; they are this device's notes.
  function clearConnection() {
    fs.rmSync(stateFile, { force: true });
    fs.rmSync(intentsFile, { force: true });
    fs.rmSync(baseDirectory, { recursive: true, force: true });
  }

  return {
    addIntent,
    clearConnection,
    dismissPrompt,
    getRecentlyDeleted,
    lastAccountId,
    listRecentlyDeleted,
    promptDismissed,
    pruneBases,
    putRecentlyDeleted,
    readBase,
    readIntents,
    readState,
    rememberAccount,
    removeIntent,
    removeRecentlyDeleted,
    writeBase,
    writeIntents,
    writeState,
  };
}

// Where notes another device deleted for good wait 30 days (6.1); the store counts their assets.
function recentlyDeletedDirectoryOf(localDirectory) {
  return path.join(localDirectory, "recently-deleted");
}

module.exports = { RECENT_BASES_PER_ITEM, createSyncLocal, recentlyDeletedDirectory: recentlyDeletedDirectoryOf };
