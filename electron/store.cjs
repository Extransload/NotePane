const fs = require("fs");
const os = require("os");
const path = require("path");
const { createHash, randomUUID } = require("crypto");
const { AssetStore, hasBase64DataUrl } = require("./assetStore.cjs");
const { writeFileAtomic } = require("./atomicWrite.cjs");
const { assignBlockIds, canonicalJson } = require("./sync/noteFile.cjs");
const { MergeConflict, mergeBlocks, versionNoteId } = require("./sync/merge.cjs");
const { compareOrderKeys, isOrderKey, keyBetween, keysBetween, rekeyInOrder } = require("./sync/orderKey.cjs");
const {
  FILE_FORMAT,
  compatState,
  folderFileContent,
  isCompatCopy,
  itemFileName,
  mergeOlderAppEdits,
  noteFileContent,
  readItemFiles,
  readJsonFile,
  recoverDirectorySwap,
  removeFileIfPresent,
  replaceDirectory,
  workspacePaths,
  writeJsonFile,
} = require("./sync/workspace.cjs");
const { recentlyDeletedDirectory } = require("./sync/syncLocal.cjs");
// The renderer reads the same file (src/style/themes.js), so theme ids live in one place.
const THEMES = require("./themes.json");

const DEFAULT_NOTE_TITLE = "Untitled";
const NOTE_PANE_BACKUP_FORMAT = "notepane-backup";
const NOTE_PANE_BACKUP_VERSION = 1;
const NOTE_HISTORY_VERSION = 2;
const MAX_NOTE_HISTORY = 50;
// "Before sync" versions (design 5.1) take at most this many places per note, beside the
// MAX_NOTE_HISTORY of this device's own versions, so arriving edits never push those out.
const MAX_BEFORE_SYNC_HISTORY = 10;
// The bodies an editor may still hold per note, to merge a save made on top of one (5.3).
const MAX_REMEMBERED_BODIES = 20;
const NOTE_HISTORY_INTERVAL_MS = 5 * 60 * 1000;
const AUTO_NOTE_TITLE_MAX_LENGTH = 48;
const DEFAULT_FOLDER_NAME = "New folder";
const MAX_FOLDER_NAME_LENGTH = 60;
// Twins of MAX_TAG_LENGTH and MAX_TAGS_PER_NOTE in src/model/tags.js.
const MAX_TAG_LENGTH = 32;
const MAX_TAGS_PER_NOTE = 20;
const DEFAULT_APP_THEME = Object.freeze({
  themeId: "notepane-light",
  mode: "light",
});
const DEFAULT_LAYOUT_MODE = "tabs";
// The tabs window shows every note, so its pin and bounds belong to the app rather than to the
// active note. `bounds` stays null until the window first saves them.
const DEFAULT_TABS_WINDOW = Object.freeze({ alwaysOnTop: false, bounds: null });
const MIN_NOTE_BOUNDS_WIDTH = 320;
const MIN_NOTE_BOUNDS_HEIGHT = 260;
const DEFAULT_NOTE_THEME = Object.freeze({
  tabTextColor: null,
  tabTextOpacity: 1,
});
const DEFAULT_THEME = DEFAULT_NOTE_THEME;
const NOTE_PANE_TEMPLATE_BLOCKS = Object.freeze([
  {
    type: "heading",
    content: "NotePane",
  },
  {
    type: "paragraph",
    content: "A focused workspace for persistent notes, fast session switching, and polished exports.",
  },
  {
    type: "quote",
    content:
      "Capture the work, split the context into sessions, and keep the right pane visible when it matters.",
  },
  {
    id: "template-launch-checklist",
    type: "heading",
    props: { isToggleable: true },
    content: "Launch checklist",
    children: [
      {
        type: "paragraph",
        content: "Use this template when the workspace is clear and you are ready to start a new thread.",
      },
    ],
  },
  {
    type: "checkListItem",
    content: "Create one session per meeting, paper, decision, or workstream.",
  },
  {
    type: "checkListItem",
    content: "Pin a sticky window for reference notes that need to stay in view.",
  },
  {
    type: "checkListItem",
    content: "Tune app and editor typography from Preferences before a long writing pass.",
  },
  {
    type: "heading",
    content: "Workspace modes",
  },
  {
    type: "table",
    content: {
      type: "tableContent",
      rows: [
        {
          cells: ["Mode", "Best for", "Action"],
        },
        {
          cells: ["Tabs", "Drafting, comparing, and organizing sessions", "New session"],
        },
        {
          cells: ["Sticky", "Keeping an active note above other windows", "Switch mode"],
        },
        {
          cells: ["Export", "Turning a finished note into a clean PDF", "Export PDF"],
        },
      ],
    },
  },
  {
    type: "image",
    props: {
      url: "https://placehold.co/960x360/1f2937/f8fafc.png?text=NotePane+Workspace",
      caption: "NotePane workspace preview",
    },
  },
  {
    type: "heading",
    content: "Session brief",
  },
  {
    type: "paragraph",
    content: [
      {
        type: "text",
        text: "Objective:",
        styles: { bold: true },
      },
      {
        type: "text",
        text: " Define the outcome before adding supporting notes.",
        styles: {},
      },
    ],
  },
  {
    type: "paragraph",
    content: [
      {
        type: "text",
        text: "Styled Text",
        styles: {
          bold: true,
          italic: true,
        },
      },
      {
        type: "text",
        text: " can mark the part that needs a decision or follow-up.",
        styles: {},
      },
    ],
  },
  {
    id: "template-follow-up",
    type: "toggleListItem",
    content: "Follow-up",
    children: [
      {
        type: "paragraph",
        content: "Add owners, dates, or unresolved questions before exporting.",
      },
    ],
  },
  {
    type: "codeBlock",
    props: { language: "javascript" },
    content:
      'const session = {\n  status: "ready",\n  panes: ["tabs", "sticky"],\n  export: "polished",\n};',
  },
  {
    type: "paragraph",
  },
]);
const DEFAULT_EDITOR_FONT_FAMILY = "system";
const DEFAULT_APP_FONT_FAMILY = "system";
const APP_ZOOM_LEVELS = Object.freeze([0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]);
const DEFAULT_APP_ZOOM = 1;
const DEFAULT_KEYBOARD_SHORTCUTS = Object.freeze({
  newSession: "Mod+T",
  newNote: "Mod+N",
  closeWindow: "Mod+W",
  focusEditor: "Mod+Enter",
  searchNotes: "Mod+P",
  findInNote: "Mod+F",
  previousTab: "Mod+Alt+ArrowLeft",
  nextTab: "Mod+Alt+ArrowRight",
  moveTabLeft: "Mod+Shift+[",
  moveTabRight: "Mod+Shift+]",
  toggleSidebar: "Mod+Shift+B",
  toggleLayoutMode: "Mod+Shift+T",
  toggleTableOfContents: "Mod+Shift+O",
  exportPdf: "Mod+Shift+E",
  preferences: "Mod+,",
  zoomIn: "Mod+=",
  zoomOut: "Mod+-",
  resetZoom: "Mod+0",
  toggleAlwaysOnTop: "Mod+Shift+P",
  aiCommands: "Mod+J",
  aiChat: "Mod+L",
});
// The editor font-size shortcuts became the app zoom shortcuts. A stored binding and its on/off
// choice move to the new command.
const RENAMED_KEYBOARD_SHORTCUT_COMMANDS = Object.freeze({
  increaseEditorFontSize: "zoomIn",
  decreaseEditorFontSize: "zoomOut",
});
const KEYBOARD_SHORTCUT_COMMAND_IDS = Object.keys(DEFAULT_KEYBOARD_SHORTCUTS);
const KEYBOARD_SHORTCUT_TOGGLE_COMMAND_IDS = [
  ...KEYBOARD_SHORTCUT_COMMAND_IDS,
  "selectTabByNumber",
];
const DEFAULT_KEYBOARD_SHORTCUT_ENABLED = Object.freeze(
  Object.fromEntries(
    KEYBOARD_SHORTCUT_TOGGLE_COMMAND_IDS.map((commandId) => [commandId, true]),
  ),
);
const LEGACY_DEFAULT_TOGGLE_SIDEBAR_SHORTCUT = "Mod+B";
const LEGACY_DEFAULT_MOVE_TAB_LEFT_SHORTCUT = "Mod+Shift+ArrowLeft";
const LEGACY_DEFAULT_MOVE_TAB_RIGHT_SHORTCUT = "Mod+Shift+ArrowRight";
const LEGACY_DEFAULT_TOGGLE_LAYOUT_MODE_SHORTCUT = "Mod+Shift+M";
// The style a new callout starts with (see DEFAULT_CALLOUT_DEFAULTS in src/constants.js).
const DEFAULT_CALLOUT_DEFAULTS = Object.freeze({
  icon: "💡",
  backgroundColor: "default",
});
const DEFAULT_EDITOR_PREFERENCES = Object.freeze({
  editorFontFamily: DEFAULT_EDITOR_FONT_FAMILY,
  appFontFamily: DEFAULT_APP_FONT_FAMILY,
  appZoom: DEFAULT_APP_ZOOM,
  showTableOfContents: false,
  smoothCaret: true,
  launchIntro: true,
  autoDownloadUpdates: false,
  keyboardShortcuts: DEFAULT_KEYBOARD_SHORTCUTS,
  keyboardShortcutEnabled: DEFAULT_KEYBOARD_SHORTCUT_ENABLED,
  calloutDefaults: DEFAULT_CALLOUT_DEFAULTS,
});
const LOCAL_FONT_VALUE_PREFIX = "local:";
const EDITOR_FONT_FAMILIES = new Set([
  "system",
  "inter",
  "sf-pro",
  "avenir",
  "helvetica",
  "arial",
  "verdana",
  "trebuchet",
  "serif",
  "mono",
  "rounded",
  "georgia",
  "palatino",
  "garamond",
  "times",
  "menlo",
  "courier",
]);

function createEmptyState() {
  return {
    appTheme: DEFAULT_APP_THEME,
    layoutMode: DEFAULT_LAYOUT_MODE,
    tabsWindow: DEFAULT_TABS_WINDOW,
    editorPreferences: DEFAULT_EDITOR_PREFERENCES,
    notes: [],
    folders: [],
  };
}

// The app's data on disk (docs/superpowers/specs/2026-12-02-remote-sync-design.md, 3장): one file
// per note in workspace/notes and per folder in workspace/folders, this device's settings and
// window state in local/, notes.json as a copy for older app versions, note-history.json and
// assets/ as before. The store keeps the whole workspace in memory (`state`, the shape notes.json
// had) and writes only what an operation changed.
class StickyStore {
  constructor(userDataPath) {
    this.directoryPath = userDataPath;
    this.paths = workspacePaths(userDataPath);
    // notes.json: the copy for older app versions (writeCompatCopy), and the file a first start
    // after the update splits.
    this.filePath = this.paths.compatFile;
    this.historyFilePath = path.join(userDataPath, "note-history.json");
    this.history = {};
    this.loadIssues = [];
    // Bumped when a backup replaces the workspace, so a save from a window that
    // still shows the old workspace can be told apart and refused.
    this.generation = 0;
    this.assets = new AssetStore(path.join(userDataPath, "assets"));
    this.state = createEmptyState();
    this.device = null;
    // Sticky notes whose window the user closed (local/windows.json `closed`), so a restart in
    // the sticky layout does not open them again.
    this.closedStickyNoteIds = new Set();
    // Folders collapsed in the sidebar on this device (local/device.json).
    this.collapsedFolderIds = new Set();
    // Set when the workspace is missing although it was made: nothing is read or written until
    // recoverFrom picks a copy to rebuild it from (4장 1단계-3).
    this.recovery = null;
    // Whether notes.json is behind the workspace.
    this.compatDirty = false;
    // Bodies an open editor may have been handed, by note ID then bodyHash (5.3): a save made on
    // top of one is merged with what arrived since instead of overwriting it.
    this.bodies = new Map();
    this.open();
    if (!this.recovery) {
      this.finishOpening();
    }
  }

  // Reads the workspace, first making it from notes.json when this is the first start after the
  // update (4장 1단계-1, 2), then takes in what an older app changed in notes.json (8.2).
  open() {
    const { paths } = this;
    recoverDirectorySwap(paths.workspaceDirectory);
    const device = this.readLocalFile(paths.deviceFile, "device-corrupted");
    this.device = {
      deviceId: isNonEmptyString(device?.deviceId) ? device.deviceId : randomUUID(),
      deviceName: isNonEmptyString(device?.deviceName) ? device.deviceName : os.hostname(),
      splitDone: normalizeTimestamp(device?.splitDone),
    };
    if (!device) {
      // The device ID is fixed before any note file names it, so a split that is cut short and
      // run again writes the same files.
      writeJsonFile(paths.deviceFile, {
        format: FILE_FORMAT,
        deviceId: this.device.deviceId,
        deviceName: this.device.deviceName,
      });
    }

    let legacy = null;
    let windowStates = this.readWindowStates();
    if (this.device.splitDone) {
      this.applyDeviceSettings(device);
      if (!this.workspaceIsReadable()) {
        const sources = this.listRecoverySources();
        if (sources.length > 0) {
          this.recovery = { sources };
          return;
        }
        this.startEmptyWorkspace();
      }
    } else {
      legacy = this.readLegacyNotesFile();
      if (!fs.existsSync(paths.workspaceDirectory)) {
        this.keepPreSplitCopy();
        this.buildWorkspace(legacy?.state.notes ?? [], legacy?.state.folders ?? []);
        if (legacy) {
          // The older app's view of the data just split, so its later edits can be told apart.
          fs.mkdirSync(paths.localDirectory, { recursive: true });
          fs.copyFileSync(paths.compatFile, paths.compatBaseFile);
        }
      }
      // Settings come from notes.json: the original before the split, or the last copy written
      // when only local/ went missing.
      const source = legacy?.state ?? createEmptyState();
      this.state.appTheme = source.appTheme;
      this.state.layoutMode = source.layoutMode;
      this.state.tabsWindow = source.tabsWindow;
      this.state.editorPreferences = source.editorPreferences;
      this.collapsedFolderIds = new Set(source.folders.filter((folder) => folder.collapsed).map((folder) => folder.id));
      windowStates ??= windowStatesFromNotes(source.notes);
    }

    this.loadWorkspace(windowStates ?? new Map());
    if (!this.device.splitDone) {
      this.device.splitDone = Date.now();
      this.writeWindows();
      // The marker last: until it is written, a start finds no marker and finishes the split.
      this.writeDevice();
    } else if (device.deviceId !== this.device.deviceId) {
      this.writeDevice();
    }
    this.importOlderAppEdits();
  }

  finishOpening() {
    this.loadHistory();
    this.migrateInlineAssets();
    let compat = null;
    try {
      compat = fs.existsSync(this.filePath) ? readJsonFile(this.filePath) : null;
    } catch {
      compat = null;
    }
    if (this.compatDirty || !isCompatCopy(compat)) {
      try {
        this.writeCompatCopy();
      } catch (error) {
        console.error("[NotePane] Failed to write notes.json for older versions:", error);
      }
    }
  }

