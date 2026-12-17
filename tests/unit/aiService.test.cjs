// Settings › AI's service (electron/ai/aiService.cjs, docs/ai.md): off until turned on, keys
// checked before they are saved and kept apart from ai.json, the model picked on one connection,
// and an answer from whichever kind of connection that is.

const fs = require("fs");
const os = require("os");
const path = require("path");
const test = require("node:test");
const assert = require("node:assert/strict");
const { createAiService } = require("../../electron/ai/aiService.cjs");

const directories = [];

test.after(() => {
  while (directories.length > 0) {
    fs.rmSync(directories.pop(), { recursive: true, force: true });
  }
});

function memorySecrets() {
  let stored = {};
  return {
    read: () => ({ ...stored }),
    update(patch) {
      const next = { ...stored };
      for (const [key, value] of Object.entries(patch)) {
        if (value === null || value === undefined) {
          delete next[key];
        } else {
          next[key] = value;
        }
      }
      stored = next;
      return next;
    },
  };
}

function fakeChatgpt() {
  const listeners = new Set();
  return {
    signedIn: false,
    status() {
      return { signedIn: this.signedIn, account: this.signedIn ? { email: "a@b.c", plan: "plus", workspace: null } : null, loginPending: false, lastError: null };
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit() {
      for (const listener of listeners) {
        listener(this.status());
      }
    },
    async accessToken() {
      return "chatgpt-token";
    },
    apiBase: () => "https://chatgpt.example/v1",
    models: async () => [{ id: "gpt-5.6", name: "GPT-5.6" }],
    async logout() {
      this.signedIn = false;
    },
  };
}

function sse(...payloads) {
  return new Response(payloads.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join(""), { status: 200 });
}

function setup({ fetch = async () => { throw new Error("no network in this test"); } } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "notepane-ai-"));
  directories.push(directory);
  const secrets = memorySecrets();
  const chatgpt = fakeChatgpt();
  const make = () => createAiService({
    directory,
    secrets,
    fetch,
    chatgpt,
    headerWindows: () => [{ kind: "five_hour", minutes: 300, usedPercent: 12, resetsAt: null }],
    now: () => 1_800_000_000_000,
  });
  return { directory, secrets, chatgpt, service: make(), make };
}

async function collect(iterable) {
  const events = [];
  for await (const event of iterable) {
    events.push(event);
  }
  return events;
}

test("AI starts off, and asking while off or without a model is refused before anything is sent", async () => {
  let sent = 0;
  const { service } = setup({ fetch: async () => { sent += 1; return sse(); } });
  const status = await service.getStatus();
  assert.equal(status.enabled, false);
  assert.equal(status.model, null);
  assert.deepEqual(status.connections.map((connection) => connection.id), ["chatgpt", "anthropic", "gemini", "ollama", "lmstudio"]);
  await assert.rejects(collect(service.ask({ system: "s", user: "u" })), { code: "ai_off" });
  await service.configure({ enabled: true });
  await assert.rejects(collect(service.ask({ system: "s", user: "u" })), { code: "ai_no_model" });
  assert.equal(sent, 0);
});

test("a key is saved only once the provider accepts it, and never lands in ai.json", async () => {
  let accept = false;
  const fetch = async (url, init) => {
    assert.equal(url, "https://api.anthropic.com/v1/models?limit=1000");
    return accept
      ? new Response(JSON.stringify({ data: [{ id: "claude-sonnet-5", display_name: "Claude Sonnet 5" }] }), { status: 200 })
      : new Response(JSON.stringify({ error: { message: `bad key ${init.headers["x-api-key"]}` } }), { status: 401 });
  };
  const { service, secrets, directory } = setup({ fetch });
  await assert.rejects(service.setKey("anthropic", " sk-wrong "), { code: "ai_provider_error", message: "AI provider error (401): bad key sk-wrong" });
  assert.equal(secrets.read()["key:anthropic"], undefined);

  accept = true;
  const status = await service.setKey("anthropic", "sk-right");
  assert.equal(status.providers.anthropic.hasKey, true);
  assert.equal(secrets.read()["key:anthropic"], "sk-right");
  await service.configure({ enabled: true });
  assert.equal(fs.readFileSync(path.join(directory, "ai.json"), "utf8").includes("sk-right"), false);
  assert.deepEqual(await service.models("anthropic"), [{ id: "claude-sonnet-5", name: "Claude Sonnet 5" }]);

  await service.setKey("anthropic", null);
  assert.equal((await service.getStatus()).providers.anthropic.hasKey, false);
});

