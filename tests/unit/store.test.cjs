const fs = require("fs");
const os = require("os");
const path = require("path");
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  StickyStore,
  NOTE_PANE_BACKUP_FORMAT,
  NOTE_PANE_BACKUP_VERSION,
  DEFAULT_KEYBOARD_SHORTCUTS,
  DEFAULT_KEYBOARD_SHORTCUT_ENABLED,
  normalizeLook,
  normalizeNoteTags,
} = require("../../electron/store.cjs");
const { itemFileName } = require("../../electron/sync/workspace.cjs");

test("creates, saves, and reloads a local note", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const note = store.createNote({ width: 900, height: 700 });

  store.updateContent({
    noteId: note.id,
    blocksJSON: JSON.stringify([{ type: "paragraph", content: "Saved" }]),
    markdown: "Saved",
  });
  store.updateBounds(note.id, { x: 25, y: 50, width: 1000, height: 800 });
  store.updateAppearance(note.id, {
    title: "  Project note  ",
    titleManuallyEdited: true,
    theme: {
      mode: "dark",
      tabBackgroundColor: "#B9E4FF",
      tabTextColor: "#111111",
      tabTextOpacity: 0.42,
    },
  });
  store.updateAppTheme({ mode: "dark" });
  store.setAlwaysOnTop(note.id, false);

  const reloadedStore = new StickyStore(directory);
  const reloaded = reloadedStore.getNote(note.id);

  assert.equal(reloaded.title, "Project note");
  assert.equal(reloaded.titleManuallyEdited, true);
  assert.equal(reloaded.markdown, "Saved");
  assert.match(reloaded.blocksJSON, /Saved/);
  assert.deepEqual(reloaded.bounds, { x: 25, y: 50, width: 1000, height: 800 });
  assert.deepEqual(reloaded.theme, {
    tabTextColor: "#111111",
    tabTextOpacity: 0.42,
  });
  assert.deepEqual(reloadedStore.getAppTheme(), {
    themeId: "notepane-dark",
    mode: "dark",
  });
  assert.equal(reloadedStore.getLayoutMode(), "tabs");
  assert.equal(reloaded.alwaysOnTop, false);
  assert.equal(reloaded.seedDemoContent, false);
});

test("stores, reloads, and restores note versions", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const note = store.createNote({ width: 900, height: 700 });

  store.updateContent({
    noteId: note.id,
    blocksJSON: JSON.stringify([{ type: "paragraph", content: "First" }]),
    markdown: "First",
  });
  const first = store.createNoteVersion(note.id, { source: "manual" });
  store.updateContent({
    noteId: note.id,
    blocksJSON: JSON.stringify([{ type: "paragraph", content: "Second" }]),
    markdown: "Second",
  });
  const second = store.createNoteVersion(note.id, { source: "manual" });

  assert.equal(store.createNoteVersion(note.id).id, second.id);
  const reloadedVersions = new StickyStore(directory).listNoteVersions(note.id);
  assert.deepEqual(reloadedVersions.slice(0, 2).map((item) => item.id), [second.id, first.id]);
  assert.deepEqual(reloadedVersions.slice(0, 2).map((item) => item.source), ["manual", "manual"]);

  const restored = store.restoreNoteVersion(note.id, first.id);
  assert.match(restored.blocksJSON, /First/);
  assert.match(new StickyStore(directory).getNote(note.id).blocksJSON, /First/);
  assert.equal(store.listNoteVersions(note.id).length, 3);
  assert.equal(store.listNoteVersions(note.id).at(-1).source, "auto");
});

test("creates a note with an optional initial theme", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const note = store.createNote(
    { width: 900, height: 700 },
    {
      theme: {
        tabTextColor: "#ffd7e8",
        tabTextOpacity: 1,
      },
    },
  );

  assert.deepEqual(note.theme, {
    tabTextColor: "#ffd7e8",
    tabTextOpacity: 1,
  });
  assert.deepEqual(new StickyStore(directory).getNote(note.id).theme, {
    tabTextColor: "#ffd7e8",
    tabTextOpacity: 1,
  });
});

test("creates an applied default template when requested", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const note = store.createNote(
    { width: 900, height: 700 },
    { template: "default" },
  );

  assert.equal(note.title, "NotePane");
  assert.equal(note.seedDemoContent, false);
  assert.match(note.blocksJSON, /Launch checklist/);

  const reloaded = new StickyStore(directory).getNote(note.id);
  assert.equal(reloaded.title, "NotePane");
  assert.equal(reloaded.seedDemoContent, false);
  assert.match(reloaded.blocksJSON, /Workspace modes/);
});

test("marks only explicitly seeded notes for demo content", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const initialNote = store.createNote(
    { width: 900, height: 700 },
    { seedDemoContent: true },
  );
  const laterNote = store.createNote({ width: 900, height: 700 });

  assert.equal(initialNote.seedDemoContent, true);
  assert.equal(laterNote.seedDemoContent, false);
  assert.equal(store.getNote(initialNote.id).seedDemoContent, true);
  assert.equal(store.getNote(laterNote.id).seedDemoContent, false);

  store.updateContent({
    noteId: initialNote.id,
    blocksJSON: JSON.stringify([{ type: "paragraph", content: "Edited" }]),
    markdown: "Edited",
  });

  assert.equal(store.getNote(initialNote.id).seedDemoContent, false);
});

test("reorders notes without changing creation timestamps", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const firstNote = store.createNote({ width: 900, height: 700 });
  const secondNote = store.createNote({ width: 900, height: 700 });
  const thirdNote = store.createNote({ width: 900, height: 700 });

  const originalCreatedAt = new Map(
    store.listNotes().map((note) => [note.id, note.createdAt]),
  );
  const reordered = store.reorderNotes([
    thirdNote.id,
    firstNote.id,
    secondNote.id,
  ]);

  assert.deepEqual(reordered.notes.map((note) => note.id), [
    thirdNote.id,
    firstNote.id,
    secondNote.id,
  ]);
  assert.deepEqual(new StickyStore(directory).listNotes().map((note) => note.id), [
    thirdNote.id,
    firstNote.id,
    secondNote.id,
  ]);
  assert.deepEqual(
    new StickyStore(directory).listNotes().map((note) => note.createdAt),
    [thirdNote.id, firstNote.id, secondNote.id].map((noteId) =>
      originalCreatedAt.get(noteId),
    ),
  );
});

test("normalizes invalid blocks JSON and clamps window bounds", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const note = store.createNote({ width: 10, height: 10 });

  assert.equal(note.bounds.width, 320);
  assert.equal(note.bounds.height, 260);

  store.updateContent({
    noteId: note.id,
    blocksJSON: "not-json",
    markdown: "Fallback",
  });

  assert.equal(store.getNote(note.id).blocksJSON, null);
  assert.equal(store.getNote(note.id).markdown, "Fallback");

  store.updateAppearance(note.id, {
    title: "",
    theme: {
      mode: "solarized",
      tabBackgroundColor: "yellow",
      tabTextColor: "black",
      tabTextOpacity: 5,
    },
  });

  assert.equal(store.getNote(note.id).title, "Fallback");
  assert.equal(store.getNote(note.id).titleManuallyEdited, false);
  assert.deepEqual(store.getNote(note.id).theme, {
    tabTextColor: null,
    tabTextOpacity: 1,
  });
});

test("derives note titles from content until the title is manually edited", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const note = store.createNote({ width: 900, height: 700 });
  const longTitle = "Automatic title should be sliced after the configured title length";

  assert.equal(note.title, "Untitled");
  assert.equal(note.titleManuallyEdited, false);

  store.updateContent({
    noteId: note.id,
    blocksJSON: JSON.stringify([
      { type: "paragraph" },
      { type: "heading", content: longTitle },
    ]),
    markdown: "",
  });
  assert.equal(store.getNote(note.id).title, longTitle.slice(0, 48));

  store.updateContent({
    noteId: note.id,
    blocksJSON: JSON.stringify([{ type: "paragraph" }]),
    markdown: "",
  });
  assert.equal(store.getNote(note.id).title, "Untitled");

  store.updateAppearance(note.id, {
    title: "Manual title",
    titleManuallyEdited: true,
    theme: {},
  });
  store.updateContent({
    noteId: note.id,
    blocksJSON: JSON.stringify([{ type: "paragraph", content: "Changed body" }]),
    markdown: "Changed body",
  });
  assert.equal(store.getNote(note.id).title, "Manual title");
  assert.equal(store.getNote(note.id).titleManuallyEdited, true);

  store.updateAppearance(note.id, {
    title: "   ",
    titleManuallyEdited: true,
    theme: {},
  });
  assert.equal(store.getNote(note.id).title, "Manual title");
});

test("No color clears a session's tab colour, and leaving the colour out keeps it", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const note = store.createNote({ width: 900, height: 700 });

  store.updateAppearance(note.id, { theme: { tabTextColor: "#ffd7e8", tabTextOpacity: 1 } });
  assert.equal(store.getNote(note.id).theme.tabTextColor, "#ffd7e8");

  store.updateAppearance(note.id, { theme: { tabTextOpacity: 1 } });
  assert.equal(store.getNote(note.id).theme.tabTextColor, "#ffd7e8");

  store.updateAppearance(note.id, { theme: { tabTextColor: null, tabTextOpacity: 1 } });
  assert.equal(store.getNote(note.id).theme.tabTextColor, null);
  assert.equal(new StickyStore(directory).getNote(note.id).theme.tabTextColor, null);
});

test("updates the global app theme from dark back to light", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);

  assert.deepEqual(store.updateAppTheme({ mode: "dark" }), {
    themeId: "notepane-dark",
    mode: "dark",
  });
  assert.deepEqual(store.updateAppTheme({ mode: "light" }), {
    themeId: "notepane-light",
    mode: "light",
  });

  const reloadedStore = new StickyStore(directory);

  assert.deepEqual(reloadedStore.getAppTheme(), {
    themeId: "notepane-light",
    mode: "light",
  });
});

