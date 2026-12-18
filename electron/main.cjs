const fs = require("fs");
const os = require("os");
const path = require("path");
const { fileURLToPath } = require("url");
const { execFile, spawn } = require("child_process");
const { promisify } = require("util");
const {
  app,
  BrowserWindow,
  Menu,
  clipboard,
  ipcMain,
  nativeImage,
  shell,
  dialog,
  net,
  protocol,
  screen,
  safeStorage,
  systemPreferences,
} = require("electron");

// Test runs (see quietTestMode) start as an app without a Dock icon. This runs before anything
// else loads, because macOS lists the app in the Dock as soon as it finishes launching.
if (process.env.BLOCKNOTE_STICKY_QUIET === "1") {
  app.setActivationPolicy?.("accessory");
}
const {
  openStickyStore,
  DEFAULT_KEYBOARD_SHORTCUTS,
  normalizeBlocksJSON,
  stepAppZoom,
} = require("./store.cjs");
const { fitBoundsToWorkAreas } = require("./windowBounds.cjs");
const {
  hasOpaqueWindows,
  repaintWindowBackgrounds,
  resolveWindowBackgroundColor,
} = require("./windowTheme.cjs");
const { readAssetFromUrl } = require("./assetSources.cjs");
const { backgroundLongEdgeLimit, downscaleBackground, downscaleStoredBackgrounds } = require("./backgroundPicture.cjs");
const { readAssetPreview, readAssetRequest } = require("./assetPreviews.cjs");
const { isWebUrl, writeOpenableCopy } = require("./assetOpen.cjs");
const {
  buildFrontMatter,
  buildHtmlDocument,
  externalizeMarkdownAssets,
  renderHtmlToPng,
  writeExportEntries,
} = require("./noteExport.cjs");
const { fetchBookmarkMetadata } = require("./bookmarkMetadata.cjs");
const {
  RELEASES_URL,
  compareVersions,
  resolveUpdateMode,
  startAppUpdates,
} = require("./appUpdates.cjs");
const { createMacSelfUpdater } = require("./macSelfUpdate.cjs");
const { fetchReleaseNotes, takeVersionChange } = require("./whatsNew.cjs");
const {
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  TEST_FAKE_DRIVE_DIRECTORY,
  isSyncAvailable,
} = require("./sync/config.cjs");
const { createFakeDrive, createGoogleDrive } = require("./sync/drive.cjs");
const { createGoogleAuth, createSecretsStore } = require("./sync/googleAuth.cjs");
const { createSyncEngine } = require("./sync/syncEngine.cjs");
const { createAiService } = require("./ai/aiService.cjs");
const { createChatGpt, headerWindows } = require("./ai/chatgpt.cjs");
const { AiError, serializeAiError } = require("./ai/errors.cjs");
const { applyNoteBatch } = require("./noteBatch.cjs");
const packageInfo = require("../package.json");

const APP_NAME = "NotePane";
const execFileAsync = promisify(execFile);
const ICON_PNG_PATH = path.join(__dirname, "..", "build", "icon.png");
const TABS_MIN_WIDTH = 640;
const TABS_MIN_HEIGHT = 500;
const STICKY_WINDOW_WIDTH = 420;
const STICKY_WINDOW_HEIGHT = 340;
const STICKY_MIN_WIDTH = 320;
const STICKY_MIN_HEIGHT = 260;
const STICKY_WINDOW_GAP = 18;
const STICKY_WINDOW_MARGIN = 28;
const TRAFFIC_LIGHT_X = 14;
const TABS_TRAFFIC_LIGHT_Y = 15;
const STICKY_TRAFFIC_LIGHT_Y = 10;
// CSS heights of `.sticky-header` in src/styles/chrome.css. Page zoom scales them, and the native
// window buttons must follow the header's centre.
const TABS_HEADER_HEIGHT = 42;
const STICKY_HEADER_HEIGHT = 30;
// The native window buttons' frame is about 14px tall, at any zoom.
const TRAFFIC_LIGHT_HEIGHT = 14;
// A layout switch waits this long at most for a window to draw its note before it shows it anyway.
const LAYOUT_MODE_TRANSITION_READY_TIMEOUT_MS = 4500;
// How long a window takes to fade in or out in a layout switch, and how far apart the sticky
// windows start fading in.
const WINDOW_FADE_MS = 160;
const WINDOW_FADE_STAGGER_MS = 40;
// Two frames at 60 Hz.
const WINDOW_SETTLE_MS = 33;
const STICKY_PASTEL_PALETTE = [
  "#fff2b8",
  "#ffd7e8",
  "#dff4d7",
  "#d9efff",
  "#eadcff",
  "#ffe4ca",
];
const windows = new Map();
const devServerUrl = process.env.VITE_DEV_SERVER_URL;
const userDataDirOverride = process.env.BLOCKNOTE_STICKY_USER_DATA_DIR;
const exportDirectoryOverride = process.env.BLOCKNOTE_STICKY_EXPORT_DIR;
const backupImportFileOverride = process.env.BLOCKNOTE_STICKY_IMPORT_FILE;
const backupImportConfirmOverride = process.env.BLOCKNOTE_STICKY_IMPORT_CONFIRM;
// Test runs set this so the suite never pulls the foreground away from
// whatever else is on screen. Windows still open; they just do not focus.
const quietTestMode = process.env.BLOCKNOTE_STICKY_QUIET === "1";
// Test windows are also see-through and let clicks pass, so a suite running in the background
// never flashes notes on screen. Their size, position and focus behave as on screen.
// NOTEPANE_SHOW_TEST_WINDOWS=1 shows them, to watch a run.
const hiddenTestWindows = quietTestMode && process.env.NOTEPANE_SHOW_TEST_WINDOWS !== "1";
// The launch intro never plays in a test run, which would cover the window it tests, unless the
// test that covers the intro asks for it.
const launchIntroInTests = process.env.BLOCKNOTE_STICKY_LAUNCH_INTRO === "1";
// The launch intro plays once per launch, in the first window that asks (src/hooks/useLaunchIntro.js).
let launchIntroTaken = false;
// What's new after an update (electron/whatsNew.cjs): the version change found at launch with its
// release notes on the way, handed once to the first window that asks. A test run reads no
// release from GitHub; BLOCKNOTE_STICKY_TEST_RELEASES gives it the releases as JSON instead.
let whatsNewPending = null;
const MAX_BACKUP_FILE_SIZE = 512 * 1024 * 1024;
// A background picture is decoded and kept in memory by every window, so a camera original is
// fine but anything larger is almost certainly the wrong file.
const MAX_BACKGROUND_FILE_SIZE = 32 * 1024 * 1024;
const BACKGROUND_MIME_BY_EXTENSION = Object.freeze({
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
});

let store;
// Device sync through Google Drive (electron/sync/syncEngine.cjs), made right after the store.
let syncEngine = null;
let aiService = null;
// The answers on their way, by the request ID the renderer gave, so `ai:cancel` can stop one.
const aiRequests = new Map();
// The largest picture or file from the web AI chat fetches to send (ai:fetch-file).
const AI_FETCH_LIMIT = 25 * 1024 * 1024;
// How long a quit waits for the last sync round before it goes on (design 3.3: upload on quit).
const SYNC_QUIT_FLUSH_TIMEOUT_MS = 5000;
let quitting = false;
let flushedBeforeQuit = false;
// Set from the start of a quit (before its flush) until it is called off.
let quitRequested = false;
let backupOperationInProgress = false;
// Set once the app is ready (startAppUpdates); null while update checks are off.
let updateMode = "off";
let appUpdates = null;
// The Mac build's own updater ("self" mode); null elsewhere.
let selfUpdater = null;
// Set by "Restart to update": the quit that follows starts the installer.
let installUpdateOnQuit = false;
// The update states (status and version) the sticky layout has already been asked about.
const announcedUpdateStates = new Set();
// A printed PDF waiting for its save dialog, by the webContents id of the window it came from.
const printedPdfs = new Map();
// Find queries waiting for a window to pick them up, keyed by window id. A
// window that is still loading cannot receive `find:open` yet, so it pulls its
// query on startup. A query belongs to the window it was sent to: it is dropped
// when that window closes or has moved on to another note, so it can never open
// find later in a different window or visit.
const pendingFindQueries = new Map();
let installedFontsPromise = null;
// Flush requests sent to renderers, keyed by request id, waiting on
// `notes:flush-done`.
const pendingEditorFlushes = new Map();
let nextEditorFlushRequestId = 1;
const EDITOR_FLUSH_TIMEOUT_MS = 1500;
// How often notes.json, the copy for older versions, is brought up to date (design 8.2).
const COMPAT_COPY_INTERVAL_MS = 60 * 1000;

if (isWsl()) {
  // WSL's X/Wayland bridge can tear down Electron's GPU process between launches.
  app.disableHardwareAcceleration();
}

if (userDataDirOverride) {
  app.setPath("userData", userDataDirOverride);
}

