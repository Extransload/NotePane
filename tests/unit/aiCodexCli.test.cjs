// The Codex CLI connection against a fake `codex`: a Node script run through process.execPath (so
// it works on every OS without chmod or shell scripts), told how to behave by a JSON file.

const test = require("node:test");
const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createCodexCli } = require("../../electron/ai/codexCli.cjs");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "notepane-codex-"));
const script = path.join(dir, "codex.js");
const modeFile = path.join(dir, "mode.json");
const children = new Set();

fs.writeFileSync(script, `
const fs = require("fs");
const mode = JSON.parse(fs.readFileSync(${JSON.stringify(modeFile)}, "utf8"));
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(path.join(dir, "calls.log"))}, args.join(" ") + "\\n");
const out = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
if (args[0] === "login") {
  if (mode.signedIn) { process.stderr.write("Logged in using ChatGPT\\n"); process.exit(0); }
  process.stderr.write("Not logged in\\n"); process.exit(1);
} else if (args[0] === "debug") {
  out({ models: [
    { slug: "gpt-5.1-codex", display_name: "GPT-5.1 Codex", visibility: "list" },
    { slug: "hidden", display_name: "Hidden", visibility: "hide" },
    { slug: "gpt-5", visibility: "list" },
  ] });
} else if (args[0] === "app-server") {
  let buf = "";
  process.stdin.on("data", (c) => {
    buf += c;
    for (const line of buf.split("\\n").slice(0, -1)) {
      const req = JSON.parse(line);
      if (req.id === 2) out({ id: 2, result: { account: { email: "a@b.c", planType: "plus", workspaceName: null } } });
      if (req.id === 3) out({ id: 3, result: { rateLimits: {
        primary: { usedPercent: 66, windowDurationMins: 300, resetsAt: 1794310026 },
        secondary: { usedPercent: 18, windowDurationMins: 10080, resetsAt: 1794452876 },
        credits: { hasCredits: false, unlimited: false, balance: null } } } });
    }
    buf = buf.slice(buf.lastIndexOf("\\n") + 1);
  });
} else if (args[0] === "exec") {
  let input = "";
  process.stdin.on("data", (c) => { input += c; });
  process.stdin.on("end", () => {
    fs.writeFileSync(${JSON.stringify(path.join(dir, "input.txt"))}, input + "\\n@cwd " + process.cwd());
    if (mode.run === "fail") { process.stderr.write("noise\\nmodel not supported\\n"); process.exit(2); }
    if (mode.run === "hang") { out({ type: "thread.started" }); setInterval(() => {}, 1000); return; }
    out({ type: "thread.started", thread_id: "t" });
    out({ type: "item.completed", item: { type: "reasoning", text: "thinking" } });
    out({ type: "item.completed", item: { type: "agent_message", text: "Hello there" } });
    out({ type: "turn.completed", usage: {} });
  });
}
`);

function setMode(mode) {
  fs.writeFileSync(modeFile, JSON.stringify(mode));
}

function spawn(command, args, options) {
  const child = childProcess.spawn(process.execPath, [command, ...args], { ...options, shell: false });
  children.add(child);
  child.on("close", () => children.delete(child));
  return child;
}

function cli(extra = {}) {
  return createCodexCli({ program: script, spawn, tmpdir: dir, ...extra });
}

async function collect(iterable) {
  const events = [];
  for await (const event of iterable) events.push(event);
  return events;
}