test("normalizes a known theme id and keeps mode in step", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);

  assert.deepEqual(store.updateAppTheme({ themeId: "catppuccin-mocha" }), {
    themeId: "catppuccin-mocha",
    mode: "dark",
  });
  assert.deepEqual(store.updateAppTheme({ themeId: "catppuccin-latte", mode: "dark" }), {
    themeId: "catppuccin-latte",
    mode: "light",
  });
  assert.deepEqual(new StickyStore(directory).getAppTheme(), {
    themeId: "catppuccin-latte",
    mode: "light",
  });
  assert.deepEqual(store.updateAppTheme({ themeId: "notepane-dark" }), {
    themeId: "notepane-dark",
    mode: "dark",
  });
  // A known theme id wins over a stale mode, and mode follows the theme's scheme.
  assert.deepEqual(store.updateAppTheme({ themeId: "notepane-dark", mode: "light" }), {
    themeId: "notepane-dark",
    mode: "dark",
  });

  assert.deepEqual(new StickyStore(directory).getAppTheme(), {
    themeId: "notepane-dark",
    mode: "dark",
  });
});

test("maps a legacy mode to the NotePane theme", () => {
  const directory = createTemporaryDirectory();
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, "notes.json"),
    JSON.stringify({ version: 11, appTheme: { mode: "dark" }, notes: [] }),
    "utf8",
  );

  const store = new StickyStore(directory);

  assert.deepEqual(store.getAppTheme(), {
    themeId: "notepane-dark",
    mode: "dark",
  });
  assert.deepEqual(store.updateAppTheme({ mode: "light" }), {
    themeId: "notepane-light",
    mode: "light",
  });
});

test("an unknown theme id falls back by mode", () => {
  const directory = createTemporaryDirectory();
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, "notes.json"),
    JSON.stringify({
      version: 11,
      appTheme: { themeId: "solarized", mode: "dark" },
      notes: [],
    }),
    "utf8",
  );

  const store = new StickyStore(directory);

  assert.deepEqual(store.getAppTheme(), {
    themeId: "notepane-dark",
    mode: "dark",
  });
  assert.deepEqual(store.updateAppTheme({ themeId: "solarized", mode: "light" }), {
    themeId: "notepane-light",
    mode: "light",
  });
  // Neither a known id nor a valid mode: the update keeps the current theme.
  assert.deepEqual(store.updateAppTheme({ themeId: "solarized", mode: "sepia" }), {
    themeId: "notepane-light",
    mode: "light",
  });
  const freshStore = new StickyStore(createTemporaryDirectory());
  assert.deepEqual(freshStore.updateAppTheme({ mode: "solarized" }), {
    themeId: "notepane-light",
    mode: "light",
  });
});

test("resolves the window background from the current theme", () => {
  const { resolveWindowBackgroundColor } = require("../../electron/windowTheme.cjs");
  assert.equal(resolveWindowBackgroundColor({ themeId: "notepane-dark" }), "#191919");
  assert.equal(resolveWindowBackgroundColor({ themeId: "catppuccin-mocha", mode: "dark" }), "#1e1e2e");
  assert.equal(
    resolveWindowBackgroundColor({ themeId: "notepane-light", mode: "light" }),
    "#f5f5f2",
  );
  assert.equal(
    resolveWindowBackgroundColor({ themeId: "solarized", mode: "dark" }),
    "#191919",
  );
  assert.equal(resolveWindowBackgroundColor(null), "#f5f5f2");
});

test("repaints window backgrounds on a theme change only where windows are opaque", () => {
  const { resolveOpaqueWindowBackgroundColor } = require("../../electron/windowTheme.cjs");
  // Windows: opaque windows take the new theme's window colour.
  assert.equal(resolveOpaqueWindowBackgroundColor({ themeId: "dracula", mode: "dark" }, "win32"), "#282a36");
  assert.equal(
    resolveOpaqueWindowBackgroundColor({ themeId: "notepane-light", mode: "light" }, "win32"),
    "#f5f5f2",
  );
  // An unknown theme falls back by mode, as everywhere else.
  assert.equal(resolveOpaqueWindowBackgroundColor({ themeId: "solarized", mode: "dark" }, "win32"), "#191919");
  // macOS and Linux windows are transparent and keep no background colour.
  assert.equal(resolveOpaqueWindowBackgroundColor({ themeId: "dracula", mode: "dark" }, "darwin"), null);
  assert.equal(resolveOpaqueWindowBackgroundColor({ themeId: "dracula", mode: "dark" }, "linux"), null);
});

test("only Windows has opaque windows", () => {
  const { hasOpaqueWindows } = require("../../electron/windowTheme.cjs");
  assert.equal(hasOpaqueWindows("win32"), true);
  assert.equal(hasOpaqueWindows("darwin"), false);
  assert.equal(hasOpaqueWindows("linux"), false);
});

test("a theme change repaints every open window where windows are opaque, and none elsewhere", () => {
  const { repaintWindowBackgrounds } = require("../../electron/windowTheme.cjs");
  const fakeWindow = (destroyed = false) => ({
    painted: [],
    isDestroyed: () => destroyed,
    setBackgroundColor(colour) {
      this.painted.push(colour);
    },
  });
  const dracula = { themeId: "dracula", mode: "dark" };

  const windowsOnWindows = [fakeWindow(), fakeWindow(), fakeWindow(true)];
  repaintWindowBackgrounds(windowsOnWindows, dracula, "win32");
  assert.deepEqual(windowsOnWindows.map((window) => window.painted), [["#282a36"], ["#282a36"], []]);

  for (const platform of ["darwin", "linux"]) {
    const windows = [fakeWindow(), fakeWindow()];
    repaintWindowBackgrounds(windows, dracula, platform);
    assert.deepEqual(windows.map((window) => window.painted), [[], []], platform);
  }
});

test("updates and persists the global layout mode", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);

  assert.equal(store.getLayoutMode(), "tabs");
  assert.equal(store.updateLayoutMode("sticky"), "sticky");
  assert.equal(store.updateLayoutMode("invalid"), "sticky");
  assert.equal(store.updateLayoutMode("tabs"), "tabs");

  const reloadedStore = new StickyStore(directory);

  assert.equal(reloadedStore.getLayoutMode(), "tabs");
});

test("stores the tabs window pin and bounds apart from every note", () => {
  const directory = createTemporaryDirectory();
  fs.writeFileSync(
    path.join(directory, "notes.json"),
    JSON.stringify({
      version: 11,
      layoutMode: "tabs",
      tabsWindow: { alwaysOnTop: false, bounds: null },
      notes: [{ id: "pinned", title: "Pinned", alwaysOnTop: true, createdAt: 1, updatedAt: 1 }],
    }),
    "utf8",
  );
  const store = new StickyStore(directory);
  const noteBounds = store.getNote("pinned").bounds;

  // A pinned note does not pin the tabs window once the tabs window has its own record.
  assert.deepEqual(store.getTabsWindow(), { alwaysOnTop: false, bounds: null });

  store.setTabsWindowAlwaysOnTop(true);
  store.updateTabsWindowBounds({ x: 300, y: 120, width: 1300, height: 850 });

  const reloadedStore = new StickyStore(directory);
  assert.deepEqual(reloadedStore.getTabsWindow(), {
    alwaysOnTop: true,
    bounds: { x: 300, y: 120, width: 1300, height: 850 },
  });
  assert.equal(reloadedStore.getNote("pinned").alwaysOnTop, true);
  assert.deepEqual(reloadedStore.getNote("pinned").bounds, noteBounds);

  // It travels with a backup, and a backup from before it restores the default.
  const restoredStore = new StickyStore(createTemporaryDirectory());
  restoredStore.restoreBackup(reloadedStore.createBackup());
  assert.deepEqual(restoredStore.getTabsWindow(), reloadedStore.getTabsWindow());
  const olderBackup = reloadedStore.createBackup();
  delete olderBackup.data.tabsWindow;
  restoredStore.restoreBackup(olderBackup);
  assert.deepEqual(restoredStore.getTabsWindow(), { alwaysOnTop: false, bounds: null });
});

// Before the tabs window had its own record, pinning it pinned the note it showed, and at launch it
// opened on the first note in the sidebar. A notes file from then keeps the pin that launch showed.
test("takes the tabs window pin from the note it opens on when the notes file has no record", () => {
  const writeNotesFile = (directory, root, notes) => fs.writeFileSync(
    path.join(directory, "notes.json"),
    JSON.stringify({ version: 11, ...root, notes }),
    "utf8",
  );
  const directory = createTemporaryDirectory();
  writeNotesFile(directory, { layoutMode: "tabs" }, [
    { id: "second", title: "Second", alwaysOnTop: false, sortOrder: 2, createdAt: 1, updatedAt: 1 },
    { id: "trashed", title: "Trashed", alwaysOnTop: false, sortOrder: 0.5, trashedAt: 5, createdAt: 2, updatedAt: 2 },
    { id: "first", title: "First", alwaysOnTop: true, sortOrder: 1, createdAt: 3, updatedAt: 3 },
  ]);

  const store = new StickyStore(directory);
  assert.deepEqual(store.getTabsWindow(), { alwaysOnTop: true, bounds: null });
  // The note keeps its own pin, which its sticky window still uses.
  assert.equal(store.getNote("first").alwaysOnTop, true);

  // The seeded pin is saved as the tabs window's own, so unpinning the note later leaves it.
  store.setAlwaysOnTop("first", false);
  assert.deepEqual(new StickyStore(directory).getTabsWindow(), { alwaysOnTop: true, bounds: null });

  // A pin on a note the tabs window does not open on stays that note's.
  const otherDirectory = createTemporaryDirectory();
  writeNotesFile(otherDirectory, { layoutMode: "tabs" }, [
    { id: "first", title: "First", alwaysOnTop: false, sortOrder: 1, createdAt: 1, updatedAt: 1 },
    { id: "second", title: "Second", alwaysOnTop: true, sortOrder: 2, createdAt: 2, updatedAt: 2 },
  ]);
  assert.deepEqual(new StickyStore(otherDirectory).getTabsWindow(), { alwaysOnTop: false, bounds: null });

  // The sticky layout opens no tabs window at launch, so its notes' pins are sticky pins.
  const stickyDirectory = createTemporaryDirectory();
  writeNotesFile(stickyDirectory, { layoutMode: "sticky" }, [
    { id: "first", title: "First", alwaysOnTop: true, sortOrder: 1, createdAt: 1, updatedAt: 1 },
  ]);
  assert.deepEqual(new StickyStore(stickyDirectory).getTabsWindow(), { alwaysOnTop: false, bounds: null });
});

