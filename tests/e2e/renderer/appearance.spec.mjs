import { expect, test } from "@playwright/test";
import fs from "node:fs";
import {
  clickLastEmptyParagraph,
  createBlankSession,
  expectActiveTabColor,
  expectAdaptiveTooltipPlacement,
  expectFloatingTypographyMenu,
  expectFooterIconsShareOneTone,
  expectStickyPlaceholderReadable,
  expectStickyTableChromeReadable,
  expectSystemSymbolIcons,
  getActionIconColors,
  getEditorScaleMetrics,
  getHeaderHeight,
  getStickyContrastSnapshot,
  getStickyHeaderActionChrome,
  getTabCssValue,
  loadTemplatePreview,
  modifierShortcut,
  openStickyActionBar,
  resolveColorToken,
  selectAppTheme,
} from "../support/renderer-helpers.mjs";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
});

test("keeps sticky chrome outside the editable BlockNote surface", async ({ page }) => {
  await expect(page.getByTestId("session-sidebar")).toBeVisible();
  await expect(page.getByRole("tablist", { name: "Note sessions" })).toBeVisible();
  await expect(page.getByLabel("Session name")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Theme" })).toHaveCount(0);
  await expect(page.getByTestId("session-sidebar-footer")).toBeVisible();
  await expect(page.getByTestId("session-sidebar-footer").getByRole("button", { name: "Export" }))
    .toBeVisible();
  await expect(page.getByTestId("session-sidebar-footer").getByRole("button", { name: "Preferences" }))
    .toBeVisible();
  // Trash lives in Preferences, so the footer no longer has its own button.
  await expect(page.getByTestId("session-sidebar-footer").getByRole("button", { name: "Trash" }))
    .toHaveCount(0);
  await expect(page.getByTestId("session-sidebar-footer").locator(".notepane-icon-export"))
    .toHaveClass(/lucide-file-down/);
  await expect(page.getByTestId("session-sidebar-footer").locator(".notepane-icon-settings"))
    .toHaveClass(/lucide-cog/);
  // The remaining buttons fill the row, with no empty column left where Trash was.
  const footerRow = await page.locator(".session-sidebar-footer-row").evaluate((row) => {
    const rowBox = row.getBoundingClientRect();
    const buttons = [...row.querySelectorAll(":scope > button")];
    return {
      count: buttons.length,
      rightGap: Math.round(rowBox.right - buttons.at(-1).getBoundingClientRect().right),
    };
  });
  expect(footerRow).toEqual({ count: 5, rightGap: 0 });
  await page.getByTestId("session-sidebar-footer")
    .getByRole("button", { name: "Preferences" })
    .click();
  const trashPreferencesPanel = page.getByRole("dialog", { name: "Preferences window" });
  await trashPreferencesPanel.getByRole("tab", { name: "Trash" }).click();
  await expect(trashPreferencesPanel).toBeVisible();
  await expect(trashPreferencesPanel.getByRole("tab", { name: "Trash" }))
    .toHaveAttribute("aria-selected", "true");
  await expect(trashPreferencesPanel.getByText("Trash is empty.")).toBeVisible();
  await trashPreferencesPanel.getByRole("button", { name: "Close preferences" }).click();
  await expect(trashPreferencesPanel).toHaveCount(0);
  await expect(page.getByTestId("session-sidebar-footer").getByRole("button", { name: "Switch to Sticky windows mode" }))
    .toBeVisible();
  await expect(page.getByRole("slider", { name: "Theme color" })).toHaveCount(0);
  await expect(page.getByLabel("Background transparency")).toHaveCount(0);
  await expect(page.getByRole("slider", { name: "Color opacity" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Export" })).toBeVisible();
  await expect(page.locator("[aria-label='NotePane wordmark']")).toBeVisible();
  await expect(page.getByTestId("session-sidebar").locator("[aria-label='NotePane wordmark']"))
    .toBeVisible();
  await expect(page.getByTestId("session-sidebar").getByRole("button", { name: "Hide sidebar" }))
    .toBeVisible();
  await expect(
    page.locator(
      ".sticky-header input[aria-label='Session name'], .sticky-header input[aria-label='Note title']",
    ),
  ).toHaveCount(0);
  await expect(page.locator(".session-settings")).toHaveCount(0);
  await expect(page.locator(".color-panel")).toHaveCount(0);
  await expect(page.getByText("BlockNote Sticky")).toHaveCount(0);
  await expect(page.locator(".sticky-grip")).toHaveCount(0);

  await clickLastEmptyParagraph(page);
  await expect(page.getByRole("button", { name: "Export" })).toBeVisible();

  const dragRegions = await page.evaluate(() => {
    const header = document.querySelector("[data-testid='sticky-header']");
    const editorSurface = document.querySelector("[data-testid='sticky-editor-surface']");
    const sidebar = document.querySelector("[data-testid='session-sidebar']");
    const sidebarTopbar = document.querySelector(".session-sidebar-topbar");
    const sidebarFooter = document.querySelector(".session-sidebar-footer");
    const stickyBody = document.querySelector(".sticky-body");
    const toggle = document.querySelector(".sidebar-toggle");
    const actions = document.querySelector(".sticky-header-actions");
    const topbarRect = sidebarTopbar.getBoundingClientRect();
    const toggleRect = toggle.getBoundingClientRect();
    return {
      header: getComputedStyle(header).getPropertyValue("-webkit-app-region"),
      editorSurface: getComputedStyle(editorSurface).getPropertyValue("-webkit-app-region"),
      sidebar: getComputedStyle(sidebar).getPropertyValue("-webkit-app-region"),
      sidebarTopbar: getComputedStyle(sidebarTopbar).getPropertyValue("-webkit-app-region"),
      sidebarFooter: getComputedStyle(sidebarFooter).getPropertyValue("-webkit-app-region"),
      sidebarAnimationName: getComputedStyle(sidebar).animationName,
      stickyBodyAnimationName: getComputedStyle(stickyBody).animationName,
      toggle: getComputedStyle(toggle).getPropertyValue("-webkit-app-region"),
      toggleBackground: getComputedStyle(toggle).backgroundColor,
      toggleBorderStyle: getComputedStyle(toggle).borderStyle,
      toggleBoxShadow: getComputedStyle(toggle).boxShadow,
      toggleCenterDelta: Math.abs(
        (toggleRect.top + toggleRect.height / 2) -
          (topbarRect.top + topbarRect.height / 2),
      ),
      actions: getComputedStyle(actions).getPropertyValue("-webkit-app-region"),
      editorScrollbarColor: getComputedStyle(editorSurface)
        .getPropertyValue("scrollbar-color"),
      editorScrollbarWidth: getComputedStyle(editorSurface)
        .getPropertyValue("scrollbar-width"),
      editorScrollbarTrackVar: getComputedStyle(editorSurface)
        .getPropertyValue("--sticky-scrollbar-track"),
      editorScrollbarThumbVar: getComputedStyle(editorSurface)
        .getPropertyValue("--sticky-scrollbar-thumb"),
      editorScrollbarThumb: getComputedStyle(
        editorSurface,
        "::-webkit-scrollbar-thumb",
      ).backgroundColor,
      sidebarScrollbarThumb: getComputedStyle(
        sidebar.querySelector(".session-sidebar-content"),
        "::-webkit-scrollbar-thumb",
      ).backgroundColor,
    };
  });

  expect(dragRegions.header).toBe("drag");
  expect(dragRegions.editorSurface).toBe("no-drag");
  expect(dragRegions.sidebar).toBe("no-drag");
  expect(dragRegions.sidebarTopbar).toBe("no-drag");
  expect(dragRegions.sidebarFooter).toBe("no-drag");
  expect(dragRegions.sidebarAnimationName).toBe("none");
  expect(dragRegions.stickyBodyAnimationName).toBe("none");
  expect(dragRegions.toggle).toBe("no-drag");
  expect(dragRegions.toggleBackground).not.toBe("rgba(0, 0, 0, 0)");
  expect(dragRegions.toggleBorderStyle).toBe("solid");
  expect(dragRegions.toggleBoxShadow).not.toBe("none");
  expect(dragRegions.toggleCenterDelta).toBeLessThanOrEqual(1);
  expect(dragRegions.actions).toBe("no-drag");
  expect(dragRegions.editorScrollbarColor).toBe("rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)");
  expect(dragRegions.editorScrollbarWidth).toBe("none");
  expect(dragRegions.editorScrollbarTrackVar).toContain("color-mix");
  expect(dragRegions.editorScrollbarThumbVar).toContain("color-mix");
  expect(dragRegions.editorScrollbarThumb).toBe("rgba(0, 0, 0, 0)");
  expect(dragRegions.sidebarScrollbarThumb).not.toBe("rgb(255, 255, 255)");
});

test("tints a sidebar footer icon with the accent only under the pointer", async ({ page }) => {
  const footer = page.getByTestId("session-sidebar-footer");
  const exportIcon = footer.locator(".export-icon-button .notepane-action-icon");
  const readColor = () => exportIcon.evaluate((icon) => getComputedStyle(icon).color);
  const muted = await resolveColorToken(page, "--icon-chrome-color");
  const accent = await resolveColorToken(page, "--icon-chrome-accent-color");
  expect(accent).not.toBe(muted);

  await expect.poll(readColor).toBe(muted);
  await footer.getByRole("button", { name: "Export" }).hover();
  await expect.poll(readColor).toBe(accent);
  await expect(page.locator(".adaptive-tooltip")).toContainText("Export");
  await page.mouse.move(600, 300);
  await expect.poll(readColor).toBe(muted);
});

test("keeps light/dark mode global across sidebar sessions", async ({ page }) => {
  await clickLastEmptyParagraph(page);
  await expect(page.locator(".brand-wordmark-image-light")).toBeVisible();
  await expect(page.locator(".brand-wordmark-image-dark")).toBeHidden();
  const lightIconColors = await getActionIconColors(page);
  expectFooterIconsShareOneTone(lightIconColors);
  await expectSystemSymbolIcons(page);

  await selectAppTheme(page, "notepane-dark");
  await expect(page.getByTestId("sticky-shell")).toHaveAttribute("data-theme-mode", "dark");
  await expect(page.locator(".brand-wordmark-image-light")).toBeHidden();
  await expect(page.locator(".brand-wordmark-image-dark")).toBeVisible();
  await clickLastEmptyParagraph(page);
  await expect.poll(async () => {
    const darkIconColors = await getActionIconColors(page);
    return {
      changed: Object.keys(lightIconColors).every(
        (key) => darkIconColors[key] !== lightIconColors[key],
      ),
      distinct: new Set(Object.values(darkIconColors)).size,
    };
  }).toEqual({
    changed: true,
    // The footer's one chrome tone and the sidebar toggle's own tone.
    distinct: 2,
  });
  const darkIconColors = await getActionIconColors(page);
  expectFooterIconsShareOneTone(darkIconColors);
  expect(darkIconColors.layout).not.toBe(lightIconColors.layout);
  expect(darkIconColors.sidebar).not.toBe(lightIconColors.sidebar);
  expect(darkIconColors.export).not.toBe(lightIconColors.export);
  await expect.poll(async () => {
    return await page.evaluate(() => ({
      rootThemeId: document.documentElement.dataset.themeId,
      rootHasDarkScheme: document.documentElement.dataset.themeScheme === "dark",
      bodyPanelBackground: getComputedStyle(document.body)
        .getPropertyValue("--sticky-panel-bg")
        .trim(),
      blockNoteColorSchemes: [...document.querySelectorAll(".bn-root")]
        .map((element) => element.getAttribute("data-color-scheme")),
    }));
  }).toMatchObject({
    rootThemeId: "notepane-dark",
    rootHasDarkScheme: true,
    bodyPanelBackground: "#242424",
    blockNoteColorSchemes: expect.arrayContaining(["dark"]),
  });

  await createBlankSession(page);
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.getByRole("tab").nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("sticky-shell")).toHaveAttribute("data-theme-mode", "dark");

  await page.getByRole("tab").first().click();
  await expect(page.getByRole("tab").first()).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("sticky-shell")).toHaveAttribute("data-theme-mode", "dark");

  await selectAppTheme(page, "notepane-light");
  await expect(page.getByTestId("sticky-shell")).toHaveAttribute("data-theme-mode", "light");
  await expect(page.locator(".brand-wordmark-image-light")).toBeVisible();
  await expect(page.locator(".brand-wordmark-image-dark")).toBeHidden();
  await expect.poll(async () => {
    return await page.evaluate(() => ({
      rootThemeId: document.documentElement.dataset.themeId,
      rootHasLightScheme: document.documentElement.dataset.themeScheme === "light",
      bodyPanelBackground: getComputedStyle(document.body)
        .getPropertyValue("--sticky-panel-bg")
        .trim(),
      blockNoteColorSchemes: [...document.querySelectorAll(".bn-root")]
        .map((element) => element.getAttribute("data-color-scheme")),
    }));
  }).toMatchObject({
    rootThemeId: "notepane-light",
    rootHasLightScheme: true,
    bodyPanelBackground: "#f5f5f2",
    blockNoteColorSchemes: expect.arrayContaining(["light"]),
  });
});

test("zooms the app with shortcuts and shows the zoom on a gauge", async ({ page }) => {
  const before = await getEditorScaleMetrics(page);
  const gauge = page.getByRole("meter", { name: "Zoom" });
  // Where the thumb's centre sits along the track, in percent.
  const readThumbPosition = () => gauge.evaluate((track) => {
    const trackBox = track.getBoundingClientRect();
    const thumbBox = track.querySelector(".app-zoom-gauge-thumb").getBoundingClientRect();
    return Math.round(((thumbBox.left + thumbBox.width / 2 - trackBox.left) / trackBox.width) * 100);
  });

  await page.keyboard.press(modifierShortcut("+"));
  await expect(gauge).toHaveAttribute("aria-valuetext", "110%");
  await expect(gauge).toHaveAttribute("aria-valuemin", "50");
  await expect(gauge).toHaveAttribute("aria-valuemax", "200");
  await expect(page.locator(".app-zoom-gauge")).toContainText("110%");
  await expect.poll(readThumbPosition).toBe(60);
  // Zoom replaces the old font-size shortcut and leaves the editor font size alone.
  expect((await getEditorScaleMetrics(page)).editorFontSize).toBe(before.editorFontSize);
  await expect(gauge).toHaveCount(0, { timeout: 3000 });

  // The zoom belongs to the app, so another tab continues from it.
  await createBlankSession(page);
  await expect(page.getByRole("tab")).toHaveCount(2);
  await page.keyboard.press(modifierShortcut("+"));
  await expect(gauge).toHaveAttribute("aria-valuetext", "125%");

  // Pressing past the smallest step keeps it there, and the gauge still answers.
  for (let press = 0; press < 8; press += 1) {
    await page.keyboard.press(modifierShortcut("-"));
  }
  await expect(gauge).toHaveAttribute("aria-valuetext", "50%");
  await expect.poll(readThumbPosition).toBe(0);

  await page.keyboard.press(modifierShortcut("0"));
  await expect(gauge).toHaveAttribute("aria-valuetext", "100%");
  await expect.poll(readThumbPosition).toBe(50);

  // Zoom belongs to the app, so it also works while typing in a text field.
  await page.keyboard.press(modifierShortcut("F"));
  const findInput = page
    .getByRole("search", { name: "Find in note" })
    .getByRole("textbox", { name: "Find in note" });
  await expect(findInput).toBeFocused();
  await page.keyboard.press(modifierShortcut("+"));
  await expect(gauge).toHaveAttribute("aria-valuetext", "110%");
  await expect(findInput).toHaveValue("");
  await expect(findInput).toBeFocused();
});

test("springs the zoom gauge in and glides its thumb between steps unless the system asks for reduced motion", async ({ page }) => {
  const readGaugeMotion = () => page.evaluate(() => {
    const thumb = document.querySelector(".app-zoom-gauge-thumb");
    const thumbStyle = getComputedStyle(thumb);
    return {
      gaugeAnimation: getComputedStyle(document.querySelector(".app-zoom-gauge")).animationName,
      thumbTransition: `${thumbStyle.transitionProperty} ${thumbStyle.transitionDuration}`,
    };
  });
  await page.keyboard.press(modifierShortcut("+"));
  await expect(page.getByRole("meter", { name: "Zoom" })).toHaveAttribute("aria-valuetext", "110%");
  expect(await readGaugeMotion()).toEqual({
    gaugeAnimation: "notepaneGaugeIn",
    thumbTransition: "translate 0.26s",
  });

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.keyboard.press(modifierShortcut("+"));
  await expect(page.getByRole("meter", { name: "Zoom" })).toHaveAttribute("aria-valuetext", "125%");
  expect(await readGaugeMotion()).toEqual({
    gaugeAnimation: "none",
    thumbTransition: "none 0s",
  });
});

test("presses buttons in and eases menu item hovers unless the system asks for reduced motion", async ({ page }) => {
  const preferencesButton = page.getByTestId("session-sidebar-footer").getByRole("button", { name: "Preferences" });
  const readScale = () => preferencesButton.evaluate((element) => getComputedStyle(element).scale);
  const pressAndRelease = async (expectedWhilePressed) => {
    await preferencesButton.hover();
    await page.mouse.down();
    await expect.poll(readScale).toBe(expectedWhilePressed);
    // Released away from the button, so it is not clicked.
    await page.mouse.move(600, 300);
    await page.mouse.up();
    await expect.poll(readScale).toMatch(/^(none|1)$/);
  };
  await pressAndRelease("0.96");

  await page.getByTestId("session-sidebar-footer").getByRole("button", { name: "Export" }).click();
  const exportItem = page.getByRole("menu", { name: "Export format" }).getByRole("menuitem").first();
  const readHoverTransition = () => exportItem.evaluate((element) => {
    const style = getComputedStyle(element);
    return `${style.transitionProperty} ${style.transitionDuration}`;
  });
  expect(await readHoverTransition()).toBe("background-color 0.12s");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "Export format" })).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await pressAndRelease("none");
  await page.getByTestId("session-sidebar-footer").getByRole("button", { name: "Export" }).click();
  expect(await readHoverTransition()).toBe("none 0s");
});

