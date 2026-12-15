// The AI connection that is a program on this machine: the Codex CLI, signed in by the user in a
// terminal (ported from TablePeek's `ai/cli.rs`). NotePane runs it as published, one answer per
// run, read-only, in an empty folder of its own, with no tools; its sign-in and plan stay its own
// (nothing of it is read or kept here, beyond what `codex app-server` reports of usage).
//
// Electron started from Finder or the Dock has a minimal PATH, so the program is looked for in
// the usual install folders too, and runs with them on its PATH (an npm-installed `codex` is a
// `#!/usr/bin/env node` script that needs node's folder).

const childProcess = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { AiError } = require("./errors.cjs");

const LABEL = "Codex CLI";
const INSTALL_COMMAND = "npm i -g @openai/codex";
const SIGN_IN_COMMAND = "codex login";

// How long a status, model-list or usage command may take.
const QUICK_TIMEOUT_MS = 10_000;
// How long a run may go without printing anything before it counts as stuck.
const IDLE_TIMEOUT_MS = 120_000;
// The end of a failed run's stderr the user is shown.
const STDERR_LIMIT = 4_000;
// The user installs or signs in in a terminal, so what was read goes stale.
const STATUS_TTL_MS = 30_000;
const USAGE_TTL_MS = 60_000;

const WINDOWS = process.platform === "win32";

// Folders programs are installed in that an app started from the Dock may not have on its PATH.
function defaultExtraDirs(env, platform = process.platform) {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const dirs = [];
  if (platform === "win32") {
    if (env.APPDATA) dirs.push(path.join(env.APPDATA, "npm"));
    if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, "Volta", "bin"));
    if (env.ProgramFiles) dirs.push(path.join(env.ProgramFiles, "nodejs"));
    if (home) {
      dirs.push(path.join(home, "scoop", "shims"));
      dirs.push(path.join(home, ".bun", "bin"));
    }
    return dirs;
  }
  dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  if (home) {
    for (const sub of [".local/bin", ".npm-global/bin", ".bun/bin", ".volta/bin", ".cargo/bin",
      ".asdf/shims", ".local/share/fnm/aliases/default/bin", ".fnm/aliases/default/bin"]) {
      dirs.push(path.join(home, sub));
    }
    if (env.NPM_CONFIG_PREFIX) dirs.push(path.join(env.NPM_CONFIG_PREFIX, "bin"));
    // nvm keeps one folder per node version; the newest installed is the likeliest to hold codex.
    const nvm = path.join(env.NVM_DIR || path.join(home, ".nvm"), "versions", "node");
    try {
      const versions = fs.readdirSync(nvm).sort(compareVersions).reverse();
      for (const version of versions) dirs.push(path.join(nvm, version, "bin"));
    } catch {
      // No nvm.
    }
  }
  return dirs;
}

