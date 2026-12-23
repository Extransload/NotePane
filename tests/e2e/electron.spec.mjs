import { _electron as electron, expect, test } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readStoredState, updateStoredDevice } from "./support/stored-state.mjs";
import { deterministicBlockId } from "../../src/model/blockIds.js";

// Theme palettes, from the file the app reads them from.
const THEMES = JSON.parse(fs.readFileSync(path.join(process.cwd(), "electron", "themes.json"), "utf8"));
const themePalette = (themeId) => THEMES.find((theme) => theme.id === themeId).palette;

// Each test writes to its own temporary user-data and export directories.
// They are removed afterwards so runs do not leave hundreds behind in $TMPDIR.
const temporaryDirectories = [];

function createTemporaryDirectory(prefix) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

test.afterEach(() => {
  while (temporaryDirectories.length > 0) {
    fs.rmSync(temporaryDirectories.pop(), { recursive: true, force: true });
  }
});

// A suite running in the background must not flash note windows over the person's screen.
test("Electron test windows stay out of sight", async () => {
  const electronApp = await launchApp(createTemporaryDirectory("notepane-hidden-"));

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    expect(await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((window) => window.getOpacity()))).toEqual([0]);
  } finally {
    await electronApp.close();
  }
});

test("Electron Settings > General shows the app version and leaves update checks to the installed app", async () => {
  const electronApp = await launchApp(createTemporaryDirectory("notepane-general-"));

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    const { version, electronVersion, chromiumVersion } = await electronApp.evaluate(({ app }) => ({
      version: app.getVersion(),
      electronVersion: process.versions.electron,
      chromiumVersion: process.versions.chrome,
    }));

    const preferences = await openSettings(page);
    await preferences.getByRole("tab", { name: "General" }).click();
    const general = preferences.getByRole("tabpanel", { name: "General" });
    await expect(general.getByTestId("app-version")).toHaveText(`NotePane ${version}`);
    await expect(general.getByTestId("app-runtime"))
      .toHaveText(`Electron ${electronVersion} · Chromium ${chromiumVersion}`);

    // A test build is unpackaged, so the main process runs no update check.
    await general.getByRole("button", { name: "Check for updates" }).click();
    await expect(general.getByTestId("update-status")).toHaveText("Update checks run in the installed app");
  } finally {
    await electronApp.close();
  }
});

test("Electron app opens a sticky window and persists editor content", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  const exportDirectory = createTemporaryDirectory("notepane-export-");
  const electronApp = await launchApp(userDataDirectory, exportDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    await expect(page.getByRole("heading", { name: "NotePane", exact: true }))
      .toHaveCount(0);

    await page.getByRole("tab").first().dblclick();
    await page.getByLabel("Session name").fill("Project note");
    await page.keyboard.press("Enter");
    await chooseAppTheme(page, "notepane-dark");
    await clickMenuItem(electronApp, "Settings…");
    await expect(page.getByRole("dialog", { name: "Preferences window" }))
      .toBeVisible();
    await expect(page.getByLabel("RGB session tab color value")).toHaveCount(0);
    await page.getByRole("button", { name: "Close preferences" }).click();
    await expect(page.getByRole("dialog", { name: "Preferences window" }))
      .toHaveCount(0);

    await page.locator(".session-tab-row").first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Color…" }).click();
    const sessionColorPanel = page.getByRole("dialog", { name: "Session color panel" });
    await expect(sessionColorPanel).toBeVisible();
    await page.getByLabel("RGB session tab color value").fill("rgb(255 255 255)");
    await sessionColorPanel.getByRole("button", { name: "Close preferences" }).click();
    await expect(sessionColorPanel)
      .toHaveCount(0);
    await page.addStyleTag({
      content: ".bn-editor { padding-bottom: 1400px !important; }",
    });
    await page.getByRole("paragraph").filter({ hasText: /^$/ }).last().click();
    await page.keyboard.insertText("electron persistence probe");
    await page.getByRole("button", { name: "Export" }).click();
    await page.getByRole("menu", { name: "Export format" })
      .getByRole("menuitem", { name: /PDF/ })
      .click();
    await expect(page.locator(".sticky-toast-success"))
      .toHaveText("PDF exported");
    await expect(page.locator(".sticky-toast-success"))
      .toHaveCount(0, { timeout: 5000 });

    const notesPath = path.join(userDataDirectory, "notes.json");
    await expect.poll(() => fs.existsSync(notesPath)).toBe(true);
    await expect.poll(
      () => fs.existsSync(path.join(exportDirectory, "Project note.pdf")),
      { timeout: 20_000 },
    )
      .toBe(true);

    await page.getByRole("button", { name: "Export" }).click();
    await page.getByRole("menu", { name: "Export format" })
      .getByRole("menuitem", { name: /Markdown/ })
      .click();
    await expect(page.locator(".sticky-toast-success")).toHaveText("Markdown exported");
    await expect.poll(
      () => fs.existsSync(path.join(exportDirectory, "Project note.md")),
      { timeout: 20_000 },
    )
      .toBe(true);

    // The Export window: an HTML page, a PNG of the whole note, and every note as Markdown files.
    const exportWith = async (format, scope = "This note") => {
      await page.getByRole("button", { name: "Export" }).click();
      await page.getByRole("menu", { name: "Export format" })
        .getByRole("menuitem", { name: /Options/ })
        .click();
      const exportDialog = page.getByRole("dialog", { name: "Export" });
      await exportDialog.getByRole("radiogroup", { name: "Export what" })
        .getByRole("radio", { name: scope })
        .click();
      await exportDialog.getByRole("radio", { name: format, exact: true }).click();
      await exportDialog.getByRole("button", { name: /^Export .*\.\.\.$/ }).click();
      await expect(exportDialog).toHaveCount(0);
    };
    await exportWith("HTML");
    await expect(page.locator(".sticky-toast-success")).toHaveText("HTML exported");
    const htmlPath = path.join(exportDirectory, "Project note.html");
    await expect.poll(() => fs.existsSync(htmlPath), { timeout: 20_000 }).toBe(true);
    expect(fs.readFileSync(htmlPath, "utf8")).toContain("electron persistence probe");

    await exportWith("Image");
    await expect(page.locator(".sticky-toast-success")).toHaveText("Image exported", { timeout: 20_000 });
    const pngPath = path.join(exportDirectory, "Project note.png");
    await expect.poll(() => fs.existsSync(pngPath), { timeout: 20_000 }).toBe(true);
    expect(fs.readFileSync(pngPath).subarray(1, 4).toString("latin1")).toBe("PNG");

    await exportWith("Markdown", "All notes");
    await expect(page.locator(".sticky-toast-success")).toHaveText("1 note exported");
    const allNotesPath = path.join(exportDirectory, "NotePane", "Project note.md");
    await expect.poll(() => fs.existsSync(allNotesPath), { timeout: 20_000 }).toBe(true);
    expect(fs.readFileSync(allNotesPath, "utf8")).toMatch(/^---\ntitle: "Project note"/);

    const persistedState = readStoredState(userDataDirectory);
    const notes = persistedState.notes;
    expect(notes).toHaveLength(1);
    expect(persistedState.appTheme).toEqual({ themeId: "notepane-dark", mode: "dark" });
    expect(persistedState.layoutMode).toBe("tabs");
    expect(notes[0].title).toBe("Project note");
    expect(notes[0].theme.mode).toBeUndefined();
    expect(notes[0].theme.tabBackgroundColor).toBeUndefined();
    expect(notes[0].theme.tabTextColor).toBe("#ffffff");
    expect(notes[0].theme.tabTextOpacity).toBe(1);
    expect(notes[0].theme.backgroundColor).toBeUndefined();
    expect(notes[0].theme.backgroundOpacity).toBeUndefined();
    expect(notes[0].theme.textColor).toBeUndefined();
    expect(notes[0].markdown).toContain("electron persistence probe");
    expect(notes[0].blocksJSON).toContain("electron persistence probe");
    expect(notes[0].alwaysOnTop).toBe(false);
    expect(fs.statSync(path.join(exportDirectory, "Project note.pdf")).size)
      .toBeGreaterThan(1000);
    expect(fs.readFileSync(path.join(exportDirectory, "Project note.md"), "utf8"))
      .toContain("electron persistence probe");
  } finally {
    await electronApp.close();
  }
});

test("a new window starts with the current theme applied", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-theme-");
  writeInitialNotes(userDataDirectory, [
    { id: "theme-note", title: "Theme note", createdAt: 1, updatedAt: 1 },
  ]);
  const notesPath = path.join(userDataDirectory, "notes.json");
  const storedState = JSON.parse(fs.readFileSync(notesPath, "utf8"));
  fs.writeFileSync(
    notesPath,
    JSON.stringify({ ...storedState, appTheme: { themeId: "notepane-dark", mode: "dark" } }),
    "utf8",
  );
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    // The first load starts before a script can be attached, so read it on a reload. A new
    // window has no theme of its own in session storage; forgetting the one this window applied
    // makes the reload start like a new window, from the theme the main process put in the URL.
    await page.addInitScript(() => sessionStorage.removeItem("notepane.appliedThemeId"));
    expect(await reloadAndReadFirstPaintTheme(page))
      .toEqual({ themeId: "notepane-dark", shellBackground: "#191919" });
    expect(new URL(page.url()).searchParams.get("themeId")).toBe("notepane-dark");
  } finally {
    await electronApp.close();
  }
});

test("a reloaded window starts with the theme chosen after it opened", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-theme-");
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    // The window opened under NotePane Light, and its URL still says so.
    expect(new URL(page.url()).searchParams.get("themeId")).toBe("notepane-light");
    await chooseAppTheme(page, "dracula");

    expect(await reloadAndReadFirstPaintTheme(page))
      .toEqual({ themeId: "dracula", shellBackground: themePalette("dracula").window });
  } finally {
    await electronApp.close();
  }
});

test("a theme adapted from TablePeek persists across a restart", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-theme-");
  const firstRun = await launchApp(userDataDirectory);
  try {
    const page = await firstRun.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    await chooseAppTheme(page, "aura-dark");
    await expect.poll(() => readStoredAppTheme(userDataDirectory))
      .toEqual({ themeId: "aura-dark", mode: "dark" });
  } finally {
    await firstRun.close();
  }

  const secondRun = await launchApp(userDataDirectory);
  try {
    const page = await secondRun.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    expect(readStoredAppTheme(userDataDirectory)).toEqual({ themeId: "aura-dark", mode: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme-id", "aura-dark");
    expect(await readRootToken(page, "--sticky-shell-bg")).toBe(themePalette("aura-dark").window);
  } finally {
    await secondRun.close();
  }
});

// "No color" in the tab menu stores no colour, and the tab stays plain after a restart.
test("No color clears a tab's colour and it stays cleared", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-tab-color-");
  writeInitialNotes(userDataDirectory, [
    { id: "alpha", title: "Alpha", createdAt: 1, updatedAt: 1 },
  ]);
  let electronApp = await launchApp(userDataDirectory);
  try {
    const page = await electronApp.firstWindow();
    const tab = page.locator(".session-tab-row").first();
    await expect(tab).toBeVisible();
    await tab.click({ button: "right" });
    await page.getByRole("group", { name: "Tab color" }).getByRole("menuitemradio", { name: "Pastel color 2" }).click();
    await expect.poll(() => readStoredNote(userDataDirectory, "alpha").theme?.tabTextColor).toBe("#ffd7e8");

    await tab.click({ button: "right" });
    await page.getByRole("group", { name: "Tab color" }).getByRole("menuitemradio", { name: "No color" }).click();
    await expect.poll(() => readStoredNote(userDataDirectory, "alpha").theme?.tabTextColor).toBeNull();
    await expect(tab).toHaveClass(/\bis-plain\b/);
  } finally {
    await electronApp.close();
  }

  electronApp = await launchApp(userDataDirectory);
  try {
    const page = await electronApp.firstWindow();
    await expect(page.locator(".session-tab-row").first()).toHaveClass(/\bis-plain\b/);
  } finally {
    await electronApp.close();
  }
});

// Review Focus 5: the open window follows without a reload, the formatting toolbar that
// BlockNote portals into its body included. Preferences opens in the tabs window only, so that
// is the window open while the theme changes.
test("changing the theme updates the open window", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-theme-");
  writeInitialNotes(userDataDirectory, [
    {
      id: "first-note",
      title: "First note",
      markdown: "First window words",
      theme: { tabTextColor: "#d9efff", tabTextOpacity: 1 },
      createdAt: 1,
      updatedAt: 1,
    },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    await expectStartupCaretPlaced(page);

    // Shown once before the change, so its portal root already exists when the theme changes.
    const lightToolbar = await readFormattingToolbar(page, "First window words");
    expect(lightToolbar).toMatchObject({ portalled: true, colorScheme: "light" });

    await chooseAppTheme(page, "dracula");

    const liveToolbar = await readFormattingToolbar(page, "First window words");
    expect(liveToolbar).toMatchObject({ portalled: true, colorScheme: "dark" });
    expect(liveToolbar.background).not.toBe(lightToolbar.background);
    // The reference is the same window loaded under Dracula.
    await page.reload();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    await expectStartupCaretPlaced(page);
    expect(await readFormattingToolbar(page, "First window words")).toEqual(liveToolbar);
  } finally {
    await electronApp.close();
  }
});

test("Cmd/Ctrl+= zooms every window, and the zoom persists", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-zoom-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", createdAt: 1, updatedAt: 1 },
    { id: "second-note", title: "Second note", createdAt: 2, updatedAt: 2 },
  ]);
  const readZooms = (electronApp) => electronApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((window) => Math.round(window.webContents.getZoomFactor() * 100)));
  // How much larger the page draws, as a person sees the zoom: its CSS pixel against the display's.
  // (outerWidth / innerWidth also counts the window frame, which Windows draws.)
  const readPageZoom = async (electronApp, page) => {
    const scaleFactor = await electronApp.evaluate(({ screen }) => screen.getPrimaryDisplay().scaleFactor);
    return Math.round((await page.evaluate(() => window.devicePixelRatio)) / scaleFactor * 100);
  };
  const readStoredZoom = () => readStoredState(userDataDirectory).editorPreferences.appZoom;
  const expectWindowButtonsAt = async (electronApp, y) => {
    if (process.platform === "darwin") {
      await expect.poll(() => getAllWindowButtonPositions(electronApp))
        .toEqual([{ x: 14, y }, { x: 14, y }]);
    }
  };

  let electronApp = await launchApp(userDataDirectory);
  try {
    const tabsPage = await electronApp.firstWindow();
    await expect(tabsPage.getByTestId("sticky-editor-surface")).toBeVisible();
    // The editor shows a frame before React runs its effects, and the shortcut listener is one of
    // them. The smooth caret is added by another effect of the same mount, and React runs those
    // together, so once it is there the listener is too and the press cannot be missed.
    await expect(tabsPage.locator(".smooth-caret")).toBeAttached();
    await tabsPage.keyboard.press(modifierShortcut("="));
    await expect(tabsPage.getByRole("meter", { name: "Zoom" }))
      .toHaveAttribute("aria-valuetext", "110%");
    await expect.poll(() => readZooms(electronApp)).toEqual([110]);
    await expect.poll(() => readPageZoom(electronApp, tabsPage)).toBe(110);
    await expect.poll(readStoredZoom).toBe(1.1);

    // Windows opened afterwards start at the zoom, and their buttons stay centred on the larger
    // header: 10 + 30 * 0.1 / 2, rounded.
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(() => readZooms(electronApp)).toEqual([110, 110]);
    await expectWindowButtonsAt(electronApp, 12);

    // Zooming from one window zooms them all.
    const secondPage = await getStickyPageByNoteId(electronApp, "second-note");
    await expect(secondPage.getByTestId("sticky-editor-surface")).toBeVisible();
    await secondPage.keyboard.press(modifierShortcut("0"));
    await expect.poll(() => readZooms(electronApp)).toEqual([100, 100]);
    await secondPage.keyboard.press(modifierShortcut("-"));
    await expect.poll(() => readZooms(electronApp)).toEqual([90, 90]);
    await expect.poll(() => readPageZoom(electronApp, secondPage)).toBe(90);
    await expectWindowButtonsAt(electronApp, 9);
  } finally {
    await electronApp.close();
  }

  electronApp = await launchApp(userDataDirectory);
  try {
    await expect.poll(() => readZooms(electronApp)).toEqual([90, 90]);
    await expectWindowButtonsAt(electronApp, 9);

    // At 50% the sticky header is 15px, about the buttons' own height, so they stay inside it.
    const page = await getStickyPageByNoteId(electronApp, "first-note");
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    // As above: once the caret is in, the shortcut listener is too.
    await expect(page.locator(".smooth-caret")).toBeAttached();
    for (let press = 0; press < 4; press += 1) {
      await page.keyboard.press(modifierShortcut("-"));
    }
    await expect.poll(() => readZooms(electronApp)).toEqual([50, 50]);
    await expectWindowButtonsAt(electronApp, 1);
  } finally {
    await electronApp.close();
  }
});