test("keeps the zoom gauge at the top of the editor after the note scrolls", async ({ page }) => {
  await clickLastEmptyParagraph(page);
  // Only a long note matters here, so the lines go in whole rather than key by key, which takes
  // most of a loaded runner's 30 seconds.
  for (let index = 0; index < 60; index += 1) {
    await page.keyboard.insertText(`Line ${index}`);
    await page.keyboard.press("Enter");
  }
  const surface = page.getByTestId("sticky-editor-surface");
  await surface.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect.poll(() => surface.evaluate((element) => element.scrollTop)).toBeGreaterThan(400);

  await page.keyboard.press(modifierShortcut("+"));

  const gauge = page.locator(".app-zoom-gauge");
  await expect(gauge).toContainText("110%");
  const [surfaceBox, gaugeBox] = await Promise.all([surface.boundingBox(), gauge.boundingBox()]);
  expect(gaugeBox.y).toBeGreaterThanOrEqual(surfaceBox.y);
  expect(gaugeBox.y + gaugeBox.height).toBeLessThanOrEqual(surfaceBox.y + 80);
  // Centred over the editor surface.
  expect(Math.abs(gaugeBox.x + gaugeBox.width / 2 - (surfaceBox.x + surfaceBox.width / 2)))
    .toBeLessThanOrEqual(2);
});

test("leaves the zoom gauge and the empty-line hint out of an export", async ({ page }) => {
  await clickLastEmptyParagraph(page);
  await page.keyboard.press(modifierShortcut("+"));
  await expect(page.locator(".app-zoom-gauge")).toBeVisible();
  const readExportView = () => page.evaluate(() => {
    const hintBlock = document.querySelector(".bn-block-content[data-is-empty-and-focused]");
    return {
      gaugeShown: Boolean(document.querySelector(".app-zoom-gauge")?.checkVisibility()),
      hint: hintBlock ? getComputedStyle(hintBlock, "::after").content : null,
    };
  });
  expect((await readExportView()).hint).toContain("type");

  await page.evaluate(() => document.body.classList.add("is-exporting"));
  expect(await readExportView()).toEqual({ gaugeShown: false, hint: "none" });
  await page.evaluate(() => document.body.classList.remove("is-exporting"));
});

test("keeps keys pressed in Settings away from the note behind and returns focus on close", async ({ page }) => {
  await clickLastEmptyParagraph(page);
  await page.keyboard.type("Keep me");
  const editor = page.locator(".sticky-body .bn-editor");
  const before = await editor.innerText();

  await page.keyboard.press(modifierShortcut(","));
  const preferencesPanel = page.getByRole("dialog", { name: "Preferences window" });
  await expect(preferencesPanel).toBeVisible();
  await expect.poll(() => preferencesPanel.evaluate((panel) => panel.contains(document.activeElement)))
    .toBe(true);
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  expect(await editor.innerText()).toBe(before);

  await page.keyboard.press("Escape");
  await expect(preferencesPanel).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest(".bn-editor"))))
    .toBe(true);
});

