import { deflateRawSync } from "node:zlib";
import { expect, test } from "@playwright/test";
import { modifierShortcut } from "../support/renderer-helpers.mjs";

// Settings › AI (src/ui/aiPreferences.jsx, docs/ai.md) against a fake `window.blocknoteSticky.ai`
// that answers as the main process does: connections by family, a key checked before it is
// saved, ChatGPT's sign-in waiting for the browser, a local server found or not, and the model
// picker across every ready connection.

// Runs in the page (addInitScript), so it can use nothing from this module.
// `options.enabled` turns AI on with a Claude model picked.
function installFakeBridge(options = {}) {
  const now = Date.now();
  const props = { backgroundColor: "default", textColor: "default", textAlignment: "left" };
  const block = (id, text, type = "paragraph", extra = {}) => ({
    id,
    type,
    props: { ...props, ...extra },
    content: text ? [{ type: "text", text, styles: {} }] : [],
    children: [],
  });
  const note = {
    id: "todo",
    title: "Launch plan",
    titleManuallyEdited: true,
    blocksJSON: JSON.stringify([
      block("h1", "Launch plan", "heading", { level: 1, isToggleable: false }),
      block("p1", "We meet Mina on Friday to book the venue."),
      block("p2", "teh draft is redy"),
      block("p3", ""),
    ]),
    markdown: "",
    theme: {},
    seedDemoContent: false,
    editorFontFamily: "Inter",
    // `options.openFolderId` puts the open note in that folder.
    folderId: options.openFolderId ?? null,
    tags: [],
    trashedAt: null,
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
    bodyHash: "h1",
  };
  const calls = [];
  const statusListeners = new Set();
  const status = {
    enabled: options.enabled === true,
    model: options.enabled ? { provider: "anthropic", model: "claude-sonnet-5" } : null,
    tokens: options.tokens ?? {},
    families: [
      { id: "gpt", label: "GPT · OpenAI" },
      { id: "claude", label: "Claude · Anthropic" },
      { id: "gemini", label: "Gemini · Google" },
      { id: "local", label: "On this computer" },
    ],
    connections: [
      { id: "chatgpt", family: "gpt", label: "ChatGPT", kind: "signin", efforts: ["low", "medium", "high"], defaultEffort: "medium" },
      { id: "anthropic", family: "claude", label: "API key", kind: "key", keyUrl: "https://platform.claude.com/settings/keys", efforts: ["off", "low", "medium", "high"], defaultEffort: "off" },
      { id: "gemini", family: "gemini", label: "API key", kind: "key", keyUrl: "https://aistudio.google.com/apikey", termsUrl: "https://ai.google.dev/gemini-api/terms", efforts: ["low", "medium", "high"], defaultEffort: "low" },
      { id: "ollama", family: "local", label: "Ollama", kind: "local", efforts: [], defaultEffort: null },
      { id: "lmstudio", family: "local", label: "LM Studio", kind: "local", efforts: [], defaultEffort: null },
    ],
    effort: { chatgpt: "medium", anthropic: "off", gemini: "low" },
    providers: {
      chatgpt: { ready: false, signedIn: false, account: null, loginPending: false, lastError: null },
      anthropic: { ready: false, hasKey: false },
      gemini: { ready: false, hasKey: false },
      ollama: { ready: null, url: "http://localhost:11434/v1", defaultUrl: "http://localhost:11434/v1" },
      lmstudio: { ready: null, url: "http://localhost:1234/v1", defaultUrl: "http://localhost:1234/v1" },
    },
  };
  const snapshot = () => JSON.parse(JSON.stringify(status));
  const broadcast = () => {
    for (const listener of statusListeners) {
      listener(snapshot());
    }
  };
  const models = {
    chatgpt: [{ id: "gpt-5.6", name: "GPT-5.6" }, { id: "gpt-5.6-mini", name: "GPT-5.6 mini" }],
    anthropic: [{ id: "claude-sonnet-5", name: "Claude Sonnet 5" }],
    ollama: [{ id: "llama3:8b", name: "llama3:8b" }],
  };
  const cancelled = new Set();
  window.fakeAi = {
    calls,
    status,
    // What the next answers say: { chunks, hold, usage } streamed as text pieces (and the
    // tokens they took), or { error }.
    answers: [],
    set(path, patch) {
      Object.assign(status.providers[path], patch);
      broadcast();
    },
  };
  window.blocknoteSticky = {
    platform: "darwin",
    getCurrentNoteId: async () => "todo",
    getNote: async () => ({ ...note }),
    // `options.workspace` adds { notes, trash, folders } for Organize notes.
    listNotes: async () => [{ ...note }, ...(options.workspace?.notes ?? []).map((extra, index) => ({ ...note, ...extra, sortOrder: index + 1 }))],
    listTrash: async () => (options.workspace?.trash ?? []).map((extra) => ({ ...note, ...extra })),
    listFolders: async () => options.workspace?.folders ?? [],
    activateNote: async () => ({ ...note }),
    setNoteAiExcluded: async ({ noteId, excluded }) => {
      calls.push(["setNoteAiExcluded", noteId, excluded]);
      if (noteId !== note.id) {
        return null;
      }
      if (excluded) {
        note.aiExcluded = true;
      } else {
        delete note.aiExcluded;
      }
      return { ...note };
    },
    applyNoteBatch: async (ops) => {
      calls.push(["applyNoteBatch", ops]);
      return { undo: [{ type: "undo-of", count: ops.length }], created: [], activeNote: { ...note } };
    },
    getAppTheme: async () => ({ themeId: "notepane-light", mode: "light" }),
    getLayoutMode: async () => "tabs",
    getEditorPreferences: async () => ({}),
    listFonts: async () => [],
    updateAppearance: async () => undefined,
    listNoteVersions: async () => [],
    saveContent: async () => ({ ...note }),
    onNotesChanged: () => () => {},
    ai: {
      getStatus: async () => {
        calls.push(["getStatus"]);
        return { ok: true, value: snapshot() };
      },
      onStatus: (callback) => {
        statusListeners.add(callback);
        return () => statusListeners.delete(callback);
      },
      configure: async (patch) => {
        calls.push(["configure", patch]);
        if (typeof patch.enabled === "boolean") {
          status.enabled = patch.enabled;
        }
        if ("model" in patch) {
          status.model = patch.model;
        }
        if (patch.effort) {
          status.effort[patch.effort.provider] = patch.effort.value;
        }
        broadcast();
        return { ok: true, value: snapshot() };
      },
      setKey: async (provider, key) => {
        calls.push(["setKey", provider, key]);
        if (key === "sk-wrong") {
          return { ok: false, error: { code: "ai_provider_error", message: "AI provider error (401): invalid x-api-key" } };
        }
        status.providers[provider] = { ready: key !== null, hasKey: key !== null };
        broadcast();
        return { ok: true, value: snapshot() };
      },
      models: async (provider) => {
        calls.push(["models", provider]);
        if (provider === "lmstudio" || (provider === "ollama" && !window.fakeAi.ollamaRunning)) {
          return { ok: false, error: { code: "ai_network", message: "Could not reach the AI provider" } };
        }
        return { ok: true, value: models[provider] ?? [] };
      },
      usage: async (provider) => ({
        ok: true,
        value: provider === "chatgpt"
          ? { account: null, windows: [{ kind: "five_hour", minutes: 300, usedPercent: 66, resetsAt: Math.floor(Date.now() / 1000) + 6720 }], asOf: 1 }
          : { account: null, windows: [], asOf: null },
      }),
      chatgptLogin: async (options) => {
        calls.push(["chatgptLogin", options]);
        status.providers.chatgpt.loginPending = true;
        broadcast();
        return { ok: true };
      },
      chatgptCancel: async () => {
        calls.push(["chatgptCancel"]);
        status.providers.chatgpt.loginPending = false;
        broadcast();
        return { ok: true };
      },
      chatgptLogout: async () => ({ ok: true }),
      ask: async ({ requestId, system, user, messages }, onEvent) => {
        calls.push(["ask", messages ? { system, messages } : { system, user }]);
        const plan = window.fakeAi.answers.shift() ?? { chunks: ["OK"] };
        if (plan.error) {
          return { ok: false, error: plan.error };
        }
        // `supplied`: the test reads the prompt first, then gives the chunks with fakeAi.supply.
        if (plan.supplied) {
          plan.chunks = await new Promise((resolve) => {
            window.fakeAi.supply = resolve;
          });
        }
        for (const chunk of plan.chunks) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          if (cancelled.has(requestId)) {
            return { ok: false, error: { code: "ai_cancelled", message: "Stopped" } };
          }
          onEvent({ type: "text", text: chunk });
        }
        if (plan.hold) {
          await new Promise((resolve) => {
            window.fakeAi.release = resolve;
          });
          if (cancelled.has(requestId)) {
            return { ok: false, error: { code: "ai_cancelled", message: "Stopped" } };
          }
        }
        if (plan.usage) {
          onEvent({ type: "usage", ...plan.usage });
        }
        onEvent({ type: "done" });
        return { ok: true };
      },
      cancel: async (requestId) => {
        calls.push(["cancel"]);
        cancelled.add(requestId);
        window.fakeAi.release?.();
      },
      // The chat as main keeps it: `options.chat` is the one saved before.
      chatLoad: async () => ({
        ok: true,
        value: options.chat ?? { chats: [{ id: "chat-1", messages: [], attached: [], includeCurrent: true, access: "all" }], currentId: "chat-1" },
      }),
      chatSave: async (chat) => {
        window.fakeAi.savedChat = chat;
        return { ok: true, value: chat };
      },
    },
  };
}