  // A local/ file, or null when it is missing; an unreadable one is moved aside and reported.
  readLocalFile(filePath, backupPrefix) {
    if (!fs.existsSync(filePath)) {
      return null;
    }
    try {
      const value = readJsonFile(filePath);
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error(`${path.basename(filePath)} does not hold an object.`);
      }
      return value;
    } catch (error) {
      this.backupCorruptedFile(filePath, backupPrefix, error);
      console.error(`[NotePane] Failed to load ${path.basename(filePath)}:`, error);
      return null;
    }
  }

  // Window state by note ID from local/windows.json, or null when there is none.
  readWindowStates() {
    const value = this.readLocalFile(this.paths.windowsFile, "windows-corrupted");
    if (!value) {
      return null;
    }
    const windowsById = value.windows && typeof value.windows === "object" && !Array.isArray(value.windows)
      ? value.windows
      : {};
    return new Map(Object.entries(windowsById).filter(([, state]) => state && typeof state === "object"));
  }

  applyDeviceSettings(device) {
    this.state.appTheme = normalizeAppTheme(device.appTheme);
    this.state.layoutMode = normalizeLayoutMode(device.layoutMode);
    this.state.tabsWindow = normalizeTabsWindow(device.tabsWindow);
    this.state.editorPreferences = normalizeEditorPreferences(
      renameLegacyShortcutPreferences(device.editorPreferences),
    );
    this.collapsedFolderIds = new Set(
      (Array.isArray(device.collapsedFolderIds) ? device.collapsedFolderIds : []).filter(isNonEmptyString),
    );
  }

  // The notes folder is there and can be listed. An empty one is a workspace without notes.
  workspaceIsReadable() {
    try {
      fs.readdirSync(this.paths.notesDirectory);
      return true;
    } catch {
      return false;
    }
  }

  // notes.json and the copies kept when the workspace was first made, newest first: what a
  // missing workspace can be rebuilt from.
  listRecoverySources() {
    const candidates = [this.paths.compatFile, ...listFilesStartingWith(this.directoryPath, "notes.pre-split-")
      .map((fileName) => path.join(this.directoryPath, fileName))];
    const sources = [];
    for (const filePath of candidates) {
      try {
        const { state } = parseLegacyState(readJsonFile(filePath));
        sources.push({
          path: filePath,
          fileName: path.basename(filePath),
          kind: filePath === this.paths.compatFile ? "compat" : "pre-split",
          savedAt: fs.statSync(filePath).mtimeMs,
          noteCount: state.notes.filter((note) => !isTrashedNote(note)).length,
          trashCount: state.notes.filter(isTrashedNote).length,
        });
      } catch {
        // Not a copy that can be read; it is left where it is.
      }
    }
    return sources.sort((a, b) => b.savedAt - a.savedAt);
  }

  needsRecovery() {
    return this.recovery !== null;
  }

  getRecoverySources() {
    return (this.recovery?.sources ?? []).map((source) => ({ ...source }));
  }

  // Rebuilds a missing workspace from one of getRecoverySources(). Nothing is deleted: an
  // unreadable workspace is moved aside, and notes.json, which the copy for older versions
  // overwrites next, is kept as notes.pre-recovery-<time>.json when it is not the source.
  recoverFrom(sourcePath) {
    const source = this.recovery?.sources.find((candidate) => candidate.path === sourcePath);
    if (!source) {
      throw new Error("That copy is not one NotePane can restore from.");
    }
    const { state } = parseLegacyState(readJsonFile(source.path));
    const timestamp = fileTimestamp();
    const movedTo = `${this.paths.workspaceDirectory}.unreadable-${timestamp}`;
    const workspaceWasThere = fs.existsSync(this.paths.workspaceDirectory);
    if (workspaceWasThere) {
      fs.renameSync(this.paths.workspaceDirectory, movedTo);
    }
    if (source.path !== this.paths.compatFile && fs.existsSync(this.paths.compatFile)) {
      fs.copyFileSync(this.paths.compatFile, path.join(this.directoryPath, `notes.pre-recovery-${timestamp}.json`));
    }
    this.buildWorkspace(state.notes, state.folders);
    const windowStates = this.readWindowStates() ?? new Map();
    for (const [noteId, windowState] of windowStatesFromNotes(state.notes)) {
      if (!windowStates.has(noteId)) {
        windowStates.set(noteId, windowState);
      }
    }
    this.recovery = null;
    // Reported, which also keeps the asset clean-up from running against the restored copy
    // alone: notes added after that copy may use images it does not know.
    this.loadIssues.push({
      kind: "recovered",
      fileName: source.fileName,
      backupPath: workspaceWasThere ? movedTo : null,
      message: "The notes folder was missing or unreadable, so the notes were restored from a copy.",
    });
    this.loadWorkspace(windowStates);
    this.writeWindows();
    this.compatDirty = true;
    this.finishOpening();
  }

  // The workspace was made but is gone and nothing can rebuild it: start empty and say so.
  startEmptyWorkspace() {
    if (fs.existsSync(this.paths.workspaceDirectory)) {
      const movedTo = `${this.paths.workspaceDirectory}.unreadable-${fileTimestamp()}`;
      fs.renameSync(this.paths.workspaceDirectory, movedTo);
      this.loadIssues.push({
        fileName: "workspace",
        backupPath: movedTo,
        message: "The notes folder could not be read.",
      });
    } else {
      this.loadIssues.push({
        fileName: "workspace",
        backupPath: null,
        message: "The notes folder was missing.",
      });
    }
    this.buildWorkspace([], []);
  }

  // notes.json read the way the release before the split read it, or null when there is none.
  // An unreadable one is moved aside and reported, and the app starts empty, as before.
  readLegacyNotesFile() {
    if (!fs.existsSync(this.filePath)) {
      return null;
    }
    try {
      const legacy = parseLegacyState(JSON.parse(fs.readFileSync(this.filePath, "utf8")));
      for (const note of legacy.unreadableNotes) {
        this.loadIssues.push({
          kind: "note",
          fileName: path.basename(this.filePath),
          noteTitle: note.title,
          message: "The note's editor data could not be read.",
        });
      }
      return legacy;
    } catch (error) {
      this.backupCorruptedFile(this.filePath, "notes-corrupted", error);
      console.error("[NotePane] Failed to load notes.json:", error);
      return null;
    }
  }

  // Keeps the notes.json the split reads as notes.pre-split-<time>.json, once: a split that runs
  // again after an interruption finds its copy already there.
  keepPreSplitCopy() {
    if (!fs.existsSync(this.filePath)) {
      return;
    }
    const original = fs.readFileSync(this.filePath);
    const kept = listFilesStartingWith(this.directoryPath, "notes.pre-split-")
      .some((fileName) => fs.readFileSync(path.join(this.directoryPath, fileName)).equals(original));
    if (!kept) {
      writeFileAtomic(path.join(this.directoryPath, `notes.pre-split-${fileTimestamp()}.json`), original);
    }
  }

  // Writes `notes` and `folders` (normalised, in display order) as a new workspace in one
  // rename. Each gets an order key from its place and an ID on each block that has none.
  buildWorkspace(notes, folders) {
    const prepared = prepareForWorkspace(notes, folders);
    replaceDirectory(this.paths.workspaceDirectory, (directory) => {
      fs.mkdirSync(path.join(directory, "notes"), { recursive: true });
      fs.mkdirSync(path.join(directory, "folders"), { recursive: true });
      for (const note of prepared.notes) {
        this.writeNote(note, path.join(directory, "notes"));
      }
      for (const folder of prepared.folders) {
        this.writeFolder(folder, path.join(directory, "folders"));
      }
    });
    return prepared;
  }

  // Loads every note and folder file. A file that does not parse is moved to
  // userData/unreadable and reported, which also stops the asset clean-up for this start.
  loadWorkspace(windowStates) {
    const editorPreferences = this.state.editorPreferences;
    const notes = [];
    const noteIds = new Set();
    for (const { fileName, value } of this.readWorkspaceDirectory(this.paths.notesDirectory, "notes")) {
      if (noteIds.has(value.id)) {
        continue;
      }
      noteIds.add(value.id);
      const note = normalizeNote(value, { editorPreferences, keepUnknownFields: true });
      this.rememberBody(note);
      if (note.unreadableBlocksJSON && !value.unreadableBlocksJSON) {
        this.loadIssues.push({
          kind: "note",
          fileName: `workspace/notes/${fileName}`,
          noteTitle: note.title,
          message: "The note's editor data could not be read.",
        });
      }
      applyWindowState(note, windowStates.get(note.id));
      if (windowStates.get(note.id)?.closed === true) {
        this.closedStickyNoteIds.add(note.id);
      }
      this.renameMisnamedFile(this.paths.notesDirectory, fileName, note.id);
      notes.push(note);
    }

    const folders = [];
    const folderIds = new Set();
    for (const { fileName, value } of this.readWorkspaceDirectory(this.paths.foldersDirectory, "folders")) {
      if (folderIds.has(value.id)) {
        continue;
      }
      folderIds.add(value.id);
      const folder = normalizeFolder(value);
      folder.collapsed = this.collapsedFolderIds.has(folder.id);
      this.renameMisnamedFile(this.paths.foldersDirectory, fileName, folder.id);
      folders.push(folder);
    }

    this.state.folders = clearMissingFolderParents(folders).sort(compareByOrderKey);
    this.state.notes = clearMissingFolderIds(notes, this.state.folders);
    // An item without a valid order key (written by hand, or by a version that lost it) goes
    // after the others, oldest first.
    for (const note of [...notes].filter((item) => !item.order).sort(sortNotesByCreatedAt)) {
      note.order = keyBetween(maxOrderKey(notes), null);
      this.writeNote(note);
    }
    for (const folder of folders.filter((item) => !item.order)) {
      folder.order = keyBetween(maxOrderKey(folders), null);
      this.writeFolder(folder);
    }
    this.state.folders.sort(compareByOrderKey);
    this.refreshSortOrders();
  }

  readWorkspaceDirectory(directory, kind) {
    let result;
    try {
      result = readItemFiles(directory);
    } catch (error) {
      if (error?.code !== "ENOENT") {
        throw error;
      }
      fs.mkdirSync(directory, { recursive: true });
      return [];
    }
    for (const { fileName, error } of result.unreadable) {
      // Outside the workspace, so a backup import that replaces the workspace keeps it.
      const unreadableDirectory = this.paths.unreadableDirectory;
      const movedTo = path.join(unreadableDirectory, `${kind}-${fileTimestamp()}-${fileName}`);
      let preservedPath = movedTo;
      try {
        fs.mkdirSync(unreadableDirectory, { recursive: true });
        fs.renameSync(path.join(directory, fileName), movedTo);
      } catch {
        preservedPath = path.join(directory, fileName);
      }
      this.loadIssues.push({
        fileName: `workspace/${kind}/${fileName}`,
        backupPath: preservedPath,
        message: error?.message ?? String(error),
      });
      console.error(`[NotePane] Failed to load workspace/${kind}/${fileName}:`, error);
    }
    return result.items;
  }

  // A file whose name is not the one its ID gives (copied in by hand) takes that name, so the
  // next write replaces it instead of making a second file for the same item.
  renameMisnamedFile(directory, fileName, id) {
    const expected = itemFileName(id);
    if (fileName !== expected && !fs.existsSync(path.join(directory, expected))) {
      try {
        fs.renameSync(path.join(directory, fileName), path.join(directory, expected));
      } catch (error) {
        console.error(`[NotePane] Failed to rename ${fileName}:`, error);
      }
    }
  }

  // What an older app changed in notes.json since this app last wrote it (8.2), merged in
  // without deleting anything. notes.json still carrying the marker was not touched.
  importOlderAppEdits() {
    if (!fs.existsSync(this.filePath)) {
      return;
    }
    let edited;
    try {
      const parsed = readJsonFile(this.filePath);
      if (isCompatCopy(parsed)) {
        return;
      }
      edited = parseLegacyState(parsed).state;
    } catch (error) {
      this.backupCorruptedFile(this.filePath, "notes-corrupted", error);
      console.error("[NotePane] Failed to load notes.json:", error);
      return;
    }
    let base = null;
    try {
      base = parseLegacyState(readJsonFile(this.paths.compatBaseFile)).state;
    } catch {
      base = null;
    }

    const changes = mergeOlderAppEdits({
      base: base && compatState(base),
      current: this.compatView(),
      edited: compatState(edited),
    });
    const editorPreferences = this.state.editorPreferences;
    const changedNotes = new Set();
    for (const { id, fields, added } of changes.notes) {
      if (added) {
        const note = normalizeNote({ ...fields, id, order: null }, { editorPreferences });
        this.state.notes.push(note);
        changedNotes.add(note);
      } else {
        const index = this.state.notes.findIndex((note) => note.id === id);
        const note = normalizeNote({ ...this.state.notes[index], ...fields }, { editorPreferences, keepUnknownFields: true });
        this.state.notes[index] = note;
        changedNotes.add(note);
      }
    }
    if (changes.noteOrder) {
      const byId = new Map(this.state.notes.map((note) => [note.id, note]));
      const ordered = changes.noteOrder.map((id) => byId.get(id)).filter(Boolean);
      const keys = rekeyInOrder(ordered.map((note) => note.order));
      ordered.forEach((note, index) => {
        if (note.order !== keys[index]) {
          note.order = keys[index];
          changedNotes.add(note);
        }
      });
    }
    for (const note of this.state.notes.filter((item) => !item.order)) {
      note.order = keyBetween(maxOrderKey(this.state.notes), null);
      changedNotes.add(note);
    }

    const changedFolders = new Set();
    let deviceChanged = false;
    for (const { id, fields, added } of changes.folders) {
      if (Object.hasOwn(fields, "collapsed")) {
        deviceChanged = true;
        if (fields.collapsed) {
          this.collapsedFolderIds.add(id);
        } else {
          this.collapsedFolderIds.delete(id);
        }
      }
      if (added) {
        const folder = { ...normalizeFolder({ ...fields, id, order: null }), collapsed: fields.collapsed === true };
        this.state.folders.push(folder);
        changedFolders.add(folder);
      } else {
        const folder = this.getFolder(id);
        folder.collapsed = this.collapsedFolderIds.has(id);
        if (Object.hasOwn(fields, "name")) {
          folder.name = normalizeFolderName(fields.name, folder.name);
          changedFolders.add(folder);
        }
      }
    }
    if (changes.folderOrder) {
      const ordered = changes.folderOrder.map((id) => this.getFolder(id)).filter(Boolean);
      const keys = rekeyInOrder(ordered.map((folder) => folder.order));
      ordered.forEach((folder, index) => {
        if (folder.order !== keys[index]) {
          folder.order = keys[index];
          changedFolders.add(folder);
        }
      });
    }
    for (const folder of this.state.folders.filter((item) => !item.order)) {
      folder.order = keyBetween(maxOrderKey(this.state.folders), null);
      changedFolders.add(folder);
    }

    if (changes.root.appTheme) {
      this.state.appTheme = normalizeAppTheme(changes.root.appTheme);
    }
    if (changes.root.layoutMode) {
      this.state.layoutMode = normalizeLayoutMode(changes.root.layoutMode);
    }
    if (changes.root.tabsWindow) {
      this.state.tabsWindow = normalizeTabsWindow(changes.root.tabsWindow);
    }
    if (changes.root.editorPreferences) {
      this.state.editorPreferences = normalizeEditorPreferences(changes.root.editorPreferences);
    }
    deviceChanged ||= Object.keys(changes.root).length > 0;

    this.state.folders = clearMissingFolderParents(this.state.folders).sort(compareByOrderKey);
    clearMissingFolderIds(this.state.notes, this.state.folders);
    for (const folder of changedFolders) {
      this.writeFolder(folder);
    }
    for (const note of changedNotes) {
      this.writeNote(note);
    }
    this.refreshSortOrders();
    this.writeWindows();
    if (deviceChanged) {
      this.writeDevice();
    }
    this.compatDirty = true;
  }

  // The workspace as notes.json shows it to an older app.
  compatView() {
    return compatState({
      ...this.state,
      folders: this.state.folders,
    });
  }

  // Writes notes.json for older app versions (8.2), then local/compat-base.json with the same
  // content, which tells what an older app changed in it later.
  writeCompatCopy() {
    const value = this.compatView();
    writeJsonFile(this.filePath, value);
    writeJsonFile(this.paths.compatBaseFile, value);
    this.compatDirty = false;
  }

  // Called once a minute and on quit.
  writeCompatCopyIfChanged() {
    if (this.compatDirty && !this.recovery) {
      this.writeCompatCopy();
    }
  }

  // Writes a note's file and keeps the fields it worked out (format, schema and the version
  // fields) on the note in memory too, so it looks the same as when it is read back.
  writeNote(note, directory = this.paths.notesDirectory) {
    const content = noteFileContent(note, this.device.deviceId);
    // A missing folder fails the write rather than being made: a workspace that went away while
    // the app ran is not replaced by one holding this note alone, and the next start offers
    // recovery (4장 1단계-3).
    writeJsonFile(path.join(directory, itemFileName(note.id)), content, { createDirectory: false });
    const { format, schema, hash, vv, writtenBy } = content;
    Object.assign(note, { format, schema, hash, vv, writtenBy });
    this.rememberBody(note);
    this.compatDirty = true;
  }

  removeNoteFile(noteId) {
    removeFileIfPresent(path.join(this.paths.notesDirectory, itemFileName(noteId)));
    this.compatDirty = true;
  }

  writeFolder(folder, directory = this.paths.foldersDirectory) {
    const content = folderFileContent(folder, this.device.deviceId);
    writeJsonFile(path.join(directory, itemFileName(folder.id)), content, { createDirectory: false });
    const { format, hash, vv, writtenBy } = content;
    Object.assign(folder, { format, hash, vv, writtenBy });
    this.compatDirty = true;
  }

  removeFolderFile(folderId) {
    removeFileIfPresent(path.join(this.paths.foldersDirectory, itemFileName(folderId)));
    this.compatDirty = true;
  }

  // local/windows.json: each note's sticky window, which stays on this device.
  writeWindows() {
    const windowsById = {};
    for (const note of this.state.notes) {
      windowsById[note.id] = {
        bounds: note.bounds,
        alwaysOnTop: note.alwaysOnTop === true,
        ...(this.closedStickyNoteIds.has(note.id) ? { closed: true } : {}),
      };
    }
    writeJsonFile(this.paths.windowsFile, { format: FILE_FORMAT, windows: windowsById });
    this.compatDirty = true;
  }

  // local/device.json: this device's identity and settings, and the split marker.
  writeDevice() {
    writeJsonFile(this.paths.deviceFile, {
      format: FILE_FORMAT,
      deviceId: this.device.deviceId,
      deviceName: this.device.deviceName,
      splitDone: this.device.splitDone,
      appTheme: this.state.appTheme,
      layoutMode: this.state.layoutMode,
      tabsWindow: this.state.tabsWindow,
      editorPreferences: this.state.editorPreferences,
      collapsedFolderIds: [...this.collapsedFolderIds].sort(),
    });
    this.compatDirty = true;
  }

  // `sortOrder` is each note's rank by its order key: the number the renderer and notes.json
  // order notes by.
  refreshSortOrders() {
    [...this.state.notes].sort(compareByOrderKey).forEach((note, index) => {
      note.sortOrder = index + 1;
    });
  }

  // The key after every note in the sidebar: where a new note, or one joining a folder, goes.
  nextNoteOrderKey() {
    return keyBetween(maxOrderKey(this.state.notes.filter((note) => !isTrashedNote(note))), null);
  }

  // Moves base64 data URLs out of the notes and note-history.json into
  // content-addressed asset files, then deletes assets nothing references.
  // With no data URL left it changes nothing, so it is safe on every startup.
  migrateInlineAssets() {
    // A file that failed to load was replaced by an empty state. Collecting
    // garbage against that state would delete every asset it referenced.
    if (this.loadIssues.length > 0) {
      return;
    }

    const notesNeedMigration = this.state.notes.some(hasInlineAsset);
    const historyNeedsMigration = Object.values(this.history)
      .some((versions) => Array.isArray(versions) && versions.some(hasInlineAsset));

    if (notesNeedMigration || historyNeedsMigration) {
      let notes;
      let history;
      try {
        // Every asset is written before any workspace file is touched, so a
        // failure here leaves every file exactly as it was.
        notes = this.state.notes.map((note) => this.externalizeContent(note));
        history = Object.fromEntries(
          Object.entries(this.history).map(([noteId, versions]) => [
            noteId,
            Array.isArray(versions)
              ? versions.map((version) => this.externalizeContent(version))
              : versions,
          ]),
        );
      } catch (error) {
        console.error("[NotePane] Failed to move inline images into asset files:", error);
        return;
      }

      const timestamp = fileTimestamp();
      try {
        if (notesNeedMigration) {
          // The notes as they were, in notes.json's form, so the copy opens in any version.
          writeJsonFile(
            path.join(this.directoryPath, `notes.pre-assets-${timestamp}.json`),
            this.compatView(),
          );
          notes.forEach((note, index) => {
            if (hasInlineAsset(this.state.notes[index])) {
              this.state.notes[index] = note;
              this.writeNote(note);
            }
          });
        }
        if (historyNeedsMigration) {
          fs.copyFileSync(
            this.historyFilePath,
            path.join(this.directoryPath, `note-history.pre-assets-${timestamp}.json`),
          );
          this.history = history;
          this.saveHistory();
        }
      } catch (error) {
        console.error("[NotePane] Failed to write the asset migration:", error);
        return;
      }
    }

    try {
      this.assets.collectGarbage(this.listReferencedAssetUrls());
    } catch (error) {
      console.error("[NotePane] Failed to delete unused asset files:", error);
    }
  }

  externalizeContent(record) {
    return {
      ...record,
      blocksJSON: this.assets.externalizeDataUrls(record.blocksJSON),
      markdown: this.assets.externalizeDataUrls(record.markdown),
    };
  }

  // The assets every note in the workspace (trashed ones too), every history version and the
  // settings refer to; the rest are deleted at startup.
  listReferencedAssetUrls() {
    const referenced = new Set();
    const collect = (record) => {
      for (const url of AssetStore.referencedUrls(`${record?.blocksJSON ?? ""}\n${record?.markdown ?? ""}`)) {
        referenced.add(url);
      }
    };
    this.state.notes.forEach(collect);
    for (const versions of Object.values(this.history)) {
      if (Array.isArray(versions)) {
        versions.forEach(collect);
      }
    }
    // The background pictures the user added stay in Preferences > Background until removed,
    // so they count as referenced while the look lists them.
    const { background } = normalizeLook(this.state.editorPreferences?.look);
    for (const url of [background.picture, ...background.pictures]) {
      if (url.startsWith("notepane-asset:")) {
        referenced.add(url);
      }
    }
    // A new callout starts with the image last given to a callout as its icon.
    const { icon } = normalizeCalloutDefaults(this.state.editorPreferences?.calloutDefaults);
    if (icon?.startsWith("notepane-asset:")) {
      referenced.add(icon);
    }
    // Copies NotePane kept rather than deleted keep their images too, so restoring one later
    // finds its pictures: an unreadable workspace moved aside, unreadable note files, the
    // notes.json copies from the split and from a recovery, and notes another device deleted for
    // good that wait in "Deleted on other devices" (local/recently-deleted).
    for (const filePath of this.listKeptCopyFiles()) {
      let text;
      try {
        text = fs.readFileSync(filePath, "utf8");
      } catch {
        continue;
      }
      for (const url of AssetStore.referencedUrls(text)) {
        referenced.add(url);
      }
    }
    return referenced;
  }

  listKeptCopyFiles() {
    const files = [];
    const walk = (directory) => {
      let entries;
      try {
        entries = fs.readdirSync(directory, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          walk(entryPath);
        } else if (entry.isFile()) {
          files.push(entryPath);
        }
      }
    };
    let names;
    try {
      names = fs.readdirSync(this.directoryPath);
    } catch {
      return files;
    }
    for (const name of names) {
      const entryPath = path.join(this.directoryPath, name);
      if (name.startsWith("workspace.unreadable-") || entryPath === this.paths.unreadableDirectory) {
        walk(entryPath);
      } else if (/^notes\.pre-(split|recovery)-.*\.json$/.test(name)) {
        files.push(entryPath);
      }
    }
    walk(recentlyDeletedDirectory(this.paths.localDirectory));
    return files;
  }

  getAppTheme() {
    return { ...this.state.appTheme };
  }

  updateAppTheme(appTheme) {
    this.state.appTheme = normalizeAppTheme(appTheme, this.state.appTheme);
    this.writeDevice();
    return this.getAppTheme();
  }

  getLayoutMode() {
    return this.state.layoutMode;
  }

  updateLayoutMode(layoutMode) {
    this.state.layoutMode = normalizeLayoutMode(layoutMode, this.state.layoutMode);
    this.writeDevice();
    return this.getLayoutMode();
  }

  getTabsWindow() {
    return { ...this.state.tabsWindow };
  }

  setTabsWindowAlwaysOnTop(alwaysOnTop) {
    this.state.tabsWindow = { ...this.state.tabsWindow, alwaysOnTop: Boolean(alwaysOnTop) };
    this.writeDevice();
    return this.getTabsWindow();
  }

  updateTabsWindowBounds(bounds) {
    const tabsWindow = normalizeTabsWindow({ ...this.state.tabsWindow, bounds });
    if (!isSameBounds(tabsWindow.bounds, this.state.tabsWindow?.bounds)) {
      this.state.tabsWindow = tabsWindow;
      this.writeDevice();
    }
    return this.getTabsWindow();
  }

  getEditorPreferences() {
    return { ...this.state.editorPreferences };
  }

  updateEditorPreferences(editorPreferences) {
    this.state.editorPreferences = normalizeEditorPreferences(
      editorPreferences,
      this.state.editorPreferences,
    );
    this.writeDevice();
    return this.getEditorPreferences();
  }

  listNotes() {
    return this.state.notes
      .filter((note) => !isTrashedNote(note))
      .sort(compareByOrderKey);
  }

  listTrash() {
    return this.state.notes
      .filter(isTrashedNote)
      .sort((a, b) =>
        (b.trashedAt ?? 0) - (a.trashedAt ?? 0) ||
        (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
      );
  }

  getNote(noteId) {
    const note = this.getStoredNote(noteId);
    return note && !isTrashedNote(note) ? note : null;
  }

  getStoredNote(noteId) {
    return this.state.notes.find((note) => note.id === noteId) ?? null;
  }

  loadHistory() {
    if (!fs.existsSync(this.historyFilePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.historyFilePath, "utf8"));
      const notes = parsed?.notes;
      this.history = notes && typeof notes === "object" && !Array.isArray(notes) ? notes : {};
    } catch (error) {
      this.backupCorruptedFile(this.historyFilePath, "note-history-corrupted", error);
      this.history = {};
      console.error("[NotePane] Failed to load note-history.json:", error);
    }
  }

  saveHistory() {
    writeJsonFile(this.historyFilePath, {
      version: NOTE_HISTORY_VERSION,
      notes: this.history,
    });
  }

  listNoteVersions(noteId) {
    return Array.isArray(this.history[noteId]) ? [...this.history[noteId]] : [];
  }

  createNoteVersion(noteId, snapshot = {}) {
    const note = this.getNote(noteId);
    if (!note) return null;
    const version = {
      id: randomUUID(),
      createdAt: Date.now(),
      title: typeof snapshot.title === "string" ? snapshot.title : note.title,
      titleManuallyEdited: Boolean(snapshot.titleManuallyEdited ?? note.titleManuallyEdited),
      blocksJSON: normalizeBlocksJSON(
        this.assets.externalizeDataUrls(snapshot.blocksJSON ?? note.blocksJSON),
      ),
      markdown: this.assets.externalizeDataUrls(
        typeof snapshot.markdown === "string" ? snapshot.markdown : note.markdown,
      ),
      source: NOTE_VERSION_SOURCES.has(snapshot.source) ? snapshot.source : "auto",
    };
    const versions = this.listNoteVersions(noteId);
    const latest = versions[0];
    if (latest && latest.blocksJSON === version.blocksJSON && latest.markdown === version.markdown) {
      return latest;
    }
    this.history[noteId] = trimHistory([version, ...versions]);
    this.saveHistory();
    return version;
  }

  restoreNoteVersion(noteId, versionId) {
    const version = this.listNoteVersions(noteId).find((item) => item.id === versionId);
    if (!version) return null;
    const current = this.getNote(noteId);
    this.createNoteVersion(noteId, { ...current, source: "restore" });
    const note = this.updateContent({
      noteId,
      blocksJSON: version.blocksJSON,
      markdown: version.markdown,
    });
    if (note && version.titleManuallyEdited) {
      note.title = version.title;
      note.titleManuallyEdited = true;
      this.writeNote(note);
    }
    return note;
  }

  createNote(bounds, options = {}) {
    const now = Date.now();
    const id = randomUUID();
    const useDefaultTemplate = options?.template === "default";
    const seedDemoContent = Boolean(options?.seedDemoContent);
    const editorPreferences = this.getEditorPreferences();
    const note = normalizeNote({
      id,
      title: DEFAULT_NOTE_TITLE,
      titleManuallyEdited: false,
      blocksJSON: useDefaultTemplate ? templateBlocksJSON(id) : null,
      markdown: "",
      bounds,
      theme: options?.theme ?? DEFAULT_NOTE_THEME,
      alwaysOnTop: false,
      seedDemoContent,
      editorFontFamily: Object.hasOwn(options, "editorFontFamily")
        ? options.editorFontFamily
        : editorPreferences.editorFontFamily,
      // "New note in folder" creates the note inside it, so it never shows outside first.
      folderId: this.getFolder(options?.folderId) ? options.folderId : null,
      tags: [],
      trashedAt: null,
      order: this.nextNoteOrderKey(),
      createdAt: now,
      updatedAt: now,
    });

    this.state.notes.push(note);
    this.refreshSortOrders();
    this.writeNote(note);
    this.writeWindows();
    return note;
  }

  deleteNote(noteId) {
    const note = this.getNote(noteId);
    const activeNotes = this.listNotes();
    if (!note) {
      return {
        deleted: false,
        notes: activeNotes,
        trash: this.listTrash(),
        activeNote: activeNotes[0] ?? null,
      };
    }

    const sortedNotes = activeNotes;
    const sortedIndex = sortedNotes.findIndex((candidate) => candidate.id === noteId);
    const fallbackActiveNote =
      sortedNotes[sortedIndex + 1] ?? sortedNotes[sortedIndex - 1] ?? null;

    const now = Date.now();
    note.trashedAt = now;
    note.alwaysOnTop = false;
    note.updatedAt = now;
    const templateNote =
      activeNotes.length === 1 ? this.createTemplateSessionNote(note, now) : null;
    this.writeNote(note);
    if (templateNote) {
      this.writeNote(templateNote);
    }
    this.writeWindows();

    const activeNote =
      templateNote ??
      (fallbackActiveNote
        ? this.getNote(fallbackActiveNote.id)
        : this.listNotes()[0] ?? null);

    return {
      deleted: true,
      notes: this.listNotes(),
      trash: this.listTrash(),
      activeNote,
    };
  }

  createTemplateSessionNote(sourceNote = {}, timestamp = Date.now()) {
    const editorPreferences = this.getEditorPreferences();
    const id = randomUUID();
    const note = normalizeNote({
      id,
      title: "NotePane",
      titleManuallyEdited: false,
      blocksJSON: templateBlocksJSON(id),
      markdown: "",
      bounds: sourceNote.bounds,
      theme: DEFAULT_NOTE_THEME,
      alwaysOnTop: false,
      seedDemoContent: true,
      editorFontFamily:
        sourceNote.editorFontFamily ?? editorPreferences.editorFontFamily,
      trashedAt: null,
      order: this.nextNoteOrderKey(),
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    this.state.notes.push(note);
    this.refreshSortOrders();
    return note;
  }

  restoreNote(noteId) {
    const note = this.getStoredNote(noteId);
    if (!note || !isTrashedNote(note)) {
      return {
        restored: false,
        note: null,
        notes: this.listNotes(),
        trash: this.listTrash(),
        activeNote: this.listNotes()[0] ?? null,
      };
    }

    note.trashedAt = null;
    note.alwaysOnTop = false;
    note.updatedAt = Date.now();
    this.writeNote(note);
    this.writeWindows();

    return {
      restored: true,
      note,
      notes: this.listNotes(),
      trash: this.listTrash(),
      activeNote: note,
    };
  }

  purgeNote(noteId) {
    const noteIndex = this.state.notes.findIndex(
      (note) => note.id === noteId && isTrashedNote(note),
    );
    if (noteIndex < 0) {
      return {
        deleted: false,
        notes: this.listNotes(),
        trash: this.listTrash(),
      };
    }

    this.state.notes.splice(noteIndex, 1);
    this.closedStickyNoteIds.delete(noteId);
    delete this.history[noteId];
    this.removeNoteFile(noteId);
    this.writeWindows();
    this.saveHistory();
    this.refreshSortOrders();

    return {
      deleted: true,
      notes: this.listNotes(),
      trash: this.listTrash(),
    };
  }

  // Only the notes whose order key has to change to give the new order are written.
  reorderNotes(orderedNoteIds) {
    const orderedIds = normalizeOrderedNoteIds(orderedNoteIds);
    const activeNotes = this.listNotes();
    if (orderedIds.length === 0 || activeNotes.length <= 1) {
      return {
        notes: activeNotes,
        trash: this.listTrash(),
      };
    }

    const activeNotesById = new Map(activeNotes.map((note) => [note.id, note]));
    const nextOrderedNotes = [];
    const seenIds = new Set();

    for (const noteId of orderedIds) {
      const note = activeNotesById.get(noteId);
      if (!note || seenIds.has(note.id)) {
        continue;
      }
      nextOrderedNotes.push(note);
      seenIds.add(note.id);
    }

    for (const note of activeNotes) {
      if (!seenIds.has(note.id)) {
        nextOrderedNotes.push(note);
      }
    }

    const keys = rekeyInOrder(nextOrderedNotes.map((note) => note.order));
    nextOrderedNotes.forEach((note, index) => {
      if (note.order !== keys[index]) {
        note.order = keys[index];
        this.writeNote(note);
      }
    });
    this.refreshSortOrders();

    return {
      notes: this.listNotes(),
      trash: this.listTrash(),
    };
  }

  updateAppearance(noteId, appearance) {
    const note = this.getNote(noteId);
    if (!note) {
      return null;
    }

    if (Object.hasOwn(appearance ?? {}, "titleManuallyEdited")) {
      note.titleManuallyEdited = Boolean(appearance.titleManuallyEdited);
    }

    if (Object.hasOwn(appearance ?? {}, "title")) {
      note.title = normalizeTitle(
        appearance.title,
        note.title || deriveAutomaticTitleFromContent(note.blocksJSON, note.markdown),
      );
    } else if (!note.titleManuallyEdited) {
      note.title = deriveAutomaticTitleFromContent(note.blocksJSON, note.markdown);
    }

    if (Object.hasOwn(appearance ?? {}, "theme")) {
      note.theme = normalizeTheme(appearance.theme, note.theme);
    }

    note.updatedAt = Date.now();
    this.writeNote(note);
    return note;
  }

  updateContent({ noteId, blocksJSON, markdown }) {
    const note = this.getNote(noteId);
    if (!note) {
      return null;
    }

    const nextBlocksJSON = normalizeBlocksJSON(this.assets.externalizeDataUrls(blocksJSON));
    const nextMarkdown = typeof markdown === "string"
      ? this.assets.externalizeDataUrls(markdown)
      : "";
    this.setNoteContent(note, nextBlocksJSON, nextMarkdown);
    return note;
  }

  setNoteContent(note, nextBlocksJSON, nextMarkdown, { markdownStale = false } = {}) {
    const contentChanged = note.blocksJSON !== nextBlocksJSON || note.markdown !== nextMarkdown;
    const latestVersion = this.listNoteVersions(note.id)[0];
    if (
      contentChanged &&
      (!latestVersion || Date.now() - latestVersion.createdAt >= NOTE_HISTORY_INTERVAL_MS)
    ) {
      this.createNoteVersion(note.id, { ...note, source: "auto" });
    }
    note.blocksJSON = nextBlocksJSON;
    note.markdown = nextMarkdown;
    if (markdownStale) {
      note.markdownStale = true;
    } else {
      // The editor sent the Markdown copy of these blocks.
      delete note.markdownStale;
    }
    if (!note.titleManuallyEdited) {
      note.title = deriveAutomaticTitleFromContent(note.blocksJSON, note.markdown);
    }
    note.seedDemoContent = false;
    note.updatedAt = Date.now();
    this.writeNote(note);
  }

  // An editor's save (5.3). `baseBodyHash` is the bodyHash of the content the editor last took
  // in. When the stored body has moved on since (a version from another device arrived), the
  // save is merged three ways with it instead of overwriting it; when that cannot be done, or the
  // body the editor started from is no longer known here, the editor's content stays the note and
  // the stored content becomes a version note (5.4). A note in the trash (moved there on another
  // device while it was open) takes the save as well. A save that changes nothing writes nothing.
  // Returns { note, merged }.
  saveEditorContent({ noteId, blocksJSON, markdown, baseBodyHash }) {
    const note = this.getStoredNote(noteId);
    if (!note) {
      return { note: null, merged: false };
    }
    const editorBlocksJSON = normalizeBlocksJSON(this.assets.externalizeDataUrls(blocksJSON));
    const editorMarkdown = typeof markdown === "string" ? this.assets.externalizeDataUrls(markdown) : "";
    if (typeof baseBodyHash !== "string") {
      this.setNoteContent(note, editorBlocksJSON, editorMarkdown);
      return { note, merged: false };
    }
    const editorBodyHash = noteBodyHash(editorBlocksJSON);
    if (editorBodyHash === note.bodyHash) {
      if (baseBodyHash === note.bodyHash && editorMarkdown !== note.markdown) {
        this.setNoteContent(note, editorBlocksJSON, editorMarkdown);
      }
      return { note, merged: baseBodyHash !== note.bodyHash };
    }
    if (baseBodyHash === note.bodyHash) {
      this.setNoteContent(note, editorBlocksJSON, editorMarkdown);
      return { note, merged: false };
    }

    const bodies = this.bodies.get(noteId);
    let mergedBlocks = null;
    if (bodies?.has(baseBodyHash)) {
      try {
        mergedBlocks = mergeBlocks(
          parseBlocksJSON(bodies.get(baseBodyHash)) ?? [],
          parseBlocksJSON(note.blocksJSON) ?? [],
          parseBlocksJSON(editorBlocksJSON) ?? [],
        );
      } catch (error) {
        if (!(error instanceof MergeConflict)) {
          throw error;
        }
      }
    }
    if (mergedBlocks) {
      const mergedJSON = JSON.stringify(mergedBlocks);
      const mergedHash = noteBodyHash(mergedJSON);
      if (mergedHash === note.bodyHash) {
        return { note, merged: true };
      }
      if (mergedHash === editorBodyHash) {
        this.setNoteContent(note, editorBlocksJSON, editorMarkdown);
      } else {
        // The Markdown copy is made by an editor from the merged blocks (src/editor/noteConversion.js).
        this.setNoteContent(note, mergedJSON, note.markdown, { markdownStale: true });
      }
      return { note, merged: true };
    }

    // The two bodies cannot be merged: the stored one, which came from another device, becomes a
    // version note beside this one, and the editor's content stays the note.
    this.recordBeforeSync(noteId, { always: true });
    this.addVersionNote(note);
    this.setNoteContent(note, editorBlocksJSON, editorMarkdown);
    return { note, merged: true };
  }

  // A copy of `note` as it is now, as the version note of its content (5.4): an ID made from the
  // note and its hash, so making it again makes the same note, right after the note.
  addVersionNote(note) {
    const id = versionNoteId(note.id, note.hash);
    if (this.getStoredNote(id)) {
      return this.getStoredNote(id);
    }
    const { base, hash, vv, writtenBy, bodyHash, sortOrder, ...content } = note;
    const following = this.listNotes().find((candidate) => compareByOrderKey(candidate, note) > 0);
    const versionNote = normalizeNote({
      ...content,
      id,
      versionOf: { noteId: note.id, fromHash: hash, device: writtenBy ?? null },
      order: keyBetween(note.order ?? null, following?.order ?? null),
    }, { editorPreferences: this.state.editorPreferences, keepUnknownFields: true });
    this.state.notes.push(versionNote);
    this.closedStickyNoteIds.add(id);
    this.refreshSortOrders();
    this.writeNote(versionNote);
    this.writeWindows();
    return versionNote;
  }

  // Keeps the body a note is handed out with, so a save an editor makes on top of it can be
  // merged later (saveEditorContent).
  rememberBody(note) {
    note.bodyHash = noteBodyHash(note.blocksJSON);
    let bodies = this.bodies.get(note.id);
    if (!bodies) {
      bodies = new Map();
      this.bodies.set(note.id, bodies);
    }
    bodies.delete(note.bodyHash);
    bodies.set(note.bodyHash, note.blocksJSON);
    while (bodies.size > MAX_REMEMBERED_BODIES) {
      bodies.delete(bodies.keys().next().value);
    }
  }

  // Bounds that did not change are not written again: every window that closes saves its bounds,
  // and each write is a flushed file write that holds up the main process. Window state stays on
  // this device (local/windows.json), so it is not an edit of the note.
  updateBounds(noteId, bounds) {
    const note = this.getNote(noteId);
    if (!note || !bounds) {
      return null;
    }

    if (this.setNoteBounds(note, bounds)) {
      this.writeWindows();
    }
    return note;
  }

  // Several notes' bounds in one write, as when the sticky layout places every note at once.
  updateBoundsOfNotes(boundsByNoteId) {
    let changed = false;
    for (const [noteId, bounds] of boundsByNoteId) {
      const note = this.getNote(noteId);
      if (note && bounds && this.setNoteBounds(note, bounds)) {
        changed = true;
      }
    }
    if (changed) {
      this.writeWindows();
    }
  }

  setNoteBounds(note, bounds) {
    const nextBounds = normalizeBounds(bounds, note.bounds);
    if (isSameBounds(nextBounds, note.bounds)) {
      return false;
    }
    note.bounds = nextBounds;
    return true;
  }

  setAlwaysOnTop(noteId, alwaysOnTop) {
    const note = this.getNote(noteId);
    if (!note) {
      return null;
    }

    note.alwaysOnTop = Boolean(alwaysOnTop);
    this.writeWindows();
    return note;
  }

  // A sticky window the user closed stays closed across restarts until the sticky layout is
  // entered again, Show All NotePanes, or the note is opened.
  isStickyWindowClosed(noteId) {
    return this.closedStickyNoteIds.has(noteId);
  }

  listClosedStickyNoteIds() {
    return [...this.closedStickyNoteIds];
  }

  setStickyWindowClosed(noteId, closed) {
    if (closed === this.closedStickyNoteIds.has(noteId) || (closed && !this.getStoredNote(noteId))) {
      return;
    }
    if (closed) {
      this.closedStickyNoteIds.add(noteId);
    } else {
      this.closedStickyNoteIds.delete(noteId);
    }
    this.writeWindows();
  }

  clearClosedStickyWindows() {
    if (this.closedStickyNoteIds.size === 0) {
      return;
    }
    this.closedStickyNoteIds.clear();
    this.writeWindows();
  }

  // Folders in display order, as the renderer knows them. `parentId` (folders inside folders) is
  // kept in the folder files but has no place in the sidebar yet.
  listFolders() {
    return this.state.folders.map(publicFolder);
  }

  getFolder(folderId) {
    return typeof folderId === "string"
      ? this.state.folders.find((folder) => folder.id === folderId) ?? null
      : null;
  }

  createFolder(payload = {}) {
    const folder = {
      id: randomUUID(),
      name: normalizeFolderName(payload?.name, DEFAULT_FOLDER_NAME),
      parentId: null,
      order: keyBetween(maxOrderKey(this.state.folders), null),
      collapsed: false,
    };
    this.state.folders.push(folder);
    this.writeFolder(folder);
    return publicFolder(folder);
  }

  // Changes only the fields the payload carries, like updateAppearance. A blank
  // name keeps the current one, so clearing the rename field cannot leave a
  // folder without a header.
  updateFolder(payload = {}) {
    const folder = this.getFolder(payload?.id);
    if (!folder) {
      return null;
    }

    if (Object.hasOwn(payload, "name")) {
      folder.name = normalizeFolderName(payload.name, folder.name);
      this.writeFolder(folder);
    }
    // A folder kept away from AI keeps every note in it away (docs/ai.md). Written only while on,
    // and synced with the folder's other fields.
    if (Object.hasOwn(payload, "aiExcluded")) {
      if (payload.aiExcluded === true) {
        folder.aiExcluded = true;
      } else {
        delete folder.aiExcluded;
      }
      this.writeFolder(folder);
    }
    if (Object.hasOwn(payload, "collapsed")) {
      folder.collapsed = Boolean(payload.collapsed);
      if (folder.collapsed) {
        this.collapsedFolderIds.add(folder.id);
      } else {
        this.collapsedFolderIds.delete(folder.id);
      }
      this.writeDevice();
    }
    return publicFolder(folder);
  }

  // Deleting a folder loses nothing: its notes, trashed ones included, and the folders inside it
  // move up to the folder around it, which today is always none: the ungrouped tabs.
  deleteFolder(folderId) {
    const index = this.state.folders.findIndex((folder) => folder.id === folderId);
    if (index < 0) {
      return false;
    }

    const [folder] = this.state.folders.splice(index, 1);
    const parentId = folder.parentId ?? null;
    for (const child of this.state.folders) {
      if (child.parentId === folderId) {
        child.parentId = parentId;
        this.writeFolder(child);
      }
    }
    for (const note of this.state.notes) {
      if (note.folderId === folderId) {
        note.folderId = parentId;
        this.writeNote(note);
      }
    }
    this.removeFolderFile(folderId);
    if (this.collapsedFolderIds.delete(folderId)) {
      this.writeDevice();
    }
    return true;
  }

  // Moving a folder rewrites only that folder's order key.
  moveFolder(payload = {}) {
    const index = this.state.folders.findIndex((folder) => folder.id === payload?.id);
    const toIndex = Math.trunc(Number(payload?.toIndex));
    if (index < 0 || !Number.isFinite(toIndex)) {
      return this.listFolders();
    }

    const folders = [...this.state.folders];
    const [folder] = folders.splice(index, 1);
    folders.splice(clamp(toIndex, 0, folders.length), 0, folder);
    const keys = rekeyInOrder(folders.map((item) => item.order));
    folders.forEach((item, position) => {
      if (item.order !== keys[position]) {
        item.order = keys[position];
        this.writeFolder(item);
      }
    });
    this.state.folders = folders;
    return this.listFolders();
  }

  // A folder id that names no folder means no folder. A note that changes group
  // takes the next order key, so it lands at the end of the group it joins.
  setNoteFolder(payload = {}) {
    const note = this.getNote(payload?.noteId);
    if (!note) {
      return null;
    }

    const folderId = this.getFolder(payload.folderId) ? payload.folderId : null;
    if (note.folderId !== folderId) {
      note.folderId = folderId;
      note.order = this.nextNoteOrderKey();
      this.refreshSortOrders();
      this.writeNote(note);
    }
    return note;
  }

  setNoteTags(payload = {}) {
    const note = this.getNote(payload?.noteId);
    if (!note) {
      return null;
    }

    note.tags = normalizeNoteTags(payload.tags);
    this.writeNote(note);
    return note;
  }

  // A note kept away from AI (docs/ai.md, "Notes kept away from AI"): no AI feature reads it.
  // The field is written only while it is on, so turning it off leaves the note file as before.
  setNoteAiExcluded(payload = {}) {
    const note = this.getNote(payload?.noteId);
    if (!note) {
      return null;
    }

    if (payload.excluded === true) {
      note.aiExcluded = true;
    } else {
      delete note.aiExcluded;
    }
    this.writeNote(note);
    return note;
  }

  createBackup(options = {}) {
    return {
      format: NOTE_PANE_BACKUP_FORMAT,
      version: NOTE_PANE_BACKUP_VERSION,
      exportedAt:
        typeof options.exportedAt === "string"
          ? options.exportedAt
          : new Date().toISOString(),
      app: {
        name: "NotePane",
        version:
          typeof options.appVersion === "string" ? options.appVersion : null,
      },
      // Assets are inlined so the backup stays one self-contained file that
      // older app versions can import. A note's version fields describe this
      // device's copy, so they stay out.
      data: JSON.parse(JSON.stringify({
        appTheme: this.state.appTheme,
        layoutMode: this.state.layoutMode,
        tabsWindow: this.state.tabsWindow,
        editorPreferences: this.state.editorPreferences,
        notes: this.state.notes.map((note) => {
          const { hash, vv, writtenBy, base, bodyHash, ...rest } = note;
          return {
            ...rest,
            blocksJSON: this.assets.inlineAssetUrls(note.blocksJSON),
            markdown: this.assets.inlineAssetUrls(note.markdown),
          };
        }),
        folders: this.state.folders.map((folder) => ({
          ...publicFolder(folder),
          ...(folder.parentId ? { parentId: folder.parentId } : {}),
        })),
      })),
    };
  }

  inspectBackup(value) {
    const normalizedBackup = normalizeBackup(value);
    const notes = normalizedBackup.data.notes;
    return {
      format: normalizedBackup.format,
      version: normalizedBackup.version,
      exportedAt: normalizedBackup.exportedAt,
      appVersion: normalizedBackup.app.version,
      noteCount: notes.filter((note) => !isTrashedNote(note)).length,
      trashCount: notes.filter(isTrashedNote).length,
    };
  }

  // Replaces the whole workspace with the backup's in one rename; a failure leaves the
  // workspace as it was.
  restoreBackup(value, options = {}) {
    const normalizedBackup = normalizeBackup(value);
    const automaticBackupPath = options.automaticBackupPath;

    if (typeof automaticBackupPath === "string" && automaticBackupPath) {
      writeJsonFile(
        automaticBackupPath,
        this.createBackup({ appVersion: options.appVersion }),
      );
    }

    const { appTheme, layoutMode, tabsWindow, editorPreferences } = normalizedBackup.data;
    const prepared = this.buildWorkspace(
      normalizedBackup.data.notes.map((note) => this.externalizeContent(note)),
      normalizedBackup.data.folders,
    );
    this.state = { appTheme, layoutMode, tabsWindow, editorPreferences, ...prepared };
    this.collapsedFolderIds = new Set(prepared.folders.filter((folder) => folder.collapsed).map((folder) => folder.id));
    this.closedStickyNoteIds.clear();
    this.refreshSortOrders();
    this.writeWindows();
    this.writeDevice();
    this.generation += 1;
    return this.inspectBackup(normalizedBackup);
  }

  // ---- Device sync (design 2단계): the workspace access electron/sync/syncEngine.cjs needs ----

  getDeviceId() {
    return this.device.deviceId;
  }

  getDeviceName() {
    return this.device.deviceName;
  }

  // A new device ID (7.1): joining a vault, or a copy of this device found running elsewhere.
  // Notes take it into their working vector on their next write.
  setDeviceId(deviceId) {
    this.device.deviceId = deviceId;
    this.writeDevice();
  }

  listAllNotes() {
    return [...this.state.notes];
  }

  listAllFolders() {
    return [...this.state.folders];
  }

  // A note or folder as a version on Drive: its file without this device's base and the version
  // fields, which the engine sets itself, and the hash naming that content.
  syncedNoteContent(note) {
    const { base, hash, vv, writtenBy, ...content } = noteFileContent(note, this.device.deviceId);
    return { hash, content };
  }

  syncedFolderContent(folder) {
    const { base, hash, vv, writtenBy, ...content } = folderFileContent(folder, this.device.deviceId);
    return { hash, content };
  }

  // Writes a version that arrived (or a merge) as the note's working copy with `base` as its base
  // version: the base content is already in local/sync-base (3장 쓰기 순서). Window state stays
  // this device's; a note new here gets a closed sticky window, so it never opens on its own
  // (2단계-6). When the content changes, what it was is kept as a "Before sync" version, at the
  // usual interval or, for content that is replaced rather than merged, always (5.1).
  applySyncedNote(content, { base, writtenBy = null, history = "interval" }) {
    const existing = this.getStoredNote(content.id);
    const note = normalizeNote({ ...content, base }, {
      editorPreferences: this.state.editorPreferences,
      keepUnknownFields: true,
    });
    delete note.markdownStale;
    if (content.markdownStale === true) {
      note.markdownStale = true;
    }
    note.hash = base.hash;
    note.writtenBy = writtenBy;
    const contentChanged = Boolean(existing) && (
      existing.blocksJSON !== note.blocksJSON || existing.markdown !== note.markdown || existing.title !== note.title
    );
    if (contentChanged && history !== "none") {
      this.recordBeforeSync(existing.id, { always: history === "always" });
    }
    if (existing) {
      note.bounds = existing.bounds;
      note.alwaysOnTop = existing.alwaysOnTop;
      this.state.notes[this.state.notes.indexOf(existing)] = note;
    } else {
      this.state.notes.push(note);
      this.closedStickyNoteIds.add(note.id);
    }
    this.writeNote(note);
    if (!existing) {
      this.writeWindows();
    }
    this.refreshSortOrders();
    return { note, created: !existing, contentChanged };
  }

  applySyncedFolder(content, { base, writtenBy = null }) {
    const existing = this.getFolder(content.id);
    const folder = { ...normalizeFolder({ ...content, base }), collapsed: this.collapsedFolderIds.has(content.id) };
    folder.hash = base.hash;
    folder.writtenBy = writtenBy;
    if (existing) {
      this.state.folders[this.state.folders.indexOf(existing)] = folder;
    } else {
      this.state.folders.push(folder);
    }
    this.writeFolder(folder);
    this.state.folders = clearMissingFolderParents(this.state.folders).sort(compareByOrderKey);
    return { folder, created: !existing };
  }

  // The version this device's copy now stands on, once it is on Drive; the content stays.
  setNoteSyncBase(noteId, base) {
    const note = this.getStoredNote(noteId);
    if (note) {
      note.base = base;
      this.writeNote(note);
    }
    return note;
  }

  setFolderSyncBase(folderId, base) {
    const folder = this.getFolder(folderId);
    if (folder) {
      folder.base = base;
      this.writeFolder(folder);
    }
    return folder;
  }

  // Sets fields of a note as an edit of this device (undefined removes one): choosing between
  // versions (5.4), moving a note out of a deleted folder (6.3), placing a joining device's notes
  // after the ones on Drive (5.5). `history: "always"` keeps the content it replaces.
  updateSyncedNote(noteId, fields, { history = null } = {}) {
    const note = this.getStoredNote(noteId);
    if (!note) {
      return null;
    }
    if (history === "always") {
      this.recordBeforeSync(noteId, { always: true });
    }
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) {
        delete note[key];
      } else {
        note[key] = value;
      }
    }
    if (Object.hasOwn(fields, "blocksJSON") && !note.titleManuallyEdited) {
      note.title = deriveAutomaticTitleFromContent(note.blocksJSON, note.markdown);
    }
    this.writeNote(note);
    this.refreshSortOrders();
    return note;
  }

  // Takes a note out of the workspace for good because another device deleted it (6.1). Its
  // version history stays, so a restore from "Deleted on other devices" finds it again.
  removeSyncedNote(noteId) {
    const index = this.state.notes.findIndex((note) => note.id === noteId);
    if (index < 0) {
      return null;
    }
    const [note] = this.state.notes.splice(index, 1);
    this.closedStickyNoteIds.delete(noteId);
    this.bodies.delete(noteId);
    this.removeNoteFile(noteId);
    this.writeWindows();
    this.refreshSortOrders();
    return note;
  }

  // Puts a note back, as kept in local/recently-deleted, with its base (6.1 Restore).
  addSyncedNote(record) {
    const note = normalizeNote(record, { editorPreferences: this.state.editorPreferences, keepUnknownFields: true });
    if (this.getStoredNote(note.id)) {
      return this.getStoredNote(note.id);
    }
    this.state.notes.push(note);
    this.writeNote(note);
    this.writeWindows();
    this.refreshSortOrders();
    return note;
  }

  // Gives a note a new ID and no base (6.1: a note without a base whose ID Drive holds a
  // deletion record for). Its history and window go with it.
  renameNote(noteId, newId) {
    const note = this.getStoredNote(noteId);
    if (!note || this.getStoredNote(newId)) {
      return null;
    }
    this.removeNoteFile(noteId);
    note.id = newId;
    delete note.base;
    if (this.history[noteId]) {
      this.history[newId] = this.history[noteId];
      delete this.history[noteId];
      this.saveHistory();
    }
    if (this.closedStickyNoteIds.delete(noteId)) {
      this.closedStickyNoteIds.add(newId);
    }
    this.bodies.delete(noteId);
    this.writeNote(note);
    this.writeWindows();
    return note;
  }

  // Keeps a note's content as a "Before sync" version before a synced change replaces it (5.1):
  // after the usual interval since the last version, or `always` for content that is replaced
  // rather than merged.
  recordBeforeSync(noteId, { always = false } = {}) {
    const note = this.getNote(noteId);
    if (!note) {
      return null;
    }
    const latest = this.listNoteVersions(noteId)[0];
    if (!always && latest && Date.now() - latest.createdAt < NOTE_HISTORY_INTERVAL_MS) {
      return null;
    }
    return this.createNoteVersion(noteId, { ...note, source: "before-sync" });
  }

  // When synced changes leave no note outside the trash, a fresh one takes its place as when the
  // last note is moved to the trash here (11장). It is example content, so it is not uploaded.
  ensureActiveNote() {
    if (this.listNotes().length > 0) {
      return null;
    }
    const note = this.createTemplateSessionNote({}, Date.now());
    this.writeNote(note);
    this.writeWindows();
    return note;
  }

  // A backup taken in while sync is on only adds (6.5): a note already here with the same content
  // is skipped, one with other content or an ID Drive holds a deletion record for comes in under
  // a new ID ("<title> (imported)"), the rest comes in as it is. Nothing here is removed or
  // replaced. Folders missing here are added.
  importBackupAdditively(value, { isDeletedNoteId = () => false, automaticBackupPath, appVersion } = {}) {
    const normalizedBackup = normalizeBackup(value);
    if (typeof automaticBackupPath === "string" && automaticBackupPath) {
      writeJsonFile(automaticBackupPath, this.createBackup({ appVersion }));
    }
    const editorPreferences = this.state.editorPreferences;
    for (const source of normalizedBackup.data.folders) {
      if (!this.getFolder(source.id)) {
        const folder = {
          ...normalizeFolder(source),
          parentId: null,
          order: keyBetween(maxOrderKey(this.state.folders), null),
          collapsed: false,
        };
        this.state.folders.push(folder);
        this.writeFolder(folder);
      }
    }
    let added = 0;
    let skipped = 0;
    const ordered = [...normalizedBackup.data.notes].sort(sortNotesByOrder);
    for (const source of ordered) {
      const incoming = this.externalizeContent(source);
      incoming.blocksJSON = withDeterministicBlockIds(incoming.id, incoming.blocksJSON);
      const existing = this.getStoredNote(incoming.id);
      let id = incoming.id;
      let title = incoming.title;
      let titleManuallyEdited = incoming.titleManuallyEdited;
      if (existing) {
        const same = existing.blocksJSON === incoming.blocksJSON && existing.title === incoming.title &&
          canonicalJson(existing.tags) === canonicalJson(incoming.tags) && existing.trashedAt === incoming.trashedAt;
        if (same) {
          skipped += 1;
          continue;
        }
        id = randomUUID();
        title = `${incoming.title} (imported)`;
        titleManuallyEdited = true;
      } else if (isDeletedNoteId(incoming.id)) {
        id = randomUUID();
      }
      const note = normalizeNote({
        ...incoming,
        id,
        title,
        titleManuallyEdited,
        blocksJSON: incoming.blocksJSON,
        order: incoming.trashedAt ? keyBetween(maxOrderKey(this.state.notes), null) : this.nextNoteOrderKey(),
        alwaysOnTop: false,
      }, { editorPreferences });
      this.state.notes.push(note);
      this.closedStickyNoteIds.add(note.id);
      this.writeNote(note);
      added += 1;
    }
    clearMissingFolderIds(this.state.notes, this.state.folders);
    this.state.folders.sort(compareByOrderKey);
    this.refreshSortOrders();
    this.writeWindows();
    return { ...this.inspectBackup(normalizedBackup), added, skipped };
  }

  getGeneration() {
    return this.generation;
  }

  getLoadIssues() {
    return this.loadIssues.map((issue) => ({ ...issue }));
  }

  // Moves an unreadable file aside so the next save cannot overwrite it, and
  // records it so the app can tell the user. A rename needs no free space,
  // unlike a copy, so it still works when a full disk caused the damage.
  backupCorruptedFile(filePath, backupPrefix, error) {
    if (!fs.existsSync(filePath)) {
      return;
    }

    const backupPath = path.join(
      this.directoryPath,
      `${backupPrefix}-${fileTimestamp()}.json`,
    );
    let preservedPath = backupPath;
    try {
      fs.renameSync(filePath, backupPath);
    } catch {
      try {
        fs.copyFileSync(filePath, backupPath);
      } catch {
        preservedPath = null;
      }
    }
    this.loadIssues.push({
      fileName: path.basename(filePath),
      backupPath: preservedPath,
      message: error?.message ?? String(error),
    });
  }
}

