// Organize notes' batch of changes and its undo (electron/noteBatch.cjs, docs/ai.md "Organize
// notes"), on a real store: what Apply does is written to disk, and the undo it returns puts the
// workspace back as it was, a note the batch combined into others included.

const fs = require("fs");
const os = require("os");
const path = require("path");
const test = require("node:test");
const assert = require("node:assert/strict");
const { StickyStore } = require("../../electron/store.cjs");
const { applyNoteBatch } = require("../../electron/noteBatch.cjs");

const directories = [];

test.after(() => {
  while (directories.length > 0) {
    fs.rmSync(directories.pop(), { recursive: true, force: true });
  }
});

function paragraphs(...texts) {
  return JSON.stringify(texts.map((text) => ({ type: "paragraph", content: text })));
}

function workspace(store) {
  return {
    notes: store.listNotes().map((note) => ({ id: note.id, folderId: note.folderId ?? null, tags: note.tags })).sort((a, b) => a.id.localeCompare(b.id)),
    trash: store.listTrash().map((note) => note.id).sort(),
    folders: store.listFolders().map((folder) => folder.name).sort(),
  };
}

test("a batch applies in order, survives a restart, and its undo puts everything back", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "notepane-batch-"));
  directories.push(directory);
  const store = new StickyStore(directory);
  const bounds = { width: 900, height: 700 };
  const make = (text) => {
    const note = store.createNote(bounds);
    store.saveEditorContent({ noteId: note.id, blocksJSON: paragraphs(text), markdown: text });
    return note.id;
  };
  const standup = make("Standup Monday");
  const retro = make("Retro notes");
  const scratch = make("");
  const plan = make("Launch plan");
  const old = make("Old idea");
  store.deleteNote(old);
  const before = workspace(store);

  const purged = [];
  const result = applyNoteBatch(store, [
    { type: "createFolder", ref: "new-0", name: "Meetings" },
    { type: "move", noteId: standup, folderId: "new-0" },
    { type: "move", noteId: retro, folderId: "new-0" },
    { type: "tags", noteId: plan, tags: ["launch", "q4"] },
    { type: "trash", noteId: scratch },
    { type: "restore", noteId: old },
    { type: "createNote", blocksJSON: paragraphs("Combined"), folderId: "new-0" },
  ], { bounds, onPurge: (note) => purged.push(note.id) });

  const reopened = new StickyStore(directory);
  const meetings = reopened.listFolders().find((folder) => folder.name === "Meetings");
  assert.ok(meetings);
  assert.equal(reopened.getNote(standup).folderId, meetings.id);
  assert.equal(reopened.getNote(retro).folderId, meetings.id);
  assert.deepEqual(reopened.getNote(plan).tags, ["launch", "q4"]);
  assert.equal(reopened.getNote(scratch), null);
  assert.ok(reopened.listTrash().some((note) => note.id === scratch));
  assert.ok(reopened.getNote(old));
  const [combinedId] = result.created;
  assert.equal(reopened.getNote(combinedId).folderId, meetings.id);
  assert.match(reopened.getNote(combinedId).blocksJSON, /Combined/);

  // Undo, as the dialog sends it back.
  applyNoteBatch(reopened, result.undo, { bounds, onPurge: (note) => purged.push(note.id) });
  assert.deepEqual(workspace(reopened), before);
  // Only the note the batch made went for good.
  assert.deepEqual(purged, [combinedId]);
  assert.equal(reopened.getStoredNote(combinedId), null);
});

test("operations on notes that are gone are skipped, and a move that changes nothing leaves no undo", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "notepane-batch-"));
  directories.push(directory);
  const store = new StickyStore(directory);
  const note = store.createNote({ width: 900, height: 700 });
  const result = applyNoteBatch(store, [
    { type: "move", noteId: note.id, folderId: null },
    { type: "trash", noteId: "missing" },
    { type: "restore", noteId: note.id },
    { type: "tags", noteId: "missing", tags: ["x"] },
  ]);
  assert.deepEqual(result.undo, []);
  assert.deepEqual(result.restored, []);
});

test("a rewrite replaces a note's content, and its undo puts the content back as it was", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "notepane-batch-"));
  directories.push(directory);
  const store = new StickyStore(directory);
  const bounds = { width: 900, height: 700 };
  const note = store.createNote(bounds);
  store.saveEditorContent({ noteId: note.id, blocksJSON: paragraphs("Old text"), markdown: "Old text" });
  const before = { ...store.getNote(note.id) };

  const result = applyNoteBatch(store, [
    { type: "rewrite", noteId: note.id, blocksJSON: paragraphs("New text"), markdown: "New text" },
    { type: "rewrite", noteId: "gone", blocksJSON: paragraphs("x"), markdown: "x" },
  ], { bounds });
  const reopened = new StickyStore(directory);
  assert.match(reopened.getNote(note.id).blocksJSON, /New text/);
  assert.equal(reopened.getNote(note.id).markdown, "New text");
  assert.notEqual(reopened.getNote(note.id).bodyHash, before.bodyHash);
  assert.equal(result.undo.length, 1);

  applyNoteBatch(reopened, result.undo, { bounds });
  assert.equal(reopened.getNote(note.id).blocksJSON, before.blocksJSON);
  assert.equal(reopened.getNote(note.id).markdown, "Old text");
});