const settings = (page) => page.getByRole("dialog", { name: "Preferences window" });
const calls = (page) => page.evaluate(() => window.fakeAi.calls);
const row = (page, id) => settings(page).locator(`[data-setting-id="ai-${id}"]`);

async function openAiPage(page) {
  await page.addInitScript(installFakeBridge);
  await page.goto("/");
  await expect(page.locator(".bn-editor")).toBeVisible();
  await page.keyboard.press("Meta+,");
  await expect(settings(page)).toBeVisible();
  await settings(page).getByRole("tab", { name: "AI" }).click();
  await expect(settings(page).getByRole("tab", { name: "AI" })).toHaveAttribute("aria-selected", "true");
}

test("Settings › AI starts off and lists every way in, grouped by model family", async ({ page }) => {
  await openAiPage(page);
  await expect(settings(page).getByRole("switch", { name: "Use AI" })).not.toBeChecked();
  for (const family of ["GPT · OpenAI", "Claude · Anthropic", "Gemini · Google", "On this computer"]) {
    await expect(settings(page).getByRole("region", { name: family })).toBeVisible();
  }
  await expect(row(page, "chatgpt")).toContainText("Sign-in needed");
  await expect(row(page, "anthropic")).toContainText("No key");
  await expect(row(page, "ollama")).toContainText("Not running");
  // Nothing is ready, so there is no model to pick yet.
  await expect(settings(page).getByRole("combobox", { name: "Model" })).toBeDisabled();

  await settings(page).getByRole("switch", { name: "Use AI" }).click();
  await expect(settings(page).getByRole("switch", { name: "Use AI" })).toBeChecked();
  expect(await calls(page)).toContainEqual(["configure", { enabled: true }]);
});

test("a key the provider refuses is not saved; an accepted one turns the row ready", async ({ page }) => {
  await openAiPage(page);
  const input = row(page, "anthropic").getByLabel("Claude API key", { exact: true });
  await input.fill("sk-wrong");
  await input.press("Enter");
  await expect(row(page, "anthropic").getByRole("alert")).toHaveText("AI provider error (401): invalid x-api-key");
  await expect(row(page, "anthropic")).toContainText("No key");

  await input.fill("sk-right");
  await row(page, "anthropic").getByRole("button", { name: "Save" }).click();
  await expect(row(page, "anthropic")).toContainText("Key saved");
  await expect(row(page, "anthropic").getByRole("button", { name: "Replace key" })).toBeVisible();
  await expect(row(page, "anthropic").getByRole("alert")).toHaveCount(0);
  // The field is gone, and the key with it: nothing on the page holds it.
  await expect(row(page, "anthropic").getByLabel("Claude API key", { exact: true })).toHaveCount(0);
});

test("ChatGPT waits for the browser and can be cancelled", async ({ page }) => {
  await openAiPage(page);
  await row(page, "chatgpt").getByRole("button", { name: "Continue with ChatGPT" }).click();
  await expect(row(page, "chatgpt")).toContainText("Waiting for your browser…");
  await row(page, "chatgpt").getByRole("button", { name: "Cancel" }).click();
  await expect(row(page, "chatgpt")).toContainText("Sign-in needed");
  expect(await calls(page)).toContainEqual(["chatgptLogin", { anotherAccount: false }]);
});

test("the model picker lists ready connections' models, filters as you type, and saves the pick", async ({ page }) => {
  await openAiPage(page);
  await page.evaluate(() => {
    window.fakeAi.set("chatgpt", { ready: true, signedIn: true, account: { email: "you@gmail.com", plan: "plus", workspace: null } });
    window.fakeAi.set("anthropic", { ready: true, hasKey: true });
  });
  await expect(row(page, "chatgpt")).toContainText("you@gmail.com · plus");
  await expect(row(page, "anthropic")).toContainText("Key saved");
  // The ChatGPT plan's usage shows once it is signed in.
  await expect(settings(page).getByRole("region", { name: "Usage" })).toContainText("5-hour limit 66% used · resets in 1 h 52 min");

  const picker = settings(page).getByRole("combobox", { name: "Model" });
  await expect(picker).toBeEnabled();
  await picker.click();
  const menu = page.getByRole("listbox", { name: "Models" });
  await expect(menu.getByRole("group", { name: "GPT · ChatGPT" })).toBeVisible();
  await expect(menu.getByRole("group", { name: "Claude · API key" })).toBeVisible();
  await picker.fill("mini");
  await expect(menu.getByRole("option")).toHaveText([/GPT-5.6 mini/, /Use “mini” · GPT · ChatGPT/, /Use “mini” · Claude · API key/]);
  await menu.getByRole("option", { name: /GPT-5.6 mini/ }).click();
  await expect(picker).toHaveValue("GPT-5.6 mini · ChatGPT");
  expect(await calls(page)).toContainEqual(["configure", { model: { provider: "chatgpt", model: "gpt-5.6-mini" } }]);
});

test("a local server shows as running once it answers, with its models in the picker", async ({ page }) => {
  await openAiPage(page);
  await expect(row(page, "ollama")).toContainText("Not running");
  await page.evaluate(() => {
    window.fakeAi.ollamaRunning = true;
  });
  await row(page, "ollama").getByRole("button", { name: "Check Ollama again" }).click();
  await expect(row(page, "ollama")).toContainText("Running · 1 model");
  const picker = settings(page).getByRole("combobox", { name: "Model" });
  await picker.click();
  await expect(page.getByRole("listbox", { name: "Models" }).getByRole("group", { name: "Local · Ollama" })).toBeVisible();
});

// ---------------------------------------------------------------------------
// The AI box in a note (src/ui/AiCommandBox.jsx, docs/ai.md "Commands").

const box = (page) => page.getByRole("dialog", { name: /^AI/ });
const blockText = (page, id) => page.locator(`.bn-block-outer[data-id="${id}"] .bn-inline-content`).first();
const contentTypes = (page) => page.locator(".bn-editor .bn-block-content").evaluateAll(
  (elements) => elements.map((element) => `${element.dataset.contentType}:${element.textContent}`),
);
const answers = (page, plans) => page.evaluate((value) => {
  window.fakeAi.answers.push(...value);
}, plans);
const asks = async (page) => (await calls(page)).filter(([name]) => name === "ask").map(([, prompt]) => prompt);

async function openNote(page, options = {}) {
  await page.addInitScript(installFakeBridge, options);
  await page.goto("/");
  await expect(blockText(page, "p1")).toHaveText("We meet Mina on Friday to book the venue.");
}

async function putCaretAtEnd(page, id) {
  await blockText(page, id).click();
  await page.keyboard.press("End");
}

test("while AI is off, Mod+J says where to turn it on, and the palette offers only setting it up", async ({ page }) => {
  await openNote(page);
  await putCaretAtEnd(page, "p1");
  await page.keyboard.press("Meta+j");
  await expect(box(page).getByRole("alert")).toHaveText("AI is off. Turn it on and connect a model in Settings › AI.");
  await expect(box(page).getByRole("option")).toHaveCount(0);
  await expect(box(page).getByRole("button", { name: "Try again" })).toHaveCount(0);
  await box(page).getByRole("button", { name: "Settings › AI" }).click();
  await expect(settings(page).getByRole("tab", { name: "AI" })).toHaveAttribute("aria-selected", "true");
  await expect(settings(page).locator('[data-setting-id="ai-how-shortcut"] kbd')).toHaveText("⌘J");
  await page.keyboard.press("Escape");
  await expect(settings(page)).toHaveCount(0);

  await page.keyboard.press("Meta+p");
  await page.keyboard.type(">AI:");
  await expect(page.getByRole("option", { name: /AI: Set up/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /AI: Summarize/ })).toHaveCount(0);
  expect(await asks(page)).toEqual([]);
});

