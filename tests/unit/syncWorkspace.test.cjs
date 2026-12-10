// The storage split of device sync, phase 1 (docs/superpowers/specs/2026-12-02-remote-sync-design.md,
// 3장, 4장 1단계, 8.2): migrating notes.json into the workspace, writing one note at a time, order
// keys, block IDs, recovery, and the notes.json copy kept for older versions.

const fs = require("fs");
const os = require("os");
const path = require("path");
const test = require("node:test");
const assert = require("node:assert/strict");
const { StickyStore, openStickyStore } = require("../../electron/store.cjs");
const { assignBlockIds, noteHash } = require("../../electron/sync/noteFile.cjs");
const { isOrderKey, keyBetween, keysBetween, rekeyInOrder } = require("../../electron/sync/orderKey.cjs");
const { itemFileName, replaceDirectory, recoverDirectorySwap } = require("../../electron/sync/workspace.cjs");

const temporaryDirectories = [];

function createTemporaryDirectory() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "notepane-workspace-"));
  temporaryDirectories.push(directory);
  return directory;
}

test.after(() => {
  while (temporaryDirectories.length > 0) {
    fs.rmSync(temporaryDirectories.pop(), { recursive: true, force: true });
  }
});

function quietly(action) {
  const originalConsoleError = console.error;
  try {
    console.error = () => {};
    return action();
  } finally {
    console.error = originalConsoleError;
  }
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), "utf8");
}

function noteFile(directory, noteId) {
  return path.join(directory, "workspace", "notes", itemFileName(noteId));
}

function folderFile(directory, folderId) {
  return path.join(directory, "workspace", "folders", itemFileName(folderId));
}

function listNames(directory, prefix = "") {
  return fs.readdirSync(directory).filter((name) => name.startsWith(prefix)).sort();
}

function paragraph(id, text) {
  return { id, type: "paragraph", props: {}, content: [{ type: "text", text, styles: {} }], children: [] };
}

// notes.json as NotePane 0.5.19 leaves it: notes with numeric sortOrder, window state on each
// note, folders with their collapse state, settings at the root.
const RELEASE_NOTES_FILE = {
  version: 12,
  appTheme: { themeId: "nord", mode: "dark" },
  layoutMode: "tabs",
  tabsWindow: { alwaysOnTop: true, bounds: { x: 10, y: 20, width: 1100, height: 800 } },
  editorPreferences: { appZoom: 1.25, showTableOfContents: true },
  notes: [
    {
      id: "beta",
      title: "Beta",
      titleManuallyEdited: true,
      blocksJSON: JSON.stringify([paragraph("beta-1", "beta body")]),
      markdown: "beta body",
      bounds: { x: 40, y: 50, width: 700, height: 500 },
      theme: { tabTextColor: "#ffd7e8", tabTextOpacity: 1 },
      alwaysOnTop: true,
      seedDemoContent: false,
      editorFontFamily: "system",
      folderId: "work",
      tags: ["launch"],
      trashedAt: null,
      sortOrder: 2,
      createdAt: 2,
      updatedAt: 20,
    },
    {
      id: "alpha",
      title: "Alpha",
      titleManuallyEdited: false,
      // A template note an older version made: its blocks have no IDs.
      blocksJSON: JSON.stringify([
        { type: "heading", content: "Alpha" },
        { type: "paragraph", content: "alpha body", children: [{ type: "paragraph", content: "nested" }] },
      ]),
      markdown: "# Alpha",
      bounds: { x: 80, y: 90, width: 640, height: 480 },
      theme: { tabTextColor: null, tabTextOpacity: 1 },
      alwaysOnTop: false,
      seedDemoContent: true,
      editorFontFamily: "system",
      folderId: null,
      tags: [],
      trashedAt: null,
      sortOrder: 1,
      createdAt: 1,
      updatedAt: 10,
    },
    {
      id: "gamma",
      title: "Gamma",
      titleManuallyEdited: true,
      blocksJSON: JSON.stringify([paragraph("gamma-1", "gamma body")]),
      markdown: "gamma body",
      bounds: { x: 0, y: 0, width: 960, height: 720 },
      theme: { tabTextColor: null, tabTextOpacity: 1 },
      alwaysOnTop: false,
      seedDemoContent: false,
      editorFontFamily: "system",
      folderId: "work",
      tags: [],
      trashedAt: 30,
      sortOrder: 3,
      createdAt: 3,
      updatedAt: 30,
    },
  ],
  folders: [
    { id: "work", name: "Work", collapsed: true },
    { id: "home", name: "Home", collapsed: false },
  ],
};

const RELEASE_HISTORY_FILE = {
  version: 2,
  notes: {
    beta: [{ id: "v1", createdAt: 5, title: "Beta", blocksJSON: null, markdown: "older beta", source: "auto" }],
  },
};

function writeReleaseUserData(directory) {
  const text = JSON.stringify(RELEASE_NOTES_FILE, null, 2);
  fs.writeFileSync(path.join(directory, "notes.json"), text, "utf8");
  writeJson(path.join(directory, "note-history.json"), RELEASE_HISTORY_FILE);
  return text;
}

// What the user sees, without the fields that name this device's copy.
function visibleState(store) {
  const strip = ({ hash, vv, writtenBy, ...note }) => note;
  return {
    notes: store.listNotes().map(strip),
    trash: store.listTrash().map(strip),
    folders: store.listFolders(),
    appTheme: store.getAppTheme(),
    layoutMode: store.getLayoutMode(),
    tabsWindow: store.getTabsWindow(),
    editorPreferences: store.getEditorPreferences(),
  };
}

