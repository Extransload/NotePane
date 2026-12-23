import { expect, test } from "@playwright/test";
import { modifierShortcut } from "../support/renderer-helpers.mjs";

// Device sync's renderer (design 4장 2단계, 5.3, 5.4, 6.1, 6.2, 7, 9장) against a fake
// `window.blocknoteSticky` whose `sync` bridge the test drives: `window.fakeSync.set(patch)`
// broadcasts a new status, every sync call is recorded in `window.fakeSync.calls`, and
// `window.fakeNotes.remote(noteId, blocks)` delivers another device's version of a note the way
// main does (`notes:changed` with reason "sync" and a new `bodyHash`).

const MINUTE = 60 * 1000;

// Runs in the page (addInitScript), so it can use nothing from this module.
function installFakeBridge(options = {}) {
  const MINUTE = 60 * 1000;
  const now = Date.now();
  const paragraph = (id, text) => ({
    id,
    type: "paragraph",
    props: { backgroundColor: "default", textColor: "default", textAlignment: "left" },
    content: text ? [{ type: "text", text, styles: {} }] : [],
    children: [],
  });
  window.makeParagraph = paragraph;
  let hashCounter = 1;
  const makeNote = (id, title, blocks, extra = {}) => ({
    id,
    title,
    titleManuallyEdited: true,
    blocksJSON: JSON.stringify(blocks),
    markdown: "",
    theme: {},
    seedDemoContent: false,
    editorFontFamily: "Inter",
    folderId: null,
    tags: [],
    trashedAt: null,
    sortOrder: 0,
    createdAt: now - 60 * MINUTE,
    updatedAt: now - 3 * MINUTE,
    bodyHash: `h${hashCounter++}`,
    ...extra,
  });
  const notes = [
    makeNote("todo", "TODO List", [
      paragraph("todo-1", "Write the API contract"),
      paragraph("todo-2", "Review the sync mockup"),
      paragraph("todo-3", "Book the trip"),
    ]),
  ];
  if (options.withVersionNote) {
    notes.push(makeNote("todo-mini", "TODO List", [
      paragraph("v-1", "Write the API contract"),
      paragraph("v-2", "Review the sync mockup today"),
      paragraph("v-3", "Book the trip"),
    ], { versionOf: { noteId: "todo", fromHash: "x", device: "device-mini" }, sortOrder: 1 }));
    notes.push(makeNote("todo-imac", "TODO List", [
      paragraph("w-1", "Write the API contract and the tests"),
      paragraph("w-2", "Review the sync mockup"),
      paragraph("w-3", "Book the trip"),
    ], { versionOf: { noteId: "todo", fromHash: "y", device: "device-imac" }, sortOrder: 2 }));
  }
  // Notes another device removed: main still saves the window's last edits into them.
  const gone = new Map();
  const byId = (id) => notes.find((note) => note.id === id) ?? gone.get(id) ?? null;
  const notesListeners = new Set();
  const saves = [];
  // Every version's blocks by hash, so a save made from an older version can be merged against
  // it, block by block, as main does (design 5.2, reduced to what these tests need).
  const versions = new Map(notes.map((note) => [note.bodyHash, note.blocksJSON]));
  const store = (note, blocksJSON) => {
    note.blocksJSON = blocksJSON;
    note.bodyHash = `h${hashCounter++}`;
    versions.set(note.bodyHash, blocksJSON);
    return note.bodyHash;
  };
  const mergeBlocks = (ours, theirs, base) => {
    const text = (block) => JSON.stringify(block);
    const baseById = new Map(base.map((block) => [block.id, text(block)]));
    const oursById = new Map(ours.map((block) => [block.id, block]));
    const merged = theirs.map((block) => {
      const mine = oursById.get(block.id);
      return mine && text(mine) !== baseById.get(block.id) ? mine : block;
    });
    const theirIds = new Set(theirs.map((block) => block.id));
    return [...merged, ...ours.filter((block) => !theirIds.has(block.id) && !baseById.has(block.id))];
  };
  window.fakeNotes = {
    saves,
    get: (id) => byId(id),
    // Another device's version: stored, then announced as main announces it.
    remote(noteId, blocks) {
      const hash = store(byId(noteId), JSON.stringify(blocks));
      for (const listener of notesListeners) {
        listener({ reason: "sync", noteIds: [noteId], notes: notes.map((item) => ({ ...item })), trash: [], folders: [], activeNote: null });
      }
      return hash;
    },
    // Stores another device's version without telling the window, so the next save is stale.
    storeRemoteQuietly(noteId, blocks) {
      return store(byId(noteId), JSON.stringify(blocks));
    },
    // Another device deleted the note for good, or (`how` "trash") moved it to Trash.
    removeRemote(noteId, how) {
      const index = notes.findIndex((note) => note.id === noteId);
      const [removed] = notes.splice(index, 1);
      gone.set(noteId, removed);
      for (const listener of notesListeners) {
        listener({
          reason: "sync",
          noteIds: [noteId],
          removedNoteIds: how === "trash" ? [] : [noteId],
          notes: notes.map((item) => ({ ...item })),
          trash: how === "trash" ? [{ ...removed, trashedAt: Date.now() }] : [],
          folders: [],
          activeNote: null,
        });
      }
    },
  };

  const listeners = new Set();
  const calls = [];
  const status = {
    available: true,
    state: "synced",
    label: "Synced",
    account: { email: "you@gmail.com", accountId: "acct-1" },
    // Extra protection on, as for a vault made before it was optional.
    protection: "code",
    deviceName: "Mac mini",
    deviceId: "device-mini",
    deviceNames: { "device-mini": "Mac mini", "device-air": "MacBook Air", "device-imac": "iMac" },
    devices: [
      { id: "device-mini", name: "Mac mini", isThisDevice: true, lastSyncedAt: now },
      { id: "device-air", name: "MacBook Air", isThisDevice: false, lastSyncedAt: now - 5 * MINUTE },
    ],
    noteCount: 10,
    trashCount: 28,
    folderCount: 1,
    storage: { usage: 52 * 1024 * 1024, limit: 15 * 1024 * 1024 * 1024 },
    pendingCount: 0,
    missingAssetCount: 0,
    notesToCheck: [],
    keptNotes: [],
    waitingCount: 0,
    unreadableCount: 0,
    pendingDeletions: null,
    lastSyncedAt: now,
    error: null,
    prompt: null,
    joinFrom: null,
    message: "",
    ...options.status,
  };
  let recentlyDeleted = options.recentlyDeleted ?? [];
  const record = (name, result) => async (arg) => {
    calls.push(arg === undefined ? [name] : [name, arg]);
    return typeof result === "function" ? result(arg) : result;
  };
  window.fakeSync = {
    calls,
    status,
    set(patch) {
      Object.assign(status, patch);
      const snapshot = JSON.parse(JSON.stringify(status));
      for (const listener of listeners) {
        listener(snapshot);
      }
    },
  };

  window.blocknoteSticky = {
    platform: "darwin",
    getCurrentNoteId: async () => "todo",
    getNote: async (id) => {
      const note = byId(id);
      return note ? { ...note } : null;
    },
    listNotes: async () => notes.map((note) => ({ ...note })),
    listTrash: async () => [],
    listFolders: async () => [],
    activateNote: async (id) => ({ ...byId(id) }),
    deleteNote: async (id) => {
      const index = notes.findIndex((note) => note.id === id);
      const [removed] = notes.splice(index, 1);
      return { notes: notes.map((note) => ({ ...note })), trash: [{ ...removed, trashedAt: Date.now() }] };
    },
    getAppTheme: async () => ({ themeId: "notepane-light", mode: "light" }),
    getLayoutMode: async () => options.layoutMode ?? "tabs",
    closeCurrentWindow: async () => {
      calls.push(["closeCurrentWindow"]);
    },
    getEditorPreferences: async () => ({}),
    listFonts: async () => [],
    updateAppearance: async () => undefined,
    createNoteVersion: async (payload) => {
      calls.push(["createNoteVersion", payload.source]);
      return { id: "version", ...payload };
    },
    listNoteVersions: async () => [],
    restoreNote: async (id) => {
      calls.push(["restoreNote", id]);
      return { notes: notes.map((note) => ({ ...note })), trash: [] };
    },
    saveContent: async (payload) => {
      // Whether the editor still showed this note (its third block) when its save came in.
      const onScreen = Boolean(document.querySelector(`.bn-block-outer[data-id="${payload.noteId}-3"]`));
      saves.push({ ...payload, onScreen });
      if (window.fakeNotes.saveAnswersNull) {
        return null;
      }
      const note = byId(payload.noteId);
      if (payload.baseBodyHash && payload.baseBodyHash !== note.bodyHash && versions.has(payload.baseBodyHash)) {
        const merged = mergeBlocks(
          JSON.parse(payload.blocksJSON),
          JSON.parse(note.blocksJSON),
          JSON.parse(versions.get(payload.baseBodyHash)),
        );
        store(note, JSON.stringify(merged));
        return { note: { ...note, markdownStale: true }, merged: true };
      }
      store(note, payload.blocksJSON);
      return { ...note };
    },
    onNotesChanged: (callback) => {
      notesListeners.add(callback);
      return () => notesListeners.delete(callback);
    },
    sync: {
      getStatus: async () => JSON.parse(JSON.stringify(status)),
      onStatus: (callback) => {
        listeners.add(callback);
        return () => listeners.delete(callback);
      },
      // `window.fakeSync.nextConnect` answers the next plain connect, as main does for an empty
      // account (design 7.3).
      connect: record("connect", (options) => {
        const answer = !options?.startEmpty && window.fakeSync.nextConnect;
        window.fakeSync.nextConnect = null;
        return answer || { ok: true };
      }),
      disconnect: record("disconnect", () => {
        window.fakeSync.set({ state: "off", label: "Sync is off" });
        return { ok: true };
      }),
      syncNow: record("syncNow", { ok: true }),
      listDevices: record("listDevices", () => status.devices),
      removeDevice: record("removeDevice", { ok: true }),
      deleteDriveData: record("deleteDriveData", () => {
        window.fakeSync.set({ state: "off", label: "Sync is off" });
        return { ok: true };
      }),
      chooseVersion: record("chooseVersion", () => {
        window.fakeSync.set({ state: "synced", label: "Synced", notesToCheck: [] });
        return { ok: true };
      }),
      showRecoveryCode: record("showRecoveryCode", { code: "K7QF-2MXD-9RTA-LW4C-8HNP-3VZE" }),
      enterRecoveryCode: record("enterRecoveryCode", (code) =>
        code.replace(/[\s-]/g, "").toUpperCase() === "K7QF2MXD9RTALW4C8HNP3VZE"
          ? {
              ok: true,
              joinResult: {
                safetyCopyPath: "/tmp/NotePane safety copy.notepane",
                totalNotes: 16,
                added: 8,
                alreadySame: ["연습장"],
                twoVersions: ["RES-357"],
                sameTitles: [{ title: "TODO List", noteIds: ["todo", "todo"] }],
                combinedFolders: [{ name: "회의", noteCount: 7 }],
                revived: [],
              },
            }
          : { ok: false, error: "wrong-code" }),
      rotateKey: record("rotateKey", { code: "N3WC-0DE0-0000-1111-2222-3333" }),
      setProtection: record("setProtection", (on) => {
        window.fakeSync.set({ protection: on ? "code" : "account" });
        return { ok: true, code: on ? "PR0T-ECT0-0000-1111-2222-3333" : null };
      }),
      confirmCodeSaved: record("confirmCodeSaved", () => {
        window.fakeSync.set({ state: "synced", label: "Synced", recoveryCode: undefined });
        return { ok: true };
      }),
      confirmDeletions: record("confirmDeletions", () => {
        window.fakeSync.set({ state: "synced", label: "Synced", pendingDeletions: null });
        return { ok: true };
      }),
      listRecentlyDeleted: record("listRecentlyDeleted", () => recentlyDeleted),
      restoreDeleted: record("restoreDeleted", (noteId) => {
        recentlyDeleted = recentlyDeleted.filter((note) => note.noteId !== noteId);
        return { ok: true };
      }),
      restoreSyncData: record("restoreSyncData", { ok: true }),
      dismissPrompt: record("dismissPrompt", () => {
        window.fakeSync.set({ prompt: null });
        return { ok: true };
      }),
      dismissKept: record("dismissKept", { ok: true }),
      showSafetyCopy: record("showSafetyCopy", { ok: true }),
    },
  };
}