test("changes only the appearance fields an update carries", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const note = store.createNote({ width: 900, height: 700 });
  store.updateContent({
    noteId: note.id,
    blocksJSON: JSON.stringify([{ type: "paragraph", content: "beta" }]),
    markdown: "beta",
  });
  store.updateAppearance(note.id, { title: "Beta", titleManuallyEdited: true });

  store.updateAppearance(note.id, { theme: { tabTextColor: "#eadcff", tabTextOpacity: 1 } });

  const updated = new StickyStore(directory).getNote(note.id);
  assert.equal(updated.title, "Beta");
  assert.equal(updated.titleManuallyEdited, true);
  assert.equal(updated.theme.tabTextColor, "#eadcff");
});

// Notes no longer detach into their own window; one detached by an older version opens as a tab.
test("drops the detached flag that older versions stored on notes", () => {
  const directory = createTemporaryDirectory();
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, "notes.json"),
    JSON.stringify({
      version: 11,
      layoutMode: "tabs",
      notes: [{ id: "old-detached", title: "Old", detached: true, createdAt: 1, updatedAt: 1 }],
    }),
    "utf8",
  );

  const note = new StickyStore(directory).getNote("old-detached");

  assert.equal(note.title, "Old");
  assert.equal(Object.hasOwn(note, "detached"), false);
});

test("keeps editor typography global instead of updating per note appearance", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const firstNote = store.createNote({ width: 900, height: 700 });
  const secondNote = store.createNote({ width: 900, height: 700 });

  assert.equal(firstNote.editorFontFamily, "system");
  assert.equal(secondNote.editorFontFamily, "system");

  store.updateAppearance(firstNote.id, {
    editorFontFamily: "local:Pretendard",
  });
  store.updateAppearance(secondNote.id, {
    editorFontFamily: "garamond",
  });

  const reloadedStore = new StickyStore(directory);

  assert.equal(reloadedStore.getNote(firstNote.id).editorFontFamily, "system");
  assert.equal(reloadedStore.getNote(secondNote.id).editorFontFamily, "system");
});

test("updates editor preferences and applies them to new notes", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);

  assert.deepEqual(store.getEditorPreferences(), {
    editorFontFamily: "system",
    appFontFamily: "system",
    appZoom: 1,
    showTableOfContents: false,
    smoothCaret: true,
    launchIntro: true,
    autoDownloadUpdates: false,
    keyboardShortcuts: DEFAULT_KEYBOARD_SHORTCUTS,
    keyboardShortcutEnabled: DEFAULT_KEYBOARD_SHORTCUT_ENABLED,
    calloutDefaults: { icon: "💡", backgroundColor: "default" },
  });

  const keyboardShortcuts = {
    ...DEFAULT_KEYBOARD_SHORTCUTS,
    focusEditor: "Mod+Shift+F",
    toggleSidebar: "Mod+Shift+B",
  };
  const keyboardShortcutEnabled = {
    ...DEFAULT_KEYBOARD_SHORTCUT_ENABLED,
    exportPdf: false,
    selectTabByNumber: false,
  };

  assert.deepEqual(store.updateEditorPreferences({
    editorFontFamily: "local:Pretendard",
    appFontFamily: "garamond",
    appZoom: 1.25,
    showTableOfContents: true,
    smoothCaret: false,
    launchIntro: false,
    autoDownloadUpdates: true,
    keyboardShortcuts,
    keyboardShortcutEnabled,
    calloutDefaults: { icon: null, backgroundColor: "blue" },
  }), {
    editorFontFamily: "local:Pretendard",
    appFontFamily: "garamond",
    appZoom: 1.25,
    showTableOfContents: true,
    smoothCaret: false,
    launchIntro: false,
    autoDownloadUpdates: true,
    keyboardShortcuts,
    keyboardShortcutEnabled,
    calloutDefaults: { icon: null, backgroundColor: "blue" },
    look: normalizeLook({}),
  });

  const note = store.createNote({ width: 900, height: 700 });
  assert.equal(note.editorFontFamily, "local:Pretendard");

  const reloadedStore = new StickyStore(directory);
  assert.deepEqual(reloadedStore.getEditorPreferences(), {
    editorFontFamily: "local:Pretendard",
    appFontFamily: "garamond",
    appZoom: 1.25,
    showTableOfContents: true,
    smoothCaret: false,
    launchIntro: false,
    autoDownloadUpdates: true,
    keyboardShortcuts,
    keyboardShortcutEnabled,
    calloutDefaults: { icon: null, backgroundColor: "blue" },
    look: normalizeLook({}),
  });
});

test("keeps the smooth caret on unless it is turned off, in the renderer and the store alike", async () => {
  globalThis.window ??= {};
  const { normalizeEditorPreferences: normalizeRendererPreferences } =
    await import("../../src/model/preferences.js");
  const { normalizeEditorPreferences: normalizeStorePreferences } = require("../../electron/store.cjs");
  const cases = [
    [{}, undefined, true],
    [{ smoothCaret: false }, undefined, false],
    [{ smoothCaret: true }, { smoothCaret: false }, true],
    [{ smoothCaret: "false" }, undefined, true],
    [{ smoothCaret: 0 }, { smoothCaret: false }, false],
    [{}, { appZoom: 1 }, true],
  ];
  for (const [source, fallback, expected] of cases) {
    const label = JSON.stringify({ source, fallback });
    assert.equal(normalizeRendererPreferences(source, fallback).smoothCaret, expected, label);
    assert.equal(normalizeStorePreferences(source, fallback).smoothCaret, expected, label);
  }

  const directory = createTemporaryDirectory();
  new StickyStore(directory).updateEditorPreferences({ smoothCaret: false });
  assert.equal(new StickyStore(directory).getEditorPreferences().smoothCaret, false);
});

test("renderer and store normalizeCalloutDefaults agree, and a partial update keeps the stored style", async () => {
  globalThis.window ??= {};
  const { normalizeCalloutDefaults: normalizeRendererCalloutDefaults } =
    await import("../../src/model/preferences.js");
  const { normalizeCalloutDefaults: normalizeStoreCalloutDefaults } = require("../../electron/store.cjs");
  const asset = `notepane-asset://local/${"a".repeat(64)}.png`;
  const cases = [
    [undefined, undefined, { icon: "💡", backgroundColor: "default" }],
    [{ icon: "⚠️", backgroundColor: "blue" }, undefined, { icon: "⚠️", backgroundColor: "blue" }],
    [{ icon: null }, { icon: "📌", backgroundColor: "red" }, { icon: null, backgroundColor: "red" }],
    [{ icon: asset }, undefined, { icon: asset, backgroundColor: "default" }],
    [{ backgroundColor: "teal" }, { icon: null, backgroundColor: "green" }, { icon: null, backgroundColor: "green" }],
    [{ icon: "" }, undefined, { icon: "💡", backgroundColor: "default" }],
    [{ icon: "two words" }, { icon: "🔥" }, { icon: "🔥", backgroundColor: "default" }],
    [{ icon: "https://example.com/a.png" }, undefined, { icon: "💡", backgroundColor: "default" }],
    [{ icon: "data:image/png;base64,AAAA" }, { icon: null }, { icon: null, backgroundColor: "default" }],
    [{ icon: "notepane-asset://local/x.png" }, undefined, { icon: "💡", backgroundColor: "default" }],
    [{ icon: "x".repeat(33) }, undefined, { icon: "💡", backgroundColor: "default" }],
    [{ icon: 7, backgroundColor: null }, "garbage", { icon: "💡", backgroundColor: "default" }],
    ["garbage", { icon: "👨‍👩‍👧‍👦", backgroundColor: "pink" }, { icon: "👨‍👩‍👧‍👦", backgroundColor: "pink" }],
  ];
  for (const [value, fallback, expected] of cases) {
    const label = JSON.stringify({ value, fallback });
    assert.deepEqual(normalizeRendererCalloutDefaults(value, fallback), expected, label);
    assert.deepEqual(normalizeStoreCalloutDefaults(value, fallback), expected, label);
  }

  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  store.updateEditorPreferences({
    ...store.getEditorPreferences(),
    calloutDefaults: { icon: null, backgroundColor: "blue" },
  });
  store.updateEditorPreferences({ appZoom: 1.1 });
  assert.deepEqual(
    new StickyStore(directory).getEditorPreferences().calloutDefaults,
    { icon: null, backgroundColor: "blue" },
  );
});

test("the store keeps the image a new callout starts with through garbage collection", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const icon = store.assets.put(Buffer.from("callout icon"), "image/png");
  const orphan = store.assets.put(Buffer.from("orphan icon"), "image/png");
  store.updateEditorPreferences({
    ...store.getEditorPreferences(),
    calloutDefaults: { icon, backgroundColor: "default" },
  });

  const reloaded = new StickyStore(directory);

  assert.ok(fs.existsSync(reloaded.assets.filePathFor(icon)));
  assert.equal(fs.existsSync(reloaded.assets.filePathFor(orphan)), false);
  assert.equal(reloaded.getEditorPreferences().calloutDefaults.icon, icon);
});