// ---- Order keys -------------------------------------------------------------------------------

test("order keys sort as strings and always leave room between two", () => {
  assert.equal(keyBetween(null, null), "a0");
  assert.equal(keyBetween("a0", null), "a1");
  assert.equal(keyBetween(null, "a0"), "Zz");
  const between = keyBetween("a0", "a1");
  assert.ok("a0" < between && between < "a1", between);

  const keys = keysBetween(null, null, 30);
  assert.deepEqual([...keys].sort(), keys);
  assert.equal(new Set(keys).size, 30);

  // Inserting again and again at the same place, at the front and at the end stays ordered.
  let list = ["a0", "a1"];
  for (let index = 0; index < 200; index += 1) {
    const at = index % 3 === 0 ? 1 : index % 3 === 1 ? 0 : list.length;
    list.splice(at, 0, keyBetween(list[at - 1] ?? null, list[at] ?? null));
  }
  assert.ok(list.every(isOrderKey));
  assert.deepEqual([...list].sort(), list);
  assert.equal(new Set(list).size, list.length);
  assert.equal(isOrderKey("a0V"), true);
  assert.equal(isOrderKey("a00"), false);
  assert.equal(isOrderKey(3), false);
});

test("putting items in a new order changes only the keys it must", () => {
  const keys = keysBetween(null, null, 5);
  // The last item moved to the front: only it gets a new key.
  const moved = rekeyInOrder([keys[4], keys[0], keys[1], keys[2], keys[3]]);
  assert.deepEqual(moved.slice(1), keys.slice(0, 4));
  assert.ok(moved[0] < keys[0]);
  // Items without a key get one where they stand.
  const filled = rekeyInOrder([keys[0], null, keys[1], null]);
  assert.equal(filled[0], keys[0]);
  assert.equal(filled[2], keys[1]);
  assert.deepEqual([...filled].sort(), filled);
});

// ---- Block IDs --------------------------------------------------------------------------------