test("Ask AI sits on a selection's toolbar, /ai runs a command at once, and the box leads to Organize notes", async ({ page }) => {
  await openNote(page, { enabled: true });
  await answers(page, [{ chunks: ["- Meet Mina on Friday"] }]);
  await blockText(page, "p2").click();
  await page.keyboard.press("End");
  for (let step = 0; step < 4; step += 1) {
    await page.keyboard.press("Shift+ArrowLeft");
  }
  await expect.poll(() => page.evaluate(() => {
    const { state } = document.querySelector(".ProseMirror").editor;
    return state.doc.textBetween(state.selection.from, state.selection.to);
  })).toBe("redy");
  await page.locator(".notepane-formatting-toolbar").getByRole("button", { name: /Ask AI/ }).click();
  await expect(box(page).getByRole("option", { name: /Polish/ })).toContainText("Selection");
  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveCount(0);

  await blockText(page, "p3").click();
  await page.keyboard.type("/ai");
  const slashMenu = page.locator(".bn-suggestion-menu");
  await expect(slashMenu.getByRole("option", { name: /Ask AI/ })).toBeVisible();
  await slashMenu.getByRole("option", { name: /Summarize note/ }).click();
  await expect(box(page)).toContainText("Meet Mina on Friday");
  const [prompt] = await asks(page);
  expect(prompt.user).toContain("We meet Mina on Friday");
  // The typed "/ai" went with the menu; nothing else has changed yet.
  expect(await contentTypes(page)).toEqual([
    "heading:Launch plan",
    "paragraph:We meet Mina on Friday to book the venue.",
    "paragraph:teh draft is redy",
    "paragraph:",
  ]);
  await page.keyboard.press("Escape");

  await putCaretAtEnd(page, "p1");
  await page.keyboard.press("Meta+j");
  await expect(box(page).getByRole("option").last()).toContainText("Organize notes…");
  await page.keyboard.press("5");
  await expect(box(page)).toHaveCount(0);
  const dialog = page.getByRole("dialog", { name: "Organize notes" });
  await expect(dialog).toBeVisible();
  // Keys go to the dialog, not to the note behind it, and come back to the note as it closes.
  await expect(dialog.getByRole("button", { name: "Organize", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".bn-editor")).toBeFocused();
});

test("a typed request goes with the note, its answer shows its tokens, and a password never leaves", async ({ page }) => {
  await openNote(page, { enabled: true });
  await answers(page, [
    { chunks: ["| Who | When |\n|---|---|\n| Mina | Friday |"], usage: { inputTokens: 1204, outputTokens: 31 } },
    { chunks: ["pass ", "[[hidden-1]] ok"], usage: { inputTokens: 40, outputTokens: null } },
  ]);
  await putCaretAtEnd(page, "p1");
  await page.keyboard.press("Meta+j");
  await expect(box(page).getByRole("textbox", { name: "Ask AI" })).toBeFocused();
  await expect(box(page).locator(".ai-box-ask")).toContainText("Whole note");
  await page.keyboard.type("표로 만들어줘");
  await page.keyboard.press("Enter");
  await expect(box(page)).toContainText("Mina");
  await expect(box(page).locator(".ai-box-request")).toHaveText("표로 만들어줘");
  await expect(box(page).locator(".ai-box-tokens")).toHaveText("1,204 in · 31 out tokens");
  const [prompt] = await asks(page);
  expect(prompt.user).toMatch(/^Request: 표로 만들어줘\n\nText:\n# Launch plan/);
  await page.keyboard.press("Meta+Enter");
  await expect(box(page)).toHaveCount(0);
  await expect.poll(() => contentTypes(page)).toContain("table:WhoWhenMinaFriday");

  // A password in the selection goes as a marker; the answer gets it back, and Replace puts it in place.
  await blockText(page, "p2").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" pw: hunter2");
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await expect.poll(() => page.evaluate(() => {
    const { state } = document.querySelector(".ProseMirror").editor;
    return state.doc.textBetween(state.selection.from, state.selection.to);
  })).toBe("teh draft is redy pw: hunter2");
  await page.keyboard.press("Meta+j");
  await expect(box(page).locator(".ai-box-ask")).toContainText("Selection");
  await page.keyboard.type("tidy");
  await page.keyboard.press("Enter");
  await expect(box(page).locator(".ai-box-hidden")).toHaveText("Not sent to the model: 1 password. Your note keeps it as written.");
  await expect(box(page)).toContainText("pass hunter2 ok");
  const sent = (await asks(page))[1];
  expect(sent.user).not.toContain("hunter2");
  expect(sent.user).toContain("pw: [[hidden-1]]");
  await expect(box(page).locator(".ai-box-tokens")).toHaveText("40 in · ? out tokens");
  await box(page).getByRole("button", { name: "Replace", exact: true }).click();
  await expect.poll(() => contentTypes(page)).toContain("paragraph:pass hunter2 ok");
});

test("Summarize streams into the box and goes in under the title only on Insert, in one undo step", async ({ page }) => {
  await openNote(page, { enabled: true });
  await answers(page, [{ chunks: ["- Meet Mina", " on Friday\n- Book", " the venue"] }]);
  await putCaretAtEnd(page, "p1");
  await page.keyboard.press("Meta+j");
  await expect(box(page).getByRole("option")).toHaveText([/Summarize.*Whole note/, /Polish.*This line/, /Continue writing.*From the cursor/, /Pull out to-dos.*Whole note/, /Organize notes….*All notes/]);
  await page.keyboard.press("1");
  await expect(box(page)).toContainText("Meet Mina on Friday");
  await expect(box(page)).toContainText("Book the venue");
  await expect(box(page).getByRole("button", { name: /Insert/ })).toBeEnabled();
  // Nothing is in the note yet.
  expect(await contentTypes(page)).toEqual([
    "heading:Launch plan",
    "paragraph:We meet Mina on Friday to book the venue.",
    "paragraph:teh draft is redy",
    "paragraph:",
  ]);
  const [prompt] = await asks(page);
  expect(prompt.user).toContain("Launch plan");
  expect(prompt.user).toContain("We meet Mina on Friday");
  expect(prompt.system).toContain("bullet points");

  await page.keyboard.press("Meta+Enter");
  await expect(box(page)).toHaveCount(0);
  expect(await contentTypes(page)).toEqual([
    "heading:Launch plan",
    "bulletListItem:Meet Mina on Friday",
    "bulletListItem:Book the venue",
    "paragraph:We meet Mina on Friday to book the venue.",
    "paragraph:teh draft is redy",
    "paragraph:",
  ]);
  await expect(page.locator(".bn-block-outer.is-remote-reveal").first()).toBeVisible();

  await page.keyboard.press(modifierShortcut("z"));
  await expect.poll(() => contentTypes(page)).toEqual([
    "heading:Launch plan",
    "paragraph:We meet Mina on Friday to book the venue.",
    "paragraph:teh draft is redy",
    "paragraph:",
  ]);
});

test("Polish rewrites words picked inside a line, showing what changes before Replace", async ({ page }) => {
  await openNote(page, { enabled: true });
  await answers(page, [{ chunks: ["ready"] }]);
  await blockText(page, "p2").click();
  await page.keyboard.press("End");
  // Four letters back, not a word: the word-selection key is Alt on a Mac and Control elsewhere.
  for (let step = 0; step < 4; step += 1) {
    await page.keyboard.press("Shift+ArrowLeft");
  }
  // ProseMirror takes the page's selection in a moment after the keys make it; a person never
  // presses the next key that fast.
  await expect.poll(() => page.evaluate(() => {
    const { state } = document.querySelector(".ProseMirror").editor;
    return state.doc.textBetween(state.selection.from, state.selection.to);
  })).toBe("redy");
  await page.keyboard.press("Meta+j");
  await expect(box(page).getByRole("option", { name: /Polish/ })).toContainText("Selection");
  await page.keyboard.press("2");
  // The original above, the new text below with what came in marked ("re[a]dy").
  await expect(box(page).locator(".ai-box-diff-side.is-before")).toHaveText("redy");
  await expect(box(page).locator(".ai-box-diff-side.is-after")).toHaveText("ready");
  await expect(box(page).locator("ins")).toHaveText("a");
  const [prompt] = await asks(page);
  expect(prompt.user).toBe("Polish this:\n\nredy");
  expect(prompt.system).toContain("single line");
  await box(page).getByRole("button", { name: /Replace/ }).click();
  await expect(blockText(page, "p2")).toHaveText("teh draft is ready");
});

test("Esc discards an answer and leaves the note as it was; Stop keeps what came so far", async ({ page }) => {
  await openNote(page, { enabled: true });
  await answers(page, [{ chunks: ["The venue holds 80 people."] }, { chunks: ["Mina confirms", " by Thursday"], hold: true }]);
  await putCaretAtEnd(page, "p1");
  await page.keyboard.press("Meta+j");
  await page.keyboard.press("3");
  await expect(box(page)).toContainText("The venue holds 80 people.");
  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveCount(0);
  expect((await contentTypes(page)).length).toBe(4);

  await putCaretAtEnd(page, "p1");
  await page.keyboard.press("Meta+j");
  await page.keyboard.press("3");
  await expect(box(page)).toContainText("Mina confirms by Thursday");
  await box(page).getByRole("button", { name: "Stop" }).click();
  await expect(box(page)).toContainText("Stopped. What came so far can still go in.");
  await box(page).getByRole("button", { name: /Insert/ }).click();
  expect(await contentTypes(page)).toEqual([
    "heading:Launch plan",
    "paragraph:We meet Mina on Friday to book the venue.",
    "paragraph:Mina confirms by Thursday",
    "paragraph:teh draft is redy",
    "paragraph:",
  ]);
});

test("Pull out to-dos from the palette goes in as a checklist; none found inserts nothing", async ({ page }) => {
  await openNote(page, { enabled: true });
  await answers(page, [{ chunks: ["- [ ] Book the venue\n", "- [ ] Meet Mina on Friday"] }, { chunks: ["NONE"] }]);
  await putCaretAtEnd(page, "p2");
  await page.keyboard.press("Meta+p");
  await page.keyboard.type("to-dos");
  await page.getByRole("option", { name: /AI: Pull out to-dos/ }).click();
  await expect(box(page)).toContainText("Meet Mina on Friday");
  await box(page).getByRole("button", { name: /Insert/ }).click();
  expect(await contentTypes(page)).toEqual([
    "heading:Launch plan",
    "paragraph:We meet Mina on Friday to book the venue.",
    "paragraph:teh draft is redy",
    "checkListItem:Book the venue",
    "checkListItem:Meet Mina on Friday",
    "paragraph:",
  ]);

  await putCaretAtEnd(page, "p1");
  await page.keyboard.press("Meta+j");
  await page.keyboard.press("4");
  await expect(box(page)).toContainText("No to-dos in this text.");
  await expect(box(page).getByRole("button", { name: /Insert/ })).toBeDisabled();
});

test("a refused request says why and offers Settings › AI when that is where it is fixed", async ({ page }) => {
  await openNote(page, { enabled: true });
  await answers(page, [{ error: { code: "ai_no_key", message: "No Claude API key is saved. Add one in Settings › AI." } }]);
  await putCaretAtEnd(page, "p1");
  await page.keyboard.press("Meta+j");
  await page.keyboard.press("1");
  await expect(box(page).getByRole("alert")).toHaveText("No Claude API key is saved. Add one in Settings › AI.");
  await box(page).getByRole("button", { name: "Settings › AI" }).click();
  await expect(box(page)).toHaveCount(0);
  await expect(settings(page).getByRole("tab", { name: "AI" })).toHaveAttribute("aria-selected", "true");
});

// ---------------------------------------------------------------------------
// Organize notes (src/ui/OrganizeNotesDialog.jsx, docs/ai.md "Organize notes").

const paragraphJSON = (text) => JSON.stringify([{ id: `${text}-1`, type: "paragraph", props: { backgroundColor: "default", textColor: "default", textAlignment: "left" }, content: text ? [{ type: "text", text, styles: {} }] : [], children: [] }]);
const WORKSPACE = {
  folders: [{ id: "f-meet", name: "Meetings", collapsed: false }],
  notes: [
    { id: "standup", title: "Standup", blocksJSON: paragraphJSON("Standup Monday: ship sync") },
    { id: "retro", title: "Retro", blocksJSON: paragraphJSON(`Retro notes ${"long ".repeat(100)}SECRET-END`) },
    { id: "scratch", title: "Scratch", blocksJSON: paragraphJSON("") },
  ],
  trash: [{ id: "roadmap", title: "Old roadmap", blocksJSON: paragraphJSON("Roadmap 2027"), trashedAt: Date.now() }],
};
const organize = (page) => page.getByRole("dialog", { name: "Organize notes" });

test("Organize notes says what it sends, then applies only the suggestions kept, and undoes them all", async ({ page }) => {
  await openNote(page, { enabled: true, workspace: WORKSPACE });
  await answers(page, [{ supplied: true }]);
  await page.keyboard.press("Meta+p");
  await page.keyboard.type("organize");
  await page.getByRole("option", { name: /AI: Organize notes/ }).click();
  await expect(organize(page)).toBeVisible();
  await expect(organize(page).getByLabel("Your notes")).toContainText("4 notes");
  await expect(organize(page).getByLabel("Your notes")).toContainText("1 in Trash");
  await expect(organize(page)).toContainText("Nothing is deleted for good.");
  // Nothing is sent before Organize.
  expect(await asks(page)).toEqual([]);

  await organize(page).getByRole("button", { name: "Organize", exact: true }).click();
  // The model answers with the short ids it was given, looked up here by title.
  await expect.poll(async () => (await asks(page)).length).toBe(1);
  const sent = JSON.parse((await asks(page))[0].user.replace(/^My notes:\n/, ""));
  const shortId = (title) => sent.notes.find((entry) => entry.title === title).id;
  await page.evaluate((chunks) => window.fakeAi.supply(chunks), [JSON.stringify({
    folders: [{ name: "Meetings", notes: [shortId("Standup"), shortId("Retro")], why: "Both are team meetings." }],
    tags: [{ note: shortId("Launch plan"), add: ["launch"], why: "Find it with the launch work." }],
    merge: [],
    trash: [{ note: shortId("Scratch"), why: "It is empty." }],
    restore: [{ note: shortId("Old roadmap"), why: "The roadmap still matters." }],
  })]);
  await expect(organize(page).getByRole("region", { name: "Folders" })).toContainText("Meetings");
  await expect(organize(page).getByRole("region", { name: "Folders" })).toContainText("Both are team meetings.");
  await expect(organize(page).getByRole("region", { name: "Tags" })).toContainText("#launch");
  await expect(organize(page).getByRole("region", { name: "Move to Trash" })).toContainText("Scratch");
  await expect(organize(page).getByRole("region", { name: "Take out of Trash" })).toContainText("Old roadmap");
  const [prompt] = await asks(page);
  expect(prompt.user).toContain("\"title\":\"Retro\"");
  expect(prompt.user).not.toContain("SECRET-END");
  expect(prompt.user).not.toContain("\"retro\"");

  // Leave the Trash suggestion out.
  await organize(page).getByRole("region", { name: "Move to Trash" }).getByRole("checkbox").uncheck();
  await organize(page).getByRole("button", { name: "Apply 4 changes" }).click();
  await expect(organize(page)).toContainText("Applied 3 changes.");
  const applied = (await calls(page)).find(([name]) => name === "applyNoteBatch")[1];
  expect(applied).toEqual([
    { type: "restore", noteId: "roadmap" },
    { type: "move", noteId: "standup", folderId: "f-meet" },
    { type: "move", noteId: "retro", folderId: "f-meet" },
    { type: "tags", noteId: "todo", tags: ["launch"] },
  ]);

  await organize(page).getByRole("button", { name: "Undo all" }).click();
  await expect(organize(page)).toContainText("Put back as it was.");
  const batches = (await calls(page)).filter(([name]) => name === "applyNoteBatch").map(([, ops]) => ops);
  expect(batches[1]).toEqual([{ type: "undo-of", count: 4 }]);
});

test("a folder's menu opens Organize on its notes with a request, and the tokens of every request add up", async ({ page }) => {
  const workspace = {
    ...WORKSPACE,
    notes: WORKSPACE.notes.map((extra) => (extra.id === "scratch" ? extra : { ...extra, folderId: "f-meet" })),
  };
  await openNote(page, { enabled: true, workspace });
  await answers(page, [
    { supplied: true, usage: { inputTokens: 500, outputTokens: 40 } },
    { chunks: ["# Meetings\n## Standup\n- ship sync"], usage: { inputTokens: 300, outputTokens: 20 } },
  ]);
  await page.locator(".session-folder-header", { hasText: "Meetings" }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Organize with AI…" }).click();
  await expect(organize(page).locator(".organize-scope")).toHaveValue("f-meet");
  await expect(organize(page).getByLabel("Your notes")).toContainText("2 notes");
  await organize(page).locator(".organize-request").fill("Combine them, oldest first");
  await organize(page).getByRole("button", { name: "Organize", exact: true }).click();
  await expect.poll(async () => (await asks(page)).length).toBe(1);
  const [prompt] = await asks(page);
  expect(prompt.system).toContain('only the notes in the folder "Meetings"');
  expect(prompt.system).toContain('The person asks: "Combine them, oldest first"');
  const sent = JSON.parse(prompt.user.replace(/^My notes:\n/, ""));
  expect(sent.notes.map((entry) => entry.title)).toEqual(["Standup", "Retro"]);
  await page.evaluate((chunks) => window.fakeAi.supply(chunks), [JSON.stringify({
    folders: [], tags: [], merge: [{ notes: [sent.notes[0].id, sent.notes[1].id], why: "Asked for." }], trash: [], restore: [],
  })]);
  await expect(organize(page).getByRole("region", { name: "Combine" })).toContainText("Asked for.");
  expect((await asks(page))[1].system).toContain('The person asked for this: "Combine them, oldest first"');
  await expect(organize(page).locator(".organize-tokens")).toHaveText("800 in · 60 out tokens");
});

test("Settings › AI adds up tokens by month and model", async ({ page }) => {
  await page.addInitScript(installFakeBridge, {
    tokens: {
      "2026-12": {
        "anthropic/claude-sonnet-5": { inputTokens: 12045, outputTokens: 310, requests: 3 },
        "chatgpt/gpt-5.6": { inputTokens: 900, outputTokens: 40, requests: 1 },
      },
    },
  });
  await page.goto("/");
  await expect(page.locator(".bn-editor")).toBeVisible();
  await page.keyboard.press("Meta+,");
  await settings(page).getByRole("tab", { name: "AI" }).click();
  const month = settings(page).locator('[data-setting-id="ai-tokens-2026-12"]');
  await expect(month).toContainText("December 2026");
  await expect(month.locator(".ai-tokens-model").first()).toContainText("claude-sonnet-5 · Claude · API key");
  await expect(month.locator(".ai-tokens-model").first()).toContainText("12,045 in · 310 out tokens · 3 requests");
  await expect(month.locator(".ai-tokens-total")).toHaveText("12,945 in · 350 out tokens");
});

test("notes the model wants combined are sent in full, and the combined note can be previewed", async ({ page }) => {
  await openNote(page, { enabled: true, workspace: WORKSPACE });
  await answers(page, [
    { supplied: true },
    { chunks: ["# Team meetings\n", "- Ship sync\n- Retro notes"] },
  ]);
  await page.keyboard.press("Meta+p");
  await page.keyboard.type("organize");
  await page.getByRole("option", { name: /AI: Organize notes/ }).click();
  await organize(page).getByRole("button", { name: "Organize", exact: true }).click();
  await expect.poll(async () => (await asks(page)).length).toBe(1);
  const sent = JSON.parse((await asks(page))[0].user.replace(/^My notes:\n/, ""));
  const shortId = (title) => sent.notes.find((entry) => entry.title === title).id;
  await page.evaluate((chunks) => window.fakeAi.supply(chunks), [JSON.stringify({
    folders: [], tags: [], merge: [{ notes: [shortId("Standup"), shortId("Retro")], why: "Same meeting." }], trash: [], restore: [],
  })]);
  const combine = organize(page).getByRole("region", { name: "Combine" });
  await expect(combine).toContainText("Same meeting.");
  await combine.getByText("Preview the combined note").click();
  await expect(combine.locator("pre")).toHaveText("# Team meetings\n- Ship sync\n- Retro notes");
  const prompts = await asks(page);
  expect(prompts[1].user).toContain("SECRET-END");
  await organize(page).getByRole("button", { name: "Apply 2 changes" }).click();
  const applied = (await calls(page)).find(([name]) => name === "applyNoteBatch")[1];
  expect(applied.map((op) => op.type)).toEqual(["createNote", "trash", "trash"]);
  expect(JSON.parse(applied[0].blocksJSON)[0].type).toBe("heading");
});

// ---------------------------------------------------------------------------
// AI chat (src/ui/AiChatPanel.jsx, docs/ai.md "AI chat").

const chatPanel = (page) => page.getByRole("complementary", { name: "AI chat" });
const MEETINGS = {
  folders: [{ id: "f-meet", name: "회의", collapsed: false }],
  notes: [
    { id: "m1", title: "20261214", folderId: "f-meet", blocksJSON: paragraphJSON("배포 일정 논의") },
    { id: "m2", title: "20261215", folderId: "f-meet", blocksJSON: paragraphJSON("비밀번호: hunter22 공유") },
  ],
};

test("Mod+L opens the chat with this note; @ adds a folder, and the answer's changes apply as one batch and undo", async ({ page }) => {
  await openNote(page, { enabled: true, workspace: MEETINGS });
  await answers(page, [{ supplied: true, usage: { inputTokens: 2400, outputTokens: 180 } }]);
  await putCaretAtEnd(page, "p1");
  await page.keyboard.press("Meta+l");
  const input = chatPanel(page).getByRole("textbox", { name: "Message AI" });
  await expect(input).toBeFocused();
  const context = chatPanel(page).getByRole("group", { name: "Notes sent with each message" });
  await expect(context).toContainText("Launch plan");
  await expect(chatPanel(page)).toContainText(/~[\d,]+ tokens · 1 note\b/);

  // @ lists folders and notes; Enter adds the folder as a chip and takes "@회" out of the field.
  await page.keyboard.type("@회");
  await expect(chatPanel(page).getByRole("listbox", { name: "Add to the chat" }).getByRole("option").first()).toContainText("회의");
  await page.keyboard.press("Enter");
  await expect(context).toContainText("회의");
  await expect(chatPanel(page)).toContainText(/~[\d,]+ tokens · 3 notes/);
  await expect(input).toHaveValue("");
  expect(await asks(page)).toEqual([]);

  await page.keyboard.type("회의 노트를 템플릿으로 바꿔줘");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await asks(page)).length).toBe(1);
  const [request] = await asks(page);
  expect(request.messages).toEqual([{ role: "user", content: "회의 노트를 템플릿으로 바꿔줘" }]);
  expect(request.system).toContain('<note id="n1" title="Launch plan"');
  expect(request.system).toContain('<note id="n2" title="20261214" folder="회의"');
  expect(request.system).toContain("배포 일정 논의");
  // The password is held back and named in the panel.
  expect(request.system).not.toContain("hunter22");
  await expect(chatPanel(page).getByRole("note")).toContainText("Not sent to the model: 1 password.");

  await page.evaluate((chunks) => window.fakeAi.supply(chunks), [[
    "두 회의를 템플릿으로 바꿨어요.\n",
    "<rewrite note=\"n2\">\n# 20261214\n## 요약\n- 배포 일정 논의\n</rewrite>\n",
    "<rewrite note=\"n3\">\n# 20261215\n## 요약\n- 비밀번호: [[hidden-1]] 공유\n</rewrite>",
  ]]);
  const cards = chatPanel(page).getByRole("group", { name: "Proposed changes" });
  await expect(cards.getByRole("checkbox")).toHaveCount(2);
  await expect(chatPanel(page)).toContainText("2,400 in · 180 out tokens");
  await expect(chatPanel(page)).toContainText("3 notes sent");
  await cards.getByRole("button", { name: "Compare" }).first().click();
  await expect(cards.getByLabel("Changes")).toContainText("## 요약");

  await cards.getByRole("checkbox", { name: "Rewrite 20261214" }).uncheck();
  await cards.getByRole("button", { name: "Apply 1 change" }).click();
  await expect(cards).toContainText("Applied 1 change.");
  const applied = (await calls(page)).find(([name]) => name === "applyNoteBatch")[1];
  expect(applied).toHaveLength(1);
  expect(applied[0]).toMatchObject({ type: "rewrite", noteId: "m2" });
  // The held-back password is put back before it goes into the note.
  expect(applied[0].markdown).toContain("비밀번호: hunter22 공유");

  await cards.getByRole("button", { name: "Undo all" }).click();
  await expect(cards).toContainText("Undone. The notes are as they were.");
  const batches = (await calls(page)).filter(([name]) => name === "applyNoteBatch").map(([, ops]) => ops);
  expect(batches[1]).toEqual([{ type: "undo-of", count: 1 }]);
  // The conversation is saved on this device.
  const saved = (await page.evaluate(() => window.fakeAi.savedChat)).chats[0];
  expect(saved.attached).toEqual([{ kind: "folder", id: "f-meet" }]);
  expect(saved.messages.map((message) => message.role)).toEqual(["user", "assistant"]);

  // Esc goes back to the note; Mod+L from the panel closes it.
  await input.focus();
  await page.keyboard.press("Escape");
  await expect(page.locator(".ProseMirror")).toBeFocused();
  await page.keyboard.press("Meta+l");
  await expect(input).toBeFocused();
  await page.keyboard.press("Meta+l");
  await expect(chatPanel(page)).toHaveCount(0);
});