// Note media is served from content-addressed files. The scheme is standard
// and CORS-enabled so <img>, <video> and a crop canvas can all use it.
protocol.registerSchemesAsPrivileged([
  {
    scheme: "notepane-asset",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

// Every process rewrites the whole notes.json from its own memory, so a second
// process on the same user data would overwrite the first one's edits. The
// lock is scoped to the userData path, which is why it follows `setPath`.
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
}

function isWsl() {
  return (
    process.platform === "linux" &&
    (Boolean(process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) ||
      /microsoft|wsl/i.test(os.release()))
  );
}

function createWindow(note, options = {}) {
  const isPrimary = Boolean(options.primary);
  const trafficLightPosition = resolveTrafficLightPosition(isPrimary);
  // The tabs window keeps its own pin and bounds whichever note it opens on. Until it has saved
  // bounds, it opens at its note's.
  const tabsWindow = isPrimary ? store.getTabsWindow() : null;
  const visibleBounds = normalizeWindowBounds(tabsWindow?.bounds ?? note.bounds, {
    minWidth: isPrimary ? TABS_MIN_WIDTH : STICKY_MIN_WIDTH,
    minHeight: isPrimary ? TABS_MIN_HEIGHT : STICKY_MIN_HEIGHT,
  });
  const window = new BrowserWindow({
    ...visibleBounds,
    minWidth: isPrimary ? TABS_MIN_WIDTH : STICKY_MIN_WIDTH,
    minHeight: isPrimary ? TABS_MIN_HEIGHT : STICKY_MIN_HEIGHT,
    // Until the page loads. The renderer then owns the title: it sets the page title to the
    // display title of the note the window shows, and the window follows the page title.
    title: note.title,
    ...getWindowChromeOptions(isPrimary, trafficLightPosition),
    hasShadow: true,
    alwaysOnTop: tabsWindow ? tabsWindow.alwaysOnTop : note.alwaysOnTop,
    icon: ICON_PNG_PATH,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      // The preload only uses contextBridge, ipcRenderer and process.platform,
      // all of which a sandboxed preload provides.
      sandbox: true,
      // macOS can count a see-through test window as hidden; it must keep rendering and running
      // timers as a window on screen does.
      backgroundThrottling: !hiddenTestWindows,
    },
  });
  if (hiddenTestWindows) {
    window.setOpacity(0);
    window.setIgnoreMouseEvents(true);
  }
  window.setWindowButtonVisibility?.(true);
  if (process.platform === "win32") {
    window.setMenuBarVisibility(isPrimary);
  }
  applyWindowChrome(window, isPrimary);

  windows.set(window.id, {
    window,
    noteId: note.id,
    primary: Boolean(options.primary),
    generation: store.getGeneration(),
    flushedBeforeClose: false,
  });

  // Chromium remembers a zoom per page URL for this run, so a note window reopened after a zoom
  // change would come back at its old zoom. Each load starts from the stored app zoom instead.
  window.webContents.on("did-navigate", () => {
    window.webContents.setZoomFactor(getAppZoom());
  });

  // A layout switch shows the windows it opens itself, once they have drawn their note
  // (`window:painted`), so their first frame on screen is never blank or half drawn.
  window.__notepanePaintedLayoutMode = null;
  window.once("ready-to-show", () => {
    if (!options.revealOnPaint) {
      presentWindow(window);
    }
  });

  window.on("moved", () => persistWindowBounds(window));
  window.on("resized", () => persistWindowBounds(window));
  // Every close path (the close button, Cmd+W, note delete, layout sync) goes
  // through here, so the renderer's pending edits are written before the page
  // is torn down. The window closes again once the flush has been confirmed.
  window.on("close", (event) => {
    persistWindowBounds(window);
    const entry = windows.get(window.id);
    if (!entry || entry.flushedBeforeClose || window.webContents.isDestroyed()) {
      return;
    }
    event.preventDefault();
    void closeWindowAfterFlush(entry);
  });
  window.on("closed", () => {
    const closedEntry = windows.get(window.id);
    windows.delete(window.id);
    pendingFindQueries.delete(window.id);
    if (
      !quitting &&
      store?.getLayoutMode?.() === "sticky" &&
      closedEntry?.noteId &&
      !closedEntry.closingProgrammatically
    ) {
      setStickyWindowClosed(closedEntry.noteId, true);
    }
    if (restoreTabsModeAfterLastStickyWindowClosed(closedEntry?.noteId)) {
      return;
    }
    if (!quitting && windows.size === 0) {
      if (!quietTestMode) {
        app.dock?.show();
      }
    }
  });

  // The renderer applies this theme before it mounts, so the first frame is never the
  // default theme while the stored one is still being read over IPC.
  const { themeId } = store.getAppTheme();
  if (devServerUrl) {
    window.loadURL(
      `${devServerUrl}?noteId=${encodeURIComponent(note.id)}&themeId=${encodeURIComponent(themeId)}`,
    );
  } else {
    window.loadFile(path.join(__dirname, "..", "dist", "index.html"), {
      query: { noteId: note.id, themeId },
    });
  }

  return window;
}

function getWindowChromeOptions(isPrimary, trafficLightPosition) {
  if (hasOpaqueWindows(process.platform)) {
    // Opaque windows paint this before the renderer does, so it follows the theme.
    const backgroundColor = resolveWindowBackgroundColor(store?.getAppTheme());
    if (!isPrimary) {
      return {
        // Sticky windows keep their compact in-app header instead of a second
        // Windows caption bar.
        frame: false,
        transparent: false,
        backgroundColor,
      };
    }

    return {
      // Keep Windows responsible for caption buttons, resize borders, and shadows.
      frame: true,
      transparent: false,
      backgroundColor,
    };
  }

  return {
    frame: false,
    titleBarStyle: "hidden",
    trafficLightPosition,
    transparent: true,
    backgroundColor: "#00000000",
  };
}

function resolveTrafficLightPosition(isPrimary) {
  const y = isPrimary ? TABS_TRAFFIC_LIGHT_Y : STICKY_TRAFFIC_LIGHT_Y;
  const headerHeight = isPrimary ? TABS_HEADER_HEIGHT : STICKY_HEADER_HEIGHT;
  const zoom = getAppZoom();
  // Following the header's centre would push the buttons below a header zoomed out to about their
  // own height (a sticky window at 50%), so they stop at its bottom edge.
  const lowestY = Math.max(0, Math.floor(headerHeight * zoom - TRAFFIC_LIGHT_HEIGHT));
  return {
    x: TRAFFIC_LIGHT_X,
    y: Math.min(Math.round(y + (headerHeight * (zoom - 1)) / 2), lowestY),
  };
}

function getAppZoom() {
  return store?.getEditorPreferences?.().appZoom ?? 1;
}

function applyTrafficLightPosition(window, isPrimary) {
  const trafficLightPosition = resolveTrafficLightPosition(Boolean(isPrimary));
  window.__notepaneTrafficLightPosition = trafficLightPosition;
  window.setWindowButtonPosition?.(trafficLightPosition);
  window.setTrafficLightPosition?.(trafficLightPosition);
}

function applyWindowChrome(window, isPrimary) {
  window.setHasShadow?.(true);
  if (process.platform === "darwin") {
    applyTrafficLightPosition(window, isPrimary);
  }
}

function createNewNoteWindow() {
  const layoutMode = store.getLayoutMode();
  const note = createNoteForLayoutMode(nextWindowBounds(), layoutMode);
  if (layoutMode === "sticky") {
    return createWindow(note);
  }

  const window = ensureTabsWindow(note.id);
  broadcastNotesChanged({ activeNote: note });
  return window;
}

function requestNewNoteWindow() {
  if (store.getLayoutMode() !== "tabs") {
    return createNewNoteWindow();
  }

  const window = getCommandTargetWindow();
  if (!window || window.isDestroyed()) {
    return createNewNoteWindow();
  }

  presentWindow(window);
  window.webContents.send("notes:create-requested");
  return window;
}

function createNoteForLayoutMode(
  bounds,
  layoutMode = store.getLayoutMode(),
  creationOptions = {},
) {
  const options = {
    template: creationOptions?.template === "default" ? "default" : "blank",
    folderId: creationOptions?.folderId ?? null,
  };
  if (layoutMode === "sticky") {
    options.theme = createDefaultStickyTheme(store.listNotes().length);
  }

  return store.createNote(bounds, options);
}

function createDefaultStickyTheme(noteIndex = 0) {
  const accentColor =
    STICKY_PASTEL_PALETTE[
      Math.abs(Number.isFinite(noteIndex) ? noteIndex : 0) %
        STICKY_PASTEL_PALETTE.length
    ];

  return {
    tabTextColor: accentColor,
    tabTextOpacity: 1,
  };
}

// Sticky windows closed by hand are kept in local/windows.json, so a restart in the sticky layout
// leaves them closed. Like window bounds, losing one such write is fine.
function setStickyWindowClosed(noteId, closed) {
  try {
    store.setStickyWindowClosed(noteId, closed);
  } catch (error) {
    console.error("[NotePane] Failed to save a closed sticky window:", error);
  }
}

function clearClosedStickyWindows() {
  try {
    store.clearClosedStickyWindows();
  } catch (error) {
    console.error("[NotePane] Failed to save the closed sticky windows:", error);
  }
}

function showAllNotes() {
  clearClosedStickyWindows();
  syncWindowsForLayoutMode(undefined, { reopenClosedStickyWindows: true });

  for (const { window } of windows.values()) {
    revealWindow(window);
  }
}

function focusNextWindow() {
  const liveWindows = [...windows.values()]
    .map((entry) => entry.window)
    .filter((window) => !window.isDestroyed());

  if (liveWindows.length === 0) {
    return;
  }

  const focused = BrowserWindow.getFocusedWindow();
  const index = focused ? liveWindows.indexOf(focused) : -1;
  if (!quietTestMode) {
    liveWindows[(index + 1) % liveWindows.length].focus();
  }
}

function closeFocusedTabOrWindow() {
  const window = getCommandTargetWindow();
  if (!window) {
    return;
  }

  if (store?.getLayoutMode?.() !== "sticky") {
    window.webContents.send("tabs:close-requested");
    return;
  }

  window.close();
}

function closeTabSession(noteId) {
  const notes = store.listNotes();
  const currentIndex = notes.findIndex((note) => note.id === noteId);
  if (currentIndex < 0) {
    return;
  }

  const fallbackNote =
    notes[currentIndex + 1] ?? notes[currentIndex - 1] ?? null;
  const result = store.deleteNote(noteId);
  const nextActiveNote =
    (fallbackNote ? store.getNote(fallbackNote.id) : null) ??
    result.activeNote ??
    getMainTabsNote();

  const primaryEntry = getPrimaryEntry();
  if (primaryEntry && nextActiveNote) {
    primaryEntry.noteId = nextActiveNote.id;
  }

  for (const entry of getEntriesForNote(noteId)) {
    closeWindowEntry(entry);
  }

  syncWindowsForLayoutMode(nextActiveNote?.id);
  broadcastNotesChanged({ activeNote: nextActiveNote });
}

function toggleFocusedAlwaysOnTop() {
  const window = getCommandTargetWindow();
  if (!window) {
    return;
  }

  const nextValue = !window.isAlwaysOnTop();
  window.setAlwaysOnTop(nextValue);

  const entry = windows.get(window.id);
  if (entry) {
    saveAlwaysOnTop(entry, nextValue);
  }
}

// The tabs window's pin is the app's; a sticky window's pin is its note's.
function saveAlwaysOnTop(entry, alwaysOnTop) {
  if (entry.primary) {
    store.setTabsWindowAlwaysOnTop(alwaysOnTop);
    return;
  }

  const updatedNote = store.setAlwaysOnTop(entry.noteId, alwaysOnTop);
  if (updatedNote) {
    broadcastNotesChanged({ activeNote: updatedNote });
  }
}

// Preferences opens in the tabs window only; the sticky layout has none, so it does not open there.
function openPreferences() {
  const window = getPrimaryEntry()?.window;

  if (!window || window.isDestroyed()) {
    return;
  }

  presentWindow(window);
  window.webContents.send("preferences:open");
}

function getCommandTargetWindow() {
  return (
    BrowserWindow.getFocusedWindow() ??
    getPrimaryEntry()?.window ??
    BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed()) ??
    null
  );
}

function broadcastAppTheme(appTheme) {
  repaintWindowBackgrounds(
    [...windows.values()].map(({ window }) => window),
    appTheme,
    process.platform,
  );
  for (const { window } of windows.values()) {
    if (!window.isDestroyed()) {
      window.webContents.send("app-theme:changed", appTheme);
    }
  }
}

function broadcastLayoutMode(layoutMode) {
  for (const { window } of windows.values()) {
    if (!window.isDestroyed()) {
      window.webContents.send("layout-mode:changed", layoutMode);
    }
  }
}

function broadcastLayoutModeTransition(payload) {
  for (const { window } of windows.values()) {
    if (!window.isDestroyed()) {
      window.webContents.send("layout-mode:transition", payload);
    }
  }
}

function broadcastEditorPreferences(editorPreferences) {
  for (const { window, primary } of windows.values()) {
    if (!window.isDestroyed()) {
      // App zoom is page zoom for every window, so it is applied here rather than in the renderer.
      window.webContents.setZoomFactor(editorPreferences.appZoom);
      if (process.platform === "darwin") {
        applyTrafficLightPosition(window, primary);
      }
      window.webContents.send("editor-preferences:changed", editorPreferences);
    }
  }
}

function broadcastNotesChanged(payload = {}) {
  // Every local change of notes or folders goes through here: sync uploads it soon (3.3).
  syncEngine?.noteChanged();
  const notes = store.listNotes();
  const trash = store.listTrash();
  const folders = store.listFolders();
  for (const entry of windows.values()) {
    const { window } = entry;
    if (!window.isDestroyed()) {
      const activeNote = resolveActiveNoteForWindow(entry, payload.activeNote);
      window.webContents.send("notes:changed", {
        notes,
        trash,
        folders,
        activeNote,
      });
    }
  }
}

// Notes and folders that arrived from other devices (design 2단계-6, 5.3). No window opens or
// closes for them: a new note joins the lists with its sticky window closed, and an open editor
// whose note changed (`noteIds`) or went away (`removedNoteIds`) reads it again itself.
function broadcastSyncedNotes({ noteIds = [], createdNoteIds = [], removedNoteIds = [] } = {}) {
  const notes = store.listNotes();
  const trash = store.listTrash();
  const folders = store.listFolders();
  for (const { window } of windows.values()) {
    if (!window.isDestroyed()) {
      window.webContents.send("notes:changed", {
        reason: "sync",
        noteIds,
        createdNoteIds,
        removedNoteIds,
        notes,
        trash,
        folders,
        activeNote: null,
      });
    }
  }
  buildMenu();
}

function broadcastSyncStatus(status) {
  for (const { window } of windows.values()) {
    if (!window.isDestroyed()) {
      window.webContents.send("sync:status", status);
    }
  }
}

// The sync engine with Google sign-in and Drive, or without them in a build that has no Google
// client ID yet: then the Sync page says sync is not available. A test run may give a local folder
// as Drive (TEST_FAKE_DRIVE_DIRECTORY). Whatever fails here leaves the app working, with sync off
// and the failure in its status.
function startSync() {
  const available = isSyncAvailable();
  try {
    const secrets = createSecretsStore({
      filePath: path.join(app.getPath("userData"), "local", "secrets.json"),
      safeStorage,
    });
    const { auth, drive } = TEST_FAKE_DRIVE_DIRECTORY
      ? createTestDrive(secrets)
      : createGoogleDriveAccess(secrets, available);
    syncEngine = createSyncEngine({
      store,
      drive,
      auth,
      secrets,
      available,
      events: { notesChanged: broadcastSyncedNotes },
    });
  } catch (error) {
    console.error("[NotePane] Sync could not be set up:", error);
    syncEngine = createSyncEngine({
      store,
      secrets: { read: () => ({}), update: () => ({}), write() {}, clear() {} },
      available,
      startError: error,
      events: { notesChanged: broadcastSyncedNotes },
    });
  }
  syncEngine.onStatus(broadcastSyncStatus);
  syncEngine.start();
  // The app coming forward polls sooner; going back uploads what is left (3.3).
  app.on("browser-window-focus", () => syncEngine.setFocused(true));
  app.on("browser-window-blur", () => {
    setTimeout(() => {
      if (!BrowserWindow.getFocusedWindow()) {
        syncEngine.setFocused(false);
      }
    }, 0);
  });
}

function startWhatsNew() {
  const change = takeVersionChange({
    filePath: path.join(app.getPath("userData"), "local", "last-version.json"),
    version: app.getVersion(),
  });
  if (!change) {
    return;
  }
  let releases;
  if (quietTestMode) {
    let given = [];
    try {
      given = JSON.parse(process.env.BLOCKNOTE_STICKY_TEST_RELEASES ?? "[]");
    } catch {
      // No releases, as when GitHub cannot be reached.
    }
    releases = Promise.resolve(Array.isArray(given) ? given : []);
  } else {
    releases = fetchReleaseNotes({
      ...change,
      fetch: (url, init) => net.fetch(url, init),
      userAgent: `NotePane/${app.getVersion()}`,
    });
  }
  whatsNewPending = { change, releases };
}

// Connect your own AI (docs/ai.md). Its secrets file is its own: a sync disconnect clears sync's.
function startAi() {
  const directory = path.join(app.getPath("userData"), "local");
  const secrets = createSecretsStore({ filePath: path.join(directory, "ai-secrets.json"), safeStorage });
  const fetch = (url, init) => net.fetch(url, init);
  aiService = createAiService({
    directory,
    secrets,
    fetch,
    chatgpt: createChatGpt({ secrets, fetch, openExternal: (url) => shell.openExternal(url) }),
    headerWindows,
  });
  aiService.onStatus((status) => {
    for (const { window } of windows.values()) {
      if (!window.isDestroyed()) {
        window.webContents.send("ai:status", status);
      }
    }
  });
}

// An AI action for the renderer: an AiError comes back as { ok: false, error: { code, message } }.
async function runAiAction(action) {
  try {
    return { ok: true, value: await action() };
  } catch (error) {
    return { ok: false, error: serializeAiError(error) };
  }
}

function createGoogleDriveAccess(secrets, available) {
  if (!available) {
    return { auth: null, drive: null };
  }
  const auth = createGoogleAuth({
    clientId: GOOGLE_CLIENT_ID,
    clientSecret: GOOGLE_CLIENT_SECRET,
    secrets,
    openExternal: (url) => shell.openExternal(url),
    fetch: (url, init) => net.fetch(url, init),
  });
  const drive = createGoogleDrive({
    getAccessToken: (options) => auth.getAccessToken(options),
    fetch: (url, init) => net.fetch(url, init),
  });
  return { auth, drive };
}

// Test runs only: the folder in TEST_FAKE_DRIVE_DIRECTORY as everyone's Drive, and a sign-in that
// answers at once with a test account, remembered in secrets.json as a real one would be.
function createTestDrive(secrets) {
  const account = { id: "test-account", email: "test@example.com" };
  const auth = {
    async signIn() {
      secrets.update({ testSignedIn: true });
      return { accountId: account.id, email: account.email };
    },
    cancelSignIn() {},
    forgetTokens() {
      secrets.update({ testSignedIn: null });
    },
  };
  return { auth, drive: createFakeDrive(TEST_FAKE_DRIVE_DIRECTORY, { account }) };
}

// A sync action for the renderer: a Drive failure comes back as { ok: false, error }.
async function runSyncAction(action) {
  try {
    return await action();
  } catch (error) {
    console.error("[NotePane] Sync action failed:", error);
    return { ok: false, error: { code: "failed", message: error?.message ?? String(error) } };
  }
}