test("block IDs from a note ID and position are the same in main and in the editor", async () => {
  const { assignBlockIds: assignInEditor, deterministicBlockId } = await import("../../src/model/blockIds.js");
  const { deterministicBlockId: deterministicInMain } = require("../../electron/sync/noteFile.cjs");
  const blocks = [
    { type: "heading", content: "Title" },
    { id: "kept", type: "paragraph", children: [{ type: "paragraph" }, { type: "bulletListItem", children: [{ type: "paragraph" }] }] },
    { type: "columnList", children: [{ type: "column", children: [{ type: "paragraph" }] }] },
  ];
  for (const noteId of ["3b0c5f0e-0000-4000-8000-000000000001", "first-note", "Ünïcode ✓"]) {
    const inMain = assignBlockIds(noteId, blocks);
    assert.deepEqual(assignInEditor(noteId, blocks), inMain);
    assert.deepEqual(assignInEditor(noteId, blocks, { replace: true }), assignBlockIds(noteId, blocks, { replace: true }));
    assert.equal(deterministicBlockId(noteId, "1.1.0"), deterministicInMain(noteId, "1.1.0"));
    // An ID already there is kept; the rest are made from the position.
    assert.equal(inMain[1].id, "kept");
    assert.equal(inMain[0].id, deterministicInMain(noteId, "0"));
    assert.equal(inMain[1].children[1].children[0].id, deterministicInMain(noteId, "1.1.0"));
    assert.match(inMain[2].children[0].children[0].id, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  }
  assert.notEqual(assignBlockIds("a", blocks)[0].id, assignBlockIds("b", blocks)[0].id);
  // The input is left as it was.
  assert.equal(blocks[0].id, undefined);
});

test("a template note's blocks get IDs from its note ID", () => {
  const store = new StickyStore(createTemporaryDirectory());
  const note = store.createNote({ width: 900, height: 700 }, { template: "default" });
  const blocks = JSON.parse(note.blocksJSON);
  const ids = [];
  const collect = (list) => list.forEach((block) => {
    ids.push(block.id);
    collect(block.children ?? []);
  });
  collect(blocks);
  assert.ok(ids.length > 10);
  assert.ok(ids.every((id) => typeof id === "string" && id));
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(blocks, assignBlockIds(note.id, blocks));

  const lastSession = store.deleteNote(note.id).activeNote;
  assert.equal(lastSession.seedDemoContent, true);
  assert.ok(JSON.parse(lastSession.blocksJSON).every((block) => typeof block.id === "string"));
});

// ---- Migration --------------------------------------------------------------------------------

test("a 0.5.19 data folder splits into the workspace and shows the same notes", () => {
  const directory = createTemporaryDirectory();
  const original = writeReleaseUserData(directory);

  const store = new StickyStore(directory);

  assert.deepEqual(store.listNotes().map((note) => note.id), ["alpha", "beta"]);
  assert.deepEqual(store.listTrash().map((note) => note.id), ["gamma"]);
  assert.deepEqual(store.listFolders(), [
    { id: "work", name: "Work", collapsed: true },
    { id: "home", name: "Home", collapsed: false },
  ]);
  const beta = store.getNote("beta");
  assert.equal(beta.title, "Beta");
  assert.equal(beta.folderId, "work");
  assert.deepEqual(beta.tags, ["launch"]);
  assert.deepEqual(beta.bounds, { x: 40, y: 50, width: 700, height: 500 });
  assert.equal(beta.alwaysOnTop, true);
  assert.equal(beta.blocksJSON, RELEASE_NOTES_FILE.notes[0].blocksJSON);
  assert.equal(store.listTrash()[0].trashedAt, 30);
  assert.equal(store.listNoteVersions("beta")[0].markdown, "older beta");
  assert.deepEqual(store.getAppTheme(), { themeId: "nord", mode: "dark" });
  assert.deepEqual(store.getTabsWindow(), RELEASE_NOTES_FILE.tabsWindow);
  assert.equal(store.getEditorPreferences().appZoom, 1.25);

  // The original is kept byte for byte, and the split is marked done.
  assert.deepEqual(listNames(directory, "notes.pre-split-"), [listNames(directory, "notes.pre-split-")[0]]);
  assert.equal(fs.readFileSync(path.join(directory, listNames(directory, "notes.pre-split-")[0]), "utf8"), original);
  const device = readJson(path.join(directory, "local", "device.json"));
  assert.match(device.deviceId, /^[0-9a-f-]{36}$/);
  assert.equal(device.deviceName, os.hostname());
  assert.ok(device.splitDone > 0);
  assert.deepEqual(device.collapsedFolderIds, ["work"]);
  assert.equal(device.layoutMode, "tabs");

  // One file per note and folder, without this device's window state.
  assert.deepEqual(listNames(path.join(directory, "workspace", "notes")), ["alpha.json", "beta.json", "gamma.json"]);
  const betaFile = readJson(noteFile(directory, "beta"));
  assert.equal(betaFile.format, 1);
  assert.equal(betaFile.schema, 1);
  assert.equal(betaFile.hash, noteHash(betaFile));
  assert.deepEqual(betaFile.vv, { [device.deviceId]: 1 });
  assert.equal(betaFile.writtenBy, device.deviceId);
  for (const field of ["sortOrder", "bounds", "alwaysOnTop"]) {
    assert.equal(Object.hasOwn(betaFile, field), false, field);
  }
  const keys = ["alpha", "beta", "gamma"].map((id) => readJson(noteFile(directory, id)).order);
  assert.ok(keys.every(isOrderKey));
  assert.deepEqual([...keys].sort(), keys);
  const workFile = readJson(folderFile(directory, "work"));
  assert.equal(workFile.parentId, null);
  assert.ok(workFile.order < readJson(folderFile(directory, "home")).order);
  assert.equal(Object.hasOwn(workFile, "collapsed"), false);
  const windows = readJson(path.join(directory, "local", "windows.json")).windows;
  assert.deepEqual(windows.beta, { bounds: { x: 40, y: 50, width: 700, height: 500 }, alwaysOnTop: true });

  // The older template note's blocks got IDs from its note ID.
  assert.deepEqual(
    JSON.parse(store.getNote("alpha").blocksJSON),
    assignBlockIds("alpha", JSON.parse(RELEASE_NOTES_FILE.notes[1].blocksJSON)),
  );

  // notes.json is now the copy for older versions, and a restart reads the workspace alone.
  const compat = readJson(path.join(directory, "notes.json"));
  assert.equal(compat.writtenByNewApp, true);
  assert.deepEqual(readJson(path.join(directory, "local", "compat-base.json")), compat);
  fs.rmSync(path.join(directory, "notes.json"));
  const reloaded = new StickyStore(directory);
  assert.deepEqual(visibleState(reloaded), visibleState(store));
  assert.deepEqual(listNames(directory, "notes.pre-split-").length, 1);
});

test("a split cut short before the workspace is in place runs again to the same result", () => {
  const cleanDirectory = createTemporaryDirectory();
  writeReleaseUserData(cleanDirectory);
  const clean = new StickyStore(cleanDirectory);

  const directory = createTemporaryDirectory();
  const original = writeReleaseUserData(directory);
  const workspace = path.join(directory, "workspace");
  const originalRename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (to === workspace) {
      throw Object.assign(new Error("power cut"), { code: "EIO" });
    }
    return originalRename(from, to);
  };
  try {
    assert.throws(() => new StickyStore(directory), /power cut/);
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(fs.existsSync(workspace), false);
  assert.equal(fs.readFileSync(path.join(directory, "notes.json"), "utf8"), original);

  const store = new StickyStore(directory);
  assert.deepEqual(visibleState(store), visibleState(clean));
  assert.equal(listNames(directory, "notes.pre-split-").length, 1);
  assert.deepEqual(listNames(directory).filter((name) => name.startsWith("workspace")), ["workspace"]);
  // The device ID written before the split is the one its note files name.
  const deviceId = readJson(path.join(directory, "local", "device.json")).deviceId;
  assert.equal(readJson(noteFile(directory, "beta")).writtenBy, deviceId);
});

test("a workspace swap cut short between its two renames is finished on the next start", () => {
  const directory = createTemporaryDirectory();
  const target = path.join(directory, "workspace");
  // What a power cut right after the old directory was moved aside leaves.
  fs.mkdirSync(`${target}.previous`);
  fs.writeFileSync(path.join(`${target}.previous`, "old.txt"), "old");
  fs.mkdirSync(`${target}.next`);
  fs.writeFileSync(path.join(`${target}.next`, "new.txt"), "new");
  fs.writeFileSync(path.join(`${target}.next`, ".complete"), "");

  recoverDirectorySwap(target);
  assert.deepEqual(listNames(target), ["new.txt"]);
  assert.deepEqual(listNames(directory), ["workspace"]);
});

// fs.renameSync failing onto `target` with each listed code in turn, then working again.
function withFailingRenamesOnto(target, codes, action) {
  const originalRename = fs.renameSync;
  const remaining = [...codes];
  fs.renameSync = (from, to) => {
    if (to === target && remaining.length > 0) {
      const code = remaining.shift();
      throw Object.assign(new Error(`${code}: simulated rename failure`), { code });
    }
    return originalRename(from, to);
  };
  try {
    return action();
  } finally {
    fs.renameSync = originalRename;
  }
}

test("a directory swap whose new directory cannot be moved in puts the old one back", () => {
  const directory = createTemporaryDirectory();
  const target = path.join(directory, "workspace");
  replaceDirectory(target, (next) => fs.writeFileSync(path.join(next, "old.txt"), "old"));

  assert.throws(
    () => withFailingRenamesOnto(target, ["EIO"], () =>
      replaceDirectory(target, (next) => fs.writeFileSync(path.join(next, "new.txt"), "new"))),
    { code: "EIO" },
  );
  assert.deepEqual(listNames(target), ["old.txt"]);
  assert.deepEqual(listNames(directory), ["workspace"]);

  // When even putting it back fails, the next start brings the old one back, not the new one.
  assert.throws(() => withFailingRenamesOnto(target, ["EIO", "EIO"], () =>
    replaceDirectory(target, (next) => fs.writeFileSync(path.join(next, "new.txt"), "new"))));
  assert.equal(fs.existsSync(target), false);
  recoverDirectorySwap(target);
  assert.deepEqual(listNames(target), ["old.txt"]);

  // A rename blocked for a moment by a scanner is tried again.
  withFailingRenamesOnto(target, ["EPERM", "EBUSY"], () =>
    replaceDirectory(target, (next) => fs.writeFileSync(path.join(next, "new.txt"), "new")));
  assert.deepEqual(listNames(target), ["new.txt"]);
});

test("a start that finds the workspace but no marker only writes the marker again", () => {
  const directory = createTemporaryDirectory();
  writeReleaseUserData(directory);
  const store = new StickyStore(directory);
  store.updateContent({
    noteId: "beta",
    blocksJSON: JSON.stringify([paragraph("beta-1", "edited after the split")]),
    markdown: "edited after the split",
  });
  store.updateEditorPreferences({ ...store.getEditorPreferences(), appZoom: 1.5 });
  store.writeCompatCopyIfChanged();
  const workspaceBefore = listNames(path.join(directory, "workspace", "notes"))
    .map((name) => fs.readFileSync(path.join(directory, "workspace", "notes", name), "utf8"));

  // local/ is gone: the marker, the device ID, window state and the copy's base with it.
  fs.rmSync(path.join(directory, "local"), { recursive: true });
  const reloaded = new StickyStore(directory);

  assert.match(reloaded.getNote("beta").markdown, /edited after the split/);
  assert.equal(reloaded.getEditorPreferences().appZoom, 1.5);
  assert.deepEqual(reloaded.getNote("beta").bounds, { x: 40, y: 50, width: 700, height: 500 });
  assert.ok(readJson(path.join(directory, "local", "device.json")).splitDone > 0);
  assert.equal(listNames(directory, "notes.pre-split-").length, 1);
  const workspaceAfter = listNames(path.join(directory, "workspace", "notes"))
    .map((name) => fs.readFileSync(path.join(directory, "workspace", "notes", name), "utf8"));
  assert.deepEqual(workspaceAfter, workspaceBefore);
});

test("a missing workspace after the split is restored only from a copy the user picks", () => {
  const directory = createTemporaryDirectory();
  writeReleaseUserData(directory);
  const store = new StickyStore(directory);
  store.updateAppearance("beta", { title: "Renamed after the split", titleManuallyEdited: true });
  store.writeCompatCopyIfChanged();
  const compatText = fs.readFileSync(path.join(directory, "notes.json"), "utf8");
  fs.rmSync(path.join(directory, "workspace"), { recursive: true });

  const recovering = new StickyStore(directory);
  assert.equal(recovering.needsRecovery(), true);
  assert.deepEqual(recovering.listNotes(), []);
  // Nothing is split again or written while it waits.
  assert.equal(fs.existsSync(path.join(directory, "workspace")), false);
  assert.equal(fs.readFileSync(path.join(directory, "notes.json"), "utf8"), compatText);
  const sources = recovering.getRecoverySources();
  assert.deepEqual(sources.map((source) => source.kind).sort(), ["compat", "pre-split"]);
  const compatSource = sources.find((source) => source.kind === "compat");
  assert.equal(compatSource.noteCount, 2);
  assert.equal(compatSource.trashCount, 1);

  // The copy from the update has the title from before; notes.json is kept beside it.
  const preSplit = sources.find((source) => source.kind === "pre-split");
  recovering.recoverFrom(preSplit.path);
  assert.equal(recovering.needsRecovery(), false);
  assert.equal(recovering.getNote("beta").title, "Beta");
  assert.deepEqual(recovering.listTrash().map((note) => note.id), ["gamma"]);
  assert.equal(listNames(directory, "notes.pre-recovery-").length, 1);
  assert.equal(fs.readFileSync(path.join(directory, listNames(directory, "notes.pre-recovery-")[0]), "utf8"), compatText);

  // Restoring from notes.json, the latest copy, keeps the rename.
  fs.rmSync(path.join(directory, "workspace"), { recursive: true });
  fs.writeFileSync(path.join(directory, "notes.json"), compatText, "utf8");
  const again = new StickyStore(directory);
  again.recoverFrom(again.getRecoverySources().find((source) => source.kind === "compat").path);
  assert.equal(again.getNote("beta").title, "Renamed after the split");
  assert.equal(new StickyStore(directory).needsRecovery(), false);
});

test("a missing workspace with no copy to restore from starts empty and says so", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  store.createNote({ width: 900, height: 700 });
  fs.rmSync(path.join(directory, "workspace"), { recursive: true });
  fs.rmSync(path.join(directory, "notes.json"));

  const reloaded = quietly(() => new StickyStore(directory));
  assert.equal(reloaded.needsRecovery(), false);
  assert.deepEqual(reloaded.listNotes(), []);
  assert.equal(reloaded.getLoadIssues()[0].fileName, "workspace");
});

