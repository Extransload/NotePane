// The AI connections NotePane offers in Settings › AI (docs/ai.md), and how the ones reached
// over HTTP are spoken to: listing their models and streaming one answer. Ported from
// TablePeek's server (crates/tablepeek-server/src/ai.rs: Provider, models, Call, Feed, Wire,
// SseLines, provider_error, rate_limited).
//
// Three wire formats cover them all: chat completions (Gemini's OpenAI-compatible address and
// the local servers), Anthropic's Messages, and the Responses API the ChatGPT plan takes. The
// ChatGPT sign-in is a module of its own (chatgpt.cjs); this one only knows ChatGPT's wire.

const { AiError } = require("./errors.cjs");

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/openai";
const OLLAMA_BASE = "http://localhost:11434/v1";
const LMSTUDIO_BASE = "http://localhost:1234/v1";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_MODELS_URL = "https://api.anthropic.com/v1/models?limit=1000";
const ANTHROPIC_VERSION = "2023-06-01";
// Anthropic requires a cap on the answer's length; a note-sized answer never comes near it.
const ANTHROPIC_MAX_TOKENS = 8192;
// Claude's thinking budget per effort; the answer's cap is raised by it, since thinking counts
// against `max_tokens`.
const ANTHROPIC_THINKING_BUDGETS = { low: 2048, medium: 8192, high: 24576 };
// A provider that sends nothing for this long is taken as gone.
const IDLE_TIMEOUT_MS = 120 * 1000;
const LIST_TIMEOUT_MS = 20 * 1000;
const ERROR_BODY_LIMIT = 64 * 1024;
const USAGE_LIMIT_CODE = "subscription_sharing_usage_limit_exceeded";

// Grouped by model family, in the order Settings › AI shows them. `kind` decides the row:
// a sign-in, an API key, or a local server at an address. `efforts` are the reasoning efforts
// Settings › AI offers for it, in order (none for local servers, which take no such field).
const AI_FAMILIES = [
  { id: "gpt", label: "GPT · OpenAI" },
  { id: "claude", label: "Claude · Anthropic" },
  { id: "gemini", label: "Gemini · Google" },
  { id: "local", label: "On this computer" },
];

const AI_PROVIDERS = [
  {
    id: "chatgpt",
    family: "gpt",
    label: "ChatGPT",
    kind: "signin",
    efforts: ["low", "medium", "high"],
    defaultEffort: "medium",
  },
  {
    id: "anthropic",
    family: "claude",
    label: "API key",
    kind: "key",
    keyUrl: "https://platform.claude.com/settings/keys",
    efforts: ["off", "low", "medium", "high"],
    defaultEffort: "off",
  },
  {
    id: "gemini",
    family: "gemini",
    label: "API key",
    kind: "key",
    baseUrl: GEMINI_BASE,
    keyUrl: "https://aistudio.google.com/apikey",
    termsUrl: "https://ai.google.dev/gemini-api/terms",
    // Left to themselves Gemini's thinking models think at length and stream nothing meanwhile;
    // a note needs little of it.
    efforts: ["low", "medium", "high"],
    defaultEffort: "low",
  },
  { id: "ollama", family: "local", label: "Ollama", kind: "local", baseUrl: OLLAMA_BASE, efforts: [], defaultEffort: null },
  { id: "lmstudio", family: "local", label: "LM Studio", kind: "local", baseUrl: LMSTUDIO_BASE, efforts: [], defaultEffort: null },
];

const PROVIDER_IDS = AI_PROVIDERS.map((provider) => provider.id);

function providerById(id) {
  return AI_PROVIDERS.find((provider) => provider.id === id) ?? null;
}

// Model ids of Gemini's that are not for writing text.
const NOT_CHAT = [
  "embedding", "tts", "whisper", "dall-e", "davinci", "babbage", "moderation", "transcribe",
  "audio", "realtime", "image", "search", "computer-use", "sora", "aqa", "imagen", "veo",
];