test("the chat says when AI is off, and a follow-up sends the conversation so far", async ({ page }) => {
  await openNote(page, {
    enabled: true,
    chat: {
      currentId: "c1",
      chats: [{
        id: "c1",
        messages: [
          { id: "u1", role: "user", content: "요약해줘", at: 1 },
          { id: "a1", role: "assistant", content: "회의 두 번.", at: 2, refs: { n1: "todo" }, usage: { inputTokens: 900, outputTokens: 20 } },
        ],
        attached: [],
        includeCurrent: true,
        access: "all",
      }],
    },
  });
  await page.keyboard.press("Meta+p");
  await page.keyboard.type("chat about");
  await page.getByRole("option", { name: /AI: Chat about notes/ }).click();
  await expect(chatPanel(page)).toContainText("회의 두 번.");
  await chatPanel(page).getByRole("textbox", { name: "Message AI" }).fill("더 짧게");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await asks(page)).length).toBe(1);
  expect((await asks(page))[0].messages).toEqual([
    { role: "user", content: "요약해줘" },
    { role: "assistant", content: "회의 두 번." },
    { role: "user", content: "더 짧게" },
  ]);
  await expect(chatPanel(page)).toContainText("OK");

  await chatPanel(page).getByRole("button", { name: "New chat" }).click();
  await expect(chatPanel(page)).not.toContainText("회의 두 번.");
  await page.evaluate(() => window.fakeAi.status.enabled = false);
  await page.evaluate(() => window.fakeAi.set("anthropic", {}));
  await expect(chatPanel(page).getByRole("alert")).toContainText("AI is off.");
  await expect(chatPanel(page).getByRole("textbox", { name: "Message AI" })).toBeDisabled();
});