// The intro plays once per launch in the tabs window: not in a window opened later, and not at all
// once Settings turns it off.
test("Electron plays the launch intro once per launch, unless it is turned off", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-intro-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", createdAt: 1, updatedAt: 1 },
    { id: "second-note", title: "Second note", createdAt: 2, updatedAt: 2 },
  ]);
  const introEnvironment = { BLOCKNOTE_STICKY_LAUNCH_INTRO: "1" };

  let electronApp = await launchApp(userDataDirectory, undefined, introEnvironment);
  try {
    const tabsPage = await electronApp.firstWindow();
    const intro = tabsPage.getByTestId("launch-intro");
    await expect(intro).toBeVisible();
    await tabsPage.keyboard.press("Escape");
    await expect(intro).toHaveCount(0, { timeout: 1500 });

    // A window opened afterwards starts without it.
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    const secondPage = await getStickyPageByNoteId(electronApp, "second-note");
    await expect(secondPage.getByTestId("sticky-editor-surface")).toBeVisible();
    await expect(secondPage.getByTestId("launch-intro")).toHaveCount(0);
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
  } finally {
    await electronApp.close();
  }

  updateStoredDevice(userDataDirectory, (device) => ({
    ...device,
    editorPreferences: { ...device.editorPreferences, launchIntro: false },
  }));
  electronApp = await launchApp(userDataDirectory, undefined, introEnvironment);
  try {
    const tabsPage = await electronApp.firstWindow();
    await expect(tabsPage.getByTestId("sticky-editor-surface")).toBeVisible();
    await expect(tabsPage.locator(".smooth-caret")).toBeAttached();
    // The window took its answer synchronously before its first frame, so the editor showing
    // without the intro means it was not granted.
    await expect(tabsPage.getByTestId("launch-intro")).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

// A layout switch keeps the windows it opens hidden until they have drawn their note, so none shows
// blank or half drawn, and no loading cover is left once it ends.
test("Electron layout switch shows each new window only after it has drawn its note", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-layout-switch-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", createdAt: 1, updatedAt: 1 },
    { id: "second-note", title: "Second note", createdAt: 2, updatedAt: 2 },
    { id: "third-note", title: "Third note", createdAt: 3, updatedAt: 3 },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const tabsPage = await electronApp.firstWindow();
    await expect(tabsPage.getByTestId("sticky-editor-surface")).toBeVisible();
    // Every window the switches open, in order: created, drawn in a layout, shown.
    await electronApp.evaluate(({ app, BrowserWindow, ipcMain }) => {
      const log = [];
      globalThis.__layoutSwitchLog = log;
      ipcMain.on("window:painted", (event, layoutMode) => {
        log.push({ id: BrowserWindow.fromWebContents(event.sender)?.id, kind: "painted", layoutMode });
      });
      app.on("browser-window-created", (_event, window) => {
        log.push({ id: window.id, kind: "created" });
        window.on("show", () => log.push({ id: window.id, kind: "show" }));
      });
    });
    // Windows not yet shown, or shown before they had drawn their note in `layoutMode`. One shown
    // too early stays on the list.
    const readWindowsNotShownAfterDrawn = (layoutMode) => electronApp.evaluate((_electron, mode) => {
      const log = globalThis.__layoutSwitchLog;
      const created = log.filter((event) => event.kind === "created").map((event) => event.id);
      return created.filter((id) => {
        const shown = log.findIndex((event) => event.id === id && event.kind === "show");
        const drawn = log.findIndex((event) => event.id === id && event.kind === "painted" && event.layoutMode === mode);
        return shown < 0 || drawn < 0 || shown < drawn;
      });
    }, layoutMode);
    const readOpenCovers = () => readOpenPages(electronApp, (page) =>
      page.getByTestId("layout-transition-overlay").count());

    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expectLayoutSwitchEnded(electronApp, "sticky", 3);
    await expect.poll(() => readWindowsNotShownAfterDrawn("sticky")).toEqual([]);
    await expect.poll(readOpenCovers).toEqual([0, 0, 0]);

    await electronApp.evaluate(() => {
      globalThis.__layoutSwitchLog.length = 0;
    });
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expectLayoutSwitchEnded(electronApp, "tabs", 1);
    await expect.poll(() => readWindowsNotShownAfterDrawn("tabs")).toEqual([]);
    await expect.poll(readOpenCovers).toEqual([0]);
  } finally {
    await electronApp.close();
  }
});

test("Preferences opens in the tabs window and never in the sticky layout", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-preferences-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", createdAt: 1, updatedAt: 1 },
    { id: "second-note", title: "Second note", createdAt: 2, updatedAt: 2 },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const tabsPage = await electronApp.firstWindow();
    await expect(tabsPage.getByTestId("sticky-editor-surface")).toBeVisible();
    const preferences = tabsPage.getByRole("dialog", { name: "Preferences window" });

    expect(await isMenuItemEnabled(electronApp, "Settings…")).toBe(true);
    await clickMenuItem(electronApp, "Settings…");
    await expect(preferences).toBeVisible();

    // The sticky layout has no tabs window to open it in. Outside Windows the tabs window turns
    // into a sticky window in place, so Preferences left open there closes.
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(() => isMenuItemEnabled(electronApp, "Settings…")).toBe(false);
    if (process.platform !== "win32") {
      await expect(tabsPage.getByTestId("sticky-shell")).toHaveAttribute("data-layout-mode", "sticky");
      await expect(preferences).toHaveCount(0);
    }
  } finally {
    await electronApp.close();
  }
});

test("/import inserts a Markdown file as editor blocks", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-markdown-import-");
  const importDirectory = createTemporaryDirectory("notepane-markdown-source-");
  const importPath = path.join(importDirectory, "meeting-notes.md");
  fs.writeFileSync(
    importPath,
    "# Imported meeting notes\n\n- First decision\n- Second decision\n\nA **formatted** paragraph.",
  );
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await page.getByRole("paragraph").filter({ hasText: /^$/ }).last().click();
    await page.keyboard.type("/import");
    await page.getByText("Import Markdown", { exact: true }).click();
    const importDialog = page.getByRole("dialog", { name: "Import Markdown" });
    await expect(importDialog).toBeVisible();
    await importDialog.getByLabel("Choose Markdown file").setInputFiles(importPath);

    await expect(page.getByRole("heading", { name: "Imported meeting notes" }))
      .toBeVisible();
    await expect(page.getByText("First decision", { exact: true })).toBeVisible();
    await expect(page.getByText("formatted", { exact: true })).toBeVisible();
  } finally {
    await electronApp.close();
  }
});

test("Cmd/Ctrl+S immediately creates a version-history snapshot", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-version-history-");
  const exportDirectory = createTemporaryDirectory("notepane-version-history-export-");
  const electronApp = await launchApp(userDataDirectory, exportDirectory);

  try {
    const page = await electronApp.firstWindow();
    await page.getByRole("paragraph").filter({ hasText: /^$/ }).last().click();
    await page.keyboard.insertText("version shortcut snapshot");
    await page.keyboard.press(modifierShortcut("S"));
    await expect(page.locator(".sticky-toast-success")).toHaveText("Saved");

    const historyPath = path.join(userDataDirectory, "note-history.json");
    await expect.poll(() => fs.existsSync(historyPath)).toBe(true);
    await expect.poll(() => {
      const history = JSON.parse(fs.readFileSync(historyPath, "utf8"));
      return Object.values(history.notes).flat().some((version) =>
        version.markdown.includes("version shortcut snapshot"),
      );
    }).toBe(true);

    await page.getByRole("button", { name: "Version history" }).click();
    await expect(page.getByRole("dialog", { name: "Version history" })).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Version history" }))
      .toContainText("version shortcut snapshot");
    await expect(page.getByRole("dialog", { name: "Version history" }))
      .toContainText("Saved manually");
  } finally {
    await electronApp.close();
  }
});

test("Shift+Backslash then Space changes an empty paragraph into a quote", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-quote-shortcut-");
  const exportDirectory = createTemporaryDirectory("notepane-quote-shortcut-export-");
  const electronApp = await launchApp(userDataDirectory, exportDirectory);

  try {
    const page = await electronApp.firstWindow();
    await page.getByRole("paragraph").filter({ hasText: /^$/ }).last().click();
    await page.keyboard.press("Shift+\\");
    await page.keyboard.press("Space");
    await page.keyboard.type("Shortcut quote");
    await expect(page.locator("[data-content-type='quote']").filter({ hasText: "Shortcut quote" })).toBeVisible();
  } finally {
    await electronApp.close();
  }
});

test("Electron exports and imports a complete portable workspace backup", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  const exportDirectory = createTemporaryDirectory("notepane-backup-export-");
  const importDirectory = createTemporaryDirectory("notepane-backup-import-");
  const importFilePath = path.join(importDirectory, "portable.notepane");
  writeInitialNotes(userDataDirectory, [
    {
      id: "current-note",
      title: "Current workspace",
      markdown: "Current data before import",
      createdAt: 1,
      updatedAt: 1,
    },
  ]);
  writePortableBackup(importFilePath, {
    appTheme: { mode: "dark" },
    layoutMode: "tabs",
    notes: [
      {
        id: "imported-note",
        title: "Imported workspace",
        titleManuallyEdited: true,
        blocksJSON: null,
        markdown: "Imported snapshot body",
        bounds: { x: 90, y: 90, width: 960, height: 720 },
        theme: { tabTextColor: "#2563eb", tabTextOpacity: 0.8 },
        alwaysOnTop: false,
        seedDemoContent: false,
        trashedAt: null,
        sortOrder: 1,
        createdAt: 10,
        updatedAt: 10,
      },
      {
        id: "imported-trash",
        title: "Imported trash",
        titleManuallyEdited: true,
        blocksJSON: null,
        markdown: "Trash snapshot body",
        bounds: { x: 110, y: 110, width: 720, height: 640 },
        theme: { tabTextColor: null, tabTextOpacity: 1 },
        alwaysOnTop: false,
        seedDemoContent: false,
        trashedAt: 20,
        sortOrder: 2,
        createdAt: 20,
        updatedAt: 20,
      },
    ],
  });

  const electronApp = await launchApp(userDataDirectory, exportDirectory, {
    BLOCKNOTE_STICKY_IMPORT_FILE: importFilePath,
    BLOCKNOTE_STICKY_IMPORT_CONFIRM: "1",
  });

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    await clickToEndOf(page, page.getByText("Current data before import", { exact: true }));
    await page.keyboard.insertText(" with an immediate edit");
    await page.getByRole("button", { name: "Preferences" }).click();
    const preferences = page.getByRole("dialog", { name: "Preferences window" });
    await preferences.getByRole("tab", { name: "Backup" }).click();
    await expect(preferences.getByText("Export a backup")).toBeVisible();

    await preferences.getByRole("button", { name: "Export backup" }).click();
    await expect(page.locator(".sticky-toast-success")).toHaveText("Backup exported");
    await expect.poll(() => {
      return fs.readdirSync(exportDirectory)
        .find((fileName) => fileName.endsWith(".notepane")) ?? null;
    }).not.toBeNull();
    const exportedBackupPath = fs.readdirSync(exportDirectory)
      .find((fileName) => fileName.endsWith(".notepane"));
    const exportedBackup = JSON.parse(
      fs.readFileSync(path.join(exportDirectory, exportedBackupPath), "utf8"),
    );
    expect(exportedBackup.format).toBe("notepane-backup");
    expect(exportedBackup.version).toBe(1);
    expect(exportedBackup.data.notes[0].id).toBe("current-note");
    expect(exportedBackup.data.notes[0].markdown).toContain("with an immediate edit");

    const restoredWindowPromise = electronApp.waitForEvent("window");
    await preferences.getByRole("button", { name: "Import backup" }).click();
    const restoredPage = await restoredWindowPromise;
    await expect(restoredPage.getByTestId("sticky-editor-surface")).toBeVisible();
    await expect(restoredPage.getByRole("tab").first())
      .toHaveAccessibleName(/Imported workspace/);
    await expect(restoredPage.getByTestId("sticky-editor-surface"))
      .toContainText("Imported snapshot body");

    const restoredState = readStoredState(userDataDirectory);
    // The backup holds an older build's { mode } only; it restores the matching NotePane theme.
    expect(restoredState.appTheme).toEqual({ themeId: "notepane-dark", mode: "dark" });
    expect(restoredState.notes.map((note) => note.id))
      .toEqual(["imported-note", "imported-trash"]);
    expect(restoredState.notes.find((note) => note.id === "imported-trash").trashedAt)
      .toBe(20);

    const safetyBackupNames = fs.readdirSync(path.join(userDataDirectory, "Backups"));
    expect(safetyBackupNames).toHaveLength(1);
    const safetyBackup = JSON.parse(
      fs.readFileSync(
        path.join(userDataDirectory, "Backups", safetyBackupNames[0]),
        "utf8",
      ),
    );
    expect(safetyBackup.data.notes[0].id).toBe("current-note");
    expect(safetyBackup.data.notes[0].markdown).toContain("with an immediate edit");
  } finally {
    await electronApp.close();
  }
});

test("Electron shows the NotePane template after the last tab is moved to trash", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    await expect(page.getByRole("heading", { name: "NotePane", exact: true }))
      .toHaveCount(0);

    const closedNoteId = await page.evaluate(async () => {
      const noteId = await window.blocknoteSticky.getCurrentNoteId();
      await window.blocknoteSticky.deleteNote(noteId);
      return noteId;
    });

    await expect(page.getByRole("heading", { name: "NotePane", exact: true }))
      .toBeVisible();
    await expect(page.getByRole("tab")).toHaveCount(1);
    await expect(page.getByRole("tab").first()).toHaveAccessibleName(/NotePane/);
    await expect(page.getByText("A focused workspace for persistent notes"))
      .toBeVisible();

    await expect.poll(() => getStoredTrashState(userDataDirectory)).toEqual({
      activeNoteIds: [expect.any(String)],
      trashedNoteIds: [closedNoteId],
    });
    const persistedState = readStoredState(userDataDirectory);
    const templateNote = persistedState.notes.find((note) => !note.trashedAt);
    expect(templateNote.seedDemoContent).toBe(true);
    expect(templateNote.title).toBe("NotePane");
    expect(templateNote.blocksJSON).toContain("Launch checklist");

    await expect(page.getByRole("button", { name: "Use this template" }))
      .toBeVisible();
    await page.getByRole("button", { name: "Use this template" }).click();
    await expect(page.getByRole("button", { name: "Use this template" }))
      .toHaveCount(0);
    await expect(page.getByTestId("sticky-editor-surface"))
      .not.toHaveClass(/is-template-session/);
    await expect.poll(() => {
      const nextState = readStoredState(userDataDirectory);
      return nextState.notes.find((note) => !note.trashedAt)?.seedDemoContent;
    }).toBe(false);
  } finally {
    await electronApp.close();
  }
});

test("Electron keeps keyboard focus inside the editor during repeated Tab", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    await page.bringToFront();
    await clickLastEmptyParagraph(page);
    await expectEditorFocused(page);
    await page.evaluate(() => {
      window.__outsideEditorFocusTargets = [];
      document.addEventListener(
        "focusin",
        (event) => {
          const target = event.target;
          if (!(target instanceof Element)) {
            return;
          }
          if (!target.closest("[data-testid='sticky-editor-surface']")) {
            window.__outsideEditorFocusTargets.push(
              target.getAttribute("aria-label") ||
                target.getAttribute("data-testid") ||
                target.className ||
                target.tagName,
            );
          }
        },
        true,
      );
    });

    for (let index = 0; index < 12; index += 1) {
      await page.keyboard.press("Tab");
      await expectEditorFocused(page);
    }
    await expect
      .poll(() => page.evaluate(() => window.__outsideEditorFocusTargets))
      .toEqual([]);
  } finally {
    await electronApp.close();
  }
});

test("Electron keeps sticky windows bound to their original sessions during new-note commands", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    {
      id: "first-note",
      title: "First note",
      markdown: "first sticky body",
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: "second-note",
      title: "Second note",
      markdown: "second sticky body",
      createdAt: 2,
      updatedAt: 2,
    },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().length;
      });
    }).toBe(2);

    const firstStickyPage = await getStickyPageByNoteId(electronApp, "first-note");
    const secondStickyPage = await getStickyPageByNoteId(electronApp, "second-note");
    await expect(firstStickyPage.getByTestId("sticky-editor-surface"))
      .toContainText("first sticky body");
    await expect(secondStickyPage.getByTestId("sticky-editor-surface"))
      .toContainText("second sticky body");

    await firstStickyPage.bringToFront();
    await expect.poll(() => getCurrentPageNoteId(firstStickyPage)).toBe("first-note");
    await firstStickyPage.keyboard.press(modifierShortcut("N"));
    await expect.poll(() => getCurrentPageNoteId(firstStickyPage)).toBe("first-note");
    await expect(firstStickyPage.getByTestId("sticky-editor-surface"))
      .toContainText("first sticky body");

    await clickMenuItem(electronApp, "New Note");
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().length;
      });
    }).toBe(3);
    await expect.poll(() => getCurrentPageNoteId(firstStickyPage)).toBe("first-note");

    const attemptedActivation = await firstStickyPage.evaluate(async () => {
      const note = await window.blocknoteSticky.activateNote("second-note");
      return {
        returnedNoteId: note?.id ?? null,
        currentNoteId: await window.blocknoteSticky.getCurrentNoteId(),
      };
    });
    expect(attemptedActivation).toEqual({
      returnedNoteId: "first-note",
      currentNoteId: "first-note",
    });
    await expect(firstStickyPage.getByTestId("sticky-editor-surface"))
      .toContainText("first sticky body");
  } finally {
    await electronApp.close();
  }
});