// ---- Writing one note at a time ---------------------------------------------------------------

function recordWrites(action) {
  const written = [];
  const originalRename = fs.renameSync;
  fs.renameSync = (from, to) => {
    written.push(to);
    return originalRename(from, to);
  };
  try {
    action();
  } finally {
    fs.renameSync = originalRename;
  }
  return written;
}

test("a save writes only that note's file, and window state only local/windows.json", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const first = store.createNote({ width: 900, height: 700 });
  const second = store.createNote({ width: 900, height: 700 });
  const third = store.createNote({ width: 900, height: 700 });
  const relative = (written) => written.map((filePath) => path.relative(directory, filePath));

  assert.deepEqual(relative(recordWrites(() => store.updateContent({
    noteId: second.id,
    blocksJSON: JSON.stringify([paragraph("p", "second")]),
    markdown: "second",
  }))).filter((name) => name !== "note-history.json"), [path.join("workspace", "notes", `${second.id}.json`)]);

  // Moving the last note to the front rewrites that note alone.
  const reordered = recordWrites(() => store.reorderNotes([third.id, first.id, second.id]));
  assert.deepEqual(relative(reordered), [path.join("workspace", "notes", `${third.id}.json`)]);
  assert.deepEqual(new StickyStore(directory).listNotes().map((note) => note.id), [third.id, first.id, second.id]);
  assert.deepEqual(store.listNotes().map((note) => note.sortOrder), [1, 2, 3]);

  for (const action of [
    () => store.updateBounds(first.id, { x: 5, y: 6, width: 800, height: 600 }),
    () => store.setAlwaysOnTop(first.id, true),
  ]) {
    assert.deepEqual(relative(recordWrites(action)), [path.join("local", "windows.json")]);
  }
  for (const action of [
    () => store.updateLayoutMode("sticky"),
    () => store.updateAppTheme({ themeId: "nord" }),
    () => store.setTabsWindowAlwaysOnTop(true),
  ]) {
    assert.deepEqual(relative(recordWrites(action)), [path.join("local", "device.json")]);
  }
  const reloaded = new StickyStore(directory);
  assert.equal(reloaded.getNote(first.id).alwaysOnTop, true);
  assert.deepEqual(reloaded.getNote(first.id).bounds, { x: 5, y: 6, width: 800, height: 600 });
});

