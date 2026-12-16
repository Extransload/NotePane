// "Connect your own AI" (docs/ai.md): the settings Settings › AI shows and changes, and one
// answer from the model picked there. Off until the user turns it on; while off nothing is sent
// anywhere. Ported from TablePeek's AiSettings (crates/tablepeek-server/src/ai.rs).
//
// local/ai.json holds what is not secret: on/off, the model picked (a model on one connection),
// and a local server's address when it is not the default. API keys and the ChatGPT sign-in live
// in their own secrets file, local/ai-secrets.json (0600; Electron safeStorage on Windows),
// apart from sync's secrets.json, which a sync disconnect clears.
//
// The connections themselves: providers.cjs (API keys and local servers over HTTP) and
// chatgpt.cjs (Sign in with ChatGPT).

const fs = require("fs");
const path = require("path");
const { writeFileAtomic } = require("../atomicWrite.cjs");
const { AiError } = require("./errors.cjs");
const {
  AI_FAMILIES,
  AI_PROVIDERS,
  callFor,
  listModels,
  providerById,
  streamAnswer,
} = require("./providers.cjs");

const CONFIG_FILE = "ai.json";
// The AI chat panel's conversation (src/hooks/useAiChat.js), on this device only.
const CHAT_FILE = "ai-chat.json";
// Messages a saved conversation keeps; older ones fall off the front.
const CHAT_MESSAGE_LIMIT = 200;

function keySecret(provider) {
  return `key:${provider}`;
}

function readConfig(filePath) {
  try {
    const value = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return normalizeConfig(value);
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.error("[NotePane] Could not read ai.json; AI starts off:", error);
    }
    return normalizeConfig({});
  }
}

// ai.json as this version knows it: a model on a connection it does not offer (an older or newer
// version's) is dropped, the rest still holds.
function normalizeConfig(value) {
  const source = value && typeof value === "object" ? value : {};
  const model = source.model
    && providerById(source.model.provider)
    && typeof source.model.model === "string"
    && source.model.model.trim()
    ? { provider: source.model.provider, model: source.model.model.trim() }
    : null;
  const urls = {};
  for (const [provider, url] of Object.entries(source.urls ?? {})) {
    if (providerById(provider)?.kind === "local" && typeof url === "string" && url.trim()) {
      urls[provider] = url.trim().replace(/\/+$/, "");
    }
  }
  const chatgptUsage = source.chatgptUsage && Array.isArray(source.chatgptUsage.windows)
    ? { windows: source.chatgptUsage.windows, asOf: Number(source.chatgptUsage.asOf) || null }
    : null;
  // The reasoning effort picked per connection; one a connection does not offer is dropped.
  const effort = {};
  for (const [provider, value] of Object.entries(source.effort ?? {})) {
    if (providerById(provider)?.efforts?.includes(value)) {
      effort[provider] = value;
    }
  }
  return {
    enabled: source.enabled === true,
    model,
    urls,
    effort,
    chatgptUsage,
    tokens: normalizeTokens(source.tokens),
  };
}

// The effort each connection that offers one uses: the picked one, else its default.
function effortOf(config, provider) {
  return config.effort[provider] ?? providerById(provider)?.defaultEffort ?? null;
}

// How many months of token totals ai.json keeps: this one and the one before.
const TOKEN_MONTHS = 2;

// { "2026-12": { "chatgpt/gpt-6.2": { inputTokens, outputTokens, requests } } }, the latest months.
function normalizeTokens(value) {
  const count = (number) => (Number.isInteger(number) && number >= 0 ? number : 0);
  const months = Object.entries(value && typeof value === "object" ? value : {})
    .filter(([month, models]) => /^\d{4}-\d{2}$/.test(month) && models && typeof models === "object")
    .sort(([a], [b]) => b.localeCompare(a))
    .slice(0, TOKEN_MONTHS);
  return Object.fromEntries(months.map(([month, models]) => [month, Object.fromEntries(
    Object.entries(models).map(([name, totals]) => [name, {
      inputTokens: count(totals?.inputTokens),
      outputTokens: count(totals?.outputTokens),
      requests: count(totals?.requests),
    }]),
  )]));
}

