// The AI connections reached over HTTP (electron/ai/providers.cjs, docs/ai.md): model lists and
// one streamed answer in each wire format, against a fetch that answers like each provider does,
// cut into awkward chunks.

const test = require("node:test");
const assert = require("node:assert/strict");
const { AiError } = require("../../electron/ai/errors.cjs");
const {
  callFor,
  createSseLines,
  listModels,
  requestBody,
  secondsOf,
  streamAnswer,
} = require("../../electron/ai/providers.cjs");

// A Response whose body arrives in the given pieces (strings or byte arrays).
function streamed(pieces, { status = 200, headers = {} } = {}) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const piece of pieces) {
        controller.enqueue(typeof piece === "string" ? encoder.encode(piece) : piece);
      }
      controller.close();
    },
  });
  return new Response(body, { status, headers });
}

function recordingFetch(respond) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    return respond(url, init);
  };
  return { fetch, calls };
}

async function collect(iterable) {
  const events = [];
  for await (const event of iterable) {
    events.push(event);
  }
  return events;
}

function textOf(events) {
  return events.filter((event) => event.type === "text").map((event) => event.text).join("");
}

test("server-sent events are split whatever the chunks cut through, a Korean letter included", () => {
  const lines = createSseLines();
  const bytes = Buffer.from("data: {\"t\":\"한글\"}\r\n\ndata: [DONE]\n");
  const payloads = [];
  for (let index = 0; index < bytes.length; index += 3) {
    payloads.push(...lines.push(bytes.subarray(index, index + 3)));
  }
  assert.deepEqual(payloads, ["{\"t\":\"한글\"}", "[DONE]"]);
});

test("a chat-completions answer streams its pieces and asks Gemini to think briefly", async () => {
  const { fetch, calls } = recordingFetch(() => streamed([
    "data: {\"choices\":[{\"delta\":{\"content\":\"요약\"}}]}\n\nda",
    "ta: {\"choices\":[{\"delta\":{\"content\":\": 세 줄\"}}]}\n\ndata: [DONE]\n\n",
  ]));
  const call = callFor({ provider: "gemini", model: "gemini-3-flash-preview", key: "g-key" });
  const events = await collect(streamAnswer({ call, system: "be brief", user: "note", fetch }));
  assert.equal(textOf(events), "요약: 세 줄");
  assert.deepEqual(events.at(-1), { type: "done" });
  assert.equal(calls[0].url, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
  assert.equal(calls[0].init.headers.authorization, "Bearer g-key");
  assert.equal(calls[0].body.reasoning_effort, "low");
  assert.deepEqual(calls[0].body.messages, [
    { role: "system", content: "be brief" },
    { role: "user", content: "note" },
  ]);
});

test("Anthropic's Messages stream gives its text deltas, with the key in its own header", async () => {
  const { fetch, calls } = recordingFetch(() => streamed([
    "event: message_start\ndata: {\"type\":\"message_start\"}\n\n",
    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"Hello\"}}\n\n",
    "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\" there\"}}\n\n",
    "data: {\"type\":\"message_stop\"}\n\n",
  ]));
  const call = callFor({ provider: "anthropic", model: "claude-sonnet-5", key: "sk-ant" });
  const events = await collect(streamAnswer({ call, system: "s", user: "u", fetch }));
  assert.equal(textOf(events), "Hello there");
  assert.equal(calls[0].init.headers["x-api-key"], "sk-ant");
  assert.equal(calls[0].init.headers.authorization, undefined);
  assert.equal(calls[0].body.system, "s");
  assert.equal(calls[0].body.max_tokens, 8192);
});

test("each wire sends the chosen reasoning effort in its own field, and local servers none", () => {
  const bodyOf = (options) => {
    const call = callFor({ key: "k", chatgpt: { accessToken: "t", apiBase: "https://x" }, ...options });
    return requestBody({ ...call, system: "s", user: "u" });
  };
  assert.deepEqual(bodyOf({ provider: "chatgpt", model: "gpt-5.6", effort: "high" }).reasoning, { effort: "high" });
  assert.deepEqual(bodyOf({ provider: "chatgpt", model: "gpt-5.6" }).reasoning, { effort: "medium" });

  const thinking = bodyOf({ provider: "anthropic", model: "claude-sonnet-5", effort: "medium" });
  assert.deepEqual(thinking.thinking, { type: "enabled", budget_tokens: 8192 });
  assert.equal(thinking.max_tokens, 8192 + 8192);
  const off = bodyOf({ provider: "anthropic", model: "claude-sonnet-5", effort: "off" });
  assert.equal(off.thinking, undefined);
  assert.equal(off.max_tokens, 8192);

  assert.equal(bodyOf({ provider: "gemini", model: "gemini-3-flash", effort: "high" }).reasoning_effort, "high");
  assert.equal(bodyOf({ provider: "gemini", model: "gemini-2.0-flash", effort: "high" }).reasoning_effort, undefined);
  for (const provider of ["ollama", "lmstudio"]) {
    const body = bodyOf({ provider, model: "llama3", effort: "high" });
    assert.equal(body.reasoning_effort, undefined);
    assert.equal(body.reasoning, undefined);
  }
});

test("Claude's thinking never shows up as answer text", async () => {
  const { fetch } = recordingFetch(() => streamed([
    "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":5}}}\n\n",
    "data: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"thinking\",\"thinking\":\"\"}}\n\n",
    "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"Let me think\"}}\n\n",
    "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"signature_delta\",\"signature\":\"abc\"}}\n\n",
    "data: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"Answer\"}}\n\n",
    "data: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":40}}\n\n",
  ]));
  const call = callFor({ provider: "anthropic", model: "claude-sonnet-5", key: "sk-ant", effort: "low" });
  const events = await collect(streamAnswer({ call, system: "s", user: "u", fetch }));
  assert.equal(textOf(events), "Answer");
  assert.deepEqual(events.find((event) => event.type === "usage"), { type: "usage", inputTokens: 5, outputTokens: 40 });
});