const settings = (page) => page.getByRole("dialog", { name: "Preferences window" });
const pill = (page) => page.getByTestId("sync-status-pill");
const calls = (page) => page.evaluate(() => window.fakeSync.calls);
const setStatus = (page, patch) => page.evaluate((value) => window.fakeSync.set(value), patch);
// The fake bridge reports a Mac (`platform: "darwin"`), so the app opens Preferences on Command+,
// whichever system runs the test.
const MAC_PREFERENCES_SHORTCUT = "Meta+,";

async function openApp(page, options) {
  await page.addInitScript(installFakeBridge, options);
  await page.goto("/");
  await expect(page.locator(".bn-editor")).toBeVisible();
}

async function openSyncPage(page) {
  await page.keyboard.press(MAC_PREFERENCES_SHORTCUT);
  await expect(settings(page)).toBeVisible();
  await settings(page).getByRole("tab", { name: "Sync" }).click();
  await expect(settings(page).getByRole("tab", { name: "Sync" })).toHaveAttribute("aria-selected", "true");
}

const VERSIONS = (count) => ({
  noteId: "todo",
  title: "TODO List",
  versions: [
    { noteId: "todo", device: "MacBook Air", updatedAt: Date.now() - 2 * MINUTE },
    { noteId: "todo-mini", device: "Mac mini", updatedAt: Date.now() - 3 * MINUTE },
    { noteId: "todo-imac", device: "iMac", updatedAt: Date.now() - MINUTE },
  ].slice(0, count),
});

