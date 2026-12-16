const test = require("node:test");
const assert = require("node:assert/strict");

// Settings › AI's words and lists (src/model/ai.js): connection names, the model picker's groups
// across ready connections, and a plan's usage in one line.

const load = () => import("../../src/model/ai.js");

const STATUS = {
  families: [
    { id: "gpt", label: "GPT · OpenAI" },
    { id: "claude", label: "Claude · Anthropic" },
    { id: "local", label: "On this computer" },
  ],
  connections: [
    { id: "chatgpt", family: "gpt", label: "ChatGPT", kind: "signin" },
    { id: "anthropic", family: "claude", label: "API key", kind: "key" },
    { id: "ollama", family: "local", label: "Ollama", kind: "local" },
  ],
  providers: {
    chatgpt: { ready: true },
    anthropic: { ready: true },
    ollama: { ready: null },
  },
};

const MODELS = {
  chatgpt: { state: "ok", models: [{ id: "gpt-5.6", name: "GPT-5.6" }, { id: "gpt-5.6-mini", name: "GPT-5.6 mini" }] },
  anthropic: { state: "ok", models: [{ id: "claude-sonnet-5", name: "Claude Sonnet 5" }] },
  ollama: { state: "error", models: [] },
};

test("connections and picks read the way the picker shows them", async () => {
  const { connectionName, modelLabel } = await load();
  assert.equal(connectionName(STATUS, "chatgpt"), "GPT · ChatGPT");
  assert.equal(connectionName(STATUS, "anthropic"), "Claude · API key");
  assert.equal(connectionName(STATUS, "ollama"), "Local · Ollama");
  assert.equal(modelLabel(STATUS, { provider: "anthropic", model: "claude-sonnet-5" }, MODELS), "Claude Sonnet 5 · Claude");
  assert.equal(modelLabel(STATUS, { provider: "chatgpt", model: "gpt-9" }, MODELS), "gpt-9 · ChatGPT");
});

test("the picker lists ready connections only, filters by every word, and offers a typed model", async () => {
  const { pickerGroups } = await load();
  const all = pickerGroups(STATUS, MODELS, "");
  assert.deepEqual(all.groups.map((group) => group.label), ["GPT · ChatGPT", "Claude · API key"]);
  assert.deepEqual(all.custom, []);

  const mini = pickerGroups(STATUS, MODELS, "gpt mini");
  assert.deepEqual(mini.groups.map((group) => group.models.map((model) => model.id)), [["gpt-5.6-mini"]]);
  assert.deepEqual(mini.custom.map((entry) => entry.provider), ["chatgpt", "anthropic"]);

  // A local server counts once its list answered.
  const running = { ...MODELS, ollama: { state: "ok", models: [{ id: "llama3", name: "llama3" }] } };
  assert.deepEqual(pickerGroups(STATUS, running, "llama3").groups.map((group) => group.provider), ["ollama"]);
  assert.deepEqual(pickerGroups(STATUS, running, "llama3").custom, []);
});

test("a usage window reads as a sentence with its bar and tone", async () => {
  const { describeWindow, accountLine } = await load();
  const now = 1_800_000_000_000;
  assert.deepEqual(
    describeWindow({ kind: "five_hour", minutes: 300, usedPercent: 66.4, resetsAt: now / 1000 + 6720 }, now),
    { text: "5-hour limit 66% used · resets in 1 h 52 min", used: 66, tone: "ok" },
  );
  assert.equal(describeWindow({ kind: "seven_day", usedPercent: 85, resetsAt: now / 1000 + 3 * 86400 }, now).text, "Weekly limit 85% used · resets in 3 days");
  assert.equal(describeWindow({ kind: "seven_day", usedPercent: 85 }, now).tone, "high");
  assert.equal(describeWindow({ kind: "primary", minutes: 120, usedPercent: 100 }, now).text, "2-hour limit 100% used");
  assert.equal(describeWindow({ kind: "primary", minutes: 120, usedPercent: 100 }, now).tone, "full");
  assert.equal(accountLine({ email: "a@b.c", plan: "plus", workspace: null }), "a@b.c · plus");
});

test("token counts read as one line, and the months list their models by use", async () => {
  const { formatTokens, tokenMonths } = await load();
  assert.equal(formatTokens({ inputTokens: 12045, outputTokens: 310 }), "12,045 in · 310 out tokens");
  assert.equal(formatTokens({ inputTokens: 5, outputTokens: null }), "5 in · ? out tokens");
  assert.equal(formatTokens(null), "");
  const months = tokenMonths({
    "2026-11": { "chatgpt/gpt-6.2": { inputTokens: 10, outputTokens: 1, requests: 1 } },
    "2026-12": {
      "anthropic/claude-sonnet-5": { inputTokens: 100, outputTokens: 10, requests: 2 },
      "chatgpt/gpt-6.2": { inputTokens: 5000, outputTokens: 300, requests: 4 },
    },
  });
  assert.deepEqual(months.map((entry) => entry.label), ["December 2026", "November 2026"]);
  assert.deepEqual(months[0].rows.map((row) => row.model), ["gpt-6.2", "claude-sonnet-5"]);
  assert.deepEqual(months[0].total, { inputTokens: 5100, outputTokens: 310, requests: 6 });
});