// The last sync round before quitting, for at most SYNC_QUIT_FLUSH_TIMEOUT_MS.
async function flushSyncBeforeQuit() {
  if (!syncEngine) {
    return;
  }
  let timer;
  await Promise.race([
    syncEngine.flush(),
    new Promise((resolve) => {
      timer = setTimeout(resolve, SYNC_QUIT_FLUSH_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
  syncEngine.stop();
}

// Attachments this device's notes use that have not arrived from Google Drive yet (design 6.4):
// a sync round first, then the user decides whether a backup or export goes on without them.
async function confirmMissingAttachments(window) {
  if (!syncEngine?.isConnected()) {
    return true;
  }
  await syncEngine.syncNow();
  const missing = syncEngine.getStatus().missingAssetCount;
  if (!missing) {
    return true;
  }
  const place = process.platform === "darwin" ? "this Mac" : "this PC";
  const { response } = await dialog.showMessageBox(window, {
    type: "warning",
    message: `${missing} attachment${missing === 1 ? " is" : "s are"} not on ${place} yet`,
    detail: "They are still on their way from Google Drive. Continue without them?",
    buttons: ["Continue", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  return response === 0;
}

function resolveActiveNoteForWindow(entry, activeNote) {
  if (!activeNote?.id) {
    return null;
  }

  // Navigation updates `entry.noteId` before broadcasting, so a window only
  // adopts the note it is already bound to. Forwarding any other note would
  // remount the window onto a note that another window shows.
  if (entry.noteId === activeNote.id) {
    return activeNote;
  }

  return null;
}

function getPrimaryEntry() {
  return [...windows.values()].find(
    (entry) => entry.primary && !entry.window.isDestroyed(),
  );
}

function getDetachedStickyEntry(webContents) {
  const entry = windows.get(BrowserWindow.fromWebContents(webContents)?.id);
  return entry?.detachedSticky && store.getLayoutMode() === "tabs" ? entry : null;
}

// Closes a note's sticky window, opened from the tabs layout, once its edits are written, and
// shows the note in the tabs window.
async function dockStickyWindowIntoTabs(entry) {
  const { noteId } = entry;
  await closeWindowAfterFlush(entry);
  if (entry.flushedBeforeClose) {
    ensureTabsWindow(noteId);
  }
}

function getEntriesForNote(noteId) {
  return [...windows.values()].filter(
    (entry) => entry.noteId === noteId && !entry.window.isDestroyed(),
  );
}

function getMainTabsNote(fallbackNoteId) {
  const notes = store.listNotes();
  return notes.find((note) => note.id === fallbackNoteId) ?? notes[0] ?? null;
}

function ensureTabsWindow(activeNoteId) {
  const note = getMainTabsNote(activeNoteId);
  if (!note) {
    return null;
  }

  const primaryEntry = getPrimaryEntry();
  if (primaryEntry) {
    primaryEntry.noteId = note.id;
    primaryEntry.window.setMinimumSize(TABS_MIN_WIDTH, TABS_MIN_HEIGHT);
    primaryEntry.window.webContents.send("notes:changed", {
      notes: store.listNotes(),
      trash: store.listTrash(),
      folders: store.listFolders(),
      activeNote: note,
    });
    presentWindow(primaryEntry.window, { focus: false });
    return primaryEntry.window;
  }

  return createWindow(note, { primary: true });
}

// Resolves once the window has drawn its note in `layoutMode` (the renderer sends `window:painted`,
// src/hooks/useWindowPaintReport.js), or after a while anyway, so a renderer that never reports
// cannot hold a layout switch up.
function waitForWindowPainted(window, layoutMode, timeoutMs = LAYOUT_MODE_TRANSITION_READY_TIMEOUT_MS) {
  if (!window || window.isDestroyed() || window.__notepanePaintedLayoutMode === layoutMode) {
    return Promise.resolve();
  }

  const { webContents } = window;
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      window.removeListener("notepane:painted", onPainted);
      window.removeListener("closed", finish);
      webContents.removeListener("did-fail-load", finish);
      webContents.removeListener("render-process-gone", finish);
      resolve();
    };
    const onPainted = (paintedLayoutMode) => {
      if (paintedLayoutMode === layoutMode) {
        finish();
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    window.on("notepane:painted", onPainted);
    window.once("closed", finish);
    webContents.once("did-fail-load", finish);
    webContents.once("render-process-gone", finish);
  });
}

function prefersReducedMotion() {
  return Boolean(systemPreferences.getAnimationSettings?.().prefersReducedMotion);
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Fades the window to `opacity` over WINDOW_FADE_MS, easing out; at once under reduced motion.
// Test windows stay see-through (hiddenTestWindows).
function fadeWindow(window, opacity) {
  return new Promise((resolve) => {
    if (!window || window.isDestroyed() || hiddenTestWindows) {
      resolve();
      return;
    }
    const from = window.getOpacity();
    if (from === opacity || prefersReducedMotion()) {
      window.setOpacity(opacity);
      resolve();
      return;
    }
    const startedAt = Date.now();
    const timer = setInterval(() => {
      if (window.isDestroyed()) {
        clearInterval(timer);
        resolve();
        return;
      }
      const progress = Math.min(1, (Date.now() - startedAt) / WINDOW_FADE_MS);
      window.setOpacity(from + (opacity - from) * (1 - (1 - progress) ** 3));
      if (progress === 1) {
        clearInterval(timer);
        resolve();
      }
    }, 16);
  });
}

// Shows windows that have drawn their notes, each fading in a little after the one before (all at
// once under reduced motion). A window shows out of sight for two frames first: a window that was
// hidden can have no frame for a moment after it shows (`capturePage()` comes back empty then).
// Only `focusWindow` takes focus.
function revealWindowsInTurn(targetWindows, { focusWindow = null } = {}) {
  const stagger = prefersReducedMotion() ? 0 : WINDOW_FADE_STAGGER_MS;
  return Promise.all(targetWindows.map(async (window, index) => {
    if (stagger > 0 && index > 0) {
      await wait(index * stagger);
    }
    if (window.isDestroyed()) {
      return;
    }
    if (!hiddenTestWindows) {
      window.setOpacity(0);
    }
    if (window === focusWindow) {
      presentWindow(window);
    } else {
      revealWindow(window);
    }
    await wait(WINDOW_SETTLE_MS);
    await fadeWindow(window, 1);
  }));
}

function ensureWindowForNote(note) {
  const existing = getEntriesForNote(note.id)
    .find((entry) => !entry.primary);
  if (existing) {
    existing.window.setMinimumSize(STICKY_MIN_WIDTH, STICKY_MIN_HEIGHT);
    revealWindow(existing.window);
    return existing.window;
  }

  return createWindow(note);
}

function presentWindow(window, { focus = true } = {}) {
  if (!window || window.isDestroyed()) {
    return;
  }

  if (quietTestMode) {
    revealWindow(window);
    return;
  }

  window.show();
  if (focus) {
    window.focus();
  }
}

function revealWindow(window) {
  if (!window || window.isDestroyed()) {
    return;
  }

  if (window.isMinimized()) {
    window.restore();
  }

  if (typeof window.showInactive === "function") {
    window.showInactive();
    return;
  }

  window.show();
}

function closeWindowEntry(entry) {
  if (!entry || entry.window.isDestroyed()) {
    return;
  }

  entry.closingProgrammatically = true;
  persistWindowBounds(entry.window);
  entry.window.close();
}

async function closeWindowAfterFlush(entry) {
  const outcome = await requestEditorFlush(entry.window.webContents, EDITOR_FLUSH_TIMEOUT_MS);
  if (entry.window.isDestroyed()) {
    return;
  }
  if (!(await confirmFlushOutcomes([outcome], entry.window))) {
    return;
  }
  entry.flushedBeforeClose = true;
  entry.window.close();
}

// A flush that failed or timed out means edits are still only in the renderer.
// Asks before going on with the action that would lose them. Test runs cannot
// answer a dialog and keep the old behaviour of continuing.
async function confirmFlushOutcomes(outcomes, parentWindow) {
  const unsaved = outcomes.some((outcome) => outcome !== "done" && outcome !== "destroyed");
  if (!unsaved || quietTestMode) {
    return true;
  }
  const { response } = await dialog.showMessageBox(
    parentWindow && !parentWindow.isDestroyed() ? parentWindow : undefined,
    {
      type: "warning",
      title: "Some changes are not saved",
      message: "NotePane could not confirm that the latest edits were written to disk.",
      detail: "Keep editing to let it retry, or continue and lose the unsaved edits.",
      buttons: ["Keep editing", "Discard unsaved edits"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    },
  );
  return response === 1;
}

function restoreTabsModeAfterLastStickyWindowClosed(activeNoteId) {
  if (
    quitting ||
    windows.size !== 0 ||
    store?.getLayoutMode?.() !== "sticky"
  ) {
    return false;
  }

  const activeNote =
    (typeof activeNoteId === "string" ? store.getNote(activeNoteId) : null) ??
    getMainTabsNote();

  store.updateLayoutMode("tabs");
  clearClosedStickyWindows();
  buildMenu();
  syncWindowsForLayoutMode(activeNote?.id);
  broadcastLayoutMode("tabs");
  broadcastNotesChanged({ activeNote });
  return true;
}

async function recreateWindowsForLayoutMode(activeNoteId, options = {}) {
  // `destroy()` below skips the renderer's unmount flush, and the replacement
  // windows load notes from the store, so pending edits must land first.
  if (options.flushEditors !== false) {
    await flushEditorWindows();
  }
  const previousEntries = [...windows.values()];
  const notes = store.listNotes();
  const layoutMode = store.getLayoutMode();
  const nextWindows = [];
  let focusWindow = null;

  // `frame` is immutable in Electron. Open replacements before tearing down
  // the old windows so Windows does not treat a layout transition as app exit.
  for (const entry of previousEntries) {
    entry.closingProgrammatically = true;
    // Saved while still marked primary, so the tabs window's bounds are kept as its own.
    if (options.persistExistingBounds !== false) {
      persistWindowBounds(entry.window);
    }
    entry.primary = false;
  }

  if (layoutMode === "sticky") {
    if (options.arrangeStickyWindows) {
      placeNotesOnStickyGrid(notes);
    }
    for (const note of notes) {
      const window = createWindow(store.getNote(note.id) ?? note, {
        revealOnPaint: options.revealOnPaint,
      });
      nextWindows.push(window);
      if (note.id === activeNoteId) {
        focusWindow = window;
      }
    }
  } else {
    const primaryNote = getMainTabsNote(activeNoteId);
    if (primaryNote) {
      focusWindow = createWindow(primaryNote, { primary: true, revealOnPaint: options.revealOnPaint });
      nextWindows.push(focusWindow);
    }
  }

  // A layout switch keeps the old windows, under their loading cover, until the new ones have
  // drawn their notes, then fades one set out as the other fades in.
  if (options.revealOnPaint) {
    await Promise.all(nextWindows.map((window) => waitForWindowPainted(window, layoutMode)));
    await Promise.all([
      revealWindowsInTurn(nextWindows, { focusWindow }),
      ...previousEntries.map((entry) => fadeWindow(entry.window, 0)),
    ]);
  }

  for (const entry of previousEntries) {
    if (!entry.window.isDestroyed()) {
      entry.window.destroy();
    }
  }

  return nextWindows;
}

// Tabs to sticky, outside Windows. The tabs window stays under its loading cover while every
// other note's sticky window opens hidden in its place on the grid. Once those have drawn their
// notes they fade in one after another as the tabs window fades out; out of sight, the tabs window
// then turns into its own note's sticky window and fades back in.
async function switchToStickyLayout() {
  const notes = store.listNotes();
  const grid = placeNotesOnStickyGrid(notes);
  const tabsEntry = getPrimaryEntry();
  // Saved while still marked primary, so the tabs window's bounds are kept as its own.
  if (tabsEntry) {
    persistWindowBounds(tabsEntry.window);
  }
  for (const entry of windows.values()) {
    entry.primary = false;
    // A note opened as a sticky window from the tabs layout is now one sticky window among the
    // others, closed with them when the layout returns to tabs. It moves to its place at once.
    entry.detachedSticky = false;
    entry.window.setAlwaysOnTop(Boolean(store.getNote(entry.noteId)?.alwaysOnTop));
    if (entry !== tabsEntry && grid.has(entry.noteId)) {
      entry.window.setBounds(grid.get(entry.noteId), true);
    }
  }

  const openedWindows = notes
    .filter((note) => grid.has(note.id) && getEntriesForNote(note.id).length === 0)
    .map((note) => createWindow(store.getNote(note.id) ?? note, { revealOnPaint: true }));
  await Promise.all(openedWindows.map((window) => waitForWindowPainted(window, "sticky")));

  await Promise.all([
    revealWindowsInTurn(openedWindows),
    tabsEntry && turnTabsWindowSticky(tabsEntry.window, grid.get(tabsEntry.noteId)),
  ]);
}

async function turnTabsWindowSticky(window, bounds) {
  await fadeWindow(window, 0);
  if (window.isDestroyed()) {
    return;
  }
  // macOS may count a see-through window as hidden and stop drawing it, and it must draw its new
  // layout before it shows again.
  window.webContents.setBackgroundThrottling(false);
  window.setMinimumSize(STICKY_MIN_WIDTH, STICKY_MIN_HEIGHT);
  applyWindowChrome(window, false);
  if (bounds) {
    window.setBounds(bounds);
  }
  window.__notepanePaintedLayoutMode = null;
  window.webContents.send("layout-mode:changed", "sticky");
  await waitForWindowPainted(window, "sticky");
  if (window.isDestroyed()) {
    return;
  }
  window.webContents.setBackgroundThrottling(!hiddenTestWindows);
  await revealWindowsInTurn([window]);
}

// Sticky to tabs, outside Windows. The sticky windows keep their look under their loading cover
// while the tabs window opens hidden; once it has drawn its note it fades in as they fade out and
// close.
async function switchToTabsLayout(activeNoteId) {
  // The tabs window reads its note from the store, so the sticky windows' last edits land first.
  // A window whose edits did not land closes without fading, so its question shows over it.
  const stickyEntries = [...windows.values()].filter((entry) => !entry.window.isDestroyed());
  const outcomes = await Promise.all(
    stickyEntries.map((entry) => requestEditorFlush(entry.window.webContents, EDITOR_FLUSH_TIMEOUT_MS)),
  );
  const note = getMainTabsNote(activeNoteId);
  const tabsWindow = note ? createWindow(note, { primary: true, revealOnPaint: true }) : null;
  await waitForWindowPainted(tabsWindow, "tabs");

  await Promise.all([
    tabsWindow && revealWindowsInTurn([tabsWindow], { focusWindow: tabsWindow }),
    ...stickyEntries.map((entry, index) =>
      outcomes[index] === "done" ? closeWindowFadingOut(entry) : closeWindowEntry(entry)),
  ]);
}

// Closes a window a layout switch leaves behind, fading it out first. Out of sight it lets clicks
// through to the windows under it until it has gone. Once its edits are written it is destroyed:
// `close()` first asks the page whether it may unload, which holds up the main process for up to
// 100 ms per window when the page is busy.
async function closeWindowFadingOut(entry) {
  const { window } = entry;
  if (window.isDestroyed()) {
    return;
  }
  // macOS may count a see-through window as hidden and slow it down, and it must still answer the
  // flush below.
  window.webContents.setBackgroundThrottling(false);
  await fadeWindow(window, 0);
  if (window.isDestroyed()) {
    return;
  }
  window.setIgnoreMouseEvents(true);
  entry.closingProgrammatically = true;
  persistWindowBounds(window);
  const outcome = await requestEditorFlush(window.webContents, EDITOR_FLUSH_TIMEOUT_MS);
  if (window.isDestroyed()) {
    return;
  }
  if (outcome === "done") {
    window.destroy();
    return;
  }
  // Edits it could not write: it shows again and closes the usual way, which asks about them.
  window.setIgnoreMouseEvents(hiddenTestWindows);
  await fadeWindow(window, 1);
  window.close();
}

function syncWindowsForLayoutMode(activeNoteId, options = {}) {
  const notes = store.listNotes();
  const noteIds = new Set(notes.map((note) => note.id));
  const layoutMode = store.getLayoutMode();

  for (const entry of [...windows.values()]) {
    if (!noteIds.has(entry.noteId)) {
      closeWindowEntry(entry);
    }
  }
  for (const closedNoteId of store.listClosedStickyNoteIds()) {
    if (!noteIds.has(closedNoteId)) {
      setStickyWindowClosed(closedNoteId, false);
    }
  }

  if (layoutMode === "sticky") {
    for (const entry of windows.values()) {
      // A tabs window here stays open as its note's sticky window. It saves its bounds as the tabs
      // window's first, and it takes its note's pin.
      if (entry.primary) {
        persistWindowBounds(entry.window);
      }
      entry.primary = false;
      entry.detachedSticky = false;
      entry.window.setAlwaysOnTop(Boolean(store.getNote(entry.noteId)?.alwaysOnTop));
      entry.window.setMinimumSize(STICKY_MIN_WIDTH, STICKY_MIN_HEIGHT);
      applyWindowChrome(entry.window, false);
    }
    for (const note of notes) {
      if (
        store.isStickyWindowClosed(note.id) &&
        !options.reopenClosedStickyWindows
      ) {
        continue;
      }
      ensureWindowForNote(note);
    }
    return;
  }

  const primaryWindow = ensureTabsWindow(activeNoteId);
  const primaryId = primaryWindow?.id;

  for (const entry of [...windows.values()]) {
    if (entry.window.id === primaryId) {
      entry.primary = true;
      applyWindowChrome(entry.window, true);
      continue;
    }
    // Opened with Open as sticky (`notes:open-sticky`) while the app stays in the tabs layout.
    if (entry.detachedSticky) {
      continue;
    }

    closeWindowEntry(entry);
  }
}

// One layout switch at a time: a switch opens, shows and closes windows over a few hundred
// milliseconds, so a second one starts where the first ends. A quit waits for the switch in
// progress (flushThenQuit), and no switch starts once a quit has: a window opened after the quit
// has asked every window to close is never asked, and keeps the app from quitting.
let layoutModeUpdates = Promise.resolve();

function updateLayoutMode(layoutMode, options = {}) {
  const update = layoutModeUpdates.then(() => applyLayoutMode(layoutMode, options));
  layoutModeUpdates = update.catch(() => {});
  return update;
}

async function applyLayoutMode(layoutMode, options = {}) {
  const previousLayoutMode = store.getLayoutMode();
  if (quitRequested) {
    return previousLayoutMode;
  }
  const willRecreateWindows =
    process.platform === "win32" &&
    (layoutMode === "sticky" || layoutMode === "tabs") &&
    layoutMode !== previousLayoutMode;
  if (willRecreateWindows) {
    const outcomes = await flushEditorWindows();
    if (!(await confirmFlushOutcomes(outcomes, getPrimaryEntry()?.window))) {
      return previousLayoutMode;
    }
  }
  const nextLayoutMode = store.updateLayoutMode(layoutMode);
  const activeNoteId = options.activeNoteId;

  if (previousLayoutMode === nextLayoutMode) {
    buildMenu();
    syncWindowsForLayoutMode(activeNoteId, {
      reopenClosedStickyWindows: nextLayoutMode === "sticky",
    });
    broadcastLayoutMode(nextLayoutMode);
    broadcastNotesChanged();
    return nextLayoutMode;
  }

  // Every open window shows its loading cover (LayoutTransitionOverlay) until the switch ends.
  // Windows that stay take the new layout from main when they may change (`layout-mode:changed`);
  // windows that close keep theirs.
  const transition = {
    sourceMode: previousLayoutMode,
    targetMode: nextLayoutMode,
    noteCount: store.listNotes().length,
  };
  broadcastLayoutModeTransition({ phase: "start", ...transition });
  try {
    if (nextLayoutMode === "sticky") {
      clearClosedStickyWindows();
    }
    buildMenu();
    if (willRecreateWindows) {
      await recreateWindowsForLayoutMode(activeNoteId, {
        flushEditors: false,
        arrangeStickyWindows: nextLayoutMode === "sticky",
        revealOnPaint: true,
      });
    } else if (nextLayoutMode === "sticky") {
      await switchToStickyLayout();
    } else {
      await switchToTabsLayout(activeNoteId);
    }
    broadcastNotesChanged();
    return nextLayoutMode;
  } finally {
    broadcastLayoutModeTransition({ phase: "finish", ...transition });
  }
}

// Puts every open sticky note on a grid from the top left of the primary display's work area and
// stores the places, so the windows a layout switch opens open there. Notes closed by hand get no
// place. Returns each placed note's bounds by note id.
function placeNotesOnStickyGrid(notes) {
  const placed = new Map();
  const visibleNotes = notes.filter(
    (note) => !store.isStickyWindowClosed(note.id),
  );
  if (visibleNotes.length === 0) {
    return placed;
  }

  const workArea = screen.getPrimaryDisplay().workArea;
  const availableWidth = Math.max(
    STICKY_WINDOW_WIDTH,
    workArea.width - STICKY_WINDOW_MARGIN * 2,
  );
  const columns = Math.max(
    1,
    Math.min(
      visibleNotes.length,
      Math.floor(
        (availableWidth + STICKY_WINDOW_GAP) /
          (STICKY_WINDOW_WIDTH + STICKY_WINDOW_GAP),
      ),
    ),
  );

  visibleNotes.forEach((note, index) => {
    const row = Math.floor(index / columns);
    const column = index % columns;
    const bounds = {
      x: workArea.x +
        STICKY_WINDOW_MARGIN +
        column * (STICKY_WINDOW_WIDTH + STICKY_WINDOW_GAP),
      y: workArea.y +
        STICKY_WINDOW_MARGIN +
        row * (STICKY_WINDOW_HEIGHT + STICKY_WINDOW_GAP),
      width: STICKY_WINDOW_WIDTH,
      height: STICKY_WINDOW_HEIGHT,
    };

    placed.set(note.id, bounds);
  });
  store.updateBoundsOfNotes(placed);
  return placed;
}

function buildMenu() {
  const isTabsMode = store?.getLayoutMode?.() !== "sticky";
  const template = [
    {
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        {
          label: getMenuItemLabel("Settings…", "preferences"),
          accelerator:
            process.platform === "win32"
              ? undefined
              : getMenuAccelerator("preferences"),
          enabled: isTabsMode,
          click: openPreferences,
        },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [
        {
          label: "New Tab",
          accelerator: isTabsMode ? getMenuAccelerator("newSession") : undefined,
          click: requestNewNoteWindow,
        },
        {
          label: "New Note",
          accelerator: isTabsMode ? getMenuAccelerator("newNote") : undefined,
          click: requestNewNoteWindow,
        },
        { type: "separator" },
        {
          label: isTabsMode ? "Close Tab" : "Close Window",
          accelerator: getMenuAccelerator("closeWindow"),
          click: closeFocusedTabOrWindow,
        },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        {
          label: "Toggle Table of Contents",
          accelerator: getMenuAccelerator("toggleTableOfContents"),
          click: toggleTableOfContents,
        },
        { type: "separator" },
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
      ],
    },
    {
      label: "Window",
      submenu: [
        {
          label: "Show All NotePanes",
          accelerator: "CommandOrControl+Shift+0",
          click: showAllNotes,
        },
        {
          label: "Cycle Through NotePanes",
          accelerator: "CommandOrControl+`",
          click: focusNextWindow,
        },
        {
          label: "Toggle Tabs / Sticky Mode",
          accelerator: getMenuAccelerator("toggleLayoutMode"),
          click: () => {
            const nextMode = store.getLayoutMode() === "tabs" ? "sticky" : "tabs";
            void updateLayoutMode(nextMode);
          },
        },
        {
          label: "Toggle Always On Top",
          accelerator: getMenuAccelerator("toggleAlwaysOnTop"),
          click: toggleFocusedAlwaysOnTop,
        },
        { type: "separator" },
        { role: "minimize" },
        { role: "front" },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function toggleTableOfContents() {
  const editorPreferences = store?.getEditorPreferences?.();
  if (!editorPreferences) {
    return;
  }

  const nextEditorPreferences = store.updateEditorPreferences({
    ...editorPreferences,
    showTableOfContents: !editorPreferences.showTableOfContents,
  });
  buildMenu();
  broadcastEditorPreferences(nextEditorPreferences);
}

function getMenuShortcut(commandId) {
  const editorPreferences = store?.getEditorPreferences?.();
  if (editorPreferences?.keyboardShortcutEnabled?.[commandId] === false) {
    return undefined;
  }

  const shortcut =
    editorPreferences?.keyboardShortcuts?.[commandId] ??
    DEFAULT_KEYBOARD_SHORTCUTS[commandId];

  return typeof shortcut === "string" && shortcut.trim() ? shortcut : undefined;
}

function getMenuAccelerator(commandId) {
  const shortcut = getMenuShortcut(commandId);
  return shortcut ? electronAcceleratorForShortcut(shortcut) : undefined;
}

function getMenuItemLabel(label, commandId) {
  if (process.platform !== "win32") {
    return label;
  }

  const shortcut = getMenuShortcut(commandId);
  return shortcut ? `${label}\t${formatWindowsShortcutLabel(shortcut)}` : label;
}

function formatWindowsShortcutLabel(shortcut) {
  return shortcut
    .split("+")
    .map((token) => {
      if (token === "Mod" || token === "CommandOrControl") {
        return "Ctrl";
      }
      if (token === "Comma" || token === "comma") {
        return ",";
      }
      return token;
    })
    .join("+");
}

function electronAcceleratorForShortcut(shortcut) {
  if (typeof shortcut !== "string" || shortcut.trim() === "") {
    return undefined;
  }

  return shortcut
    .split("+")
    .map((token) => {
      if (token === "Mod") {
        return "CommandOrControl";
      }
      if (token === "ArrowLeft") {
        return "Left";
      }
      if (token === "ArrowRight") {
        return "Right";
      }
      if (token === "ArrowUp") {
        return "Up";
      }
      if (token === "ArrowDown") {
        return "Down";
      }
      if (token === "=") {
        return "Plus";
      }
      return token;
    })
    .join("+");
}

function persistWindowBounds(window) {
  if (!window || window.isDestroyed()) {
    return;
  }

  const entry = windows.get(window.id);
  if (!entry) {
    return;
  }

  // Runs from window and app event handlers, where an exception would surface
  // as Electron's uncaught-exception dialog. Losing one bounds update is fine.
  try {
    if (entry.primary) {
      store.updateTabsWindowBounds(window.getBounds());
    } else {
      store.updateBounds(entry.noteId, window.getBounds());
    }
  } catch (error) {
    console.error("[NotePane] Failed to save window bounds:", error);
  }
}

function getNoteIdForWebContents(webContents) {
  const window = BrowserWindow.fromWebContents(webContents);
  if (!window) {
    return null;
  }

  return windows.get(window.id)?.noteId ?? null;
}

function installIpcHandlers() {
  ipcMain.handle("notes:get-current-id", (event) => {
    return getNoteIdForWebContents(event.sender);
  });

  ipcMain.handle("app-theme:get", () => {
    return store.getAppTheme();
  });

  // Preferences > About: what is running, and a check for a newer release.
  ipcMain.handle("app:info", () => ({
    version: app.getVersion(),
    electronVersion: process.versions.electron,
    chromiumVersion: process.versions.chrome,
    updateMode,
  }));

  ipcMain.handle("app:check-for-updates", async () => {
    if (!appUpdates) {
      return { status: "off", mode: updateMode };
    }
    try {
      const latestVersion = await appUpdates.checkNow();
      if (!latestVersion) {
        return { status: "error", mode: updateMode, message: "No published release was found." };
      }
      const status = compareVersions(latestVersion, app.getVersion()) > 0 ? "available" : "up-to-date";
      return { status, mode: updateMode, version: status === "available" ? latestVersion : app.getVersion() };
    } catch (error) {
      return { status: "error", mode: updateMode, message: String(error?.message ?? error) };
    }
  });

  // The Mac self-updater's state, the yes to a release on offer, "Restart to update", and the
  // release page for a download by hand.
  ipcMain.handle("app-update:get-state", () => selfUpdater?.getState() ?? { status: "off" });
  ipcMain.handle("app-update:download", () => void selfUpdater?.downloadOffered());
  ipcMain.handle("app-update:install", () => installAppUpdate());
  ipcMain.handle("app-update:open-release", (_event, version) => {
    if (typeof version === "string" && /^\d+\.\d+\.\d+/.test(version)) {
      openReleasePage(version);
    }
  });

  // The release notes since the version this device last ran, once per launch, to the first
  // window that asks; a sticky window opened from the tabs layout gets nothing.
  ipcMain.handle("app:take-whats-new", async (event) => {
    if (!whatsNewPending || getDetachedStickyEntry(event.sender)) {
      return null;
    }
    const { change, releases } = whatsNewPending;
    whatsNewPending = null;
    return { ...change, releases: await releases, url: `${RELEASES_URL}/tag/v${change.to}` };
  });

  // Yes once per launch, to the first window that asks, when the app opens in Tabs mode with
  // Settings > Look > Theme > Show intro on launch on. A sticky window, a window opened later or a
  // reload gets no. Asked synchronously (preload's takeLaunchIntro), so the renderer's first
  // frame already has the intro over the app.
  ipcMain.on("app:take-launch-intro", (event) => {
    if (launchIntroTaken) {
      event.returnValue = false;
      return;
    }
    launchIntroTaken = true;
    event.returnValue =
      (!quietTestMode || launchIntroInTests) &&
      !getDetachedStickyEntry(event.sender) &&
      store.getLayoutMode() === "tabs" &&
      store.getEditorPreferences().launchIntro !== false;
  });

  // The renderer has drawn its note in this layout (src/hooks/useWindowPaintReport.js); a layout
  // switch waits for it before it shows the window (waitForWindowPainted).
  ipcMain.on("window:painted", (event, layoutMode) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || window.isDestroyed()) {
      return;
    }
    window.__notepanePaintedLayoutMode = layoutMode;
    window.emit("notepane:painted", layoutMode);
  });

  ipcMain.handle("app-theme:update", (_event, payload) => {
    const appTheme = store.updateAppTheme(payload);
    broadcastAppTheme(appTheme);
    return appTheme;
  });

  // A window keeps the app's layout, except a note opened as a sticky window from the tabs
  // layout, which stays sticky while the app stays in tabs.
  ipcMain.handle("layout-mode:get", (event) => {
    return getDetachedStickyEntry(event.sender) ? "sticky" : store.getLayoutMode();
  });

  ipcMain.handle("layout-mode:update", async (_event, layoutMode) => {
    // Switching such a window to tabs puts its note back into the tabs window; the app's layout
    // does not change.
    const detachedEntry = getDetachedStickyEntry(_event.sender);
    if (detachedEntry) {
      if (layoutMode === "tabs") {
        void dockStickyWindowIntoTabs(detachedEntry);
      }
      return "sticky";
    }
    return updateLayoutMode(layoutMode, {
      activeNoteId: getNoteIdForWebContents(_event.sender),
    });
  });

  ipcMain.handle("editor-preferences:get", () => {
    return store.getEditorPreferences();
  });

  ipcMain.handle("editor-preferences:update", (_event, payload) => {
    const editorPreferences = store.updateEditorPreferences(payload);
    buildMenu();
    broadcastEditorPreferences(editorPreferences);
    // Turning on automatic downloads also takes the release already on offer.
    if (editorPreferences.autoDownloadUpdates) {
      void selfUpdater?.downloadOffered();
    }
    return editorPreferences;
  });

  // Cmd/Ctrl+= and -: one zoom step from the stored zoom, so presses that come faster than the
  // windows hear back each take their own step, in order.
  ipcMain.handle("app-zoom:step", (_event, direction) => {
    const current = store.getEditorPreferences();
    if (direction !== 1 && direction !== -1) {
      return current;
    }
    const editorPreferences = store.updateEditorPreferences({
      ...current,
      appZoom: stepAppZoom(current.appZoom, direction),
    });
    broadcastEditorPreferences(editorPreferences);
    return editorPreferences;
  });

  ipcMain.handle("notes:get", (event, noteId) => {
    const resolvedNoteId = noteId || getNoteIdForWebContents(event.sender);
    return resolvedNoteId ? store.getNote(resolvedNoteId) : null;
  });

  ipcMain.handle("notes:list", () => {
    return store.listNotes();
  });

  ipcMain.handle("trash:list", () => {
    return store.listTrash();
  });

  ipcMain.handle("notes:create", (event, creationOptions) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const layoutMode = store.getLayoutMode();
    const note = createNoteForLayoutMode(
      window?.getBounds() ?? nextWindowBounds(),
      layoutMode,
      creationOptions,
    );
    if (layoutMode === "sticky") {
      createWindow(note);
    }
    broadcastNotesChanged({ activeNote: note });
    return note;
  });

  ipcMain.handle("notes:reorder", (event, noteIds) => {
    const result = store.reorderNotes(noteIds);
    const currentNoteId = getNoteIdForWebContents(event.sender);
    const activeNote =
      (currentNoteId ? store.getNote(currentNoteId) : null) ??
      getMainTabsNote();

    broadcastNotesChanged({ activeNote });

    return {
      ...result,
      activeNote,
    };
  });

  ipcMain.handle("notes:delete", (event, noteId) => {
    if (typeof noteId !== "string") {
      return {
        deleted: false,
        notes: store.listNotes(),
        trash: store.listTrash(),
        activeNote: null,
      };
    }

    const currentNoteId = getNoteIdForWebContents(event.sender);
    const currentNoteBeforeDelete = currentNoteId
      ? store.getNote(currentNoteId)
      : null;
    const result = store.deleteNote(noteId);
    const nextActiveNote =
      noteId === currentNoteId
        ? result.activeNote
        : currentNoteBeforeDelete ?? result.activeNote;

    const window = BrowserWindow.fromWebContents(event.sender);
    const senderEntry = window ? windows.get(window.id) : null;
    if (nextActiveNote && senderEntry?.primary && noteId === currentNoteId) {
      senderEntry.noteId = nextActiveNote.id;
    }

    for (const entry of getEntriesForNote(noteId)) {
      closeWindowEntry(entry);
    }
    syncWindowsForLayoutMode(nextActiveNote?.id);
    broadcastNotesChanged({ activeNote: nextActiveNote });

    return {
      ...result,
      activeNote: nextActiveNote,
    };
  });

  ipcMain.handle("trash:restore", (event, noteId) => {
    const result = typeof noteId === "string"
      ? store.restoreNote(noteId)
      : {
          restored: false,
          note: null,
          notes: store.listNotes(),
          trash: store.listTrash(),
          activeNote: null,
        };

    const restoredNote = result.restored ? result.note : null;
    const currentNoteId = getNoteIdForWebContents(event.sender);
    const activeNote =
      (currentNoteId ? store.getNote(currentNoteId) : null) ??
      getMainTabsNote() ??
      restoredNote;

    if (restoredNote) {
      syncWindowsForLayoutMode(activeNote?.id, {
        reopenClosedStickyWindows: true,
      });
    }
    broadcastNotesChanged({ activeNote });

    return {
      ...result,
      activeNote,
    };
  });

  ipcMain.handle("trash:purge", (event, noteId) => {
    const purged = typeof noteId === "string" ? store.getStoredNote(noteId) : null;
    if (purged?.trashedAt) {
      // The intent to delete it on every device is written before the note goes (6.1).
      syncEngine?.recordPurge(purged);
    }
    const result = typeof noteId === "string"
      ? store.purgeNote(noteId)
      : {
          deleted: false,
          notes: store.listNotes(),
          trash: store.listTrash(),
        };
    const currentNoteId = getNoteIdForWebContents(event.sender);
    const activeNote =
      (currentNoteId ? store.getNote(currentNoteId) : null) ??
      getMainTabsNote();

    broadcastNotesChanged({ activeNote });

    return {
      ...result,
      activeNote,
    };
  });

  // Opens one note in its own sticky window while the app stays in the tabs layout. The tabs
  // window moves off the note first, so one note is never open in two editors.
  ipcMain.handle("notes:open-sticky", (_event, noteId) => {
    const note = typeof noteId === "string" ? store.getNote(noteId) : null;
    if (!note || store.getLayoutMode() !== "tabs") {
      return null;
    }

    const window = ensureWindowForNote(note);
    const entry = windows.get(window?.id);
    if (!entry) {
      return null;
    }
    entry.detachedSticky = true;
    presentWindow(window);
    return note;
  });

  ipcMain.handle("notes:activate", (event, noteId) => {
    const note = typeof noteId === "string" ? store.getNote(noteId) : null;
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!note || !window) {
      return null;
    }

    const entry = windows.get(window.id);
    // The note is open in its own sticky window: that window comes forward and the tabs window
    // stays on its note.
    const detachedEntry = entry?.primary
      ? getEntriesForNote(note.id).find((candidate) => candidate.detachedSticky)
      : null;
    if (detachedEntry) {
      presentWindow(detachedEntry.window);
      return store.getNote(entry.noteId);
    }
    if (
      store.getLayoutMode() === "sticky" &&
      entry &&
      !entry.primary &&
      entry.noteId &&
      entry.noteId !== note.id
    ) {
      return store.getNote(entry.noteId);
    }

    if (entry?.noteId) {
      persistWindowBounds(window);
      entry.noteId = note.id;
      // Moving to another note uploads what was written in the last one (3.3).
      void syncEngine?.flush();
    }

    return note;
  });

  ipcMain.handle("notes:reveal", (_event, payload) => {
    const note = typeof payload?.noteId === "string" ? store.getNote(payload.noteId) : null;
    if (!note) {
      return null;
    }

    let window;
    if (store.getLayoutMode() === "sticky") {
      setStickyWindowClosed(note.id, false);
      window = ensureWindowForNote(note);
    } else {
      window = ensureTabsWindow(note.id);
    }
    if (!window || window.isDestroyed()) {
      return null;
    }

    pendingFindQueries.set(window.id, {
      noteId: note.id,
      query: typeof payload?.query === "string" ? payload.query : "",
    });
    // Sent even while loading: a renderer that has not subscribed yet drops
    // it and pulls the query on startup instead, so neither path misses it.
    window.webContents.send("find:open");
    presentWindow(window);
    return note;
  });

  ipcMain.handle("find:take-pending", (event) => {
    const windowId = BrowserWindow.fromWebContents(event.sender)?.id;
    const request = pendingFindQueries.get(windowId);
    if (!request) {
      return null;
    }
    pendingFindQueries.delete(windowId);
    return request.noteId === getNoteIdForWebContents(event.sender) ? request : null;
  });

  ipcMain.on("notes:flush-done", (event, requestId, result) => {
    const pending = pendingEditorFlushes.get(requestId);
    if (pending && pending.webContents === event.sender) {
      pending.finish(result?.ok === false ? "failed" : "done");
    }
  });

  ipcMain.handle("notes:save-content", (event, payload) => {
    const resolvedNoteId =
      payload?.noteId || getNoteIdForWebContents(event.sender);
    if (!resolvedNoteId) {
      return null;
    }

    if (normalizeBlocksJSON(payload?.blocksJSON) === null) {
      throw new Error("The note content to save is not a valid block list.");
    }
    const senderEntry = windows.get(BrowserWindow.fromWebContents(event.sender)?.id);
    if (senderEntry && senderEntry.generation !== store.getGeneration()) {
      throw new Error("The workspace was replaced; this window's content is stale.");
    }

    if (!store.getStoredNote(resolvedNoteId)) {
      // Deleted for good on another device while this editor had it open: the edit calls that
      // deletion off and the note comes back (design 6.1), so the save is never dropped.
      syncEngine?.reviveDeleted(resolvedNoteId);
    }
    const previousNote = store.getNote(resolvedNoteId);
    const previousTitle = previousNote?.title;
    const wasTemplateSeed = previousNote?.seedDemoContent === true;
    // `baseBodyHash` is the bodyHash of the content the editor took in last; a save on top of an
    // older body is merged with what arrived since (design 5.3).
    const { note, merged } = store.saveEditorContent({
      noteId: resolvedNoteId,
      blocksJSON: payload?.blocksJSON,
      markdown: payload?.markdown,
      baseBodyHash: payload?.baseBodyHash,
    });

    if (note) {
      // The note being typed in: its upload waits for the typing to pause.
      syncEngine?.noteChanged(resolvedNoteId);
    }
    if (note && (note.title !== previousTitle || wasTemplateSeed || merged)) {
      broadcastNotesChanged({ activeNote: note });
    }

    return merged ? { note, merged: true } : note;
  });

  ipcMain.handle("notes:update-appearance", (event, payload) => {
    const resolvedNoteId =
      payload?.noteId || getNoteIdForWebContents(event.sender);
    if (!resolvedNoteId) {
      return null;
    }

    // The store changes only the fields the payload carries. A colour change sends no
    // `titleManuallyEdited`, and passing it as undefined would clear a title named by hand.
    const note = store.updateAppearance(resolvedNoteId, payload);

    if (note) {
      broadcastNotesChanged({ activeNote: note });
    }

    return note;
  });

  ipcMain.handle("folders:list", () => {
    return store.listFolders();
  });

  // Folder changes keep every window's open note, so they broadcast without one.
  ipcMain.handle("folders:create", (_event, payload) => {
    const folder = store.createFolder(payload);
    broadcastNotesChanged();
    return folder;
  });

  ipcMain.handle("folders:update", (_event, payload) => {
    const folder = store.updateFolder(payload);
    if (folder) {
      broadcastNotesChanged();
    }
    return folder;
  });

  ipcMain.handle("folders:delete", (_event, folderId) => {
    const folder = store.getFolder(folderId);
    if (folder) {
      syncEngine?.recordFolderDelete(folder);
    }
    const deleted = store.deleteFolder(folderId);
    if (deleted) {
      broadcastNotesChanged();
    }
    return deleted;
  });

  ipcMain.handle("folders:move", (_event, payload) => {
    const folders = store.moveFolder(payload);
    broadcastNotesChanged();
    return folders;
  });

  ipcMain.handle("notes:set-folder", (_event, payload) => {
    const note = store.setNoteFolder(payload);
    if (note) {
      broadcastNotesChanged({ activeNote: note });
    }
    return note;
  });

  // Organize notes and its Undo (electron/noteBatch.cjs): many changes, one broadcast. The window
  // keeps its note unless the batch moved it to Trash, then shows the first note left, as a move
  // to Trash from the tab does.
  ipcMain.handle("notes:apply-batch", (event, ops) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const currentNoteId = getNoteIdForWebContents(event.sender);
    const result = applyNoteBatch(store, ops, {
      bounds: window?.getBounds() ?? nextWindowBounds(),
      onPurge: (note) => syncEngine?.recordPurge(note),
      onFolderDelete: (folder) => syncEngine?.recordFolderDelete(folder),
    });
    const activeNote = (currentNoteId ? store.getNote(currentNoteId) : null) ?? getMainTabsNote();
    const senderEntry = window ? windows.get(window.id) : null;
    if (senderEntry && activeNote && !store.getNote(senderEntry.noteId)) {
      senderEntry.noteId = activeNote.id;
    }
    syncWindowsForLayoutMode(activeNote?.id, { reopenClosedStickyWindows: result.restored.length > 0 });
    broadcastNotesChanged({ activeNote });
    return { undo: result.undo, created: result.created, activeNote };
  });

  ipcMain.handle("notes:set-tags", (_event, payload) => {
    const note = store.setNoteTags(payload);
    if (note) {
      broadcastNotesChanged({ activeNote: note });
    }
    return note;
  });

  ipcMain.handle("notes:set-ai-excluded", (_event, payload) => {
    const note = store.setNoteAiExcluded(payload);
    if (note) {
      broadcastNotesChanged({ activeNote: note });
    }
    return note;
  });

  ipcMain.handle("notes:versions:list", (event, noteId) => {
    const resolvedNoteId = noteId || getNoteIdForWebContents(event.sender);
    return resolvedNoteId ? store.listNoteVersions(resolvedNoteId) : [];
  });

  ipcMain.handle("notes:versions:create", (event, payload) => {
    const resolvedNoteId = payload?.noteId || getNoteIdForWebContents(event.sender);
    return resolvedNoteId ? store.createNoteVersion(resolvedNoteId, payload) : null;
  });

  ipcMain.handle("notes:versions:restore", (event, payload) => {
    const resolvedNoteId = payload?.noteId || getNoteIdForWebContents(event.sender);
    const note = resolvedNoteId
      ? store.restoreNoteVersion(resolvedNoteId, payload?.versionId)
      : null;
    if (note) broadcastNotesChanged({ activeNote: note });
    return note;
  });

  ipcMain.handle("export:note", async (event, payload) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) {
      throw new Error("No active window found for export.");
    }

    const title = sanitizeFileName(payload?.title, "notepane-note");
    const type = payload?.type ?? "pdf";
    if (type === "md") {
      if (typeof payload?.markdown !== "string") {
        throw new Error("Markdown export content is missing.");
      }
      const frontMatter = payload.frontMatter
        ? buildFrontMatter({ title: payload.title, ...payload.frontMatter })
        : "";
      const filePath = await chooseSavePath({
        window,
        defaultName: `${title}.md`,
        dialogTitle: "Export note as Markdown",
        filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
      });
      if (!filePath) {
        return { canceled: true, filePath: null };
      }
      // Pictures go inside the file unless asked into the folder; attached files always go there.
      const folderName = `${path.basename(filePath, path.extname(filePath))} files`;
      const { markdown, files } = externalizeMarkdownAssets(payload.markdown, {
        assets: store.assets,
        folderName,
        inlineImages: payload.images !== "folder",
      });
      fs.writeFileSync(filePath, frontMatter + markdown);
      if (files.length > 0) {
        const folderPath = path.join(path.dirname(filePath), folderName);
        fs.mkdirSync(folderPath, { recursive: true });
        for (const file of files) {
          fs.writeFileSync(path.join(folderPath, file.name), file.buffer);
        }
      }
      return { canceled: false, filePath };
    }

    if (type === "html" || type === "png") {
      if (typeof payload?.html !== "string") {
        throw new Error("HTML export content is missing.");
      }
      const page = buildHtmlDocument({
        title: payload.title,
        bodyHtml: store.assets.inlineAssetUrls(payload.html),
        colors: payload.colors ?? null,
      });
      if (type === "html") {
        return saveBuffer({
          window,
          buffer: Buffer.from(page, "utf8"),
          defaultName: `${title}.html`,
          dialogTitle: "Export note as HTML",
          filters: [{ name: "HTML", extensions: ["html", "htm"] }],
        });
      }
      const buffer = await renderHtmlToPng(BrowserWindow, page, {
        scale: payload.scale === 1 ? 1 : 2,
        tempDirectory: path.join(app.getPath("temp"), "NotePane"),
      });
      return saveBuffer({
        window,
        buffer,
        defaultName: `${title}.png`,
        dialogTitle: "Export note as an image",
        filters: [{ name: "PNG image", extensions: ["png"] }],
      });
    }

    throw new Error("Unsupported note export format.");
  });

  // A PDF in two steps, so the window is back to normal before the save dialog shows: the
  // renderer lays the note out for print, `export:print-pdf` prints it and keeps the PDF for that
  // window, the renderer restores its layout, and `export:save-pdf` asks where to save it.
  ipcMain.handle("export:print-pdf", async (event, payload) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) {
      throw new Error("No active window found for export.");
    }
    const pageSize = payload?.pageSize === "Letter" ? "Letter" : payload?.pageSize === "A4" ? "A4" : null;
    const buffer = await window.webContents.printToPDF({
      printBackground: true,
      ...(pageSize ? { pageSize } : { preferCSSPageSize: true }),
      margins: { marginType: "none" },
    });
    if (!printedPdfs.has(event.sender.id)) {
      event.sender.once("destroyed", () => printedPdfs.delete(event.sender.id));
    }
    printedPdfs.set(event.sender.id, { buffer, title: sanitizeFileName(payload?.title, "notepane-note") });
  });

  ipcMain.handle("export:save-pdf", async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const printed = printedPdfs.get(event.sender.id);
    printedPdfs.delete(event.sender.id);
    if (!window || !printed) {
      throw new Error("There is no printed PDF to save.");
    }
    return saveBuffer({
      window,
      buffer: printed.buffer,
      defaultName: `${printed.title}.pdf`,
      dialogTitle: "Export note as PDF",
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
  });

  // A folder or every note as Markdown or HTML, one file per note, into a folder the user picks.
  // Entries come from the renderer already converted; folders inside become sub-folders.
  ipcMain.handle("export:notes", async (event, payload) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) {
      throw new Error("No active window found for export.");
    }
    if (!(await confirmMissingAttachments(window))) {
      return { canceled: true, count: 0 };
    }
    const format = payload?.format === "html" ? "html" : "md";
    const entries = Array.isArray(payload?.entries) ? payload.entries : [];
    const parent = await chooseExportDirectory(window);
    if (!parent) {
      return { canceled: true, count: 0 };
    }
    const directory = path.join(parent, sanitizeFileName(payload?.folderName, "NotePane"));
    const files = entries.map((entry) => {
      const fileTitle = sanitizeFileName(entry?.title, "Untitled");
      const folder = entry?.folder ? sanitizeFileName(entry.folder, "Folder") : null;
      if (format === "html") {
        return {
          folder,
          fileName: `${fileTitle}.html`,
          content: buildHtmlDocument({ title: entry?.title, bodyHtml: store.assets.inlineAssetUrls(String(entry?.content ?? "")) }),
        };
      }
      const frontMatter = payload?.frontMatter ? buildFrontMatter({ title: entry?.title, ...entry }) : "";
      // Pictures go inside each file unless asked into its folder; attached files always go there.
      const assetFolder = `${fileTitle} files`;
      const { markdown, files: assetFiles } = externalizeMarkdownAssets(entry?.content, {
        assets: store.assets,
        folderName: assetFolder,
        inlineImages: payload?.images !== "folder",
      });
      return {
        folder,
        fileName: `${fileTitle}.md`,
        content: frontMatter + markdown,
        extraFiles: assetFiles.map((file) => ({ folder: assetFolder, ...file })),
      };
    });
    const written = writeExportEntries(directory, files);
    return { canceled: false, count: written.length, directory };
  });

  ipcMain.handle("backup:export", async (event) => withBackupOperation(async () => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) {
      throw new Error("No active window found for backup export.");
    }

    await flushEditorWindows();
    if (!(await confirmMissingAttachments(window))) {
      return { canceled: true, filePath: null, summary: null };
    }
    const backup = store.createBackup({ appVersion: app.getVersion() });
    const defaultName = `NotePane Backup ${formatBackupTimestamp(new Date())}.notepane`;
    const result = await saveBuffer({
      window,
      buffer: Buffer.from(JSON.stringify(backup, null, 2), "utf8"),
      defaultName,
      dialogTitle: "Export NotePane backup",
      filters: [{ name: "NotePane Backup", extensions: ["notepane"] }],
    });

    return {
      ...result,
      summary: result.canceled ? null : store.inspectBackup(backup),
    };
  }));

  ipcMain.handle("backup:import", async (event) => withBackupOperation(async () => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) {
      throw new Error("No active window found for backup import.");
    }

    const selection = await selectBackupFile(window);
    if (selection.canceled || !selection.filePath) {
      return { canceled: true, imported: false };
    }

    const backup = readBackupFile(selection.filePath);
    const summary = store.inspectBackup(backup);
    // While sync is on, a backup only adds notes (design 6.5): replacing everything would be
    // taken as deleting on every device.
    const additive = syncEngine?.isConnected() === true;
    const confirmation = backupImportConfirmOverride === "1"
      ? { response: 0 }
      : await dialog.showMessageBox(window, additive
        ? {
          type: "question",
          title: "Import NotePane backup?",
          message: "Add the notes from this backup?",
          detail:
            `Sync is on, so notes in the backup are added and nothing here is replaced or removed. ` +
            "A note that differs from the one here comes in as a copy named \"(imported)\". " +
            "To replace everything with the backup, disconnect sync first.",
          buttons: ["Add notes", "Cancel"],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        }
        : {
          type: "warning",
          title: "Import NotePane backup?",
          message: "Replace the current NotePane workspace?",
          detail:
            `${summary.noteCount} active note${summary.noteCount === 1 ? "" : "s"} and ` +
            `${summary.trashCount} trash item${summary.trashCount === 1 ? "" : "s"} will be imported. ` +
            "Your current workspace will be backed up automatically first.",
          buttons: ["Import backup", "Cancel"],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        });
    if (confirmation.response !== 0) {
      return { canceled: true, imported: false, summary };
    }

    const flushOutcomes = await flushEditorWindows();
    if (!(await confirmFlushOutcomes(flushOutcomes, getPrimaryEntry()?.window))) {
      return { canceled: true, imported: false, summary };
    }
    const automaticBackupPath = path.join(
      app.getPath("userData"),
      "Backups",
      `Before import ${formatBackupTimestamp(new Date())}.notepane`,
    );
    if (additive) {
      const addedSummary = store.importBackupAdditively(backup, {
        appVersion: app.getVersion(),
        automaticBackupPath,
        isDeletedNoteId: (noteId) => syncEngine.isDeletedNoteId(noteId),
      });
      broadcastNotesChanged();
      buildMenu();
      return {
        canceled: false,
        imported: true,
        summary: addedSummary,
        automaticBackupPath,
      };
    }
    const restoredSummary = store.restoreBackup(backup, {
      appVersion: app.getVersion(),
      automaticBackupPath,
    });
    const activeNote = store.listNotes()[0];
    clearClosedStickyWindows();

    setTimeout(async () => {
      if (!activeNote) {
        return;
      }
      try {
        // Edits were flushed before the restore. Flushing again now would
        // write the old windows' content over the restored notes.
        await recreateWindowsForLayoutMode(activeNote.id, {
          persistExistingBounds: false,
          flushEditors: false,
        });
        buildMenu();
      } catch (error) {
        console.error("[NotePane] Failed to reopen windows after backup import:", error);
      }
    }, 50);

    return {
      canceled: false,
      imported: true,
      summary: restoredSummary,
      automaticBackupPath,
    };
  }));

  // Device sync (design 2단계): the Sync page, the header status and the choices it asks for.
  ipcMain.handle("sync:get-status", () => syncEngine.getStatus());
  ipcMain.handle("sync:connect", (_event, payload) =>
    runSyncAction(() => syncEngine.connect({ startEmpty: payload?.startEmpty === true })));
  ipcMain.handle("sync:disconnect", () => runSyncAction(async () => {
    await flushEditorWindows();
    return syncEngine.disconnect();
  }));
  ipcMain.handle("sync:sync-now", () => runSyncAction(async () => {
    await flushEditorWindows();
    return syncEngine.syncNow();
  }));
  ipcMain.handle("sync:list-devices", () => syncEngine.listDevices());
  ipcMain.handle("sync:remove-device", (_event, deviceId) =>
    runSyncAction(() => syncEngine.removeDevice(String(deviceId ?? ""))));
  ipcMain.handle("sync:delete-drive-data", () => runSyncAction(() => syncEngine.deleteDriveData()));
  ipcMain.handle("sync:choose-version", (_event, payload) => runSyncAction(() => syncEngine.chooseVersion({
    noteId: String(payload?.noteId ?? ""),
    keep: String(payload?.keep ?? ""),
  })));
  ipcMain.handle("sync:show-recovery-code", () => syncEngine.showRecoveryCode());
  ipcMain.handle("sync:enter-recovery-code", (_event, code) =>
    runSyncAction(() => syncEngine.enterRecoveryCode(String(code ?? ""))));
  ipcMain.handle("sync:rotate-key", () => runSyncAction(() => syncEngine.rotateKey()));
  ipcMain.handle("sync:set-protection", (_event, on) => runSyncAction(() => syncEngine.setProtection(on === true)));
  ipcMain.handle("sync:confirm-code-saved", () => syncEngine.confirmCodeSaved());
  ipcMain.handle("sync:confirm-deletions", (_event, payload) =>
    runSyncAction(() => syncEngine.confirmDeletions({ deleteHere: payload?.deleteHere === true })));
  ipcMain.handle("sync:list-recently-deleted", () => syncEngine.listRecentlyDeleted());
  ipcMain.handle("sync:restore-deleted", (_event, noteId) =>
    runSyncAction(() => syncEngine.restoreDeleted(String(noteId ?? ""))));
  ipcMain.handle("sync:restore-sync-data", () => runSyncAction(() => syncEngine.restoreSyncData()));
  ipcMain.handle("sync:dismiss-prompt", () => syncEngine.dismissPrompt());
  ipcMain.handle("sync:dismiss-kept", (_event, noteId) => syncEngine.dismissKept(String(noteId ?? "")));
  ipcMain.handle("sync:show-safety-copy", () => {
    const safetyCopyPath = syncEngine.getStatus().joinResult?.safetyCopyPath;
    if (!safetyCopyPath || !fs.existsSync(safetyCopyPath)) {
      return { ok: false };
    }
    shell.showItemInFolder(safetyCopyPath);
    return { ok: true };
  });

  // Settings › AI and the answers it gives (docs/ai.md). An answer streams as `ai:event`
  // messages to the window that asked, tagged with its request ID.
  ipcMain.handle("ai:get-status", () => runAiAction(() => aiService.getStatus()));
  ipcMain.handle("ai:configure", (_event, patch) => runAiAction(() => aiService.configure(patch ?? {})));
  ipcMain.handle("ai:set-key", (_event, payload) =>
    runAiAction(() => aiService.setKey(String(payload?.provider ?? ""), payload?.key ?? null)));
  ipcMain.handle("ai:models", (_event, provider) => runAiAction(() => aiService.models(String(provider ?? ""))));
  ipcMain.handle("ai:usage", (_event, provider) => runAiAction(() => aiService.usage(String(provider ?? ""))));
  ipcMain.handle("ai:chatgpt-login", (_event, options) =>
    runAiAction(() => aiService.chatgptLogin({ anotherAccount: options?.anotherAccount === true })));
  ipcMain.handle("ai:chatgpt-cancel", () => runAiAction(() => aiService.chatgptCancelLogin()));
  ipcMain.handle("ai:chatgpt-logout", () => runAiAction(() => aiService.chatgptLogout()));
  // The pieces and the end travel on the one `ai:event` channel, in order: an invoke's reply is
  // not ordered after messages sent before it, so the end can't ride on the reply.
  ipcMain.handle("ai:ask", async (event, payload) => {
    const requestId = String(payload?.requestId ?? "");
    const controller = new AbortController();
    aiRequests.set(requestId, controller);
    const send = (message) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send("ai:event", { requestId, ...message });
      }
    };
    try {
      // A turn is text, or text and picture parts (AI chat): anything else in a part is dropped.
      const partOf = (part) => {
        if (part?.type === "image" && /^image\/[\w.+-]+$/.test(part.mediaType ?? "") && typeof part.data === "string") {
          return { type: "image", mediaType: part.mediaType, data: part.data };
        }
        if (part?.type === "file" && part.mediaType === "application/pdf" && typeof part.data === "string") {
          return { type: "file", mediaType: part.mediaType, data: part.data, name: String(part.name ?? "document.pdf") };
        }
        return { type: "text", text: String(part?.text ?? "") };
      };
      const messages = Array.isArray(payload?.messages)
        ? payload.messages
          .filter((message) => message?.role === "user" || message?.role === "assistant")
          .map((message) => ({
            role: message.role,
            content: Array.isArray(message.content) ? message.content.map(partOf) : String(message.content ?? ""),
          }))
        : null;
      for await (const item of aiService.ask({
        system: String(payload?.system ?? ""),
        user: String(payload?.user ?? ""),
        messages: messages?.length ? messages : null,
        signal: controller.signal,
      })) {
        send({ event: item });
      }
      send({ end: { ok: true } });
    } catch (error) {
      send({ end: { ok: false, error: serializeAiError(error) } });
    } finally {
      aiRequests.delete(requestId);
    }
  });
  ipcMain.handle("ai:cancel", (_event, requestId) => {
    aiRequests.get(String(requestId ?? ""))?.abort();
  });
  // A picture or file on the web that a note shows, for AI chat to send (the renderer's own fetch
  // would be stopped by the site's CORS rules). One request, at most AI_FETCH_LIMIT bytes.
  ipcMain.handle("ai:fetch-file", (_event, url) => runAiAction(async () => {
    const address = String(url ?? "");
    if (!/^https?:\/\//i.test(address)) {
      throw new AiError("ai_fetch_failed", "Only web addresses can be fetched");
    }
    const response = await net.fetch(address, { redirect: "follow" });
    if (!response.ok) {
      throw new AiError("ai_fetch_failed", `The site answered ${response.status}`);
    }
    if (Number(response.headers.get("content-length") ?? 0) > AI_FETCH_LIMIT) {
      throw new AiError("ai_fetch_failed", "The file is too large to send");
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > AI_FETCH_LIMIT) {
      throw new AiError("ai_fetch_failed", "The file is too large to send");
    }
    return { mediaType: (response.headers.get("content-type") ?? "").split(";")[0].trim(), data: bytes.toString("base64") };
  }));
  // The AI chat panel's conversation, kept on this device (local/ai-chat.json).
  ipcMain.handle("ai:chat-load", () => runAiAction(() => aiService.loadChat()));
  ipcMain.handle("ai:chat-save", (_event, chat) => runAiAction(() => aiService.saveChat(chat)));

  ipcMain.handle("assets:store", (_event, payload) => {
    const bytes = payload?.bytes;
    if (!(bytes instanceof Uint8Array)) {
      throw new Error("Missing asset bytes.");
    }
    const mimeType = typeof payload?.mimeType === "string" && payload.mimeType
      ? payload.mimeType
      : "application/octet-stream";
    return store.assets.put(Buffer.from(bytes), mimeType);
  });

  // Preferences > Background: picks a picture file, stores it as an asset and returns its
  // notepane-asset URL, or null when the dialog is cancelled.
  ipcMain.handle("look:pick-background", async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(window, {
      title: "Choose a background picture",
      properties: ["openFile"],
      filters: [{ name: "Images", extensions: Object.keys(BACKGROUND_MIME_BY_EXTENSION) }],
    });
    const filePath = result.canceled ? null : result.filePaths[0];
    if (!filePath) {
      return null;
    }
    const mimeType = BACKGROUND_MIME_BY_EXTENSION[path.extname(filePath).slice(1).toLowerCase()];
    if (!mimeType) {
      throw new Error("Choose a PNG, JPEG, WebP or GIF picture.");
    }
    if (fs.statSync(filePath).size > MAX_BACKGROUND_FILE_SIZE) {
      throw new Error("This picture is larger than the 32 MB background limit.");
    }
    const fitted = downscaleBackground(
      nativeImage,
      fs.readFileSync(filePath),
      mimeType,
      backgroundLongEdgeLimit(screen.getAllDisplays()),
    );
    return store.assets.put(fitted.buffer, fitted.mimeType);
  });

  ipcMain.handle("assets:save-url", async (event, payload) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const asset = await readAssetFromUrl(payload?.url, { assets: store.assets });
    const isImage = payload?.kind !== "file";
    const defaultName = sanitizeFileName(
      payload?.defaultName,
      `${isImage ? "image" : "file"}.${extensionForMime(asset.mimeType)}`,
    );

    return saveBuffer({
      window,
      buffer: asset.buffer,
      defaultName,
      dialogTitle: isImage ? "Save image" : "Save file",
      filters: isImage
        ? [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp"] }]
        : [{ name: "All files", extensions: ["*"] }],
    });
  });

  ipcMain.handle("assets:copy-image", async (_event, payload) => {
    const asset = await readAssetFromUrl(payload?.url, { assets: store.assets });
    const image = nativeImage.createFromBuffer(asset.buffer);
    if (image.isEmpty()) {
      throw new Error("Image could not be copied.");
    }
    clipboard.writeImage(image);
    return true;
  });

  // A web address opens in the browser; anything else opens as a copy in the default app of its
  // type (electron/assetOpen.cjs).
  ipcMain.handle("assets:open", async (_event, payload) => {
    const url = payload?.url;
    if (isWebUrl(url)) {
      await shell.openExternal(url);
      return true;
    }
    const filePath = await writeOpenableCopy(url, sanitizeFileName(payload?.name, "file"), {
      assets: store.assets,
      directory: path.join(app.getPath("temp"), "NotePane"),
    });
    const error = await shell.openPath(filePath);
    if (error) {
      throw new Error(error);
    }
    return true;
  });

  // Only a linked local file has a place of its own to show; the media check is the same as Open's.
  ipcMain.handle("assets:reveal", async (_event, payload) => {
    const url = payload?.url;
    if (typeof url !== "string" || !url.startsWith("file:")) {
      throw new Error("Only a linked file can be shown in Finder.");
    }
    await readAssetFromUrl(url);
    shell.showItemInFolder(fileURLToPath(url));
    return true;
  });

  // The preview image is stored as an asset, so a bookmark card never hot-links it.
  ipcMain.handle("bookmarks:fetch-metadata", async (_event, url) => {
    return await fetchBookmarkMetadata(url, {
      storeImage: (buffer, mimeType) => store.assets.put(buffer, mimeType),
    });
  });

  ipcMain.handle("fonts:list", async () => {
    return await listInstalledFonts();
  });

  ipcMain.handle("window:set-always-on-top", (event, alwaysOnTop) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) {
      return false;
    }

    window.setAlwaysOnTop(Boolean(alwaysOnTop));
    const entry = windows.get(window.id);
    if (entry) {
      saveAlwaysOnTop(entry, Boolean(alwaysOnTop));
    }
    return Boolean(alwaysOnTop);
  });

  ipcMain.handle("window:close-current", (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || window.isDestroyed()) {
      return false;
    }

    window.close();
    return true;
  });

  ipcMain.handle("window:move-by", (event, payload) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || (window.isMovable && !window.isMovable())) {
      return null;
    }

    const deltaX = Number(payload?.deltaX);
    const deltaY = Number(payload?.deltaY);
    if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) {
      return window.getBounds();
    }

    const [x, y] = window.getPosition();
    window.setPosition(
      Math.round(x + deltaX),
      Math.round(y + deltaY),
      false,
    );
    return window.getBounds();
  });
}