test("a note file keeps fields this version does not know through a save", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const note = store.createNote({ width: 900, height: 700 });
  const file = readJson(noteFile(directory, note.id));
  writeJson(noteFile(directory, note.id), { ...file, versionOf: { noteId: "x" }, futureField: [1, 2] });

  const reloaded = new StickyStore(directory);
  reloaded.setNoteTags({ noteId: note.id, tags: ["kept"] });
  const saved = readJson(noteFile(directory, note.id));
  assert.deepEqual(saved.futureField, [1, 2]);
  assert.deepEqual(saved.versionOf, { noteId: "x" });
  assert.deepEqual(saved.tags, ["kept"]);
  assert.equal(saved.hash, noteHash(saved));
  // Window state, the rank and the hash fields are not note content.
  assert.equal(noteHash(saved), noteHash({ ...saved, updatedAt: 1, vv: { other: 9 }, writtenBy: "other" }));
  assert.notEqual(noteHash(saved), noteHash({ ...saved, futureField: [] }));
});

test("folders keep a parent and an order key, and a deleted folder's folders move up", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const outer = store.createFolder({ name: "Outer" });
  const inner = store.createFolder({ name: "Inner" });
  const last = store.createFolder({ name: "Last" });
  writeJson(folderFile(directory, inner.id), { ...readJson(folderFile(directory, inner.id)), parentId: outer.id });
  const reloaded = new StickyStore(directory);
  assert.equal(reloaded.getFolder(inner.id).parentId, outer.id);

  const moved = recordWrites(() => reloaded.moveFolder({ id: last.id, toIndex: 0 }));
  assert.deepEqual(moved, [folderFile(directory, last.id)]);
  assert.deepEqual(reloaded.listFolders().map((folder) => folder.id), [last.id, outer.id, inner.id]);

  reloaded.deleteFolder(outer.id);
  assert.equal(readJson(folderFile(directory, inner.id)).parentId, null);
  assert.equal(fs.existsSync(folderFile(directory, outer.id)), false);
  assert.deepEqual(new StickyStore(directory).listFolders().map((folder) => folder.id), [last.id, inner.id]);
});