test("Electron flushes typing still waiting on the save debounce when windows are asked to flush", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "first body", createdAt: 1, updatedAt: 1 },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    const editor = page.getByTestId("sticky-editor-surface");
    await expect(editor).toContainText("first body");

    await clickToEndOf(page, editor.getByText("first body"));
    await page.keyboard.insertText(" typed right before teardown");
    // Ask right away, well inside the renderer's save debounce.
    const results = await electronApp.evaluate(() => globalThis.notepaneFlushEditorWindows());

    expect(results).toEqual(["done"]);
    const notes = readStoredState(userDataDirectory).notes;
    expect(notes.find((note) => note.id === "first-note")?.markdown)
      .toContain("typed right before teardown");
  } finally {
    await electronApp.close();
  }
});

test("Electron splits notes.json into the workspace, gives Markdown-only blocks IDs from the note, and keeps the copy for older versions", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "first line\n\nsecond line", createdAt: 1, updatedAt: 1 },
  ]);
  const original = fs.readFileSync(path.join(userDataDirectory, "notes.json"), "utf8");
  let electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    const editor = page.getByTestId("sticky-editor-surface");
    await expect(editor).toContainText("second line");
    // Every device that opens this note makes the same block IDs from it.
    const blockIds = await editor.locator(".bn-block-outer[data-id]").evaluateAll((blocks) =>
      blocks.map((block) => block.dataset.id));
    expect(blockIds.slice(0, 2)).toEqual([
      deterministicBlockId("first-note", "0"),
      deterministicBlockId("first-note", "1"),
    ]);
    const preSplit = fs.readdirSync(userDataDirectory).filter((name) => name.startsWith("notes.pre-split-"));
    expect(preSplit).toHaveLength(1);
    expect(fs.readFileSync(path.join(userDataDirectory, preSplit[0]), "utf8")).toBe(original);

    await clickToEndOf(page, editor.getByText("second line"));
    await page.keyboard.insertText(" edited");
    await expect.poll(() => readStoredNote(userDataDirectory, "first-note")?.markdown ?? "")
      .toContain("second line edited");
  } finally {
    await electronApp.close();
  }

  // Quitting brings notes.json, the copy an older version reads, up to date.
  const compat = JSON.parse(fs.readFileSync(path.join(userDataDirectory, "notes.json"), "utf8"));
  expect(compat.writtenByNewApp).toBe(true);
  expect(compat.notes.find((note) => note.id === "first-note").markdown).toContain("second line edited");

  electronApp = await launchApp(userDataDirectory);
  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toContainText("second line edited");
  } finally {
    await electronApp.close();
  }
});

test("Electron keeps a sticky window closed by hand closed after a restart", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "first body", createdAt: 1, updatedAt: 1 },
    { id: "second-note", title: "Second note", markdown: "second body", createdAt: 2, updatedAt: 2 },
  ]);
  let electronApp = await launchApp(userDataDirectory);

  try {
    await electronApp.firstWindow();
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expectLayoutSwitchEnded(electronApp, "sticky", 2);
    const secondPage = await getStickyPageByNoteId(electronApp, "second-note");
    await secondPage.evaluate(() => window.close());
    await expectLayoutSwitchEnded(electronApp, "sticky", 1);
    await expect.poll(() => JSON.parse(fs.readFileSync(
      path.join(userDataDirectory, "local", "windows.json"), "utf8",
    )).windows["second-note"]?.closed).toBe(true);
  } finally {
    await electronApp.close();
  }

  electronApp = await launchApp(userDataDirectory);
  try {
    await electronApp.firstWindow();
    await expectLayoutSwitchEnded(electronApp, "sticky", 1);
    expect(await getPageNoteId(await getStickyPageByNoteId(electronApp, "first-note"))).toBe("first-note");

    await clickMenuItem(electronApp, "Show All NotePanes");
    await expectLayoutSwitchEnded(electronApp, "sticky", 2);
    await getStickyPageByNoteId(electronApp, "second-note");
  } finally {
    await electronApp.close();
  }
});

test("Electron keeps running when saving window bounds fails", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "first body", createdAt: 1, updatedAt: 1 },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toContainText("first body");

    // A read-only data folder makes every write of window state and notes fail.
    const readOnlyDirectories = [
      userDataDirectory,
      path.join(userDataDirectory, "local"),
      path.join(userDataDirectory, "workspace", "notes"),
    ];
    for (const directory of readOnlyDirectories) {
      fs.chmodSync(directory, 0o555);
    }
    let failures;
    try {
      failures = await electronApp.evaluate(({ app, BrowserWindow }) => {
        const errors = [];
        const window = BrowserWindow.getAllWindows()[0];
        const emitters = [
          ["moved", () => window.emit("moved")],
          ["resized", () => window.emit("resized")],
          ["close", () => window.emit("close", { preventDefault() {} })],
          ["before-quit", () => app.emit("before-quit", { preventDefault() {} })],
        ];
        for (const [eventName, emit] of emitters) {
          try {
            emit();
          } catch (error) {
            errors.push(`${eventName}: ${error.code ?? error.message}`);
          }
        }
        return errors;
      });
    } finally {
      for (const directory of readOnlyDirectories) {
        fs.chmodSync(directory, 0o755);
      }
    }

    expect(failures).toEqual([]);
  } finally {
    await electronApp.close();
  }
});

test("Electron saves a session rename committed by switching to another tab", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "first body", createdAt: 1, updatedAt: 1 },
    { id: "second-note", title: "Second note", markdown: "second body", createdAt: 2, updatedAt: 2 },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toContainText("first body");

    await page.getByRole("tab", { name: /First note/ }).dblclick();
    await page.getByLabel("Session name").fill("Renamed first");
    await page.getByRole("tab", { name: /Second note/ }).click();
    await expect(page.getByTestId("sticky-editor-surface")).toContainText("second body");

    await expect.poll(async () => {
      const notes = await page.evaluate(() => window.blocknoteSticky.listNotes());
      return notes.find((note) => note.id === "first-note")?.title;
    }).toBe("Renamed first");
  } finally {
    await electronApp.close();
  }
});

test("Electron saves the latest typing when a new session is created right away", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "first body", createdAt: 1, updatedAt: 1 },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    const editor = page.getByTestId("sticky-editor-surface");
    await expect(editor).toContainText("first body");

    await clickToEndOf(page, editor.getByText("first body"));
    await page.keyboard.insertText(" typed just before new tab");
    await page.keyboard.press(modifierShortcut("T"));
    await expect(page.getByRole("tab")).toHaveCount(2);

    await expect.poll(async () => {
      const note = await page.evaluate(() => window.blocknoteSticky.getNote("first-note"));
      return note?.markdown ?? "";
    }).toContain("typed just before new tab");
  } finally {
    await electronApp.close();
  }
});

test("Electron exits a second instance that shares the same user data", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "first body", createdAt: 1, updatedAt: 1 },
  ]);
  const firstApp = await launchApp(userDataDirectory);
  let secondApp = null;

  try {
    const page = await firstApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toContainText("first body");

    // The second process may exit before Playwright attaches to it, or while it attaches, when
    // Playwright's handle has no process left to read; either way it has exited.
    const exitCodeOf = (app) => {
      try {
        return app.process().exitCode;
      } catch {
        return 0;
      }
    };
    secondApp = await launchApp(userDataDirectory).catch(() => null);
    if (secondApp) {
      await expect.poll(() => exitCodeOf(secondApp), { timeout: 10_000 }).not.toBeNull();
    }

    await expect(page.getByTestId("sticky-editor-surface")).toContainText("first body");
  } finally {
    if (secondApp) {
      await secondApp.close().catch(() => {});
    }
    await firstApp.close();
  }
});

test("Electron reopens a window saved on a disconnected display inside the screen", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "first body", createdAt: 1, updatedAt: 1 },
  ]);
  const notesPath = path.join(userDataDirectory, "notes.json");
  const state = JSON.parse(fs.readFileSync(notesPath, "utf8"));
  state.notes[0].bounds = { x: -20000, y: -20000, width: 960, height: 720 };
  fs.writeFileSync(notesPath, JSON.stringify(state), "utf8");
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toContainText("first body");

    const { bounds, workArea } = await electronApp.evaluate(({ BrowserWindow, screen }) => ({
      bounds: BrowserWindow.getAllWindows()[0].getBounds(),
      workArea: screen.getPrimaryDisplay().workArea,
    }));
    expect(bounds.x).toBeGreaterThanOrEqual(workArea.x);
    expect(bounds.y).toBeGreaterThanOrEqual(workArea.y);
    // macOS may nudge a window that fills the work area's height by a pixel as it places it under
    // the menu bar (seen on CI's display: 706 against 705); a window off-screen is many times that.
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(workArea.x + workArea.width + 1);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(workArea.y + workArea.height + 1);
  } finally {
    await electronApp.close();
  }
});

test("Electron reopens a tabs window saved on a disconnected display inside the screen", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "first body", createdAt: 1, updatedAt: 1 },
  ]);
  const notesPath = path.join(userDataDirectory, "notes.json");
  const state = JSON.parse(fs.readFileSync(notesPath, "utf8"));
  state.tabsWindow = { alwaysOnTop: false, bounds: { x: -20000, y: -20000, width: 900, height: 600 } };
  fs.writeFileSync(notesPath, JSON.stringify(state), "utf8");
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toContainText("first body");

    const { bounds, workArea } = await electronApp.evaluate(({ BrowserWindow, screen }) => ({
      bounds: BrowserWindow.getAllWindows()[0].getBounds(),
      workArea: screen.getPrimaryDisplay().workArea,
    }));
    expect(bounds).toMatchObject({ width: 900, height: 600 });
    expect(bounds.x).toBeGreaterThanOrEqual(workArea.x);
    expect(bounds.y).toBeGreaterThanOrEqual(workArea.y);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(workArea.x + workArea.width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(workArea.y + workArea.height);
  } finally {
    await electronApp.close();
  }
});

// The tabs window has one size and place whichever tab is active, apart from the notes' sticky bounds.
test("Electron restores the tabs window bounds after sticky mode and after a restart", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "alpha", title: "Alpha", markdown: "alpha body", createdAt: 1, updatedAt: 1 },
    { id: "beta", title: "Beta", markdown: "beta body", createdAt: 2, updatedAt: 2 },
    { id: "gamma", title: "Gamma", markdown: "gamma body", createdAt: 3, updatedAt: 3 },
  ]);
  let electronApp = await launchApp(userDataDirectory);
  let movedBounds;

  try {
    const firstPage = await electronApp.firstWindow();
    await expect(firstPage.getByTestId("sticky-editor-surface")).toContainText("alpha body");
    const openedBounds = await getFirstWindowBounds(electronApp);

    // Sticky mode moves this window into the sticky grid; tabs mode brings it back.
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(() => electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length)).toBe(3);
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(() => readAllWindowBounds(electronApp)).toEqual([openedBounds]);

    await expect.poll(() => getOpenPages(electronApp).length).toBe(1);
    const page = getOpenPages(electronApp)[0];
    await page.getByRole("tab", { name: /Gamma/ }).click();
    await expect(page.getByTestId("sticky-editor-surface")).toContainText("gamma body");
    movedBounds = await electronApp.evaluate(({ BrowserWindow, screen }) => {
      const { workArea } = screen.getPrimaryDisplay();
      const window = BrowserWindow.getAllWindows()[0];
      window.setBounds({
        x: workArea.x + 40,
        y: workArea.y + 30,
        width: Math.min(1000, workArea.width - 80),
        height: Math.min(680, workArea.height - 60),
      });
      // A move or resize by hand ends with these events.
      window.emit("resized");
      window.emit("moved");
      return window.getBounds();
    });
    expect(movedBounds).not.toEqual(openedBounds);
  } finally {
    await electronApp.close();
  }

  electronApp = await launchApp(userDataDirectory);
  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    expect(await readAllWindowBounds(electronApp)).toEqual([movedBounds]);
  } finally {
    await electronApp.close();
  }
});

test("Electron runs every renderer sandboxed with the preload bridge intact", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-sandbox-");
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();

    const sandboxFlags = await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((window) =>
        window.webContents.getLastWebPreferences().sandbox),
    );
    expect(sandboxFlags.length).toBeGreaterThan(0);
    expect(sandboxFlags).toEqual(sandboxFlags.map(() => true));
    expect(await page.evaluate(() => ({
      platform: window.blocknoteSticky?.platform,
      listNotes: typeof window.blocknoteSticky?.listNotes,
      require: typeof window.require,
    }))).toEqual({ platform: process.platform, listNotes: "function", require: "undefined" });
  } finally {
    await electronApp.close();
  }
});

test("Electron loads the packaged renderer under a Content Security Policy", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-csp-");
  writeInitialNotes(userDataDirectory, [
    {
      id: "csp-note",
      title: "CSP note",
      blocksJSON: JSON.stringify([
        { id: "image-block", type: "image", props: { url: `data:image/png;base64,${TINY_PNG_BASE64}` }, children: [] },
        { id: "text-block", type: "paragraph", content: [{ type: "text", text: "csp probe" }], children: [] },
      ]),
      createdAt: 1,
      updatedAt: 1,
    },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toContainText("csp probe");
    const violations = [];
    page.on("console", (message) => {
      if (/Content Security Policy/i.test(message.text())) {
        violations.push(message.text());
      }
    });
    // Reload with the listener attached so violations during startup are seen.
    await page.reload();
    await expect(page.getByTestId("sticky-editor-surface")).toContainText("csp probe");
    await expect.poll(() => readEditorImage(page)).toEqual({
      src: expect.stringMatching(/^notepane-asset:\/\/local\/[0-9a-f]{64}\.png$/),
      loaded: true,
    });
    await expect.poll(() => page.evaluate(() => document.fonts.status)).toBe("loaded");
    expect(violations).toEqual([]);

    const policy = await page.evaluate(() =>
      document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") ?? null);
    expect(policy).toContain("script-src 'self'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/);

    const inlineScriptRan = await page.evaluate(() => {
      const script = document.createElement("script");
      script.textContent = "window.__notepaneInlineScriptRan = true;";
      document.head.append(script);
      script.remove();
      return window.__notepaneInlineScriptRan === true;
    });
    expect(inlineScriptRan).toBe(false);
  } finally {
    await electronApp.close();
  }
});

test("Electron opens only web and mail links externally and never navigates the app window", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    const appUrl = page.url();
    await electronApp.evaluate(({ shell }) => {
      globalThis.openedExternalUrls = [];
      shell.openExternal = async (url) => {
        globalThis.openedExternalUrls.push(url);
      };
    });

    await page.evaluate(() => {
      window.open("file:///etc/hosts");
      window.open("smb://example.test/share");
      window.open("https://example.test/opened");
      window.open("mailto:someone@example.test");
    });
    await page.evaluate(() => {
      window.location.href = "https://example.test/navigated";
    }).catch(() => {});

    await expect.poll(() => electronApp.evaluate(() => globalThis.openedExternalUrls))
      .toEqual([
        "https://example.test/opened",
        "mailto:someone@example.test",
        "https://example.test/navigated",
      ]);
    // Playwright keeps waiting on the cancelled navigation, so read the DOM
    // through the main process instead of a locator.
    const pageState = await electronApp.evaluate(async ({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      return {
        url: contents.getURL(),
        hasEditor: await contents.executeJavaScript(
          "Boolean(document.querySelector('[data-testid=sticky-editor-surface]'))",
        ),
      };
    });
    expect(pageState).toEqual({ url: appUrl, hasEditor: true });
  } finally {
    await electronApp.close();
  }
});

test("Electron note search drops its find request when the tab switch fails", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "first body", createdAt: 1, updatedAt: 1 },
    { id: "second-note", title: "Second note", markdown: "second has the needle", createdAt: 2, updatedAt: 2 },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    const editor = page.getByTestId("sticky-editor-surface");
    await expect(editor).toContainText("first body");
    await editor.getByText("first body").click();
    await page.keyboard.press(modifierShortcut("P"));
    const palette = page.getByRole("dialog", { name: "Search notes" });
    const input = palette.getByRole("textbox", { name: "Search notes" });
    await input.fill("needle");
    await expect(palette.getByRole("option")).toHaveCount(1);

    // Another window trashes the note while the palette still lists it.
    await page.evaluate(() => window.blocknoteSticky.deleteNote("second-note"));
    await expect(page.getByRole("tab", { name: /Second note/ })).toHaveCount(0);
    await input.press("Enter");
    await expect(palette).toHaveCount(0);
    expect(await getCurrentPageNoteId(page)).toBe("first-note");

    await page.evaluate(() => window.blocknoteSticky.restoreNote("second-note"));
    await page.getByRole("tab", { name: /Second note/ }).click();
    await expect(editor).toContainText("second has the needle");
    await expect.poll(() => getCurrentPageNoteId(page)).toBe("second-note");
    // Open the palette and close it again: a stale find request would have
    // opened the find bar by the time this round trip finishes.
    await page.keyboard.press(modifierShortcut("P"));
    await palette.getByRole("textbox", { name: "Search notes" }).press("Escape");
    await expect(page.getByRole("search", { name: "Find in note" })).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

test("Electron reveal drops a find query its window never took", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "first body", createdAt: 1, updatedAt: 1 },
    { id: "second-note", title: "Second note", markdown: "second has the needle", createdAt: 2, updatedAt: 2 },
  ]);
  const electronApp = await launchApp(userDataDirectory);
  const countWindows = () => electronApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().length);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toContainText("first body");
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(countWindows).toBe(2);
    const firstStickyPage = await getStickyPageByNoteId(electronApp, "first-note");
    const secondStickyPage = await getStickyPageByNoteId(electronApp, "second-note");

    // The second window never hears `find:open`, then closes without taking it.
    const secondWindowId = await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().find((window) =>
        new URL(window.webContents.getURL()).searchParams.get("noteId") === "second-note").id);
    await electronApp.evaluate(({ BrowserWindow }, windowId) => {
      const { webContents } = BrowserWindow.fromId(windowId);
      const send = webContents.send.bind(webContents);
      webContents.send = (channel, ...args) => {
        if (channel !== "find:open") {
          send(channel, ...args);
        }
      };
    }, secondWindowId);
    await firstStickyPage.evaluate(() =>
      window.blocknoteSticky.revealNote({ noteId: "second-note", query: "needle" }));
    expect(secondStickyPage.isClosed()).toBe(false);
    // Closed from the main process, which counts as closing it by hand, so the
    // test does not wait on a reply from the page that is closing.
    await electronApp.evaluate(({ BrowserWindow }, windowId) => {
      BrowserWindow.fromId(windowId).close();
    }, secondWindowId);
    await expect.poll(countWindows).toBe(1);

    await clickMenuItem(electronApp, "Show All NotePanes");
    await expect.poll(countWindows).toBe(2);
    const reopenedPage = await getStickyPageByNoteId(electronApp, "second-note");
    await expect(reopenedPage.getByTestId("sticky-editor-surface")).toContainText("second has the needle");
    await reopenedPage.bringToFront();
    await reopenedPage.getByTestId("sticky-editor-surface").getByText("second has the needle").click();
    await reopenedPage.keyboard.press(modifierShortcut("P"));
    await reopenedPage.getByRole("dialog", { name: "Search notes" })
      .getByRole("textbox", { name: "Search notes" }).press("Escape");
    await expect(reopenedPage.getByRole("search", { name: "Find in note" })).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

