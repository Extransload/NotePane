// Settings › AI's words and lists (docs/ai.md), apart from React so they can be tested: what a
// connection is called, the model picker's groups, and a plan's usage in a line.

// "1,204 in · 312 out tokens" for { inputTokens, outputTokens } (either may be null), or ""
// when the provider reported neither.
export function formatTokens(usage) {
  if (!usage || (usage.inputTokens == null && usage.outputTokens == null)) {
    return "";
  }
  const count = (value) => (value == null ? "?" : value.toLocaleString("en-US"));
  return `${count(usage.inputTokens)} in · ${count(usage.outputTokens)} out tokens`;
}

// Settings › AI's token totals: the months ai.json keeps, newest first, each with its models by
// tokens used: [{ month: "2026-12", label: "December 2026", rows: [{ provider, model,
// inputTokens, outputTokens, requests }], total: { inputTokens, outputTokens, requests } }].
export function tokenMonths(tokens) {
  return Object.entries(tokens ?? {})
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([month, models]) => {
      const rows = Object.entries(models).map(([name, totals]) => {
        const slash = name.indexOf("/");
        return { provider: name.slice(0, slash), model: name.slice(slash + 1), ...totals };
      }).sort((a, b) => (b.inputTokens + b.outputTokens) - (a.inputTokens + a.outputTokens));
      const total = rows.reduce((sum, row) => ({
        inputTokens: sum.inputTokens + row.inputTokens,
        outputTokens: sum.outputTokens + row.outputTokens,
        requests: sum.requests + row.requests,
      }), { inputTokens: 0, outputTokens: 0, requests: 0 });
      const [year, number] = month.split("-").map(Number);
      const label = new Date(year, number - 1, 1).toLocaleString("en-US", { month: "long", year: "numeric" });
      return { month, label, rows, total };
    })
    .filter((entry) => entry.rows.length > 0);
}

// "GPT · ChatGPT", "Claude · API key", "Local · Ollama".
export function connectionName(status, providerId) {
  const connection = status?.connections?.find((entry) => entry.id === providerId);
  if (!connection) {
    return providerId;
  }
  const family = status.families.find((entry) => entry.id === connection.family);
  const familyWord = family?.id === "local" ? "Local" : family?.label.split(" · ")[0] ?? "";
  return familyWord ? `${familyWord} · ${connection.label}` : connection.label;
}

// The pick as it reads in the picker's button: "gpt-5.6 · ChatGPT".
export function modelLabel(status, pick, modelsByProvider = {}) {
  if (!pick) {
    return "";
  }
  const listed = modelsByProvider[pick.provider]?.models?.find((model) => model.id === pick.model);
  const connection = status?.connections?.find((entry) => entry.id === pick.provider);
  const where = connection?.kind === "key"
    ? status.families.find((family) => family.id === connection.family)?.label.split(" · ")[0]
    : connection?.label;
  return `${listed?.name ?? pick.model} · ${where ?? pick.provider}`;
}

// Whether a connection can answer now. A local server counts once its model list has answered.
export function isConnectionReady(status, modelsByProvider, providerId) {
  const provider = status?.providers?.[providerId];
  if (!provider) {
    return false;
  }
  if (provider.ready === null) {
    return modelsByProvider[providerId]?.state === "ok";
  }
  return provider.ready === true;
}

// The picker's groups: each ready connection's models matching `query` (every word somewhere in
// the id or name), in the connections' order. When the query names no listed model, each ready
// connection offers it as typed, for a model that is not listed.
export function pickerGroups(status, modelsByProvider, query = "") {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (model) => {
    const haystack = `${model.id} ${model.name}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  };
  const ready = (status?.connections ?? []).filter((connection) =>
    isConnectionReady(status, modelsByProvider, connection.id));
  const groups = ready.flatMap((connection) => {
    const models = (modelsByProvider[connection.id]?.models ?? []).filter(matches);
    return models.length > 0
      ? [{ provider: connection.id, label: connectionName(status, connection.id), models }]
      : [];
  });
  const typed = query.trim();
  const exact = groups.some((group) => group.models.some((model) => model.id === typed));
  const custom = typed && !exact
    ? ready.map((connection) => ({ provider: connection.id, label: connectionName(status, connection.id), model: typed }))
    : [];
  return { groups, custom };
}

const WINDOW_NAMES = {
  five_hour: "5-hour limit",
  seven_day: "Weekly limit",
  daily: "Daily limit",
};

function windowName(window) {
  if (WINDOW_NAMES[window.kind]) {
    return WINDOW_NAMES[window.kind];
  }
  if (window.minutes) {
    return window.minutes % 1440 === 0
      ? `${window.minutes / 1440}-day limit`
      : window.minutes % 60 === 0
        ? `${window.minutes / 60}-hour limit`
        : `${window.minutes}-minute limit`;
  }
  return "Limit";
}

// "in 1 h 52 min", "in 3 days", "now".
export function formatResetsIn(resetsAtSeconds, nowMs = Date.now()) {
  const seconds = Math.round(resetsAtSeconds - nowMs / 1000);
  if (seconds <= 0) {
    return "now";
  }
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) {
    return `in ${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest ? `in ${hours} h ${rest} min` : `in ${hours} h`;
  }
  const days = Math.round(hours / 24);
  return `in ${days} ${days === 1 ? "day" : "days"}`;
}

// "5-hour limit 66% used · resets in 1 h 52 min", with how far along the bar is and its tone
// (amber from 80 %, red at the limit).
export function describeWindow(window, nowMs = Date.now()) {
  const used = Math.max(0, Math.min(100, Math.round(window.usedPercent ?? 0)));
  const resets = window.resetsAt ? ` · resets ${formatResetsIn(window.resetsAt, nowMs)}` : "";
  return {
    text: `${windowName(window)} ${used}% used${resets}`,
    used,
    tone: used >= 100 ? "full" : used >= 80 ? "high" : "ok",
  };
}

// What is left of a plan's limit, for the chat panel: { name: "5-hour limit", left: 34,
// resets: "in 1 h 52 min" or "", tone } (amber at 20 % left or less, red when none is left).
export function windowLeft(window, nowMs = Date.now()) {
  const used = Math.max(0, Math.min(100, Math.round(window.usedPercent ?? 0)));
  const left = 100 - used;
  return {
    name: windowName(window),
    left,
    resets: window.resetsAt ? formatResetsIn(window.resetsAt, nowMs) : "",
    tone: left <= 0 ? "full" : left <= 20 ? "high" : "ok",
  };
}

// "tmdrbsla123@gmail.com · Plus · Research Factory": the parts the account has.
export function accountLine(account) {
  if (!account) {
    return "";
  }
  return [account.email, account.plan, account.workspace].filter(Boolean).join(" · ");
}