test("snaps the app zoom to a zoom step and keeps it across a restart", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);

  assert.equal(store.updateEditorPreferences({ appZoom: 1.3 }).appZoom, 1.25);
  assert.equal(store.updateEditorPreferences({ appZoom: 7 }).appZoom, 2);
  assert.equal(store.updateEditorPreferences({ appZoom: 0.1 }).appZoom, 0.5);
  assert.equal(store.updateEditorPreferences({ appZoom: "large" }).appZoom, 0.5);
  assert.equal(store.updateEditorPreferences({ appZoom: 0.9 }).appZoom, 0.9);

  assert.equal(new StickyStore(directory).getEditorPreferences().appZoom, 0.9);
});

test("drops the editor and app font sizes, which are no longer adjustable", () => {
  const directory = createTemporaryDirectory();
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, "notes.json"),
    JSON.stringify({
      version: 11,
      editorPreferences: { editorFontScale: 1.5, appFontScale: 1.3 },
      notes: [{ id: "sized", title: "Sized", editorFontScale: 2, createdAt: 1, updatedAt: 1 }],
    }),
    "utf8",
  );

  const store = new StickyStore(directory);
  assert.equal(Object.hasOwn(store.getEditorPreferences(), "editorFontScale"), false);
  assert.equal(Object.hasOwn(store.getEditorPreferences(), "appFontScale"), false);
  assert.equal(Object.hasOwn(store.getNote("sized"), "editorFontScale"), false);
});

test("renderer and store normalizeAppZoom agree", async () => {
  globalThis.window ??= {};
  const { normalizeAppZoom: normalizeRendererAppZoom } = await import("../../src/model/preferences.js");
  const { normalizeAppZoom: normalizeStoreAppZoom } = require("../../electron/store.cjs");
  const inputs = [
    ...Array.from({ length: 61 }, (_, index) => index * 0.05),
    0.625, 0.71, 0.775, 0.85, 0.95, 1.05, 1.175, 1.375, 1.625, 1.875,
    -1, Infinity, -Infinity, NaN, null, undefined, "", "1.1", "abc", true, [], {},
  ];
  for (const fallback of [undefined, 1.5, "garbage"]) {
    for (const input of inputs) {
      assert.equal(
        normalizeRendererAppZoom(input, fallback),
        normalizeStoreAppZoom(input, fallback),
        JSON.stringify({ input: String(input), fallback }),
      );
    }
  }
});

// Zoom presses step in the main process now; it must land where the renderer's gauge expects.
test("renderer and store stepAppZoom agree", async () => {
  globalThis.window ??= {};
  const { stepAppZoom: stepRendererAppZoom } = await import("../../src/model/preferences.js");
  const { stepAppZoom: stepStoreAppZoom } = require("../../electron/store.cjs");
  for (const zoom of [0.5, 0.6, 0.67, 0.9, 1, 1.05, 1.75, 2, 9, "x"]) {
    for (const direction of [-1, 1]) {
      assert.equal(stepStoreAppZoom(zoom, direction), stepRendererAppZoom(zoom, direction), JSON.stringify({ zoom, direction }));
    }
  }
});

test("moves stored editor font-size shortcuts to the zoom commands", () => {
  const directory = createTemporaryDirectory();
  fs.mkdirSync(directory, { recursive: true });
  const { zoomIn, zoomOut, resetZoom, ...shortcutsBeforeZoom } = DEFAULT_KEYBOARD_SHORTCUTS;
  fs.writeFileSync(
    path.join(directory, "notes.json"),
    JSON.stringify({
      version: 11,
      editorPreferences: {
        keyboardShortcuts: {
          ...shortcutsBeforeZoom,
          increaseEditorFontSize: "Mod+Shift+=",
          decreaseEditorFontSize: "Mod+-",
        },
        keyboardShortcutEnabled: {
          decreaseEditorFontSize: false,
        },
      },
      notes: [],
    }),
    "utf8",
  );

  const preferences = new StickyStore(directory).getEditorPreferences();
  assert.equal(preferences.keyboardShortcuts.zoomIn, "Mod+Shift+=");
  assert.equal(preferences.keyboardShortcuts.zoomOut, "Mod+-");
  assert.equal(preferences.keyboardShortcuts.resetZoom, resetZoom);
  assert.equal(preferences.keyboardShortcutEnabled.zoomIn, true);
  assert.equal(preferences.keyboardShortcutEnabled.zoomOut, false);
  assert.equal(preferences.keyboardShortcutEnabled.resetZoom, true);
  assert.equal(Object.hasOwn(preferences.keyboardShortcuts, "increaseEditorFontSize"), false);
  assert.equal(Object.hasOwn(preferences.keyboardShortcutEnabled, "decreaseEditorFontSize"), false);
});

test("migrates legacy default sidebar shortcut away from Mod+B", () => {
  const legacyDirectory = createTemporaryDirectory();
  fs.mkdirSync(legacyDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(legacyDirectory, "notes.json"),
    JSON.stringify({
      version: 7,
      editorPreferences: {
        editorFontScale: 1,
        editorFontFamily: "system",
        showTableOfContents: false,
        keyboardShortcuts: {
          ...DEFAULT_KEYBOARD_SHORTCUTS,
          focusEditor: "Mod+Shift+F",
          toggleSidebar: "Mod+B",
        },
      },
      notes: [],
    }),
    "utf8",
  );

  const legacyStore = new StickyStore(legacyDirectory);
  const legacyShortcuts = legacyStore.getEditorPreferences().keyboardShortcuts;
  assert.equal(legacyShortcuts.focusEditor, "Mod+Shift+F");
  assert.equal(legacyShortcuts.toggleSidebar, "Mod+Shift+B");

  const currentDirectory = createTemporaryDirectory();
  fs.mkdirSync(currentDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(currentDirectory, "notes.json"),
    JSON.stringify({
      version: 8,
      editorPreferences: {
        editorFontScale: 1,
        editorFontFamily: "system",
        showTableOfContents: false,
        keyboardShortcuts: {
          ...DEFAULT_KEYBOARD_SHORTCUTS,
          toggleSidebar: "Mod+B",
        },
      },
      notes: [],
    }),
    "utf8",
  );

  const currentStore = new StickyStore(currentDirectory);
  assert.equal(
    currentStore.getEditorPreferences().keyboardShortcuts.toggleSidebar,
    "Mod+B",
  );
});

test("migrates legacy default tab move shortcuts away from arrows", () => {
  const directory = createTemporaryDirectory();
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, "notes.json"),
    JSON.stringify({
      version: 9,
      editorPreferences: {
        editorFontScale: 1,
        editorFontFamily: "system",
        showTableOfContents: false,
        keyboardShortcuts: {
          ...DEFAULT_KEYBOARD_SHORTCUTS,
          moveTabLeft: "Mod+Shift+ArrowLeft",
          moveTabRight: "Mod+Shift+ArrowRight",
        },
      },
      notes: [],
    }),
    "utf8",
  );

  const store = new StickyStore(directory);
  const shortcuts = store.getEditorPreferences().keyboardShortcuts;
  assert.equal(shortcuts.moveTabLeft, "Mod+Shift+[");
  assert.equal(shortcuts.moveTabRight, "Mod+Shift+]");
  assert.deepEqual(
    store.getEditorPreferences().keyboardShortcutEnabled,
    DEFAULT_KEYBOARD_SHORTCUT_ENABLED,
  );
});

test("migrates the legacy default layout mode shortcut away from Mod+Shift+M", () => {
  const legacyDirectory = createTemporaryDirectory();
  fs.mkdirSync(legacyDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(legacyDirectory, "notes.json"),
    JSON.stringify({
      version: 10,
      editorPreferences: {
        keyboardShortcuts: {
          ...DEFAULT_KEYBOARD_SHORTCUTS,
          toggleLayoutMode: "Mod+Shift+M",
        },
      },
      notes: [],
    }),
    "utf8",
  );

  const legacyStore = new StickyStore(legacyDirectory);
  assert.equal(
    legacyStore.getEditorPreferences().keyboardShortcuts.toggleLayoutMode,
    "Mod+Shift+T",
  );

  const currentDirectory = createTemporaryDirectory();
  fs.mkdirSync(currentDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(currentDirectory, "notes.json"),
    JSON.stringify({
      version: 11,
      editorPreferences: {
        keyboardShortcuts: {
          ...DEFAULT_KEYBOARD_SHORTCUTS,
          toggleLayoutMode: "Mod+Shift+M",
        },
      },
      notes: [],
    }),
    "utf8",
  );

  const currentStore = new StickyStore(currentDirectory);
  assert.equal(
    currentStore.getEditorPreferences().keyboardShortcuts.toggleLayoutMode,
    "Mod+Shift+M",
  );
});

test("migrates legacy always-on-top default to false", () => {
  const directory = createTemporaryDirectory();
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, "notes.json"),
    JSON.stringify({
      version: 2,
      notes: [
        {
          id: "legacy-note",
          title: "Legacy",
          markdown: "",
          blocksJSON: null,
          bounds: { width: 900, height: 700 },
          theme: {},
          alwaysOnTop: true,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    }),
    "utf8",
  );

  const store = new StickyStore(directory);

  assert.equal(store.getNote("legacy-note").alwaysOnTop, false);
});