test("the header pill follows the sync state and opens Settings > Sync", async ({ page }) => {
  await openApp(page);
  // All well, syncing and offline are a glyph alone, named for screen readers and the tooltip:
  // done shows the lit light and no running comet, busy the running comet and no light.
  const glyph = pill(page).locator(".sync-glyph");
  const shows = (part) => glyph.locator(part).evaluate((element) => Number(getComputedStyle(element).opacity) > 0);
  await expect(pill(page)).toHaveAccessibleName("Sync: Synced");
  await expect(pill(page)).toHaveText("");
  await expect(glyph).toHaveAttribute("data-state", "done");
  await expect.poll(() => shows(".sync-glyph-light")).toBe(true);
  await expect.poll(() => shows(".sync-glyph-comet")).toBe(false);
  await expect(pill(page)).toHaveAttribute("data-tone", "quiet");

  // Edits saved here and waiting for the typing to pause: a quiet cloud, no comet.
  await setStatus(page, { state: "syncing", label: "Syncing…", pendingCount: 1, uploadingNoteIds: [] });
  await expect(pill(page)).toHaveAccessibleName("Sync: Saved here, uploading shortly");
  await expect(glyph).toHaveAttribute("data-state", "pending");
  await expect.poll(() => shows(".sync-glyph-comet")).toBe(false);

  await setStatus(page, { uploadingNoteIds: ["todo"] });
  await expect(pill(page)).toHaveAccessibleName("Sync: Uploading…");
  await expect(glyph).toHaveAttribute("data-state", "busy");
  await expect(glyph).toHaveAttribute("data-direction", "up");
  await expect.poll(() => shows(".sync-glyph-comet")).toBe(true);
  await expect.poll(() => shows(".sync-glyph-light")).toBe(false);
  await setStatus(page, { pendingCount: 0, uploadingNoteIds: [], transferring: true });
  await expect(glyph).toHaveAttribute("data-direction", "down");
  await expect(pill(page)).toHaveAccessibleName("Sync: Getting changes…");
  await setStatus(page, { transferring: false });

  await setStatus(page, { state: "offline", label: "Offline" });
  await expect(pill(page)).toHaveAccessibleName("Sync: Offline");
  await expect(pill(page)).toHaveText("");
  await expect(pill(page)).toHaveAttribute("data-tone", "quiet");

  await setStatus(page, { state: "to-check", label: "1 note to check", notesToCheck: [VERSIONS(2)] });
  await expect(pill(page)).toHaveText("1 note to check");
  await expect(pill(page)).toHaveAttribute("data-tone", "attention");

  await setStatus(page, { state: "sign-in-again", label: "Sign in again", notesToCheck: [] });
  await expect(pill(page)).toHaveText("Sign in again");
  await expect(pill(page)).toHaveAttribute("data-tone", "attention");

  await pill(page).click();
  await expect(settings(page)).toBeVisible();
  await expect(settings(page).getByRole("tab", { name: "Sync" })).toHaveAttribute("aria-selected", "true");
  await settings(page).getByRole("button", { name: "Sign in again" }).click();
  expect(await calls(page)).toContainEqual(["connect"]);

  // Nothing shows before sync is set up.
  await setStatus(page, { state: "off", label: "Sync is off" });
  await expect(pill(page)).toHaveCount(0);
  // The word "conflict" never shows.
  await expect(page.locator("body")).not.toContainText(/conflict/i);
});

test("the profile button shows the sync account's picture, and its menu syncs now", async ({ page }) => {
  const photo = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='8'%3E%3Crect width='8' height='8' fill='%23c084fc'/%3E%3C/svg%3E";
  await openApp(page, {
    status: { account: { email: "you@gmail.com", accountId: "acct-1", name: "Gyu", photo } },
  });
  const profileButton = page.getByRole("button", { name: "Account and app menu" });
  await expect(profileButton.locator(".profile-avatar img")).toHaveAttribute("src", photo);
  await profileButton.click();
  const profileMenu = page.getByRole("menu", { name: "Account and app" });
  await expect(profileMenu.locator(".profile-menu-identity")).toHaveText("Gyuyou@gmail.com");
  await profileMenu.getByRole("menuitem", { name: "Sync now" }).click();
  expect(await calls(page)).toContainEqual(["syncNow"]);
  await expect(profileMenu).toHaveCount(0);

  // No picture: the first letter of the name. Signed out: Turn on sync… opens Settings > Sync.
  await setStatus(page, { account: { email: "you@gmail.com", accountId: "acct-1", name: "Gyu", photo: null } });
  await expect(profileButton.locator(".profile-avatar-initial")).toHaveText("G");
  await setStatus(page, { state: "off", label: "Sync is off", account: null });
  await profileButton.click();
  await expect(profileMenu.locator(".profile-menu-identity")).toHaveText("NotePaneSync is off");
  await profileMenu.getByRole("menuitem", { name: "Turn on sync…" }).click();
  await expect(settings(page).getByRole("tab", { name: "Sync" })).toHaveAttribute("aria-selected", "true");
});