test("Electron note search palette keeps a selection when the stored list is shorter", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "first body", createdAt: 1, updatedAt: 1 },
    { id: "second-note", title: "Second note", markdown: "second body", createdAt: 2, updatedAt: 2 },
    { id: "third-note", title: "Third note", markdown: "third body", createdAt: 3, updatedAt: 3 },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    const editor = page.getByTestId("sticky-editor-surface");
    await expect(editor).toContainText("first body");
    const firstNote = await page.evaluate(() => window.blocknoteSticky.getNote("first-note"));
    // Hold the palette's stored-note request, then answer it with fewer notes
    // than the window lists, as when another window trashed them meanwhile.
    await electronApp.evaluate(({ ipcMain }, onlyNote) => {
      globalThis.releaseNotesList = [];
      ipcMain.removeHandler("notes:list");
      ipcMain.handle("notes:list", () => new Promise((resolve) => {
        globalThis.releaseNotesList.push(() => resolve([onlyNote]));
      }));
    }, firstNote);

    await editor.getByText("first body").click();
    await page.keyboard.press(modifierShortcut("P"));
    const palette = page.getByRole("dialog", { name: "Search notes" });
    const input = palette.getByRole("textbox", { name: "Search notes" });
    await expect(palette.getByRole("option")).toHaveCount(3);
    await input.press("ArrowUp");
    await expect(palette.getByRole("option").nth(2)).toHaveAttribute("aria-selected", "true");

    await expect.poll(() => electronApp.evaluate(() => globalThis.releaseNotesList.length))
      .toBeGreaterThan(0);
    await electronApp.evaluate(() => globalThis.releaseNotesList.forEach((release) => release()));
    await expect(palette.getByRole("option")).toHaveCount(1);
    await expect(palette.getByRole("option")).toHaveAttribute("aria-selected", "true");
    await input.press("Enter");

    await expect(palette).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

test("Electron note search switches tabs and opens find on the match", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "first body", createdAt: 1, updatedAt: 1 },
    { id: "second-note", title: "Second note", markdown: "second has the needle", createdAt: 2, updatedAt: 2 },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    const editor = page.getByTestId("sticky-editor-surface");
    await expect(editor).toContainText("first body");

    await editor.getByText("first body").click();
    await page.keyboard.press(modifierShortcut("P"));
    const palette = page.getByRole("dialog", { name: "Search notes" });
    await palette.getByRole("textbox", { name: "Search notes" }).fill("needle");
    await expect(palette.getByRole("option")).toHaveCount(1);
    await palette.getByRole("textbox", { name: "Search notes" }).press("Enter");

    await expect(editor).toContainText("second has the needle");
    await expect.poll(() => getCurrentPageNoteId(page)).toBe("second-note");
    const findBar = page.getByRole("search", { name: "Find in note" });
    await expect(findBar.getByRole("textbox", { name: "Find in note" })).toHaveValue("needle");
    await expect(findBar).toContainText("1 / 1");
  } finally {
    await electronApp.close();
  }
});

test("Electron note search leaves focus in the find field of the tab it opens", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "first body", createdAt: 1, updatedAt: 1 },
    { id: "second-note", title: "Second note", markdown: "needle one\n\nneedle two", createdAt: 2, updatedAt: 2 },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    const editor = page.getByTestId("sticky-editor-surface");
    await editor.getByText("first body").click();
    await page.keyboard.press(modifierShortcut("P"));
    const palette = page.getByRole("dialog", { name: "Search notes" });
    await palette.getByRole("textbox", { name: "Search notes" }).fill("needle");
    await palette.getByRole("textbox", { name: "Search notes" }).press("Enter");

    await expect.poll(() => getCurrentPageNoteId(page)).toBe("second-note");
    const findBar = page.getByRole("search", { name: "Find in note" });
    await expect(findBar).toContainText("1 / 2");
    const blocks = editor.locator(".bn-block-content");
    // The blocks by their type and text, so a change says which block it was.
    const readBlocks = () => blocks.evaluateAll((elements) =>
      elements.map((element) => `${element.dataset.contentType}: ${element.textContent}`));
    const blocksBefore = await readBlocks();
    await expect(findBar.getByRole("textbox", { name: "Find in note" })).toBeFocused();

    // Enter steps to the next match and Escape closes find; neither edits the note.
    await page.keyboard.press("Enter");
    await expect(findBar).toContainText("2 / 2");
    await page.keyboard.press("Escape");
    await expect(findBar).toHaveCount(0);
    await expect.poll(readBlocks).toEqual(blocksBefore);
  } finally {
    await electronApp.close();
  }
});

// Opening a note puts the caret at its end and changes nothing in it, as opening a Notion page
// does: no empty line is added under a note that ends in text, and the stored note is untouched.
test("Electron opening a note leaves its blocks as they were", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "first body", createdAt: 1, updatedAt: 1 },
    { id: "second-note", title: "Second note", markdown: "ends in text", createdAt: 2, updatedAt: 2 },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    const editor = page.getByTestId("sticky-editor-surface");
    await expect(editor).toContainText("first body");
    await page.getByRole("tab", { name: "Second note" }).click();
    await expect(editor).toContainText("ends in text");
    // Once the caret is in the note, the open has done all it does.
    await expect.poll(() => page.evaluate(() => document.activeElement?.closest(".bn-editor") !== null))
      .toBe(true);
    const blocks = () => editor.locator(".bn-block-content").evaluateAll((elements) =>
      elements.map((element) => element.textContent));
    expect(await blocks()).toEqual(["ends in text"]);
  } finally {
    await electronApp.close();
  }
});

test("Electron note search reveals a sticky window, even one closed by hand", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "first body", createdAt: 1, updatedAt: 1 },
    { id: "second-note", title: "Second note", markdown: "second has the needle", createdAt: 2, updatedAt: 2 },
  ]);
  const electronApp = await launchApp(userDataDirectory);
  const countWindows = () => electronApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().length);
  const searchFrom = async (page, query) => {
    await page.bringToFront();
    await page.getByTestId("sticky-editor-surface").getByText("first body").click();
    await page.keyboard.press(modifierShortcut("P"));
    const input = page.getByRole("dialog", { name: "Search notes" })
      .getByRole("textbox", { name: "Search notes" });
    await input.fill(query);
    await input.press("Enter");
  };

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toContainText("first body");
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(countWindows).toBe(2);
    const firstStickyPage = await getStickyPageByNoteId(electronApp, "first-note");

    await searchFrom(firstStickyPage, "needle");
    let secondStickyPage = await getStickyPageByNoteId(electronApp, "second-note");
    let findBar = secondStickyPage.getByRole("search", { name: "Find in note" });
    await expect(findBar.getByRole("textbox", { name: "Find in note" })).toHaveValue("needle");
    await expect(findBar).toContainText("1 / 1");

    await secondStickyPage.evaluate(() => window.blocknoteSticky.closeCurrentWindow());
    await expect.poll(countWindows).toBe(1);

    await searchFrom(firstStickyPage, "needle");
    await expect.poll(countWindows).toBe(2);
    secondStickyPage = await getStickyPageByNoteId(electronApp, "second-note");
    findBar = secondStickyPage.getByRole("search", { name: "Find in note" });
    await expect(findBar.getByRole("textbox", { name: "Find in note" })).toHaveValue("needle");
  } finally {
    await electronApp.close();
  }
});

test("Electron reveal ignores a note that no longer exists", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "first body", createdAt: 1, updatedAt: 1 },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toContainText("first body");

    const revealed = await page.evaluate(() =>
      window.blocknoteSticky.revealNote({ noteId: "missing-note", query: "x" }));

    expect(revealed).toBeNull();
    expect(await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().length)).toBe(1);
  } finally {
    await electronApp.close();
  }
});

test("Electron note search sees text another sticky window just saved", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "first body", createdAt: 1, updatedAt: 1 },
    { id: "second-note", title: "Second note", markdown: "second body", createdAt: 2, updatedAt: 2 },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toContainText("first body");
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    const firstStickyPage = await getStickyPageByNoteId(electronApp, "first-note");
    const secondStickyPage = await getStickyPageByNoteId(electronApp, "second-note");

    // The title is set by hand, so this edit does not broadcast a title change.
    await secondStickyPage.bringToFront();
    const secondEditor = secondStickyPage.getByTestId("sticky-editor-surface");
    await clickToEndOf(secondStickyPage, secondEditor.getByText("second body"));
    await secondStickyPage.keyboard.insertText(" freshword");
    await expect.poll(async () => {
      const note = await firstStickyPage.evaluate(() => window.blocknoteSticky.getNote("second-note"));
      return note?.markdown ?? "";
    }).toContain("freshword");

    await firstStickyPage.bringToFront();
    await firstStickyPage.getByTestId("sticky-editor-surface").getByText("first body").click();
    await firstStickyPage.keyboard.press(modifierShortcut("P"));
    const palette = firstStickyPage.getByRole("dialog", { name: "Search notes" });
    await palette.getByRole("textbox", { name: "Search notes" }).fill("freshword");

    await expect(palette.getByRole("option")).toHaveCount(1);
  } finally {
    await electronApp.close();
  }
});

// A valid 96x96 PNG, small enough to inline in a test. Tests click it to select its block: on a
// smaller image the resize handles BlockNote shows on hover cover its middle and take the click.
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAIAAABt+uBvAAAAjklEQVR42u3QMQ0AAAgDsOlDE0ZxgwNOriZV0FQPhygQJEiQIEGCBAlCkCBBggQJEiQIQYIECRIkSJAgBAkSJEiQIEGCBCFIkCBBggQJEoQgQYIECRIkSBCCBAkSJEiQIEGCECRIkCBBggQJQpAgQYIECRIkCEGCBAkSJEiQIEEIEiRIkCBBggQhSJCgPwvlQl9nU3s9CwAAAABJRU5ErkJggg==";

async function readEditorImage(page) {
  return await page.locator(".bn-editor img.bn-visual-media").first().evaluate((image) => ({
    src: image.getAttribute("src"),
    loaded: image.complete && image.naturalWidth > 0,
  }));
}

test("Electron stores pasted images as asset files and keeps exports self-contained", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  const exportDirectory = createTemporaryDirectory("notepane-export-");
  const electronApp = await launchApp(userDataDirectory, exportDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    await clickLastEmptyParagraph(page);
    await page.evaluate((base64) => {
      const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([bytes], "dot.png", { type: "image/png" }));
      document.querySelector(".bn-editor").dispatchEvent(
        new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
      );
    }, TINY_PNG_BASE64);

    await expect.poll(() => readEditorImage(page)).toEqual({
      src: expect.stringMatching(/^notepane-asset:\/\/local\/[0-9a-f]{64}\.png$/),
      loaded: true,
    });
    await expect.poll(() => {
      const state = readStoredState(userDataDirectory);
      return state.notes.some((note) => /notepane-asset:/.test(note.blocksJSON ?? ""));
    }).toBe(true);
    expect(JSON.stringify(readStoredState(userDataDirectory))).not.toContain(";base64,");

    const image = page.locator(".bn-editor img.bn-visual-media").first();
    const mediaMenu = page.getByRole("menu", { name: /^Options for / });
    await image.click();
    await page.locator(".media-block-tools")
      .getByRole("button", { name: "More actions" })
      .click();
    await mediaMenu.getByRole("menuitem", { name: "Save As..." }).click();
    await expect.poll(() => fs.readdirSync(exportDirectory).filter((name) => name.endsWith(".png")))
      .toHaveLength(1);
    const downloadedName = fs.readdirSync(exportDirectory).find((name) => name.endsWith(".png"));
    expect(fs.readFileSync(path.join(exportDirectory, downloadedName)))
      .toEqual(Buffer.from(TINY_PNG_BASE64, "base64"));

    await page.getByRole("button", { name: "Export" }).click();
    await page.getByRole("menu", { name: "Export format" })
      .getByRole("menuitem", { name: /Markdown/ })
      .click();
    await expect.poll(() => fs.readdirSync(exportDirectory).filter((name) => name.endsWith(".md")))
      .toHaveLength(1);
    const markdownName = fs.readdirSync(exportDirectory).find((name) => name.endsWith(".md"));
    const markdown = fs.readFileSync(path.join(exportDirectory, markdownName), "utf8");
    expect(markdown).toContain(`data:image/png;base64,${TINY_PNG_BASE64}`);
    expect(markdown).not.toContain("notepane-asset:");

    await image.click({ button: "right" });
    await mediaMenu.getByRole("menuitem", { name: "Crop..." }).click();
    await page.getByRole("dialog", { name: "Crop image" })
      .getByRole("button", { name: "Apply crop" })
      .click();
    await expect.poll(() => readEditorImage(page)).toEqual({
      src: expect.stringMatching(/^notepane-asset:\/\/local\/[0-9a-f]{64}\.png$/),
      loaded: true,
    });
  } finally {
    await electronApp.close();
  }
});

test("Electron copies an asset image to the system clipboard as image data", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    await clickLastEmptyParagraph(page);
    await page.evaluate((base64) => {
      const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([bytes], "dot.png", { type: "image/png" }));
      document.querySelector(".bn-editor").dispatchEvent(
        new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
      );
    }, TINY_PNG_BASE64);
    await expect.poll(() => readEditorImage(page)).toEqual({
      src: expect.stringMatching(/^notepane-asset:\/\/local\/[0-9a-f]{64}\.png$/),
      loaded: true,
    });

    await electronApp.evaluate(({ clipboard }) => clipboard.clear());
    await page.locator(".bn-editor img.bn-visual-media").first().click({ button: "right" });
    await page.getByRole("menu", { name: /^Options for / })
      .getByRole("menuitem", { name: "Copy Image" })
      .click();

    await expect(page.getByRole("status").filter({ hasText: "Image copied" })).toBeVisible();
    await expect.poll(() => electronApp.evaluate(
      ({ clipboard }) => clipboard.readImage().getSize(),
    )).toEqual({ width: 96, height: 96 });
  } finally {
    await electronApp.close();
  }
});

test("Electron refuses bookmark metadata for local and non-web addresses", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    const results = await page.evaluate(async (urls) => Promise.all(urls.map((url) =>
      window.blocknoteSticky.fetchBookmarkMetadata(url).then(
        () => "fetched",
        (error) => String(error.message),
      ))), ["http://127.0.0.1:9/", "http://localhost/", "file:///etc/passwd", "http://[::1]/"]);

    expect(results[0]).toContain("Private network addresses cannot be bookmarked.");
    expect(results[1]).toContain("Local addresses cannot be bookmarked.");
    expect(results[2]).toContain("Only http and https addresses can be bookmarked.");
    expect(results[3]).toContain("Private network addresses cannot be bookmarked.");
  } finally {
    await electronApp.close();
  }
});

test("Electron moves an inline image from an older notes file into an asset", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    {
      id: "image-note",
      title: "Image note",
      blocksJSON: JSON.stringify([
        { id: "image-block", type: "image", props: { url: `data:image/png;base64,${TINY_PNG_BASE64}` }, children: [] },
        { id: "text-block", type: "paragraph", content: [{ type: "text", text: "after image" }], children: [] },
      ]),
      createdAt: 1,
      updatedAt: 1,
    },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toContainText("after image");

    await expect.poll(() => readEditorImage(page)).toEqual({
      src: expect.stringMatching(/^notepane-asset:\/\/local\/[0-9a-f]{64}\.png$/),
      loaded: true,
    });
    expect(JSON.stringify(readStoredState(userDataDirectory))).not.toContain(";base64,");
    expect(fs.readFileSync(path.join(userDataDirectory, "notes.json"), "utf8")).not.toContain(";base64,");
    expect(fs.readdirSync(userDataDirectory).some((name) => name.startsWith("notes.pre-assets-"))).toBe(true);
  } finally {
    await electronApp.close();
  }
});