test("a sticky window closed by hand stays closed after a restart", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const note = store.createNote({ width: 900, height: 700 });
  store.setStickyWindowClosed(note.id, true);
  assert.equal(readJson(path.join(directory, "local", "windows.json")).windows[note.id].closed, true);

  const reloaded = new StickyStore(directory);
  assert.equal(reloaded.isStickyWindowClosed(note.id), true);
  reloaded.clearClosedStickyWindows();
  assert.equal(new StickyStore(directory).isStickyWindowClosed(note.id), false);
});

// ---- The copy for older versions ----------------------------------------------------------------

test("notes.json is written in the old form, with the marker, only when something changed", () => {
  const directory = createTemporaryDirectory();
  writeReleaseUserData(directory);
  const store = new StickyStore(directory);
  assert.deepEqual(recordWrites(() => store.writeCompatCopyIfChanged()), []);

  store.reorderNotes(["beta", "alpha"]);
  store.writeCompatCopyIfChanged();
  const compat = readJson(path.join(directory, "notes.json"));
  assert.equal(compat.version, 12);
  assert.equal(compat.writtenByNewApp, true);
  const byId = new Map(compat.notes.map((note) => [note.id, note]));
  assert.ok(byId.get("beta").sortOrder < byId.get("alpha").sortOrder);
  assert.deepEqual(byId.get("beta").bounds, { x: 40, y: 50, width: 700, height: 500 });
  for (const field of ["order", "hash", "vv", "writtenBy", "format", "schema"]) {
    assert.equal(Object.hasOwn(byId.get("beta"), field), false, field);
  }
  assert.deepEqual(compat.folders, [
    { id: "work", name: "Work", collapsed: true },
    { id: "home", name: "Home", collapsed: false },
  ]);
  assert.deepEqual(readJson(path.join(directory, "local", "compat-base.json")), compat);
});

// What NotePane 0.5.19 does when it saves: it reads notes.json and writes it back with only the
// fields it knows, so the marker is gone.
function editAsOlderApp(directory, edit) {
  const state = readJson(path.join(directory, "notes.json"));
  delete state.writtenByNewApp;
  edit(state);
  writeJson(path.join(directory, "notes.json"), state);
}

test("what an older version changed in notes.json is taken in on the next start", () => {
  const directory = createTemporaryDirectory();
  writeReleaseUserData(directory);
  const store = new StickyStore(directory);
  store.writeCompatCopyIfChanged();

  editAsOlderApp(directory, (state) => {
    const alpha = state.notes.find((note) => note.id === "alpha");
    const alphaBlocks = JSON.parse(alpha.blocksJSON);
    alpha.blocksJSON = JSON.stringify([...alphaBlocks, paragraph("old-app-block", "typed in the older app")]);
    alpha.markdown = "typed in the older app";
    alpha.bounds = { x: 300, y: 300, width: 700, height: 600 };
    const beta = state.notes.find((note) => note.id === "beta");
    beta.title = "Beta from the older app";
    beta.tags = ["launch", "older"];
    // Purged in the older app: it is kept.
    state.notes = state.notes.filter((note) => note.id !== "gamma");
    // Made in the older app.
    state.notes.push({
      id: "delta",
      title: "Delta",
      titleManuallyEdited: true,
      blocksJSON: JSON.stringify([{ type: "paragraph", content: "delta body" }]),
      markdown: "delta body",
      bounds: { x: 1, y: 2, width: 700, height: 500 },
      theme: { tabTextColor: null, tabTextOpacity: 1 },
      alwaysOnTop: false,
      seedDemoContent: false,
      editorFontFamily: "system",
      folderId: "home",
      tags: [],
      trashedAt: null,
      sortOrder: 3,
      createdAt: 4,
      updatedAt: 40,
    });
    // Dragged beta above alpha, as the older app numbers them.
    alpha.sortOrder = 2;
    beta.sortOrder = 1;
    state.appTheme = { themeId: "dracula", mode: "dark" };
    state.folders[1].name = "House";
  });

  const reloaded = new StickyStore(directory);
  const alpha = reloaded.getNote("alpha");
  assert.match(alpha.blocksJSON, /typed in the older app/);
  assert.match(alpha.blocksJSON, /nested/);
  assert.deepEqual(alpha.bounds, { x: 300, y: 300, width: 700, height: 600 });
  assert.equal(reloaded.getNote("beta").title, "Beta from the older app");
  assert.deepEqual(reloaded.getNote("beta").tags, ["launch", "older"]);
  assert.deepEqual(reloaded.listTrash().map((note) => note.id), ["gamma"]);
  assert.deepEqual(reloaded.listNotes().map((note) => note.id), ["beta", "alpha", "delta"]);
  assert.equal(reloaded.getNote("delta").folderId, "home");
  assert.ok(JSON.parse(reloaded.getNote("delta").blocksJSON).every((block) => typeof block.id === "string"));
  assert.deepEqual(reloaded.getAppTheme(), { themeId: "dracula", mode: "dark" });
  assert.equal(reloaded.listFolders()[1].name, "House");
  assert.equal(readJson(noteFile(directory, "delta")).order > readJson(noteFile(directory, "alpha")).order, true);
  // The copy is the new app's again, and a second start changes nothing.
  assert.equal(readJson(path.join(directory, "notes.json")).writtenByNewApp, true);
  const files = listNames(path.join(directory, "workspace", "notes"))
    .map((name) => fs.readFileSync(path.join(directory, "workspace", "notes", name), "utf8"));
  const again = new StickyStore(directory);
  assert.deepEqual(visibleState(again), visibleState(reloaded));
  assert.deepEqual(
    listNames(path.join(directory, "workspace", "notes"))
      .map((name) => fs.readFileSync(path.join(directory, "workspace", "notes", name), "utf8")),
    files,
  );
});

