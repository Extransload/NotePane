import { expect, test } from "@playwright/test";
import {
  clickLastEmptyParagraph,
  expectEditorFocused,
  modifierShortcut,
  waitForEditorSelection,
} from "../support/renderer-helpers.mjs";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
});

const editor = (page) => page.locator(".bn-editor");
// The block around the callout's content holds its nested blocks too, and paints the box.
const calloutBox = (callout) =>
  callout.locator("xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' bn-block ')][1]");

async function insertCallout(page) {
  await clickLastEmptyParagraph(page);
  await page.keyboard.type("/callout");
  await expect(page.getByText("Callout", { exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  const callout = editor(page).locator("[data-content-type='callout']").last();
  await expect(callout).toBeVisible();
  // The menu fades out over the editor, and takes the pointer until it is gone.
  await expect(page.locator(".bn-suggestion-menu")).toHaveCount(0);
  return callout;
}

async function openBlockMenuFor(page, callout) {
  // A block that just moved (out of a callout, say) slides into place. Measured mid-slide, the
  // pointer lands where the block was, and BlockNote shows the handles only on the next mousemove.
  await page.waitForFunction(() => document.querySelector(".bn-editor")
    .getAnimations({ subtree: true })
    .every((animation) => animation.playState !== "running" ||
      animation.effect?.getTiming().iterations === Infinity));
  const rect = await callout.boundingBox();
  await page.mouse.move(rect.x + 40, rect.y + rect.height / 2);
  await page.mouse.move(rect.x - 24, rect.y + rect.height / 2);
  await page.locator(".bn-side-menu").getByRole("button", { name: "Open block menu" }).click();
  const blockMenu = page.locator(".bn-drag-handle-menu:visible");
  await expect(blockMenu).toBeVisible();
  return blockMenu;
}

// Puts the caret in `text` at `offset` characters from its start, through the DOM selection.
async function placeCaret(page, text, offset) {
  await editor(page).getByText(text, { exact: true }).evaluate((element, at) => {
    element.closest("[contenteditable]")?.focus();
    const textNode = [...element.childNodes].find((node) => node.nodeType === Node.TEXT_NODE)
      ?? element.firstChild;
    const range = document.createRange();
    range.setStart(textNode, at);
    range.collapse(true);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  }, offset);
  await waitForEditorSelection(page);
}

async function typeCalloutBody(page, title, lines) {
  const callout = await insertCallout(page);
  await page.keyboard.type(title);
  for (const line of lines) {
    await page.keyboard.press("Enter");
    await page.keyboard.type(line);
  }
  return callout;
}

const bodyTexts = (callout) => calloutBox(callout).locator(".bn-block-group .bn-block-content")
  .evaluateAll((elements) => elements.map((element) => element.textContent));

// Runs in the page before the app loads: a desktop bridge that keeps the last saved Markdown.
function stubSavingBridge() {
  const note = {
    id: "callout-note",
    title: "Callout note",
    titleManuallyEdited: false,
    blocksJSON: null,
    markdown: "",
    theme: {},
    seedDemoContent: false,
    editorFontFamily: "Inter",
    trashedAt: null,
    createdAt: 1,
    updatedAt: 1,
  };
  window.__savedMarkdown = "";
  window.blocknoteSticky = {
    getCurrentNoteId: async () => note.id,
    getNote: async () => note,
    listNotes: async () => [note],
    listTrash: async () => [],
    getAppTheme: async () => ({ themeId: "notepane-light", mode: "light" }),
    getLayoutMode: async () => "tabs",
    getEditorPreferences: async () => ({}),
    listFonts: async () => [],
    saveContent: async (payload) => {
      window.__savedMarkdown = payload.markdown;
      return note;
    },
    updateAppearance: async () => undefined,
    listNoteVersions: async () => [],
  };
}

test("inserts a callout from the slash menu and writes inside its box", async ({ page }) => {
  const callout = await insertCallout(page);
  await page.keyboard.type("Remember this");

  await expect(callout).toContainText("Remember this");
  await expect(callout.getByRole("button", { name: "Change callout icon" })).toHaveText("💡");
  expect(await calloutBox(callout).evaluate((element) => getComputedStyle(element).backgroundColor))
    .not.toBe("rgba(0, 0, 0, 0)");
});

test("composes Korean as the first text of a new callout without a stray jamo", async ({ page }) => {
  const callout = await insertCallout(page);
  // The compositions Chrome reports while a Korean IME types 한 and then 글.
  const cdp = await page.context().newCDPSession(page);
  for (const steps of [["ㅎ", "하", "한"], ["ㄱ", "그", "글"]]) {
    for (const text of steps) {
      await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
    }
    await cdp.send("Input.insertText", { text: steps.at(-1) });
  }

  await expect(callout.locator(".bn-inline-content")).toHaveText("한글");
});

test("changes the callout icon from its picker", async ({ page }) => {
  const callout = await insertCallout(page);
  await page.keyboard.type("Careful");
  const iconButton = callout.getByRole("button", { name: "Change callout icon" });

  await iconButton.click();
  const picker = page.getByRole("dialog", { name: "Callout icon" });
  await expect(picker).toBeVisible();
  await picker.getByRole("group", { name: "Suggested" }).getByRole("button", { name: "Warning" }).click();

  await expect(iconButton).toHaveText("⚠️");
  await expect(picker).toHaveCount(0);
  await expect(callout).toContainText("Careful");
});

test("Enter moves the text after the caret into a block inside the callout", async ({ page }) => {
  const callout = await insertCallout(page);
  await page.keyboard.type("TitleTail");
  for (let index = 0; index < "Tail".length; index += 1) {
    await page.keyboard.press("ArrowLeft");
  }
  await waitForEditorSelection(page);

  await page.keyboard.press("Enter");
  await page.keyboard.type("Body ");

  await expect(callout).toHaveText(/^💡\s*Title$/);
  await expect(calloutBox(callout).locator(".bn-block-group [data-content-type='paragraph']").first())
    .toHaveText("Body Tail");
});

test("Enter on an empty line inside the callout leaves the box", async ({ page }) => {
  const callout = await insertCallout(page);
  const box = calloutBox(callout);
  await page.keyboard.type("Title line");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Inside line");
  await expect(box.locator(".bn-block-group").getByText("Inside line", { exact: true })).toBeVisible();

  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Outside line");

  await expect(editor(page).getByText("Outside line", { exact: true })).toBeVisible();
  await expect(box.getByText("Outside line", { exact: true })).toHaveCount(0);
  await expect(callout).toHaveText(/^💡\s*Title line$/);
});

test("Shift+Enter breaks the line inside the callout text", async ({ page }) => {
  const callout = await insertCallout(page);
  await page.keyboard.type("First line");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Second line");

  await expect(callout.locator("br:not(.ProseMirror-trailingBreak)")).toHaveCount(1);
  await expect(callout).toContainText("Second line");
  await expect(calloutBox(callout).locator(".bn-block-group")).toHaveCount(0);
});

test("keeps a list typed inside the callout within its box", async ({ page }) => {
  const callout = await insertCallout(page);
  const box = calloutBox(callout);
  await page.keyboard.type("Checklist");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- first item");

  const item = box.locator("[data-content-type='bulletListItem']");
  await expect(item).toContainText("first item");
  const [boxRect, itemRect] = await Promise.all([box.boundingBox(), item.boundingBox()]);
  expect(itemRect.x).toBeGreaterThanOrEqual(boxRect.x);
  expect(itemRect.y + itemRect.height).toBeLessThanOrEqual(boxRect.y + boxRect.height);
});

test("saves a callout, nested blocks included, as a Markdown quote that starts with its icon", async ({ page }) => {
  await page.addInitScript(stubSavingBridge);
  await page.goto("/");
  await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
  await insertCallout(page);
  await page.keyboard.type("Remember this");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Body line");

  await expect.poll(() => page.evaluate(() => window.__savedMarkdown)).toContain("> Body line");
  expect(await page.evaluate(() => window.__savedMarkdown)).toContain("> 💡 Remember this");
});

test("fills the whole callout box, nested blocks included, with a colour from the block menu", async ({ page }) => {
  const callout = await insertCallout(page);
  const box = calloutBox(callout);
  await page.keyboard.type("Coloured callout");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Nested line");

  const blockMenu = await openBlockMenuFor(page, callout);
  await blockMenu.getByRole("menuitem", { name: "Colors" }).click();
  await page.locator(".notepane-block-menu-subpanel[data-panel='colors']:visible")
    .locator("[data-color-kind='background'][data-color-value='blue']")
    .click();

  await expect(callout).toHaveAttribute("data-background-color", "blue");
  // Polled, because the fill eases from the default colour to the picked one.
  await expect.poll(() => box.evaluate((element) => {
    const probe = document.createElement("div");
    probe.style.background = "var(--notepane-editor-blue-bg)";
    element.append(probe);
    const blue = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      box: getComputedStyle(element).backgroundColor === blue,
      content: getComputedStyle(element.querySelector("[data-content-type='callout']")).backgroundColor,
    };
  })).toEqual({ box: true, content: "rgba(0, 0, 0, 0)" });
  await expect(box.getByText("Nested line", { exact: true })).toBeVisible();
});

test("copies a callout block with its icon", async ({ page }) => {
  const callout = await insertCallout(page);
  await page.keyboard.type("Copied callout");
  await callout.getByRole("button", { name: "Change callout icon" }).click();
  await page.getByRole("dialog", { name: "Callout icon" })
    .getByRole("group", { name: "Suggested" })
    .getByRole("button", { name: "Warning" })
    .click();

  await openBlockMenuFor(page, callout);
  await page.evaluate(() => {
    window.__copiedCallout = new DataTransfer();
    document.querySelector(".bn-editor").dispatchEvent(
      new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: window.__copiedCallout }),
    );
  });
  await page.keyboard.press("Escape");
  // Into the box on a new line, then out of it below the callout.
  await callout.getByText("Copied callout", { exact: true }).click();
  await page.keyboard.press("End");
  await waitForEditorSelection(page);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.evaluate(() => {
    document.querySelector(".bn-editor").dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: window.__copiedCallout }),
    );
  });

  const callouts = editor(page).locator("[data-content-type='callout']");
  await expect(callouts).toHaveCount(2);
  await expect(callouts.last()).toContainText("Copied callout");
  await expect(callouts.last().getByRole("button", { name: "Change callout icon" })).toHaveText("⚠️");
});