test("Settings > Sync before connecting, while signing in, and once connected", async ({ page }) => {
  await openApp(page, { status: { state: "off", label: "Sync is off", account: null } });
  await openSyncPage(page);
  const body = settings(page);
  await expect(body.getByText("Your notes on every device")).toBeVisible();
  await expect(body.getByText("Sees only its own Drive folder")).toBeVisible();
  await body.getByRole("button", { name: "Connect Google account" }).click();
  expect(await calls(page)).toContainEqual(["connect"]);

  await setStatus(page, { state: "signing-in", label: "Signing in…" });
  await expect(body.getByText("Waiting for your browser…")).toBeVisible();
  await body.getByRole("button", { name: "Cancel" }).click();
  expect(await calls(page)).toContainEqual(["disconnect"]);
  await expect(body.getByRole("button", { name: "Connect Google account" })).toBeVisible();

  await setStatus(page, {
    state: "synced",
    label: "Synced",
    account: { email: "you@gmail.com", accountId: "acct-1" },
    lastSyncedAt: Date.now(),
  });
  const card = page.getByTestId("sync-status-card");
  await expect(card).toContainText("Synced just now");
  await expect(card).toContainText("you@gmail.com");
  await expect(card.locator(".sync-stat")).toHaveText(["10Notes", "1Folder", "28In Trash"]);
  await card.getByRole("button", { name: "Sync now" }).click();
  expect(await calls(page)).toContainEqual(["syncNow"]);

  const devices = body.getByRole("region", { name: "Devices" });
  await expect(devices).toContainText("Mac mini");
  await expect(devices).toContainText("This Mac");
  await expect(devices).toContainText("MacBook Air");
  await expect(devices).toContainText("Last synced 5 min. ago");
  await expect(devices.getByRole("button", { name: "Remove MacBook Air" })).toBeVisible();
  const storage = body.getByRole("region", { name: "Storage" });
  await expect(storage).toContainText("52 MB of 15.0 GB used");
  await expect(storage.getByRole("meter", { name: "Google Drive space used" })).toHaveAttribute("aria-valuenow", String(52 * 1024 * 1024));

  // Show code shows it in place until Hide; then Change key gives a new code to save.
  await body.getByRole("button", { name: "Show code" }).click();
  await expect(body.getByTestId("sync-recovery-code")).toHaveAttribute("aria-label", "K7QF-2MXD-9RTA-LW4C-8HNP-3VZE");
  await body.getByRole("button", { name: "Hide" }).click();
  await expect(body.getByTestId("sync-recovery-code")).toHaveCount(0);
  await body.getByRole("button", { name: "Change key…" }).click();
  await page.getByRole("dialog", { name: "Change the key?" }).getByRole("button", { name: "Change key" }).click();
  const newCode = page.getByRole("dialog", { name: "Save your new recovery code" });
  await expect(newCode.getByTestId("sync-recovery-code")).toHaveText("N3WC-0DE0-0000-1111-2222-3333");
  await expect(newCode.getByRole("button", { name: "Continue" })).toBeDisabled();
  await newCode.getByLabel("I saved my recovery code somewhere safe").check();
  await newCode.getByRole("button", { name: "Continue" }).click();
  await expect(newCode).toHaveCount(0);
  expect(await calls(page)).toContainEqual(["rotateKey"]);
});

test("the first device shows its recovery code and goes on only once it is saved", async ({ page }) => {
  await openApp(page, { status: { state: "off", label: "Sync is off", account: null } });
  await openSyncPage(page);
  await settings(page).getByRole("button", { name: "Connect Google account" }).click();
  await setStatus(page, { state: "signing-in", label: "Signing in…" });
  await setStatus(page, {
    state: "save-code",
    label: "Save your recovery code",
    recoveryCode: "K7QF-2MXD-9RTA-LW4C-8HNP-3VZE",
  });
  const dialog = page.getByRole("dialog", { name: "Save your recovery code" });
  await expect(dialog.getByTestId("sync-recovery-code")).toHaveText("K7QF-2MXD-9RTA-LW4C-8HNP-3VZE");
  await expect(dialog).toContainText("Nobody else has it, not NotePane and not Google");
  await expect(dialog.getByRole("button", { name: "Continue" })).toBeDisabled();
  await dialog.getByLabel("I saved my recovery code somewhere safe").check();
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await calls(page)).toContainEqual(["confirmCodeSaved"]);
  await expect(page.getByTestId("sync-status-card")).toBeVisible();
});

test("joining asks for the recovery code, says when it doesn't match, then shows what was combined", async ({ page }) => {
  await openApp(page, { status: { state: "off", label: "Sync is off", account: null } });
  await openSyncPage(page);
  await settings(page).getByRole("button", { name: "Connect Google account" }).click();
  await setStatus(page, { state: "needs-code", label: "Enter recovery code", joinFrom: "MacBook Air" });

  const dialog = page.getByRole("dialog", { name: "Enter your recovery code" });
  await expect(dialog).toContainText("This Google account already syncs NotePane from MacBook Air.");
  await expect(dialog).toContainText("is added to the synced notes. Nothing is deleted.");
  const join = dialog.getByRole("button", { name: "Join" });
  await expect(join).toBeDisabled();
  const field = dialog.getByRole("textbox", { name: "Recovery code" });
  await field.fill("AAAA-BBBB-CCCC-DDDD-EEEE-FFFF");
  await join.click();
  await expect(dialog.getByRole("alert")).toHaveText("That code doesn't match. Check the code you saved on MacBook Air.");

  await field.fill("k7qf 2mxd 9rta lw4c 8hnp 3vze");
  await join.click();
  const result = page.getByRole("dialog", { name: "Your notes are combined" });
  await expect(result).toContainText("Every synced device now shows the same 16 notes.");
  await expect(result).toContainText("Saved a safety copy first");
  await expect(result).toContainText("Added 8 notes from this Mac");
  await expect(result).toContainText("1 note was already the same");
  await expect(result).toContainText("1 note had two versions, both kept");
  await expect(result).toContainText("2 notes are named “TODO List”");
  await expect(result).toContainText("Folders named “회의” were combined");
  await result.getByRole("button", { name: "Show" }).click();
  expect(await calls(page)).toContainEqual(["showSafetyCopy"]);
  await result.getByRole("button", { name: "Done" }).click();
  await expect(result).toHaveCount(0);
});