test("Electron menu actions respect tabs/sticky modes and toggle always-on-top", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  const electronApp = await launchApp(userDataDirectory);

  try {
    let page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    await expect(page.getByRole("heading", { name: "NotePane", exact: true }))
      .toHaveCount(0);

    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().length;
      });
    }).toBe(1);

    await clickMenuItem(electronApp, "Toggle Table of Contents");
    await expect.poll(() => {
      const state = readStoredState(userDataDirectory);
      return state.editorPreferences.showTableOfContents;
    }).toBe(true);

    await clickMenuItem(electronApp, "New Tab");
    await chooseBlankSessionTemplate(page);
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().length;
      });
    }).toBe(1);
    await expect(page.getByRole("tab")).toHaveCount(2);

    await clickMenuItem(electronApp, "Close Tab");
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().length;
      });
    }).toBe(1);
    await expect(page.getByRole("tab")).toHaveCount(1);
    await expect.poll(() => getStoredTrashState(userDataDirectory)).toEqual({
      activeNoteIds: [expect.any(String)],
      trashedNoteIds: [expect.any(String)],
    });

    await clickMenuItem(electronApp, "New Note");
    await chooseBlankSessionTemplate(page);
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().length;
      });
    }).toBe(1);
    await expect(page.getByRole("tab")).toHaveCount(2);

    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expectLayoutSwitchEnded(electronApp, "sticky", 2);
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().map((window) => window.getBounds());
      });
    }).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          width: 420,
          height: 340,
        }),
        ]),
      );

    await electronApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().at(-1)?.close();
    });
    // Closing a sticky window records it as manually closed and does not
    // recreate it, so one window is left. Expecting the pre-close count of two
    // only passed when the poll sampled before Electron finished destroying it.
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().length;
      });
    }).toBe(1);

    await clickMenuItem(electronApp, "Toggle Always On Top");
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().some((window) =>
          window.isAlwaysOnTop(),
        );
      });
    }).toBe(true);
  } finally {
    await electronApp.close();
  }
});

test("Cmd/Ctrl+W closes the tab with confirmation", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-close-tab-shortcut-");
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    const emptyParagraph = page.getByRole("paragraph").filter({ hasText: /^$/ }).last();
    await emptyParagraph.click();
    await page.keyboard.insertText("Close me");

    await page.keyboard.press(modifierShortcut("W"));
    const closeDialog = page.getByRole("dialog", { name: "Close tab confirmation" });
    await expect(closeDialog).toBeVisible();
    // Closing a tab moves its note to Trash, and the dialog says so.
    await expect(closeDialog).toContainText("moves its note to Trash");
    await page.keyboard.press("Escape");
    await expect(closeDialog).toHaveCount(0);

    await page.keyboard.press(modifierShortcut("W"));
    await expect(closeDialog).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(closeDialog).toHaveCount(0);
    await expect(page.locator(".sticky-toast-success")).toContainText("Close me closed and moved to Trash.");
    await expect.poll(() => page.getByRole("tab").count()).toBe(1);
  } finally {
    await electronApp.close();
  }
});

test("Electron trash hides notes from tabs and sticky windows until restored", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    {
      id: "first-note",
      title: "First note",
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: "second-note",
      title: "Second note",
      createdAt: 2,
      updatedAt: 2,
    },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    await expect(page.getByRole("tab")).toHaveCount(2);

    await page.evaluate(async () => {
      await window.blocknoteSticky.deleteNote("second-note");
    });
    await expect(page.getByRole("tab")).toHaveCount(1);
    await expect.poll(() => getStoredTrashState(userDataDirectory)).toEqual({
      activeNoteIds: ["first-note"],
      trashedNoteIds: ["second-note"],
    });

    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().length;
      });
    }).toBe(1);

    // On Windows the toggle opens a new window for the note; elsewhere the tabs window stays.
    const stickyPage = await getStickyPageByNoteId(electronApp, "first-note");
    await stickyPage.evaluate(async () => {
      await window.blocknoteSticky.restoreNote("second-note");
    });
    await expect.poll(() => getStoredTrashState(userDataDirectory)).toEqual({
      activeNoteIds: ["first-note", "second-note"],
      trashedNoteIds: [],
    });
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().length;
      });
    }).toBe(2);

    const restoredPage = await getStickyPageByNoteId(electronApp, "second-note");
    await expect(restoredPage.getByTestId("sticky-shell"))
      .toHaveAttribute("data-layout-mode", "sticky");
  } finally {
    await electronApp.close();
  }
});

test("Electron sticky header trash confirms and does not duplicate fallback windows", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    {
      id: "first-note",
      title: "First note",
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: "second-note",
      title: "Second note",
      createdAt: 2,
      updatedAt: 2,
    },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByRole("tab")).toHaveCount(2);
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expectLayoutSwitchEnded(electronApp, "sticky", 2);

    const secondStickyPage = await getStickyPageByNoteId(electronApp, "second-note");
    await secondStickyPage.bringToFront();
    await openStickyActionBar(secondStickyPage);
    await secondStickyPage.getByRole("button", { name: "Move note to trash" }).click();
    const confirmDialog = secondStickyPage.getByRole("dialog", {
      name: "Move note to trash confirmation",
    });
    await expect(confirmDialog).toBeVisible();
    await expect(confirmDialog.getByText(/different from closing a sticky window/))
      .toBeVisible();
    await confirmDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(confirmDialog).toHaveCount(0);
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().length;
      });
    }).toBe(2);

    await openStickyActionBar(secondStickyPage);
    await secondStickyPage.getByRole("button", { name: "Move note to trash" }).click();
    await expect(confirmDialog).toBeVisible();
    await confirmDialog.getByRole("button", { name: /Yes, move Second note to trash/ })
      .click();

    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().length;
      });
    }).toBe(1);
    await expect.poll(() => getStoredTrashState(userDataDirectory)).toEqual({
      activeNoteIds: ["first-note"],
      trashedNoteIds: ["second-note"],
    });
  } finally {
    await electronApp.close();
  }
});

test("Electron sticky close icon closes the current window with the platform shortcut", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    {
      id: "first-note",
      title: "First note",
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: "second-note",
      title: "Second note",
      createdAt: 2,
      updatedAt: 2,
    },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByRole("tab")).toHaveCount(2);
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expectLayoutSwitchEnded(electronApp, "sticky", 2);

    const firstStickyPage = await getStickyPageByNoteId(electronApp, "first-note");
    await firstStickyPage.bringToFront();
    await openStickyActionBar(firstStickyPage);
    const closeButton = firstStickyPage.getByRole("button", { name: "Close window" });
    const closeShortcut = process.platform === "darwin" ? "⌘W" : "Ctrl+W";
    await expect(closeButton).toHaveAttribute(
      "data-tooltip",
      `Close window · ${closeShortcut}`,
    );
    try {
      await closeButton.evaluate((button) => button.click());
    } catch (error) {
      if (!String(error).includes("has been closed")) {
        throw error;
      }
    }

    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().length;
      });
    }).toBe(1);
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().map((window) =>
          new URL(window.webContents.getURL()).searchParams.get("noteId"),
        );
      });
    }).toEqual(["second-note"]);
  } finally {
    await electronApp.close();
  }
});

// The first click turns "Show sticky actions" into "Close window" under the pointer, so the second
// click of a double click must not close the window.
test("Electron sticky actions toggle ignores the second click of a double click", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", createdAt: 1, updatedAt: 1 },
    { id: "second-note", title: "Second note", createdAt: 2, updatedAt: 2 },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByRole("tab")).toHaveCount(2);
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(() => readAllWindowBounds(electronApp).then((bounds) => bounds.length))
      .toBe(2);

    const secondStickyPage = await getStickyPageByNoteId(electronApp, "second-note");
    const actionToggle = secondStickyPage.locator(".sticky-header-action-preview");
    await expect(actionToggle).toHaveAttribute("aria-label", "Show sticky actions");
    await actionToggle.dblclick();
    await expect(actionToggle).toHaveAttribute("aria-label", "Close window");
    // Main handles a window's requests in order, so a close the clicks asked for is done by now.
    await getCurrentPageNoteId(secondStickyPage);
    expect(await readAllWindowBounds(electronApp)).toHaveLength(2);
    await expect(actionToggle).toHaveAttribute("aria-expanded", "true");

    // A separate click still closes it.
    await actionToggle.click().catch((error) => {
      if (!String(error).includes("closed")) {
        throw error;
      }
    });
    await expect.poll(() => readAllWindowBounds(electronApp).then((bounds) => bounds.length))
      .toBe(1);
  } finally {
    await electronApp.close();
  }
});

test("Electron creates sticky-mode tabs with a persisted default accent", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();

    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().length;
      });
    }).toBe(1);

    await clickMenuItem(electronApp, "New Tab");
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().length;
      });
    }).toBe(2);

    await expect.poll(() => {
      const state = readStoredState(userDataDirectory);
      return state.notes.map((note) => note.theme);
    }).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tabTextColor: "#ffd7e8",
          tabTextOpacity: 1,
        }),
      ]),
    );

    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().length;
      });
    }).toBe(1);

    // The new tabs window and the closing sticky window of the same note share
    // a URL, and Playwright can still list the closing one. Read every open page
    // on each attempt instead of keeping a page picked mid-transition.
    await expect.poll(() =>
      readOpenPages(electronApp, (page) => page.getByRole("tab").count()),
    ).toContain(2);
    await expect.poll(async () => {
      const [tabStyle = null] = await readOpenPages(electronApp, (page) => page.evaluate(() => {
        const tab = [...document.querySelectorAll(".session-tab-row")]
          .find((candidate) =>
            candidate.getAttribute("style")?.includes("rgb(255 215 232 / 1)"),
          );
        return tab
          ? {
              background: getComputedStyle(tab).backgroundColor,
              color: getComputedStyle(tab).color,
              boxShadow: getComputedStyle(tab).boxShadow,
            }
          : null;
      }));
      return tabStyle;
    }).toEqual({
      background: "rgb(255, 215, 232)",
      color: "rgba(31, 31, 31, 0.72)",
      boxShadow: "rgba(31, 31, 31, 0.04) 0px 0px 0px 1px inset",
    });
  } finally {
    await electronApp.close();
  }
});

test("Electron exposes installed font families to the renderer", async () => {
  test.skip(process.platform !== "darwin", "Installed font enumeration currently uses macOS system_profiler.");

  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();

    await expect.poll(async () => {
      const currentPage = getOpenPages(electronApp)[0];
      if (!currentPage) {
        return 0;
      }

      try {
        return await currentPage.evaluate(async () => {
          const fonts = await window.blocknoteSticky?.listFonts?.();
          return Array.isArray(fonts) ? fonts.length : 0;
        });
      } catch {
        return 0;
      }
    }, { timeout: 25_000 }).toBeGreaterThan(0);
  } finally {
    await electronApp.close();
  }
});

test("Electron vertically centers macOS traffic lights for tabs and sticky windows", async () => {
  test.skip(process.platform !== "darwin", "macOS traffic lights are only available on darwin.");

  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    {
      id: "first-note",
      title: "First note",
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: "second-note",
      title: "Second note",
      createdAt: 2,
      updatedAt: 2,
    },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-header")).toBeVisible();

    await expect.poll(async () => {
      return await getWindowButtonPosition(electronApp, 0);
    }).toEqual({ x: 14, y: 15 });
    await expect.poll(async () => {
      return await getAllWindowShadowStates(electronApp);
    }).toEqual([true]);

    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().length;
      });
    }).toBe(2);

    await expect.poll(async () => {
      return await getAllWindowButtonPositions(electronApp);
    }).toEqual([
      { x: 14, y: 10 },
      { x: 14, y: 10 },
    ]);
    await expect.poll(async () => {
      return await getAllWindowShadowStates(electronApp);
    }).toEqual([true, true]);
  } finally {
    await electronApp.close();
  }
});

test("Electron uses the native Windows title bar and frame", async () => {
  test.skip(process.platform !== "win32", "Windows window chrome is only available on win32.");

  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    await expect(page.getByTestId("sticky-header")).toHaveCount(0);
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows()[0]?.isMenuBarVisible();
      });
    }).toBe(true);
    const titleBarHeight = await page.evaluate(() => window.outerHeight - window.innerHeight);
    expect(titleBarHeight).toBeGreaterThan(24);

    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(() => getOpenPages(electronApp).length).toBe(1);
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows()[0]?.isMenuBarVisible();
      });
    }).toBe(false);
    // The closing tabs window can still be listed while the sticky window
    // opens. Read every open page on each attempt instead of keeping a page
    // picked mid-transition.
    await expect.poll(async () => {
      const stickyTitleBarHeights = await readOpenPages(electronApp, async (page) =>
        (await page.getByTestId("sticky-header").isVisible())
          ? page.evaluate(() => window.outerHeight - window.innerHeight)
          : null);
      return stickyTitleBarHeights.length === 1 && stickyTitleBarHeights[0] < 16;
    }).toBe(true);
  } finally {
    await electronApp.close();
  }
});

async function getWindowButtonPosition(electronApp, windowIndex) {
  return await electronApp.evaluate(({ BrowserWindow }, index) => {
    const window = BrowserWindow.getAllWindows()[index];
    return window?.getWindowButtonPosition?.()
      ?? window?.getTrafficLightPosition?.()
      ?? window?.__notepaneTrafficLightPosition
      ?? null;
  }, windowIndex);
}

async function getAllWindowButtonPositions(electronApp) {
  return await electronApp.evaluate(({ BrowserWindow }) => {
    return BrowserWindow.getAllWindows().map((window) =>
      window?.getWindowButtonPosition?.()
        ?? window?.getTrafficLightPosition?.()
        ?? window?.__notepaneTrafficLightPosition
        ?? null
    );
  });
}

async function getAllWindowShadowStates(electronApp) {
  return await electronApp.evaluate(({ BrowserWindow }) => {
    return BrowserWindow.getAllWindows().map((window) => window?.hasShadow?.() ?? null);
  });
}

async function getFirstWindowBounds(electronApp) {
  return await electronApp.evaluate(({ BrowserWindow }) => {
    return BrowserWindow.getAllWindows()[0]?.getBounds() ?? null;
  });
}

test("Electron returns to tab session mode after every sticky window is closed", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    {
      id: "first-note",
      title: "First note",
      theme: {
        tabTextColor: "#fff2b8",
        tabTextOpacity: 1,
      },
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: "second-note",
      title: "Second note",
      theme: {
        tabTextColor: "#d9efff",
        tabTextOpacity: 1,
      },
      createdAt: 2,
      updatedAt: 2,
    },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    await expect(page.getByRole("tab")).toHaveCount(2);

    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expectLayoutSwitchEnded(electronApp, "sticky", 2);

    await electronApp.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.close();
      }
    });

    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().length;
      });
    }).toBe(1);

    await expect.poll(() => {
      const state = readStoredState(userDataDirectory);
      return state.layoutMode;
    }).toBe("tabs");

    await expect.poll(async () => {
      return await electronApp.evaluate(async ({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0];
        if (!window) {
          return null;
        }

        return await window.webContents.executeJavaScript(
          "document.querySelector('[data-testid=\"sticky-shell\"]')?.dataset.layoutMode ?? null",
          true,
        );
      });
    }, { timeout: 20_000 }).toBe("tabs");
    // The menu follows the layout back, so Preferences opens again.
    expect(await isMenuItemEnabled(electronApp, "Settings…")).toBe(true);
  } finally {
    await electronApp.close();
  }
});

test("Electron sticky windows keep independent pin and color updates", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    {
      id: "first-note",
      title: "First note",
      theme: {
        tabTextColor: "#fff2b8",
        tabTextOpacity: 1,
      },
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: "second-note",
      title: "Second note",
      theme: {
        tabTextColor: "#ffd7e8",
        tabTextOpacity: 1,
      },
      createdAt: 2,
      updatedAt: 2,
    },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    await expect(page.getByRole("tab")).toHaveCount(2);

    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().length;
      });
    }).toBe(2);

    const firstStickyPage = await getStickyPageByNoteId(electronApp, "first-note");
    const secondStickyPage = await getStickyPageByNoteId(electronApp, "second-note");
    await expect(firstStickyPage.getByTestId("sticky-title-drag-label"))
      .toHaveCount(0);
    await expect(secondStickyPage.getByTestId("sticky-title-drag-label"))
      .toHaveCount(0);

    await firstStickyPage.bringToFront();
    await openStickyActionBar(firstStickyPage);
    await firstStickyPage.getByRole("button", { name: "Pin window" }).click();
    await expect(firstStickyPage.getByRole("button", { name: "Unpin window" }))
      .toHaveAttribute("aria-pressed", "true");
    await secondStickyPage.bringToFront();
    await openStickyActionBar(secondStickyPage);
    await expect(secondStickyPage.getByRole("button", { name: "Pin window" }))
      .toHaveAttribute("aria-pressed", "false");
    await expect.poll(async () => {
      return await electronApp.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows().map((window) => ({
          noteId: new URL(window.webContents.getURL()).searchParams.get("noteId"),
          alwaysOnTop: window.isAlwaysOnTop(),
        }));
      });
    }).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          noteId: "first-note",
          alwaysOnTop: true,
        }),
        expect.objectContaining({
          noteId: "second-note",
          alwaysOnTop: false,
        }),
      ]),
    );
    await expect.poll(() => {
      const state = readStoredState(userDataDirectory);
      return state.notes.map((note) => ({
        id: note.id,
        alwaysOnTop: note.alwaysOnTop,
      }));
    }).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "first-note",
          alwaysOnTop: true,
        }),
        expect.objectContaining({
          id: "second-note",
          alwaysOnTop: false,
        }),
      ]),
    );

    await firstStickyPage.bringToFront();
    const firstStickySettings = await openStickySettings(firstStickyPage);
    await firstStickySettings.getByRole("button", { name: "Pastel color 5" }).click();
    await expect(firstStickyPage.getByLabel("HEX sticky color value"))
      .toHaveValue("eadcff");

    await expect.poll(() => getShellBackground(firstStickyPage))
      .toBe("rgb(234, 220, 255)");
    await expect.poll(() => getShellBackground(secondStickyPage))
      .not.toBe("rgb(234, 220, 255)");
  } finally {
    await electronApp.close();
  }
});