// notes.json as the release before the split read it: the notes, folders and settings,
// normalised and migrated from older versions. Throws when it holds no notes list.
function parseLegacyState(parsed) {
  const parsedObject = parsed && typeof parsed === "object" ? parsed : {};
  const rawNotes = Array.isArray(parsed) ? parsed : parsedObject.notes;
  if (!Array.isArray(rawNotes)) {
    throw new Error("notes.json does not contain a notes list.");
  }
  const version = Number.isFinite(parsedObject.version)
    ? parsedObject.version
    : 1;
  const resetLegacyAlwaysOnTop = version < 3;
  const editorPreferences = normalizeEditorPreferences(
    migrateLegacyEditorPreferences(parsedObject.editorPreferences, version),
  );
  const folders = normalizeFolders(parsedObject.folders);
  const notes = clearMissingFolderIds(
    backfillMissingSortOrders(
      rawNotes.map((note) =>
        normalizeNote(note, { resetLegacyAlwaysOnTop, editorPreferences }),
      ),
    ),
    folders,
  );
  const state = {
    appTheme: normalizeAppTheme(
      Array.isArray(parsed)
        ? inferLegacyAppTheme(rawNotes)
        : parsedObject.appTheme ?? inferLegacyAppTheme(rawNotes),
    ),
    layoutMode: normalizeLayoutMode(parsedObject.layoutMode),
    tabsWindow: normalizeTabsWindow(parsedObject.tabsWindow),
    editorPreferences,
    notes,
    folders,
  };
  // Before the tabs window had its own record, pinning it pinned the note it showed, and at
  // launch it opened on the first listed note (getMainTabsNote in main.cjs). That note's pin
  // becomes the tabs window's, and the note keeps it for its own sticky window.
  if (parsedObject.tabsWindow === undefined && state.layoutMode === "tabs") {
    const firstNote = notes.filter((note) => !isTrashedNote(note)).sort(sortNotesByOrder)[0];
    state.tabsWindow = { ...state.tabsWindow, alwaysOnTop: firstNote?.alwaysOnTop === true };
  }
  return {
    state,
    unreadableNotes: notes.filter((note, index) => note.unreadableBlocksJSON && !rawNotes[index]?.unreadableBlocksJSON),
  };
}

