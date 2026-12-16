const test = require("node:test");
const assert = require("node:assert/strict");

// The AI commands' prompts and answer clean-up (src/model/aiCommands.js, docs/ai.md "Commands").

const load = () => import("../../src/model/aiCommands.js");

test("each command asks for its own result, in the note's language, with the text it read", async () => {
  const { buildAiPrompt } = await load();
  const summary = buildAiPrompt("summarize", "회의록");
  assert.match(summary.system, /same language as the note/);
  assert.match(summary.system, /3 to 5 short Markdown bullet points/);
  assert.equal(summary.user, "Summarize this:\n\n회의록");
  assert.match(buildAiPrompt("todos", "x").system, /exactly NONE/);
  assert.match(buildAiPrompt("continue", "x").system, /Do not repeat/);
  // Words picked inside one line must come back as one plain line.
  assert.match(buildAiPrompt("polish", "teh word", { inline: true }).system, /single line/);
  assert.doesNotMatch(buildAiPrompt("polish", "a paragraph").system, /single line/);
  assert.throws(() => buildAiPrompt("translate", "x"), TypeError);
});

test("a long note is cut: its start for most commands, its end for Continue", async () => {
  const { buildAiPrompt, AI_TEXT_LIMIT } = await load();
  const text = `${"a".repeat(AI_TEXT_LIMIT)}TAIL`;
  assert.ok(buildAiPrompt("summarize", text).user.endsWith("a…"));
  const continued = buildAiPrompt("continue", text).user;
  assert.ok(continued.endsWith("TAIL"));
  assert.ok(continued.includes("…a"));
});

test("answers lose a fence around all of them and blank ends, even while still streaming", async () => {
  const { cleanAiAnswer } = await load();
  assert.equal(cleanAiAnswer("```markdown\n- one\n- two\n```\n"), "- one\n- two");
  assert.equal(cleanAiAnswer("```\n- one\n- tw"), "- one\n- tw");
  assert.equal(cleanAiAnswer("\n\nText with `code` inside.\n\n"), "Text with `code` inside.");
});

test("to-do answers become checklist lines, and NONE means none", async () => {
  const { normalizeTodoAnswer, isEmptyTodoAnswer } = await load();
  assert.equal(
    normalizeTodoAnswer("- [ ] Book the venue\n* [x] Send invites\n1. Call Mina\n\n- Write notes"),
    "- [ ] Book the venue\n- [ ] Send invites\n- [ ] Call Mina\n- [ ] Write notes",
  );
  assert.equal(isEmptyTodoAnswer("NONE"), true);
  assert.equal(isEmptyTodoAnswer(" none. "), true);
  assert.equal(isEmptyTodoAnswer("- [ ] None of the above"), false);
});

test("a typed request goes with the text, may ask for another language, and stays one line inside a line", async () => {
  const { buildAiPrompt, AI_ASK } = await load();
  const asked = buildAiPrompt(AI_ASK, "회의록 본문", { request: "  표로 만들어줘 " });
  assert.equal(asked.user, "Request: 표로 만들어줘\n\nText:\n회의록 본문");
  assert.match(asked.system, /Unless they ask for another language/);
  assert.doesNotMatch(asked.system, /single line/);
  assert.match(buildAiPrompt(AI_ASK, "teh word", { inline: true, request: "fix" }).system, /single line/);
});