test("a chat left open does not take the focus when the window opens again; Mod+L still does", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("notepane.aiChat.open", "true"));
  await openNote(page, { enabled: true });
  await expect(chatPanel(page)).toBeVisible();
  const input = chatPanel(page).getByRole("textbox", { name: "Message AI" });
  await expect(page.locator(".ProseMirror")).toBeFocused();
  await putCaretAtEnd(page, "p1");
  await page.keyboard.type("!");
  await expect(blockText(page, "p1")).toHaveText("We meet Mina on Friday to book the venue.!");
  await expect(input).toHaveValue("");

  // From the note, Mod+L goes to the open chat's field.
  await page.keyboard.press("Meta+l");
  await expect(input).toBeFocused();
});

test("a note kept away from AI is never sent, listed, searched or read, and Mod+J says so in it", async ({ page }) => {
  await openNote(page, {
    enabled: true,
    workspace: {
      folders: MEETINGS.folders,
      notes: [
        MEETINGS.notes[0],
        { id: "keys", title: "Keys", folderId: "f-meet", aiExcluded: true, blocksJSON: paragraphJSON("DB_PASSWORD=supersecret9") },
      ],
    },
  });
  await expect(page.getByRole("tab", { name: "Keys" }).getByRole("img", { name: "Kept away from AI" })).toBeVisible();

  // The open note is kept away from the palette; its tab menu then offers it back.
  await page.keyboard.press("Meta+p");
  await page.keyboard.type("keep this note away");
  await page.getByRole("option", { name: /AI: Keep this note away from AI/ }).click();
  expect(await calls(page)).toContainEqual(["setNoteAiExcluded", "todo", true]);
  const tab = page.getByRole("tab", { name: "Launch plan" });
  await expect(tab.getByRole("img", { name: "Kept away from AI" })).toBeVisible();
  await tab.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Let AI read this note" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Mod+J in it says so and sends nothing.
  await putCaretAtEnd(page, "p1");
  await page.keyboard.press("Meta+j");
  await expect(page.locator(".ai-box")).toContainText("This note is kept away from AI.");
  await page.keyboard.press("Escape");

  // The chat shows it as kept back, and with the folder attached sends only the other note.
  await answers(page, [
    { chunks: ["<tool name=\"list_notes\">{}</tool>"] },
    { chunks: ["<tool name=\"search_notes\">{\"query\": \"supersecret9\"}</tool>"] },
    { chunks: ["찾지 못했어요."] },
  ]);
  await page.keyboard.press("Meta+l");
  const context = chatPanel(page).getByRole("group", { name: "Notes sent with each message" });
  await expect(context).toContainText("kept from AI");
  const input = chatPanel(page).getByRole("textbox", { name: "Message AI" });
  await page.keyboard.type("@회");
  await expect(chatPanel(page).getByRole("listbox", { name: "Add to the chat" })).toContainText("1 notes");
  await page.keyboard.press("Enter");
  await input.fill("키 노트 찾아줘");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await asks(page)).length).toBe(3);
  const [first, second, third] = await asks(page);
  expect(first.system).toContain('title="20261214"');
  expect(first.system).not.toContain("Launch plan");
  expect(first.system).not.toContain("Mina");
  expect(second.messages.at(-1).content).not.toContain("Keys");
  expect(second.messages.at(-1).content).not.toContain("Launch plan");
  expect(third.messages.at(-1).content).toContain("No note matches.");
  expect(JSON.stringify([first, second, third])).not.toContain("DB_PASSWORD=");

  // Let back in, Mod+J offers its commands again.
  await input.focus();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Meta+p");
  await page.keyboard.type("let ai read");
  await page.getByRole("option", { name: /AI: Let AI read this note/ }).click();
  await expect(tab.getByRole("img", { name: "Kept away from AI" })).toHaveCount(0);
  await putCaretAtEnd(page, "p1");
  await page.keyboard.press("Meta+j");
  await expect(page.locator(".ai-box")).toContainText("Summarize");
});