test("the ChatGPT plan's Responses stream reports its limits and must say it is complete", async () => {
  const headers = { "x-codex-primary-used-percent": "40" };
  const limitsOf = (received) => (received.get("x-codex-primary-used-percent")
    ? [{ kind: "five_hour", minutes: 300, usedPercent: 40, resetsAt: null }]
    : []);
  const complete = recordingFetch(() => streamed([
    "data: {\"type\":\"response.output_text.delta\",\"delta\":\"Done\"}\n\n",
    "data: {\"type\":\"response.completed\"}\n\n",
  ], { headers }));
  const call = callFor({
    provider: "chatgpt",
    model: "gpt-5.6",
    chatgpt: { accessToken: "token", apiBase: "https://api.example/v1" },
  });
  const events = await collect(streamAnswer({ call, system: "s", user: "u", fetch: complete.fetch, limitsOf }));
  assert.deepEqual(events[0], { type: "limits", windows: [{ kind: "five_hour", minutes: 300, usedPercent: 40, resetsAt: null }] });
  assert.equal(textOf(events), "Done");
  assert.equal(complete.calls[0].url, "https://api.example/v1/responses");
  assert.equal(complete.calls[0].body.store, false);
  assert.equal(complete.calls[0].body.instructions, "s");

  const cutOff = recordingFetch(() => streamed(["data: {\"type\":\"response.output_text.delta\",\"delta\":\"Do\"}\n\n"]));
  await assert.rejects(
    collect(streamAnswer({ call, system: "s", user: "u", fetch: cutOff.fetch })),
    (error) => error instanceof AiError && error.code === "ai_network",
  );
});

test("a server that ignored stream: true still gives its whole answer, even spread over lines", async () => {
  const { fetch } = recordingFetch(() => streamed([
    "{\n  \"choices\": [\n    { \"message\": { \"content\": \"whole answer\" } }\n  ]\n}",
  ]));
  const call = callFor({ provider: "ollama", model: "llama3" });
  const events = await collect(streamAnswer({ call, system: "s", user: "u", fetch }));
  assert.equal(textOf(events), "whole answer");
});

test("refusals become AiErrors a person can act on", async () => {
  const call = callFor({ provider: "gemini", model: "gemini-3-flash", key: "k" });
  const geminiLimit = recordingFetch(() => streamed([JSON.stringify([{ error: {
    message: "Quota exceeded for metric … limit: 20, model: gemini-3-flash … per day … Free Tier. Please retry in 5h30m13.8s.",
  } }])], { status: 429 }));
  await assert.rejects(collect(streamAnswer({ call, system: "s", user: "u", fetch: geminiLimit.fetch })), (error) => {
    assert.equal(error.code, "ai_rate_limited");
    assert.equal(error.details.limit, 20);
    assert.equal(error.details.model, "gemini-3-flash");
    assert.equal(error.details.perDay, true);
    assert.equal(error.details.freeTier, true);
    assert.equal(error.details.retryAfterS, 19814);
    return true;
  });

  const plan = callFor({ provider: "chatgpt", model: "m", chatgpt: { accessToken: "t", apiBase: "https://a/v1" } });
  const usedUp = recordingFetch(() => streamed([JSON.stringify({ error: { code: "subscription_sharing_usage_limit_exceeded" } })], { status: 429 }));
  await assert.rejects(collect(streamAnswer({ call: plan, system: "s", user: "u", fetch: usedUp.fetch })), { code: "ai_usage_limit" });

  const badKey = recordingFetch(() => streamed([JSON.stringify({ error: { message: "invalid x-api-key" } })], { status: 401 }));
  await assert.rejects(
    collect(streamAnswer({ call, system: "s", user: "u", fetch: badKey.fetch })),
    { code: "ai_provider_error", message: "AI provider error (401): invalid x-api-key" },
  );

  const midStream = recordingFetch(() => streamed(["data: {\"error\":{\"message\":\"overloaded\",\"code\":\"overloaded_error\"}}\n\n"]));
  await assert.rejects(
    collect(streamAnswer({ call, system: "s", user: "u", fetch: midStream.fetch })),
    { code: "ai_provider_error", message: "AI provider error: overloaded (overloaded_error)" },
  );

  const down = async () => {
    throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED 127.0.0.1:11434") });
  };
  await assert.rejects(
    collect(streamAnswer({ call: callFor({ provider: "ollama", model: "m" }), system: "s", user: "u", fetch: down })),
    (error) => error.code === "ai_network" && error.message.includes("ECONNREFUSED"),
  );
});

