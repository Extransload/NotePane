const { contextBridge, ipcRenderer } = require("electron");

// Main asks before it destroys this window or replaces the workspace. The reply
// goes out once every registered editor has written its pending edits, or at
// once when no editor has mounted yet.
const flushHandlers = new Set();
ipcRenderer.on("notes:flush-requested", async (_event, requestId) => {
  const results = await Promise.allSettled([...flushHandlers].map(async (handler) => handler()));
  const ok = results.every(
    (result) => result.status === "fulfilled" && result.value?.ok !== false,
  );
  ipcRenderer.send("notes:flush-done", requestId, { ok });
});

contextBridge.exposeInMainWorld("blocknoteSticky", {
  platform: process.platform,
  getCurrentNoteId: () => ipcRenderer.invoke("notes:get-current-id"),
  getNote: (noteId) => ipcRenderer.invoke("notes:get", noteId),
  listNotes: () => ipcRenderer.invoke("notes:list"),
  listTrash: () => ipcRenderer.invoke("trash:list"),
  createNote: (options) => ipcRenderer.invoke("notes:create", options),
  reorderNotes: (noteIds) => ipcRenderer.invoke("notes:reorder", noteIds),
  deleteNote: (noteId) => ipcRenderer.invoke("notes:delete", noteId),
  listFolders: () => ipcRenderer.invoke("folders:list"),
  createFolder: (payload) => ipcRenderer.invoke("folders:create", payload),
  updateFolder: (payload) => ipcRenderer.invoke("folders:update", payload),
  deleteFolder: (folderId) => ipcRenderer.invoke("folders:delete", folderId),
  moveFolder: (payload) => ipcRenderer.invoke("folders:move", payload),
  setNoteFolder: (payload) => ipcRenderer.invoke("notes:set-folder", payload),
  setNoteTags: (payload) => ipcRenderer.invoke("notes:set-tags", payload),
  setNoteAiExcluded: (payload) => ipcRenderer.invoke("notes:set-ai-excluded", payload),
  restoreNote: (noteId) => ipcRenderer.invoke("trash:restore", noteId),
  // Organize notes (electron/noteBatch.cjs): applies the ops and answers { undo, created, activeNote };
  // `undo` applied the same way puts everything back.
  applyNoteBatch: (ops) => ipcRenderer.invoke("notes:apply-batch", ops),
  purgeNote: (noteId) => ipcRenderer.invoke("trash:purge", noteId),
  activateNote: (noteId) => ipcRenderer.invoke("notes:activate", noteId),
  openStickyNote: (noteId) => ipcRenderer.invoke("notes:open-sticky", noteId),
  getAppInfo: () => ipcRenderer.invoke("app:info"),
  checkForUpdates: () => ipcRenderer.invoke("app:check-for-updates"),
  // Synchronous, so the renderer knows before its first frame whether the intro covers it.
  takeLaunchIntro: () => ipcRenderer.sendSync("app:take-launch-intro"),
  takeWhatsNew: () => ipcRenderer.invoke("app:take-whats-new"),
  getAppUpdateState: () => ipcRenderer.invoke("app-update:get-state"),
  downloadAppUpdate: () => ipcRenderer.invoke("app-update:download"),
  installAppUpdate: () => ipcRenderer.invoke("app-update:install"),
  openUpdateRelease: (version) => ipcRenderer.invoke("app-update:open-release", version),
  onAppUpdateState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("app-update:state", listener);
    return () => ipcRenderer.removeListener("app-update:state", listener);
  },
  getAppTheme: () => ipcRenderer.invoke("app-theme:get"),
  updateAppTheme: (payload) => ipcRenderer.invoke("app-theme:update", payload),
  getLayoutMode: () => ipcRenderer.invoke("layout-mode:get"),
  updateLayoutMode: (layoutMode) =>
    ipcRenderer.invoke("layout-mode:update", layoutMode),
  getEditorPreferences: () => ipcRenderer.invoke("editor-preferences:get"),
  updateEditorPreferences: (payload) =>
    ipcRenderer.invoke("editor-preferences:update", payload),
  stepAppZoom: (direction) => ipcRenderer.invoke("app-zoom:step", direction),
  saveContent: (payload) => ipcRenderer.invoke("notes:save-content", payload),
  listNoteVersions: (noteId) => ipcRenderer.invoke("notes:versions:list", noteId),
  createNoteVersion: (payload) => ipcRenderer.invoke("notes:versions:create", payload),
  restoreNoteVersion: (payload) => ipcRenderer.invoke("notes:versions:restore", payload),
  updateAppearance: (payload) =>
    ipcRenderer.invoke("notes:update-appearance", payload),
  revealNote: (payload) => ipcRenderer.invoke("notes:reveal", payload),
  takePendingFind: () => ipcRenderer.invoke("find:take-pending"),
  onFlushRequested: (callback) => {
    flushHandlers.add(callback);
    return () => flushHandlers.delete(callback);
  },
  onFindOpenRequested: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("find:open", listener);
    return () => ipcRenderer.removeListener("find:open", listener);
  },
  exportNote: (payload) => ipcRenderer.invoke("export:note", payload),
  printPdf: (payload) => ipcRenderer.invoke("export:print-pdf", payload),
  savePdf: () => ipcRenderer.invoke("export:save-pdf"),
  exportNotes: (payload) => ipcRenderer.invoke("export:notes", payload),
  exportBackup: () => ipcRenderer.invoke("backup:export"),
  importBackup: () => ipcRenderer.invoke("backup:import"),
  saveAsset: (payload) => ipcRenderer.invoke("assets:save-url", payload),
  storeAsset: (payload) => ipcRenderer.invoke("assets:store", payload),
  copyImage: (payload) => ipcRenderer.invoke("assets:copy-image", payload),
  openAsset: (payload) => ipcRenderer.invoke("assets:open", payload),
  revealAsset: (payload) => ipcRenderer.invoke("assets:reveal", payload),
  pickBackground: () => ipcRenderer.invoke("look:pick-background"),
  fetchBookmarkMetadata: (url) => ipcRenderer.invoke("bookmarks:fetch-metadata", url),
  listFonts: () => ipcRenderer.invoke("fonts:list"),
  moveWindowBy: (payload) => ipcRenderer.invoke("window:move-by", payload),
  closeCurrentWindow: () => ipcRenderer.invoke("window:close-current"),
  setAlwaysOnTop: (alwaysOnTop) =>
    ipcRenderer.invoke("window:set-always-on-top", alwaysOnTop),
  onOpenPreferences: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("preferences:open", listener);
    return () => ipcRenderer.removeListener("preferences:open", listener);
  },
  onCreateNoteRequested: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("notes:create-requested", listener);
    return () => ipcRenderer.removeListener("notes:create-requested", listener);
  },
  onCloseTabRequested: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("tabs:close-requested", listener);
    return () => ipcRenderer.removeListener("tabs:close-requested", listener);
  },
  onAppThemeChanged: (callback) => {
    const listener = (_event, appTheme) => callback(appTheme);
    ipcRenderer.on("app-theme:changed", listener);
    return () => ipcRenderer.removeListener("app-theme:changed", listener);
  },
  onLayoutModeChanged: (callback) => {
    const listener = (_event, layoutMode) => callback(layoutMode);
    ipcRenderer.on("layout-mode:changed", listener);
    return () => ipcRenderer.removeListener("layout-mode:changed", listener);
  },
  onLayoutModeTransition: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("layout-mode:transition", listener);
    return () => ipcRenderer.removeListener("layout-mode:transition", listener);
  },
  reportWindowPainted: (layoutMode) => ipcRenderer.send("window:painted", layoutMode),
  onEditorPreferencesChanged: (callback) => {
    const listener = (_event, editorPreferences) => callback(editorPreferences);
    ipcRenderer.on("editor-preferences:changed", listener);
    return () => ipcRenderer.removeListener("editor-preferences:changed", listener);
  },
  onNotesChanged: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("notes:changed", listener);
    return () => ipcRenderer.removeListener("notes:changed", listener);
  },
  // Device sync (electron/sync/syncEngine.cjs). The status and every result come from main
  // unchanged; `onStatus` hears the `sync:status` broadcast.
  sync: {
    getStatus: () => ipcRenderer.invoke("sync:get-status"),
    connect: (options) => ipcRenderer.invoke("sync:connect", options),
    disconnect: () => ipcRenderer.invoke("sync:disconnect"),
    syncNow: () => ipcRenderer.invoke("sync:sync-now"),
    listDevices: () => ipcRenderer.invoke("sync:list-devices"),
    removeDevice: (deviceId) => ipcRenderer.invoke("sync:remove-device", deviceId),
    deleteDriveData: () => ipcRenderer.invoke("sync:delete-drive-data"),
    chooseVersion: (payload) => ipcRenderer.invoke("sync:choose-version", payload),
    showRecoveryCode: () => ipcRenderer.invoke("sync:show-recovery-code"),
    enterRecoveryCode: (code) => ipcRenderer.invoke("sync:enter-recovery-code", code),
    rotateKey: () => ipcRenderer.invoke("sync:rotate-key"),
    // Extra protection on (a recovery code; returns { ok, code }) or off (the Google sign-in opens the notes).
    setProtection: (on) => ipcRenderer.invoke("sync:set-protection", on),
    confirmCodeSaved: () => ipcRenderer.invoke("sync:confirm-code-saved"),
    confirmDeletions: (payload) => ipcRenderer.invoke("sync:confirm-deletions", payload),
    listRecentlyDeleted: () => ipcRenderer.invoke("sync:list-recently-deleted"),
    restoreDeleted: (noteId) => ipcRenderer.invoke("sync:restore-deleted", noteId),
    restoreSyncData: () => ipcRenderer.invoke("sync:restore-sync-data"),
    dismissPrompt: () => ipcRenderer.invoke("sync:dismiss-prompt"),
    dismissKept: (noteId) => ipcRenderer.invoke("sync:dismiss-kept", noteId),
    showSafetyCopy: () => ipcRenderer.invoke("sync:show-safety-copy"),
    onStatus: (callback) => {
      const listener = (_event, status) => callback(status);
      ipcRenderer.on("sync:status", listener);
      return () => ipcRenderer.removeListener("sync:status", listener);
    },
  },
  // Connect your own AI (electron/ai/aiService.cjs). Every call answers { ok, value } or
  // { ok: false, error: { code, message, details } }; `onStatus` hears the `ai:status` broadcast.
  ai: {
    getStatus: () => ipcRenderer.invoke("ai:get-status"),
    configure: (patch) => ipcRenderer.invoke("ai:configure", patch),
    setKey: (provider, key) => ipcRenderer.invoke("ai:set-key", { provider, key }),
    models: (provider) => ipcRenderer.invoke("ai:models", provider),
    usage: (provider) => ipcRenderer.invoke("ai:usage", provider),
    chatgptLogin: (options) => ipcRenderer.invoke("ai:chatgpt-login", options),
    chatgptCancel: () => ipcRenderer.invoke("ai:chatgpt-cancel"),
    chatgptLogout: () => ipcRenderer.invoke("ai:chatgpt-logout"),
    // One answer: `onEvent` gets each { type: "text" | "done", text } as it comes; the
    // promise ends with { ok } or { ok: false, error } once main says the answer ended, after
    // every piece. `messages` ([{ role, content }]) asks with a conversation instead of `user`.
    // `cancel(requestId)` stops it.
    ask: ({ requestId, system, user, messages }, onEvent) => new Promise((resolve, reject) => {
      const listener = (_event, message) => {
        if (message?.requestId !== requestId) {
          return;
        }
        if (message.end) {
          ipcRenderer.removeListener("ai:event", listener);
          resolve(message.end);
        } else {
          onEvent(message.event);
        }
      };
      ipcRenderer.on("ai:event", listener);
      ipcRenderer.invoke("ai:ask", { requestId, system, user, messages }).catch((error) => {
        ipcRenderer.removeListener("ai:event", listener);
        reject(error);
      });
    }),
    cancel: (requestId) => ipcRenderer.invoke("ai:cancel", requestId),
    chatLoad: () => ipcRenderer.invoke("ai:chat-load"),
    fetchFile: (url) => ipcRenderer.invoke("ai:fetch-file", url),
    chatSave: (chat) => ipcRenderer.invoke("ai:chat-save", chat),
    onStatus: (callback) => {
      const listener = (_event, status) => callback(status);
      ipcRenderer.on("ai:status", listener);
      return () => ipcRenderer.removeListener("ai:status", listener);
    },
  },
});