// Notes and folders as they enter the workspace: in display order (notes by sortOrder, folders
// by list position), each with an order key from its place, and every block with an ID.
function prepareForWorkspace(notes, folders) {
  const orderedNotes = [...notes].sort(sortNotesByOrder);
  const noteKeys = keysBetween(null, null, orderedNotes.length);
  const preparedNotes = orderedNotes.map((note, index) => ({
    ...note,
    order: noteKeys[index],
    blocksJSON: withDeterministicBlockIds(note.id, note.blocksJSON),
  }));
  const folderKeys = keysBetween(null, null, folders.length);
  const preparedFolders = clearMissingFolderParents(folders.map((folder, index) => ({
    ...normalizeFolder(folder),
    order: folderKeys[index],
    collapsed: folder.collapsed === true,
  })));
  clearMissingFolderIds(preparedNotes, preparedFolders);
  return { notes: preparedNotes, folders: preparedFolders };
}

function windowStatesFromNotes(notes) {
  return new Map(notes.map((note) => [note.id, { bounds: note.bounds, alwaysOnTop: note.alwaysOnTop }]));
}

function applyWindowState(note, windowState) {
  note.bounds = normalizeBounds(windowState?.bounds, { width: 960, height: 720 });
  note.alwaysOnTop = windowState?.alwaysOnTop === true;
}