test("a note with versions shows the banner, compares them and keeps all or only one", async ({ page }) => {
  await openApp(page, {
    withVersionNote: true,
    status: { state: "to-check", label: "1 note to check", notesToCheck: [VERSIONS(2)] },
  });
  // The sidebar marks the version note with the device that wrote it.
  const versionRow = page.locator(".session-tab-row.is-sync-version").first();
  await expect(versionRow.locator(".session-version-tag")).toHaveText("Mac mini");
  await expect(versionRow.locator(".session-name")).toHaveText("TODO List");

  const banner = page.locator(".sync-version-banner");
  await expect(banner).toHaveText(/Also edited on Mac mini\. Both versions are kept\./);
  await banner.getByRole("button", { name: "Compare" }).click();
  const dialog = page.getByRole("dialog", { name: "Two versions of “TODO List”" });
  // A side-by-side diff: the differing line pairs up, only the added word is marked.
  const diff = dialog.getByTestId("sync-diff");
  const changed = diff.locator('.sync-diff-row[data-kind="change"]');
  await expect(changed).toHaveCount(1);
  await expect(changed.locator('[data-side="a"]')).toHaveText(/Review the sync mockup$/);
  await expect(changed.locator('[data-side="b"]')).toHaveText(/Review the sync mockup today$/);
  await expect(changed.locator('[data-side="b"] .sync-diff-mark')).toHaveText([" today"]);
  await expect(changed.locator('[data-side="a"] .sync-diff-mark')).toHaveCount(0);
  await expect(diff.locator('.sync-diff-row[data-kind="same"]')).toHaveCount(2);
  await expect(dialog.getByRole("radio", { name: /MacBook Air/ })).toHaveAttribute("aria-checked", "true");
  await dialog.getByRole("button", { name: "Keep all" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await calls(page)).toContainEqual(["chooseVersion", { noteId: "todo", keep: "all" }]);
  await expect(banner).toHaveCount(0);

  // Three versions: a list and a preview; Keep only this version keeps the one picked.
  await setStatus(page, { state: "to-check", label: "1 note to check", notesToCheck: [VERSIONS(3)] });
  await expect(banner).toHaveText(/Also edited on 2 other devices\. All 3 versions are kept\./);
  await banner.getByRole("button", { name: "Compare" }).click();
  const three = page.getByRole("dialog", { name: "3 versions of “TODO List”" });
  await three.getByRole("radio", { name: /iMac/ }).click();
  await expect(three.getByRole("region", { name: "iMac version" }).locator("li.is-diff"))
    .toHaveText(["Write the API contract and the tests"]);
  await three.getByRole("button", { name: "Keep only this version" }).click();
  await expect(three).toHaveCount(0);
  expect(await calls(page)).toContainEqual(["chooseVersion", { noteId: "todo", keep: "todo-imac" }]);
});

test("Settings > Sync lists notes to check with Review", async ({ page }) => {
  await openApp(page, {
    withVersionNote: true,
    status: { state: "to-check", label: "1 note to check", notesToCheck: [VERSIONS(2)] },
  });
  await pill(page).click();
  const card = page.getByTestId("sync-status-card");
  await expect(card).toContainText("1 note has two versions");
  await expect(card).toContainText("TODO List was edited on MacBook Air and on Mac mini at the same time. Both versions are kept until you choose.");
  await card.getByRole("button", { name: "Review TODO List" }).click();
  await expect(page.getByRole("dialog", { name: "Two versions of “TODO List”" })).toBeVisible();
});

test("Trash lists notes deleted on other devices and restores them", async ({ page }) => {
  const now = Date.now();
  await openApp(page, {
    recentlyDeleted: [
      { noteId: "trip", title: "여행 준비", device: "MacBook Air", deletedAt: now, expiresAt: now + 28 * 24 * 60 * MINUTE - MINUTE },
      { noteId: "reading", title: "읽을거리", device: "iMac", deletedAt: now, expiresAt: now + 12 * 24 * 60 * MINUTE - MINUTE },
    ],
  });
  await page.keyboard.press(MAC_PREFERENCES_SHORTCUT);
  await settings(page).getByRole("tab", { name: "Trash" }).click();
  const section = settings(page).getByRole("region", { name: "Deleted on other devices" });
  await expect(section).toContainText("Deleted on MacBook Air · 28 days left");
  await expect(section).toContainText("Deleted on iMac · 12 days left");
  await expect(section).toContainText("They are kept here for 30 days.");
  await section.getByRole("button", { name: "Restore 여행 준비" }).click();
  await expect(section).not.toContainText("여행 준비");
  expect(await calls(page)).toContainEqual(["restoreDeleted", "trip"]);
  // The ordinary Trash list is still there below.
  await expect(settings(page).getByText("Deleted notes", { exact: true })).toBeVisible();
});

test("many deletions from another device wait for an answer", async ({ page }) => {
  const notes = Array.from({ length: 12 }, (_, index) => ({ id: `n${index}`, title: `Note ${index + 1}` }));
  const pending = { state: "deletions-to-confirm", label: "12 deletions to confirm", pendingDeletions: { device: "MacBook Air", notes } };
  await openApp(page, { status: pending });
  await expect(pill(page)).toHaveText("12 deletions to confirm");
  await pill(page).click();
  const dialog = page.getByRole("dialog", { name: "MacBook Air deleted 12 notes" });
  await expect(dialog).toContainText("Nothing has been deleted on this Mac yet.");
  await expect(dialog.locator(".sync-result-row")).toHaveCount(6);
  await expect(dialog).toContainText("…and 7 more");
  await dialog.getByRole("button", { name: "Keep them here" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await calls(page)).toContainEqual(["confirmDeletions", { deleteHere: false }]);

  await setStatus(page, pending);
  await pill(page).click();
  await page.getByRole("dialog", { name: "MacBook Air deleted 12 notes" }).getByRole("button", { name: "Delete here too" }).click();
  expect(await calls(page)).toContainEqual(["confirmDeletions", { deleteHere: true }]);
});

test("Disconnect and Delete synced data ask first", async ({ page }) => {
  await openApp(page, { status: { pendingCount: 2, pendingIntentCount: 1, missingAssetCount: 3 } });
  await openSyncPage(page);
  await settings(page).getByText("Turn off sync").click();
  await settings(page).getByRole("button", { name: "Disconnect…" }).click();
  const disconnect = page.getByRole("dialog", { name: "Disconnect this Mac?" });
  await expect(disconnect).toContainText("2 changes haven't been uploaded yet");
  await expect(disconnect).toContainText("3 attachments are only on other devices");
  await expect(disconnect).toContainText("1 step from this Mac hasn't reached the other devices yet");
  await disconnect.getByRole("button", { name: "Cancel" }).click();
  await expect(disconnect).toHaveCount(0);

  await settings(page).getByRole("button", { name: "Delete synced data…" }).click();
  const remove = page.getByRole("dialog", { name: "Delete synced data from Google Drive?" });
  const deleteButton = remove.getByRole("button", { name: "Delete" });
  await expect(deleteButton).toBeDisabled();
  await remove.getByRole("textbox", { name: "Device name" }).fill("Mac min");
  await expect(deleteButton).toBeDisabled();
  await remove.getByRole("textbox", { name: "Device name" }).fill("Mac mini");
  await deleteButton.click();
  await expect(remove).toHaveCount(0);
  expect(await calls(page)).toContainEqual(["deleteDriveData"]);
  await expect(settings(page).getByRole("button", { name: "Connect Google account" })).toBeVisible();
});

test("Disconnect turns sync off here", async ({ page }) => {
  await openApp(page);
  await openSyncPage(page);
  await settings(page).getByText("Turn off sync").click();
  await settings(page).getByRole("button", { name: "Disconnect…" }).click();
  await page.getByRole("dialog", { name: "Disconnect this Mac?" }).getByRole("button", { name: "Disconnect" }).click();
  expect(await calls(page)).toContainEqual(["disconnect"]);
  await expect(settings(page).getByRole("button", { name: "Connect Google account" })).toBeVisible();
});

test("extra protection is off by default, turns on with a code to save, and off again after a warning", async ({ page }) => {
  await openApp(page, { status: { protection: "account" } });
  await openSyncPage(page);
  const body = settings(page);
  const toggle = body.getByRole("switch", { name: "Extra protection" });
  await expect(toggle).not.toBeChecked();
  await expect(body.locator('[data-setting-id="syncExtraProtection"]')).toContainText("your Google sign-in opens your notes");
  // Without it there is no code to show or change.
  await expect(body.getByRole("button", { name: "Show code" })).toHaveCount(0);
  await expect(body.getByRole("button", { name: "Change key…" })).toHaveCount(0);

  await toggle.click();
  const turnOn = page.getByRole("dialog", { name: "Turn on extra protection?" });
  await expect(turnOn).toContainText("Google can't read them");
  await turnOn.getByRole("button", { name: "Turn on" }).click();
  const saveCode = page.getByRole("dialog", { name: "Save your recovery code" });
  await expect(saveCode).toContainText("Extra protection is on");
  await expect(saveCode.getByTestId("sync-recovery-code")).toHaveText("PR0T-ECT0-0000-1111-2222-3333");
  await saveCode.getByLabel("I saved my recovery code somewhere safe").check();
  await saveCode.getByRole("button", { name: "Continue" }).click();
  await expect(toggle).toBeChecked();
  await expect(body.getByRole("button", { name: "Show code" })).toBeVisible();

  await toggle.click();
  const turnOff = page.getByRole("dialog", { name: "Turn off extra protection?" });
  await expect(turnOff).toContainText("or Google itself, could then read");
  await turnOff.getByRole("button", { name: "Turn off" }).click();
  await expect(turnOff).toHaveCount(0);
  await expect(toggle).not.toBeChecked();
  expect((await calls(page)).filter(([name]) => name === "setProtection")).toEqual([["setProtection", true], ["setProtection", false]]);
});

test("removing a lost device goes on to change the key", async ({ page }) => {
  await openApp(page);
  await openSyncPage(page);
  await settings(page).getByRole("button", { name: "Remove MacBook Air" }).click();
  const dialog = page.getByRole("dialog", { name: "Remove MacBook Air?" });
  await dialog.getByLabel("This device was lost. Also change the key.").check();
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("dialog", { name: "Save your new recovery code" })).toBeVisible();
  const recorded = await calls(page);
  expect(recorded).toContainEqual(["removeDevice", "device-air"]);
  expect(recorded).toContainEqual(["rotateKey"]);
});

test("a build without a Google client ID says sync is not available", async ({ page }) => {
  await openApp(page, { status: { state: "unavailable", label: "Sync is not available in this build", available: false, account: null } });
  await expect(pill(page)).toHaveCount(0);
  await openSyncPage(page);
  await expect(settings(page).getByText("Sync is not available in this build")).toBeVisible();
  await expect(settings(page).getByRole("button", { name: "Connect Google account" })).toHaveCount(0);
});

test("the browser preview has no sync page", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".bn-editor")).toBeVisible();
  await page.keyboard.press(modifierShortcut(","));
  await expect(settings(page)).toBeVisible();
  await expect(settings(page).getByRole("tab", { name: "Backup" })).toBeVisible();
  await expect(settings(page).getByRole("tab", { name: "Sync" })).toHaveCount(0);
  await expect(pill(page)).toHaveCount(0);
});