// Gemini models that take `reasoning_effort` (all since 2.5).
function geminiThinks(model) {
  return !["gemini-1", "gemini-2.0"].some((old) => model.startsWith(old));
}

// ---------------------------------------------------------------------------
// Errors

// The message in a provider's error body: `{"error":{"message"}}` (OpenAI, Anthropic, Ollama),
// Gemini's list of those, `{"error": "…"}`, or the `{"detail": "…"}` ChatGPT's plan answers with.
function errorMessage(body) {
  let value = null;
  try {
    value = JSON.parse(body);
  } catch {
    // Not JSON: the text itself below.
  }
  const item = Array.isArray(value) ? value[0] : value;
  const found = item && typeof item === "object"
    ? [item.error?.message, item.error, item.message, item.detail].find((field) => typeof field === "string")
    : null;
  if (found) {
    return found.trim();
  }
  const text = String(body ?? "").trim();
  return text ? text.slice(0, 300) : "(no details)";
}

// "5h30m13.8s", "45s", "1m" in whole seconds, rounded up.
function secondsOf(wait) {
  const text = wait.replace(/\.$/, "");
  let total = 0;
  let number = "";
  for (const character of text) {
    if (/[0-9.]/.test(character)) {
      number += character;
    } else if (character === "h" || character === "m" || character === "s") {
      const value = Number.parseFloat(number);
      if (!Number.isFinite(value)) {
        return null;
      }
      total += value * (character === "h" ? 3600 : character === "m" ? 60 : 1);
      number = "";
    } else {
      return null;
    }
  }
  return number === "" && total > 0 ? Math.ceil(total) : null;
}

// A provider's "too many requests", said briefly: what it says of the limit goes in `details`.
// Gemini says it all ("limit: 20, model: gemini-3-flash … per day … Free Tier … retry in
// 5h30m13.8s"); OpenAI and Anthropic less.
function rateLimited(body) {
  const text = errorMessage(body);
  const field = (key) => {
    const rest = text.split(key)[1];
    return rest === undefined ? null : rest.split(/[, \n;]/)[0];
  };
  const details = {};
  const model = field("model: ");
  if (model) {
    details.model = model;
  }
  const limit = Number.parseInt(field("limit: ") ?? "", 10);
  if (Number.isFinite(limit)) {
    details.limit = limit;
  }
  if (text.includes("per day")) {
    details.perDay = true;
  }
  if (text.includes("free_tier") || text.includes("Free Tier")) {
    details.freeTier = true;
  }
  const wait = field("retry in ");
  const seconds = wait ? secondsOf(wait) : null;
  if (seconds) {
    details.retryAfterS = seconds;
  }
  if (text.includes("insufficient_quota") || String(body).includes("insufficient_quota")) {
    details.outOfCredit = true;
  }
  details.raw = text;
  return new AiError("ai_rate_limited", "The AI provider's request limit was reached", details);
}

// The provider's refusal. A ChatGPT plan at its limit says so in a code of its own, which the
// renderer answers with a link to ChatGPT's usage settings.
function providerError(status, body) {
  let code = null;
  try {
    code = JSON.parse(body)?.error?.code ?? null;
  } catch {
    // Not JSON.
  }
  if (code === USAGE_LIMIT_CODE) {
    return new AiError("ai_usage_limit", "The ChatGPT usage limit was reached");
  }
  if (status === 429) {
    return rateLimited(body);
  }
  return new AiError("ai_provider_error", `AI provider error (${status}): ${errorMessage(body)}`);
}

function streamError(code, message) {
  if (code === USAGE_LIMIT_CODE) {
    return new AiError("ai_usage_limit", "The ChatGPT usage limit was reached");
  }
  return new AiError(
    "ai_provider_error",
    code ? `AI provider error: ${message} (${code})` : `AI provider error: ${message}`,
  );
}