test("the picked model and a local server's address outlast a restart; an unknown connection is dropped", async () => {
  const { service, make, directory } = setup();
  await service.configure({ enabled: true, model: { provider: "ollama", model: "llama3" }, urls: { ollama: "http://127.0.0.1:9000/v1/" } });
  const reopened = await make().getStatus();
  assert.equal(reopened.enabled, true);
  assert.deepEqual(reopened.model, { provider: "ollama", model: "llama3" });
  assert.equal(reopened.providers.ollama.url, "http://127.0.0.1:9000/v1");
  assert.equal(reopened.providers.lmstudio.url, "http://localhost:1234/v1");

  fs.writeFileSync(path.join(directory, "ai.json"), JSON.stringify({ enabled: true, model: { provider: "someday", model: "x" } }));
  assert.equal((await make().getStatus()).model, null);
  await make().configure({ urls: { ollama: "" } });
  assert.equal((await make().getStatus()).providers.ollama.url, "http://localhost:11434/v1");
});

test("an answer comes from whichever connection the model is on", async () => {
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url, headers: init.headers });
    if (url.endsWith("/responses")) {
      return sse({ type: "response.output_text.delta", delta: "plan answer" }, { type: "response.completed" });
    }
    return sse({ choices: [{ delta: { content: "local answer" } }] });
  };
  const { service, make } = setup({ fetch });
  await service.configure({ enabled: true, model: { provider: "lmstudio", model: "qwen" } });
  const local = await collect(service.ask({ system: "sys", user: "note" }));
  assert.deepEqual(local, [{ type: "text", text: "local answer" }, { type: "done" }]);
  assert.equal(requests[0].url, "http://localhost:1234/v1/chat/completions");
  assert.equal(requests[0].headers.authorization, undefined);

  // The plan's usage windows ride on its answers and are kept for the Usage section.
  await service.configure({ model: { provider: "chatgpt", model: "gpt-5.6" } });
  const heard = [];
  service.onStatus((status) => heard.push(status.chatgptUsage));
  const plan = await collect(service.ask({ system: "sys", user: "note" }));
  assert.deepEqual(plan, [{ type: "text", text: "plan answer" }, { type: "done" }]);
  assert.equal(requests[1].headers.authorization, "Bearer chatgpt-token");
  const usage = await make().usage("chatgpt");
  assert.deepEqual(usage.windows, [{ kind: "five_hour", minutes: 300, usedPercent: 12, resetsAt: null }]);
  assert.equal(usage.asOf, 1_800_000_000);
  // The new windows reach the status listeners at once, for the chat panel's plan meter.
  assert.deepEqual(heard.at(-1), { windows: usage.windows, asOf: 1_800_000_000 });
  assert.deepEqual((await service.getStatus()).chatgptUsage, { windows: usage.windows, asOf: 1_800_000_000 });

  await service.configure({ model: { provider: "gemini", model: "gemini-3-flash" } });
  await assert.rejects(collect(service.ask({ system: "s", user: "u" })), { code: "ai_no_key" });
});

test("a ChatGPT sign-in finishing in the browser reaches every listener as a new status", async () => {
  const { service, chatgpt } = setup();
  const heard = [];
  service.onStatus((status) => heard.push(status.providers.chatgpt.ready));
  chatgpt.signedIn = true;
  chatgpt.emit();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(heard, [true]);
  await service.chatgptLogout();
  assert.deepEqual(heard, [true, false]);
});

test("each answer's tokens add up by model for the month, and status carries the totals", async () => {
  const fetch = async () => sse(
    { choices: [{ delta: { content: "a" } }] },
    { choices: [], usage: { prompt_tokens: 100, completion_tokens: 10 } },
  );
  const { service, make } = setup({ fetch });
  await service.configure({ enabled: true, model: { provider: "lmstudio", model: "qwen" } });
  const events = await collect(service.ask({ system: "s", user: "u" }));
  assert.deepEqual(events.at(-2), { type: "usage", inputTokens: 100, outputTokens: 10 });
  await collect(service.ask({ system: "s", user: "u" }));
  const month = `${new Date(1_800_000_000_000).getFullYear()}-${String(new Date(1_800_000_000_000).getMonth() + 1).padStart(2, "0")}`;
  const expected = { [month]: { "lmstudio/qwen": { inputTokens: 200, outputTokens: 20, requests: 2 } } };
  assert.deepEqual((await service.getStatus()).tokens, expected);
  // Kept in ai.json, so a restart still has them.
  assert.deepEqual((await make().getStatus()).tokens, expected);
});