test.after(() => {
  for (const child of children) child.kill("SIGKILL");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("not installed: status says so and a run refuses", async () => {
  const codex = createCodexCli({ spawn, env: { PATH: "" }, searchDirs: [path.join(dir, "nowhere")], tmpdir: dir });
  assert.deepEqual(await codex.status(), { installed: false, signedIn: false, path: null });
  await assert.rejects(collect(codex.run({ model: "m", system: "s", user: "u" })), { code: "ai_cli_missing" });
  const missing = cli({ program: path.join(dir, "missing.js") });
  assert.equal((await missing.status()).installed, false);
});

test("installed but signed out", async () => {
  setMode({ signedIn: false });
  const codex = cli();
  assert.deepEqual(await codex.status(), { installed: true, signedIn: false, path: script });
  await assert.rejects(codex.models(), { code: "ai_cli_signed_out" });
});

test("signed in: models listed", async () => {
  setMode({ signedIn: true });
  const codex = cli();
  assert.equal((await codex.status()).signedIn, true);
  assert.deepEqual(await codex.models(), [
    { id: "gpt-5.1-codex", name: "GPT-5.1 Codex" },
    { id: "gpt-5", name: "gpt-5" },
  ]);
  assert.equal(codex.label, "Codex CLI");
});

test("status is cached for 30 s unless fresh; a run looks again before refusing", async () => {
  let clock = 1_000_000;
  setMode({ signedIn: false });
  const codex = cli({ now: () => clock });
  assert.equal((await codex.status()).signedIn, false);
  setMode({ signedIn: true, run: "ok" });
  assert.equal((await codex.status()).signedIn, false);
  assert.equal((await codex.status({ fresh: true })).signedIn, true);
  setMode({ signedIn: false });
  assert.equal((await codex.status()).signedIn, true);
  clock += 31_000;
  assert.equal((await codex.status()).signedIn, false);
  // Signed in since the cached read: the run checks again instead of refusing.
  setMode({ signedIn: true, run: "ok" });
  const events = await collect(codex.run({ model: "m", system: "s", user: "u" }));
  assert.deepEqual(events.at(-1), { type: "done" });
});

test("a run yields the whole answer then done, read-only in its own folder", async () => {
  setMode({ signedIn: true, run: "ok" });
  const codex = cli();
  const events = await collect(codex.run({ model: "gpt-5", system: "Be brief.", user: "Hi?" }));
  assert.deepEqual(events, [{ type: "answer", text: "Hello there" }, { type: "done" }]);
  const input = fs.readFileSync(path.join(dir, "input.txt"), "utf8");
  assert.match(input, /^Be brief\.\n\nHi\?/);
  assert.equal(fs.realpathSync(input.split("@cwd ")[1].trim()), fs.realpathSync(path.join(dir, "notepane-ai-cli")));
  const calls = fs.readFileSync(path.join(dir, "calls.log"), "utf8");
  assert.match(calls, /exec --json .*--sandbox read-only .*-m gpt-5 -/);
});

test("a failing run throws with the stderr tail", async () => {
  setMode({ signedIn: true, run: "fail" });
  await assert.rejects(collect(cli().run({ model: "m", system: "s", user: "u" })), (error) => {
    assert.equal(error.code, "ai_provider_error");
    assert.match(error.message, /model not supported/);
    return true;
  });
});

test("abort kills the child and throws ai_cancelled", async () => {
  setMode({ signedIn: true, run: "hang" });
  const controller = new AbortController();
  const before = new Set(children);
  const iterator = cli().run({ model: "m", system: "s", user: "u", signal: controller.signal });
  const pending = collect(iterator);
  // Abort once the run's child is up.
  while (![...children].some((child) => !before.has(child))) await new Promise((r) => setTimeout(r, 10));
  const child = [...children].find((c) => !before.has(c));
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(pending, { code: "ai_cancelled" });
  if (child.exitCode === null && child.signalCode === null) await new Promise((r) => child.once("close", r));
  assert.ok(child.exitCode !== null || child.signalCode !== null);
});

test("usage parsed into account, windows and credits; cached 60 s unless fresh", async () => {
  setMode({ signedIn: true });
  let clock = 2_000_000_000;
  const codex = cli({ now: () => clock });
  const usage = await codex.usage();
  assert.deepEqual(usage, {
    account: { email: "a@b.c", plan: "plus", workspace: null },
    windows: [
      { kind: "five_hour", minutes: 300, usedPercent: 66, resetsAt: 1794310026 },
      { kind: "seven_day", minutes: 10080, usedPercent: 18, resetsAt: 1794452876 },
    ],
    credits: { hasCredits: false, unlimited: false, balance: null },
    asOf: 2_000_000,
  });
  clock += 1_000;
  assert.equal((await codex.usage()).asOf, 2_000_000);
  assert.equal((await codex.usage({ fresh: true })).asOf, 2_000_001);
});