test("migrates legacy note text color to sidebar tab accent only", () => {
  const directory = createTemporaryDirectory();
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, "notes.json"),
    JSON.stringify({
      notes: [
        {
          id: "legacy-note",
          title: "Legacy",
          markdown: "",
          blocksJSON: null,
          bounds: { width: 900, height: 700 },
          theme: {
            mode: "dark",
            backgroundColor: "#B9E4FF",
            backgroundOpacity: 0.55,
            textColor: "#111111",
          },
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    }),
    "utf8",
  );

  const legacyNote = new StickyStore(directory).getNote("legacy-note");

  assert.deepEqual(legacyNote.theme, {
    tabTextColor: "#111111",
    tabTextOpacity: 1,
  });
});

test("migrates legacy per-note mode to global app theme", () => {
  const directory = createTemporaryDirectory();
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, "notes.json"),
    JSON.stringify({
      notes: [
        {
          id: "legacy-note",
          title: "Legacy",
          markdown: "",
          blocksJSON: null,
          bounds: { width: 900, height: 700 },
          theme: {
            mode: "dark",
            tabTextColor: "#ffffff",
          },
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    }),
    "utf8",
  );

  const store = new StickyStore(directory);

  assert.deepEqual(store.getAppTheme(), {
    themeId: "notepane-dark",
    mode: "dark",
  });
  assert.deepEqual(store.getNote("legacy-note").theme, {
    tabTextColor: "#ffffff",
    tabTextOpacity: 1,
  });
});

test("moves notes to trash and creates a template after the last session closes", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const firstNote = store.createNote({ width: 900, height: 700 });
  const secondNote = store.createNote({ width: 900, height: 700 });

  const deleted = store.deleteNote(firstNote.id);

  assert.equal(deleted.deleted, true);
  assert.equal(deleted.activeNote.id, secondNote.id);
  assert.deepEqual(store.listNotes().map((note) => note.id), [secondNote.id]);
  assert.equal(store.getNote(firstNote.id), null);
  assert.deepEqual(store.listTrash().map((note) => note.id), [firstNote.id]);
  assert.equal(Number.isFinite(store.listTrash()[0].trashedAt), true);

  const finalDeleted = store.deleteNote(secondNote.id);

  assert.equal(finalDeleted.deleted, true);
  assert.equal(finalDeleted.activeNote.seedDemoContent, true);
  assert.equal(finalDeleted.activeNote.title, "NotePane");
  assert.match(finalDeleted.activeNote.blocksJSON, /NotePane/);
  assert.deepEqual(store.listNotes().map((note) => note.id), [
    finalDeleted.activeNote.id,
  ]);
  assert.deepEqual(
    store.listTrash().map((note) => note.id).sort(),
    [firstNote.id, secondNote.id].sort(),
  );

  const restored = store.restoreNote(firstNote.id);

  assert.equal(restored.restored, true);
  assert.equal(restored.activeNote.id, firstNote.id);
  assert.equal(restored.note.trashedAt, null);
  assert.deepEqual(store.listNotes().map((note) => note.id), [
    firstNote.id,
    finalDeleted.activeNote.id,
  ]);
  assert.deepEqual(store.listTrash().map((note) => note.id), [secondNote.id]);

  const deletedAgain = store.deleteNote(firstNote.id);
  const purged = store.purgeNote(firstNote.id);

  assert.equal(deletedAgain.deleted, true);
  assert.equal(purged.deleted, true);
  assert.deepEqual(store.listTrash().map((note) => note.id), [secondNote.id]);
  assert.deepEqual(store.listNotes().map((note) => note.id), [
    finalDeleted.activeNote.id,
  ]);
  assert.equal(store.restoreNote(firstNote.id).restored, false);
});

test("backs up a corrupted notes file and starts with an empty state", () => {
  const directory = createTemporaryDirectory();
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, "notes.json"), "{broken", "utf8");

  const originalConsoleError = console.error;
  let store;
  try {
    console.error = () => {};
    store = new StickyStore(directory);
  } finally {
    console.error = originalConsoleError;
  }
  const backups = fs
    .readdirSync(directory)
    .filter((fileName) => fileName.startsWith("notes-corrupted-"));

  assert.deepEqual(store.listNotes(), []);
  assert.equal(backups.length, 1);
});

test("reports a corrupted notes file with a backup that keeps the original bytes", () => {
  const directory = createTemporaryDirectory();
  fs.writeFileSync(path.join(directory, "notes.json"), "{broken", "utf8");

  const store = createStoreQuietly(directory);
  store.createNote({ width: 900, height: 700 });

  const issues = store.getLoadIssues();
  assert.equal(issues.length, 1);
  assert.equal(issues[0].fileName, "notes.json");
  assert.equal(fs.readFileSync(issues[0].backupPath, "utf8"), "{broken");
});

test("treats a notes file without a notes array as corrupted", () => {
  const directory = createTemporaryDirectory();
  const original = JSON.stringify({ version: 11, notes: "not a list" });
  fs.writeFileSync(path.join(directory, "notes.json"), original, "utf8");

  const store = createStoreQuietly(directory);
  store.createNote({ width: 900, height: 700 });

  const issues = store.getLoadIssues();
  assert.equal(issues.length, 1);
  assert.equal(fs.readFileSync(issues[0].backupPath, "utf8"), original);
});

test("backs up a corrupted version history file before it is overwritten", () => {
  const directory = createTemporaryDirectory();
  fs.writeFileSync(path.join(directory, "note-history.json"), "{broken", "utf8");

  const store = createStoreQuietly(directory);
  const note = store.createNote({ width: 900, height: 700 });
  store.createNoteVersion(note.id, { source: "manual" });

  const issues = store.getLoadIssues();
  assert.equal(issues.length, 1);
  assert.equal(issues[0].fileName, "note-history.json");
  assert.equal(fs.readFileSync(issues[0].backupPath, "utf8"), "{broken");
});

test("keeps a note's unreadable editor data beside the note and reports it once", () => {
  const directory = createTemporaryDirectory();
  fs.writeFileSync(path.join(directory, "notes.json"), JSON.stringify({
    version: 11,
    notes: [{ id: "note-1", title: "Broken", blocksJSON: "{not json", markdown: "" }],
  }), "utf8");

  const store = createStoreQuietly(directory);
  const issues = store.getLoadIssues();
  assert.equal(issues.length, 1);
  assert.equal(issues[0].kind, "note");
  assert.equal(issues[0].noteTitle, "Broken");
  assert.equal(store.getNote("note-1").blocksJSON, null);
  assert.equal(store.getNote("note-1").unreadableBlocksJSON, "{not json");

  store.updateContent({
    noteId: "note-1",
    blocksJSON: JSON.stringify([{ type: "paragraph", content: "Rewritten" }]),
    markdown: "Rewritten",
  });
  const reloadedStore = createStoreQuietly(directory);
  assert.equal(reloadedStore.getLoadIssues().length, 0);
  assert.equal(reloadedStore.getNote("note-1").unreadableBlocksJSON, "{not json");
  assert.match(reloadedStore.getNote("note-1").blocksJSON, /Rewritten/);
});

test("treats a version history whose notes field is null as empty", () => {
  const directory = createTemporaryDirectory();
  fs.writeFileSync(
    path.join(directory, "note-history.json"),
    JSON.stringify({ version: 1, notes: null }),
    "utf8",
  );

  const store = createStoreQuietly(directory);
  const note = store.createNote({ width: 900, height: 700 });
  assert.deepEqual(store.listNoteVersions(note.id), []);
});

test("restoring a backup advances the workspace generation", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  store.createNote({ width: 900, height: 700 });
  assert.equal(store.getGeneration(), 0);

  store.restoreBackup(store.createBackup());
  assert.equal(store.getGeneration(), 1);
});

test("reports no load issues for a healthy store", () => {
  const directory = createTemporaryDirectory();
  new StickyStore(directory).createNote({ width: 900, height: 700 });

  assert.deepEqual(new StickyStore(directory).getLoadIssues(), []);
});

test("fills new search shortcuts into stored keyboard shortcuts", () => {
  const directory = createTemporaryDirectory();
  fs.writeFileSync(
    path.join(directory, "notes.json"),
    JSON.stringify({
      version: 11,
      notes: [],
      editorPreferences: { keyboardShortcuts: { newSession: "Mod+T" } },
    }),
    "utf8",
  );

  const shortcuts = new StickyStore(directory).getEditorPreferences().keyboardShortcuts;

  assert.equal(shortcuts.searchNotes, "Mod+P");
  assert.equal(shortcuts.findInNote, "Mod+F");
});

test("keeps a custom binding when a new default shortcut uses the same keys", () => {
  const directory = createTemporaryDirectory();
  fs.writeFileSync(
    path.join(directory, "notes.json"),
    JSON.stringify({
      version: 11,
      notes: [],
      editorPreferences: {
        keyboardShortcuts: { toggleSidebar: "Mod+P", toggleTableOfContents: "Mod+F" },
        keyboardShortcutEnabled: { toggleTableOfContents: false },
      },
    }),
    "utf8",
  );

  const preferences = new StickyStore(directory).getEditorPreferences();

  assert.equal(preferences.keyboardShortcuts.toggleSidebar, "Mod+P");
  assert.equal(preferences.keyboardShortcutEnabled.toggleSidebar, true);
  // The new search shortcut would shadow the custom binding, so it starts off.
  assert.equal(preferences.keyboardShortcutEnabled.searchNotes, false);
  // A disabled custom binding shadows nothing, so find keeps its default.
  assert.equal(preferences.keyboardShortcutEnabled.findInNote, true);
  // A binding the user saved after the new shortcut existed is left alone.
  const saved = normalizeSavedPreferences(directory, {
    keyboardShortcuts: { ...DEFAULT_KEYBOARD_SHORTCUTS, toggleSidebar: "Mod+P" },
    keyboardShortcutEnabled: { ...DEFAULT_KEYBOARD_SHORTCUT_ENABLED, searchNotes: true },
  });
  assert.equal(saved.keyboardShortcutEnabled.searchNotes, true);
});