async function withBackupOperation(callback) {
  if (backupOperationInProgress) {
    throw new Error("Another backup operation is already in progress.");
  }

  backupOperationInProgress = true;
  try {
    return await callback();
  } finally {
    backupOperationInProgress = false;
  }
}

// Asks every note window to write its debounced content and appearance edits
// now, and resolves once each has confirmed, closed or timed out. Destroying a
// window skips the renderer's own unmount and pagehide flush, so callers that
// destroy windows or replace the workspace call this first.
function flushEditorWindows(timeoutMs = EDITOR_FLUSH_TIMEOUT_MS) {
  const targets = [...windows.values()]
    .map((entry) => entry.window)
    .filter((window) => !window.isDestroyed() && !window.webContents.isDestroyed());
  return Promise.all(
    targets.map((window) => requestEditorFlush(window.webContents, timeoutMs)),
  );
}

function requestEditorFlush(webContents, timeoutMs) {
  return new Promise((resolve) => {
    const requestId = nextEditorFlushRequestId;
    nextEditorFlushRequestId += 1;
    const finish = (outcome) => {
      clearTimeout(timer);
      pendingEditorFlushes.delete(requestId);
      webContents.removeListener("destroyed", onDestroyed);
      if (outcome === "timeout") {
        console.error("[NotePane] A window did not confirm its pending saves in time.");
      }
      resolve(outcome);
    };
    const onDestroyed = () => finish("destroyed");
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    pendingEditorFlushes.set(requestId, { webContents, finish });
    webContents.once("destroyed", onDestroyed);
    try {
      webContents.send("notes:flush-requested", requestId);
    } catch (error) {
      console.error("[NotePane] Failed to request pending saves:", error);
      finish("failed");
    }
  });
}