test("the first run offers sync once", async ({ page }) => {
  await openApp(page, { status: { state: "off", label: "Sync is off", account: null, prompt: "welcome" } });
  const offer = page.getByRole("dialog", { name: "Keep your notes on every device" });
  await expect(offer).toContainText("Notes are encrypted before they leave this Mac.");
  await offer.getByRole("button", { name: "Not now" }).click();
  await expect(offer).toHaveCount(0);
  expect(await calls(page)).toContainEqual(["dismissPrompt"]);

  await setStatus(page, { prompt: "welcome" });
  await page.getByRole("dialog", { name: "Keep your notes on every device" })
    .getByRole("button", { name: "Sync with Google Drive" }).click();
  expect(await calls(page)).toContainEqual(["connect"]);
  await expect(settings(page).getByRole("tab", { name: "Sync" })).toHaveAttribute("aria-selected", "true");
});

// Design 5.3: another device's version of the open note.

const blockText = (page, id) => page.locator(`.bn-block-outer[data-id="${id}"] .bn-inline-content`).first();
const caretBlockId = (page) => page.evaluate(() => {
  const node = window.getSelection()?.anchorNode;
  const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  return element?.closest(".bn-block-outer")?.getAttribute("data-id") ?? null;
});

// Whether the caret is collapsed at the very end of block `id`'s text, both on screen and in the
// editor's own state (ProseMirror reads a DOM selection change a moment later; a transaction in
// between puts the caret back where its state still had it).
const caretAtEnd = (page, id) => page.evaluate((blockId) => {
  const selection = window.getSelection();
  const content = document.querySelector(`.bn-block-outer[data-id="${blockId}"] .bn-inline-content`);
  if (!selection?.isCollapsed || !content || !content.contains(selection.anchorNode)) {
    return false;
  }
  const rest = document.createRange();
  rest.setStart(selection.anchorNode, selection.anchorOffset);
  rest.setEnd(content, content.childNodes.length);
  const state = document.querySelector(".ProseMirror")?.editor?.state;
  const head = state?.selection.$head;
  const stateAtEnd = Boolean(head) && state.selection.empty &&
    head.parentOffset === head.parent.content.size && head.parent.textContent === content.textContent;
  return rest.toString() === "" && stateAtEnd;
}, id);

// Clicks the block and moves the caret to its end, waiting until the editor really put it there
// (the click can land mid-line and End is taken in a moment later).
async function placeCaretAtEnd(page, id) {
  await blockText(page, id).click();
  await page.keyboard.press("End");
  await expect.poll(() => caretAtEnd(page, id)).toBe(true);
}

const remoteBlocks = (page, texts) => page.evaluate((entries) =>
  entries.map(([id, text]) => window.makeParagraph(id, text)), texts);

test("another device's change comes in while the caret stays in an untouched block", async ({ page }) => {
  await openApp(page);
  await placeCaretAtEnd(page, "todo-3");
  const blocks = await remoteBlocks(page, [
    ["todo-1", "Write the API contract (from MacBook Air)"],
    ["todo-2", "Review the sync mockup"],
    ["todo-3", "Book the trip"],
  ]);
  const newHash = await page.evaluate((next) => window.fakeNotes.remote("todo", next), blocks);

  await expect(blockText(page, "todo-1")).toHaveText("Write the API contract (from MacBook Air)");
  // The caret is where the user left it: the end of the untouched line.
  expect(await caretAtEnd(page, "todo-3")).toBe(true);
  // Taking the change in is not an edit of this device: nothing was saved for it.
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => window.fakeNotes.saves.length)).toBe(0);

  await page.keyboard.type("!");
  await expect(blockText(page, "todo-3")).toHaveText("Book the trip!");
  await expect.poll(() => page.evaluate(() => window.fakeNotes.saves.length)).toBeGreaterThan(0);
  const lastSave = await page.evaluate(() => window.fakeNotes.saves.at(-1));
  expect(lastSave.baseBodyHash).toBe(newHash);

  // Undo takes back only this device's typing, not the change that came in.
  await page.keyboard.press(modifierShortcut("z"));
  await expect(blockText(page, "todo-3")).toHaveText("Book the trip");
  await expect(blockText(page, "todo-1")).toHaveText("Write the API contract (from MacBook Air)");
});