test("a provider that goes silent is given up on, and a stopped request says it was stopped", async () => {
  const silent = async () => new Response(new ReadableStream({ start() {} }), { status: 200 });
  const call = callFor({ provider: "ollama", model: "m" });
  await assert.rejects(
    collect(streamAnswer({ call, system: "s", user: "u", fetch: silent, idleMs: 30 })),
    { code: "ai_network" },
  );

  const controller = new AbortController();
  const hanging = (_url, init) => new Promise((_, reject) => {
    init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });
  const pending = collect(streamAnswer({ call, system: "s", user: "u", fetch: hanging, signal: controller.signal }));
  controller.abort();
  await assert.rejects(pending, { code: "ai_cancelled" });
});

test("model lists: Claude's display names, Gemini's text models only and sorted, a local server's at its address", async () => {
  const { fetch, calls } = recordingFetch((url) => {
    if (url.startsWith("https://api.anthropic.com")) {
      return streamed([JSON.stringify({ data: [{ id: "claude-sonnet-5", display_name: "Claude Sonnet 5" }] })]);
    }
    if (url.startsWith("https://generativelanguage")) {
      return streamed([JSON.stringify({ data: [
        { id: "models/gemini-3-pro" },
        { id: "models/text-embedding-004" },
        { id: "models/gemini-3-flash" },
        { id: "models/imagen-4" },
      ] })]);
    }
    return streamed([JSON.stringify({ data: [{ id: "llama3:8b" }] })]);
  });
  assert.deepEqual(await listModels({ provider: "anthropic", key: "k", fetch }), [{ id: "claude-sonnet-5", name: "Claude Sonnet 5" }]);
  assert.equal(calls[0].init.headers["x-api-key"], "k");
  assert.deepEqual((await listModels({ provider: "gemini", key: "k", fetch })).map((model) => model.id), ["gemini-3-flash", "gemini-3-pro"]);
  assert.deepEqual(await listModels({ provider: "lmstudio", baseUrl: "http://127.0.0.1:9999/v1", fetch }), [{ id: "llama3:8b", name: "llama3:8b" }]);
  assert.equal(calls[2].url, "http://127.0.0.1:9999/v1/models");
  await assert.rejects(listModels({ provider: "gemini", key: null, fetch }), { code: "ai_no_key" });
});

test("retry waits read as whole seconds", () => {
  assert.equal(secondsOf("5h30m13.8s"), 19814);
  assert.equal(secondsOf("45s."), 45);
  assert.equal(secondsOf("1m"), 60);
  assert.equal(secondsOf("soon"), null);
});

test("each wire's token counts come out once, after the text, with Anthropic's cached input counted", async () => {
  const usageOf = (events) => events.filter((event) => event.type === "usage");
  const chat = recordingFetch(() => streamed([
    "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n",
    "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":120,\"completion_tokens\":8}}\n\ndata: [DONE]\n\n",
  ]));
  const chatEvents = await collect(streamAnswer({ call: callFor({ provider: "ollama", model: "llama3" }), system: "s", user: "u", fetch: chat.fetch }));
  assert.deepEqual(chat.calls[0].body.stream_options, { include_usage: true });
  assert.deepEqual(chatEvents.slice(-2), [{ type: "usage", inputTokens: 120, outputTokens: 8 }, { type: "done" }]);

  const anthropic = recordingFetch(() => streamed([
    "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":40,\"cache_read_input_tokens\":1000,\"output_tokens\":1}}}\n\n",
    "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"ok\"}}\n\n",
    "data: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":57}}\n\n",
  ]));
  const anthropicEvents = await collect(streamAnswer({ call: callFor({ provider: "anthropic", model: "claude-sonnet-5", key: "k" }), system: "s", user: "u", fetch: anthropic.fetch }));
  assert.deepEqual(usageOf(anthropicEvents), [{ type: "usage", inputTokens: 1040, outputTokens: 57 }]);

  const plan = recordingFetch(() => streamed([
    "data: {\"type\":\"response.output_text.delta\",\"delta\":\"Done\"}\n\n",
    "data: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":900,\"output_tokens\":33}}}\n\n",
  ]));
  const call = callFor({ provider: "chatgpt", model: "gpt-5.6", chatgpt: { accessToken: "t", apiBase: "https://api.example/v1" } });
  assert.deepEqual(usageOf(await collect(streamAnswer({ call, system: "s", user: "u", fetch: plan.fetch }))), [{ type: "usage", inputTokens: 900, outputTokens: 33 }]);

  // A server that reports nothing gives no count rather than zeros.
  const silent = recordingFetch(() => streamed(["data: {\"choices\":[{\"delta\":{\"content\":\"x\"}}]}\n\n"]));
  assert.deepEqual(usageOf(await collect(streamAnswer({ call: callFor({ provider: "lmstudio", model: "q" }), system: "s", user: "u", fetch: silent.fetch }))), []);
});