// Lets Electron tests drive the flush directly. The main-process global is not
// reachable from renderers.
globalThis.notepaneFlushEditorWindows = flushEditorWindows;

// Where an export goes: the test override folder, or the save dialog's choice (null if cancelled).
async function chooseSavePath({ window, defaultName, dialogTitle, filters }) {
  if (exportDirectoryOverride) {
    fs.mkdirSync(exportDirectoryOverride, { recursive: true });
    return path.join(exportDirectoryOverride, defaultName);
  }

  const result = await dialog.showSaveDialog(window, {
    title: dialogTitle,
    defaultPath: defaultName,
    filters,
  });
  return result.canceled || !result.filePath ? null : result.filePath;
}

async function saveBuffer({ window, buffer, defaultName, dialogTitle, filters }) {
  const filePath = await chooseSavePath({ window, defaultName, dialogTitle, filters });
  if (!filePath) {
    return { canceled: true, filePath: null };
  }
  fs.writeFileSync(filePath, buffer);
  return { canceled: false, filePath };
}

// The folder a multi-note export is written into: the test override, or the folder the user picks.
async function chooseExportDirectory(window) {
  if (exportDirectoryOverride) {
    fs.mkdirSync(exportDirectoryOverride, { recursive: true });
    return exportDirectoryOverride;
  }
  const result = await dialog.showOpenDialog(window, {
    title: "Export notes into a folder",
    buttonLabel: "Export Here",
    properties: ["openDirectory", "createDirectory"],
  });
  return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
}