test("drops a stored binding for the removed light/dark toggle and leaves Mod+Shift+L unbound", () => {
  // Builds before the theme picker stored a toggleThemeMode binding and its enabled flag.
  const directory = createTemporaryDirectory();
  fs.writeFileSync(
    path.join(directory, "notes.json"),
    JSON.stringify({
      version: 11,
      notes: [],
      editorPreferences: {
        keyboardShortcuts: { ...DEFAULT_KEYBOARD_SHORTCUTS, toggleThemeMode: "Mod+Shift+L" },
        keyboardShortcutEnabled: { ...DEFAULT_KEYBOARD_SHORTCUT_ENABLED, toggleThemeMode: true },
      },
    }),
    "utf8",
  );

  const store = new StickyStore(directory);
  const preferences = store.getEditorPreferences();

  assert.equal(Object.hasOwn(DEFAULT_KEYBOARD_SHORTCUTS, "toggleThemeMode"), false);
  assert.equal(Object.hasOwn(preferences.keyboardShortcuts, "toggleThemeMode"), false);
  assert.equal(Object.hasOwn(preferences.keyboardShortcutEnabled, "toggleThemeMode"), false);
  assert.deepEqual(
    Object.entries(preferences.keyboardShortcuts).filter(([, shortcut]) => shortcut === "Mod+Shift+L"),
    [],
  );
  // Saving the loaded preferences does not write the binding back.
  store.updateEditorPreferences(preferences);
  const saved = JSON.parse(fs.readFileSync(path.join(directory, "notes.json"), "utf8"));
  assert.equal(Object.hasOwn(saved.editorPreferences.keyboardShortcuts, "toggleThemeMode"), false);
});

function normalizeSavedPreferences(directory, editorPreferences) {
  fs.writeFileSync(
    path.join(directory, "notes.json"),
    JSON.stringify({ version: 11, notes: [], editorPreferences }),
    "utf8",
  );
  return new StickyStore(directory).getEditorPreferences();
}

const IMAGE_BYTES = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const IMAGE_DATA_URL = `data:image/png;base64,${IMAGE_BYTES.toString("base64")}`;
const ASSET_URL_PATTERN = /notepane-asset:\/\/local\/[0-9a-f]{64}\.png/;

function imageBlocksJSON(url) {
  return JSON.stringify([{ id: "image-block", type: "image", props: { url }, children: [] }]);
}

function writeLegacyWorkspace(directory) {
  fs.writeFileSync(path.join(directory, "notes.json"), JSON.stringify({
    version: 11,
    notes: [
      { id: "active-note", title: "Active", blocksJSON: imageBlocksJSON(IMAGE_DATA_URL), markdown: `![](${IMAGE_DATA_URL})` },
      { id: "trashed-note", title: "Trashed", trashedAt: 5, blocksJSON: imageBlocksJSON(IMAGE_DATA_URL), markdown: "" },
    ],
  }), "utf8");
  fs.writeFileSync(path.join(directory, "note-history.json"), JSON.stringify({
    version: 2,
    notes: {
      "active-note": [
        { id: "v1", createdAt: 1, title: "Active", blocksJSON: imageBlocksJSON(IMAGE_DATA_URL), markdown: "", source: "auto" },
      ],
    },
  }), "utf8");
}

// Every file the notes live in: the workspace's note files, notes.json (the copy for older
// versions) and the version history.
function readWorkspaceFiles(directory) {
  const notesDirectory = path.join(directory, "workspace", "notes");
  return {
    notes: fs.readdirSync(notesDirectory).sort()
      .map((fileName) => fs.readFileSync(path.join(notesDirectory, fileName), "utf8")).join("\n"),
    compat: fs.readFileSync(path.join(directory, "notes.json"), "utf8"),
    history: fs.readFileSync(path.join(directory, "note-history.json"), "utf8"),
  };
}

function noteFilePath(directory, noteId) {
  return path.join(directory, "workspace", "notes", itemFileName(noteId));
}

function listFiles(directory, prefix) {
  return fs.readdirSync(directory).filter((fileName) => fileName.startsWith(prefix));
}

test("stores saved images as asset files instead of data URLs", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const note = store.createNote({ width: 900, height: 700 });

  const saved = store.updateContent({
    noteId: note.id,
    blocksJSON: imageBlocksJSON(IMAGE_DATA_URL),
    markdown: `![](${IMAGE_DATA_URL})`,
  });

  assert.match(saved.blocksJSON, ASSET_URL_PATTERN);
  assert.doesNotMatch(saved.blocksJSON + saved.markdown, /;base64,/);
  assert.equal(listFiles(path.join(directory, "assets"), "").length, 1);
  const version = store.createNoteVersion(note.id, {
    blocksJSON: imageBlocksJSON(IMAGE_DATA_URL),
    markdown: "",
    source: "manual",
  });
  assert.match(version.blocksJSON, ASSET_URL_PATTERN);
});

test("migrates inline images in notes, trash and history once, keeping backups", () => {
  const directory = createTemporaryDirectory();
  writeLegacyWorkspace(directory);

  new StickyStore(directory);

  const migrated = readWorkspaceFiles(directory);
  assert.doesNotMatch(migrated.notes + migrated.history, /;base64,/);
  assert.match(migrated.notes, ASSET_URL_PATTERN);
  assert.match(migrated.history, ASSET_URL_PATTERN);
  assert.equal(listFiles(directory, "notes.pre-assets-").length, 1);
  assert.equal(listFiles(directory, "note-history.pre-assets-").length, 1);
  assert.match(
    fs.readFileSync(path.join(directory, listFiles(directory, "notes.pre-assets-")[0]), "utf8"),
    /;base64,/,
  );

  new StickyStore(directory);

  assert.deepEqual(readWorkspaceFiles(directory), migrated);
  assert.equal(listFiles(directory, "notes.pre-assets-").length, 1);
});

test("leaves every note as it was when migration fails", () => {
  const directory = createTemporaryDirectory();
  writeLegacyWorkspace(directory);
  const historyBefore = fs.readFileSync(path.join(directory, "note-history.json"), "utf8");
  // A file where the assets directory should be makes every asset write fail.
  fs.writeFileSync(path.join(directory, "assets"), "not a directory", "utf8");

  const store = createStoreQuietly(directory);

  const files = readWorkspaceFiles(directory);
  assert.equal(files.history, historyBefore);
  assert.match(files.notes, /;base64,/);
  assert.match(JSON.parse(fs.readFileSync(noteFilePath(directory, "active-note"), "utf8")).blocksJSON, /;base64,/);
  assert.match(store.getNote("active-note").blocksJSON, /;base64,/);
  assert.equal(listFiles(directory, "notes.pre-assets-").length, 0);
});

test("deletes unreferenced assets at startup but keeps ones used by trash and history", () => {
  const directory = createTemporaryDirectory();
  writeLegacyWorkspace(directory);
  new StickyStore(directory);
  const assetsDirectory = path.join(directory, "assets");
  const orphan = path.join(assetsDirectory, `${"c".repeat(64)}.png`);
  fs.writeFileSync(orphan, "orphan");
  // The references are read from the workspace's note files.
  fs.rmSync(noteFilePath(directory, "active-note"));

  new StickyStore(directory);

  assert.equal(fs.existsSync(orphan), false);
  assert.equal(listFiles(assetsDirectory, "").length, 1);
});

test("never collects assets when a note file failed to load", () => {
  const directory = createTemporaryDirectory();
  writeLegacyWorkspace(directory);
  new StickyStore(directory);
  const orphan = path.join(directory, "assets", `${"c".repeat(64)}.png`);
  fs.writeFileSync(orphan, "orphan");
  fs.writeFileSync(noteFilePath(directory, "trashed-note"), "{broken", "utf8");

  const store = createStoreQuietly(directory);

  assert.equal(store.getLoadIssues().length, 1);
  assert.equal(fs.readFileSync(store.getLoadIssues()[0].backupPath, "utf8"), "{broken");
  assert.equal(fs.existsSync(orphan), true);
});

test("exports backups with inline images and stores restored images as assets", () => {
  const directory = createTemporaryDirectory();
  writeLegacyWorkspace(directory);
  const store = new StickyStore(directory);

  const backup = store.createBackup();
  const backupText = JSON.stringify(backup);
  assert.match(backupText, /;base64,/);
  assert.doesNotMatch(backupText, /notepane-asset:/);

  const restoreDirectory = createTemporaryDirectory();
  const restoredStore = new StickyStore(restoreDirectory);
  restoredStore.restoreBackup(backup);

  assert.match(restoredStore.getNote("active-note").blocksJSON, ASSET_URL_PATTERN);
  assert.doesNotMatch(fs.readFileSync(path.join(restoreDirectory, "notes.json"), "utf8"), /;base64,/);
});

test("retries a note save while its file is briefly locked", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const note = store.createNote({ width: 900, height: 700 });
  const notesPath = noteFilePath(directory, note.id);

  const attempts = withFailingRenames(notesPath, ["EPERM", "EBUSY"], () =>
    store.updateContent({
      noteId: note.id,
      blocksJSON: JSON.stringify([{ type: "paragraph", content: "Locked once" }]),
      markdown: "Locked once",
    }),
  );

  assert.deepEqual(attempts, ["EPERM", "EBUSY", null]);
  assert.equal(new StickyStore(directory).getNote(note.id).markdown, "Locked once");
  assert.deepEqual(fs.readdirSync(path.dirname(notesPath)).filter((name) => name.endsWith(".tmp")), []);
});

test("rethrows a note save failure that a retry cannot fix", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const note = store.createNote({ width: 900, height: 700 });
  const notesPath = noteFilePath(directory, note.id);
  const attempts = [];

  assert.throws(
    () =>
      withFailingRenames(
        notesPath,
        ["ENOSPC", "ENOSPC"],
        () =>
          store.updateContent({
            noteId: note.id,
            blocksJSON: JSON.stringify([{ type: "paragraph", content: "Disk full" }]),
            markdown: "Disk full",
          }),
        attempts,
      ),
    { code: "ENOSPC" },
  );
  assert.deepEqual(attempts, ["ENOSPC"]);
  assert.deepEqual(fs.readdirSync(path.dirname(notesPath)).filter((name) => name.endsWith(".tmp")), []);
});