// fetch's error with its cause, which says what actually failed (connection refused,
// certificate, DNS).
function describe(error) {
  const parts = [error?.message || String(error)];
  let cause = error?.cause;
  while (cause) {
    parts.push(cause.message || String(cause));
    cause = cause.cause;
  }
  return parts.join(": ");
}

function networkError(url, detail) {
  return new AiError("ai_network", `Could not reach the AI provider (${url}): ${detail}`);
}

async function readCapped(response) {
  if (!response.body) {
    return "";
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (length < ERROR_BODY_LIMIT) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      chunks.push(value);
      length += value.length;
    }
  } catch {
    // What came before the failure is enough to explain it.
  } finally {
    reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
}

// ---------------------------------------------------------------------------
// Model lists

async function getJson(fetch, url, headers) {
  let response;
  try {
    response = await fetch(url, { headers, signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
  } catch (error) {
    throw networkError(url, describe(error));
  }
  const body = await readCapped(response);
  if (!response.ok) {
    throw providerError(response.status, body);
  }
  try {
    return JSON.parse(body);
  } catch {
    throw new AiError("ai_provider_error", "The AI provider sent its model list in a form NotePane cannot read");
  }
}

// A model list's `data` entries; Gemini's ids come as `models/<id>`.
function entries(body, nameOf) {
  const items = Array.isArray(body?.data) ? body.data : [];
  return items.flatMap((item) => {
    if (typeof item?.id !== "string") {
      return [];
    }
    const id = item.id.replace(/^models\//, "");
    return [{ id, name: nameOf(item) || id }];
  });
}

// The models an API-key or local provider lists now. `baseUrl` overrides a local server's address.
async function listModels({ provider, key, baseUrl, fetch }) {
  const entry = providerById(provider);
  if (!entry || (entry.kind !== "key" && entry.kind !== "local")) {
    throw new TypeError(`listModels does not list ${provider}`);
  }
  if (entry.kind === "key" && !key) {
    throw new AiError("ai_no_key", "No API key is saved. Add one in Settings › AI.");
  }
  if (provider === "anthropic") {
    const body = await getJson(fetch, ANTHROPIC_MODELS_URL, {
      "x-api-key": key,
      "anthropic-version": ANTHROPIC_VERSION,
    });
    return entries(body, (item) => item.display_name);
  }
  const url = `${baseUrl || entry.baseUrl}/models`;
  const body = await getJson(fetch, url, key ? { authorization: `Bearer ${key}` } : {});
  const models = entries(body, (item) => item.name);
  if (provider === "gemini") {
    // Gemini lists every kind of model, in no order.
    return models
      .filter((model) => !NOT_CHAT.some((kind) => model.id.includes(kind)))
      .sort((a, b) => a.id.localeCompare(b.id));
  }
  return models;
}

// ---------------------------------------------------------------------------
// One answer, streamed

// Splits a server-sent event stream into `data:` payloads, whatever the chunks it arrives in cut
// through (a line, a UTF-8 character).
function createSseLines() {
  let pending = Buffer.alloc(0);
  return {
    push(chunk) {
      pending = Buffer.concat([pending, Buffer.from(chunk)]);
      const payloads = [];
      let start = 0;
      let end;
      while ((end = pending.indexOf(10, start)) !== -1) {
        let line = pending.subarray(start, end);
        start = end + 1;
        if (line.length > 0 && line[line.length - 1] === 13) {
          line = line.subarray(0, line.length - 1);
        }
        if (line.subarray(0, 5).toString() === "data:") {
          let data = line.subarray(5);
          if (data[0] === 32) {
            data = data.subarray(1);
          }
          payloads.push(data.toString("utf8"));
        }
      }
      pending = pending.subarray(start);
      return payloads;
    },
  };
}

// A count a provider reported, or null.
function tokenCount(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}

// { type: "usage", inputTokens, outputTokens } from a provider's usage object, or null when it
// has neither. Anthropic counts cached input apart from the rest; it is input all the same.
function usageEvent(wire, usage) {
  if (!usage || typeof usage !== "object") {
    return null;
  }
  let inputTokens;
  let outputTokens;
  if (wire === "chat") {
    inputTokens = tokenCount(usage.prompt_tokens);
    outputTokens = tokenCount(usage.completion_tokens);
  } else if (wire === "anthropic") {
    const parts = [usage.input_tokens, usage.cache_creation_input_tokens, usage.cache_read_input_tokens].map(tokenCount);
    inputTokens = parts.every((part) => part === null) ? null : parts.reduce((sum, part) => sum + (part ?? 0), 0);
    outputTokens = tokenCount(usage.output_tokens);
  } else {
    inputTokens = tokenCount(usage.input_tokens);
    outputTokens = tokenCount(usage.output_tokens);
  }
  return inputTokens === null && outputTokens === null ? null : { type: "usage", inputTokens, outputTokens };
}

// One server-sent event's data, as answer events. Errors inside the stream are thrown.
// A `usage` event may come more than once (Anthropic sends input first, output at the end);
// a later count replaces an earlier one.
function eventsOf(wire, data) {
  const text = data.trim();
  if (!text || text === "[DONE]") {
    return [];
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  if (wire === "responses") {
    switch (value.type) {
      case "response.output_text.delta":
        return typeof value.delta === "string" ? [{ type: "text", text: value.delta }] : [];
      case "response.completed":
        return [usageEvent(wire, value.response?.usage), { type: "done" }].filter(Boolean);
      case "response.failed":
        throw streamError(value.response?.error?.code, value.response?.error?.message || "The answer failed");
      case "response.incomplete":
        throw new AiError(
          "ai_provider_error",
          `The answer did not finish (${value.response?.incomplete_details?.reason || "no reason given"})`,
        );
      case "error":
        throw streamError(value.code ?? value.error?.code, value.message ?? value.error?.message ?? "Unknown error");
      default:
        return [];
    }
  }
  if (value.error) {
    const error = value.error;
    throw streamError(error.code, typeof error.message === "string" ? error.message : String(error.message ?? error));
  }
  if (wire === "chat") {
    // The last piece carries the counts when `stream_options.include_usage` is honoured.
    const content = value.choices?.[0]?.delta?.content;
    return [
      typeof content === "string" && content ? { type: "text", text: content } : null,
      usageEvent(wire, value.usage),
    ].filter(Boolean);
  }
  if (wire === "anthropic") {
    // Thinking arrives as `thinking_delta` and `signature_delta`; only the answer's text is shown.
    if (value.type === "content_block_delta" && value.delta?.type === "text_delta") {
      const piece = value.delta.text;
      return typeof piece === "string" && piece ? [{ type: "text", text: piece }] : [];
    }
    if (value.type === "message_start" || value.type === "message_delta") {
      const usage = usageEvent(wire, value.type === "message_start" ? value.message?.usage : value.usage);
      return usage ? [usage] : [];
    }
  }
  return [];
}

// The text and token counts of an answer that came whole rather than as a stream (a server that
// ignored `stream: true`): { text, usage } or null.
function wholeAnswer(wire, body) {
  try {
    const value = JSON.parse(Buffer.from(body).toString("utf8"));
    const text = wire === "chat"
      ? value?.choices?.[0]?.message?.content
      : wire === "anthropic"
        ? value?.content?.find?.((block) => block?.type === "text")?.text
        : null;
    return typeof text === "string" ? { text, usage: usageEvent(wire, value.usage) } : null;
  } catch {
    return null;
  }
}

// A turn's content in a wire's own shape. `content` is text, or parts: { type: "text", text },
// { type: "image", mediaType, data (base64) } and { type: "file", mediaType, data, name } for a
// PDF (AI chat sends what notes hold that way).
function wireContent(wire, role, content) {
  if (!Array.isArray(content)) {
    return content;
  }
  return content.map((part) => {
    if (part.type === "file") {
      const url = `data:${part.mediaType};base64,${part.data}`;
      if (wire === "anthropic") {
        return { type: "document", source: { type: "base64", media_type: part.mediaType, data: part.data }, title: part.name };
      }
      return wire === "responses"
        ? { type: "input_file", filename: part.name, file_data: url }
        : { type: "file", file: { filename: part.name, file_data: url } };
    }
    if (part.type === "image") {
      const url = `data:${part.mediaType};base64,${part.data}`;
      if (wire === "anthropic") {
        return { type: "image", source: { type: "base64", media_type: part.mediaType, data: part.data } };
      }
      return wire === "responses" ? { type: "input_image", image_url: url } : { type: "image_url", image_url: { url } };
    }
    if (wire === "responses") {
      return { type: role === "assistant" ? "output_text" : "input_text", text: part.text };
    }
    return { type: "text", text: part.text };
  });
}

// `messages`: a conversation, [{ role: "user" | "assistant", content }] ending with the user's
// turn (AI chat); without it, `user` is the one turn.
function requestBody({ wire, model, system, user, messages = null, effort }) {
  const turns = (messages ?? [{ role: "user", content: user }])
    .map((turn) => ({ role: turn.role, content: wireContent(wire, turn.role, turn.content) }));
  if (wire === "anthropic") {
    const budget = ANTHROPIC_THINKING_BUDGETS[effort] ?? null;
    const body = {
      model,
      max_tokens: ANTHROPIC_MAX_TOKENS + (budget ?? 0),
      stream: true,
      system,
      messages: turns,
    };
    if (budget) {
      body.thinking = { type: "enabled", budget_tokens: budget };
    }
    return body;
  }
  if (wire === "responses") {
    // The plan takes the Responses API only, streamed and not stored, without sampling fields.
    const body = {
      model,
      instructions: system,
      input: turns,
      store: false,
      stream: true,
    };
    if (effort) {
      body.reasoning = { effort };
    }
    return body;
  }
  const body = {
    model,
    stream: true,
    // Asks for the token counts at the end of the stream; a server that does not know it skips it.
    stream_options: { include_usage: true },
    messages: [{ role: "system", content: system }, ...turns],
  };
  if (effort) {
    body.reasoning_effort = effort;
  }
  return body;
}

// Where and how to send one answer's request for an HTTP provider.
// `chatgpt`: { accessToken, apiBase } from chatgpt.cjs, for the ChatGPT plan.
// `effort`: one of the provider's `efforts`; anything else means its default.
function callFor({ provider, model, key, baseUrl, chatgpt, effort = null }) {
  const entry = providerById(provider);
  const chosen = entry?.efforts?.includes(effort) ? effort : entry?.defaultEffort ?? null;
  if (provider === "chatgpt") {
    return { wire: "responses", url: `${chatgpt.apiBase}/responses`, key: chatgpt.accessToken, model, effort: chosen };
  }
  if (provider === "anthropic") {
    if (!key) {
      throw new AiError("ai_no_key", "No Claude API key is saved. Add one in Settings › AI.");
    }
    return { wire: "anthropic", url: ANTHROPIC_URL, key, model, effort: chosen === "off" ? null : chosen };
  }
  if (!entry || (entry.kind !== "key" && entry.kind !== "local")) {
    throw new TypeError(`callFor does not call ${provider}`);
  }
  if (entry.kind === "key" && !key) {
    throw new AiError("ai_no_key", "No API key is saved. Add one in Settings › AI.");
  }
  return {
    wire: "chat",
    url: `${baseUrl || entry.baseUrl}/chat/completions`,
    key: key || null,
    model,
    effort: provider === "gemini" && geminiThinks(model) ? chosen : null,
  };
}

// Reads the next chunk, or fails when the provider has been silent for IDLE_TIMEOUT_MS.
function readWithIdleTimeout(reader, idleMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new AiError("ai_network", "The AI provider stopped answering (timed out)")),
      idleMs,
    );
  });
  return Promise.race([reader.read(), timeout]).finally(() => clearTimeout(timer));
}