// A colour change sends no title flag, so a title named by hand must not fall back to the first line.
test("Electron keeps a sticky note's hand-edited title when its colour changes", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "Alpha", markdown: "alpha", createdAt: 1, updatedAt: 1 },
    { id: "second-note", title: "Beta", markdown: "beta", createdAt: 2, updatedAt: 2 },
  ]);
  const readStoredNote = () => readStoredState(userDataDirectory).notes
    .find((note) => note.id === "second-note");
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    const secondStickyPage = await getStickyPageByNoteId(electronApp, "second-note");
    await expect(secondStickyPage.getByTestId("sticky-editor-surface")).toContainText("beta");

    const settings = await openStickySettings(secondStickyPage);
    await settings.getByRole("button", { name: "Pastel color 5" }).click();
    await expect.poll(() => readStoredNote().theme.tabTextColor).toBe("#eadcff");
    expect(readStoredNote()).toMatchObject({ title: "Beta", titleManuallyEdited: true });
  } finally {
    await electronApp.close();
  }
});

// Tabs mode pins the tabs window, which no note owns, and each sticky window then shows its own note's pin.
test("Electron keeps the tabs window pin off the notes and out of sticky windows", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "alpha", title: "Alpha", markdown: "alpha body", createdAt: 1, updatedAt: 1 },
    { id: "beta", title: "Beta", markdown: "beta body", createdAt: 2, updatedAt: 2 },
    { id: "gamma", title: "Gamma", markdown: "gamma body", createdAt: 3, updatedAt: 3 },
  ]);
  let electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    const editor = page.getByTestId("sticky-editor-surface");
    await expect(editor).toContainText("alpha body");

    await page.getByRole("tab", { name: /Beta/ }).click();
    await expect(editor).toContainText("beta body");
    await clickMenuItem(electronApp, "Toggle Always On Top");
    await expect.poll(() => readWindowPins(electronApp))
      .toEqual([{ noteId: "beta", alwaysOnTop: true }]);
    await expect.poll(() => readStoredPins(userDataDirectory)).toEqual({
      tabsWindow: true,
      notes: { alpha: false, beta: false, gamma: false },
    });

    // The tabs window becomes Gamma's sticky window.
    await page.getByRole("tab", { name: /Gamma/ }).click();
    await expect(editor).toContainText("gamma body");
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(() => readWindowPins(electronApp)).toEqual([
      { noteId: "alpha", alwaysOnTop: false },
      { noteId: "beta", alwaysOnTop: false },
      { noteId: "gamma", alwaysOnTop: false },
    ]);
    const gammaPage = await getPageBoundToNote(electronApp, "gamma");
    await openStickyActionBar(gammaPage);
    await expect(gammaPage.getByRole("button", { name: "Pin window" }))
      .toHaveAttribute("aria-pressed", "false");

    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(() => readWindowPins(electronApp))
      .toEqual([{ noteId: "alpha", alwaysOnTop: true }]);
  } finally {
    await electronApp.close();
  }

  electronApp = await launchApp(userDataDirectory);
  try {
    await expect.poll(() => readWindowPins(electronApp))
      .toEqual([{ noteId: "alpha", alwaysOnTop: true }]);
  } finally {
    await electronApp.close();
  }
});

test("Electron keeps a pinned sticky note from pinning the tabs window", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "alpha", title: "Alpha", markdown: "alpha body", createdAt: 1, updatedAt: 1 },
    { id: "beta", title: "Beta", markdown: "beta body", createdAt: 2, updatedAt: 2 },
  ]);
  let electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toContainText("alpha body");
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(() => readWindowPins(electronApp)).toEqual([
      { noteId: "alpha", alwaysOnTop: false },
      { noteId: "beta", alwaysOnTop: false },
    ]);
    const alphaPage = await getPageBoundToNote(electronApp, "alpha");
    await openStickyActionBar(alphaPage);
    await alphaPage.getByRole("button", { name: "Pin window" }).click();
    await expect.poll(() => readWindowPins(electronApp)).toEqual([
      { noteId: "alpha", alwaysOnTop: true },
      { noteId: "beta", alwaysOnTop: false },
    ]);

    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(() => readWindowPins(electronApp))
      .toEqual([{ noteId: "alpha", alwaysOnTop: false }]);
    await expect.poll(() => readStoredPins(userDataDirectory)).toEqual({
      tabsWindow: false,
      notes: { alpha: true, beta: false },
    });
  } finally {
    await electronApp.close();
  }

  // Alpha is the active tab at launch, and Alpha's sticky window still comes back pinned.
  electronApp = await launchApp(userDataDirectory);
  try {
    await expect.poll(() => readWindowPins(electronApp))
      .toEqual([{ noteId: "alpha", alwaysOnTop: false }]);
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(() => readWindowPins(electronApp)).toEqual([
      { noteId: "alpha", alwaysOnTop: true },
      { noteId: "beta", alwaysOnTop: false },
    ]);
  } finally {
    await electronApp.close();
  }
});

// Mission Control and the Dock list windows by title, so each window carries the title of the note
// it shows, never the page's "NotePane".
test("Electron titles every window with the note it shows", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "alpha", title: "Alpha", markdown: "alpha body", createdAt: 1, updatedAt: 1 },
    { id: "beta", title: "Beta", markdown: "beta body", createdAt: 2, updatedAt: 2 },
  ]);
  let electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    const editor = page.getByTestId("sticky-editor-surface");
    await expect(editor).toContainText("alpha body");
    await expect.poll(() => readWindowTitles(electronApp))
      .toEqual([{ noteId: "alpha", title: "Alpha" }]);

    await page.getByRole("tab", { name: /Beta/ }).click();
    await expect(editor).toContainText("beta body");
    await expect.poll(() => readWindowTitles(electronApp))
      .toEqual([{ noteId: "beta", title: "Beta" }]);

    await page.getByRole("tab", { name: /Beta/ }).dblclick();
    await page.getByLabel("Session name").fill("Beta renamed");
    await page.keyboard.press("Enter");
    await expect.poll(() => readWindowTitles(electronApp))
      .toEqual([{ noteId: "beta", title: "Beta renamed" }]);

    // Recolouring the other tab saves that note's appearance, which leaves the title alone.
    await page.locator(".session-tab-row").first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Color…" }).click();
    const sessionColorPanel = page.getByRole("dialog", { name: "Session color panel" });
    await page.getByLabel("RGB session tab color value").fill("rgb(255 255 255)");
    await sessionColorPanel.getByRole("button", { name: "Close preferences" }).click();
    await expect.poll(() => readStoredNote(userDataDirectory, "alpha").theme?.tabTextColor)
      .toBe("#ffffff");
    expect(await readWindowTitles(electronApp))
      .toEqual([{ noteId: "beta", title: "Beta renamed" }]);

    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    await expect.poll(() => readWindowTitles(electronApp)).toEqual([
      { noteId: "alpha", title: "Alpha" },
      { noteId: "beta", title: "Beta renamed" },
    ]);
  } finally {
    await electronApp.close();
  }

  electronApp = await launchApp(userDataDirectory);
  try {
    await expect.poll(() => readWindowTitles(electronApp)).toEqual([
      { noteId: "alpha", title: "Alpha" },
      { noteId: "beta", title: "Beta renamed" },
    ]);
  } finally {
    await electronApp.close();
  }
});

// Cmd/Ctrl+S saves versions in a sticky window too, so its actions open the history, which has to
// fit a sticky window at its minimum size.
test("Electron opens version history from a minimum-size sticky window", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  writeInitialNotes(userDataDirectory, [
    { id: "alpha", title: "Alpha", markdown: "alpha body", createdAt: 1, updatedAt: 1 },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    // With one note, the tabs window becomes Alpha's sticky window (on Windows, a new window).
    const tabsPage = await electronApp.firstWindow();
    await expect(tabsPage.getByTestId("sticky-editor-surface")).toContainText("alpha body");
    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    const page = await getStickyPageByNoteId(electronApp, "alpha");
    await electronApp.browserWindow(page).then((window) =>
      window.evaluate((browserWindow) => browserWindow.setBounds({ width: 320, height: 260 })));
    await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight]))
      .toEqual([320, 260]);

    await clickToEndOf(page, page.locator(".bn-editor").getByText("alpha body"));
    await page.keyboard.insertText(" sticky snapshot");
    await page.keyboard.press(modifierShortcut("S"));
    await expect(page.locator(".sticky-toast-success")).toHaveText("Saved");

    await openStickyActionBar(page);
    const historyButton = page.getByRole("button", { name: "Version history" });
    await expect(historyButton).toBeInViewport({ ratio: 1 });
    await historyButton.click();
    const history = page.getByRole("dialog", { name: "Version history" });
    await expect(history).toContainText("Saved manually");
    await expect(history.locator(".version-history-preview"))
      .toContainText("alpha body sticky snapshot");

    // The whole panel shows, below the header band where the native window buttons sit, once it
    // has settled: its spring rises a little past its place on the way in.
    await history.evaluate((element) => Promise.all(element.getAnimations()
      .map((animation) => animation.finished)));
    await expect(history).toBeInViewport({ ratio: 1 });
    const headerBottom = await page.getByTestId("sticky-header")
      .evaluate((header) => header.getBoundingClientRect().bottom);
    expect((await history.boundingBox()).y).toBeGreaterThanOrEqual(headerBottom);
    for (const control of [
      history.getByRole("button", { name: "Close version history" }),
      history.getByRole("button", { name: /Saved manually/ }),
      history.getByRole("button", { name: "Restore this version" }),
    ]) {
      await expect(control).toBeInViewport({ ratio: 1 });
    }
    await expect(history.locator(".version-history-preview .bn-editor"))
      .toBeInViewport({ ratio: 0.2 });

    await history.getByRole("button", { name: "Close version history" }).click();
    await expect(history).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

test("Electron moves a sticky window when dragging its header", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-electron-");
  const electronApp = await launchApp(userDataDirectory);

  try {
    const tabsPage = await electronApp.firstWindow();
    await expect(tabsPage.getByTestId("sticky-editor-surface")).toBeVisible();
    const noteId = await getPageNoteId(tabsPage);

    await clickMenuItem(electronApp, "Toggle Tabs / Sticky Mode");
    const page = await getStickyPageByNoteId(electronApp, noteId);

    const header = page.getByTestId("sticky-header");
    await expect(header).toBeVisible();

    const beforeBounds = await getFirstWindowBounds(electronApp);
    const headerBox = await header.boundingBox();
    const dragStartX = headerBox.x + 96;
    const dragStartY = headerBox.y + headerBox.height / 2;
    await page.mouse.move(dragStartX, dragStartY);
    await page.mouse.down();
    await page.mouse.move(
      dragStartX + 72,
      dragStartY + 36,
      { steps: 6 },
    );
    await page.mouse.up();

    await expect.poll(async () => {
      const nextBounds = await getFirstWindowBounds(electronApp);
      return (
        nextBounds.x - beforeBounds.x >= 40 &&
        nextBounds.y - beforeBounds.y >= 20
      );
    }).toBe(true);
  } finally {
    await electronApp.close();
  }
});

// The packaged renderer runs from file://, where fetch() of a file beside the page fails and the CSP
// governs WebAssembly. One code block per WebAssembly formatter, each loading its module its own
// way: a fetched data: URL (clang-format), Vite's ?init helper (ruff, StyLua, shfmt, tex-fmt), and
// a brotli-compressed artifact expanded by brotli-dec-wasm (rustfmt, swift-format, Syntax Tree).
test("prettifies WebAssembly-formatted code blocks in the built app", async () => {
  const cases = [
    { language: "c", label: "C", input: "int main(){return 0;}", output: "int main() { return 0; }" },
    {
      language: "python",
      label: "Python",
      input: "result={'value':42}",
      output: "result = {\"value\": 42}",
    },
    { language: "lua", label: "Lua", input: "local x={1,2}", output: "local x = { 1, 2 }" },
    { language: "shellscript", label: "Shell", input: "if true;then echo hi;fi", output: "if true; then echo hi; fi" },
    {
      language: "latex",
      label: "LaTeX",
      input: "\\begin{itemize}\n\\item a\n\\end{itemize}",
      output: "\\begin{itemize}\n  \\item a\n\\end{itemize}",
    },
    { language: "rust", label: "Rust", input: "fn main(){let x=1;}", output: "fn main() {\n    let x = 1;\n}" },
    { language: "swift", label: "Swift", input: "let x=[1,2]", output: "let x = [1, 2]" },
    { language: "ruby", label: "Ruby", input: "def f(a,b) a+b end", output: "def f(a, b)\n  a + b\nend" },
  ];
  const userDataDirectory = createTemporaryDirectory("notepane-code-format-");
  writeInitialNotes(userDataDirectory, [{
    id: "code-note",
    title: "Code note",
    blocksJSON: JSON.stringify(cases.map(({ language, input }) => ({
      id: `code-${language}`,
      type: "codeBlock",
      props: { language },
      content: [{ type: "text", text: input, styles: {} }],
      children: [],
    }))),
    createdAt: 1,
    updatedAt: 1,
  }]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    expect(new URL(page.url()).protocol).toBe("file:");
    // WebAssembly compilation is the one thing script-src adds to 'self'.
    const scriptSource = await page.evaluate(() =>
      document.querySelector('meta[http-equiv="Content-Security-Policy"]').getAttribute("content")
        .split(";").map((directive) => directive.trim()).find((directive) => directive.startsWith("script-src")));
    expect(scriptSource).toBe("script-src 'self' 'wasm-unsafe-eval'");
    await expect(page.locator("[data-content-type='codeBlock']")).toHaveCount(cases.length);
    for (const { language, label, output } of cases) {
      const codeBlock = page.locator(`.bn-block-outer[data-id='code-${language}'] [data-content-type='codeBlock']`);
      await codeBlock.hover();
      const toolbar = page.getByRole("toolbar", { name: `${label} code block actions`, exact: true });
      const prettify = toolbar.getByRole("button", { name: `Prettify ${label} code`, exact: true });
      // "Formatted" shows for 1.6s. A runner busy with a formatter's WebAssembly (Syntax Tree's
      // Ruby is the largest) can answer a poll only after that, so the button's texts are
      // recorded from the click on, and the one it showed is read from the record.
      await prettify.evaluate((button) => {
        const shown = [];
        window.__prettifyTexts = shown;
        new MutationObserver(() => shown.push(button.textContent))
          .observe(button, { childList: true, characterData: true, subtree: true });
      });
      await prettify.click();
      await expect.poll(() => page.evaluate(() => window.__prettifyTexts)).toContain("Formatted");
      expect(await codeBlock.locator("code").evaluate((code) => code.textContent)).toBe(output);
    }
  } finally {
    await electronApp.close();
  }
});

async function launchApp(userDataDirectory, exportDirectory, extraEnvironment = {}) {
  return electron.launch({
    args: ["."],
    cwd: process.cwd(),
    env: {
      ...process.env,
      BLOCKNOTE_STICKY_USER_DATA_DIR: userDataDirectory,
      BLOCKNOTE_STICKY_QUIET: "1",
      ...(exportDirectory
        ? { BLOCKNOTE_STICKY_EXPORT_DIR: exportDirectory }
        : {}),
      ...extraEnvironment,
      ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
    },
  });
}

function writePortableBackup(filePath, data) {
  fs.writeFileSync(
    filePath,
    JSON.stringify(
      {
        format: "notepane-backup",
        version: 1,
        exportedAt: "2026-08-04T08:30:00.000Z",
        app: { name: "NotePane", version: "0.1.0" },
        data: {
          appTheme: data.appTheme,
          layoutMode: data.layoutMode,
          editorPreferences: {},
          notes: data.notes,
        },
      },
      null,
      2,
    ),
    "utf8",
  );
}