// The blocks of the note from the one whose text is `firstText`, as a tree: each block's type and
// text, a callout's icons and background colour, and its nested blocks.
function outlineFrom(page, firstText) {
  return editor(page).evaluate((root, first) => {
    const read = (group) => [...group.children]
      .filter((element) => element.classList.contains("bn-block-outer"))
      .map((outer) => {
        const block = outer.querySelector(":scope > .bn-block");
        // A React block's content sits in its renderer's element.
        const content = block?.querySelector(
          ":scope > .bn-block-content, :scope > .react-renderer > .bn-block-content",
        );
        // Blocks of other kinds, such as columns, come before the ones a test writes.
        if (!content) {
          return { type: "other", text: "" };
        }
        const entry = {
          type: content.dataset.contentType,
          text: content.querySelector(".bn-inline-content")?.textContent ?? "",
        };
        if (entry.type === "callout") {
          entry.icons = [...content.querySelectorAll(".notepane-callout-icon")].map((icon) => icon.textContent);
          entry.background = content.dataset.backgroundColor ?? "default";
        }
        const children = block.querySelector(":scope > .bn-block-group");
        if (children) {
          entry.children = read(children);
        }
        return entry;
      });
    const blocks = read(root.querySelector(".bn-block-group"));
    return blocks.slice(blocks.findIndex((block) => block.text === first));
  }, firstText);
}