test("changes editor typography globally from preferences", async ({ page }) => {
  const before = await getEditorScaleMetrics(page);

  await page.keyboard.press(modifierShortcut(","));
  const preferencesPanel = page.getByRole("dialog", { name: "Preferences window" });
  await expect(preferencesPanel).toBeVisible();
  await preferencesPanel.getByRole("tab", { name: "Appearance" }).click();
  const appThemeLabelGap = await preferencesPanel
    .locator(".settings-row")
    .first()
    .evaluate((row) => {
      const title = row.querySelector(".settings-row-title");
      const description = row.querySelector(".settings-row-description");
      const titleRect = title.getBoundingClientRect();
      const descriptionRect = description.getBoundingClientRect();
      return Math.round(descriptionRect.top - titleRect.bottom);
    });
  expect(appThemeLabelGap).toBeGreaterThanOrEqual(2);
  // The backup has its own page under Data.
  await expect(preferencesPanel.getByText("Export a backup")).toHaveCount(0);
  await preferencesPanel.getByRole("tab", { name: "Backup" }).click();
  await expect(preferencesPanel.getByText("Export a backup")).toBeVisible();
  const exportBackupButton = preferencesPanel.getByRole("button", {
    name: "Export backup",
  });
  const importBackupButton = preferencesPanel.getByRole("button", {
    name: "Import backup",
  });
  await expect(exportBackupButton).toBeVisible();
  await expect(importBackupButton).toBeVisible();
  await exportBackupButton.click();
  await expect(page.locator(".sticky-toast-error"))
    .toHaveText("Data backup is available in the desktop app.");
  await importBackupButton.click();
  await expect(page.locator(".sticky-toast-error"))
    .toHaveText("Data restore is available in the desktop app.");
  // The app's own font sits on Appearance, under Interface.
  await preferencesPanel.getByRole("tab", { name: "Appearance" }).click();
  await expect(preferencesPanel.getByRole("tab", { name: "Appearance" }))
    .toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#preferences-theme .preferences-section-title"))
    .toHaveText("Appearance");
  const appFontRow = preferencesPanel.locator(".app-font-family-setting");
  await expect(appFontRow.getByText("Font", { exact: true })).toBeVisible();
  await expect(appFontRow.getByLabel("App font family")).toHaveValue("System");
  await appFontRow.getByLabel("App font family").fill("avenir");
  await expect(page.getByRole("listbox", { name: "App font family options" }))
    .toBeVisible();
  await expectFloatingTypographyMenu(page, "App font family options", {
    maxWidth: 238,
  });
  await page.getByRole("option", { name: "Avenir" }).click();
  // The note's font sits on Editor, with the rest of its text.
  await preferencesPanel.getByRole("tab", { name: "Editor" }).click();
  await expect(page.locator("#preferences-editor .preferences-section-title"))
    .toHaveText("Editor");
  const fontFamilyRow = preferencesPanel.locator(".editor-font-family-setting");
  await expect(fontFamilyRow.getByText("Font", { exact: true })).toBeVisible();
  await expect(fontFamilyRow.getByLabel("Editor font family")).toHaveValue("System");

  await fontFamilyRow.getByLabel("Editor font family").fill("gar");
  await expect(page.getByRole("listbox", { name: "Font family options" }))
    .toBeVisible();
  await expectFloatingTypographyMenu(page, "Font family options", {
    maxWidth: 238,
  });
  await expect(page.getByRole("option", { name: "Garamond" })).toBeVisible();
  await page.getByRole("option", { name: "Garamond" }).click();
  await page.getByRole("button", { name: "Close preferences" }).click();

  await expect.poll(() => getEditorScaleMetrics(page)).toMatchObject({
    appFontFamily: expect.stringContaining("Avenir"),
    sidebarFontFamily: expect.stringContaining("Avenir"),
    editorFontFamily: expect.stringContaining("Garamond"),
    editorFontSize: before.editorFontSize,
    shellFontSize: before.shellFontSize,
    headerHeight: before.headerHeight,
    sidebarWidth: before.sidebarWidth,
  });

  await createBlankSession(page);
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.getByRole("tab").nth(1)).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => getEditorScaleMetrics(page)).toMatchObject({
    appFontFamily: expect.stringContaining("Avenir"),
    sidebarFontFamily: expect.stringContaining("Avenir"),
    editorFontFamily: expect.stringContaining("Garamond"),
    editorFontSize: before.editorFontSize,
    shellFontSize: before.shellFontSize,
    headerHeight: before.headerHeight,
    sidebarWidth: before.sidebarWidth,
  });

  await page.getByRole("tab").first().click();
  await expect(page.getByRole("tab").first()).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => getEditorScaleMetrics(page)).toMatchObject({
    appFontFamily: expect.stringContaining("Avenir"),
    editorFontFamily: expect.stringContaining("Garamond"),
  });
});