async function selectBackupFile(window) {
  if (backupImportFileOverride) {
    return { canceled: false, filePath: backupImportFileOverride };
  }

  const result = await dialog.showOpenDialog(window, {
    title: "Import NotePane backup",
    properties: ["openFile"],
    filters: [{ name: "NotePane Backup", extensions: ["notepane"] }],
  });
  return {
    canceled: result.canceled || result.filePaths.length === 0,
    filePath: result.filePaths[0] ?? null,
  };
}

function readBackupFile(filePath) {
  const fileSize = fs.statSync(filePath).size;
  if (fileSize > MAX_BACKUP_FILE_SIZE) {
    throw new Error("This NotePane backup is larger than the 512 MB import limit.");
  }

  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error("This NotePane backup file is not valid JSON.");
    }
    throw error;
  }
}

function formatBackupTimestamp(date) {
  return date.toISOString().replace("T", " ").replace(/[:]/g, "-").replace("Z", "");
}

function sanitizeFileName(value, fallback) {
  const source = typeof value === "string" && value.trim() ? value : fallback;
  return source
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || fallback;
}

function extensionForMime(mimeType) {
  switch (mimeType) {
    case "image/jpeg":
      return "jpg";
    case "image/gif":
      return "gif";
    case "image/webp":
      return "webp";
    case "application/pdf":
      return "pdf";
    case "image/png":
    default:
      return "png";
  }
}