const warningCallout = (title, children) => ({
  type: "callout", text: title, icons: ["⚠️"], background: "default", children,
});
const paragraphBlock = (text) => ({ type: "paragraph", text });

async function pickSuggestedIcon(page, callout, name) {
  const picker = await openIconPicker(page, callout);
  await picker.getByRole("group", { name: "Suggested" }).getByRole("button", { name }).click();
  await expect(picker).toHaveCount(0);
}

// A callout "Tip" with a ⚠️ icon and a nested "Body line", then a paragraph `after` below it; the
// callout is copied from its block menu.
async function copyTipCallout(page, after) {
  const callout = await insertCallout(page);
  await pickSuggestedIcon(page, callout, "Warning");
  await page.keyboard.type("Tip");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Body line");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type(after);
  await openBlockMenuFor(page, callout);
  await page.evaluate(() => {
    window.__copiedCallout = new DataTransfer();
    document.querySelector(".bn-editor").dispatchEvent(
      new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: window.__copiedCallout }),
    );
  });
  await page.keyboard.press("Escape");
  await expect(page.locator(".bn-drag-handle-menu:visible")).toHaveCount(0);
  return callout;
}

const pasteCopiedCallout = (page) => page.evaluate(() => {
  document.querySelector(".bn-editor").dispatchEvent(
    new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: window.__copiedCallout }),
  );
});

test("pastes a copied callout between the two halves of a line, the text after the caret staying out of it", async ({ page }) => {
  await copyTipCallout(page, "before after");
  const original = await outlineFrom(page, "Tip");
  await placeCaret(page, "before after", "before ".length);

  await pasteCopiedCallout(page);

  const pasted = [
    warningCallout("Tip", [paragraphBlock("Body line")]),
    paragraphBlock("before "),
    warningCallout("Tip", [paragraphBlock("Body line")]),
    paragraphBlock("after"),
  ];
  await expect.poll(() => outlineFrom(page, "Tip").then((blocks) => blocks.slice(0, 4))).toEqual(pasted);
  await page.keyboard.press(modifierShortcut("z"));
  await expect.poll(() => outlineFrom(page, "Tip")).toEqual(original);
  await page.keyboard.press(modifierShortcut("Shift+z"));
  await expect.poll(() => outlineFrom(page, "Tip").then((blocks) => blocks.slice(0, 4))).toEqual(pasted);
});

test("pastes a copied callout at the start of a line above that line", async ({ page }) => {
  await copyTipCallout(page, "Below");
  await placeCaret(page, "Below", 0);

  await pasteCopiedCallout(page);

  await expect.poll(() => outlineFrom(page, "Tip").then((blocks) => blocks.slice(0, 3))).toEqual([
    warningCallout("Tip", [paragraphBlock("Body line")]),
    warningCallout("Tip", [paragraphBlock("Body line")]),
    paragraphBlock("Below"),
  ]);
});