function compareVersions(a, b) {
  const pa = a.replace(/^v/, "").split(".").map(Number);
  const pb = b.replace(/^v/, "").split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function pathKey(env) {
  return Object.keys(env).find((key) => key.toUpperCase() === "PATH") || "PATH";
}

function isProgram(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return false;
    if (WINDOWS) return true;
    return (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

// Windows runs `.cmd`/`.bat` only through the shell (Node refuses them otherwise since CVE-2024-27980).
function needsShell(file) {
  return WINDOWS && /\.(cmd|bat)$/i.test(file);
}

function quoteForShell(value) {
  return /[\s"&|<>^]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

// A reported window, in NotePane's shape (TablePeek `usage.rs` `codex_window`, `kind_of`).
function codexWindow(window, fallback) {
  if (!window || typeof window !== "object" || typeof window.usedPercent !== "number") return null;
  const minutes = Number.isInteger(window.windowDurationMins) ? window.windowDurationMins : null;
  const kind = minutes === 300 ? "five_hour" : minutes === 10_080 ? "seven_day" : minutes === 1_440 ? "daily" : fallback;
  return {
    kind,
    minutes,
    usedPercent: window.usedPercent,
    resetsAt: Number.isInteger(window.resetsAt) ? window.resetsAt : null,
  };
}

// Codex's `exec --json` lines: each message comes whole in an `agent_message` item (the last is
// the answer). Returns an event, an AiError for a failure it reports, or null.
function codexEvent(value) {
  if (!value || typeof value !== "object") return null;
  switch (value.type) {
    case "item.completed":
      if (value.item?.type === "agent_message" && typeof value.item.text === "string") {
        return { type: "answer", text: value.item.text };
      }
      return null;
    case "turn.completed":
      return { type: "done" };
    case "turn.failed":
      return new AiError("ai_provider_error", value.error?.message || "Codex could not answer.");
    case "error":
      return new AiError("ai_provider_error", value.message || "Codex reported an error.");
    default:
      return null;
  }
}

function createCodexCli({
  program = null,
  searchDirs,
  spawn = childProcess.spawn,
  env = process.env,
  tmpdir = os.tmpdir(),
  now = () => Date.now(),
} = {}) {
  const key = pathKey(env);
  const dirs = () => {
    const own = (env[key] || "").split(path.delimiter).filter(Boolean);
    const extra = searchDirs || defaultExtraDirs(env);
    return [...new Set([...own, ...extra])];
  };
  const childEnv = () => ({ ...env, [key]: dirs().join(path.delimiter) });

  function find() {
    if (program) return fs.existsSync(program) ? program : null;
    const names = WINDOWS ? ["codex.cmd", "codex.exe", "codex.bat", "codex"] : ["codex"];
    for (const dir of dirs()) {
      for (const name of names) {
        const file = path.join(dir, name);
        if (isProgram(file)) return file;
      }
    }
    return null;
  }

  function start(file, args, options = {}) {
    const shell = needsShell(file);
    const command = shell ? quoteForShell(file) : file;
    const finalArgs = shell ? args.map(quoteForShell) : args;
    return spawn(command, finalArgs, {
      env: childEnv(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell,
      ...options,
    });
  }

  function kill(child) {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill();
      } catch {
        // Already gone.
      }
    }
  }

  // A short command's output when it succeeds: stdout, or stderr when it printed there only
  // (`codex login status` does). Null on failure or timeout.
  function quick(file, args) {
    return new Promise((resolve) => {
      let child;
      try {
        child = start(file, args);
      } catch {
        resolve(null);
        return;
      }
      child.stdin.end();
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
      child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
      const timer = setTimeout(() => kill(child), QUICK_TIMEOUT_MS);
      child.on("error", () => { clearTimeout(timer); resolve(null); });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code !== 0) resolve(null);
        else resolve(stdout.trim() || stderr.trim());
      });
    });
  }

  let statusCache = null;
  async function status({ fresh = false } = {}) {
    if (!fresh && statusCache && now() - statusCache.at < STATUS_TTL_MS) return statusCache.value;
    const file = find();
    let value = { installed: false, signedIn: false, path: null };
    if (file) {
      // "Logged in using ChatGPT"; signed out exits non-zero.
      const text = await quick(file, ["login", "status"]);
      value = { installed: true, signedIn: Boolean(text && text.startsWith("Logged in")), path: file };
    }
    statusCache = { at: now(), value };
    return value;
  }

  async function ready() {
    let current = await status();
    // Installed or signed in since: look again before refusing.
    if (!current.installed || !current.signedIn) current = await status({ fresh: true });
    if (!current.installed) {
      throw new AiError("ai_cli_missing", `The Codex CLI is not installed. Install it with \`${INSTALL_COMMAND}\`.`);
    }
    if (!current.signedIn) {
      throw new AiError("ai_cli_signed_out", `The Codex CLI is not signed in. Run \`${SIGN_IN_COMMAND}\` in a terminal.`);
    }
    return current.path;
  }

  // Codex's catalog as `codex debug models` prints it (those it lists).
  async function models() {
    const file = await ready();
    const text = await quick(file, ["debug", "models"]);
    if (text === null) throw new AiError("ai_provider_error", "`codex debug models` failed.");
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new AiError("ai_provider_error", "Could not read the Codex model list.");
    }
    return (Array.isArray(body?.models) ? body.models : [])
      .filter((model) => model?.visibility === "list" && typeof model.slug === "string")
      .map((model) => ({ id: model.slug, name: typeof model.display_name === "string" ? model.display_name : model.slug }));
  }

  // Account and usage without asking a model: the app server's `account/read` and
  // `account/rateLimits/read`.
  function readUsage(file) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = start(file, ["app-server"]);
      } catch (error) {
        reject(new AiError("ai_provider_error", `Could not start the Codex CLI: ${error.message}`));
        return;
      }
      let account;
      let limits;
      let buffer = "";
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        // stdin stays open until the replies are in: the app server stops once it ends.
        child.stdin.end();
        kill(child);
        if (error) reject(error);
        else resolve({ account: account || {}, limits: limits || {} });
      };
      const timer = setTimeout(() => finish(new AiError("ai_provider_error", "The Codex CLI did not report its usage (timed out).")), QUICK_TIMEOUT_MS);
      child.on("error", (error) => finish(new AiError("ai_provider_error", `Could not start the Codex CLI: ${error.message}`)));
      child.stdin.on("error", () => {});
      child.stderr.resume();
      child.stdout.setEncoding("utf8").on("data", (chunk) => {
        buffer += chunk;
        let newline;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          let reply;
          try {
            reply = JSON.parse(line);
          } catch {
            continue;
          }
          if (reply?.error) {
            finish(new AiError("ai_provider_error", `Could not read Codex CLI usage: ${reply.error.message || "error"}`));
            return;
          }
          if (reply?.id === 2) account = reply.result?.account || {};
          if (reply?.id === 3) limits = reply.result?.rateLimits || {};
          if (account && limits) {
            finish(null);
            return;
          }
        }
      });
      child.on("close", () => finish(null));
      child.stdin.write([
        { id: 1, method: "initialize", params: { clientInfo: { name: "notepane", title: "NotePane", version: "1" } } },
        { method: "initialized" },
        { id: 2, method: "account/read", params: { refreshToken: false } },
        { id: 3, method: "account/rateLimits/read" },
      ].map((request) => `${JSON.stringify(request)}\n`).join(""));
    });
  }

  let usageCache = null;
  async function usage({ fresh = false } = {}) {
    if (!fresh && usageCache && now() - usageCache.at < USAGE_TTL_MS) return usageCache.value;
    const file = await ready();
    const { account, limits } = await readUsage(file);
    const text = (value) => (typeof value === "string" ? value : null);
    const credits = limits.credits && typeof limits.credits === "object" ? limits.credits : null;
    const value = {
      account: {
        email: text(account.email),
        plan: text(account.planType) || text(limits.planType),
        workspace: text(account.workspaceName),
      },
      windows: [codexWindow(limits.primary, "primary"), codexWindow(limits.secondary, "secondary")].filter(Boolean),
      credits: credits && {
        hasCredits: credits.hasCredits === true,
        unlimited: credits.unlimited === true,
        balance: text(credits.balance),
      },
      asOf: Math.floor(now() / 1000),
    };
    usageCache = { at: now(), value };
    return value;
  }

  async function* run({ model, system, user, signal } = {}) {
    if (signal?.aborted) throw new AiError("ai_cancelled", "The request was stopped.");
    const file = await ready();
    // An empty folder of its own: nothing of the user's for it to read.
    const dir = path.join(tmpdir, "notepane-ai-cli");
    fs.mkdirSync(dir, { recursive: true });
    const args = [
      "exec", "--json", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config",
      "--sandbox", "read-only", "-c", "model_reasoning_effort=\"low\"", "-m", model, "-",
    ];
    let child;
    try {
      child = start(file, args, { cwd: dir });
    } catch (error) {
      throw new AiError("ai_cli_missing", `Could not start the Codex CLI: ${error.message}`);
    }

    // Lines, the end and failures become one queue the generator drains.
    const queue = [];
    let wake = null;
    const push = (item) => {
      queue.push(item);
      if (wake) { wake(); wake = null; }
    };
    let stderr = "";
    let buffer = "";
    child.stdin.on("error", () => {});
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        push({ line: buffer.slice(0, newline) });
        buffer = buffer.slice(newline + 1);
      }
      push({ activity: true });
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      // Only the tail is ever shown.
      stderr = (stderr + chunk).slice(-STDERR_LIMIT * 2);
    });
    child.on("error", (error) => push({ error: new AiError("ai_provider_error", `Could not run the Codex CLI: ${error.message}`) }));
    child.on("close", (code, signalName) => {
      if (buffer) push({ line: buffer });
      push({ close: { code, signalName } });
    });
    const onAbort = () => {
      kill(child);
      push({ error: new AiError("ai_cancelled", "The request was stopped.") });
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    // Codex keeps its own instructions; ours lead the prompt.
    child.stdin.end(system ? `${system}\n\n${user}` : user);

    let idle = null;
    const armIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(() => push({ error: new AiError("ai_network", "The Codex CLI stopped responding (timed out).") }), IDLE_TIMEOUT_MS);
    };
    armIdle();
    let doneSent = false;
    try {
      while (true) {
        if (!queue.length) await new Promise((resolve) => { wake = resolve; });
        const item = queue.shift();
        if (item.error) throw item.error;
        if (item.activity) { armIdle(); continue; }
        if (item.line !== undefined) {
          let value;
          try {
            value = JSON.parse(item.line);
          } catch {
            continue;
          }
          const event = codexEvent(value);
          if (event instanceof AiError) throw event;
          if (event) {
            if (event.type === "done") doneSent = true;
            yield event;
          }
          continue;
        }
        const { code, signalName } = item.close;
        if (code === 0) {
          if (!doneSent) yield { type: "done" };
          return;
        }
        const tail = stderr.trim().slice(-STDERR_LIMIT);
        throw new AiError(
          "ai_provider_error",
          tail ? `${LABEL}: ${tail}` : `${LABEL} failed (${code !== null ? `exit code ${code}` : signalName}).`,
        );
      }
    } finally {
      clearTimeout(idle);
      signal?.removeEventListener("abort", onAbort);
      kill(child);
    }
  }

  return {
    status,
    models,
    run,
    usage,
    label: LABEL,
    installCommand: INSTALL_COMMAND,
    signInCommand: SIGN_IN_COMMAND,
  };
}

module.exports = { createCodexCli, codexEvent, codexWindow, defaultExtraDirs };