test("a change that arrives during an IME composition waits for it to end", async ({ page }) => {
  await openApp(page);
  await placeCaretAtEnd(page, "todo-3");
  const client = await page.context().newCDPSession(page);
  await client.send("Input.imeSetComposition", { text: "ㅎ", selectionStart: 1, selectionEnd: 1 });
  await expect(blockText(page, "todo-3")).toHaveText("Book the tripㅎ");

  const blocks = await remoteBlocks(page, [
    ["todo-1", "Write the API contract (from MacBook Air)"],
    ["todo-2", "Review the sync mockup"],
    ["todo-3", "Book the trip"],
  ]);
  await page.evaluate((next) => window.fakeNotes.remote("todo", next), blocks);
  // The composition is still open: the change waits.
  await page.waitForTimeout(500);
  await expect(blockText(page, "todo-1")).toHaveText("Write the API contract");
  await expect(blockText(page, "todo-3")).toHaveText("Book the tripㅎ");

  await client.send("Input.insertText", { text: "한" });
  await expect(blockText(page, "todo-1")).toHaveText("Write the API contract (from MacBook Air)");
  await expect(blockText(page, "todo-3")).toHaveText("Book the trip한");
});

test("a save main merged with a newer version comes back into the editor", async ({ page }) => {
  await openApp(page);
  // Another device changed the first block meanwhile; main merges it with this save's third.
  const blocks = await remoteBlocks(page, [
    ["todo-1", "Write the API contract (edited on iMac)"],
    ["todo-2", "Review the sync mockup"],
    ["todo-3", "Book the trip"],
  ]);
  await page.evaluate((next) => window.fakeNotes.storeRemoteQuietly("todo", next), blocks);

  await placeCaretAtEnd(page, "todo-3");
  await page.keyboard.type(" soon");
  await expect(blockText(page, "todo-1")).toHaveText("Write the API contract (edited on iMac)");
  await expect(blockText(page, "todo-3")).toHaveText("Book the trip soon");
  expect(await caretBlockId(page)).toBe("todo-3");
  const stored = await page.evaluate(() => JSON.parse(window.fakeNotes.get("todo").blocksJSON));
  expect(stored[0].content[0].text).toBe("Write the API contract (edited on iMac)");
  expect(stored[2].content[0].text).toBe("Book the trip soon");
});

test("the open note deleted on another device can be kept", async ({ page }) => {
  await openApp(page, { withVersionNote: true });
  await page.evaluate(() => window.fakeNotes.removeRemote("todo", "deleted"));
  const notice = page.locator(".sticky-toast").filter({ hasText: "“TODO List” was deleted on another device." });
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "Keep a copy" }).click();
  expect(await calls(page)).toContainEqual(["restoreDeleted", "todo"]);
  await expect(notice).toHaveCount(0);
});

test("the open note moved to Trash on another device can be brought back", async ({ page }) => {
  await openApp(page, { withVersionNote: true });
  await page.evaluate(() => window.fakeNotes.removeRemote("todo", "trash"));
  const notice = page.locator(".sticky-toast").filter({ hasText: "“TODO List” was moved to Trash on another device." });
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "Undo" }).click();
  expect(await calls(page)).toContainEqual(["restoreNote", "todo"]);
});

test("an empty Google account other than the last one asks before syncing starts there", async ({ page }) => {
  await openApp(page, { status: { state: "off", label: "Sync is off", account: null } });
  await page.evaluate(() => {
    window.fakeSync.nextConnect = {
      ok: false,
      error: { code: "empty-account", email: "other@gmail.com", message: "" },
    };
  });
  await openSyncPage(page);
  await settings(page).getByRole("button", { name: "Connect Google account" }).click();
  const ask = page.getByRole("dialog", { name: "This Google account has no NotePane data. Start syncing with it?" });
  await expect(ask).toContainText("other@gmail.com has no synced notes yet.");
  await ask.getByRole("button", { name: "Start syncing" }).click();
  await expect(ask).toHaveCount(0);
  expect(await calls(page)).toContainEqual(["connect", { startEmpty: true }]);
});

const savedText = (page, noteId, text) => page.evaluate(
  ({ id, wanted }) => window.fakeNotes.saves.some((save) => save.noteId === id && save.blocksJSON.includes(wanted)),
  { id: noteId, wanted: text },
);

test("an IME composition in a note another device removes is saved before the window moves on", async ({ page }) => {
  await openApp(page, { withVersionNote: true });
  await placeCaretAtEnd(page, "todo-3");
  const client = await page.context().newCDPSession(page);
  await client.send("Input.imeSetComposition", { text: "한", selectionStart: 1, selectionEnd: 1 });
  await expect(blockText(page, "todo-3")).toHaveText("Book the trip한");
  await page.evaluate(() => window.fakeNotes.removeRemote("todo", "trash"));
  // The composed text is saved while the editor still shows the note, before another note
  // takes its place.
  await expect(page.locator('.bn-block-outer[data-id="todo-3"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.fakeNotes.saves.some((save) =>
    save.noteId === "todo" && save.onScreen && save.blocksJSON.includes("Book the trip한")))).toBe(true);
});

test("a save main answers with nothing stays unsaved and is tried again", async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => {
    window.fakeNotes.saveAnswersNull = true;
  });
  await placeCaretAtEnd(page, "todo-3");
  await page.keyboard.type(" soon");
  await expect(page.locator(".sticky-toast")).toContainText("Could not save this note");
  await page.evaluate(() => {
    window.fakeNotes.saveAnswersNull = false;
  });
  // The edit was not dropped as saved: the retry stores it.
  await expect.poll(() => page.evaluate(() =>
    JSON.parse(window.fakeNotes.get("todo").blocksJSON)[2].content[0].text), { timeout: 8000 })
    .toBe("Book the trip soon");
});

test("a sticky window keeps a note deleted on another device and offers a copy", async ({ page }) => {
  await openApp(page, { withVersionNote: true, layoutMode: "sticky" });
  await page.evaluate(() => window.fakeNotes.removeRemote("todo", "deleted"));
  const notice = page.getByRole("dialog", { name: "This note was deleted on another device." });
  await expect(notice).toBeVisible();
  await expect(blockText(page, "todo-1")).toHaveText("Write the API contract");
  await notice.getByRole("button", { name: "Keep a copy" }).click();
  await expect(notice).toHaveCount(0);
  expect(await calls(page)).toContainEqual(["restoreDeleted", "todo"]);
});

