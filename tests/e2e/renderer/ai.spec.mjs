import { expect, test } from "@playwright/test";
import { modifierShortcut } from "../support/renderer-helpers.mjs";

// Settings › AI (src/ui/aiPreferences.jsx, docs/ai.md) against a fake `window.blocknoteSticky.ai`
// that answers as the main process does: connections by family, a key checked before it is
// saved, ChatGPT's sign-in waiting for the browser, the Codex CLI's terminal commands, a local
// server found or not, and the model picker across every ready connection.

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
    folderId: null,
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
    families: [
      { id: "gpt", label: "GPT · OpenAI" },
      { id: "claude", label: "Claude · Anthropic" },
      { id: "gemini", label: "Gemini · Google" },
      { id: "local", label: "On this computer" },
    ],
    connections: [
      { id: "chatgpt", family: "gpt", label: "ChatGPT", kind: "signin" },
      { id: "codex", family: "gpt", label: "Codex CLI", kind: "cli" },
      { id: "anthropic", family: "claude", label: "API key", kind: "key", keyUrl: "https://platform.claude.com/settings/keys" },
      { id: "gemini", family: "gemini", label: "API key", kind: "key", keyUrl: "https://aistudio.google.com/apikey", termsUrl: "https://ai.google.dev/gemini-api/terms" },
      { id: "ollama", family: "local", label: "Ollama", kind: "local" },
      { id: "lmstudio", family: "local", label: "LM Studio", kind: "local" },
    ],
    providers: {
      chatgpt: { ready: false, signedIn: false, account: null, loginPending: false, lastError: null },
      codex: { ready: false, installed: false, signedIn: false, path: null, installCommand: "npm i -g @openai/codex", signInCommand: "codex login" },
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
    codex: [{ id: "gpt-5.6-codex", name: "GPT-5.6 Codex" }],
    anthropic: [{ id: "claude-sonnet-5", name: "Claude Sonnet 5" }],
    ollama: [{ id: "llama3:8b", name: "llama3:8b" }],
  };
  const cancelled = new Set();
  window.fakeAi = {
    calls,
    status,
    // What the next answers say: { chunks, hold } streamed as text pieces, or { error }.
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
    listNotes: async () => [{ ...note }],
    listTrash: async () => [],
    listFolders: async () => [],
    activateNote: async () => ({ ...note }),
    getAppTheme: async () => ({ themeId: "notepane-light", mode: "light" }),
    getLayoutMode: async () => "tabs",
    getEditorPreferences: async () => ({}),
    listFonts: async () => [],
    updateAppearance: async () => undefined,
    listNoteVersions: async () => [],
    saveContent: async () => ({ ...note }),
    onNotesChanged: () => () => {},
    ai: {
      getStatus: async (options) => {
        calls.push(["getStatus", options?.fresh === true]);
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
        value: provider === "codex"
          ? { account: { email: "you@gmail.com", plan: "pro", workspace: null }, windows: [{ kind: "five_hour", minutes: 300, usedPercent: 66, resetsAt: Math.floor(Date.now() / 1000) + 6720 }], credits: null, asOf: 1 }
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
      ask: async ({ requestId, system, user }, onEvent) => {
        calls.push(["ask", { system, user }]);
        const plan = window.fakeAi.answers.shift() ?? { chunks: ["OK"] };
        if (plan.error) {
          return { ok: false, error: plan.error };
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
        onEvent({ type: "done" });
        return { ok: true };
      },
      cancel: async (requestId) => {
        calls.push(["cancel"]);
        cancelled.add(requestId);
        window.fakeAi.release?.();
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
  await expect(row(page, "codex")).toContainText("Not installed");
  await expect(row(page, "codex").locator("code")).toHaveText("npm i -g @openai/codex");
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

test("ChatGPT waits for the browser and can be cancelled; the Codex CLI is looked for again", async ({ page }) => {
  await openAiPage(page);
  await row(page, "chatgpt").getByRole("button", { name: "Continue with ChatGPT" }).click();
  await expect(row(page, "chatgpt")).toContainText("Waiting for your browser…");
  await row(page, "chatgpt").getByRole("button", { name: "Cancel" }).click();
  await expect(row(page, "chatgpt")).toContainText("Sign-in needed");
  expect(await calls(page)).toContainEqual(["chatgptLogin", { anotherAccount: false }]);

  await page.evaluate(() => window.fakeAi.set("codex", { installed: true, signedIn: false }));
  await expect(row(page, "codex")).toContainText("Sign-in needed");
  await expect(row(page, "codex").locator("code")).toHaveText("codex login");
  await row(page, "codex").getByRole("button", { name: "Check again" }).click();
  expect(await calls(page)).toContainEqual(["getStatus", true]);
});

test("the model picker lists ready connections' models, filters as you type, and saves the pick", async ({ page }) => {
  await openAiPage(page);
  await page.evaluate(() => {
    window.fakeAi.set("chatgpt", { ready: true, signedIn: true, account: { email: "you@gmail.com", plan: "plus", workspace: null } });
    window.fakeAi.set("codex", { ready: true, installed: true, signedIn: true });
  });
  await expect(row(page, "chatgpt")).toContainText("you@gmail.com · plus");
  await expect(row(page, "codex")).toContainText("Connected");
  // The Codex plan's usage shows once it is connected.
  await expect(settings(page).getByRole("region", { name: "Usage" })).toContainText("5-hour limit 66% used · resets in 1 h 52 min");

  const picker = settings(page).getByRole("combobox", { name: "Model" });
  await expect(picker).toBeEnabled();
  await picker.click();
  const menu = page.getByRole("listbox", { name: "Models" });
  await expect(menu.getByRole("group", { name: "GPT · ChatGPT" })).toBeVisible();
  await expect(menu.getByRole("group", { name: "GPT · Codex CLI" })).toBeVisible();
  await picker.fill("mini");
  await expect(menu.getByRole("option")).toHaveText([/GPT-5.6 mini/, /Use “mini” · GPT · ChatGPT/, /Use “mini” · GPT · Codex CLI/]);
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

test("Mod+J does nothing while AI is off, and the palette has no AI commands", async ({ page }) => {
  await openNote(page);
  await putCaretAtEnd(page, "p1");
  await page.keyboard.press("Meta+j");
  await page.waitForTimeout(200);
  await expect(box(page)).toHaveCount(0);
  await page.keyboard.press("Meta+p");
  await page.keyboard.type(">AI:");
  await expect(page.getByRole("option", { name: /AI: Summarize/ })).toHaveCount(0);
});

test("Summarize streams into the box and goes in under the title only on Insert, in one undo step", async ({ page }) => {
  await openNote(page, { enabled: true });
  await answers(page, [{ chunks: ["- Meet Mina", " on Friday\n- Book", " the venue"] }]);
  await putCaretAtEnd(page, "p1");
  await page.keyboard.press("Meta+j");
  await expect(box(page).getByRole("option")).toHaveText([/Summarize.*Whole note/, /Polish.*This line/, /Continue writing.*From the cursor/, /Pull out to-dos.*Whole note/]);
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
  await page.keyboard.press("Shift+Alt+ArrowLeft");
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