test("a folder kept away from AI keeps its notes and itself from the chat, and Mod+J names the folder", async ({ page }) => {
  await openNote(page, { enabled: true, openFolderId: "f-keys", workspace: {
    folders: [...MEETINGS.folders, { id: "f-keys", name: "Keys", collapsed: false }],
    notes: [MEETINGS.notes[0], { id: "env", title: "Env", folderId: "f-keys", blocksJSON: paragraphJSON("DB_PASSWORD=supersecret9") }],
  } });
  const header = page.getByRole("button", { name: "Folder Keys" });
  await header.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Keep folder away from AI" }).click();
  await expect(header.getByRole("img", { name: "Kept away from AI" })).toBeVisible();
  await header.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Let AI read this folder" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Chat with AI about this folder" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // The open note is in the folder: Mod+J says the folder keeps it away.
  await putCaretAtEnd(page, "p1");
  await page.keyboard.press("Meta+j");
  await expect(page.locator(".ai-box")).toContainText("This note's folder is kept away from AI.");
  await page.keyboard.press("Escape");

  // The chat lists neither the folder nor its notes.
  await answers(page, [{ chunks: ["<tool name=\"list_notes\">{}</tool>"] }, { chunks: ["없어요."] }]);
  await page.keyboard.press("Meta+l");
  const context = chatPanel(page).getByRole("group", { name: "Notes sent with each message" });
  await expect(context).toContainText("kept from AI");
  const input = chatPanel(page).getByRole("textbox", { name: "Message AI" });
  await page.keyboard.type("@Ke");
  await expect(chatPanel(page).getByRole("listbox", { name: "Add to the chat" })).toHaveCount(0);
  await input.fill("노트 목록 보여줘");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await asks(page)).length).toBe(2);
  const requests = JSON.stringify(await asks(page));
  expect(requests).toContain("20261214");
  expect(requests).not.toContain("Env");
  expect(requests).not.toContain("Keys");
  expect(requests).not.toContain("DB_PASSWORD=");
});

test("asked about a folder it was not given, the chat searches and reads notes on its own before proposing", async ({ page }) => {
  await openNote(page, { enabled: true, workspace: MEETINGS });
  await answers(page, [
    { chunks: ["회의 노트를 찾아볼게요.\n", "<tool name=\"list_notes\">{\"folder\": \"회의\"}</tool>"], usage: { inputTokens: 900, outputTokens: 20 } },
    { chunks: ["<tool name=\"read_notes\">{\"notes\": [\"n2\"]}</tool>"], usage: { inputTokens: 1200, outputTokens: 15 } },
    { chunks: ["20261214를 정리했어요.\n", "<rewrite note=\"n2\">\n# 20261214\n## 요약\n- 배포 일정\n</rewrite>\n<rewrite note=\"n3\">\n# 20261215\n</rewrite>"], usage: { inputTokens: 1500, outputTokens: 60 } },
  ]);
  await page.keyboard.press("Meta+l");
  await expect(chatPanel(page).getByRole("button", { name: "Access: all notes" })).toBeVisible();
  await page.keyboard.type("회의 폴더 정리해줘");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await asks(page)).length).toBe(3);
  const [first, second, third] = await asks(page);
  expect(first.system).toContain('<tool name="search_notes">');
  // Each round sends the results of the one before.
  expect(second.messages.at(-1).content).toContain("<tool-result name=\"list_notes\">");
  expect(second.messages.at(-1).content).toContain("n2 | 20261214 | folder \"회의\"");
  expect(third.messages.at(-1).content).toContain("배포 일정 논의");
  // The password in 20261215 never left, though the model listed that note.
  expect(JSON.stringify([first, second, third])).not.toContain("hunter22");

  const answer = chatPanel(page).locator(".ai-chat-message.is-assistant").last();
  await expect(answer).toContainText("20261214를 정리했어요.");
  await expect(answer).toContainText("3,600 in · 95 out tokens");
  await answer.getByRole("button", { name: /Looked through notes · 2 steps/ }).click();
  await expect(answer.getByRole("list", { name: "Steps" })).toContainText("회의 노트를 찾아볼게요.");
  await expect(answer.getByRole("list", { name: "Steps" })).toContainText("Listed notes in 회의");
  await expect(answer.getByRole("list", { name: "Steps" })).toContainText("Read 1 note");
  // Only the note it read in full may be rewritten.
  await expect(answer.getByRole("checkbox")).toHaveCount(1);
  await expect(answer.getByRole("checkbox", { name: "Rewrite 20261214" })).toBeVisible();

  // Limited to the attached notes, it gets no tools.
  await chatPanel(page).getByRole("button", { name: "Access: all notes" }).click();
  await expect(chatPanel(page).getByRole("button", { name: "Access: attached notes only" })).toBeVisible();
  await chatPanel(page).getByRole("textbox", { name: "Message AI" }).fill("또?");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await asks(page)).length).toBe(4);
  expect((await asks(page))[3].system).not.toContain("<tool name=");
  expect((await page.evaluate(() => window.fakeAi.savedChat)).chats[0].access).toBe("attached");
});

test("the head picks the model and its effort from the keyboard, and the left edge resizes the panel", async ({ page }) => {
  await openNote(page, { enabled: true });
  await page.evaluate(() => window.fakeAi.set("anthropic", { ready: true, hasKey: true }));
  await page.keyboard.press("Meta+l");
  const head = chatPanel(page).getByRole("button", { name: "Model: claude-sonnet-5, effort off" });
  await expect(head).toBeVisible();
  await head.click();
  const menu = chatPanel(page).getByRole("dialog", { name: "Model and effort" });
  await expect(menu.getByRole("textbox", { name: "Find a model" })).toBeFocused();
  await expect(menu.getByRole("option", { name: /Claude Sonnet 5/ })).toBeVisible();
  await menu.getByRole("radio", { name: "High" }).click();
  expect(await calls(page)).toContainEqual(["configure", { effort: { provider: "anthropic", value: "high" } }]);
  await expect(chatPanel(page).getByRole("button", { name: "Model: claude-sonnet-5, effort high" })).toBeVisible();
  await menu.getByRole("textbox", { name: "Find a model" }).focus();
  await page.keyboard.type("my-model");
  await page.keyboard.press("Enter");
  expect(await calls(page)).toContainEqual(["configure", { model: { provider: "anthropic", model: "my-model" } }]);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  const panel = chatPanel(page);
  const before = (await panel.boundingBox()).width;
  const edge = panel.getByRole("separator", { name: "Resize AI chat" });
  const box = await edge.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x - 100, box.y + 200, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await panel.boundingBox()).width)).toBe(Math.round(before + 100 + box.width / 2));
  expect(await page.evaluate(() => window.localStorage.getItem("notepane.aiChat.width"))).toBe(String(Math.round(before + 100 + box.width / 2)));
  await edge.dblclick();
  await expect.poll(async () => Math.round((await panel.boundingBox()).width)).toBe(380);
});

test("Settings › AI sets the picked connection's reasoning effort", async ({ page }) => {
  await openAiPage(page);
  await page.evaluate(() => {
    window.fakeAi.set("chatgpt", { ready: true, signedIn: true, account: { email: "you@gmail.com", plan: "plus", workspace: null } });
  });
  await settings(page).getByRole("switch", { name: "Use AI" }).click();
  const picker = settings(page).getByRole("combobox", { name: "Model" });
  await picker.click();
  await page.getByRole("listbox", { name: "Models" }).getByRole("option", { name: /GPT-5.6 mini/ }).click();
  const row = settings(page).locator('[data-setting-id="ai-effort"]');
  await expect(row).toContainText("Reasoning effort");
  await row.getByRole("radio", { name: "High" }).click();
  expect(await calls(page)).toContainEqual(["configure", { effort: { provider: "chatgpt", value: "high" } }]);
});