test("flushes a note's temporary file to disk before renaming it", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const note = store.createNote({ width: 900, height: 700 });
  const notesPath = noteFilePath(directory, note.id);
  const events = [];
  const originalFsync = fs.fsyncSync;
  const originalRename = fs.renameSync;
  fs.fsyncSync = (fd) => {
    events.push("fsync");
    return originalFsync(fd);
  };
  fs.renameSync = (from, to) => {
    if (to === notesPath) events.push("rename");
    return originalRename(from, to);
  };
  try {
    store.updateContent({
      noteId: note.id,
      blocksJSON: JSON.stringify([{ type: "paragraph", content: "Durable" }]),
      markdown: "Durable",
    });
  } finally {
    fs.fsyncSync = originalFsync;
    fs.renameSync = originalRename;
  }

  const renameIndex = events.lastIndexOf("rename");
  assert.ok(renameIndex > 0, `expected an fsync before the rename, saw [${events.join(", ")}]`);
  assert.equal(events[renameIndex - 1], "fsync");
});

// Makes fs.renameSync onto targetPath fail with each listed error code in turn,
// then behave normally. Records each attempt's code (null for success).
function withFailingRenames(targetPath, codes, action, attempts = []) {
  const originalRename = fs.renameSync;
  const remaining = [...codes];
  fs.renameSync = (from, to) => {
    if (to !== targetPath) {
      return originalRename(from, to);
    }
    const code = remaining.shift() ?? null;
    attempts.push(code);
    if (code) {
      const error = new Error(`${code}: simulated rename failure`);
      error.code = code;
      throw error;
    }
    return originalRename(from, to);
  };
  try {
    action();
  } finally {
    fs.renameSync = originalRename;
  }
  return attempts;
}

test("exports and restores a versioned portable workspace backup", () => {
  const sourceDirectory = createTemporaryDirectory();
  const sourceStore = new StickyStore(sourceDirectory);
  const activeNote = sourceStore.createNote({
    x: 32,
    y: 48,
    width: 980,
    height: 760,
  });
  const trashedNote = sourceStore.createNote({ width: 720, height: 640 });
  sourceStore.updateContent({
    noteId: activeNote.id,
    blocksJSON: JSON.stringify([{ type: "paragraph", content: "Portable data" }]),
    markdown: "Portable data",
  });
  sourceStore.updateAppearance(activeNote.id, {
    title: "Portable workspace",
    titleManuallyEdited: true,
    theme: { tabTextColor: "#2563eb", tabTextOpacity: 0.8 },
  });
  sourceStore.deleteNote(trashedNote.id);
  sourceStore.updateAppTheme({ mode: "dark" });
  sourceStore.updateLayoutMode("sticky");
  sourceStore.updateEditorPreferences({
    ...sourceStore.getEditorPreferences(),
    appZoom: 1.25,
    showTableOfContents: true,
  });

  const backup = sourceStore.createBackup({
    appVersion: "0.1.0",
    exportedAt: "2026-08-04T08:30:00.000Z",
  });
  assert.equal(backup.format, NOTE_PANE_BACKUP_FORMAT);
  assert.equal(backup.version, NOTE_PANE_BACKUP_VERSION);
  assert.equal(sourceStore.inspectBackup(backup).noteCount, 1);
  assert.equal(sourceStore.inspectBackup(backup).trashCount, 1);

  const targetDirectory = createTemporaryDirectory();
  const targetStore = new StickyStore(targetDirectory);
  const replacedNote = targetStore.createNote({ width: 800, height: 600 });
  targetStore.updateContent({
    noteId: replacedNote.id,
    blocksJSON: JSON.stringify([{ type: "paragraph", content: "Before import" }]),
    markdown: "Before import",
  });
  const automaticBackupPath = path.join(
    targetDirectory,
    "Backups",
    "before-import.notepane",
  );

  const restored = targetStore.restoreBackup(backup, {
    appVersion: "0.1.0",
    automaticBackupPath,
  });
  assert.equal(restored.noteCount, 1);
  assert.equal(restored.trashCount, 1);
  assert.equal(targetStore.getAppTheme().mode, "dark");
  assert.equal(targetStore.getLayoutMode(), "sticky");
  assert.equal(targetStore.getEditorPreferences().appZoom, 1.25);
  assert.equal(targetStore.getEditorPreferences().showTableOfContents, true);
  assert.equal(targetStore.getNote(activeNote.id).markdown, "Portable data");
  assert.deepEqual(targetStore.listTrash().map((note) => note.id), [trashedNote.id]);

  const safetyBackup = JSON.parse(fs.readFileSync(automaticBackupPath, "utf8"));
  assert.equal(safetyBackup.format, NOTE_PANE_BACKUP_FORMAT);
  assert.equal(safetyBackup.data.notes[0].id, replacedNote.id);
  assert.equal(safetyBackup.data.notes[0].markdown, "Before import");

  const reloadedStore = new StickyStore(targetDirectory);
  assert.equal(reloadedStore.getNote(activeNote.id).markdown, "Portable data");
  assert.deepEqual(reloadedStore.listTrash().map((note) => note.id), [trashedNote.id]);
});

test("a backup with only mode restores the matching NotePane theme", () => {
  const sourceStore = new StickyStore(createTemporaryDirectory());
  sourceStore.createNote({ width: 800, height: 600 });
  const backup = sourceStore.createBackup({ exportedAt: "2026-08-04T08:30:00.000Z" });
  // An older build writes appTheme without a theme id.
  backup.data.appTheme = { mode: "dark" };

  const targetStore = new StickyStore(createTemporaryDirectory());
  targetStore.createNote({ width: 800, height: 600 });
  targetStore.restoreBackup(backup);

  assert.equal(backup.version, NOTE_PANE_BACKUP_VERSION);
  assert.deepEqual(targetStore.getAppTheme(), {
    themeId: "notepane-dark",
    mode: "dark",
  });
});

test("a backup from before app zoom keeps its font-size shortcuts as the zoom shortcuts", () => {
  const sourceStore = new StickyStore(createTemporaryDirectory());
  sourceStore.createNote({ width: 800, height: 600 });
  const backup = sourceStore.createBackup({ exportedAt: "2026-08-04T08:30:00.000Z" });
  // NotePane 0.2.0 stored the zoom keys under the editor font-size commands.
  const { zoomIn, zoomOut, resetZoom, ...shortcutsBeforeZoom } =
    backup.data.editorPreferences.keyboardShortcuts;
  const { zoomIn: zoomInEnabled, zoomOut: zoomOutEnabled, resetZoom: resetZoomEnabled, ...enabledBeforeZoom } =
    backup.data.editorPreferences.keyboardShortcutEnabled;
  backup.data.editorPreferences.keyboardShortcuts = {
    ...shortcutsBeforeZoom,
    increaseEditorFontSize: "Mod+Shift+=",
    decreaseEditorFontSize: "Mod+Shift+-",
  };
  backup.data.editorPreferences.keyboardShortcutEnabled = {
    ...enabledBeforeZoom,
    increaseEditorFontSize: false,
    decreaseEditorFontSize: true,
  };

  const targetStore = new StickyStore(createTemporaryDirectory());
  targetStore.createNote({ width: 800, height: 600 });
  targetStore.restoreBackup(backup);

  const preferences = targetStore.getEditorPreferences();
  assert.equal(preferences.keyboardShortcuts.zoomIn, "Mod+Shift+=");
  assert.equal(preferences.keyboardShortcuts.zoomOut, "Mod+Shift+-");
  assert.equal(preferences.keyboardShortcutEnabled.zoomIn, false);
  assert.equal(preferences.keyboardShortcutEnabled.zoomOut, true);
  assert.equal(preferences.keyboardShortcutEnabled.resetZoom, true);
});

test("rejects malformed, duplicate, and newer NotePane backups", () => {
  const store = new StickyStore(createTemporaryDirectory());
  const note = store.createNote({ width: 800, height: 600 });
  const backup = store.createBackup({ exportedAt: "2026-08-04T08:30:00.000Z" });

  assert.throws(
    () => store.inspectBackup({ ...backup, format: "json" }),
    /not a NotePane backup/i,
  );
  assert.throws(
    () => store.inspectBackup({ ...backup, version: NOTE_PANE_BACKUP_VERSION + 1 }),
    /newer version/i,
  );
  assert.throws(
    () => store.inspectBackup({
      ...backup,
      data: { ...backup.data, notes: [backup.data.notes[0], { ...backup.data.notes[0] }] },
    }),
    /duplicate note IDs/i,
  );
  assert.equal(store.getNote(note.id).id, note.id);
});

test("keeps folders, a note's folder and its tags across a restart", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const note = store.createNote({ width: 900, height: 700 });
  const work = store.createFolder({ name: "  Work  " });
  const personal = store.createFolder({ name: "Personal" });
  assert.deepEqual(store.listFolders(), [
    { id: work.id, name: "Work", collapsed: false },
    { id: personal.id, name: "Personal", collapsed: false },
  ]);

  assert.equal(store.setNoteFolder({ noteId: note.id, folderId: work.id }).folderId, work.id);
  assert.deepEqual(
    store.setNoteTags({ noteId: note.id, tags: ["#Launch", "guide"] }).tags,
    ["launch", "guide"],
  );
  store.updateFolder({ id: work.id, collapsed: true });

  const reloaded = new StickyStore(directory);
  assert.deepEqual(reloaded.listFolders(), [
    { id: work.id, name: "Work", collapsed: true },
    { id: personal.id, name: "Personal", collapsed: false },
  ]);
  assert.equal(reloaded.getNote(note.id).folderId, work.id);
  assert.deepEqual(reloaded.getNote(note.id).tags, ["launch", "guide"]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, "notes.json"), "utf8")).version, 12);
});