test("a conversation goes as its turns in each wire's own shape, after the instructions", async () => {
  const messages = [
    { role: "user", content: "Summarize n1" },
    { role: "assistant", content: "Two meetings." },
    { role: "user", content: "Shorter" },
  ];
  const done = () => streamed(["data: [DONE]\n\n"]);
  const chat = recordingFetch(done);
  await collect(streamAnswer({ call: callFor({ provider: "ollama", model: "llama3", baseUrl: "http://localhost:11434/v1" }), system: "rules", messages, fetch: chat.fetch }));
  assert.deepEqual(chat.calls[0].body.messages, [{ role: "system", content: "rules" }, ...messages]);

  const anthropic = recordingFetch(() => streamed(["data: {\"type\":\"message_stop\"}\n\n"]));
  await collect(streamAnswer({ call: callFor({ provider: "anthropic", model: "claude-sonnet-5", key: "sk-ant" }), system: "rules", messages, fetch: anthropic.fetch }));
  assert.equal(anthropic.calls[0].body.system, "rules");
  assert.deepEqual(anthropic.calls[0].body.messages, messages);

  const responses = recordingFetch(() => streamed(["data: {\"type\":\"response.completed\",\"response\":{}}\n\n"]));
  await collect(streamAnswer({ call: callFor({ provider: "chatgpt", model: "gpt-6.2", chatgpt: { accessToken: "t", apiBase: "https://chatgpt.example/codex" } }), system: "rules", messages, fetch: responses.fetch }));
  assert.equal(responses.calls[0].body.instructions, "rules");
  assert.deepEqual(responses.calls[0].body.input, messages);
});

test("a turn with pictures goes in each wire's own picture shape", async () => {
  const content = [{ type: "text", text: "Read this" }, { type: "image", mediaType: "image/jpeg", data: "QUJD" }];
  const messages = [{ role: "user", content }];
  const anthropic = requestBody({ wire: "anthropic", model: "m", system: "s", messages });
  assert.deepEqual(anthropic.messages[0].content, [
    { type: "text", text: "Read this" },
    { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "QUJD" } },
  ]);
  const responses = requestBody({ wire: "responses", model: "m", system: "s", messages });
  assert.deepEqual(responses.input[0].content, [
    { type: "input_text", text: "Read this" },
    { type: "input_image", image_url: "data:image/jpeg;base64,QUJD" },
  ]);
  const chat = requestBody({ wire: "chat", model: "m", system: "s", messages });
  assert.deepEqual(chat.messages[1].content, [
    { type: "text", text: "Read this" },
    { type: "image_url", image_url: { url: "data:image/jpeg;base64,QUJD" } },
  ]);
  // Text turns stay plain text.
  assert.equal(requestBody({ wire: "chat", model: "m", system: "s", messages: [{ role: "user", content: "plain" }] }).messages[1].content, "plain");
});

test("a PDF goes as each wire's document part", () => {
  const messages = [{ role: "user", content: [{ type: "file", mediaType: "application/pdf", data: "UERG", name: "r.pdf" }] }];
  assert.deepEqual(requestBody({ wire: "anthropic", model: "m", system: "s", messages }).messages[0].content, [
    { type: "document", source: { type: "base64", media_type: "application/pdf", data: "UERG" }, title: "r.pdf" },
  ]);
  assert.deepEqual(requestBody({ wire: "responses", model: "m", system: "s", messages }).input[0].content, [
    { type: "input_file", filename: "r.pdf", file_data: "data:application/pdf;base64,UERG" },
  ]);
  assert.deepEqual(requestBody({ wire: "chat", model: "m", system: "s", messages }).messages[1].content, [
    { type: "file", file: { filename: "r.pdf", file_data: "data:application/pdf;base64,UERG" } },
  ]);
});