test("slash commands run from the keyboard: the list, /usage, /effort, a prompt command, /compact and /save", async ({ page }) => {
  await openNote(page, { enabled: true, workspace: MEETINGS, tokens: { [new Date().toISOString().slice(0, 7)]: { "anthropic/claude-sonnet-5": { inputTokens: 5000, outputTokens: 300, requests: 4 } } } });
  await answers(page, [{ chunks: ["회의 두 개를 요약했어요."], usage: { inputTokens: 1200, outputTokens: 40 } }]);
  await page.keyboard.press("Meta+l");
  const input = chatPanel(page).getByRole("textbox", { name: "Message AI" });
  const list = chatPanel(page).getByRole("listbox", { name: "Commands" });

  await page.keyboard.type("/");
  await expect(list.getByRole("option").first()).toContainText("/help");
  await page.keyboard.type("su");
  await expect(list.getByRole("option")).toHaveText([/\/summarize/]);
  await page.keyboard.press("Tab");
  await expect(input).toHaveValue("/summarize ");
  await page.keyboard.type("회의");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await asks(page)).length).toBe(1);
  expect((await asks(page))[0].messages.at(-1).content).toContain("Summarize these: 회의");
  // The bubble shows the command as typed.
  await expect(chatPanel(page).locator(".ai-chat-message.is-user")).toHaveText("/summarize 회의");
  await expect(chatPanel(page)).toContainText("회의 두 개를 요약했어요.");

  await input.fill("/usage");
  await page.keyboard.press("Enter");
  const usage = chatPanel(page).getByRole("note", { name: "Usage" });
  await expect(usage).toContainText("1 answer");
  await expect(usage).toContainText("1,200 in · 40 out tokens");
  await expect(usage).toContainText("claude-sonnet-5");
  await expect(usage).toContainText("5,000 in · 300 out tokens · 4 requests");

  await input.fill("/effort high");
  await page.keyboard.press("Enter");
  expect(await calls(page)).toContainEqual(["configure", { effort: { provider: "anthropic", value: "high" } }]);
  await expect(chatPanel(page).getByRole("status").filter({ hasText: "Reasoning effort set to high." })).toBeVisible();
  await input.fill("/effort turbo");
  await page.keyboard.press("Enter");
  await expect(chatPanel(page)).toContainText("Effort can be off, low, medium, high.");
  // Commands that run here send nothing.
  expect((await asks(page)).length).toBe(1);

  await input.fill("/help");
  await page.keyboard.press("Enter");
  await expect(chatPanel(page).getByRole("note", { name: "Commands" })).toContainText("/compact");

  // ↑ in the empty field brings back what was sent.
  await page.keyboard.press("ArrowUp");
  await expect(input).toHaveValue("/summarize 회의");
  await page.keyboard.press("ArrowDown");
  await expect(input).toHaveValue("");

  await answers(page, [{ chunks: ["- 회의 두 개 요약을 요청함"], usage: { inputTokens: 300, outputTokens: 12 } }]);
  await input.fill("/compact");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await asks(page)).length).toBe(2);
  expect((await asks(page))[1].user).toContain("**You:** /summarize 회의");
  await expect(chatPanel(page)).toContainText("Summary of 2 earlier messages");
  await expect(chatPanel(page).locator(".ai-chat-message.is-user")).toHaveCount(0);

  await input.fill("/save");
  await page.keyboard.press("Enter");
  await expect(chatPanel(page)).toContainText("Saved as a new note");
  const saved = (await calls(page)).filter(([name]) => name === "applyNoteBatch").at(-1)[1];
  expect(saved[0].type).toBe("createNote");
  expect(saved[0].blocksJSON).toContain("회의 두 개 요약을 요청함");
});

test("chats go to the history and come back; a sent message can be edited and sent again; Insert puts an answer in the note", async ({ page }) => {
  await openNote(page, { enabled: true });
  await answers(page, [{ chunks: ["첫 답"] }, { chunks: ["둘째 답"] }, { chunks: ["- 노트에 넣을 줄"] }]);
  await putCaretAtEnd(page, "p1");
  await page.keyboard.press("Meta+l");
  const input = chatPanel(page).getByRole("textbox", { name: "Message AI" });
  await page.keyboard.type("첫 질문");
  await page.keyboard.press("Enter");
  await expect(chatPanel(page)).toContainText("첫 답");

  // Edit and send again: the answer after it goes, the text comes back to the field.
  await chatPanel(page).locator(".ai-chat-message.is-user").hover();
  await chatPanel(page).getByRole("button", { name: "Edit and send again" }).click();
  await expect(input).toHaveValue("첫 질문");
  await expect(chatPanel(page)).not.toContainText("첫 답");
  await input.fill("고친 질문");
  await page.keyboard.press("Enter");
  await expect(chatPanel(page)).toContainText("둘째 답");
  expect((await asks(page))[1].messages).toEqual([{ role: "user", content: "고친 질문" }]);

  await input.fill("/new");
  await page.keyboard.press("Enter");
  await expect(chatPanel(page)).not.toContainText("둘째 답");
  await chatPanel(page).getByRole("button", { name: "Chat history" }).click();
  const history = chatPanel(page).getByRole("dialog", { name: "Chat history" });
  await expect(history.getByRole("option")).toHaveText([/고친 질문/]);
  await page.keyboard.press("Enter");
  await expect(chatPanel(page)).toContainText("둘째 답");
  expect((await page.evaluate(() => window.fakeAi.savedChat)).chats.length).toBe(1);

  await input.fill("넣을 거");
  await page.keyboard.press("Enter");
  const answer = chatPanel(page).locator(".ai-chat-message.is-assistant").last();
  await expect(answer).toContainText("노트에 넣을 줄");
  await answer.getByRole("button", { name: "Insert" }).click();
  await expect(page.locator(".bn-editor")).toContainText("노트에 넣을 줄");
  await expect.poll(() => contentTypes(page)).toContain("bulletListItem:노트에 넣을 줄");
});

test("with a ChatGPT model picked, the panel shows what is left of the plan; an API key model shows none", async ({ page }) => {
  await openNote(page, { enabled: true });
  await page.evaluate(() => {
    const now = Math.floor(Date.now() / 1000);
    window.fakeAi.status.chatgptUsage = {
      windows: [
        { kind: "five_hour", minutes: 300, usedPercent: 66, resetsAt: now + 6720 },
        { kind: "seven_day", minutes: 10080, usedPercent: 92, resetsAt: now + 3 * 86400 },
      ],
      asOf: now,
    };
    window.fakeAi.set("chatgpt", { ready: true, signedIn: true, account: { email: "you@gmail.com", plan: "plus", workspace: null } });
  });
  await page.keyboard.press("Meta+l");
  // Claude with an API key: no plan to show.
  await expect(chatPanel(page).getByRole("status", { name: "ChatGPT plan left" })).toHaveCount(0);
  await page.evaluate(() => window.blocknoteSticky.ai.configure({ model: { provider: "chatgpt", model: "gpt-5.6" } }));
  const meter = chatPanel(page).getByRole("status", { name: "ChatGPT plan left" });
  await expect(meter).toContainText("5-hour");
  await expect(meter).toContainText("34% left");
  await expect(meter).toContainText("↻ 1 h 52 min");
  await expect(meter.locator('[data-tone="high"]')).toContainText("8% left");

  await chatPanel(page).getByRole("textbox", { name: "Message AI" }).fill("/usage");
  await page.keyboard.press("Enter");
  await expect(chatPanel(page).getByRole("note", { name: "Usage" })).toContainText("5-hour limit: 34% left · resets in 1 h 52 min");
});

const RED_PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
const PRICES = {
  folders: [],
  notes: [{
    id: "prices",
    title: "Public API 금액",
    blocksJSON: JSON.stringify([
      { id: "pp", type: "paragraph", props: { backgroundColor: "default", textColor: "default", textAlignment: "left" }, content: [{ type: "text", text: "B2C는 1.5배.", styles: {} }], children: [] },
      { id: "pi", type: "image", props: { url: RED_PIXEL, caption: "요금표", name: "price.png", showPreview: true, previewWidth: 200, backgroundColor: "default", textAlignment: "left" }, children: [] },
    ]),
  }],
};

test("pictures in an attached note go to the model as pictures, pasted ones too, and /images off stops them", async ({ page }) => {
  await openNote(page, { enabled: true, workspace: PRICES });
  await answers(page, [{ supplied: true }, { chunks: ["붙여 넣은 그림도 봤어요."] }, { chunks: ["그림 없이 답해요."] }]);
  await page.keyboard.press("Meta+l");
  const input = chatPanel(page).getByRole("textbox", { name: "Message AI" });
  await input.fill("/add Public API");
  await page.keyboard.press("Enter");
  await expect(chatPanel(page)).toContainText(/~[\d,]+ tokens · \d+ notes? · 1 attachment/);

  await input.fill("이 페이지 요약 가능?");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await asks(page)).length).toBe(1);
  const [first] = await asks(page);
  // The note text carries the marker; the picture rides on the message, led by its label.
  expect(first.system).toContain("[image 1: 요금표]");
  expect(first.system).not.toContain("base64");
  const parts = first.messages.at(-1).content;
  expect(parts[0]).toEqual({ type: "text", text: "이 페이지 요약 가능?" });
  expect(parts[1].text).toMatch(/^Image 1 \(in note n\d, "Public API 금액"\)$/);
  expect(parts[2]).toMatchObject({ type: "image", mediaType: "image/jpeg" });
  expect(parts[2].data.length).toBeGreaterThan(20);
  // While it is answered, the panel says the picture goes unscreened.
  await expect(chatPanel(page)).toContainText("1 attachment goes with it");
  await page.evaluate(() => window.fakeAi.supply(["요금표에는 빨간 칸 하나가 있어요."]));
  await expect(chatPanel(page).locator(".ai-chat-message.is-assistant").last()).toContainText("1 attachment");

  // A pasted picture goes with the next message alone, shown in the bubble.
  await input.focus();
  await page.evaluate(async (url) => {
    const blob = await (await fetch(url)).blob();
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], "shot.png", { type: "image/png" }));
    document.querySelector('[aria-label="Message AI"]').dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, RED_PIXEL);
  await expect(chatPanel(page).getByRole("group", { name: "Pictures for the next message" }).locator("img")).toHaveCount(1);
  await page.keyboard.type("이건?");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await asks(page)).length).toBe(2);
  const pasted = (await asks(page))[1].messages.at(-1).content;
  expect(pasted.map((part) => part.text ?? part.type)).toEqual(["이건?", "Pasted picture 1", "image", expect.stringMatching(/^Image 1 /), "image"]);
  await expect(chatPanel(page).locator(".ai-chat-message.is-user").last().locator("img")).toHaveCount(1);
  await expect(chatPanel(page).getByRole("group", { name: "Pictures for the next message" })).toHaveCount(0);
  // Kept chats hold the small preview, never the picture.
  const saved = (await page.evaluate(() => window.fakeAi.savedChat)).chats[0].messages.find((message) => message.attachments);
  expect(saved.attachments[0].data).toBeUndefined();
  expect(saved.attachments[0].preview).toMatch(/^data:image\/png/);

  await input.fill("/images off");
  await page.keyboard.press("Enter");
  await expect(chatPanel(page)).toContainText("Pictures and files in notes are no longer sent");
  await input.fill("다시");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await asks(page)).length).toBe(3);
  const third = (await asks(page))[2];
  expect(typeof third.messages.at(-1).content).toBe("string");
  expect(third.system).toContain("[image: 요금표, not sent]");
});