test("pastes a copied callout into a callout's text first in its body, without splitting off a second icon", async ({ page }) => {
  await copyTipCallout(page, "Below");
  await placeCaret(page, "Tip", "Ti".length);

  await pasteCopiedCallout(page);

  await expect.poll(() => outlineFrom(page, "Ti").then((blocks) => blocks.slice(0, 2))).toEqual([
    warningCallout("Ti", [
      warningCallout("Tip", [paragraphBlock("Body line")]),
      paragraphBlock("p"),
      paragraphBlock("Body line"),
    ]),
    paragraphBlock("Below"),
  ]);
});

test("pastes a callout copied as Markdown back as a callout, its icon not repeated in its text", async ({ page }) => {
  await copyTipCallout(page, "Last");
  await placeCaret(page, "Last", "Last".length);
  const markdown = await page.evaluate(() => window.__copiedCallout.getData("text/plain"));
  expect(markdown).toBe("> ⚠️ Tip\n> \n> Body line");

  await page.evaluate((text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    document.querySelector(".bn-editor").dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
    );
  }, markdown);

  await expect.poll(() => outlineFrom(page, "Tip").then((blocks) => blocks.slice(0, 3))).toEqual([
    warningCallout("Tip", [paragraphBlock("Body line")]),
    paragraphBlock("Last"),
    warningCallout("Tip", [paragraphBlock("Body line")]),
  ]);
});

// Ends the line `text` and leaves the box below its callout with Enter twice.
async function leaveCalloutBelow(page, text) {
  await placeCaret(page, text, text.length);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
}

async function insertCalloutHere(page) {
  await page.keyboard.type("/callout");
  await expect(page.getByText("Callout", { exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.locator(".bn-suggestion-menu")).toHaveCount(0);
}

test("a new callout takes the icon and background colour last given to a callout", async ({ page }) => {
  await insertCallout(page);
  await page.keyboard.type("First");
  const first = editor(page).locator("[data-content-type='callout']").filter({ hasText: "First" }).first();
  await pickSuggestedIcon(page, first, "Warning");
  const blockMenu = await openBlockMenuFor(page, first);
  await blockMenu.getByRole("menuitem", { name: "Colors" }).click();
  await page.locator(".notepane-block-menu-subpanel[data-panel='colors']:visible")
    .locator("[data-color-kind='background'][data-color-value='blue']")
    .click();
  await page.keyboard.press("Escape");
  await expect(first).toHaveAttribute("data-background-color", "blue");
  await expect(page.locator(".bn-drag-handle-menu")).toHaveCount(0);

  await leaveCalloutBelow(page, "First");
  await insertCalloutHere(page);
  await page.keyboard.type("Second");
  const second = editor(page).locator("[data-content-type='callout']").filter({ hasText: "Second" });
  await expect(second.getByRole("button", { name: "Change callout icon" })).toHaveText("⚠️");
  await expect(second).toHaveAttribute("data-background-color", "blue");

  // Removing the icon is remembered too.
  const picker = await openIconPicker(page, second);
  await picker.getByRole("button", { name: "Remove" }).click();
  await expect(second.getByRole("button", { name: "Change callout icon" })).toHaveCount(0);
  await leaveCalloutBelow(page, "Second");
  await insertCalloutHere(page);
  await page.keyboard.type("Third");
  const third = editor(page).locator("[data-content-type='callout']").filter({ hasText: "Third" });
  await expect(third).toHaveAttribute("data-background-color", "blue");
  await expect(third.getByRole("button", { name: "Change callout icon" })).toHaveCount(0);

  // Turn into makes a callout in the same style.
  await leaveCalloutBelow(page, "Third");
  await page.keyboard.type("Turned");
  const turned = editor(page).getByText("Turned", { exact: true });
  const turnMenu = await openBlockMenuFor(page, turned);
  await turnMenu.getByRole("menuitem", { name: "Turn into" }).click();
  await page.locator(".notepane-block-menu-subpanel[data-panel='turn-into']:visible")
    .getByRole("menuitem", { name: "Callout" })
    .click();
  const turnedCallout = editor(page).locator("[data-content-type='callout']").filter({ hasText: "Turned" });
  await expect(turnedCallout).toHaveAttribute("data-background-color", "blue");
  await expect(turnedCallout.getByRole("button", { name: "Change callout icon" })).toHaveCount(0);
  // The block menu fades out before the next one opens.
  await expect(page.locator(".bn-drag-handle-menu")).toHaveCount(0);

  // A pasted callout keeps its own style.
  await openBlockMenuFor(page, first);
  await page.evaluate(() => {
    window.__copiedCallout = new DataTransfer();
    document.querySelector(".bn-editor").dispatchEvent(
      new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: window.__copiedCallout }),
    );
  });
  await page.keyboard.press("Escape");
  await leaveCalloutBelow(page, "Turned");
  await pasteCopiedCallout(page);
  const callouts = editor(page).locator("[data-content-type='callout']").filter({ hasText: "First" });
  await expect(callouts).toHaveCount(2);
  await expect(callouts.last().getByRole("button", { name: "Change callout icon" })).toHaveText("⚠️");
});