function publicFolder(folder) {
  return {
    id: folder.id,
    name: folder.name,
    collapsed: folder.collapsed === true,
    ...(folder.aiExcluded === true ? { aiExcluded: true } : {}),
  };
}

function templateBlocksJSON(noteId) {
  return JSON.stringify(assignBlockIds(noteId, NOTE_PANE_TEMPLATE_BLOCKS));
}

// `blocksJSON` with an ID on each block that has none (4장 1단계-5); unchanged when every block
// has one or it does not parse.
function withDeterministicBlockIds(noteId, blocksJSON) {
  const blocks = parseBlocksJSON(blocksJSON);
  if (!blocks) {
    return blocksJSON;
  }
  const withIds = assignBlockIds(noteId, blocks);
  return JSON.stringify(withIds) === JSON.stringify(blocks) ? blocksJSON : JSON.stringify(withIds);
}

// Notes and folders by order key, then creation and ID, so equal keys still sort the same way.
function compareByOrderKey(a, b) {
  return (
    compareOrderKeys(a.order ?? "", b.order ?? "") ||
    (a.createdAt ?? 0) - (b.createdAt ?? 0) ||
    compareOrderKeys(a.id, b.id)
  );
}

function maxOrderKey(items) {
  return items.reduce((maximum, item) =>
    item.order && (maximum === null || item.order > maximum) ? item.order : maximum, null);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value !== "";
}