async function listInstalledFonts() {
  if (!installedFontsPromise) {
    installedFontsPromise = resolveInstalledFonts().catch(() => []);
  }

  const fontFamilies = await installedFontsPromise;
  // Only a successful lookup is cached, so a failed or empty one is retried
  // the next time the font menu asks.
  if (fontFamilies.length === 0) {
    installedFontsPromise = null;
  }
  return fontFamilies;
}

async function resolveInstalledFonts() {
  if (process.platform !== "darwin") {
    return [];
  }

  try {
    return await listFontFamiliesFromFontManager();
  } catch {
    return await listFontFamiliesFromSystemProfiler();
  }
}

// NSFontManager answers in under a second. system_profiler walks every font
// file and took over 20 seconds with a few hundred user fonts installed, so it
// is only the fallback.
async function listFontFamiliesFromFontManager() {
  const { stdout } = await execFileAsync(
    "/usr/bin/osascript",
    [
      "-l",
      "JavaScript",
      "-e",
      'ObjC.import("AppKit"); JSON.stringify(ObjC.deepUnwrap($.NSFontManager.sharedFontManager.availableFontFamilies))',
    ],
    {
      timeout: 10_000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );

  const fontFamilies = sortFontFamilies(
    new Set(JSON.parse(stdout).map(normalizeInstalledFontFamily).filter(Boolean)),
  );
  if (fontFamilies.length === 0) {
    throw new Error("NSFontManager returned no font families.");
  }
  return fontFamilies;
}

async function listFontFamiliesFromSystemProfiler() {
  const { stdout } = await execFileAsync(
    "/usr/sbin/system_profiler",
    ["SPFontsDataType", "-json", "-detailLevel", "mini"],
    {
      timeout: 60_000,
      maxBuffer: 24 * 1024 * 1024,
    },
  );

  return extractFontFamiliesFromSystemProfiler(stdout);
}

function extractFontFamiliesFromSystemProfiler(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }

  const fontFamilies = new Set();
  const fontItems = Array.isArray(parsed?.SPFontsDataType)
    ? parsed.SPFontsDataType
    : [];

  for (const item of fontItems) {
    if (item?.enabled === "no" || item?.valid === "no") {
      continue;
    }

    const typefaces = Array.isArray(item?.typefaces) ? item.typefaces : [];
    for (const typeface of typefaces) {
      if (typeface?.enabled === "no" || typeface?.valid === "no") {
        continue;
      }

      const family = normalizeInstalledFontFamily(
        typeface?.family || typeface?.fullname || typeface?._name,
      );
      if (family) {
        fontFamilies.add(family);
      }
    }
  }

  return sortFontFamilies(fontFamilies);
}