test("a note both versions changed differently keeps this app's and adds the older app's beside it", () => {
  const directory = createTemporaryDirectory();
  writeReleaseUserData(directory);
  const store = new StickyStore(directory);
  store.writeCompatCopyIfChanged();
  // Edited here after the last copy was written (the app stopped before it wrote the next one).
  store.updateContent({
    noteId: "beta",
    blocksJSON: JSON.stringify([paragraph("beta-1", "edited in the new app")]),
    markdown: "edited in the new app",
  });
  editAsOlderApp(directory, (state) => {
    const beta = state.notes.find((note) => note.id === "beta");
    beta.blocksJSON = JSON.stringify([paragraph("beta-1", "edited in the older app")]);
    beta.markdown = "edited in the older app";
  });
  const editedCopy = fs.readFileSync(path.join(directory, "notes.json"));
  const baseCopy = fs.readFileSync(path.join(directory, "local", "compat-base.json"));

  const reloaded = new StickyStore(directory);
  assert.match(reloaded.getNote("beta").blocksJSON, /edited in the new app/);
  const copies = reloaded.listNotes().filter((note) => /edited in the older app/.test(note.blocksJSON));
  assert.equal(copies.length, 1);
  assert.equal(copies[0].title, "Beta (older NotePane)");
  assert.deepEqual(reloaded.listNotes().map((note) => note.id), ["alpha", "beta", copies[0].id]);

  // Taken in once: a start that stopped before it wrote notes.json again finds the same files,
  // and does not add a second copy.
  fs.writeFileSync(path.join(directory, "notes.json"), editedCopy);
  fs.writeFileSync(path.join(directory, "local", "compat-base.json"), baseCopy);
  const again = new StickyStore(directory);
  assert.match(again.getNote("beta").blocksJSON, /edited in the new app/);
  assert.equal(again.listNotes().filter((note) => /edited in the older app/.test(note.blocksJSON)).length, 1);
});

test("notes.json that still carries the marker is not read back", () => {
  const directory = createTemporaryDirectory();
  writeReleaseUserData(directory);
  new StickyStore(directory).writeCompatCopyIfChanged();
  const state = readJson(path.join(directory, "notes.json"));
  state.notes.find((note) => note.id === "beta").title = "Changed between the two writes";
  writeJson(path.join(directory, "notes.json"), state);

  assert.equal(new StickyStore(directory).getNote("beta").title, "Beta");
});

// ---- Review fixes: nothing kept aside loses its images or files ----------------------------------

function imageBlocks(url) {
  return JSON.stringify([{ id: "image-block", type: "image", props: { url }, children: [] }]);
}

test("a recovery deletes no image that the moved-aside workspace or a kept copy still uses", () => {
  const directory = createTemporaryDirectory();
  writeReleaseUserData(directory);
  const store = new StickyStore(directory);
  const inCopy = store.assets.put(Buffer.from("used by notes.json only"), "image/png");
  const inWorkspace = store.assets.put(Buffer.from("used by the workspace only"), "image/png");
  store.updateContent({ noteId: "beta", blocksJSON: imageBlocks(inCopy), markdown: "" });
  store.writeCompatCopyIfChanged();
  // Added after the last copy was written: only the workspace knows it.
  store.updateContent({ noteId: "alpha", blocksJSON: imageBlocks(inWorkspace), markdown: "" });
  // The notes folder can no longer be listed.
  const notesDirectory = path.join(directory, "workspace", "notes");
  fs.renameSync(notesDirectory, path.join(directory, "workspace", "notes-moved"));
  fs.writeFileSync(notesDirectory, "not a folder");

  const recovering = new StickyStore(directory);
  assert.equal(recovering.needsRecovery(), true);
  // The copy from the update knows neither picture.
  recovering.recoverFrom(recovering.getRecoverySources().find((source) => source.kind === "pre-split").path);
  assert.ok(fs.existsSync(recovering.assets.filePathFor(inCopy)));
  assert.ok(fs.existsSync(recovering.assets.filePathFor(inWorkspace)));
  const issue = recovering.getLoadIssues().find((candidate) => candidate.kind === "recovered");
  assert.match(issue.backupPath, /workspace\.unreadable-/);

  // Later starts clean up, but keep what the kept copies use.
  const orphan = recovering.assets.put(Buffer.from("used by nothing"), "image/png");
  const later = new StickyStore(directory);
  assert.equal(later.getLoadIssues().length, 0);
  assert.equal(fs.existsSync(later.assets.filePathFor(orphan)), false);
  assert.ok(fs.existsSync(later.assets.filePathFor(inCopy)));
  assert.ok(fs.existsSync(later.assets.filePathFor(inWorkspace)));
});