test("supports light/dark mode and readable sidebar tab background customization", async ({ page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate(() => {
    window.EyeDropper = class {
      async open() {
        return { sRGBHex: "#00ff31" };
      }
    };
  });

  await selectAppTheme(page, "notepane-dark");
  await expect(page.getByTestId("sticky-shell")).toHaveAttribute("data-theme-mode", "dark");
  await expect.poll(async () => {
    return await page.evaluate(() => {
      const shell = document.querySelector("[data-testid='sticky-shell']");
      const editor = document.querySelector(".bn-editor");
      const activeTab = document.querySelector(".session-tab-row.active");
      const tabBackground = getComputedStyle(activeTab).backgroundColor;
      const tabAlpha = Number((tabBackground.match(/[/,]\s*([\d.]+)\)$/) ?? [0, 1])[1]);
      return {
        shellBackground: getComputedStyle(shell).backgroundColor,
        editorText: getComputedStyle(editor).color,
        // A note without a colour of its own has a plain tab: no pastel, only a faint tint.
        activeTabPlain: activeTab.classList.contains("is-plain") && tabAlpha <= 0.1,
      };
    });
  }).toMatchObject({
    shellBackground: "rgb(25, 25, 25)",
    editorText: "rgb(241, 241, 239)",
    activeTabPlain: true,
  });

  await selectAppTheme(page, "notepane-light");
  await expect(page.getByTestId("sticky-shell")).toHaveAttribute("data-theme-mode", "light");

  await page.keyboard.press(modifierShortcut(","));
  const preferencesPanel = page.getByRole("dialog", { name: "Preferences window" });
  await expect(preferencesPanel).toBeVisible();
  await expect(preferencesPanel.getByRole("tablist", { name: "Preferences pages" }))
    .toBeVisible();
  await expect(preferencesPanel.getByRole("tab", { name: "General" }))
    .toHaveAttribute("aria-selected", "true");
  await preferencesPanel.getByRole("tab", { name: "Appearance" }).click();
  await expect(preferencesPanel.getByRole("radiogroup", { name: "App theme" })).toBeVisible();
  await expect(preferencesPanel.getByRole("list", { name: "Keyboard shortcuts" })).toHaveCount(0);
  await expect(preferencesPanel.getByLabel("Editor font family")).toHaveCount(0);
  await preferencesPanel.getByRole("tab", { name: "Editor" }).click();
  await expect(preferencesPanel.getByLabel("Editor font family")).toBeVisible();
  await expect(preferencesPanel.getByRole("switch", { name: "Show table of contents" }))
    .toBeVisible();
  await expect(preferencesPanel.getByRole("radiogroup", { name: "App theme" })).toHaveCount(0);
  await preferencesPanel.getByRole("tab", { name: "Keyboard" }).click();
  await expect(preferencesPanel.getByRole("list", { name: "Keyboard shortcuts" })).toBeVisible();
  await expect(preferencesPanel.getByLabel("Editor font family")).toHaveCount(0);
  await preferencesPanel.getByRole("tab", { name: "Trash" }).click();
  await expect(preferencesPanel.getByText("Trash is empty.")).toBeVisible();
  await expect(preferencesPanel.getByRole("list", { name: "Keyboard shortcuts" })).toHaveCount(0);
  await expect(preferencesPanel.getByRole("tabpanel").getByText("Appearance")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Color wheel mode" })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Tab color target" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Tab background" })).toHaveCount(0);
  await expect(page.getByRole("slider", { name: "Tab background color" })).toHaveCount(0);
  await expect(page.getByRole("slider", { name: "Session tab color" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Eyedropper" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(preferencesPanel).toHaveCount(0);

  await page.locator(".session-tab-row").first().click({ button: "right" });
  const sessionMenu = page.getByRole("menu", { name: /Session options/ });
  await expect(sessionMenu).toBeVisible();
  await expect(sessionMenu.getByRole("menuitem", { name: "Color…" })).toBeVisible();
  await expect(sessionMenu.getByRole("menuitem", { name: "Reset color" })).toHaveCount(0);
  await sessionMenu.getByRole("menuitem", { name: "Color…" }).click();

  const sessionColorPanel = page.getByRole("dialog", { name: "Session color panel" });
  await expect(sessionColorPanel).toBeVisible();
  await page.setViewportSize({ width: 640, height: 360 });
  await expect.poll(async () =>
    await page.evaluate(() => {
      const panel = document.querySelector(".color-panel");
      const body = panel?.querySelector(".preferences-panel-body");
      const rect = panel?.getBoundingClientRect();

      return {
        bodyCanScroll: body ? body.scrollHeight > body.clientHeight : false,
        bodyOverflowY: body ? getComputedStyle(body).overflowY : "",
        bottomInsideViewport: rect ? rect.bottom <= window.innerHeight : false,
      };
    }),
  ).toMatchObject({
    bodyCanScroll: true,
    bodyOverflowY: "auto",
    bottomInsideViewport: true,
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(page.getByRole("slider", { name: "Session tab color" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Eyedropper" })).toBeEnabled();
  await expect(page.getByRole("slider", { name: "Color brightness" })).toBeVisible();
  await expect(page.getByLabel("HEX session tab color value")).toHaveValue("fff2b8");
  const opacitySlider = page.getByRole("slider", { name: "Color opacity" });
  await expect(opacitySlider).toBeVisible();
  await expect(opacitySlider).toHaveValue("1");

  const editorSurfaceBox = await page.getByTestId("sticky-editor-surface").boundingBox();
  await page.mouse.move(editorSurfaceBox.x + 24, editorSurfaceBox.y + 24);
  // Opening the colour panel paints nothing: the tab stays plain until a colour is picked.
  await expect(page.locator(".session-tab-row").first()).toHaveClass(/\bis-plain\b/);
  const initialActiveBackground = await getTabCssValue(page, 0, "backgroundColor");
  await page.getByRole("button", { name: "Eyedropper" }).click();
  await expect(page.getByLabel("HEX session tab color value")).toHaveValue(/^00ff31$/);
  await expectActiveTabColor(page, "backgroundColor", "rgb(0, 255, 49)");
  await expectActiveTabColor(page, "color", "rgb(31, 31, 31)");
  await opacitySlider.evaluate((input) => {
    input.value = "0.42";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(opacitySlider).toHaveValue("0.42");
  await expectActiveTabColor(page, "backgroundColor", "rgba(0, 255, 49, 0.42)");
  await expectActiveTabColor(page, "color", "rgb(31, 31, 31)");
  await expect(page.getByLabel("HSL session tab color value"))
    .toHaveValue(/\/ 42%\)$/);
  await expect(page.getByLabel("RGB session tab color value"))
    .toHaveValue(/\/ 42%\)$/);
  await expect(page.getByLabel("LCH session tab color value"))
    .toHaveValue(/\/ 42%\)$/);

  const copiedRgbValue = await page.getByLabel("RGB session tab color value").inputValue();
  await page.getByRole("button", { name: "Copy RGB" }).click();
  await expect.poll(async () =>
    await page.evaluate(() => navigator.clipboard.readText()),
  ).toBe(copiedRgbValue);
  await opacitySlider.evaluate((input) => {
    input.value = "1";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expectActiveTabColor(page, "backgroundColor", "rgb(0, 255, 49)");
  await page.mouse.move(editorSurfaceBox.x + 24, editorSurfaceBox.y + 24);
  expect(await getTabCssValue(page, 0, "backgroundColor")).not.toBe(initialActiveBackground);

  // "No color" clears the tab's colour and it is plain again.
  await page.getByRole("button", { name: "No color" }).click();
  await expect(page.getByRole("button", { name: "No color" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".session-tab-row").first()).toHaveClass(/\bis-plain\b/);

  const wheel = page.getByRole("slider", { name: "Session tab color" });
  const box = await wheel.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + 2);
  await expect(page.getByLabel("HEX session tab color value")).toHaveValue(/^ff[0-9a-f]{4}$/);

  await page.getByLabel("Color brightness").evaluate((input) => {
    input.value = "0.86";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.mouse.click(box.x + box.width - 2, box.y + box.height / 2);
  await expect(page.getByLabel("Color brightness")).toHaveValue("0.86");

  await expect(page.getByLabel("HEX session tab color value")).toHaveValue(/[0-9a-f]{6}/);
  await expect(page.getByLabel("HSL session tab color value")).toHaveValue(/hsl\(/);
  await expect(page.getByLabel("RGB session tab color value")).toHaveValue(/rgb\(/);
  await expect(page.getByLabel("LCH session tab color value")).toHaveValue(/lch\(/);
  await expect(page.getByRole("button", { name: "Copy HEX" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy HSL" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy RGB" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy LCH" })).toBeVisible();

  await page.getByLabel("HEX session tab color value").fill("00ff31");
  await expectActiveTabColor(page, "backgroundColor", "rgb(0, 255, 49)");
  await expectActiveTabColor(page, "color", "rgb(31, 31, 31)");
  await page.keyboard.press("Escape");
  await expect(sessionColorPanel).toHaveCount(0);

  await createBlankSession(page);
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.getByRole("tab").nth(1)).toHaveAttribute("aria-selected", "true");

  const tabStates = await page.evaluate(() => {
    const [inactiveTab, activeTab] = document.querySelectorAll(".session-tab-row");
    const inactiveStyle = getComputedStyle(inactiveTab);
    const activeStyle = getComputedStyle(activeTab);

    return {
      inactiveBackground: inactiveStyle.backgroundColor,
      activePlain: activeTab.classList.contains("is-plain"),
      activeBorderColor: activeStyle.borderColor,
    };
  });
  // The coloured tab keeps its colour when it is not the open one; the new session has no colour
  // of its own, so its tab is plain, outlined more strongly while open.
  expect(tabStates.inactiveBackground).toBe("rgb(0, 255, 49)");
  expect(tabStates.activePlain).toBe(true);
  expect(tabStates.activeBorderColor).not.toBe("rgba(0, 0, 0, 0)");

  await page.locator(".session-tab-row").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Color…" }).click();
  await expect(page.getByRole("slider", { name: "Session tab color" })).toBeVisible();

  await page.getByLabel("HSL session tab color value").fill("hsl(0deg 100% 50%)");
  await expect.poll(() => getTabCssValue(page, 0, "backgroundColor"))
    .toBe("rgb(255, 0, 0)");
  // Neither tab ink reads at 4.5:1 on pure red (#1f1f1f 4.1:1, #fbfbfa 3.8:1), so the
  // contrast fallback takes black (5.3:1). The inactive tab dims it from 72% only as far as
  // it still reads at 4.5:1, which on red is 79%.
  await expect.poll(() => getTabCssValue(page, 0, "color"))
    .toBe("rgba(0, 0, 0, 0.79)");

  await page.getByLabel("RGB session tab color value").fill("rgb(0 0 255)");
  await expect.poll(() => getTabCssValue(page, 0, "backgroundColor"))
    .toBe("rgb(0, 0, 255)");
  // #fbfbfa at 72% reads 4.48:1 on pure blue, so the inactive tab shows it at 73%.
  await expect.poll(() => getTabCssValue(page, 0, "color"))
    .toBe("rgba(251, 251, 250, 0.73)");

  await page.getByLabel("LCH session tab color value").fill("lch(100% 0 0deg)");
  await expect.poll(() => getTabCssValue(page, 0, "backgroundColor"))
    .toBe("rgb(255, 255, 255)");
  await expect.poll(() => getTabCssValue(page, 0, "color"))
    .toBe("rgba(31, 31, 31, 0.72)");

  const styles = await page.evaluate(() => ({
    bodyBackground: getComputedStyle(document.body).backgroundColor,
    removedGlobalBackgroundVar: getComputedStyle(
      document.querySelector("[data-testid='sticky-shell']"),
    ).getPropertyValue("--sticky-bg-rgb"),
  }));

  expect(styles.bodyBackground).toBe("rgba(0, 0, 0, 0)");
  expect(styles.removedGlobalBackgroundVar).toBe("");
});

test("customizes keyboard shortcuts from preferences", async ({ page }) => {
  const sidebar = page.getByTestId("session-sidebar");
  await expect(sidebar).toHaveAttribute("data-sidebar-state", "expanded");

  await page.keyboard.press(modifierShortcut(","));
  const preferencesPanel = page.getByRole("dialog", { name: "Preferences window" });
  await expect(preferencesPanel).toBeVisible();
  await preferencesPanel.getByRole("tab", { name: "Keyboard" }).click();

  const preferencesShortcut = preferencesPanel.getByRole("button", {
    name: "Shortcut for Open settings",
  });
  await expect(preferencesShortcut).toContainText(",");
  await expect(preferencesShortcut).not.toContainText("Comma");

  const moveTabLeftShortcut = preferencesPanel.getByRole("button", {
    name: "Shortcut for Move tab left",
  });
  const moveTabRightShortcut = preferencesPanel.getByRole("button", {
    name: "Shortcut for Move tab right",
  });
  await expect(moveTabLeftShortcut).toContainText("[");
  await expect(moveTabLeftShortcut).toContainText(/Shift|⇧/);
  await expect(moveTabRightShortcut).toContainText("]");
  await expect(moveTabRightShortcut).toContainText(/Shift|⇧/);
  await expect(preferencesPanel.getByRole("switch", {
    name: "Enable Open tab by number shortcut",
  })).toHaveAttribute("aria-checked", "true");

  const toggleSidebarShortcut = preferencesPanel.getByRole("button", {
    name: "Shortcut for Toggle sidebar",
  });
  const toggleSidebarSwitch = preferencesPanel.getByRole("switch", {
    name: "Enable Toggle sidebar shortcut",
  });
  await expect(toggleSidebarSwitch).toHaveAttribute("aria-checked", "true");
  await expect(toggleSidebarShortcut).toContainText("B");
  await expect(toggleSidebarShortcut).toContainText(/Shift|⇧/);
  await toggleSidebarShortcut.click();
  await expect(toggleSidebarShortcut).toHaveText("Recording");
  await page.keyboard.press(modifierShortcut("Shift+Y"));
  await expect(toggleSidebarShortcut).toContainText("Y");
  await toggleSidebarSwitch.click();
  await expect(toggleSidebarSwitch).toHaveAttribute("aria-checked", "false");

  await preferencesPanel.getByRole("button", { name: "Close preferences" }).click();
  await expect(preferencesPanel).toHaveCount(0);

  await page.keyboard.press(modifierShortcut("Shift+Y"));
  await expect(sidebar).toHaveAttribute("data-sidebar-state", "expanded");

  await page.keyboard.press(modifierShortcut(","));
  await expect(preferencesPanel).toBeVisible();
  await preferencesPanel.getByRole("tab", { name: "Keyboard" }).click();
  await preferencesPanel.getByRole("switch", {
    name: "Enable Toggle sidebar shortcut",
  }).click();
  await preferencesPanel.getByRole("button", { name: "Close preferences" }).click();
  await expect(preferencesPanel).toHaveCount(0);

  await page.keyboard.press(modifierShortcut("Shift+Y"));
  await expect(sidebar).toHaveAttribute("data-sidebar-state", "compact");
  await page.keyboard.press(modifierShortcut("Shift+Y"));
  await expect(sidebar).toHaveAttribute("data-sidebar-state", "expanded");
});

test("uses sticky pastel color and carries it back to the session tab", async ({ page }) => {
  const tabModeHeaderHeight = await getHeaderHeight(page);
  // The note has no colour of its own: its tab is plain, and its sticky window shows the pastel
  // of its place.
  await expect(page.locator(".session-tab-row").first()).toHaveClass(/\bis-plain\b/);
  const defaultStickyBackground = "rgb(255, 242, 184)";
  const tabsModeButtonMetrics = await page.evaluate(() => {
    const footer = document.querySelector("[data-testid='session-sidebar-footer']");
    const button = footer.querySelector(".layout-mode-button");
    const icon = button.querySelector(".notepane-action-icon");
    const buttonRect = button.getBoundingClientRect();
    const iconRect = icon.getBoundingClientRect();

    return {
      buttonWidth: Math.round(buttonRect.width),
      footerControlCount: footer.querySelectorAll("button").length,
      headerLayoutButtonCount: document.querySelectorAll(
        ".sticky-header-actions .layout-mode-button",
      ).length,
      iconWidth: Math.round(iconRect.width),
      iconTone: icon.getAttribute("data-icon-tone"),
      labelCount: button.querySelectorAll(".layout-mode-label").length,
      targetMode: button.getAttribute("data-layout-mode-target"),
    };
  });

  expect(tabsModeButtonMetrics.buttonWidth).toBe(34);
  expect(tabsModeButtonMetrics.footerControlCount).toBe(5);
  expect(tabsModeButtonMetrics.headerLayoutButtonCount).toBe(0);
  expect(tabsModeButtonMetrics.iconWidth).toBe(18);
  expect(tabsModeButtonMetrics.iconTone).toBe("sticky");
  expect(tabsModeButtonMetrics.labelCount).toBe(0);
  expect(tabsModeButtonMetrics.targetMode).toBe("sticky");

  await page.getByTestId("session-sidebar-footer")
    .getByRole("button", { name: "Switch to Sticky windows mode" })
    .click();
  await expect(page.getByTestId("sticky-shell")).toHaveAttribute(
    "data-layout-mode",
    "sticky",
  );
  await expect.poll(async () => {
    return await page.evaluate(() => {
      const shell = document.querySelector("[data-testid='sticky-shell']");
      return getComputedStyle(shell).backgroundColor;
    });
  }).toBe(defaultStickyBackground);
  await expect(page.getByRole("group", { name: "Editor typography" }))
    .toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sticky color" }))
    .toHaveCount(0);
  await expect(page.getByRole("button", { name: "Show editor tools" }))
    .toHaveCount(0);
  const stickyPinButton = page.getByRole("button", { name: "Pin window" });
  const stickySettingsButton = page.getByRole("button", { name: "Sticky settings" });
  const stickyTrashButton = page.getByRole("button", { name: "Move note to trash" });
  const stickyModeButton = page.getByRole("button", { name: "Switch to Tab sessions mode" });
  await expect.poll(() => getStickyHeaderActionChrome(page)).toMatchObject({
    actionListOpacity: "0",
    actionListPointerEvents: "none",
    previewIconClass: expect.stringContaining("lucide-ellipsis"),
    previewActionLabel: "Show sticky actions",
    previewOpacity: "1",
    previewRightGap: 7,
    previewWidth: 24,
    previewPinCount: 0,
  });

  await page.locator(".sticky-header-actions").hover();
  await expect.poll(() => getStickyHeaderActionChrome(page)).toMatchObject({
    actionListOpacity: "0",
    actionListPointerEvents: "none",
    previewActionLabel: "Show sticky actions",
    previewOpacity: "1",
    previewRightGap: 7,
    previewWidth: 24,
  });

  await openStickyActionBar(page);
  await expect(stickyPinButton).toBeVisible();
  await expect(page.getByRole("button", { name: "Export" })).toBeVisible();
  await expect(stickyModeButton).toBeVisible();
  await expect(stickySettingsButton).toBeVisible();
  await expect(stickyTrashButton).toBeVisible();
  await expect(page.getByRole("button", { name: "Close window" })).toBeVisible();
  await expect.poll(() => getStickyHeaderActionChrome(page)).toMatchObject({
    actionListOpacity: "1",
    actionListPointerEvents: "auto",
    previewActionLabel: "Close window",
    previewIconClass: expect.stringContaining("lucide-x"),
    previewOpacity: "0.72",
    previewRightGap: 7,
    previewWidth: 24,
  });

  await expect.poll(async () => await page.evaluate(() => {
    const shell = document.querySelector("[data-testid='sticky-shell']");
    const header = document.querySelector("[data-testid='sticky-header']");
    const surface = document.querySelector("[data-testid='sticky-editor-surface']");
    const action = document.querySelector(".sticky-settings-button");
    const actionIcon = action.querySelector(".notepane-action-icon");
    const modeButton = document.querySelector(".sticky-header-actions .layout-mode-button");
    const modeIcon = modeButton.querySelector(".notepane-action-icon");
    const headerActions = document.querySelector(".sticky-header-actions");
    const actionPreview = headerActions.querySelector(".sticky-header-action-preview");
    const headerActionButtons = [...headerActions.querySelectorAll("button")];
    const shellBefore = getComputedStyle(shell, "::before");
    const headerStyle = getComputedStyle(header);
    const actionStyle = getComputedStyle(action);

    return {
      shellBorderStyle: getComputedStyle(shell).borderTopStyle,
      shellBorderWidth: getComputedStyle(shell).borderTopWidth,
      shellRadius: getComputedStyle(shell).borderTopLeftRadius,
      shellBoxShadow: getComputedStyle(shell).boxShadow,
      shellMargin: getComputedStyle(shell).marginTop,
      shellBeforeBackground: shellBefore.backgroundImage,
      shellBeforeBackdrop:
        shellBefore.getPropertyValue("-webkit-backdrop-filter") ||
        shellBefore.backdropFilter,
      shellBeforeContent: shellBefore.content,
      headerBackground: headerStyle.backgroundColor,
      headerBackgroundIsOpaque: headerStyle.backgroundColor !== "rgba(0, 0, 0, 0)",
      headerBorderColor: headerStyle.borderBottomColor,
      headerBoxShadow: headerStyle.boxShadow,
      headerShadowIsVisible: headerStyle.boxShadow !== "none",
      headerPosition: headerStyle.position,
      headerTitleCount: document.querySelectorAll("[data-testid='sticky-title-drag-label']").length,
      headerTitleFormCount: document.querySelectorAll(".sticky-title-form").length,
      surfacePaddingTop: getComputedStyle(surface).paddingTop,
      actionRadius: getComputedStyle(action).borderTopLeftRadius,
      actionWidth: Math.round(action.getBoundingClientRect().width),
      actionHeight: Math.round(action.getBoundingClientRect().height),
      actionBackground: actionStyle.backgroundColor,
      actionBorder: actionStyle.borderTopColor,
      actionShadow: actionStyle.boxShadow,
      actionIconWidth: Math.round(actionIcon.getBoundingClientRect().width),
      actionIconClass: actionIcon.getAttribute("class"),
      actionIconTone: actionIcon.getAttribute("data-icon-tone"),
      headerActionButtonLabels: headerActionButtons.map((button) =>
        button.getAttribute("aria-label")
      ),
      headerActionButtonCount: headerActions.querySelectorAll("button").length,
      headerActionButtonWidths: headerActionButtons.map((button) =>
        Math.round(button.getBoundingClientRect().width)
      ),
      headerActionDisplay: getComputedStyle(headerActions).display,
      previewRightGap: Math.round(
        header.getBoundingClientRect().right -
          actionPreview.getBoundingClientRect().right,
      ),
      modeIconLayout: modeIcon.getAttribute("data-icon-layout"),
      modeIconWidth: Math.round(modeIcon.getBoundingClientRect().width),
      modeTarget: modeButton.getAttribute("data-layout-mode-target"),
    };
  })).toMatchObject({
    shellBorderStyle: "none",
    shellBorderWidth: "0px",
    shellRadius: "0px",
    shellMargin: "0px",
    actionRadius: "8px",
    actionWidth: 24,
    actionHeight: 24,
    actionBorder: "rgba(0, 0, 0, 0)",
    actionShadow: "none",
    actionIconWidth: 16,
    actionIconClass: expect.stringContaining("lucide-palette"),
    actionIconTone: "palette",
    headerActionButtonLabels: [
      "Pin window",
      "Export",
      "Version history",
      "Switch to Tab sessions mode",
      "Use wide editor",
      "Sticky settings",
      "Move note to trash",
      "Close window",
    ],
    headerActionButtonCount: 8,
    headerActionButtonWidths: [24, 24, 24, 24, 24, 24, 24, 24],
    headerTitleCount: 0,
    headerTitleFormCount: 0,
    headerBackground: "rgb(255, 248, 217)",
    headerBackgroundIsOpaque: true,
    headerBorderColor: "rgba(0, 0, 0, 0)",
    headerShadowIsVisible: true,
    headerPosition: "absolute",
    surfacePaddingTop: "30px",
    headerActionDisplay: "flex",
    previewRightGap: 7,
    modeIconLayout: "compact",
    modeIconWidth: 16,
    modeTarget: "tabs",
    shellBoxShadow: "none",
    shellBeforeBackground: "none",
    shellBeforeBackdrop: "none",
    shellBeforeContent: "none",
  });

  await expect(stickyPinButton).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".sticky-header-actions .sticky-pin-button .notepane-icon-pin"))
    .toHaveAttribute("data-pin-state", "unpinned");
  await stickyPinButton.click();
  const stickyUnpinButton = page.getByRole("button", { name: "Unpin window" });
  await expect(stickyUnpinButton).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".sticky-header-actions .sticky-pin-button .notepane-icon-pin"))
    .toHaveAttribute("data-pin-state", "pinned");
  await expect.poll(() =>
    page.evaluate(() =>
      getComputedStyle(document.querySelector(".sticky-header-actions .sticky-pin-button .notepane-icon-pin")).fill,
    ),
  ).toBe("rgb(216, 59, 59)");
  await page.mouse.move(120, 120);
  await expect.poll(() => getStickyHeaderActionChrome(page)).toMatchObject({
    actionListOpacity: "1",
    previewOpacity: "0.72",
    previewPinCount: 0,
  });
  await stickyUnpinButton.click();
  await expect(page.getByRole("button", { name: "Pin window" }))
    .toHaveAttribute("aria-pressed", "false");

  await clickLastEmptyParagraph(page);
  await expect(page.getByRole("button", { name: "Show editor tools" }))
    .toHaveCount(0);
  await expect(page.getByRole("group", { name: "Editor typography" }))
    .toHaveCount(0);

  await openStickyActionBar(page);
  await stickySettingsButton.click();
  const settingsPanel = page.getByRole("dialog", { name: "Sticky settings window" });
  await expect(settingsPanel).toBeVisible();
  await expect(settingsPanel.getByRole("group", { name: "Editor typography" }))
    .toHaveCount(0);
  await expect(settingsPanel.getByRole("button", { name: "Sticky color" }))
    .toHaveCount(0);
  await expect(settingsPanel.getByRole("slider", { name: "Sticky color" }))
    .toBeVisible();
  await expect(settingsPanel.getByRole("button", { name: "Pin window" }))
    .toHaveCount(0);
  await expect(settingsPanel.getByRole("button", { name: "Switch to Tab sessions mode" }))
    .toHaveCount(0);
  const stickySettingsMetrics = await page.evaluate(() => {
    const windowElement = document.querySelector(".sticky-settings-window");
    const colorSection = windowElement.querySelector(".color-settings-section");

    return {
      colorSectionInsideModal: windowElement.contains(colorSection),
      modeButtonCount: windowElement.querySelectorAll(".layout-mode-button").length,
      pinButtonCount: windowElement.querySelectorAll(".sticky-pin-button").length,
      windowSectionTitles: [...windowElement.querySelectorAll(".preferences-section-title")]
        .map((element) => element.textContent),
    };
  });
  expect(stickySettingsMetrics).toMatchObject({
    colorSectionInsideModal: true,
    modeButtonCount: 0,
    pinButtonCount: 0,
  });
  expect(stickySettingsMetrics.windowSectionTitles).toContain("Appearance");
  expect(stickySettingsMetrics.windowSectionTitles).not.toContain("Window");

  await expect(settingsPanel.getByRole("group", { name: "Editor typography" }))
    .toHaveCount(0);
  await expect(settingsPanel.getByRole("button", { name: "Pin window" }))
    .toHaveCount(0);
  await expect(page.getByRole("button", { name: "Hide sidebar" })).toHaveCount(0);
  await expect(page.locator("[aria-label='NotePane wordmark']")).toHaveCount(0);
  await expect.poll(() => getHeaderHeight(page)).toBeLessThan(tabModeHeaderHeight);

  await expect(page.getByRole("group", { name: "Pastel colors" })).toBeVisible();
  await expect(page.getByRole("slider", { name: "Sticky color" })).toBeVisible();
  await expect(page.getByRole("slider", { name: "Color opacity" })).toBeVisible();

  await page.getByRole("button", { name: "Pastel color 2" }).click();
  await expect(page.getByLabel("HEX sticky color value")).toHaveValue("ffd7e8");
  await expect.poll(async () => {
    return await page.evaluate(() => {
      const shell = document.querySelector("[data-testid='sticky-shell']");
      return getComputedStyle(shell).backgroundColor;
    });
  }).toBe("rgb(255, 215, 232)");

  await page.getByLabel("Color opacity").evaluate((input) => {
    input.value = "0.5";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect.poll(async () => {
    return await page.evaluate(() => {
      const shell = document.querySelector("[data-testid='sticky-shell']");
      return getComputedStyle(shell).backgroundColor;
    });
  }).toBe("rgba(255, 215, 232, 0.5)");

  await page.keyboard.press("Escape");
  await expect(settingsPanel).toHaveCount(0);
  await openStickyActionBar(page);
  await page.getByRole("button", { name: "Switch to Tab sessions mode" }).click();
  await expect(page.getByTestId("sticky-shell")).toHaveAttribute(
    "data-layout-mode",
    "tabs",
  );
  await expect(page.getByRole("button", { name: "Pin window" })).toHaveCount(0);
  await expect(page.getByRole("tab")).toHaveCount(1);
  await expectActiveTabColor(page, "backgroundColor", "rgba(255, 215, 232, 0.5)");
  await expectActiveTabColor(page, "color", "rgb(31, 31, 31)");
});

test("keeps sticky editor chrome readable against dark custom backgrounds", async ({ page }) => {
  await loadTemplatePreview(page);
  await page.getByRole("button", { name: "Switch to Sticky windows mode" }).click();
  await expect(page.getByTestId("sticky-shell")).toHaveAttribute(
    "data-layout-mode",
    "sticky",
  );

  await expect(page.getByRole("button", { name: "Show editor tools" }))
    .toHaveCount(0);
  await openStickyActionBar(page);
  await page.getByRole("button", { name: "Sticky settings" }).click();
  const settingsPanel = page.getByRole("dialog", { name: "Sticky settings window" });
  await expect(settingsPanel).toBeVisible();

  await page.getByLabel("HEX sticky color value").fill("ffffff");
  await expect.poll(() => getStickyContrastSnapshot(page)).toMatchObject({
    textColor: "#37352f",
    headerIsOpaque: true,
    editorTextContrastIsReadable: true,
    codeTextContrastIsReadable: true,
    codeTokenContrastIsReadable: true,
    codeBackgroundIsDark: true,
    codeBlockClipsRoundedBackground: true,
    codeSyntaxHighlightingIsPreserved: true,
    tableBorderContrastIsReadable: true,
    settingsButtonContrastIsReadable: true,
  });

  await page.getByLabel("HEX sticky color value").fill("202020");

  await expect.poll(() => getStickyContrastSnapshot(page)).toMatchObject({
    textColor: "#f7f7f4",
    headerIsOpaque: true,
    editorTextContrastIsReadable: true,
    codeTextContrastIsReadable: true,
    codeTokenContrastIsReadable: true,
    codeBackgroundIsDark: true,
    codeBlockClipsRoundedBackground: true,
    codeSyntaxHighlightingIsPreserved: true,
    tableBorderContrastIsReadable: true,
    settingsButtonContrastIsReadable: true,
  });

  await page.keyboard.press("Escape");
  await expectStickyTableChromeReadable(page);
  await expectStickyPlaceholderReadable(page);

  // Preferences does not open in the sticky layout, so the theme changes in the tabs layout.
  await openStickyActionBar(page);
  await page.getByRole("button", { name: "Switch to Tab sessions mode" }).click();
  await expect(page.getByTestId("sticky-shell")).toHaveAttribute("data-layout-mode", "tabs");
  await selectAppTheme(page, "notepane-dark");
  await page.getByTestId("session-sidebar-footer")
    .getByRole("button", { name: "Switch to Sticky windows mode" })
    .click();
  await expect(page.getByTestId("sticky-shell")).toHaveAttribute("data-layout-mode", "sticky");
  await openStickyActionBar(page);
  await page.getByRole("button", { name: "Sticky settings" }).click();
  await page.getByLabel("HEX sticky color value").fill("ffffff");
  await page.getByLabel("Color opacity").evaluate((input) => {
    input.value = "0.35";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect.poll(() => getStickyContrastSnapshot(page)).toMatchObject({
    textColor: "#f7f7f4",
    codeTextContrastIsReadable: true,
    codeTokenContrastIsReadable: true,
    codeBackgroundIsDark: true,
    codeBlockClipsRoundedBackground: true,
    codeSyntaxHighlightingIsPreserved: true,
    tableBorderContrastIsReadable: true,
    settingsButtonContrastIsReadable: true,
  });
  await page.keyboard.press("Escape");
  await expectStickyTableChromeReadable(page);
  await expectStickyPlaceholderReadable(page);
});

test("keeps sticky dark-mode icon tooltips readable", async ({ page }) => {
  await selectAppTheme(page, "notepane-dark");
  await page.getByRole("button", { name: "Switch to Sticky windows mode" }).click();
  await expect(page.getByTestId("sticky-shell")).toHaveAttribute(
    "data-layout-mode",
    "sticky",
  );

  await openStickyActionBar(page);
  await page.getByRole("button", { name: "Sticky settings" }).hover();
  await expect(page.locator(".adaptive-tooltip")).toBeVisible();

  const tooltipContrast = await page.evaluate(() => {
    const tooltip = document.querySelector(".adaptive-tooltip");
    if (!tooltip) {
      return 0;
    }

    const parseColor = (value) =>
      value.match(/\d+(?:\.\d+)?/g)?.slice(0, 3).map(Number) ?? [0, 0, 0];
    const luminance = ([red, green, blue]) => {
      const channels = [red, green, blue].map((channel) => {
        const normalized = channel / 255;
        return normalized <= 0.04045
          ? normalized / 12.92
          : ((normalized + 0.055) / 1.055) ** 2.4;
      });
      return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    };
    const style = getComputedStyle(tooltip);
    const foreground = luminance(parseColor(style.color));
    const background = luminance(parseColor(style.backgroundColor));
    return (Math.max(foreground, background) + 0.05) /
      (Math.min(foreground, background) + 0.05);
  });

  expect(tooltipContrast).toBeGreaterThanOrEqual(4.5);
});

test("portalled menu scrollbars follow the sticky note colour", async ({ page }) => {
  await selectAppTheme(page, "notepane-dark");
  await page.getByRole("button", { name: "Switch to Sticky windows mode" }).click();
  await expect(page.getByTestId("sticky-shell")).toHaveAttribute(
    "data-layout-mode",
    "sticky",
  );
  await clickLastEmptyParagraph(page);
  await page.keyboard.type("/");
  const slashMenu = page.locator(".bn-suggestion-menu");
  await expect(slashMenu).toBeVisible();

  const scrollbar = await slashMenu.evaluate((menu) => {
    const read = (element, name) => getComputedStyle(element).getPropertyValue(name).trim();
    return {
      noteText: read(document.body, "--sticky-text-color"),
      themeText: read(document.documentElement, "--sticky-text-color"),
      menuThumb: read(menu, "--sticky-scrollbar-thumb"),
      menuThumbHover: read(menu, "--sticky-scrollbar-thumb-hover"),
      rootThumb: read(document.documentElement, "--sticky-scrollbar-thumb"),
      // The note's BlockNote colours, copied inline onto body, must win over the theme's.
      noteBlockNoteColors: [...document.body.style]
        .filter((name) => name.startsWith("--bn-colors-"))
        .map((name) => ({
          name,
          inline: document.body.style.getPropertyValue(name).trim(),
          computed: read(document.body, name),
        })),
    };
  });

  // The slash menu is portalled into body, where the sticky shell style puts the note's
  // text colour. NotePane Dark draws the thumb with 28% of it, and 42% on hover.
  expect(scrollbar.noteText).not.toBe(scrollbar.themeText);
  expect(scrollbar.menuThumb).toBe(`color-mix(in srgb, ${scrollbar.noteText} 28%, transparent)`);
  expect(scrollbar.menuThumbHover).toBe(
    `color-mix(in srgb, ${scrollbar.noteText} 42%, transparent)`,
  );
  expect(scrollbar.menuThumb).not.toBe(scrollbar.rootThumb);
  expect(scrollbar.noteBlockNoteColors.length).toBeGreaterThan(0);
  for (const { name, inline, computed } of scrollbar.noteBlockNoteColors) {
    expect(computed, name).toBe(inline);
  }
});

test("keeps adaptive tooltips visible from every viewport edge", async ({ page }) => {
  await page.evaluate(() => {
    document.querySelector("#tooltip-boundary-fixtures")?.remove();
    const container = document.createElement("div");
    container.id = "tooltip-boundary-fixtures";
    const fixtures = [
      {
        label: "Bottom edge tooltip",
        style: { bottom: "2px", left: "50%", transform: "translateX(-50%)" },
      },
      {
        label: "Top edge tooltip",
        style: { left: "50%", top: "2px", transform: "translateX(-50%)" },
      },
      {
        label: "Right edge tooltip",
        style: { right: "2px", top: "160px" },
      },
      {
        label: "Left edge tooltip",
        style: { left: "2px", top: "220px" },
      },
    ];

    for (const fixture of fixtures) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "has-tooltip";
      button.textContent = fixture.label;
      button.setAttribute("data-tooltip", `${fixture.label} should stay visible`);
      Object.assign(button.style, {
        position: "fixed",
        zIndex: "900",
        width: "24px",
        height: "24px",
        overflow: "hidden",
        border: "0",
        padding: "0",
        opacity: "0.01",
        pointerEvents: "auto",
        ...fixture.style,
      });
      container.append(button);
    }

    document.body.append(container);
  });

  await expectAdaptiveTooltipPlacement(page, "Bottom edge tooltip", "top");
  await expectAdaptiveTooltipPlacement(page, "Top edge tooltip", "bottom");
  await expectAdaptiveTooltipPlacement(page, "Right edge tooltip", "bottom");
  await expectAdaptiveTooltipPlacement(page, "Left edge tooltip", "bottom");
});

test("keeps the sticky header draggable without title chrome", async ({ page }) => {
  await page.getByRole("button", { name: "Switch to Sticky windows mode" }).click();
  await expect(page.getByTestId("sticky-shell")).toHaveAttribute(
    "data-layout-mode",
    "sticky",
  );

  await expect(page.getByLabel("Note title")).toHaveCount(0);
  await expect(page.getByTestId("sticky-title-drag-label")).toHaveCount(0);
  await expect(page.locator(".sticky-title-form")).toHaveCount(0);

  const headerRegions = await page.evaluate(() => {
    const header = document.querySelector("[data-testid='sticky-header']");
    const trashButton = document.querySelector(".sticky-trash-button");

    return {
      headerRegion: getComputedStyle(header).getPropertyValue("-webkit-app-region"),
      headerDragHandle: header.getAttribute("data-window-drag-handle"),
      headerHeight: Math.round(header.getBoundingClientRect().height),
      trashButtonCursor: getComputedStyle(trashButton).cursor,
    };
  });

  expect(headerRegions.headerRegion).toBe("drag");
  expect(headerRegions.headerDragHandle).toBe("true");
  expect(headerRegions.headerHeight).toBe(30);
  expect(headerRegions.trashButtonCursor).toBe("pointer");
  await page.getByTestId("sticky-header").dblclick({
    position: {
      x: 220,
      y: 14,
    },
  });
  await expect(page.getByLabel("Note title")).toHaveCount(0);
  await expect(page.getByTestId("sticky-title-drag-label")).toHaveCount(0);
});

// Colours the leak detector (theme-leaks.spec.mjs) cannot read: text selection, an input
// placeholder, the Mantine palette variables BlockNote's components paint with, and BlockNote's
// drop cursor, which exists only while something is dragged over the editor.
test("takes selection, placeholder, Mantine and drop cursor colours from the theme", async ({ page }) => {
  await page.goto("/?sentinelThemes=1");
  await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
  await clickLastEmptyParagraph(page);
  await page.keyboard.type("Dragged over");
  await page.keyboard.press(modifierShortcut("F"));
  const findInput = page
    .getByRole("search", { name: "Find in note" })
    .getByRole("textbox", { name: "Find in note" });
  await expect(findInput).toHaveValue("");

  const readColours = () => page.evaluate(() => {
    // Paints `property: var(token)` on a probe inside `parent` and reads the colour back.
    const resolve = (parent, property, token) => {
      const probe = document.createElement("span");
      probe.style.setProperty(property, `var(${token})`);
      parent.append(probe);
      const value = getComputedStyle(probe).getPropertyValue(property);
      probe.remove();
      return value;
    };
    const text = [...document.querySelectorAll(".bn-editor .bn-inline-content")]
      .find((element) => element.textContent === "Dragged over");
    const findField = document.querySelector(".find-bar-input");
    const mantine = document.querySelector(".bn-container[data-mantine-color-scheme]");
    // BlockNote shows its drop cursor on dragover and removes it 5 s later; a second dragover
    // at the same point keeps the same element.
    const rect = text.getBoundingClientRect();
    text.dispatchEvent(new DragEvent("dragover", {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + 4,
      clientY: rect.top + rect.height / 2,
      dataTransfer: new DataTransfer(),
    }));
    const dropCursor = document.querySelector(".prosemirror-dropcursor-inline, .prosemirror-dropcursor-block");
    const pairs = {
      selection: [
        getComputedStyle(text, "::selection").backgroundColor,
        resolve(text, "background-color", "--notepane-selection-bg"),
      ],
      placeholder: [
        getComputedStyle(findField, "::placeholder").color,
        resolve(findField.parentElement, "color", "--notepane-placeholder"),
      ],
      dropCursor: [
        getComputedStyle(dropCursor).backgroundColor,
        resolve(dropCursor.parentElement, "background-color", "--notepane-drop-cursor"),
      ],
      mantinePrimary: [
        resolve(mantine, "color", "--mantine-primary-color-filled"),
        resolve(mantine, "color", "--notepane-control-accent"),
      ],
      mantinePrimaryHover: [
        resolve(mantine, "color", "--mantine-primary-color-filled-hover"),
        resolve(mantine, "color", "--notepane-control-accent-hover"),
      ],
      mantineGray2: [
        resolve(mantine, "color", "--mantine-color-gray-2"),
        resolve(mantine, "color", "--sticky-portal-menu-border-color"),
      ],
      mantineDimmed: [
        resolve(mantine, "color", "--mantine-color-dimmed"),
        resolve(mantine, "color", "--sticky-panel-muted"),
      ],
      mantinePlaceholder: [
        resolve(mantine, "color", "--mantine-color-placeholder"),
        resolve(mantine, "color", "--notepane-placeholder"),
      ],
    };
    return {
      actual: Object.fromEntries(Object.entries(pairs).map(([name, [value]]) => [name, value])),
      expected: Object.fromEntries(Object.entries(pairs).map(([name, [, value]]) => [name, value])),
    };
  });

  const byTheme = [];
  for (const themeId of ["sentinel-light-a", "sentinel-light-b"]) {
    await page.evaluate((id) => window.__notepaneTest.setThemeId(id), themeId);
    await expect(page.locator("html")).toHaveAttribute("data-theme-id", themeId);
    const { actual, expected } = await readColours();
    expect(actual, themeId).toEqual(expected);
    byTheme.push(actual);
  }
  // The drop cursor was created under the first sentinel, so this also shows that it follows a
  // theme change without a new editor.
  for (const name of Object.keys(byTheme[0])) {
    expect(byTheme[1][name], `${name} follows the theme`).not.toBe(byTheme[0][name]);
  }
});

// Two session notes over a desktop bridge stub that records every appearance write.
function stubRecordingTwoNoteBridge() {
  const makeNote = (index, title) => ({
    id: `appearance-note-${index + 1}`,
    title,
    titleManuallyEdited: true,
    blocksJSON: null,
    markdown: "",
    theme: {},
    seedDemoContent: false,
    editorFontFamily: "Inter",
    trashedAt: null,
    sortOrder: index + 1,
    createdAt: index + 1,
    updatedAt: index + 1,
  });
  const notes = [makeNote(0, "First tab"), makeNote(1, "Second tab")];
  window.__appearanceWrites = [];
  window.blocknoteSticky = {
    getCurrentNoteId: async () => notes[0].id,
    getNote: async (noteId) => notes.find((note) => note.id === noteId) ?? notes[0],
    listNotes: async () => [...notes],
    listTrash: async () => [],
    getAppTheme: async () => ({ themeId: "notepane-light", mode: "light" }),
    getLayoutMode: async () => "tabs",
    getEditorPreferences: async () => ({}),
    listFonts: async () => [],
    saveContent: async () => undefined,
    updateAppearance: async (payload) => {
      window.__appearanceWrites.push(payload);
    },
  };
}

test("writes the colour of every session tab recoloured within the save debounce", async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(stubRecordingTwoNoteBridge);
  await page.reload();
  await expect(page.locator(".session-tab-row")).toHaveCount(2);
  const recolourTab = async (index, hex, rgb) => {
    await page.locator(".session-tab-row").nth(index).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Color…" }).click();
    await page.getByLabel("HEX session tab color value").fill(hex);
    await expect.poll(() => getTabCssValue(page, index, "backgroundColor")).toBe(rgb);
  };

  // Time stands still from here, so the second recolour lands inside the first one's debounce.
  await page.clock.pauseAt(Date.now() + 60_000);
  await recolourTab(0, "ff0000", "rgb(255, 0, 0)");
  await recolourTab(1, "0000ff", "rgb(0, 0, 255)");
  expect(await page.evaluate(() => window.__appearanceWrites.length)).toBe(0);
  await page.clock.runFor(1_000);

  await expect.poll(() => page.evaluate(() => window.__appearanceWrites.map((write) => write.noteId).sort()))
    .toEqual(["appearance-note-1", "appearance-note-2"]);
});

// A preload bridge with one stored note whose saves wait while `__saveBridge.holding` is set
// until `__saveBridge.release()`, and fail while `__saveBridge.failing` is set.
function stubSaveBridge() {
  const now = Date.now();
  const note = {
    id: "save-note",
    title: "Save probe",
    titleManuallyEdited: true,
    blocksJSON: null,
    markdown: "",
    theme: {},
    seedDemoContent: false,
    editorFontFamily: "system",
    trashedAt: null,
    sortOrder: 1,
    createdAt: now,
    updatedAt: now,
  };
  let release = null;
  window.__saveBridge = {
    failing: false,
    holding: false,
    release: () => release?.(),
  };
  window.blocknoteSticky = {
    getCurrentNoteId: async () => note.id,
    getNote: async () => note,
    listNotes: async () => [note],
    listTrash: async () => [],
    getAppTheme: async () => ({ themeId: "notepane-light", mode: "light" }),
    getLayoutMode: async () => "tabs",
    getEditorPreferences: async () => ({}),
    listFonts: async () => [],
    saveContent: async () => {
      if (window.__saveBridge.holding) {
        await new Promise((resolve) => {
          release = resolve;
        });
      }
      if (window.__saveBridge.failing) {
        throw new Error("Disk full.");
      }
      return undefined;
    },
    updateAppearance: async () => undefined,
    onNotesChanged: () => () => {},
  };
}

test("shows the open note's title and its save status in the tabs header", async ({ page }) => {
  await page.addInitScript(stubSaveBridge);
  await page.reload();
  const header = page.getByTestId("sticky-header");
  const title = page.getByTestId("sticky-header-title");
  const status = page.getByTestId("save-status");
  await expect(title).toHaveText("Save probe");
  await expect(page.getByRole("tab").first()).toHaveText("Save probe");
  expect(await header.evaluate((element) => getComputedStyle(element).getPropertyValue("-webkit-app-region")))
    .toBe("drag");

  await page.getByRole("tab").first().dblclick();
  await page.getByLabel("Session name").fill("Renamed probe");
  await page.keyboard.press("Enter");
  await expect(title).toHaveText("Renamed probe");

  await page.evaluate(() => {
    window.__saveBridge.holding = true;
  });
  await clickLastEmptyParagraph(page);
  await page.keyboard.insertText("save status probe");
  await expect(status).toHaveText("Saving...");
  await page.evaluate(() => window.__saveBridge.release());
  await expect(status).toHaveText("Saved");
  await expect.poll(() => status.locator(".save-status-label")
    .evaluate((label) => Number(getComputedStyle(label).opacity))).toBe(0);

  await page.evaluate(() => {
    window.__saveBridge.holding = false;
    window.__saveBridge.failing = true;
  });
  await page.keyboard.insertText(" again");
  await expect(status).toHaveText("Not saved - retrying");
  const danger = await resolveColorToken(page, "--sticky-danger-color");
  await expect.poll(() => status.evaluate((element) => getComputedStyle(element).color)).toBe(danger);
  await page.evaluate(() => {
    window.__saveBridge.failing = false;
  });
  // The next retry writes the note.
  await expect(status).toHaveText("Saved");

  await page.getByRole("button", { name: "Switch to Sticky windows mode" }).click();
  await expect(page.getByTestId("sticky-shell")).toHaveAttribute("data-layout-mode", "sticky");
  await expect(title).toHaveCount(0);
  await expect(status).toHaveCount(0);
});

test("lists keyboard shortcuts as dense aligned rows", async ({ page }) => {
  await page.keyboard.press(modifierShortcut(","));
  const preferences = page.getByRole("dialog", { name: "Preferences window" });
  await preferences.getByRole("tab", { name: "Keyboard" }).click();
  const rows = preferences.getByRole("listitem");
  await expect(rows.first()).toBeVisible();
  const layout = await preferences.getByRole("list", { name: "Keyboard shortcuts" }).evaluate((list) =>
    [...list.querySelectorAll(".shortcut-row")].map((row) => ({
      height: row.getBoundingClientRect().height,
      toggleLeft: Math.round(row.querySelector("[role='switch']").getBoundingClientRect().left),
    })));
  expect(layout.length).toBeGreaterThan(15);
  for (const row of layout) {
    expect(row.height).toBeGreaterThanOrEqual(38);
    expect(row.height).toBeLessThanOrEqual(44);
  }
  // One column of switches, as in a table.
  expect(new Set(layout.map((row) => row.toggleLeft)).size).toBe(1);
});

const PACKAGE_VERSION = JSON.parse(
  fs.readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
).version;
const RELEASES_URL = "https://github.com/Extransload/NotePane/releases";

async function openGeneralPage(page) {
  await page.keyboard.press(modifierShortcut(","));
  const preferences = page.getByRole("dialog", { name: "Preferences window" });
  await expect(preferences.getByRole("tab").first()).toHaveText("General");
  await preferences.getByRole("tab", { name: "General" }).click();
  return preferences.getByRole("tabpanel", { name: "General" });
}

test("shows the running version and its update check on the General page", async ({ page }) => {
  const general = await openGeneralPage(page);
  await expect(general.getByRole("heading", { name: "General", level: 2 })).toBeVisible();
  await expect(general.getByTestId("app-version")).toHaveText(`NotePane ${PACKAGE_VERSION}`);
  // The browser preview runs no Electron.
  await expect(general.getByTestId("app-runtime")).toHaveCount(0);
  await expect(general.getByRole("link", { name: "Release notes" })).toHaveAttribute("href", RELEASES_URL);
  await expect(general.getByRole("switch", { name: "Show intro on launch" })).toBeVisible();

  await general.getByRole("button", { name: "Check for updates" }).click();
  await expect(general.getByTestId("update-status")).toHaveText("Update checks run in the installed app");
  await expect(general.getByRole("link", { name: "Download" })).toHaveCount(0);
});

// A desktop bridge with one note whose update check waits until `__updateCheck.release()`, then
// answers with `result`. `__appUpdate.emit(state)` reports the Mac self-updater's state, and
// `__appUpdate.calls` records Download, Restart to update, the release page and the
// automatic-download preference.
function stubUpdateBridge({ updateMode, result }) {
  const note = {
    id: "about-note",
    title: "About probe",
    titleManuallyEdited: true,
    blocksJSON: null,
    markdown: "",
    theme: {},
    seedDemoContent: false,
    editorFontFamily: "system",
    trashedAt: null,
    sortOrder: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  let release = null;
  window.__updateCheck = { release: () => release?.() };
  const updateListeners = new Set();
  let updateState = { status: updateMode === "self" ? "idle" : "off" };
  window.__appUpdate = {
    calls: [],
    emit: (state) => {
      updateState = state;
      updateListeners.forEach((listener) => listener(state));
    },
  };
  window.blocknoteSticky = {
    getCurrentNoteId: async () => note.id,
    getNote: async () => note,
    listNotes: async () => [note],
    listTrash: async () => [],
    getAppTheme: async () => ({ themeId: "notepane-light", mode: "light" }),
    getLayoutMode: async () => "tabs",
    getEditorPreferences: async () => ({}),
    updateEditorPreferences: async (preferences) => {
      window.__appUpdate.calls.push(`autoDownloadUpdates ${preferences.autoDownloadUpdates}`);
      return preferences;
    },
    listFonts: async () => [],
    saveContent: async () => undefined,
    updateAppearance: async () => undefined,
    onNotesChanged: () => () => {},
    getAppInfo: async () => ({
      version: "1.4.0",
      electronVersion: "43.8.4",
      chromiumVersion: "150.0.7000.1",
      updateMode,
    }),
    checkForUpdates: async () => {
      await new Promise((resolve) => {
        release = resolve;
      });
      return result;
    },
    getAppUpdateState: async () => updateState,
    downloadAppUpdate: async () => {
      window.__appUpdate.calls.push("download");
    },
    onAppUpdateState: (listener) => {
      updateListeners.add(listener);
      return () => updateListeners.delete(listener);
    },
    installAppUpdate: async () => {
      window.__appUpdate.calls.push("install");
    },
    openUpdateRelease: async (version) => {
      window.__appUpdate.calls.push(`release ${version}`);
    },
  };
}

for (const { name, updateMode, result, status, detail } of [
  {
    name: "says a newer version is there to download on a Mac",
    updateMode: "self",
    result: { status: "available", mode: "self", version: "1.5.0" },
    status: "NotePane 1.5.0 is available",
    detail: "Download it, then restart to update.",
  },
  {
    name: "says a newer version installs when NotePane quits",
    updateMode: "auto",
    result: { status: "available", mode: "auto", version: "1.5.0" },
    status: "NotePane 1.5.0 is available",
    detail: "It downloads in the background and installs when NotePane quits.",
  },
  {
    name: "says the running version is up to date",
    updateMode: "auto",
    result: { status: "up-to-date", mode: "auto", version: "1.4.0" },
    status: "NotePane 1.4.0 is up to date",
    detail: null,
  },
  {
    name: "says a failed check could not run, with the reason",
    updateMode: "self",
    result: { status: "error", mode: "self", message: "net::ERR_INTERNET_DISCONNECTED" },
    status: "Could not check for updates",
    detail: "net::ERR_INTERNET_DISCONNECTED",
  },
]) {
  test(`General page update check ${name}`, async ({ page }) => {
    await page.addInitScript(stubUpdateBridge, { updateMode, result });
    await page.reload();
    await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
    const general = await openGeneralPage(page);
    await expect(general.getByTestId("app-version")).toHaveText("NotePane 1.4.0");
    await expect(general.getByTestId("app-runtime")).toHaveText("Electron 43.8.4 · Chromium 150.0.7000.1");

    const checkButton = general.getByRole("button", { name: "Check for updates" });
    const statusLine = general.getByTestId("update-status");
    await checkButton.click();
    await expect(statusLine).toHaveText("Checking for updates…");
    await expect(checkButton).toBeDisabled();
    await page.evaluate(() => window.__updateCheck.release());

    await expect(statusLine).toHaveText(status);
    await expect(checkButton).toBeEnabled();
    const detailLine = general.locator(".general-update-detail");
    if (detail) {
      await expect(detailLine).toHaveText(detail);
    } else {
      await expect(detailLine).toHaveCount(0);
    }
    if (result.status === "error") {
      await expect(statusLine).toHaveAttribute("title", detail);
      const danger = await resolveColorToken(page, "--sticky-danger-color");
      await expect.poll(() => statusLine.evaluate((element) => getComputedStyle(element).color)).toBe(danger);
    }
    await expect(general.getByRole("button", { name: "Restart to update" })).toHaveCount(0);
    await expect(general.getByRole("button", { name: "Download" })).toHaveCount(0);
  });
}

// A newer release is offered, not downloaded: the header's pill and the General page each ask,
// and only a click downloads it. General's switch turns automatic downloads on.
test("a newer release waits for Download before it downloads", async ({ page }) => {
  await page.addInitScript(stubUpdateBridge, { updateMode: "self", result: null });
  await page.reload();
  await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
  await page.evaluate(() => window.__appUpdate.emit({ status: "available", version: "1.5.0" }));

  const pill = page.getByTestId("sticky-header").getByRole("button", { name: "Download NotePane 1.5.0" });
  await expect(pill).toHaveText("Update to 1.5.0");
  await expect(pill).toBeEnabled();
  expect(await page.evaluate(() => window.__appUpdate.calls)).toEqual([]);
  await pill.click();
  await expect.poll(() => page.evaluate(() => window.__appUpdate.calls)).toEqual(["download"]);

  const general = await openGeneralPage(page);
  await expect(general.getByTestId("update-status")).toHaveText("NotePane 1.5.0 is available");
  await general.getByRole("button", { name: "Download", exact: true }).click();
  const autoDownload = general.getByRole("switch", { name: "Download updates automatically" });
  await expect(autoDownload).toHaveAttribute("aria-checked", "false");
  await autoDownload.click();
  await expect(autoDownload).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => page.evaluate(() => window.__appUpdate.calls))
    .toEqual(["download", "download", "autoDownloadUpdates true"]);
});

// The pill comes in when a release is first offered, and its label when the state moves on; the
// header remounting with a note switch (Electron) plays neither again.
test("the update pill comes in when offered and its label when the state moves on", async ({ page }) => {
  await page.addInitScript(stubUpdateBridge, { updateMode: "self", result: null });
  await page.reload();
  await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
  await page.evaluate(() => window.__appUpdate.emit({ status: "available", version: "1.5.0" }));
  const pill = page.getByTestId("sticky-header").locator(".update-pill");
  await expect(pill).toHaveClass(/\bis-entering\b/);

  await page.evaluate(() => window.__appUpdate.emit({
    status: "downloading", version: "1.5.0", downloaded: 10, total: 100,
  }));
  await expect(pill.locator(".update-pill-label")).toHaveText("Downloading 10%");
  await expect(pill.locator(".update-pill-label")).toHaveClass(/\bis-entering\b/);
});

// The Mac build downloads a release by itself: the header's pill and the General page fill with the
// download, then offer Restart to update, either of which starts the install, and fill again while
// the app restarts.
test("a release downloading by itself shows its progress, then offers Restart to update", async ({ page }) => {
  await page.addInitScript(stubUpdateBridge, { updateMode: "self", result: null });
  await page.reload();
  await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
  const header = page.getByTestId("sticky-header");
  const headerPill = header.locator(".update-pill");
  const pill = page.getByRole("button", { name: "Restart to update to NotePane 1.5.0" });
  const pillFill = () => headerPill.locator(".gauge-fill")
    .evaluate((fill) => new DOMMatrixReadOnly(getComputedStyle(fill).transform).a);

  await page.evaluate(() => window.__appUpdate.emit({
    status: "downloading", version: "1.5.0", downloaded: 25_000_000, total: 100_000_000,
  }));
  await expect(headerPill).toHaveText("Downloading 25%");
  await expect(headerPill).toBeDisabled();
  await expect.poll(pillFill).toBeCloseTo(0.25, 2);

  const general = await openGeneralPage(page);
  const statusLine = general.getByTestId("update-status");
  await expect(statusLine).toHaveText("Downloading NotePane 1.5.0… 25%");
  await expect(general).toContainText("25 MB of 100 MB");
  await expect(general.getByRole("progressbar", { name: "Update progress" })).toHaveAttribute("aria-valuenow", "25");

  await page.evaluate(() => window.__appUpdate.emit({ status: "verifying", version: "1.5.0" }));
  await expect(statusLine).toHaveText("Checking NotePane 1.5.0…");
  await page.evaluate(() => window.__appUpdate.emit({ status: "ready", version: "1.5.0" }));
  await expect(statusLine).toHaveText("NotePane 1.5.0 is ready");
  await expect(general.getByRole("progressbar")).toHaveCount(0);
  await general.getByRole("button", { name: "Restart to update" }).click();
  await expect.poll(() => page.evaluate(() => window.__appUpdate.calls)).toEqual(["install"]);

  await page.keyboard.press("Escape");
  await expect(pill).toBeVisible();
  await expect(pill).toBeEnabled();
  await pill.click();
  await expect.poll(() => page.evaluate(() => window.__appUpdate.calls)).toEqual(["install", "install"]);

  // Restarting: the pill fills again, with no end it can know.
  await page.evaluate(() => window.__appUpdate.emit({ status: "installing", version: "1.5.0" }));
  await expect(headerPill).toHaveText("Restarting…");
  await expect(headerPill).toBeDisabled();
  await expect(headerPill.locator(".gauge")).toHaveClass(/\bis-indeterminate\b/);
});

test("a copy that cannot replace itself offers the release page instead", async ({ page }) => {
  await page.addInitScript(stubUpdateBridge, { updateMode: "self", result: null });
  await page.reload();
  await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
  await page.evaluate(() => window.__appUpdate.emit({ status: "manual", version: "1.5.0" }));
  await page.getByRole("button", { name: "Download NotePane 1.5.0" }).click();
  const general = await openGeneralPage(page);
  await expect(general.getByTestId("update-status")).toHaveText("NotePane 1.5.0 is available");
  await general.getByRole("button", { name: "Download" }).click();
  await expect.poll(() => page.evaluate(() => window.__appUpdate.calls))
    .toEqual(["release 1.5.0", "release 1.5.0"]);
});