function sortFontFamilies(fontFamilies) {
  return [...fontFamilies].sort((left, right) =>
    left.localeCompare(right, undefined, {
      sensitivity: "base",
      numeric: true,
    }),
  );
}

function normalizeInstalledFontFamily(value) {
  if (typeof value !== "string") {
    return "";
  }

  return value
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function nextWindowBounds() {
  const focusedWindow = BrowserWindow.getFocusedWindow();
  const base = focusedWindow?.getBounds() ?? { width: 960, height: 720 };
  const offset = (windows.size % 8) * 28;
  return {
    x: Number.isFinite(base.x) ? base.x + offset : undefined,
    y: Number.isFinite(base.y) ? base.y - offset : undefined,
    width: base.width,
    height: base.height,
  };
}

function normalizeWindowBounds(bounds, options = {}) {
  const fallback = {
    width: 960,
    height: 720,
  };
  const width = clamp(
    bounds?.width ?? fallback.width,
    options.minWidth ?? TABS_MIN_WIDTH,
    2400,
  );
  const height = clamp(
    bounds?.height ?? fallback.height,
    options.minHeight ?? TABS_MIN_HEIGHT,
    1800,
  );
  const normalized = { width, height };

  if (Number.isFinite(bounds?.x) && Number.isFinite(bounds?.y)) {
    normalized.x = bounds.x;
    normalized.y = bounds.y;
  }

  return fitBoundsToWorkAreas(normalized, getDisplayWorkAreas());
}

function getDisplayWorkAreas() {
  const primaryDisplay = screen.getPrimaryDisplay();
  return [
    primaryDisplay,
    ...screen.getAllDisplays().filter((display) => display.id !== primaryDisplay.id),
  ].map((display) => display.workArea);
}

function clamp(value, minimum, maximum) {
  return Math.min(Math.max(value, minimum), maximum);
}

// The workspace was made but is missing or unreadable (design 4장 1단계-3). Without sync there is
// nowhere to download it from, so NotePane offers to rebuild it from notes.json (the copy kept for
// older versions, at most a minute behind) or from the copy kept when the workspace was first
// made. Returns false when the user quits instead.
function recoverMissingWorkspace() {
  const sources = store.getRecoverySources();
  const offered = [
    sources.find((source) => source.kind === "compat"),
    sources.find((source) => source.kind === "pre-split"),
  ].filter(Boolean).sort((a, b) => b.savedAt - a.savedAt);
  const describe = (source) =>
    `${source.fileName}, saved ${new Date(source.savedAt).toLocaleString()}: ` +
    `${source.noteCount} notes, ${source.trashCount} in Trash`;
  const buttons = [
    ...offered.map((source) =>
      source.kind === "compat" ? "Restore the latest copy" : "Restore the copy from the update"),
    "Quit",
  ];
  const choice = dialog.showMessageBoxSync({
    type: "warning",
    title: "NotePane can't find your notes",
    message: "The folder NotePane keeps your notes in is missing or can't be read.",
    detail:
      `NotePane can rebuild it from a copy it kept:\n\n${offered.map(describe).join("\n")}\n\n` +
      "Nothing is deleted: the copies stay where they are.",
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
    noLink: true,
  });
  const source = offered[choice];
  if (!source) {
    return false;
  }
  try {
    store.recoverFrom(source.path);
    return true;
  } catch (error) {
    dialog.showErrorBox("NotePane could not restore your notes", error?.message ?? String(error));
    return false;
  }
}

// notes.json, kept for an older NotePane the user may open again (design 8.2): written when
// anything changed, once a minute and on quit. A failed write is retried at the next one.
function writeCompatCopy() {
  try {
    store?.writeCompatCopyIfChanged();
  } catch (error) {
    console.error("[NotePane] Failed to write notes.json for older versions:", error);
  }
}

function reportStoreLoadIssues() {
  const issues = store.getLoadIssues();
  if (issues.length === 0 || quietTestMode) {
    return;
  }

  const details = issues
    .map((issue) => {
      if (issue.kind === "note") {
        return `The note "${issue.noteTitle}" has editor data that could not be read. ` +
          `It opens empty; the original data is kept in ${issue.fileName} as unreadableBlocksJSON.`;
      }
      if (issue.kind === "recovered") {
        return `Your notes were restored from ${issue.fileName}.` +
          (issue.backupPath ? ` The notes folder that could not be read was kept at:\n${issue.backupPath}` : "") +
          "\nUnused images are not cleaned up on this start.";
      }
      return issue.backupPath
        ? `${issue.fileName} was moved to:\n${issue.backupPath}`
        : `${issue.fileName} could not be preserved (${issue.message}).`;
    })
    .join("\n\n");
  void dialog.showMessageBox(getPrimaryEntry()?.window ?? undefined, {
    type: "warning",
    title: "NotePane could not read saved data",
    message: "Some saved data was unreadable, so NotePane started without it.",
    detail: `${details}\n\nThe original file was kept so it can be recovered. If you have a workspace backup, restore it from Preferences > General > Data.`,
  });
}

app.on("second-instance", () => {
  const window =
    getPrimaryEntry()?.window ??
    [...windows.values()].find((entry) => !entry.window.isDestroyed())?.window;
  if (window?.isMinimized()) {
    window.restore();
  }
  presentWindow(window);
});

app.whenReady().then(() => {
  if (!hasSingleInstanceLock) {
    return;
  }
  if (quietTestMode) {
    app.dock?.hide();
  }
  app.name = APP_NAME;
  app.setName(APP_NAME);

  store = openStickyStore(app.getPath("userData"), (failure) => {
    console.error("[NotePane] Failed to open the data folder:", failure.error);
    if (!quietTestMode) {
      dialog.showMessageBoxSync({
        type: "error",
        title: failure.title,
        message: failure.message,
        detail: failure.detail,
        buttons: ["Quit"],
        noLink: true,
      });
    }
  });
  if (!store) {
    app.exit(1);
    return;
  }
  if (store.needsRecovery() && !recoverMissingWorkspace()) {
    // Nothing was read or written: the copies stay as they are for another try.
    app.exit(0);
    return;
  }
  protocol.handle("notepane-asset", (request) => {
    // AssetStore.read only accepts content-address names, so a request can
    // never reach a file outside the assets directory.
    const { url, original } = readAssetRequest(request.url);
    const filePath = store.assets.filePathFor(url);
    if (!filePath || !fs.existsSync(filePath)) {
      return new Response(null, { status: 404 });
    }
    // A background picture is already the size of the largest display.
    const background = store.getEditorPreferences().look?.background;
    const isBackground = url === background?.picture || background?.pictures?.includes(url);
    const mimeType = store.assets.mimeTypeFor(url);
    const sent = (!original && !isBackground && readAssetPreview(filePath, mimeType, nativeImage)) ||
      store.assets.read(url);
    return new Response(sent.buffer, {
      headers: {
        "content-type": sent.mimeType,
        "access-control-allow-origin": "*",
        "cache-control": "max-age=31536000, immutable",
      },
    });
  });
  startSync();
  startAi();
  startWhatsNew();
  installIpcHandlers();
  buildMenu();
  // Before any window opens, so none loads a picture larger than the displays.
  downscaleStoredBackgrounds(store, nativeImage, backgroundLongEdgeLimit(screen.getAllDisplays()));

  if (store.listNotes().length === 0) {
    store.createNote(nextWindowBounds());
  }
  // A sticky layout whose every window was closed by hand would open with no window at all.
  if (
    store.getLayoutMode() === "sticky" &&
    store.listNotes().every((note) => store.isStickyWindowClosed(note.id))
  ) {
    clearClosedStickyWindows();
  }

  syncWindowsForLayoutMode();
  setInterval(writeCompatCopy, COMPAT_COPY_INTERVAL_MS).unref?.();
  reportStoreLoadIssues();
  updateMode = resolveUpdateMode({
    isPackaged: app.isPackaged && !quietTestMode,
    enabled: packageInfo.notepane?.updates === true,
    platform: process.platform,
    macAutoUpdate: Boolean(packageInfo.notepane?.macAutoUpdate),
  });
  if (updateMode === "self") {
    selfUpdater = createMacSelfUpdater({
      releasesUrl: RELEASES_URL,
      execPath: process.execPath,
      arch: process.arch,
      pid: process.pid,
      tempDir: app.getPath("temp"),
      fetch: (url) => net.fetch(url),
      run: (command, args) => execFileAsync(command, args),
      spawnDetached: (command, args) => spawn(command, args, { detached: true, stdio: "ignore" }).unref(),
      onState: handleAppUpdateState,
    });
  }
  appUpdates = startAppUpdates({
    mode: updateMode,
    loadUpdater: () => require("electron-updater").autoUpdater,
    // Settings > General > Download updates automatically; otherwise the release is offered.
    onUpdateAvailable: (updateInfo) => void selfUpdater?.prepare(updateInfo, {
      download: store.getEditorPreferences().autoDownloadUpdates === true,
    }),
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      showAllNotes();
      if (BrowserWindow.getAllWindows().length === 0) {
        createNewNoteWindow();
      }
    }
  });
});

// Links come from note content, which can be pasted or imported, so only
// schemes that open a browser or mail client are handed to the OS. Others such
// as file:, smb: or ms-msdt: could launch local programs with one click.
const EXTERNAL_URL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

function openExternalUrl(url) {
  let protocol;
  try {
    protocol = new URL(url).protocol;
  } catch {
    return;
  }
  if (EXTERNAL_URL_PROTOCOLS.has(protocol)) {
    void shell.openExternal(url);
  }
}

app.on("web-contents-created", (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url);
    return { action: "deny" };
  });
  // The renderer never navigates itself. A link without a target or a file
  // dropped outside the editor would otherwise replace the app page while the
  // preload bridge stays attached to it.
  contents.on("will-navigate", (event, url) => {
    event.preventDefault();
    openExternalUrl(url);
  });
});

// Quitting closes every window; a close that is prevented cancels the quit, so
// the flush runs once here, before the windows are asked to close.
app.on("before-quit", (event) => {
  for (const { window } of windows.values()) {
    persistWindowBounds(window);
  }
  if (flushedBeforeQuit) {
    quitting = true;
    return;
  }
  event.preventDefault();
  void flushThenQuit();
});

async function flushThenQuit() {
  // A layout switch in progress ends first, so every window it opens is open when the quit asks
  // the windows to close.
  quitRequested = true;
  await layoutModeUpdates;
  const outcomes = await flushEditorWindows();
  if (!(await confirmFlushOutcomes(outcomes, getPrimaryEntry()?.window))) {
    quitRequested = false;
    // The quit was called off, so the update waits for the next "Restart to update".
    if (installUpdateOnQuit) {
      installUpdateOnQuit = false;
      selfUpdater?.markReady();
    }
    return;
  }
  await flushSyncBeforeQuit();
  flushedBeforeQuit = true;
  for (const entry of windows.values()) {
    entry.flushedBeforeClose = true;
  }
  app.quit();
}

// "Restart to update": the windows flush and close as for any quit, then the installer starts
// and swaps the new app in once this process has ended.
app.on("will-quit", () => {
  writeCompatCopy();
  if (installUpdateOnQuit) {
    selfUpdater?.launchInstaller();
  }
});

// The self-updater's state reaches every window: the tabs window's update pill and Settings >
// About. The sticky layout has no place for it, so a release on offer, one that is ready, or one
// to download by hand is offered there once in a dialog.
const UPDATE_DIALOGS = {
  available: {
    message: (version) => `NotePane ${version} is available`,
    detail: "Download it now? NotePane asks to restart once it is ready.",
    button: "Download",
    act: () => void selfUpdater?.downloadOffered(),
  },
  ready: {
    message: (version) => `NotePane ${version} is ready`,
    detail: "Restart NotePane to start using it. Your notes are saved first.",
    button: "Restart to Update",
    act: () => installAppUpdate(),
  },
  manual: {
    message: (version) => `NotePane ${version} is available`,
    detail: "This copy of NotePane cannot replace itself. Download the new version from its release page.",
    button: "Download",
    act: (version) => openReleasePage(version),
  },
};

function handleAppUpdateState(state) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send("app-update:state", state);
    }
  }
  const offer = UPDATE_DIALOGS[state.status];
  const key = `${state.status} ${state.version}`;
  if (!offer || store.getLayoutMode() !== "sticky" || announcedUpdateStates.has(key)) {
    return;
  }
  announcedUpdateStates.add(key);
  void dialog
    .showMessageBox({
      type: "info",
      message: offer.message(state.version),
      detail: offer.detail,
      buttons: [offer.button, "Later"],
      defaultId: 0,
      cancelId: 1,
    })
    .then(({ response }) => {
      if (response === 0) {
        offer.act(state.version);
      }
    })
    .catch(() => {});
}

function installAppUpdate() {
  if (!selfUpdater?.isReady() || installUpdateOnQuit) {
    return false;
  }
  installUpdateOnQuit = true;
  selfUpdater.markInstalling();
  app.quit();
  return true;
}

function openReleasePage(version) {
  openExternalUrl(`${RELEASES_URL}/tag/v${version}`);
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