test("keeps a note away from AI across a restart, and turning it off leaves the note file as before", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const note = store.createNote({ width: 900, height: 700 });
  const readFile = () => JSON.parse(fs.readFileSync(noteFilePath(directory, note.id), "utf8"));
  const before = readFile();
  assert.equal("aiExcluded" in before, false);

  assert.equal(store.setNoteAiExcluded({ noteId: note.id, excluded: true }).aiExcluded, true);
  assert.equal(readFile().aiExcluded, true);
  assert.equal(new StickyStore(directory).getNote(note.id).aiExcluded, true);

  assert.equal("aiExcluded" in store.setNoteAiExcluded({ noteId: note.id, excluded: false }), false);
  const after = readFile();
  assert.equal("aiExcluded" in after, false);
  assert.equal(after.hash, before.hash);
  assert.equal(new StickyStore(directory).getNote(note.id).aiExcluded, undefined);
  assert.equal(store.setNoteAiExcluded({ noteId: "missing", excluded: true }), null);
});

test("keeps a folder away from AI across a restart, in its file, and turning it off removes the field", () => {
  const directory = createTemporaryDirectory();
  const store = new StickyStore(directory);
  const folder = store.createFolder({ name: "Keys" });
  const readFile = () => JSON.parse(fs.readFileSync(path.join(directory, "workspace", "folders", `${folder.id}.json`), "utf8"));
  assert.equal("aiExcluded" in store.listFolders()[0], false);

  assert.equal(store.updateFolder({ id: folder.id, aiExcluded: true }).aiExcluded, true);
  assert.equal(readFile().aiExcluded, true);
  assert.equal(new StickyStore(directory).listFolders()[0].aiExcluded, true);

  assert.equal("aiExcluded" in store.updateFolder({ id: folder.id, aiExcluded: false }), false);
  assert.equal("aiExcluded" in readFile(), false);
  assert.equal("aiExcluded" in new StickyStore(directory).listFolders()[0], false);
});

test("loads a notes file from before folders with every note ungrouped and untagged", () => {
  const directory = createTemporaryDirectory();
  const notes = [
    { id: "plain", title: "Plain", sortOrder: 1, createdAt: 1, updatedAt: 1 },
    // A folder id that names no folder is treated as none.
    { id: "stray", title: "Stray", folderId: "gone", tags: "launch", sortOrder: 2, createdAt: 2, updatedAt: 2 },
  ];
  fs.writeFileSync(
    path.join(directory, "notes.json"),
    JSON.stringify({ version: 11, layoutMode: "tabs", notes }),
    "utf8",
  );

  const store = new StickyStore(directory);
  assert.deepEqual(store.listFolders(), []);
  for (const note of store.listNotes()) {
    assert.equal(note.folderId, null);
    assert.deepEqual(note.tags, []);
  }
  assert.deepEqual(store.listNotes().map((note) => note.id), ["plain", "stray"]);
});

test("deleting a folder moves its notes out, trashed ones included, and deletes none", () => {
  const store = new StickyStore(createTemporaryDirectory());
  const kept = store.createNote({ width: 900, height: 700 });
  const filed = store.createNote({ width: 900, height: 700 });
  const trashed = store.createNote({ width: 900, height: 700 });
  const folder = store.createFolder({ name: "Work" });
  store.setNoteFolder({ noteId: filed.id, folderId: folder.id });
  store.setNoteFolder({ noteId: trashed.id, folderId: folder.id });
  store.deleteNote(trashed.id);

  assert.equal(store.deleteFolder(folder.id), true);
  assert.equal(store.deleteFolder(folder.id), false);
  assert.deepEqual(store.listFolders(), []);
  assert.deepEqual(
    store.listNotes().map((note) => [note.id, note.folderId]),
    [[kept.id, null], [filed.id, null]],
  );
  assert.equal(store.listTrash()[0].folderId, null);
});

test("a note that changes folder goes to the end of its new group", () => {
  const store = new StickyStore(createTemporaryDirectory());
  const first = store.createNote({ width: 900, height: 700 });
  const second = store.createNote({ width: 900, height: 700 });
  const folder = store.createFolder({ name: "Work" });

  store.setNoteFolder({ noteId: first.id, folderId: folder.id });
  assert.deepEqual(store.listNotes().map((note) => note.id), [second.id, first.id]);
  const orderInFolder = store.getNote(first.id).sortOrder;

  // Moving to the folder it is already in, or to a folder that does not exist,
  // changes nothing but the folder.
  store.setNoteFolder({ noteId: first.id, folderId: folder.id });
  assert.equal(store.getNote(first.id).sortOrder, orderInFolder);
  assert.equal(store.setNoteFolder({ noteId: second.id, folderId: "missing" }).folderId, null);
  assert.equal(store.setNoteFolder({ noteId: "missing", folderId: folder.id }), null);

  const created = store.createNote({ width: 900, height: 700 }, { folderId: folder.id });
  assert.equal(created.folderId, folder.id);
  assert.equal(store.createNote({ width: 900, height: 700 }, { folderId: "missing" }).folderId, null);
});

test("normalises folder names, folder order and note tags", () => {
  const store = new StickyStore(createTemporaryDirectory());
  const note = store.createNote({ width: 900, height: 700 });
  const blank = store.createFolder({ name: "   " });
  assert.equal(blank.name, "New folder");
  const long = store.createFolder({ name: "x".repeat(70) });
  assert.equal(long.name, "x".repeat(60));
  // A blank rename keeps the name; a duplicate name is allowed.
  assert.equal(store.updateFolder({ id: long.id, name: "" }).name, "x".repeat(60));
  assert.equal(store.updateFolder({ id: long.id, name: "New folder" }).name, "New folder");
  assert.equal(store.updateFolder({ id: "missing", name: "Other" }), null);

  const third = store.createFolder({ name: "Third" });
  assert.deepEqual(
    store.moveFolder({ id: third.id, toIndex: 0 }).map((folder) => folder.id),
    [third.id, blank.id, long.id],
  );
  assert.deepEqual(
    store.moveFolder({ id: third.id, toIndex: 99 }).map((folder) => folder.id),
    [blank.id, long.id, third.id],
  );

  const tags = store.setNoteTags({
    noteId: note.id,
    tags: [
      "  #Launch ",
      "launch",
      "##Two   Words",
      "",
      "#",
      "x".repeat(33),
      "y".repeat(32),
      ...Array.from({ length: 30 }, (_, index) => `tag${index}`),
    ],
  }).tags;
  assert.deepEqual(tags.slice(0, 3), ["launch", "two-words", "y".repeat(32)]);
  assert.equal(tags.length, 20);
  assert.equal(tags.at(-1), "tag16");
  assert.deepEqual(store.setNoteTags({ noteId: note.id, tags: "launch" }).tags, []);
});

test("renderer and store tag normalisers agree", async () => {
  const { normalizeTags } = await import("../../src/model/tags.js");
  const inputs = [
    ["  #Launch ", "launch", "##Two   Words", "Café", "Cafe\u0301", "", "#", "x".repeat(33)],
    Array.from({ length: 25 }, (_, index) => `#Tag ${index}`),
    [null, undefined, 5, true, "  ", "#a b\tc"],
    "not a list",
    null,
  ];
  for (const input of inputs) {
    assert.deepEqual(normalizeNoteTags(input), normalizeTags(input), JSON.stringify(input));
  }
});

test("a backup carries folders and each note's folder and tags", () => {
  const sourceStore = new StickyStore(createTemporaryDirectory());
  const note = sourceStore.createNote({ width: 900, height: 700 });
  const folder = sourceStore.createFolder({ name: "Work" });
  sourceStore.updateFolder({ id: folder.id, collapsed: true });
  sourceStore.setNoteFolder({ noteId: note.id, folderId: folder.id });
  sourceStore.setNoteTags({ noteId: note.id, tags: ["launch"] });
  const backup = sourceStore.createBackup({ exportedAt: "2026-11-17T08:30:00.000Z" });

  const targetDirectory = createTemporaryDirectory();
  const targetStore = new StickyStore(targetDirectory);
  targetStore.restoreBackup(backup);
  for (const store of [targetStore, new StickyStore(targetDirectory)]) {
    assert.deepEqual(store.listFolders(), [{ id: folder.id, name: "Work", collapsed: true }]);
    assert.equal(store.getNote(note.id).folderId, folder.id);
    assert.deepEqual(store.getNote(note.id).tags, ["launch"]);
  }

  // A backup from before folders restores with none, every note ungrouped.
  const olderBackup = JSON.parse(JSON.stringify(backup));
  delete olderBackup.data.folders;
  const olderStore = new StickyStore(createTemporaryDirectory());
  olderStore.restoreBackup(olderBackup);
  assert.deepEqual(olderStore.listFolders(), []);
  assert.equal(olderStore.getNote(note.id).folderId, null);
  assert.deepEqual(olderStore.getNote(note.id).tags, ["launch"]);
});

// Each store test gets its own directory. They are removed at the end of the
// run so repeated runs do not leave them behind in $TMPDIR.
const temporaryDirectories = [];

function createTemporaryDirectory() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "notepane-store-"));
  temporaryDirectories.push(directory);
  return directory;
}

test.after(() => {
  while (temporaryDirectories.length > 0) {
    fs.rmSync(temporaryDirectories.pop(), { recursive: true, force: true });
  }
});

function createStoreQuietly(directory) {
  const originalConsoleError = console.error;
  try {
    console.error = () => {};
    return new StickyStore(directory);
  } finally {
    console.error = originalConsoleError;
  }
}