test("duplicates a session and opens one in its own sticky window from the tab menu", async () => {
  const userDataDirectory = createTemporaryDirectory("notepane-tab-menu-");
  writeInitialNotes(userDataDirectory, [
    {
      id: "alpha-note",
      title: "Alpha",
      blocksJSON: JSON.stringify([{
        id: "alpha-block",
        type: "paragraph",
        props: { textColor: "default", backgroundColor: "default", textAlignment: "left" },
        content: [{ type: "text", text: "alpha body", styles: {} }],
        children: [],
      }]),
      markdown: "alpha body",
      createdAt: 1,
      updatedAt: 1,
    },
    { id: "beta-note", title: "Beta", createdAt: 2, updatedAt: 2 },
  ]);
  const electronApp = await launchApp(userDataDirectory);

  try {
    const page = await electronApp.firstWindow();
    const editorSurface = page.getByTestId("sticky-editor-surface");
    await expect(editorSurface).toContainText("alpha body");
    const tabs = page.getByRole("tab");
    const sourceTitle = (await tabs.first().textContent()).trim();
    const copyTab = page.getByRole("tab", { name: `${sourceTitle} copy`, exact: true });

    await page.locator(".session-tab-row").first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Duplicate" }).click();
    await expect(tabs).toHaveCount(3);
    await expect(copyTab).toHaveAttribute("aria-selected", "true");
    await expect(editorSurface).toContainText("alpha body");
    await expect.poll(() => {
      const stored = readStoredState(userDataDirectory).notes
        .find((note) => note.title === `${sourceTitle} copy`);
      return stored?.blocksJSON ?? "";
    }).toContain("alpha body");

    // The copy is the open note, so the tabs window moves off it before its sticky window opens.
    const stickyWindowPromise = electronApp.waitForEvent("window");
    await page.locator(".session-tab-row").nth(2).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open as sticky" }).click();
    const stickyPage = await stickyWindowPromise;
    await expect(stickyPage.getByTestId("sticky-shell")).toHaveAttribute("data-layout-mode", "sticky");
    await expect(stickyPage.getByTestId("sticky-editor-surface")).toContainText("alpha body");
    await expect(page.getByTestId("sticky-shell")).toHaveAttribute("data-layout-mode", "tabs");
    await expect(copyTab).toHaveAttribute("aria-selected", "false");
    expect(readStoredState(userDataDirectory).layoutMode).toBe("tabs");

    // Its tab brings the sticky window forward instead of opening the note in a second editor.
    await copyTab.click();
    await expect(copyTab).toHaveAttribute("aria-selected", "false");

    // Switching the sticky window to tabs puts the note back into the tabs window.
    await stickyPage.getByRole("button", { name: "Show sticky actions" }).click();
    await stickyPage.getByRole("button", { name: "Switch to Tab sessions mode" }).click();
    await expect.poll(() => electronApp.windows().length).toBe(1);
    await expect(copyTab).toHaveAttribute("aria-selected", "true");
    expect(readStoredState(userDataDirectory).layoutMode).toBe("tabs");
  } finally {
    await electronApp.close();
  }
});

function writeInitialNotes(userDataDirectory, notes) {
  fs.mkdirSync(userDataDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(userDataDirectory, "notes.json"),
    JSON.stringify(
      {
        version: 3,
        appTheme: { themeId: "notepane-light", mode: "light" },
        layoutMode: "tabs",
        notes: notes.map((note, index) => ({
          id: note.id,
          title: note.title,
          blocksJSON: note.blocksJSON ?? null,
          markdown: note.markdown ?? "",
          bounds: {
            x: 80 + index * 24,
            y: 80 + index * 24,
            width: 960,
            height: 720,
          },
          theme: note.theme,
          seedDemoContent: Boolean(note.seedDemoContent),
          alwaysOnTop: false,
          createdAt: note.createdAt,
          updatedAt: note.updatedAt,
        })),
      },
      null,
      2,
    ),
    "utf8",
  );
}

function getStoredTrashState(userDataDirectory) {
  const state = readStoredState(userDataDirectory);
  return {
    activeNoteIds: state.notes
      .filter((note) => !note.trashedAt)
      .map((note) => note.id),
    trashedNoteIds: state.notes
      .filter((note) => note.trashedAt)
      .map((note) => note.id),
  };
}

// The window for `noteId` that shows the sticky layout. On Windows a layout change opens new
// windows before it destroys the old ones, so the tabs window loaded for the same note can still
// be open, about to close; it shows the tabs layout and is passed over.
async function getStickyPageByNoteId(electronApp, noteId) {
  let match = null;
  await expect.poll(async () => {
    match = null;
    for (const page of getOpenPages(electronApp)) {
      if (await getPageNoteId(page) !== noteId) {
        continue;
      }
      const layoutMode = await page.evaluate(() =>
        document.querySelector("[data-testid='sticky-shell']")?.dataset.layoutMode ?? null,
      ).catch(() => null);
      if (layoutMode === "sticky") {
        match = page;
      }
    }
    return Boolean(match);
  }, { message: `a sticky window for ${noteId}` }).toBe(true);
  return match;
}

// Finds a page by the note its window shows now. A tabs window that becomes a sticky window keeps
// the note id of the URL it first loaded, so getStickyPageByNoteId cannot find it.
async function getPageBoundToNote(electronApp, noteId) {
  let match = null;
  await expect.poll(async () => {
    const pages = getOpenPages(electronApp);
    const noteIds = await Promise.all(
      pages.map((page) => getCurrentPageNoteId(page).catch(() => null)),
    );
    match = pages[noteIds.indexOf(noteId)] ?? null;
    return match !== null;
  }).toBe(true);
  return match;
}

// The note each open window shows now and whether it floats on top, ordered by note id. It reads
// through the pages: script run in a window that is closing never returns, while a closing page
// rejects and reads as null.
async function readWindowPins(electronApp) {
  const pins = await Promise.all(getOpenPages(electronApp).map(async (page) => ({
    noteId: await getCurrentPageNoteId(page).catch(() => null),
    alwaysOnTop: await electronApp.browserWindow(page)
      .then((window) => window.evaluate((browserWindow) => browserWindow.isAlwaysOnTop()))
      .catch(() => null),
  })));
  return pins.sort((a, b) => String(a.noteId).localeCompare(String(b.noteId)));
}

// The note each open window shows now and its native title, ordered by note id.
async function readWindowTitles(electronApp) {
  const titles = await Promise.all(getOpenPages(electronApp).map(async (page) => ({
    noteId: await getCurrentPageNoteId(page).catch(() => null),
    title: await electronApp.browserWindow(page)
      .then((window) => window.evaluate((browserWindow) => browserWindow.getTitle()))
      .catch(() => null),
  })));
  return titles.sort((a, b) => String(a.noteId).localeCompare(String(b.noteId)));
}

function readStoredNote(userDataDirectory, noteId) {
  const state = readStoredState(userDataDirectory);
  return state.notes.find((note) => note.id === noteId);
}

function readStoredPins(userDataDirectory) {
  const state = readStoredState(userDataDirectory);
  return {
    tabsWindow: state.tabsWindow?.alwaysOnTop ?? null,
    notes: Object.fromEntries(state.notes.map((note) => [note.id, note.alwaysOnTop])),
  };
}

function readAllWindowBounds(electronApp) {
  return electronApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((window) => window.getBounds()));
}

// Runs `read` on every open page, skipping pages that close while being read
// and results that are null.
async function readOpenPages(electronApp, read) {
  const results = [];
  for (const page of getOpenPages(electronApp)) {
    const result = await read(page).catch(() => null);
    if (result !== null && result !== undefined) {
      results.push(result);
    }
  }
  return results;
}

function getOpenPages(electronApp) {
  return electronApp.windows().filter((page) => !page.isClosed());
}

// Waits for a layout switch to end: `windowCount` windows, every one showing `layoutMode`. The
// window count alone can pass mid-switch, while the windows the switch replaces and the ones it
// opens are open together; those it replaces keep the old layout until they go, and the tabs
// window that turns sticky does so last.
async function expectLayoutSwitchEnded(electronApp, layoutMode, windowCount) {
  await expect.poll(async () => ({
    windows: await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    layouts: await readOpenPages(electronApp, (page) =>
      page.getByTestId("sticky-shell").getAttribute("data-layout-mode")),
  })).toEqual({ windows: windowCount, layouts: Array(windowCount).fill(layoutMode) });
}

async function openStickySettings(page) {
  await page.bringToFront();
  await openStickyActionBar(page);
  await page.getByRole("button", { name: "Sticky settings" }).click();
  const settingsPanel = page.getByRole("dialog", { name: "Sticky settings window" });
  await expect(settingsPanel).toBeVisible();
  return settingsPanel;
}

async function openStickyActionBar(page) {
  const actionToggle = page.locator(".sticky-header-action-preview");
  if ((await actionToggle.getAttribute("aria-expanded")) !== "true") {
    await actionToggle.click();
  }
  await expect(actionToggle).toHaveAttribute("aria-expanded", "true");
}

async function clickLastEmptyParagraph(page) {
  const emptyParagraphs = page.getByRole("paragraph").filter({ hasText: /^$/ });
  await emptyParagraphs.last().scrollIntoViewIfNeeded();
  await emptyParagraphs.last().click();
}

async function expectEditorFocused(page) {
  await expect.poll(async () =>
    await page.evaluate(() => {
      const activeElement = document.activeElement;
      return Boolean(activeElement?.closest?.(".bn-editor"));
    }),
  ).toBe(true);
}

async function getCurrentPageNoteId(page) {
  return await page.evaluate(async () => {
    return await window.blocknoteSticky.getCurrentNoteId();
  });
}

async function getPageNoteId(page) {
  if (!page || page.isClosed()) {
    return null;
  }

  try {
    return new URL(page.url()).searchParams.get("noteId");
  } catch {
    return null;
  }
}

async function getShellBackground(page) {
  return await page.evaluate(() => {
    const shell = document.querySelector("[data-testid='sticky-shell']");
    return shell ? getComputedStyle(shell).backgroundColor : null;
  });
}

async function clickMenuItem(electronApp, label) {
  await electronApp.evaluate(({ Menu }, targetLabel) => {
    const menu = Menu.getApplicationMenu();
    const item = findMenuItem(menu, targetLabel);
    if (!item) {
      throw new Error(`Menu item not found: ${targetLabel}`);
    }
    item.click();

    // On Windows a label carries its shortcut after a tab ("Settings…\tCtrl+,").
    function findMenuItem(menuOrSubmenu, labelToFind) {
      for (const item of menuOrSubmenu.items) {
        if (item.label.split("\t")[0] === labelToFind) {
          return item;
        }
        if (item.submenu) {
          const nested = findMenuItem(item.submenu, labelToFind);
          if (nested) {
            return nested;
          }
        }
      }
      return null;
    }
  }, label);
}

async function isMenuItemEnabled(electronApp, label) {
  return electronApp.evaluate(({ Menu }, targetLabel) => {
    const findMenuItem = (menu) => {
      for (const item of menu.items) {
        // On Windows a label carries its shortcut after a tab ("Settings…\tCtrl+,").
        if (item.label.split("\t")[0] === targetLabel) {
          return item;
        }
        const nested = item.submenu ? findMenuItem(item.submenu) : null;
        if (nested) {
          return nested;
        }
      }
      return null;
    };
    const item = findMenuItem(Menu.getApplicationMenu());
    if (!item) {
      throw new Error(`Menu item not found: ${targetLabel}`);
    }
    return item.enabled;
  }, label);
}

async function chooseBlankSessionTemplate(page) {
  const templateDialog = page.getByRole("dialog", { name: "Create new session" });
  await expect(templateDialog).toHaveCount(0);
}

function modifierShortcut(key) {
  return `${process.platform === "darwin" ? "Meta" : "Control"}+${key}`;
}

// Clicks into a line of text, then puts the caret at its end. ProseMirror reads a click's caret a
// moment after the mouse is up and puts the DOM caret back where it read it, so an End pressed in
// between can be undone; End is pressed again until the editor's own caret is at the end.
async function clickToEndOf(page, text) {
  await text.click();
  await expect(async () => {
    await page.keyboard.press("End");
    expect(await page.evaluate(() => {
      const { $head } = document.querySelector(".bn-editor").editor.view.state.selection;
      return $head.parentOffset === $head.parent.content.size;
    })).toBe(true);
  }).toPass();
}

// Opens Settings with its shortcut. A press that lands before the window's shortcut listener is in
// opens nothing; pressing again only while Settings is shut keeps a press from closing it, as the
// shortcut toggles.
async function openSettings(page) {
  await page.bringToFront();
  const preferences = page.getByRole("dialog", { name: "Preferences window" });
  await expect(async () => {
    if (await preferences.count() === 0) {
      await page.keyboard.press(modifierShortcut(","));
    }
    await expect(preferences).toBeVisible({ timeout: 1000 });
  }).toPass();
  return preferences;
}

// Chooses a theme as a user does: Preferences through its shortcut in a tabs window (a sticky
// window does not open it), the theme's card on the Theme page, then Close.
async function chooseAppTheme(page, themeId) {
  const preferences = await openSettings(page);
  // Settings opens on its first page; the themes are on Appearance.
  await preferences.getByRole("tab", { name: "Appearance" }).click();
  await preferences.getByTestId(`theme-card-${themeId}`).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme-id", themeId);
  await preferences.getByRole("button", { name: "Close preferences" }).click();
  await expect(preferences).toHaveCount(0);
}

function readStoredAppTheme(userDataDirectory) {
  try {
    return readStoredState(userDataDirectory).appTheme;
  } catch {
    return null;
  }
}

async function readRootToken(page, name) {
  return await page.evaluate(
    (token) => getComputedStyle(document.documentElement).getPropertyValue(token).trim(),
    name,
  );
}

// Reloads the window with a script that records the root at DOMContentLoaded: after the entry
// script has applied the first theme, before React has asked the main process for the stored one.
async function reloadAndReadFirstPaintTheme(page) {
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const root = document.documentElement;
      window.__notepaneThemeAtDomContentLoaded = {
        themeId: root.dataset.themeId ?? null,
        shellBackground: getComputedStyle(root).getPropertyValue("--sticky-shell-bg").trim(),
      };
    });
  });
  await page.reload();
  await expect.poll(() =>
    page.evaluate(() => window.__notepaneThemeAtDomContentLoaded ?? null),
  ).not.toBeNull();
  return await page.evaluate(() => window.__notepaneThemeAtDomContentLoaded);
}

// One frame after its editor mounts, a window puts the caret at the end of the note (StickyEditor's
// focusOpenedNote effect) unless the editor already has focus. Once the editor holds focus that
// has happened, so a selection made afterwards stays.
async function expectStartupCaretPlaced(page) {
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest(".bn-editor") !== null))
    .toBe(true);
}

// Selects the first word of `paragraphText` so BlockNote shows the formatting toolbar, which
// NotePane portals into body (the portal root a sticky window copies its note colours onto), and
// reads the toolbar's background and colour scheme once colour transitions have finished.
//
// The word is selected through the editor (Tiptap keeps itself on its DOM node as `editor`), so
// ProseMirror's selection and the DOM's agree at once. A mouse selection is not: 20 ms after the
// editor gains focus, which bringing a window to the front or a reload causes, ProseMirror writes
// its own selection back to the DOM if it has not read the DOM's yet, undoing a double-click.
async function readFormattingToolbar(page, paragraphText) {
  await page.bringToFront();
  await page.locator(".bn-editor").evaluate((editorElement, text) => {
    const paragraph = [...editorElement.querySelectorAll(".bn-inline-content")]
      .find((element) => element.textContent === text);
    const { editor } = editorElement;
    const from = editor.view.posAtDOM(paragraph, 0);
    editor.view.focus();
    // BlockNote shows the toolbar when the selection changes. Settings takes focus while it is
    // open, which hides the toolbar, and hands it back with the word still selected, so the
    // selection is collapsed first.
    editor.commands.setTextSelection(from);
    editor.commands.setTextSelection({ from, to: from + text.split(" ")[0].length });
  }, paragraphText);
  const toolbar = page.locator(".bn-formatting-toolbar.notepane-formatting-toolbar:visible");
  await expect(toolbar).toBeVisible();
  await page.waitForFunction(() =>
    document.getAnimations().every((animation) => !(animation instanceof CSSTransition)),
  );
  return await toolbar.evaluate((element) => ({
    // Outside the React root, so it is the portalled copy that is being read.
    portalled: element.closest("#root") === null,
    background: getComputedStyle(element).backgroundColor,
    colorScheme: getComputedStyle(element).colorScheme,
  }));
}