function fileTimestamp() {
  return new Date().toISOString().replaceAll(":", "-");
}

function listFilesStartingWith(directory, prefix) {
  try {
    return fs.readdirSync(directory).filter((fileName) => fileName.startsWith(prefix) && fileName.endsWith(".json")).sort();
  } catch {
    return [];
  }
}

function normalizeBackup(value) {
  const source = value && typeof value === "object" && !Array.isArray(value)
    ? value
    : null;
  if (!source || source.format !== NOTE_PANE_BACKUP_FORMAT) {
    throw new Error("This is not a NotePane backup file.");
  }
  if (source.version !== NOTE_PANE_BACKUP_VERSION) {
    throw new Error(
      source.version > NOTE_PANE_BACKUP_VERSION
        ? "This backup was created by a newer version of NotePane."
        : "This NotePane backup version is not supported.",
    );
  }

  const data = source.data && typeof source.data === "object" && !Array.isArray(source.data)
    ? source.data
    : null;
  if (!data || !Array.isArray(data.notes)) {
    throw new Error("The NotePane backup does not contain valid note data.");
  }

  const noteIds = new Set();
  for (const note of data.notes) {
    if (!note || typeof note !== "object" || Array.isArray(note)) {
      throw new Error("The NotePane backup contains an invalid note.");
    }
    if (typeof note.id !== "string" || !note.id.trim() || noteIds.has(note.id)) {
      throw new Error("The NotePane backup contains invalid or duplicate note IDs.");
    }
    if (note.blocksJSON !== null && note.blocksJSON !== undefined) {
      if (normalizeBlocksJSON(note.blocksJSON) === null) {
        throw new Error(`The note \"${normalizeTitle(note.title)}\" has invalid editor data.`);
      }
    }
    noteIds.add(note.id);
  }

  const editorPreferences = normalizeEditorPreferences(
    renameLegacyShortcutPreferences(data.editorPreferences),
  );
  const folders = normalizeFolders(data.folders);
  const notes = clearMissingFolderIds(
    backfillMissingSortOrders(
      data.notes.map((note) => normalizeNote(note, { editorPreferences })),
    ),
    folders,
  );
  if (!notes.some((note) => !isTrashedNote(note))) {
    throw new Error("The NotePane backup must contain at least one active note.");
  }

  return {
    format: NOTE_PANE_BACKUP_FORMAT,
    version: NOTE_PANE_BACKUP_VERSION,
    exportedAt: normalizeBackupExportedAt(source.exportedAt),
    app: {
      name: "NotePane",
      version:
        typeof source.app?.version === "string" ? source.app.version : null,
    },
    data: {
      appTheme: normalizeAppTheme(data.appTheme),
      layoutMode: normalizeLayoutMode(data.layoutMode),
      tabsWindow: normalizeTabsWindow(data.tabsWindow),
      editorPreferences,
      notes,
      folders,
    },
  };
}

function normalizeBackupExportedAt(value) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    throw new Error("The NotePane backup has an invalid export date.");
  }
  return new Date(value).toISOString();
}

function hasInlineAsset(record) {
  return hasBase64DataUrl(record?.blocksJSON) || hasBase64DataUrl(record?.markdown);
}

// A note with every field this version knows checked. notes.json and backups keep only those, as
// they always did (an older version's retired fields go). A note file (`keepUnknownFields`) keeps
// the rest as they are: its sync fields, and fields a newer version wrote, so writing it back
// never drops them (8장).
function normalizeNote(value, options = {}) {
  const now = Date.now();
  const source = value && typeof value === "object" ? value : {};
  const resetLegacyAlwaysOnTop = Boolean(options.resetLegacyAlwaysOnTop);
  const editorPreferences = normalizeEditorPreferences(options.editorPreferences);
  const blocksJSON = normalizeBlocksJSON(source.blocksJSON);
  // Editor data that no longer parses is kept beside the note instead of being
  // dropped, so a later save cannot destroy the only copy of the content.
  const unreadableBlocksJSON =
    blocksJSON === null && typeof source.blocksJSON === "string" && source.blocksJSON.trim() !== ""
      ? source.blocksJSON
      : typeof source.unreadableBlocksJSON === "string"
        ? source.unreadableBlocksJSON
        : null;
  const markdown = typeof source.markdown === "string" ? source.markdown : "";
  const normalizedSourceTitle = normalizeTitle(source.title);
  const titleManuallyEdited = normalizeTitleManuallyEdited(
    source,
    normalizedSourceTitle,
  );
  const title = titleManuallyEdited
    ? normalizedSourceTitle
    : deriveAutomaticTitleFromContent(blocksJSON, markdown);

  const normalized = {
    id: typeof source.id === "string" && source.id ? source.id : randomUUID(),
    title,
    titleManuallyEdited,
    blocksJSON,
    ...(unreadableBlocksJSON ? { unreadableBlocksJSON } : {}),
    markdown,
    bounds: normalizeBounds(source.bounds, {
      width: 960,
      height: 720,
    }),
    theme: normalizeTheme(source.theme),
    alwaysOnTop: resetLegacyAlwaysOnTop
      ? false
      : typeof source.alwaysOnTop === "boolean"
        ? source.alwaysOnTop
        : false,
    seedDemoContent: typeof source.seedDemoContent === "boolean"
      ? source.seedDemoContent
      : false,
    editorFontFamily: normalizeEditorFontFamily(
      source.editorFontFamily,
      editorPreferences.editorFontFamily,
    ),
    folderId: typeof source.folderId === "string" && source.folderId ? source.folderId : null,
    tags: normalizeNoteTags(source.tags),
    trashedAt: normalizeTimestamp(source.trashedAt),
    sortOrder: normalizeSortOrder(source.sortOrder),
    order: isOrderKey(source.order) ? source.order : null,
    createdAt: Number.isFinite(source.createdAt) ? source.createdAt : now,
    updatedAt: Number.isFinite(source.updatedAt) ? source.updatedAt : now,
    ...(source.aiExcluded === true ? { aiExcluded: true } : {}),
  };
  if (!options.keepUnknownFields) {
    return normalized;
  }
  const unknown = {};
  for (const [key, fieldValue] of Object.entries(source)) {
    if (
      !Object.hasOwn(normalized, key) &&
      key !== "unreadableBlocksJSON" &&
      key !== "aiExcluded" &&
      fieldValue !== undefined
    ) {
      unknown[key] = fieldValue;
    }
  }
  return { ...unknown, ...normalized };
}

// A folder: its name, the folder it sits in (`parentId`, null at the top) and its order key, with
// fields this version does not know kept as they are. Collapsing is this device's, kept apart.
function normalizeFolder(value) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const { collapsed, ...rest } = source;
  return {
    ...rest,
    id: typeof source.id === "string" && source.id ? source.id : randomUUID(),
    name: normalizeFolderName(source.name, DEFAULT_FOLDER_NAME),
    parentId: typeof source.parentId === "string" && source.parentId ? source.parentId : null,
    order: isOrderKey(source.order) ? source.order : null,
  };
}

// A folder inside a folder that no longer exists moves to the top, and so does the folder with
// the smallest ID in a loop of folders inside each other (6.3), so every device ends up alike.
function clearMissingFolderParents(folders) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  for (const folder of folders) {
    if (folder.parentId && !byId.has(folder.parentId)) {
      folder.parentId = null;
    }
  }
  for (const folder of folders) {
    const chain = [];
    let current = folder;
    while (current?.parentId && !chain.includes(current)) {
      chain.push(current);
      current = byId.get(current.parentId);
    }
    if (current && chain.includes(current)) {
      const loop = chain.slice(chain.indexOf(current));
      loop.sort((a, b) => compareOrderKeys(a.id, b.id))[0].parentId = null;
    }
  }
  return folders;
}

// Folders in display order. An entry that is not an object is dropped, and so is
// a second folder with an id already used, which no note could tell apart.
function normalizeFolders(value) {
  const folders = [];
  const folderIds = new Set();
  for (const source of Array.isArray(value) ? value : []) {
    if (!source || typeof source !== "object" || Array.isArray(source)) {
      continue;
    }
    const id = typeof source.id === "string" && source.id ? source.id : randomUUID();
    if (folderIds.has(id)) {
      continue;
    }
    folderIds.add(id);
    folders.push({
      ...normalizeFolder({ ...source, id }),
      collapsed: source.collapsed === true,
    });
  }
  return folders;
}

// Trimmed and cut to MAX_FOLDER_NAME_LENGTH characters; a blank name takes the fallback.
function normalizeFolderName(value, fallback) {
  const name = typeof value === "string" ? value.trim() : "";
  return name ? [...name].slice(0, MAX_FOLDER_NAME_LENGTH).join("").trim() : fallback;
}

// A note that names a folder no longer listed would sit in no section of the
// sidebar, so it is treated as ungrouped.
function clearMissingFolderIds(notes, folders) {
  const folderIds = new Set(folders.map((folder) => folder.id));
  for (const note of notes) {
    if (note.folderId && !folderIds.has(note.folderId)) {
      note.folderId = null;
    }
  }
  return notes;
}

// Twin of normalizeTag in src/model/tags.js: trimmed, without leading "#",
// lower-cased, inner whitespace as "-". A tag outside 1..MAX_TAG_LENGTH
// characters is dropped rather than cut.
function normalizeNoteTag(value) {
  const tag = String(value ?? "")
    .normalize("NFC")
    .trim()
    .replace(/^#+/, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-");
  const length = [...tag].length;
  return length >= 1 && length <= MAX_TAG_LENGTH ? tag : "";
}

// Twin of normalizeTags in src/model/tags.js: unique valid tags in the order
// they were added, at most MAX_TAGS_PER_NOTE.
function normalizeNoteTags(values) {
  const tags = [];
  for (const value of Array.isArray(values) ? values : []) {
    const tag = normalizeNoteTag(value);
    if (tag && !tags.includes(tag)) {
      tags.push(tag);
      if (tags.length === MAX_TAGS_PER_NOTE) {
        break;
      }
    }
  }
  return tags;
}

function sortNotesByOrder(a, b) {
  return (
    (a.sortOrder ?? Number.POSITIVE_INFINITY) -
      (b.sortOrder ?? Number.POSITIVE_INFINITY) ||
    (a.createdAt ?? 0) - (b.createdAt ?? 0)
  );
}

function backfillMissingSortOrders(notes) {
  const usedOrders = new Set(
    notes
      .map((note) => note.sortOrder)
      .filter((sortOrder) => Number.isFinite(sortOrder) && sortOrder > 0),
  );
  let nextSortOrder = notes.reduce(
    (maximum, note) =>
      Math.max(maximum, Number.isFinite(note.sortOrder) ? note.sortOrder : 0),
    0,
  ) + 1;

  for (const note of [...notes].sort(sortNotesByCreatedAt)) {
    if (Number.isFinite(note.sortOrder) && note.sortOrder > 0) {
      continue;
    }

    while (usedOrders.has(nextSortOrder)) {
      nextSortOrder += 1;
    }
    note.sortOrder = nextSortOrder;
    usedOrders.add(nextSortOrder);
    nextSortOrder += 1;
  }

  return notes;
}

function sortNotesByCreatedAt(a, b) {
  return (a.createdAt ?? 0) - (b.createdAt ?? 0);
}

function normalizeOrderedNoteIds(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter((noteId) => typeof noteId === "string" && noteId);
}

function normalizeSortOrder(value) {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) && numericValue > 0
    ? numericValue
    : null;
}

function isTrashedNote(note) {
  return Number.isFinite(note?.trashedAt) && note.trashedAt > 0;
}

function normalizeTimestamp(value) {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) && numericValue > 0
    ? numericValue
    : null;
}

function normalizeTitle(value, fallback = DEFAULT_NOTE_TITLE) {
  if (typeof value !== "string") {
    return fallback;
  }

  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 80) : fallback;
}

function normalizeTitleManuallyEdited(source, normalizedTitle) {
  if (typeof source.titleManuallyEdited === "boolean") {
    return source.titleManuallyEdited;
  }

  return normalizedTitle !== DEFAULT_NOTE_TITLE;
}

function deriveAutomaticTitleFromContent(blocksJSON, markdown) {
  const blocks = parseBlocksJSON(blocksJSON);
  const titleFromBlocks = normalizeAutomaticTitleText(
    extractFirstPlainTextFromBlocks(blocks),
  );
  if (titleFromBlocks !== DEFAULT_NOTE_TITLE) {
    return titleFromBlocks;
  }

  return normalizeAutomaticTitleText(extractFirstMarkdownLine(markdown));
}

function normalizeAutomaticTitleText(value) {
  if (typeof value !== "string") {
    return DEFAULT_NOTE_TITLE;
  }

  const normalizedText = value.replace(/\s+/g, " ").trim();
  return normalizedText
    ? normalizedText.slice(0, AUTO_NOTE_TITLE_MAX_LENGTH)
    : DEFAULT_NOTE_TITLE;
}

const NOTE_VERSION_SOURCES = new Set(["auto", "manual", "restore", "before-sync"]);

// A note's versions, newest first, cut to MAX_NOTE_HISTORY of this device's own and
// MAX_BEFORE_SYNC_HISTORY "Before sync" ones.
function trimHistory(versions) {
  let beforeSync = 0;
  let own = 0;
  return versions.filter((version) => (version?.source === "before-sync"
    ? (beforeSync += 1) <= MAX_BEFORE_SYNC_HISTORY
    : (own += 1) <= MAX_NOTE_HISTORY));
}

// The hash of a note's blocks alone (5.3-1): what an editor took in, echoed back when it saves.
function noteBodyHash(blocksJSON) {
  return createHash("sha256").update(canonicalJson(parseBlocksJSON(blocksJSON) ?? [])).digest("hex");
}