test("the chat history is kept on this device as it was saved, and an empty one leaves no file", async () => {
  const { directory, service, make } = setup();
  const chatFile = path.join(directory, "ai-chat.json");
  const empty = { id: "chat-1", updatedAt: 0, messages: [], attached: [], includeCurrent: true, access: "all", images: true };
  assert.deepEqual(service.loadChat(), { chats: [empty], currentId: "chat-1" });
  service.saveChat({
    currentId: "b",
    chats: [
      {
        id: "b",
        updatedAt: 5,
        messages: [
          { id: "1", role: "user", content: "Summarize", at: 1 },
          { id: "2", role: "assistant", content: "Done", usage: { inputTokens: 10, outputTokens: 2 }, refs: { n1: "note-a" } },
          { id: "3", role: "info", content: "", kind: "usage" },
        ],
        attached: [{ kind: "folder", id: "f1" }, { kind: "tag", id: "x" }],
        includeCurrent: false,
      },
      { id: "a", updatedAt: 3, messages: [{ id: "x", role: "user", content: "Older chat" }] },
      { id: "empty", updatedAt: 4, messages: [] },
    ],
  });
  const reloaded = make().loadChat();
  assert.equal(reloaded.currentId, "b");
  // The open chat first, then past chats with something in them.
  assert.deepEqual(reloaded.chats.map((chat) => chat.id), ["b", "a"]);
  const [open] = reloaded.chats;
  assert.deepEqual(open.messages.map((message) => message.id), ["1", "2"]);
  assert.deepEqual(open.messages[1].refs, { n1: "note-a" });
  assert.deepEqual(open.attached, [{ kind: "folder", id: "f1" }]);
  assert.equal(open.includeCurrent, false);

  // Limiting the AI to the attached notes is a choice worth keeping even with nothing else.
  service.saveChat({ chats: [{ id: "c", messages: [], access: "attached" }], currentId: "c" });
  assert.equal(make().loadChat().chats[0].access, "attached");
  service.saveChat({ chats: [{ id: "c", messages: [], access: "bogus" }], currentId: "c" });
  assert.equal(fs.existsSync(chatFile), false);
});

test("a chat file from 0.10 becomes the only chat of the history", async () => {
  const { directory, make } = setup();
  fs.writeFileSync(path.join(directory, "ai-chat.json"), JSON.stringify({
    messages: [{ id: "1", role: "user", content: "Old" }],
    attached: [],
    includeCurrent: true,
    access: "attached",
  }));
  const loaded = make().loadChat();
  assert.equal(loaded.chats.length, 1);
  assert.equal(loaded.chats[0].messages[0].content, "Old");
  assert.equal(loaded.chats[0].access, "attached");
  assert.equal(loaded.currentId, loaded.chats[0].id);
});

test("a connection's reasoning effort is checked, kept across a restart, and sent with its answers", async () => {
  const bodies = [];
  const fetch = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return sse({ type: "response.output_text.delta", delta: "ok" }, { type: "response.completed" });
  };
  const { service, make, directory } = setup({ fetch });
  assert.deepEqual((await service.getStatus()).effort, { chatgpt: "medium", anthropic: "off", gemini: "low" });

  await service.configure({ effort: { provider: "chatgpt", value: "high" } });
  await service.configure({ effort: { provider: "chatgpt", value: "extreme" } });
  await service.configure({ effort: { provider: "ollama", value: "low" } });
  const reopened = make();
  assert.deepEqual((await reopened.getStatus()).effort, { chatgpt: "high", anthropic: "off", gemini: "low" });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, "ai.json"), "utf8")).effort, { chatgpt: "high" });

  await reopened.configure({ enabled: true, model: { provider: "chatgpt", model: "gpt-5.6" } });
  await collect(reopened.ask({ system: "s", user: "u" }));
  assert.deepEqual(bodies[0].reasoning, { effort: "high" });

  fs.writeFileSync(path.join(directory, "ai.json"), JSON.stringify({ effort: { anthropic: "max", gemini: "high" } }));
  assert.deepEqual((await make().getStatus()).effort, { chatgpt: "medium", anthropic: "off", gemini: "high" });
});