test("Enter on an empty line between nested blocks adds a line and keeps the rest in the box", async ({ page }) => {
  const callout = await typeCalloutBody(page, "Title", ["First", "Second"]);
  await placeCaret(page, "First", "First".length);

  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Middle");

  await expect.poll(() => bodyTexts(callout)).toEqual(["First", "", "Middle", "Second"]);
});

test("Backspace at the start of the first nested line joins it to the callout text", async ({ page }) => {
  const callout = await typeCalloutBody(page, "Title", ["Body", "Second"]);
  await placeCaret(page, "Body", 0);

  await page.keyboard.press("Backspace");
  await page.keyboard.type("+");

  await expect(callout).toHaveText(/^💡\s*Title\+Body$/);
  await expect.poll(() => bodyTexts(callout)).toEqual(["Second"]);
});

test("Backspace at the start of a later nested line joins it to the line above inside the box", async ({ page }) => {
  const callout = await typeCalloutBody(page, "Title", ["First", "Second", "Third"]);
  await placeCaret(page, "Second", 0);

  await page.keyboard.press("Backspace");
  await page.keyboard.type("+");

  await expect.poll(() => bodyTexts(callout)).toEqual(["First+Second", "Third"]);
  await expect(callout).toHaveText(/^💡\s*Title$/);
});

test("Backspace at the start of a nested line joins it to the end of the nested block above", async ({ page }) => {
  const callout = await typeCalloutBody(page, "Title", ["First"]);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Child");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.type("Second");
  await expect.poll(() => bodyTexts(callout)).toEqual(["First", "Child", "Second"]);
  await placeCaret(page, "Second", 0);

  await page.keyboard.press("Backspace");
  await page.keyboard.type("+");

  await expect.poll(() => bodyTexts(callout)).toEqual(["First", "Child+Second"]);
});

test("keeps the handle of a line inside the callout on that line", async ({ page }) => {
  const callout = await typeCalloutBody(page, "Title", ["One", "Two"]);
  const two = editor(page).locator(".bn-block-content").filter({ hasText: /^Two$/ });

  const blockMenu = await openBlockMenuFor(page, two);
  await blockMenu.getByRole("menuitem", { name: "Delete" }).click();

  await expect.poll(() => bodyTexts(callout)).toEqual(["One"]);
  await expect(callout).toHaveText(/^💡\s*Title$/);
});

test("Enter at the start of the callout text opens a line above the callout", async ({ page }) => {
  const callout = await insertCallout(page);
  await page.keyboard.type("Title");
  await placeCaret(page, "Title", 0);

  await page.keyboard.press("Enter");

  await expect(callout).toHaveText(/^💡\s*Title$/);
  await expect(calloutBox(callout).locator(".bn-block-group")).toHaveCount(0);
  const previous = await callout.evaluate((element) => {
    const block = element.closest(".bn-block-outer").previousElementSibling;
    const content = block?.querySelector(".bn-block-content");
    return { type: content?.dataset.contentType, text: content?.textContent };
  });
  expect(previous).toEqual({ type: "paragraph", text: "" });
});

test("Enter with a selection that runs past the callout keeps the outside text outside", async ({ page }) => {
  const callout = await insertCallout(page);
  await page.keyboard.type("Tip");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Outside");
  await editor(page).evaluate((root) => {
    const textOf = (text) => [...root.querySelectorAll("[data-content-type] *")]
      .find((element) => element.textContent === text && element.firstChild?.nodeType === Node.TEXT_NODE)
      .firstChild;
    const range = document.createRange();
    range.setStart(textOf("Tip"), 2);
    range.setEnd(textOf("Outside"), 2);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  });
  await waitForEditorSelection(page);

  await page.keyboard.press("Enter");

  await expect(callout).toHaveText(/^💡\s*Ti$/);
  await expect(calloutBox(callout).locator(".bn-block-group")).toHaveCount(0);
  await expect(editor(page).getByText("tside", { exact: true })).toBeVisible();
});

test("Escape closes the icon picker and leaves the caret in the callout", async ({ page }) => {
  const callout = await insertCallout(page);
  await page.keyboard.type("Typing");
  await callout.getByRole("button", { name: "Change callout icon" }).click();
  const picker = page.getByRole("dialog", { name: "Callout icon" });
  await expect(picker).toBeVisible();
  await expect(picker.getByLabel("Filter emoji")).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await page.keyboard.type(" on");

  await expect(callout).toContainText("Typing on");
});