function parseBlocksJSON(value) {
  if (typeof value !== "string" || value.trim() === "") {
    return null;
  }

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function extractFirstPlainTextFromBlocks(blocks) {
  if (!Array.isArray(blocks)) {
    return "";
  }

  for (const block of blocks) {
    const contentText = extractPlainText(block?.content);
    if (contentText.trim()) {
      return contentText;
    }

    const childText = extractFirstPlainTextFromBlocks(block?.children);
    if (childText.trim()) {
      return childText;
    }
  }

  return "";
}

function extractPlainText(value) {
  if (typeof value === "string") {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map(extractPlainText).join("");
  }

  if (!value || typeof value !== "object") {
    return "";
  }

  if (typeof value.text === "string") {
    return value.text;
  }

  if (Array.isArray(value.rows)) {
    return value.rows
      .flatMap((row) => Array.isArray(row?.cells) ? row.cells : [])
      .map(extractPlainText)
      .find((text) => text.trim()) ?? "";
  }

  return extractPlainText(value.content);
}

function extractFirstMarkdownLine(markdown) {
  if (typeof markdown !== "string") {
    return "";
  }

  const line = markdown
    .split(/\r?\n/)
    .find((candidate) => stripMarkdownTitleSyntax(candidate).trim());

  return line ? stripMarkdownTitleSyntax(line) : "";
}

function stripMarkdownTitleSyntax(value) {
  return String(value)
    .replace(/^#{1,6}\s+/, "")
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+\.\s+/, "")
    .replace(/^\[[ xX]\]\s+/, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`~]/g, "");
}

function migrateLegacyEditorPreferences(value, version = 1) {
  const source = renameLegacyShortcutPreferences(value);
  const keyboardShortcuts = source.keyboardShortcuts;
  if (!keyboardShortcuts || typeof keyboardShortcuts !== "object") {
    return source;
  }

  const nextKeyboardShortcuts = { ...keyboardShortcuts };
  const parsedToggleSidebar = parseKeyboardShortcut(
    keyboardShortcuts.toggleSidebar,
  );
  if (
    version < 8 &&
    parsedToggleSidebar &&
    formatKeyboardShortcutValue(parsedToggleSidebar) ===
      LEGACY_DEFAULT_TOGGLE_SIDEBAR_SHORTCUT
  ) {
    nextKeyboardShortcuts.toggleSidebar =
      DEFAULT_KEYBOARD_SHORTCUTS.toggleSidebar;
  }

  if (
    version < 10 &&
    normalizeKeyboardShortcut(keyboardShortcuts.moveTabLeft) ===
      LEGACY_DEFAULT_MOVE_TAB_LEFT_SHORTCUT
  ) {
    nextKeyboardShortcuts.moveTabLeft =
      DEFAULT_KEYBOARD_SHORTCUTS.moveTabLeft;
  }

  if (
    version < 10 &&
    normalizeKeyboardShortcut(keyboardShortcuts.moveTabRight) ===
      LEGACY_DEFAULT_MOVE_TAB_RIGHT_SHORTCUT
  ) {
    nextKeyboardShortcuts.moveTabRight =
      DEFAULT_KEYBOARD_SHORTCUTS.moveTabRight;
  }

  if (
    version < 11 &&
    normalizeKeyboardShortcut(keyboardShortcuts.toggleLayoutMode) ===
      LEGACY_DEFAULT_TOGGLE_LAYOUT_MODE_SHORTCUT
  ) {
    nextKeyboardShortcuts.toggleLayoutMode =
      DEFAULT_KEYBOARD_SHORTCUTS.toggleLayoutMode;
  }

  return {
    ...source,
    keyboardShortcuts: nextKeyboardShortcuts,
  };
}

// Applies RENAMED_KEYBOARD_SHORTCUT_COMMANDS to stored preferences, from notes.json or from a backup
// an older version exported.
function renameLegacyShortcutPreferences(value) {
  const source = value && typeof value === "object" ? value : {};
  return {
    ...source,
    keyboardShortcuts: renameLegacyShortcutCommands(source.keyboardShortcuts),
    keyboardShortcutEnabled: renameLegacyShortcutCommands(source.keyboardShortcutEnabled),
  };
}

function renameLegacyShortcutCommands(value) {
  if (!value || typeof value !== "object") {
    return value;
  }

  const renamed = { ...value };
  for (const [legacyId, commandId] of Object.entries(RENAMED_KEYBOARD_SHORTCUT_COMMANDS)) {
    if (Object.hasOwn(renamed, legacyId)) {
      if (!Object.hasOwn(renamed, commandId)) {
        renamed[commandId] = renamed[legacyId];
      }
      delete renamed[legacyId];
    }
  }
  return renamed;
}

// Same rules as normalizeAppTheme in src/model/preferences.js (tests/unit/themes.test.cjs checks
// that they agree). `mode` is always the theme's scheme, so an older build still reads a
// sensible light or dark value.
function normalizeAppTheme(value, fallback = DEFAULT_APP_THEME) {
  const themeId =
    resolveAppThemeId(value) ??
    resolveAppThemeId(fallback) ??
    DEFAULT_APP_THEME.themeId;

  return {
    themeId,
    mode: THEMES.find((theme) => theme.id === themeId).scheme,
  };
}

// A known theme id wins. Otherwise a legacy mode, or the mode stored beside an unknown id
// (for example after a downgrade), picks the matching NotePane theme.
function resolveAppThemeId(value) {
  const source = value && typeof value === "object" ? value : {};
  if (THEMES.some((theme) => theme.id === source.themeId)) {
    return source.themeId;
  }
  if (source.mode === "dark") {
    return "notepane-dark";
  }
  if (source.mode === "light") {
    return "notepane-light";
  }
  return null;
}

function inferLegacyAppTheme(rawNotes) {
  const legacyTheme = rawNotes
    .map((note) => note?.theme)
    .find((theme) => theme?.mode === "dark" || theme?.mode === "light");

  return normalizeAppTheme(legacyTheme);
}

function normalizeLayoutMode(value, fallback = DEFAULT_LAYOUT_MODE) {
  if (value === "sticky" || value === "tabs") {
    return value;
  }

  return fallback === "sticky" ? "sticky" : "tabs";
}

function normalizeTabsWindow(value) {
  const source = value && typeof value === "object" ? value : {};
  return {
    alwaysOnTop: source.alwaysOnTop === true,
    bounds: source.bounds && typeof source.bounds === "object"
      ? normalizeBounds(source.bounds, { width: 960, height: 720 })
      : null,
  };
}

function isSameBounds(first, second) {
  return Boolean(first && second) &&
    first.x === second.x &&
    first.y === second.y &&
    first.width === second.width &&
    first.height === second.height;
}

function normalizeEditorPreferences(
  value,
  fallback = DEFAULT_EDITOR_PREFERENCES,
) {
  const source = value && typeof value === "object" ? value : {};
  const fallbackSource = fallback && typeof fallback === "object"
    ? fallback
    : DEFAULT_EDITOR_PREFERENCES;

  return {
    editorFontFamily: normalizeEditorFontFamily(
      source.editorFontFamily,
      fallbackSource.editorFontFamily,
    ),
    appFontFamily: normalizeAppFontFamily(
      source.appFontFamily,
      fallbackSource.appFontFamily,
    ),
    appZoom: normalizeAppZoom(source.appZoom, fallbackSource.appZoom),
    showTableOfContents:
      typeof source.showTableOfContents === "boolean"
        ? source.showTableOfContents
        : Boolean(fallbackSource.showTableOfContents),
    // On unless turned off; a stored file from before the setting has none.
    smoothCaret:
      typeof source.smoothCaret === "boolean"
        ? source.smoothCaret
        : fallbackSource.smoothCaret !== false,
    // On unless turned off, like smoothCaret.
    launchIntro:
      typeof source.launchIntro === "boolean"
        ? source.launchIntro
        : fallbackSource.launchIntro !== false,
    // Off unless turned on: a newer release is offered and downloads only when asked.
    autoDownloadUpdates:
      typeof source.autoDownloadUpdates === "boolean"
        ? source.autoDownloadUpdates
        : fallbackSource.autoDownloadUpdates === true,
    ...normalizeKeyboardShortcutPreferences(source, fallbackSource),
    calloutDefaults: normalizeCalloutDefaults(
      source.calloutDefaults,
      fallbackSource.calloutDefaults,
    ),
    // A partial update without a look keeps the previous one.
    look: normalizeLook(source.look ?? fallbackSource.look),
  };
}

const CALLOUT_ICON_ASSET_PATTERN = /^notepane-asset:\/\/local\/[0-9a-f]{64}\.[a-z0-9]{1,5}$/;
const CALLOUT_BACKGROUND_COLORS = [
  "default", "gray", "brown", "red", "orange", "yellow", "green", "blue", "purple", "pink",
];

// The style a new callout starts with. Mirrors normalizeCalloutDefaults in src/model/preferences.js.
function normalizeCalloutDefaults(value, fallback = DEFAULT_CALLOUT_DEFAULTS) {
  const source = value && typeof value === "object" ? value : {};
  const fallbackSource = fallback && typeof fallback === "object"
    ? fallback
    : DEFAULT_CALLOUT_DEFAULTS;
  const pick = (key, isValid) =>
    [source[key], fallbackSource[key], DEFAULT_CALLOUT_DEFAULTS[key]].find(isValid);
  return {
    icon: pick("icon", isCalloutDefaultIcon),
    backgroundColor: pick("backgroundColor", (color) => CALLOUT_BACKGROUND_COLORS.includes(color)),
  };
}

// No icon (null), a stored image, or an emoji: short text without spaces or a URL scheme.
function isCalloutDefaultIcon(icon) {
  if (icon === null) {
    return true;
  }
  return typeof icon === "string" && (
    CALLOUT_ICON_ASSET_PATTERN.test(icon) ||
    (icon.length > 0 && icon.length <= 32 && !/[\s\u0000-\u001f]/.test(icon) &&
      !/^[a-z][a-z0-9+.-]*:/i.test(icon))
  );
}

function normalizeKeyboardShortcutPreferences(source, fallbackSource) {
  const keyboardShortcuts = normalizeKeyboardShortcuts(
    source.keyboardShortcuts,
    fallbackSource.keyboardShortcuts,
  );
  const keyboardShortcutEnabled = normalizeKeyboardShortcutEnabled(
    source.keyboardShortcutEnabled,
    fallbackSource.keyboardShortcutEnabled,
  );
  return {
    keyboardShortcuts,
    keyboardShortcutEnabled: disableShadowingDefaultShortcuts(
      source.keyboardShortcuts,
      source.keyboardShortcutEnabled,
      keyboardShortcuts,
      keyboardShortcutEnabled,
    ),
  };
}

// A command missing from the stored shortcuts (one added after they were
// saved) takes its default keys. When the user already bound those keys to
// another enabled command, the user's binding wins and the new command starts
// disabled. Mirrors `disableShadowingDefaultShortcuts` in
// `src/model/keyboardShortcuts.js`.
function disableShadowingDefaultShortcuts(
  storedShortcuts,
  storedEnabled,
  keyboardShortcuts,
  keyboardShortcutEnabled,
) {
  if (!storedShortcuts || typeof storedShortcuts !== "object") {
    return keyboardShortcutEnabled;
  }
  const explicitEnabled =
    storedEnabled && typeof storedEnabled === "object" ? storedEnabled : {};
  const isStored = (commandId) =>
    Boolean(parseKeyboardShortcut(storedShortcuts[commandId]));
  const userKeys = new Set(
    KEYBOARD_SHORTCUT_COMMAND_IDS
      .filter((commandId) =>
        isStored(commandId) && keyboardShortcutEnabled[commandId] !== false)
      .map((commandId) => keyboardShortcuts[commandId]),
  );
  const nextEnabled = { ...keyboardShortcutEnabled };
  for (const commandId of KEYBOARD_SHORTCUT_COMMAND_IDS) {
    if (
      !isStored(commandId) &&
      typeof explicitEnabled[commandId] !== "boolean" &&
      userKeys.has(keyboardShortcuts[commandId])
    ) {
      nextEnabled[commandId] = false;
    }
  }
  return nextEnabled;
}

function normalizeKeyboardShortcuts(
  value,
  fallback = DEFAULT_KEYBOARD_SHORTCUTS,
) {
  const source = value && typeof value === "object" ? value : {};
  const fallbackSource = fallback && typeof fallback === "object"
    ? fallback
    : DEFAULT_KEYBOARD_SHORTCUTS;
  const normalizedShortcuts = {};

  for (const commandId of KEYBOARD_SHORTCUT_COMMAND_IDS) {
    normalizedShortcuts[commandId] = normalizeKeyboardShortcut(
      source[commandId],
      fallbackSource[commandId] ?? DEFAULT_KEYBOARD_SHORTCUTS[commandId],
    );
  }

  return normalizedShortcuts;
}

function normalizeKeyboardShortcutEnabled(
  value,
  fallback = DEFAULT_KEYBOARD_SHORTCUT_ENABLED,
) {
  const source = value && typeof value === "object" ? value : {};
  const fallbackSource = fallback && typeof fallback === "object"
    ? fallback
    : DEFAULT_KEYBOARD_SHORTCUT_ENABLED;
  const normalizedEnabled = {};

  for (const commandId of KEYBOARD_SHORTCUT_TOGGLE_COMMAND_IDS) {
    normalizedEnabled[commandId] =
      typeof source[commandId] === "boolean"
        ? source[commandId]
        : fallbackSource[commandId] !== false;
  }

  return normalizedEnabled;
}

function normalizeKeyboardShortcut(value, fallback) {
  const parsedShortcut = parseKeyboardShortcut(value);
  if (parsedShortcut) {
    return formatKeyboardShortcutValue(parsedShortcut);
  }

  const parsedFallback = parseKeyboardShortcut(fallback);
  return parsedFallback
    ? formatKeyboardShortcutValue(parsedFallback)
    : DEFAULT_KEYBOARD_SHORTCUTS.focusEditor;
}

function parseKeyboardShortcut(value) {
  if (typeof value !== "string") {
    return null;
  }

  const tokens = value
    .split("+")
    .map((token) => token.trim())
    .filter(Boolean);
  if (tokens.length < 2) {
    return null;
  }

  const shortcut = {
    mod: false,
    alt: false,
    shift: false,
    key: "",
  };

  for (const token of tokens) {
    const normalizedToken = token.toLowerCase();
    if (
      normalizedToken === "mod" ||
      normalizedToken === "cmd" ||
      normalizedToken === "command" ||
      normalizedToken === "ctrl" ||
      normalizedToken === "control" ||
      normalizedToken === "commandorcontrol" ||
      normalizedToken === "cmdorctrl"
    ) {
      shortcut.mod = true;
      continue;
    }

    if (normalizedToken === "alt" || normalizedToken === "option") {
      shortcut.alt = true;
      continue;
    }

    if (normalizedToken === "shift") {
      shortcut.shift = true;
      continue;
    }

    if (shortcut.key) {
      return null;
    }

    shortcut.key = normalizeKeyboardShortcutKey(token);
    if (!shortcut.key) {
      return null;
    }
  }

  return shortcut.mod && shortcut.key ? shortcut : null;
}

function normalizeKeyboardShortcutKey(value) {
  const token = String(value ?? "").trim();
  const normalizedToken = token.toLowerCase();
  const namedKeys = {
    arrowleft: "ArrowLeft",
    left: "ArrowLeft",
    arrowright: "ArrowRight",
    right: "ArrowRight",
    arrowup: "ArrowUp",
    up: "ArrowUp",
    arrowdown: "ArrowDown",
    down: "ArrowDown",
    enter: "Enter",
    return: "Enter",
    escape: "Escape",
    esc: "Escape",
    comma: ",",
    period: ".",
    dot: ".",
    slash: "/",
    backslash: "\\",
    backquote: "`",
    braceleft: "[",
    "{": "[",
    bracketleft: "[",
    leftbracket: "[",
    braceright: "]",
    "}": "]",
    bracketright: "]",
    rightbracket: "]",
    equal: "=",
    plus: "=",
    minus: "-",
    space: "Space",
  };

  if (namedKeys[normalizedToken]) {
    return namedKeys[normalizedToken];
  }

  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(token)) {
    return token.toUpperCase();
  }

  if (/^[a-z]$/i.test(token)) {
    return token.toUpperCase();
  }

  if (/^[0-9]$/.test(token)) {
    return token;
  }

  if (token.length === 1 && ",./;'[]\\=`-".includes(token)) {
    return token;
  }

  return null;
}

function formatKeyboardShortcutValue(shortcut) {
  return [
    shortcut.mod ? "Mod" : "",
    shortcut.alt ? "Alt" : "",
    shortcut.shift ? "Shift" : "",
    shortcut.key,
  ].filter(Boolean).join("+");
}

function normalizeTheme(value, fallback = DEFAULT_NOTE_THEME) {
  const source = value && typeof value === "object" ? value : {};
  const fallbackTheme = fallback && typeof fallback === "object"
    ? fallback
    : DEFAULT_NOTE_THEME;
  const migratedTabTextColor =
    normalizeHexColor(source.textColor, null) &&
    source.textColor.toLowerCase() !== "#211b0c"
      ? source.textColor.toLowerCase()
      : fallbackTheme.tabTextColor ?? DEFAULT_NOTE_THEME.tabTextColor;

  return {
    // "No color" sends an explicit null, which clears the colour; a missing value keeps the
    // previous one.
    tabTextColor: source.tabTextColor === null
      ? null
      : normalizeHexColor(source.tabTextColor, migratedTabTextColor),
    tabTextOpacity: normalizeOpacity(
      source.tabTextOpacity,
      fallbackTheme.tabTextOpacity,
    ),
  };
}

function normalizeHexColor(value, fallback) {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value)
    ? value.toLowerCase()
    : fallback;
}

function normalizeOpacity(value, fallback = DEFAULT_NOTE_THEME.tabTextOpacity) {
  const hasExplicitValue =
    typeof value === "number" ||
    (typeof value === "string" && value.trim() !== "");
  const numericValue = hasExplicitValue ? Number(value) : NaN;
  if (Number.isFinite(numericValue)) {
    return clamp(numericValue, 0, 1);
  }

  const hasFallbackValue =
    typeof fallback === "number" ||
    (typeof fallback === "string" && fallback.trim() !== "");
  const fallbackValue = hasFallbackValue ? Number(fallback) : NaN;
  return Number.isFinite(fallbackValue)
    ? clamp(fallbackValue, 0, 1)
    : DEFAULT_NOTE_THEME.tabTextOpacity;
}