// The answer to `system` and `user` (or `messages`) as events: { type: "text", text } pieces, then
// { type: "limits", windows } when `limitsOf(headers)` finds any (ChatGPT), and { type: "done" }.
// A refusal or a failure on the way is thrown as AiError; `signal` stops it (ai_cancelled).
async function* streamAnswer({
  call,
  system,
  user,
  messages = null,
  fetch,
  signal,
  limitsOf = null,
  idleMs = IDLE_TIMEOUT_MS,
}) {
  const { wire, url, key, model, effort } = call;
  const headers = { "content-type": "application/json", accept: "text/event-stream" };
  if (key) {
    if (wire === "anthropic") {
      headers["x-api-key"] = key;
      headers["anthropic-version"] = ANTHROPIC_VERSION;
    } else {
      headers.authorization = `Bearer ${key}`;
    }
  }
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(requestBody({ wire, model, system, user, messages, effort })),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) {
      throw new AiError("ai_cancelled", "Stopped");
    }
    throw networkError(url, describe(error));
  }
  if (!response.ok) {
    throw providerError(response.status, await readCapped(response));
  }
  const windows = limitsOf ? limitsOf(response.headers) : [];
  if (windows.length > 0) {
    yield { type: "limits", windows };
  }
  const reader = response.body.getReader();
  const lines = createSseLines();
  // The body as it came, kept until a server-sent event shows up: a server that ignored
  // `stream: true` sends one JSON answer, which may span lines.
  let raw = [];
  let rawLength = 0;
  let sawText = false;
  let done = false;
  // The latest counts, merged: given once, after the answer, so a count for each side is final.
  let usage = null;
  try {
    while (true) {
      let chunk;
      try {
        chunk = await readWithIdleTimeout(reader, idleMs);
      } catch (error) {
        if (signal?.aborted) {
          throw new AiError("ai_cancelled", "Stopped");
        }
        if (error instanceof AiError) {
          throw error;
        }
        throw new AiError("ai_network", `The connection to the AI provider was lost: ${describe(error)}`);
      }
      if (chunk.done) {
        break;
      }
      if (raw && rawLength < ERROR_BODY_LIMIT * 16) {
        raw.push(Buffer.from(chunk.value));
        rawLength += chunk.value.length;
      }
      const payloads = lines.push(chunk.value);
      if (payloads.length > 0) {
        raw = null;
      }
      for (const data of payloads) {
        for (const event of eventsOf(wire, data)) {
          if (event.type === "done") {
            done = true;
          } else if (event.type === "usage") {
            usage = {
              type: "usage",
              inputTokens: event.inputTokens ?? usage?.inputTokens ?? null,
              outputTokens: event.outputTokens ?? usage?.outputTokens ?? null,
            };
          } else {
            sawText = true;
            yield event;
          }
        }
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  if (!sawText && raw) {
    const whole = wholeAnswer(wire, Buffer.concat(raw));
    if (whole) {
      yield { type: "text", text: whole.text };
      usage = whole.usage ?? usage;
    }
  }
  // The Responses API says when an answer is complete; a stream that just stops was cut off.
  if (wire === "responses" && !done) {
    throw new AiError("ai_network", "The answer was cut off before it finished");
  }
  if (usage) {
    yield usage;
  }
  yield { type: "done" };
}

module.exports = {
  AI_FAMILIES,
  AI_PROVIDERS,
  PROVIDER_IDS,
  USAGE_LIMIT_CODE,
  callFor,
  createSseLines,
  errorMessage,
  requestBody,
  listModels,
  providerById,
  providerError,
  secondsOf,
  streamAnswer,
};