test("a sticky window keeps a note moved to Trash on another device until it is closed", async ({ page }) => {
  await openApp(page, { withVersionNote: true, layoutMode: "sticky" });
  await page.evaluate(() => window.fakeNotes.removeRemote("todo", "trash"));
  const notice = page.getByRole("dialog", { name: "This note was moved to Trash on another device." });
  await expect(notice).toBeVisible();
  await expect(blockText(page, "todo-1")).toHaveText("Write the API contract");
  await notice.getByRole("button", { name: "Close" }).click();
  expect(await calls(page)).toContainEqual(["closeCurrentWindow"]);
});

test("a sticky window shows its note's sync state in the corner", async ({ page }) => {
  await openApp(page, { layoutMode: "sticky" });
  await expect(pill(page)).toHaveCount(0);
  const chip = page.getByTestId("note-sync-chip");
  await expect(chip).toHaveCount(0);

  // Another note's edit waiting says nothing here.
  await setStatus(page, { state: "syncing", label: "Syncing…", pendingNoteIds: ["other"], transferring: false });
  await expect(chip).toHaveCount(0);

  // This note's edits waiting for the typing to pause say nothing either: they are saved here.
  await setStatus(page, { pendingNoteIds: ["todo"] });
  await page.waitForTimeout(1000);
  await expect(chip).toHaveCount(0);

  await setStatus(page, { uploadingNoteIds: ["todo"] });
  await expect(chip).toHaveAttribute("data-state", "uploading");
  await expect(chip).toHaveAccessibleName("Uploading this note");
  await expect(chip).toHaveText("");

  await setStatus(page, { state: "synced", label: "Synced", pendingNoteIds: [], uploadingNoteIds: [] });
  await expect(chip).toHaveAttribute("data-state", "done");
  await expect(chip.locator(".sync-glyph")).toHaveAttribute("data-state", "done");
  await expect(chip).toHaveCount(0, { timeout: 4000 });

  // Changes coming in from Drive show here too.
  await setStatus(page, { state: "syncing", label: "Syncing…", transferring: true });
  await expect(chip).toHaveAttribute("data-state", "receiving");

  await setStatus(page, { state: "offline", label: "Offline", transferring: false, pendingNoteIds: ["todo"] });
  await expect(chip).toHaveAttribute("data-state", "offline");
  await expect(chip).toHaveAccessibleName("Offline: saved on this device");
});

test("the tabs layout shows sync once, in the header", async ({ page }) => {
  await openApp(page);
  await setStatus(page, { state: "syncing", label: "Syncing…", uploadingNoteIds: ["todo"] });
  await expect(pill(page)).toHaveAttribute("data-glyph", "uploading");
  await setStatus(page, { uploadingNoteIds: [], transferring: true });
  await expect(pill(page)).toHaveAttribute("data-glyph", "receiving");
  await expect(page.getByTestId("note-sync-chip")).toHaveCount(0);
});

test("a moment of sync work does not blink the header and editor glyphs", async ({ page }) => {
  await openApp(page);
  const glyph = pill(page).locator(".sync-glyph");
  await expect(glyph).toHaveAttribute("data-state", "done");
  const seen = await page.evaluate(async () => {
    const states = new Set();
    const element = document.querySelector("[data-testid=sync-status-pill] .sync-glyph");
    const observer = new MutationObserver(() => states.add(element.dataset.state));
    observer.observe(element, { attributes: true, attributeFilter: ["data-state"] });
    window.fakeSync.set({ state: "syncing", label: "Syncing…", pendingCount: 1, pendingNoteIds: ["todo"], uploadingNoteIds: ["todo"] });
    await new Promise((resolve) => setTimeout(resolve, 300));
    window.fakeSync.set({ state: "synced", label: "Synced", pendingCount: 0, pendingNoteIds: [] });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    observer.disconnect();
    return [...states];
  });
  expect(seen).toEqual([]);
  await expect(page.getByTestId("note-sync-chip")).toHaveCount(0);
});

test("a note another device changed in the background marks its tab and lights up what changed when opened", async ({ page }) => {
  await openApp(page, { withVersionNote: true });
  const miniRow = page.locator(".session-tab-row").filter({ has: page.locator(".session-version-tag", { hasText: "Mac mini" }) });
  await expect(miniRow).toHaveCount(1);
  await expect(miniRow.locator(".session-sync-arrival")).toHaveCount(0);

  const blocks = await remoteBlocks(page, [
    ["v-1", "Write the API contract"],
    ["v-2", "Review the sync mockup today and tomorrow"],
    ["v-3", "Book the trip"],
  ]);
  await page.evaluate((next) => window.fakeNotes.remote("todo-mini", next), blocks);
  // The open note is untouched; the other tab gets the mark.
  await expect(miniRow.locator(".session-sync-arrival")).toHaveAttribute("aria-label", "Updated on another device");
  await expect(page.locator(".has-sync-arrival")).toHaveCount(1);

  await miniRow.locator(".session-name").click();
  await expect(blockText(page, "v-2")).toHaveText("Review the sync mockup today and tomorrow");
  // Only the changed block lights up, and the mark is gone.
  await expect(page.locator('.bn-block-outer[data-id="v-2"]')).toHaveClass(/is-remote-reveal/);
  await expect(page.locator('.bn-block-outer[data-id="v-1"]')).not.toHaveClass(/is-remote-reveal/);
  await expect(page.locator(".session-sync-arrival")).toHaveCount(0);
  await expect(page.locator('.bn-block-outer[data-id="v-2"]')).not.toHaveClass(/is-remote-reveal/, { timeout: 5000 });
});

test("the header's sync light stays lit while nothing changes and switches on when a sync ends", async ({ page }) => {
  await openApp(page, { withVersionNote: true });
  const glyph = pill(page).locator(".sync-glyph");
  await expect(glyph).toHaveAttribute("data-state", "done");
  const miniRow = page.locator(".session-tab-row").filter({ has: page.locator(".session-version-tag", { hasText: "Mac mini" }) });
  await miniRow.locator(".session-name").click();
  await expect(miniRow).toHaveClass(/active/);
  // The header came back with the note: its light stays lit, without switching on again.
  await expect(glyph).toHaveAttribute("data-still", "");
  expect(await glyph.locator(".sync-glyph-light").evaluate((light) => light.getAnimations().length)).toBe(0);

  // A sync that really ends still switches the light on.
  await setStatus(page, { state: "syncing", label: "Syncing…", uploadingNoteIds: ["todo-mini"] });
  await expect(pill(page)).toHaveAttribute("data-glyph", "uploading");
  await setStatus(page, { state: "synced", label: "Synced", uploadingNoteIds: [] });
  await expect(glyph).toHaveAttribute("data-state", "done");
  await expect(glyph).not.toHaveAttribute("data-still", "");
  expect(await glyph.locator(".sync-glyph-light").evaluate((light) => light.getAnimations().length)).toBe(1);
});