// Snaps to the nearest zoom step. Mirrors `normalizeAppZoom` in src/model/preferences.js.
function normalizeAppZoom(value, fallback = DEFAULT_APP_ZOOM) {
  const numericValue = Number(value);
  const fallbackValue = Number(fallback);
  const resolvedValue = Number.isFinite(numericValue)
    ? numericValue
    : Number.isFinite(fallbackValue)
      ? fallbackValue
      : DEFAULT_APP_ZOOM;

  return APP_ZOOM_LEVELS.reduce((nearest, level) =>
    Math.abs(level - resolvedValue) < Math.abs(nearest - resolvedValue) ? level : nearest);
}

// The zoom one step in `direction` (1 or -1), held at the smallest and largest steps. Mirrors
// `stepAppZoom` in src/model/preferences.js.
function stepAppZoom(zoom, direction) {
  const index = APP_ZOOM_LEVELS.indexOf(normalizeAppZoom(zoom));
  return APP_ZOOM_LEVELS[Math.min(Math.max(index + direction, 0), APP_ZOOM_LEVELS.length - 1)];
}

function normalizeEditorFontFamily(value, fallback = DEFAULT_EDITOR_FONT_FAMILY) {
  const normalizedValue = normalizeEditorFontFamilyValue(value);
  if (isAllowedEditorFontFamily(normalizedValue)) {
    return normalizedValue;
  }

  const normalizedFallback = normalizeEditorFontFamilyValue(fallback);
  return isAllowedEditorFontFamily(normalizedFallback)
    ? normalizedFallback
    : DEFAULT_EDITOR_FONT_FAMILY;
}

function normalizeAppFontFamily(value, fallback = DEFAULT_APP_FONT_FAMILY) {
  const normalizedValue = normalizeEditorFontFamilyValue(value);
  if (isAllowedEditorFontFamily(normalizedValue)) {
    return normalizedValue;
  }

  const normalizedFallback = normalizeEditorFontFamilyValue(fallback);
  return isAllowedEditorFontFamily(normalizedFallback)
    ? normalizedFallback
    : DEFAULT_APP_FONT_FAMILY;
}

function normalizeEditorFontFamilyValue(value) {
  if (typeof value !== "string") {
    return "";
  }

  const trimmedValue = value.replace(/\s+/g, " ").trim();
  if (trimmedValue.toLowerCase().startsWith(LOCAL_FONT_VALUE_PREFIX)) {
    const family = trimmedValue
      .slice(LOCAL_FONT_VALUE_PREFIX.length)
      .replace(/["\\]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);
    return family ? `${LOCAL_FONT_VALUE_PREFIX}${family}` : "";
  }

  return trimmedValue.toLowerCase();
}

function isAllowedEditorFontFamily(value) {
  return (
    EDITOR_FONT_FAMILIES.has(value) ||
    (
      typeof value === "string" &&
      value.startsWith(LOCAL_FONT_VALUE_PREFIX) &&
      value.length > LOCAL_FONT_VALUE_PREFIX.length
    )
  );
}

function normalizeBlocksJSON(value) {
  if (typeof value !== "string" || value.trim() === "") {
    return null;
  }

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) && parsed.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function normalizeBounds(value, fallback) {
  const source = value && typeof value === "object" ? value : {};
  return {
    x: Number.isFinite(source.x) ? source.x : fallback.x,
    y: Number.isFinite(source.y) ? source.y : fallback.y,
    width: clamp(
      Number.isFinite(source.width) ? source.width : fallback.width,
      MIN_NOTE_BOUNDS_WIDTH,
      2400,
    ),
    height: clamp(
      Number.isFinite(source.height) ? source.height : fallback.height,
      MIN_NOTE_BOUNDS_HEIGHT,
      1800,
    ),
  };
}

function clamp(value, minimum, maximum) {
  return Math.min(Math.max(value, minimum), maximum);
}

// Twin of normalizeLook in src/model/look.js, with the same defaults, ranges and steps
// (tests/unit/look.test.cjs checks that they agree). The renderer bundles the built-in
// pictures; here only their ids are needed.
const LOOK_AREAS = ["sidebar", "header", "editor", "menus", "settings"];
const LOOK_BUILTIN_BACKGROUND_IDS = ["builtin:dawn"];
const LOOK_BACKGROUND_POSITIONS = [
  "left top",
  "center top",
  "right top",
  "left center",
  "center",
  "right center",
  "left bottom",
  "center bottom",
  "right bottom",
];
const LOOK_ASSET_URL_PATTERN = /^notepane-asset:\/\/local\/[0-9a-f]{64}\.[a-z0-9]{1,5}$/;
const LOOK_MAX_BACKGROUND_PICTURES = 12;
const DEFAULT_LOOK = Object.freeze({
  accentColor: null,
  corners: "default",
  fonts: Object.freeze({
    editorSize: 16,
    lineHeight: 1.5,
    letterSpacing: 0,
    blockSpacing: 0,
    textWidth: 820,
    headingFont: "same",
    headingWeight: 700,
    codeFont: "system",
    codeSize: 14,
    codeLigatures: true,
  }),
  background: Object.freeze({
    type: "none",
    color: "#dfe7f2",
    from: "#f7d9cf",
    to: "#c9d7f7",
    angle: 135,
    picture: "builtin:dawn",
    pictures: Object.freeze([]),
    fit: "cover",
    position: "center",
    blur: 0,
    brightness: 100,
    saturation: 100,
    tint: "#1b2a4a",
    tintAmount: 0,
    behindStickies: true,
    dimInDark: true,
  }),
  surfaces: Object.freeze({
    sidebar: Object.freeze({ fill: null, opacity: 72, blur: 16, border: "hairline" }),
    header: Object.freeze({ fill: null, opacity: 60, blur: 12, border: "hairline" }),
    editor: Object.freeze({ fill: null, opacity: 82, blur: 0, border: "none" }),
    menus: Object.freeze({ fill: null, opacity: 88, blur: 24, border: "hairline" }),
    settings: Object.freeze({ fill: null, opacity: 92, blur: 24, border: "hairline" }),
  }),
  readableText: true,
  tabs: Object.freeze({
    style: "outline",
    height: "regular",
    radius: 7,
    showNumbers: true,
    showShortcuts: true,
    colorStrength: 100,
    newTabColor: "none",
    barColor: null,
    activeFill: null,
    activeText: null,
    inactiveFill: null,
    inactiveText: null,
    fillOpacity: 100,
    border: "auto",
    borderColor: null,
    blur: 0,
  }),
  palette: Object.freeze({
    width: 720,
    maxHeight: 72,
    textSize: 14,
    position: "top",
  }),
});

const asLookObject = (value) =>
  (value && typeof value === "object" && !Array.isArray(value) ? value : {});

function normalizeLookNumber(value, fallback, min, max, step) {
  const numeric =
    typeof value === "number" || (typeof value === "string" && value.trim() !== "")
      ? Number(value)
      : NaN;
  if (!Number.isFinite(numeric)) {
    return fallback;
  }
  const snapped = min + Math.round((Math.min(Math.max(numeric, min), max) - min) / step) * step;
  return Math.min(Number(snapped.toFixed(2)), max);
}

function normalizeLookChoice(value, choices, fallback) {
  return choices.includes(value) ? value : fallback;
}

function normalizeLookBoolean(value, fallback) {
  return typeof value === "boolean" ? value : fallback;
}

function isLookAssetUrl(value) {
  return typeof value === "string" && LOOK_ASSET_URL_PATTERN.test(value);
}

// Mirrors normalizeFontChoice in src/model/look.js: a preset id, or a font family name that
// cannot break out of a CSS value.
const LOOK_HEADING_FONT_PRESETS = ["same", "serif", "display", "rounded"];
const LOOK_CODE_FONT_PRESETS = ["system", "menlo", "jetbrains", "courier"];
const LOOK_MAX_FONT_FAMILY_LENGTH = 120;
const LOOK_UNSAFE_FONT_FAMILY_PATTERN = /["'`;{}\\<>\u0000-\u001f\u007f]/;

function normalizeLookFontChoice(value, presets, fallback) {
  if (typeof value !== "string") {
    return fallback;
  }
  const name = value.trim();
  if (presets.includes(name)) {
    return name;
  }
  return name && name.length <= LOOK_MAX_FONT_FAMILY_LENGTH && !LOOK_UNSAFE_FONT_FAMILY_PATTERN.test(name)
    ? name
    : fallback;
}

function normalizeLook(value) {
  const source = asLookObject(value);
  const fonts = asLookObject(source.fonts);
  const background = asLookObject(source.background);
  const surfaces = asLookObject(source.surfaces);
  const tabs = asLookObject(source.tabs);
  const defaultFonts = DEFAULT_LOOK.fonts;
  const defaultBackground = DEFAULT_LOOK.background;
  const defaultTabs = DEFAULT_LOOK.tabs;
  const palette = asLookObject(source.palette);
  const defaultPalette = DEFAULT_LOOK.palette;
  const pictures = [
    ...new Set(Array.isArray(background.pictures) ? background.pictures.filter(isLookAssetUrl) : []),
  ].slice(0, LOOK_MAX_BACKGROUND_PICTURES);
  return {
    accentColor: normalizeHexColor(source.accentColor, null),
    corners: normalizeLookChoice(source.corners, ["sharp", "default", "round"], DEFAULT_LOOK.corners),
    fonts: {
      editorSize: normalizeLookNumber(fonts.editorSize, defaultFonts.editorSize, 12, 24, 1),
      lineHeight: normalizeLookNumber(fonts.lineHeight, defaultFonts.lineHeight, 1.2, 2.2, 0.05),
      letterSpacing: normalizeLookNumber(fonts.letterSpacing, defaultFonts.letterSpacing, -0.03, 0.08, 0.01),
      blockSpacing: normalizeLookNumber(fonts.blockSpacing, defaultFonts.blockSpacing, 0, 24, 1),
      textWidth: normalizeLookNumber(fonts.textWidth, defaultFonts.textWidth, 560, 1100, 20),
      headingFont: normalizeLookFontChoice(fonts.headingFont, LOOK_HEADING_FONT_PRESETS, defaultFonts.headingFont),
      headingWeight: normalizeLookChoice(Number(fonts.headingWeight), [600, 700, 800], defaultFonts.headingWeight),
      codeFont: normalizeLookFontChoice(fonts.codeFont, LOOK_CODE_FONT_PRESETS, defaultFonts.codeFont),
      codeSize: normalizeLookNumber(fonts.codeSize, defaultFonts.codeSize, 11, 20, 1),
      codeLigatures: normalizeLookBoolean(fonts.codeLigatures, defaultFonts.codeLigatures),
    },
    background: {
      type: normalizeLookChoice(background.type, ["none", "color", "gradient", "picture"], defaultBackground.type),
      color: normalizeHexColor(background.color, defaultBackground.color),
      from: normalizeHexColor(background.from, defaultBackground.from),
      to: normalizeHexColor(background.to, defaultBackground.to),
      angle: normalizeLookNumber(background.angle, defaultBackground.angle, 0, 360, 1),
      picture:
        LOOK_BUILTIN_BACKGROUND_IDS.includes(background.picture) || isLookAssetUrl(background.picture)
          ? background.picture
          : defaultBackground.picture,
      pictures,
      fit: normalizeLookChoice(background.fit, ["cover", "contain", "tile"], defaultBackground.fit),
      position: normalizeLookChoice(background.position, LOOK_BACKGROUND_POSITIONS, defaultBackground.position),
      blur: normalizeLookNumber(background.blur, defaultBackground.blur, 0, 64, 1),
      brightness: normalizeLookNumber(background.brightness, defaultBackground.brightness, 40, 160, 1),
      saturation: normalizeLookNumber(background.saturation, defaultBackground.saturation, 0, 200, 1),
      tint: normalizeHexColor(background.tint, defaultBackground.tint),
      tintAmount: normalizeLookNumber(background.tintAmount, defaultBackground.tintAmount, 0, 80, 1),
      behindStickies: normalizeLookBoolean(background.behindStickies, defaultBackground.behindStickies),
      dimInDark: normalizeLookBoolean(background.dimInDark, defaultBackground.dimInDark),
    },
    surfaces: Object.fromEntries(
      LOOK_AREAS.map((area) => {
        const surface = asLookObject(surfaces[area]);
        const fallback = DEFAULT_LOOK.surfaces[area];
        return [area, {
          fill: normalizeHexColor(surface.fill, null),
          opacity: normalizeLookNumber(surface.opacity, fallback.opacity, 0, 100, 1),
          blur: normalizeLookNumber(surface.blur, fallback.blur, 0, 40, 1),
          border: normalizeLookChoice(surface.border, ["none", "hairline", "strong"], fallback.border),
        }];
      }),
    ),
    readableText: normalizeLookBoolean(source.readableText, DEFAULT_LOOK.readableText),
    tabs: {
      style: normalizeLookChoice(tabs.style, ["plain", "outline", "filled"], defaultTabs.style),
      height: normalizeLookChoice(tabs.height, ["compact", "regular", "tall"], defaultTabs.height),
      radius: normalizeLookNumber(tabs.radius, defaultTabs.radius, 0, 14, 1),
      showNumbers: normalizeLookBoolean(tabs.showNumbers, defaultTabs.showNumbers),
      showShortcuts: normalizeLookBoolean(tabs.showShortcuts, defaultTabs.showShortcuts),
      colorStrength: normalizeLookNumber(tabs.colorStrength, defaultTabs.colorStrength, 20, 100, 1),
      newTabColor: normalizeLookChoice(tabs.newTabColor, ["none", "cycle"], defaultTabs.newTabColor),
      barColor: normalizeHexColor(tabs.barColor, null),
      activeFill: normalizeHexColor(tabs.activeFill, null),
      activeText: normalizeHexColor(tabs.activeText, null),
      inactiveFill: normalizeHexColor(tabs.inactiveFill, null),
      inactiveText: normalizeHexColor(tabs.inactiveText, null),
      fillOpacity: normalizeLookNumber(tabs.fillOpacity, defaultTabs.fillOpacity, 10, 100, 5),
      border: normalizeLookChoice(tabs.border, ["auto", "none", "subtle", "strong"], defaultTabs.border),
      borderColor: normalizeHexColor(tabs.borderColor, null),
      blur: normalizeLookNumber(tabs.blur, defaultTabs.blur, 0, 24, 2),
    },
    palette: {
      width: normalizeLookNumber(palette.width, defaultPalette.width, 520, 1040, 20),
      maxHeight: normalizeLookNumber(palette.maxHeight, defaultPalette.maxHeight, 40, 90, 2),
      textSize: normalizeLookNumber(palette.textSize, defaultPalette.textSize, 12, 18, 1),
      position: normalizeLookChoice(palette.position, ["top", "center"], defaultPalette.position),
    },
  };
}

// Opens the store, or reports why it could not: `onFailure({ title, message, detail })` gets a
// message naming the data folder, and null is returned. Opening reads and may migrate files, and
// any of that can fail (a read-only or full disk, a folder where a file should be).
function openStickyStore(userDataPath, onFailure) {
  try {
    return new StickyStore(userDataPath);
  } catch (error) {
    onFailure({
      title: "NotePane could not open its data",
      message: "NotePane could not read or set up the folder it keeps your notes in, so it will quit.",
      detail: `${error?.message ?? String(error)}\n\nData folder: ${userDataPath}\n\n` +
        "Nothing was deleted. Check that the folder can be written to and that the disk has space, then open NotePane again.",
      error,
    });
    return null;
  }
}

module.exports = {
  StickyStore,
  openStickyStore,
  NOTE_PANE_BACKUP_FORMAT,
  NOTE_PANE_BACKUP_VERSION,
  DEFAULT_NOTE_TITLE,
  DEFAULT_APP_THEME,
  DEFAULT_LAYOUT_MODE,
  DEFAULT_NOTE_THEME,
  DEFAULT_THEME,
  DEFAULT_EDITOR_FONT_FAMILY,
  DEFAULT_APP_FONT_FAMILY,
  DEFAULT_KEYBOARD_SHORTCUTS,
  DEFAULT_KEYBOARD_SHORTCUT_ENABLED,
  normalizeAppTheme,
  normalizeAppZoom,
  stepAppZoom,
  normalizeBlocksJSON,
  normalizeCalloutDefaults,
  normalizeEditorPreferences,
  normalizeLook,
  normalizeNoteTags,
  noteBodyHash,
};