test("tints a callout that is part of a block selection", async ({ page }) => {
  await clickLastEmptyParagraph(page);
  await page.keyboard.type("Before the callout");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/callout");
  await expect(page.getByText("Callout", { exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Selected callout");
  const callout = editor(page).locator("[data-content-type='callout']").last();
  const box = calloutBox(callout);
  const unselected = await box.evaluate((element) => getComputedStyle(element).backgroundImage);

  const editorRect = await editor(page).boundingBox();
  const beforeRect = await editor(page).getByText("Before the callout", { exact: true }).boundingBox();
  const calloutRect = await callout.boundingBox();
  await page.mouse.move(editorRect.x + editorRect.width - 20, beforeRect.y + 2);
  await page.mouse.down();
  await page.mouse.move(editorRect.x + editorRect.width / 2, calloutRect.y + calloutRect.height - 2, { steps: 10 });
  await page.mouse.up();

  await expect(callout.locator("xpath=ancestor::*[@data-block-selected='true'][1]")).toHaveCount(1);
  await expect.poll(() => box.evaluate((element) => getComputedStyle(element).backgroundImage))
    .not.toBe(unselected);
});

test("lines the callout box up with the text of the blocks around it", async ({ page }) => {
  await clickLastEmptyParagraph(page);
  await page.keyboard.type("Paragraph above");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/callout");
  await expect(page.getByText("Callout", { exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Aligned callout");
  const callout = editor(page).locator("[data-content-type='callout']").last();

  const geometry = await callout.evaluate((element) => {
    const paragraph = [...document.querySelectorAll(".bn-editor [data-content-type='paragraph']")]
      .find((candidate) => candidate.textContent === "Paragraph above");
    const box = element.closest(".bn-block").getBoundingClientRect();
    const text = paragraph.getBoundingClientRect();
    const icon = element.querySelector(".notepane-callout-icon").getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(element.querySelector(".notepane-callout-content"));
    const line = range.getClientRects()[0];
    return {
      left: Math.round(box.left - text.left),
      right: Math.round(box.right - text.right),
      iconOffset: Math.round((icon.top + icon.height / 2) - (line.top + line.height / 2)),
    };
  });
  expect(geometry).toEqual({ left: 0, right: 0, iconOffset: 0 });
});

const openIconPicker = async (page, callout) => {
  await callout.getByRole("button", { name: "Change callout icon" }).click();
  const picker = page.getByRole("dialog", { name: "Callout icon" });
  await expect(picker).toBeVisible();
  return picker;
};

test("finds an emoji by name in the icon picker", async ({ page }) => {
  const callout = await insertCallout(page);
  await page.keyboard.type("Ship it");
  const picker = await openIconPicker(page, callout);

  await picker.getByLabel("Filter emoji").fill("rocket");
  await picker.getByRole("group", { name: "Results" }).getByRole("button", { name: "Rocket" }).click();

  await expect(picker).toHaveCount(0);
  await expect(callout.getByRole("button", { name: "Change callout icon" })).toHaveText("🚀");
  await expect(callout).toContainText("Ship it");
});

test("picks a random emoji and lists it under recent icons", async ({ page }) => {
  const callout = await insertCallout(page);
  let picker = await openIconPicker(page, callout);
  await expect(picker.getByRole("group", { name: "Smileys & People" })).toBeVisible();
  // The first emoji of the first category.
  await page.evaluate(() => {
    Math.random = () => 0;
  });

  await picker.getByRole("button", { name: "Random emoji" }).click();
  await expect(callout.getByRole("button", { name: "Change callout icon" })).toHaveText("😀");

  picker = await openIconPicker(page, callout);
  await expect(picker.getByRole("group", { name: "Recent" }).getByRole("button", { name: "Grinning Face" }))
    .toBeVisible();
});

test("removes the icon and adds one back from the block menu", async ({ page }) => {
  const callout = await insertCallout(page);
  await page.keyboard.type("No icon yet");
  const picker = await openIconPicker(page, callout);

  await picker.getByRole("button", { name: "Remove" }).click();
  await expect(callout.getByRole("button", { name: "Change callout icon" })).toHaveCount(0);
  await expect(callout).toHaveText("No icon yet");

  const blockMenu = await openBlockMenuFor(page, callout);
  await blockMenu.getByRole("menuitem", { name: "Edit icon" }).click();
  const reopened = page.getByRole("dialog", { name: "Callout icon" });
  await expect(reopened).toBeVisible();
  await reopened.getByRole("group", { name: "Suggested" }).getByRole("button", { name: "Pin" }).click();

  await expect(callout.getByRole("button", { name: "Change callout icon" })).toHaveText("📌");
});

test("uses an uploaded image as the icon", async ({ page }) => {
  const callout = await insertCallout(page);
  const picker = await openIconPicker(page, callout);
  await picker.getByRole("tab", { name: "Upload" }).click();

  // A 1x1 transparent PNG.
  await picker.getByLabel("Icon image file").setInputFiles({
    name: "icon.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
      "base64",
    ),
  });

  await expect(picker).toHaveCount(0);
  await expect(callout.getByRole("button", { name: "Change callout icon" }).locator("img"))
    .toHaveAttribute("src", /^data:image\/png/);
});

// Drags `text`'s block by its side-menu handle and releases it at `target`'s point.
async function dragBlockTo(page, text, targetPoint) {
  const source = editor(page).getByText(text, { exact: true });
  const sourceBox = await source.boundingBox();
  await page.mouse.move(sourceBox.x + 10, sourceBox.y + sourceBox.height / 2);
  const handle = page.locator(".bn-side-menu [data-test='dragHandle']");
  await expect(handle).toBeVisible();
  const handleBox = await handle.boundingBox();
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetPoint.x, targetPoint.y, { steps: 12 });
  await page.mouse.up();
}

async function calloutWithOutsideParagraph(page, title, nested, outside) {
  const callout = await typeCalloutBody(page, title, nested);
  // A new line in the box, then Enter on it leaves the box.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type(outside);
  await expect(calloutBox(callout).getByText(outside, { exact: true })).toHaveCount(0);
  return callout;
}

test("drops a dragged block into an empty callout from its own line", async ({ page }) => {
  const callout = await calloutWithOutsideParagraph(page, "Box", [], "Dragged");
  const line = await callout.boundingBox();

  await dragBlockTo(page, "Dragged", { x: line.x + line.width / 2, y: line.y + line.height / 2 });

  await expect.poll(() => bodyTexts(callout)).toEqual(["Dragged"]);
  await expect(editor(page).getByText("Dragged", { exact: true })).toHaveCount(1);
});

test("drops a dragged block into a callout from the padding below its line", async ({ page }) => {
  // ProseMirror's own drop would put the block after the callout, outside the box.
  const callout = await calloutWithOutsideParagraph(page, "Box", [], "Dragged");
  const box = await calloutBox(callout).boundingBox();

  await dragBlockTo(page, "Dragged", { x: box.x + box.width / 2, y: box.y + box.height - 3 });

  await expect.poll(() => bodyTexts(callout)).toEqual(["Dragged"]);
});

test("drops a dragged block first in a callout's body from its own line", async ({ page }) => {
  const callout = await calloutWithOutsideParagraph(page, "Box", ["Inside"], "Dragged");
  const line = await callout.boundingBox();

  await dragBlockTo(page, "Dragged", { x: line.x + line.width / 2, y: line.y + line.height / 2 });

  await expect.poll(() => bodyTexts(callout)).toEqual(["Dragged", "Inside"]);
});

test("drops a dragged block beside the nested block it is level with in the box's padding", async ({ page }) => {
  const callout = await calloutWithOutsideParagraph(page, "Box", ["One", "Two"], "Dragged");
  const box = await calloutBox(callout).boundingBox();
  const one = await editor(page).getByText("One", { exact: true }).boundingBox();

  // The upper half of One's row, in the box's right padding, clear of the side menu on the left.
  await dragBlockTo(page, "Dragged", { x: box.x + box.width - 6, y: one.y + 2 });

  await expect.poll(() => bodyTexts(callout)).toEqual(["Dragged", "One", "Two"]);
});

// Opens a note that holds `blocks` through a desktop bridge stub, so the undo history starts empty.
async function openNoteWith(page, blocks) {
  await page.addInitScript((blocksJSON) => {
    const note = {
      id: "seeded-note",
      title: "Seeded note",
      titleManuallyEdited: false,
      blocksJSON,
      markdown: "",
      theme: {},
      seedDemoContent: false,
      editorFontFamily: "Inter",
      trashedAt: null,
      createdAt: 1,
      updatedAt: 1,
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
      saveContent: async () => note,
      updateAppearance: async () => undefined,
      listNoteVersions: async () => [],
    };
  }, JSON.stringify(blocks));
  await page.goto("/");
  await expect(page.getByTestId("sticky-editor-surface")).toBeVisible();
}

const boxWithLines = (lines) => ({
  type: "callout",
  props: { icon: "💡" },
  content: "Box",
  children: lines.map((line) => ({ type: "paragraph", content: line })),
});

test("keeps the editor focused after a block drag, so Cmd+Z undoes the move", async ({ page }) => {
  const callout = await calloutWithOutsideParagraph(page, "Box", ["Inside"], "Dragged");
  // The last typing is not next to the dragged line, so the move is an undo step of its own.
  await page.keyboard.press("Enter");
  await page.keyboard.type("Last");
  const line = await callout.boundingBox();

  await dragBlockTo(page, "Dragged", { x: line.x + line.width / 2, y: line.y + line.height / 2 });
  await expect.poll(() => bodyTexts(callout)).toEqual(["Dragged", "Inside"]);

  // BlockNote blurs the editor when the drag ends.
  await expectEditorFocused(page);
  await page.keyboard.press(modifierShortcut("Z"));
  await expect.poll(() => bodyTexts(callout)).toEqual(["Inside"]);
  await expect(editor(page).getByText("Dragged", { exact: true })).toHaveCount(1);
  await expect(editor(page).getByText("Last", { exact: true })).toHaveCount(1);
});

// Drops a PNG file at `point`, as the operating system does.
async function dropImageFile(page, point) {
  await page.evaluate((at) => {
    const bytes = Uint8Array.from(
      atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8Dwn4GBgYGJAQoAKg4DAZbI8WEAAAAASUVORK5CYII="),
      (character) => character.charCodeAt(0),
    );
    const data = new DataTransfer();
    data.items.add(new File([bytes], "photo.png", { type: "image/png" }));
    const target = document.elementFromPoint(at.x, at.y);
    for (const type of ["dragenter", "dragover", "drop"]) {
      target.dispatchEvent(new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: at.x,
        clientY: at.y,
        dataTransfer: data,
      }));
    }
  }, point);
}

const bodyTypes = (callout) => calloutBox(callout).locator(".bn-block-group .bn-block-content")
  .evaluateAll((elements) => elements.map((element) => element.dataset.contentType));

test("drops an image file first in a callout's body from its own line", async ({ page }) => {
  // BlockNote's own file drop would put it above the callout.
  await openNoteWith(page, [boxWithLines(["One"]), { type: "paragraph", content: "After" }]);
  const callout = editor(page).locator("[data-content-type='callout']");
  const line = await callout.boundingBox();

  await dropImageFile(page, { x: line.x + line.width / 2, y: line.y + line.height / 2 });

  await expect.poll(() => bodyTypes(callout)).toEqual(["image", "paragraph"]);
  await expect(calloutBox(callout).locator("img.bn-visual-media"))
    .toHaveAttribute("src", /^data:image\/png/);
});

test("drops an image file beside a nested line or last in the body from the callout's padding", async ({ page }) => {
  await openNoteWith(page, [boxWithLines(["One", "Two"]), { type: "paragraph", content: "After" }]);
  const callout = editor(page).locator("[data-content-type='callout']");
  const box = await calloutBox(callout).boundingBox();
  const two = await editor(page).getByText("Two", { exact: true }).boundingBox();

  // The upper half of Two's row, in the box's right padding.
  await dropImageFile(page, { x: box.x + box.width - 6, y: two.y + 2 });
  await expect.poll(() => bodyTypes(callout)).toEqual(["paragraph", "image", "paragraph"]);

  // The dropped image rises in from a few pixels lower, over the padding the next drop aims at.
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter((animation) => animation.animationName === "notepaneBlockEnter")
    .map((animation) => animation.finished)));
  const grownBox = await calloutBox(callout).boundingBox();
  await dropImageFile(page, { x: grownBox.x + grownBox.width / 2, y: grownBox.y + grownBox.height - 3 });
  await expect.poll(() => bodyTypes(callout)).toEqual(["paragraph", "image", "paragraph", "image"]);
});