// Design 1.2 and 10장: two app instances, each with its own data folder, sync through one local
// folder standing in for Google Drive (NOTEPANE_TEST_FAKE_DRIVE, test runs only).
test("two app instances sync a note through one fake Drive folder", async () => {
  const driveDirectory = createTemporaryDirectory("notepane-fake-drive-");
  const environment = { NOTEPANE_TEST_FAKE_DRIVE: driveDirectory };
  const first = await launchApp(createTemporaryDirectory("notepane-sync-a-"), null, environment);
  const second = await launchApp(createTemporaryDirectory("notepane-sync-b-"), null, environment);
  try {
    const pageA = await first.firstWindow();
    const pageB = await second.firstWindow();
    const syncState = (page) => page.evaluate(() => window.blocknoteSticky.sync.getStatus().then((status) => status.state));
    await expect.poll(() => syncState(pageA)).toBe("off");
    await expect.poll(() => syncState(pageB)).toBe("off");

    expect(await pageA.evaluate(() => window.blocknoteSticky.sync.connect())).toEqual({ ok: true });
    expect(await syncState(pageA)).toBe("synced");

    // The second instance joins with the Google sign-in alone; extra protection is off by default.
    const joined = await pageB.evaluate(() => window.blocknoteSticky.sync.connect());
    expect(joined.ok).toBe(true);
    expect(joined.needsCode).toBeUndefined();
    expect(await pageB.evaluate(() => window.blocknoteSticky.sync.getStatus().then((status) => status.protection))).toBe("account");

    const noteId = await pageA.evaluate(async () => {
      const note = await window.blocknoteSticky.createNote();
      await window.blocknoteSticky.saveContent({
        noteId: note.id,
        blocksJSON: JSON.stringify([{
          id: `${note.id}-synced`,
          type: "paragraph",
          props: {},
          content: [{ type: "text", text: "Written on the first instance", styles: {} }],
          children: [],
        }]),
        markdown: "Written on the first instance",
      });
      return note.id;
    });
    await pageA.evaluate(() => window.blocknoteSticky.sync.syncNow());
    await pageB.evaluate(() => window.blocknoteSticky.sync.syncNow());

    const arrived = await pageB.evaluate((id) => window.blocknoteSticky.getNote(id), noteId);
    expect(arrived?.title).toBe("Written on the first instance");
    await expect(pageB.getByText("Written on the first instance").first()).toBeAttached();
    expect(await syncState(pageA)).toBe("synced");
    expect(await syncState(pageB)).toBe("synced");
  } finally {
    await second.close();
    await first.close();
  }
});

// The tabs header remounts with every note switch; its sync check stays drawn instead of drawing
// itself in again each time.
test("switching notes does not draw the header's sync check in again", async () => {
  const app = await launchApp(createTemporaryDirectory("notepane-sync-switch-"), null, {
    NOTEPANE_TEST_FAKE_DRIVE: createTemporaryDirectory("notepane-fake-drive-"),
  });
  try {
    const page = await app.firstWindow();
    await expect.poll(() => page.evaluate(() => window.blocknoteSticky.sync.getStatus().then((status) => status.state))).toBe("off");
    await page.evaluate(() => window.blocknoteSticky.sync.connect());
    await page.evaluate(async () => {
      const write = (noteId, line) => window.blocknoteSticky.saveContent({
        noteId,
        blocksJSON: JSON.stringify([{ id: `${noteId}-line`, type: "paragraph", props: { backgroundColor: "default", textColor: "default", textAlignment: "left" }, content: [{ type: "text", text: line, styles: {} }], children: [] }]),
        markdown: line,
      });
      await write((await window.blocknoteSticky.listNotes())[0].id, "First note");
      await write((await window.blocknoteSticky.createNote()).id, "Second note");
    });
    await page.evaluate(() => window.blocknoteSticky.sync.syncNow());
    const pill = page.getByTestId("sync-status-pill");
    await expect(pill).toHaveAttribute("data-glyph", "done", { timeout: 15000 });
    const runningDraws = () => page.evaluate(() => [...document.querySelectorAll(
      "[data-testid=sync-status-pill] .sync-glyph-light",
    )].flatMap((element) => element.getAnimations()).filter((animation) => animation.playState === "running").length);
    await expect.poll(runningDraws).toBe(0);

    for (const name of ["Second note", "First note"]) {
      await page.getByRole("tab", { name }).click();
      // The editor, not the header title: Windows has no header (its pill sits in the sidebar).
      await expect(page.locator(".bn-editor")).toContainText(name);
      await expect(pill).toHaveAttribute("data-glyph", "done");
      expect(await runningDraws()).toBe(0);
    }
  } finally {
    await app.close();
  }
});

test("a note open on the second instance takes in an edit from the first without switching", async () => {
  const driveDirectory = createTemporaryDirectory("notepane-fake-drive-");
  const environment = { NOTEPANE_TEST_FAKE_DRIVE: driveDirectory };
  const first = await launchApp(createTemporaryDirectory("notepane-sync-a-"), null, environment);
  const second = await launchApp(createTemporaryDirectory("notepane-sync-b-"), null, environment);
  try {
    const pageA = await first.firstWindow();
    const pageB = await second.firstWindow();
    await expect.poll(() => pageA.evaluate(() => window.blocknoteSticky.sync.getStatus().then((status) => status.state))).toBe("off");
    await pageA.evaluate(() => window.blocknoteSticky.sync.connect());
    // Extra protection on: the second instance joins with the recovery code.
    const { code } = await pageA.evaluate(() => window.blocknoteSticky.sync.setProtection(true));
    expect(code).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){5}$/);
    expect(await pageB.evaluate(() => window.blocknoteSticky.sync.connect())).toEqual({ ok: true, needsCode: true });
    expect((await pageB.evaluate((recoveryCode) => window.blocknoteSticky.sync.enterRecoveryCode(recoveryCode), code)).ok).toBe(true);

    const write = (page, id, text) => page.evaluate(({ noteId, line }) => window.blocknoteSticky.saveContent({
      noteId,
      blocksJSON: JSON.stringify([{ id: `${noteId}-line`, type: "paragraph", props: { backgroundColor: "default", textColor: "default", textAlignment: "left" }, content: [{ type: "text", text: line, styles: {} }], children: [] }]),
      markdown: line,
    }), { noteId: id, line: text });
    const noteId = await pageA.evaluate(async () => (await window.blocknoteSticky.createNote()).id);
    await write(pageA, noteId, "Shared plan");
    await pageA.evaluate(() => window.blocknoteSticky.sync.syncNow());
    await pageB.evaluate(() => window.blocknoteSticky.sync.syncNow());

    await pageB.getByRole("tab", { name: "Shared plan" }).click();
    const lineB = pageB.locator(`.bn-block-outer[data-id="${noteId}-line"] .bn-inline-content`);
    await expect(lineB).toHaveText("Shared plan");

    await write(pageA, noteId, "Shared plan, edited on the first");
    // The edit goes up by itself a few seconds after it was saved, with no Sync now.
    await expect.poll(() => pageA.evaluate(() => window.blocknoteSticky.sync.getStatus().then((status) => `${status.state}/${status.pendingCount}`)), { timeout: 9000 }).toBe("synced/0");
    await pageB.evaluate(() => window.blocknoteSticky.sync.syncNow());
    await expect(lineB).toHaveText("Shared plan, edited on the first");
    // It lights up where it landed.
    await expect(pageB.locator(`.bn-block-outer[data-id="${noteId}-line"]`)).toHaveClass(/is-remote-change/);
  } finally {
    await second.close();
    await first.close();
  }
});

// What's new after an update (electron/whatsNew.cjs, src/ui/WhatsNewCard.jsx).
test("the first launch of a newer version shows its release notes once, without taking the focus", async () => {
  const version = JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8")).version;
  const userDataDirectory = createTemporaryDirectory("notepane-whats-new-");
  writeInitialNotes(userDataDirectory, [
    { id: "first-note", title: "First note", markdown: "Words", createdAt: 1, updatedAt: 1 },
  ]);
  fs.mkdirSync(path.join(userDataDirectory, "local"), { recursive: true });
  fs.writeFileSync(path.join(userDataDirectory, "local", "last-version.json"), JSON.stringify({ version: "0.0.1" }));
  const releases = JSON.stringify([
    { version, notes: "## Notes kept away from AI\n- A tab menu switch keeps a note away from AI.", url: null },
  ]);

  let electronApp = await launchApp(userDataDirectory, null, { BLOCKNOTE_STICKY_TEST_RELEASES: releases });
  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    await expectStartupCaretPlaced(page);
    const card = page.getByRole("dialog", { name: `Updated to NotePane ${version}` });
    await expect(card).toBeVisible();
    await expect(card).toContainText("Notes kept away from AI");
    await expect(card).toContainText("A tab menu switch keeps a note away from AI.");
    await expect.poll(() => page.evaluate(() => document.activeElement?.closest(".bn-editor") !== null)).toBe(true);
    await card.getByRole("button", { name: "Close what's new" }).click();
    await expect(card).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
  expect(JSON.parse(fs.readFileSync(path.join(userDataDirectory, "local", "last-version.json"), "utf8"))).toEqual({ version });

  electronApp = await launchApp(userDataDirectory, null, { BLOCKNOTE_STICKY_TEST_RELEASES: releases });
  try {
    const page = await electronApp.firstWindow();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    await expectStartupCaretPlaced(page);
    await page.waitForTimeout(500);
    await expect(page.locator(".whats-new")).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

// Connect your own AI (docs/ai.md) through the real main process: off at first, a local server
// (a stand-in for LM Studio on a loopback port) found at the address typed in Settings › AI, and
// one answer streamed back to the page piece by piece, with nothing secret written to ai.json.
test("Settings › AI finds a local server and streams its answer to the page", async () => {
  const http = await import("node:http");
  const requests = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      requests.push({ url: request.url, body: body ? JSON.parse(body) : null });
      if (request.url === "/v1/models") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "qwen3-8b" }] }));
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const piece of ["세 줄", " 요약"]) {
        response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
      }
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${server.address().port}/v1`;
  const userDataDirectory = createTemporaryDirectory("notepane-ai-");
  const app = await launchApp(userDataDirectory, null);
  try {
    const page = await app.firstWindow();
    await expect(page.locator(".bn-editor")).toBeVisible();
    const initial = await page.evaluate(() => window.blocknoteSticky.ai.getStatus());
    expect(initial.value.enabled).toBe(false);
    const refused = await page.evaluate(() => window.blocknoteSticky.ai.ask({ requestId: "r0", system: "s", user: "u" }, () => {}));
    expect(refused).toEqual({ ok: false, error: expect.objectContaining({ code: "ai_off" }) });

    const preferences = await openSettings(page);
    await preferences.getByRole("tab", { name: "AI" }).click();
    const lmStudio = preferences.locator('[data-setting-id="ai-lmstudio"]');
    const field = lmStudio.getByLabel("LM Studio address");
    await field.fill(address);
    await field.press("Enter");
    await expect(lmStudio).toContainText("Running · 1 model");
    await preferences.getByRole("switch", { name: "Use AI" }).click();
    const picker = preferences.getByRole("combobox", { name: "Model" });
    await picker.click();
    await page.getByRole("listbox", { name: "Models" }).getByRole("option", { name: "qwen3-8b" }).click();
    await expect(picker).toHaveValue("qwen3-8b · LM Studio");

    const answer = await page.evaluate(async () => {
      const events = [];
      const result = await window.blocknoteSticky.ai.ask(
        { requestId: "r1", system: "Summarize.", user: "A long note" },
        (event) => events.push(event),
      );
      return { result, events };
    });
    expect(answer.result).toEqual({ ok: true });
    expect(answer.events).toEqual([
      { type: "text", text: "세 줄" },
      { type: "text", text: " 요약" },
      { type: "done" },
    ]);
    const chat = requests.find((entry) => entry.url === "/v1/chat/completions");
    expect(chat.body.model).toBe("qwen3-8b");
    expect(chat.body.messages).toEqual([
      { role: "system", content: "Summarize." },
      { role: "user", content: "A long note" },
    ]);
    const stored = JSON.parse(fs.readFileSync(path.join(userDataDirectory, "local", "ai.json"), "utf8"));
    expect(stored).toMatchObject({ enabled: true, model: { provider: "lmstudio", model: "qwen3-8b" }, urls: { lmstudio: address } });
  } finally {
    await app.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

// The AI box in the real app (docs/ai.md, Commands): Mod+J, Summarize, the answer streamed from a
// stand-in local server, and Insert putting it under the note's title.
test("Mod+J summarizes the note with the picked model and inserts it on Insert", async () => {
  const http = await import("node:http");
  const server = http.createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      if (request.url === "/v1/models") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "qwen3-8b" }] }));
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const piece of ["- Book", " the venue\n", "- Call Mina"]) {
        response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
      }
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const app = await launchApp(createTemporaryDirectory("notepane-ai-box-"), null);
  try {
    const page = await app.firstWindow();
    await expect(page.locator(".bn-editor")).toBeVisible();
    await page.evaluate((url) => window.blocknoteSticky.ai.configure({
      enabled: true,
      model: { provider: "lmstudio", model: "qwen3-8b" },
      urls: { lmstudio: url },
    }), `http://127.0.0.1:${server.address().port}/v1`);
    const firstBlock = page.locator(".bn-editor .bn-block-content").first();
    await firstBlock.click();
    await page.keyboard.press(modifierShortcut("a"));
    await page.keyboard.type("Plan the launch. Book the venue and call Mina.");
    const box = page.getByRole("dialog", { name: /^AI/ });
    await expect(async () => {
      if (await box.count() === 0) {
        await page.keyboard.press(modifierShortcut("j"));
      }
      await expect(box).toBeVisible({ timeout: 1000 });
    }).toPass();
    await page.keyboard.press("1");
    await expect(box).toContainText("Call Mina");
    await box.getByRole("button", { name: /Insert/ }).click();
    await expect(box).toHaveCount(0);
    await expect(page.locator(".bn-editor .bn-block-content[data-content-type='bulletListItem']")).toHaveText(["Book the venue", "Call Mina"]);
  } finally {
    await app.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

// Organize notes' Apply and Undo through the real main process (electron/noteBatch.cjs): one batch
// creates a folder, moves notes into it, tags one and moves the open note to Trash; the window
// moves on to a note left; the undo the batch returned puts every note and folder back.
test("a batch of organize changes applies at once and its undo puts everything back", async () => {
  const app = await launchApp(createTemporaryDirectory("notepane-batch-"), null);
  try {
    const page = await app.firstWindow();
    await expect(page.locator(".bn-editor")).toBeVisible();
    const ids = await page.evaluate(async () => {
      const write = (noteId, text) => window.blocknoteSticky.saveContent({
        noteId,
        blocksJSON: JSON.stringify([{ id: `${noteId}-p`, type: "paragraph", props: { backgroundColor: "default", textColor: "default", textAlignment: "left" }, content: [{ type: "text", text, styles: {} }], children: [] }]),
        markdown: text,
      });
      const first = (await window.blocknoteSticky.listNotes())[0].id;
      await write(first, "Launch plan");
      const second = (await window.blocknoteSticky.createNote()).id;
      await write(second, "Standup Monday");
      const third = (await window.blocknoteSticky.createNote()).id;
      await write(third, "Retro notes");
      return { first, second, third };
    });
    const snapshot = () => page.evaluate(async () => ({
      notes: (await window.blocknoteSticky.listNotes()).map((note) => [note.id, note.folderId ?? null, note.tags ?? []]),
      trash: (await window.blocknoteSticky.listTrash()).map((note) => note.id),
      folders: (await window.blocknoteSticky.listFolders()).map((folder) => folder.name),
    }));
    const before = await snapshot();
    const openId = await page.evaluate(() => window.blocknoteSticky.getCurrentNoteId());
    const result = await page.evaluate((ops) => window.blocknoteSticky.applyNoteBatch(ops), [
      { type: "createFolder", ref: "new-0", name: "Meetings" },
      { type: "move", noteId: ids.second, folderId: "new-0" },
      { type: "move", noteId: ids.third, folderId: "new-0" },
      { type: "tags", noteId: ids.first, tags: ["launch"] },
      { type: "trash", noteId: openId },
    ]);
    const after = await snapshot();
    expect(after.folders).toEqual(["Meetings"]);
    expect(after.trash).toEqual([openId]);
    expect(after.notes.filter(([, folderId]) => folderId).map(([id]) => id).sort()).toEqual([ids.second, ids.third].filter((id) => id !== openId).sort());
    await expect.poll(() => page.evaluate(() => window.blocknoteSticky.getCurrentNoteId())).not.toBe(openId);

    await page.evaluate((undo) => window.blocknoteSticky.applyNoteBatch(undo), result.undo);
    const restored = await snapshot();
    expect(restored.folders).toEqual(before.folders);
    expect(restored.trash).toEqual(before.trash);
    expect([...restored.notes].sort()).toEqual([...before.notes].sort());
  } finally {
    await app.close();
  }
});

test("an AI chat rewrite of the open note shows in its editor, and its undo brings the old text back", async () => {
  const app = await launchApp(createTemporaryDirectory("notepane-chat-"), null);
  try {
    const page = await app.firstWindow();
    const editor = page.locator(".bn-editor");
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.type("Old meeting text");
    const openId = await page.evaluate(() => window.blocknoteSticky.getCurrentNoteId());
    await expect.poll(async () => (await page.evaluate((id) => window.blocknoteSticky.getNote(id), openId)).blocksJSON).toContain("Old meeting text");

    const blocksJSON = JSON.stringify([{ id: "chat-p", type: "paragraph", props: { backgroundColor: "default", textColor: "default", textAlignment: "left" }, content: [{ type: "text", text: "New meeting text", styles: {} }], children: [] }]);
    const result = await page.evaluate((ops) => window.blocknoteSticky.applyNoteBatch(ops), [
      { type: "rewrite", noteId: openId, blocksJSON, markdown: "New meeting text" },
    ]);
    await expect(editor).toContainText("New meeting text");
    await expect(editor).not.toContainText("Old meeting text");

    await page.evaluate((undo) => window.blocknoteSticky.applyNoteBatch(undo), result.undo);
    await expect(editor).toContainText("Old meeting text");
    await expect(editor).not.toContainText("New meeting text");

    // Mod+L reaches the window (no menu takes it) and opens the chat, which says AI is off.
    await editor.click();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+l" : "Control+l");
    const chat = page.getByRole("complementary", { name: "AI chat" });
    await expect(chat.getByRole("alert")).toContainText("AI is off.");
  } finally {
    await app.close();
  }
});