// A conversation as this version keeps it: { messages: [{ role, content, … }], attached:
// [{ kind: "note" | "folder", id }], includeCurrent, access: "all" | "attached" }. What a message carries besides its role
// and text (tokens, the notes it saw, what was applied) is the renderer's and kept as it is.
function normalizeChat(value) {
  const source = value && typeof value === "object" ? value : {};
  const messages = (Array.isArray(source.messages) ? source.messages : [])
    .filter((message) => (message?.role === "user" || message?.role === "assistant") && typeof message.content === "string")
    .slice(-CHAT_MESSAGE_LIMIT);
  const attached = (Array.isArray(source.attached) ? source.attached : [])
    .filter((entry) => (entry?.kind === "note" || entry?.kind === "folder") && typeof entry.id === "string")
    .map(({ kind, id }) => ({ kind, id }));
  return {
    messages,
    attached,
    includeCurrent: source.includeCurrent !== false,
    access: source.access === "attached" ? "attached" : "all",
  };
}

// "2026-12", in local time.
function monthOf(time) {
  const date = new Date(time);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function createAiService({
  directory,
  secrets,
  fetch,
  chatgpt,
  headerWindows,
  now = () => Date.now(),
}) {
  const configPath = path.join(directory, CONFIG_FILE);
  const chatPath = path.join(directory, CHAT_FILE);
  let config = readConfig(configPath);
  const listeners = new Set();

  function persist() {
    writeFileAtomic(configPath, JSON.stringify(config, null, 2));
  }

  function key(provider) {
    const value = secrets.read()[keySecret(provider)];
    return typeof value === "string" && value ? value : null;
  }

  function localUrl(provider) {
    return config.urls[provider] || providerById(provider).baseUrl;
  }

  // What Settings › AI shows. Local servers are not probed here: whether one is running shows when
  // its models are listed.
  async function getStatus() {
    const chatgptStatus = chatgpt.status();
    const stored = secrets.read();
    const providers = {};
    for (const entry of AI_PROVIDERS) {
      if (entry.kind === "signin") {
        providers[entry.id] = { ready: chatgptStatus.signedIn, ...chatgptStatus };
      } else if (entry.kind === "key") {
        const hasKey = typeof stored[keySecret(entry.id)] === "string";
        providers[entry.id] = { ready: hasKey, hasKey };
      } else {
        providers[entry.id] = { ready: null, url: localUrl(entry.id), defaultUrl: entry.baseUrl };
      }
    }
    return {
      enabled: config.enabled,
      model: config.model,
      families: AI_FAMILIES,
      connections: AI_PROVIDERS,
      providers,
      effort: Object.fromEntries(AI_PROVIDERS
        .filter((entry) => entry.efforts.length > 0)
        .map((entry) => [entry.id, effortOf(config, entry.id)])),
      tokens: config.tokens,
    };
  }

  async function notify() {
    if (listeners.size === 0) {
      return;
    }
    const status = await getStatus();
    for (const listener of listeners) {
      listener(status);
    }
  }

  chatgpt.onChange(() => {
    notify().catch((error) => console.error("[NotePane] AI status:", error));
  });

  // { enabled?, model? ({ provider, model } or null), urls? ({ ollama: "http://…" }, "" for the default),
  // effort? ({ provider, value }; a value the provider does not offer is ignored) }
  async function configure(patch = {}) {
    const next = { ...config, urls: { ...config.urls }, effort: { ...config.effort } };
    if (patch.effort && providerById(patch.effort.provider)?.efforts?.includes(patch.effort.value)) {
      next.effort[patch.effort.provider] = patch.effort.value;
    }
    if (typeof patch.enabled === "boolean") {
      next.enabled = patch.enabled;
    }
    if ("model" in patch) {
      next.model = patch.model;
    }
    for (const [provider, url] of Object.entries(patch.urls ?? {})) {
      if (url) {
        next.urls[provider] = url;
      } else {
        delete next.urls[provider];
      }
    }
    config = normalizeConfig(next);
    persist();
    await notify();
    return getStatus();
  }

  // Saves a key after the provider accepts it (its model list answers), so a mistyped key is
  // refused here and not at the first request. `null` deletes the key.
  async function setKey(provider, value) {
    if (providerById(provider)?.kind !== "key") {
      throw new TypeError(`${provider} takes no API key`);
    }
    if (value === null) {
      secrets.update({ [keySecret(provider)]: null });
      await notify();
      return getStatus();
    }
    const trimmed = String(value ?? "").trim();
    if (!trimmed) {
      throw new AiError("ai_no_key", "Paste an API key first");
    }
    await listModels({ provider, key: trimmed, fetch });
    secrets.update({ [keySecret(provider)]: trimmed });
    await notify();
    return getStatus();
  }

  // The models a connection lists now (the account's, for ChatGPT).
  async function models(provider) {
    const entry = providerById(provider);
    if (!entry) {
      throw new TypeError(`Unknown AI connection ${provider}`);
    }
    if (entry.kind === "signin") {
      return chatgpt.models();
    }
    return listModels({
      provider,
      key: entry.kind === "key" ? key(provider) : null,
      baseUrl: entry.kind === "local" ? localUrl(provider) : null,
      fetch,
    });
  }

  // How much of the ChatGPT plan is used, as its last answer said.
  async function usage(provider) {
    if (provider === "chatgpt") {
      return {
        account: chatgpt.status().account,
        windows: config.chatgptUsage?.windows ?? [],
        asOf: config.chatgptUsage?.asOf ?? null,
      };
    }
    return null;
  }

  function recordChatgptWindows(windows) {
    config = { ...config, chatgptUsage: { windows, asOf: Math.floor(now() / 1000) } };
    persist();
  }

  // Adds one answer's tokens to this month's total for its model, kept on this device only.
  function recordTokens(provider, model, { inputTokens, outputTokens }) {
    const month = monthOf(now());
    const name = `${provider}/${model}`;
    const models = { ...config.tokens[month] };
    const before = models[name] ?? { inputTokens: 0, outputTokens: 0, requests: 0 };
    models[name] = {
      inputTokens: before.inputTokens + (inputTokens ?? 0),
      outputTokens: before.outputTokens + (outputTokens ?? 0),
      requests: before.requests + 1,
    };
    config = { ...config, tokens: normalizeTokens({ ...config.tokens, [month]: models }) };
    persist();
    notify().catch((error) => console.error("[NotePane] AI status:", error));
  }

  // One answer from the picked model, as events: { type: "text", text } pieces to append, the
  // tokens it took ({ type: "usage", inputTokens, outputTokens }, when the provider says), then
  // { type: "done" }. `messages` is a conversation to answer instead of the one `user` turn.
  // Failures are thrown as AiError.
  async function* ask({ system, user, messages = null, signal }) {
    if (!config.enabled) {
      throw new AiError("ai_off", "AI is off. Turn it on in Settings › AI.");
    }
    if (!config.model) {
      throw new AiError("ai_no_model", "Pick a model in Settings › AI first.");
    }
    const { provider, model } = config.model;
    const entry = providerById(provider);
    const call = callFor({
      provider,
      model,
      key: entry.kind === "key" ? key(provider) : null,
      baseUrl: entry.kind === "local" ? localUrl(provider) : null,
      effort: effortOf(config, provider),
      chatgpt: entry.kind === "signin"
        ? { accessToken: await chatgpt.accessToken(), apiBase: chatgpt.apiBase() }
        : null,
    });
    for await (const event of streamAnswer({
      call,
      system,
      user,
      messages,
      fetch,
      signal,
      limitsOf: entry.kind === "signin" ? headerWindows : null,
    })) {
      if (event.type === "limits") {
        recordChatgptWindows(event.windows);
        continue;
      }
      if (event.type === "usage") {
        recordTokens(provider, model, event);
      }
      yield event;
    }
  }

  function loadChat() {
    try {
      return normalizeChat(JSON.parse(fs.readFileSync(chatPath, "utf8")));
    } catch {
      return normalizeChat(null);
    }
  }

  // An empty conversation removes the file, so New chat leaves nothing of the last one behind.
  function saveChat(chat) {
    const next = normalizeChat(chat);
    if (next.messages.length === 0 && next.attached.length === 0 && next.includeCurrent && next.access === "all") {
      fs.rmSync(chatPath, { force: true });
    } else {
      writeFileAtomic(chatPath, JSON.stringify(next));
    }
    return next;
  }

  return {
    ask,
    configure,
    loadChat,
    saveChat,
    getStatus,
    models,
    setKey,
    usage,
    chatgptLogin: (options) => chatgpt.startLogin(options),
    chatgptCancelLogin: () => chatgpt.cancelLogin(),
    async chatgptLogout() {
      await chatgpt.logout();
      config = { ...config, chatgptUsage: null };
      persist();
      await notify();
    },
    onStatus(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

module.exports = { createAiService, normalizeChat, normalizeConfig };