test("a backup import whose swap fails keeps the workspace and the app's edits", () => {
  const directory = createTemporaryDirectory();
  writeReleaseUserData(directory);
  const store = new StickyStore(directory);
  const backupSource = new StickyStore(createTemporaryDirectory());
  backupSource.createNote({ width: 900, height: 700 });
  const backup = backupSource.createBackup();
  const workspace = path.join(directory, "workspace");

  assert.throws(() => withFailingRenamesOnto(workspace, ["EIO"], () => store.restoreBackup(backup)), { code: "EIO" });
  assert.deepEqual(store.listNotes().map((note) => note.id), ["alpha", "beta"]);
  store.updateContent({ noteId: "beta", blocksJSON: imageBlocks("https://example.com/a.png"), markdown: "after" });

  const reloaded = new StickyStore(directory);
  assert.deepEqual(reloaded.listNotes().map((note) => note.id), ["alpha", "beta"]);
  assert.deepEqual(reloaded.listTrash().map((note) => note.id), ["gamma"]);
  assert.equal(reloaded.getNote("beta").markdown, "after");
  assert.deepEqual(listNames(directory).filter((name) => name.startsWith("workspace")), ["workspace"]);
});

test("when the old workspace cannot even be put back, saves fail and the next start restores it", () => {
  const directory = createTemporaryDirectory();
  writeReleaseUserData(directory);
  const store = new StickyStore(directory);
  const backupSource = new StickyStore(createTemporaryDirectory());
  backupSource.createNote({ width: 900, height: 700 });
  const backup = backupSource.createBackup();
  const workspace = path.join(directory, "workspace");

  assert.throws(() => withFailingRenamesOnto(workspace, ["EIO", "EIO"], () => store.restoreBackup(backup)));
  assert.equal(fs.existsSync(workspace), false);
  // A save does not make a new workspace holding this one note.
  assert.throws(
    () => store.updateContent({ noteId: "beta", blocksJSON: imageBlocks("https://example.com/a.png"), markdown: "x" }),
    { code: "ENOENT" },
  );
  assert.equal(fs.existsSync(workspace), false);

  const reloaded = new StickyStore(directory);
  assert.deepEqual(reloaded.listNotes().map((note) => note.id), ["alpha", "beta"]);
  assert.deepEqual(reloaded.listTrash().map((note) => note.id), ["gamma"]);
});

test("a backup import whose clean-up fails is still the workspace the app shows", () => {
  const directory = createTemporaryDirectory();
  writeReleaseUserData(directory);
  const store = new StickyStore(directory);
  const backupSource = new StickyStore(createTemporaryDirectory());
  const imported = backupSource.createNote({ width: 900, height: 700 });
  const backup = backupSource.createBackup();
  const previous = path.join(directory, "workspace.previous");
  const originalRm = fs.rmSync;
  fs.rmSync = (target, options) => {
    if (target === previous && fs.existsSync(previous)) {
      throw Object.assign(new Error("EBUSY: simulated"), { code: "EBUSY" });
    }
    return originalRm(target, options);
  };
  try {
    quietly(() => store.restoreBackup(backup));
  } finally {
    fs.rmSync = originalRm;
  }
  assert.deepEqual(store.listNotes().map((note) => note.id), [imported.id]);
  const reloaded = new StickyStore(directory);
  assert.deepEqual(reloaded.listNotes().map((note) => note.id), [imported.id]);
  assert.equal(fs.existsSync(previous), false);
});

test("a save after the workspace went away while the app ran fails, and the next start offers recovery", () => {
  const directory = createTemporaryDirectory();
  writeReleaseUserData(directory);
  const store = new StickyStore(directory);
  store.writeCompatCopyIfChanged();
  fs.rmSync(path.join(directory, "workspace"), { recursive: true });

  assert.throws(() => store.setNoteTags({ noteId: "beta", tags: ["lost"] }), { code: "ENOENT" });
  assert.throws(() => store.createFolder({ name: "Lost" }), { code: "ENOENT" });
  assert.equal(fs.existsSync(path.join(directory, "workspace")), false);
  assert.equal(new StickyStore(directory).needsRecovery(), true);
});

test("a note file that could not be read is kept through a backup import", () => {
  const directory = createTemporaryDirectory();
  writeReleaseUserData(directory);
  const store = new StickyStore(directory);
  const backup = store.createBackup();
  fs.writeFileSync(noteFile(directory, "beta"), "{broken", "utf8");

  const reloaded = quietly(() => new StickyStore(directory));
  const kept = reloaded.getLoadIssues()[0].backupPath;
  assert.equal(path.dirname(kept), path.join(directory, "unreadable"));
  reloaded.restoreBackup(backup);
  assert.equal(fs.readFileSync(kept, "utf8"), "{broken");
});

test("a store that cannot open reports why, naming the data folder", () => {
  const directory = createTemporaryDirectory();
  // A file where the data folder should be: nothing in it can be read or written.
  const userDataPath = path.join(directory, "NotePane");
  fs.writeFileSync(userDataPath, "not a folder");
  let failure = null;
  const store = openStickyStore(userDataPath, (reported) => {
    failure = reported;
  });
  assert.equal(store, null);
  assert.ok(failure.detail.includes(userDataPath));
  assert.ok(failure.error instanceof Error);
  assert.equal(fs.readFileSync(userDataPath, "utf8"), "not a folder");
  assert.ok(openStickyStore(createTemporaryDirectory(), () => assert.fail("opened")) instanceof StickyStore);
});