test("lines up a callout's nested blocks with its text when it has no icon, their handles outside the box", async ({ page }) => {
  await openNoteWith(page, [
    { type: "callout", props: { icon: "" }, content: "Box", children: [{ type: "paragraph", content: "Inside" }] },
    { type: "paragraph", content: "After" },
  ]);
  const callout = editor(page).locator("[data-content-type='callout']");
  const left = (text) => editor(page).getByText(text, { exact: true })
    .evaluate((element) => element.getBoundingClientRect().left);
  await expect.poll(async () => Math.round(await left("Inside") - await left("Box"))).toBe(0);

  // The + and six dots of a nested line sit outside the box, not across its edge.
  const inside = await editor(page).getByText("Inside", { exact: true }).boundingBox();
  await page.mouse.move(inside.x + 20, inside.y + inside.height / 2);
  const sideMenu = page.locator(".bn-side-menu");
  await expect(sideMenu).toBeVisible();
  const box = await calloutBox(callout).boundingBox();
  const menu = await sideMenu.boundingBox();
  expect(menu.x + menu.width).toBeLessThanOrEqual(box.x + 1);
  expect(menu.y).toBeGreaterThan(box.y);
});

test("pastes a copied file at the end of a callout's text first in its body, the callout staying whole", async ({ page }) => {
  await openNoteWith(page, [
    boxWithLines(["One"]),
    { type: "file", props: { url: "https://example.com/key.jks", name: "key.jks" } },
  ]);
  await editor(page).getByText("key.jks").click();
  await page.evaluate(() => {
    window.__copiedFile = new DataTransfer();
    document.querySelector(".bn-editor").dispatchEvent(
      new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: window.__copiedFile }),
    );
  });
  await placeCaret(page, "Box", 3);

  await page.evaluate(() => {
    document.querySelector(".bn-editor").dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: window.__copiedFile }),
    );
  });

  const callout = editor(page).locator("[data-content-type='callout']");
  await expect.poll(() => bodyTypes(callout)).toEqual(["file", "paragraph"]);
  await expect(callout).toHaveCount(1);
  await expect(callout).toHaveText(/^💡\s*Box$/);
  await expect(editor(page).locator("[data-content-type='file']")).toHaveCount(2);
});