test("attached files go too: HTML as its screened text, a PDF as a document, a web picture fetched; video is marked", async ({ page }) => {
  const props = { backgroundColor: "default", textAlignment: "left" };
  await page.addInitScript(() => {
    // NotePane's own files as the asset protocol would give them.
    const assets = {
      "notepane-asset://local/aaa.html": ["text/html", "<html><head><title>USD KRW</title><style>p{}</style><script>alert(1)</script></head><body><p>1 USD = 1,380 KRW</p><p>password: hunter22</p></body></html>"],
      "notepane-asset://local/bbb.pdf": ["application/pdf", "%PDF-1.4 fake"],
    };
    const realFetch = window.fetch.bind(window);
    window.fetch = (url, ...rest) => {
      const entry = assets[String(url).replace(/\?original$/, "")];
      return entry ? Promise.resolve(new Response(entry[1], { headers: { "content-type": entry[0] } })) : realFetch(url, ...rest);
    };
  });
  await page.addInitScript(installFakeBridge, { enabled: true, workspace: { folders: [], notes: [{ id: "files", title: "Rates", blocksJSON: JSON.stringify([
    { id: "a", type: "file", props: { ...props, url: "notepane-asset://local/aaa.html", name: "usd_krw_source.html", caption: "" }, children: [] },
    { id: "b", type: "file", props: { ...props, url: "notepane-asset://local/bbb.pdf", name: "report.pdf", caption: "" }, children: [] },
    { id: "c", type: "video", props: { ...props, url: "notepane-asset://local/ccc.mp4", name: "clip.mp4", caption: "", showPreview: true, previewWidth: 300 }, children: [] },
    { id: "d", type: "image", props: { ...props, url: "https://example.com/chart.png", name: "chart.png", caption: "Chart", showPreview: true, previewWidth: 200 }, children: [] },
  ]) }] } });
  await page.addInitScript((pixel) => {
    window.blocknoteSticky.ai.fetchFile = async (url) => {
      window.fakeAi.calls.push(["fetchFile", url]);
      return { ok: true, value: { mediaType: "image/png", data: pixel.replace(/^data:[^,]*,/, "") } };
    };
  }, RED_PIXEL);
  await page.goto("/");
  await expect(blockText(page, "p1")).toBeVisible();
  await page.keyboard.press("Meta+l");
  const input = chatPanel(page).getByRole("textbox", { name: "Message AI" });
  await input.fill("/add Rates");
  await page.keyboard.press("Enter");
  await expect(chatPanel(page)).toContainText(/~[\d,]+ tokens · \d+ notes? · 3 attachments/);
  await input.fill("환율이 얼마야?");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await asks(page)).length).toBe(1);
  const [request] = await asks(page);
  expect(request.system).toContain("[file 1: usd_krw_source.html]");
  expect(request.system).toContain("[file 2: report.pdf]");
  expect(request.system).toMatch(/\[video or sound: clip\.mp4, not read\]|\[video: .*not read\]/);
  expect(request.system).toContain("[image 3: Chart]");
  const parts = request.messages.at(-1).content;
  const html = parts.find((part) => part.type === "text" && part.text.startsWith("File 1, usd_krw_source.html"));
  expect(html.text).toContain("USD KRW");
  expect(html.text).toContain("1 USD = 1,380 KRW");
  expect(html.text).not.toContain("alert(1)");
  // A file's text is screened like the notes.
  expect(html.text).not.toContain("hunter22");
  expect(parts.find((part) => part.type === "file")).toMatchObject({ mediaType: "application/pdf", name: "report.pdf" });
  expect(parts.filter((part) => part.type === "image")).toHaveLength(1);
  expect(await calls(page)).toContainEqual(["fetchFile", "https://example.com/chart.png"]);
});

// A ZIP archive of `files` ({ name: text }), deflated as Office writes them; CRCs are left 0,
// which the reader does not check.
function zipOf(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = Buffer.from(name);
    const data = deflateRawSync(Buffer.from(text));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(centrals.length / 2, 8);
  end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

test("Word and Excel files go as their screened text, and a web picture is fetched once per chat", async ({ page }) => {
  const props = { backgroundColor: "default", textAlignment: "left" };
  const docx = zipOf({
    "word/document.xml": "<w:document xmlns:w=\"w\"><w:body><w:p><w:r><w:t>Q4 budget</w:t></w:r></w:p><w:p><w:r><w:t>total</w:t><w:tab/><w:t>4,210 USD</w:t></w:r></w:p><w:p><w:r><w:t>password: hunter22</w:t></w:r></w:p></w:body></w:document>",
  }).toString("base64");
  const xlsx = zipOf({
    "xl/workbook.xml": "<workbook><sheets><sheet name=\"Rates\"/></sheets></workbook>",
    "xl/sharedStrings.xml": "<sst><si><t>USD</t></si><si><t>KRW</t></si></sst>",
    "xl/worksheets/sheet1.xml": "<worksheet><sheetData><row><c t=\"s\"><v>0</v></c><c t=\"s\"><v>1</v></c></row><row><c><v>1</v></c><c><v>1380</v></c></row></sheetData></worksheet>",
  }).toString("base64");
  await page.addInitScript(({ docxData, xlsxData }) => {
    const bytes = (base64) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const assets = {
      "notepane-asset://local/plan.docx": ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes(docxData)],
      "notepane-asset://local/rates.xlsx": ["application/octet-stream", bytes(xlsxData)],
    };
    const realFetch = window.fetch.bind(window);
    window.fetch = (url, ...rest) => {
      const entry = assets[String(url).replace(/\?original$/, "")];
      return entry ? Promise.resolve(new Response(entry[1], { headers: { "content-type": entry[0] } })) : realFetch(url, ...rest);
    };
  }, { docxData: docx, xlsxData: xlsx });
  await page.addInitScript(installFakeBridge, { enabled: true, workspace: { folders: [], notes: [{ id: "office", title: "Budget", blocksJSON: JSON.stringify([
    { id: "a", type: "file", props: { ...props, url: "notepane-asset://local/plan.docx", name: "plan.docx", caption: "" }, children: [] },
    { id: "b", type: "file", props: { ...props, url: "notepane-asset://local/rates.xlsx", name: "rates.xlsx", caption: "" }, children: [] },
    { id: "c", type: "image", props: { ...props, url: "https://example.com/chart.png", name: "chart.png", caption: "Chart", showPreview: true, previewWidth: 200 }, children: [] },
  ]) }] } });
  await page.addInitScript((pixel) => {
    window.blocknoteSticky.ai.fetchFile = async (url) => {
      window.fakeAi.calls.push(["fetchFile", url]);
      return { ok: true, value: { mediaType: "image/png", data: pixel.replace(/^data:[^,]*,/, "") } };
    };
  }, RED_PIXEL);
  await page.goto("/");
  await expect(blockText(page, "p1")).toBeVisible();
  await page.keyboard.press("Meta+l");
  const input = chatPanel(page).getByRole("textbox", { name: "Message AI" });
  await input.fill("/add Budget");
  await page.keyboard.press("Enter");
  await input.fill("총액이 얼마야?");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await asks(page)).length).toBe(1);
  const parts = (await asks(page))[0].messages.at(-1).content;
  const word = parts.find((part) => part.type === "text" && part.text.startsWith("File 1, plan.docx"));
  expect(word.text).toContain("Q4 budget\ntotal\t4,210 USD");
  expect(word.text).not.toContain("hunter22");
  const sheet = parts.find((part) => part.type === "text" && part.text.startsWith("File 2, rates.xlsx"));
  expect(sheet.text).toContain("Sheet Rates\nUSD\tKRW\n1\t1380");
  // The picture is the only part a person's screening cannot reach.
  await expect(chatPanel(page)).toContainText("1 picture or PDF not screened");

  await input.fill("환율은?");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await asks(page)).length).toBe(2);
  expect((await asks(page))[1].messages.at(-1).content.filter((part) => part.type === "image")).toHaveLength(1);
  expect((await calls(page)).filter(([name]) => name === "fetchFile")).toHaveLength(1);
});
