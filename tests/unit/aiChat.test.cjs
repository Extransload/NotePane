const test = require("node:test");
const assert = require("node:assert/strict");

// The AI chat's notes, request, answer reading and operations (src/model/aiChat.js, docs/ai.md
// "AI chat").

const load = () => import("../../src/model/aiChat.js");

const folders = [{ id: "f-meet", name: "회의" }, { id: "f-ops", name: "Ops" }];
const notes = [
  { id: "a", folderId: null, updatedAt: Date.UTC(2026, 11, 1) },
  { id: "m1", folderId: "f-meet", updatedAt: Date.UTC(2026, 11, 14) },
  { id: "m2", folderId: "f-meet", updatedAt: Date.UTC(2026, 11, 15) },
  { id: "old", folderId: "f-meet", trashedAt: 1 },
  { id: "v", folderId: "f-meet", versionOf: { noteId: "m1" } },
];

test("a message sends the open note, then each attached note and folder, each note once", async () => {
  const { resolveChatNotes } = await load();
  const ids = (options) => resolveChatNotes({ notes, ...options }).map((note) => note.id);
  assert.deepEqual(ids({ attached: [], includeCurrent: true, currentNoteId: "a" }), ["a"]);
  // A folder stands for its live notes: Trash and version notes stay out; the open note goes once.
  assert.deepEqual(ids({ attached: [{ kind: "folder", id: "f-meet" }, { kind: "note", id: "a" }], includeCurrent: true, currentNoteId: "m2" }), ["m2", "m1", "a"]);
  assert.deepEqual(ids({ attached: [{ kind: "note", id: "gone" }], includeCurrent: false, currentNoteId: "a" }), []);
});

test("the request carries the rules, the folders and every note in full, and the last messages", async () => {
  const { buildChatRequest, CHAT_HISTORY_LIMIT } = await load();
  const history = Array.from({ length: CHAT_HISTORY_LIMIT + 4 }, (_, index) => ({ role: index % 2 ? "assistant" : "user", content: `m${index}` }));
  const { system, messages } = buildChatRequest({
    notes: [{ ref: "n1", title: "20261215 \"주간\"", folder: "회의", edited: "2026-12-15", markdown: "# 20261215\n- 결정: 배포" }],
    folders: ["회의", "Ops"],
    history,
  });
  assert.match(system, /You can see only the notes given below/);
  assert.match(system, /<rewrite note="n2">/);
  assert.match(system, /Folders: "회의", "Ops"\./);
  assert.match(system, /<note id="n1" title="20261215 '주간'" folder="회의" edited="2026-12-15">\n# 20261215\n- 결정: 배포\n<\/note>/);
  assert.match(system, /\[\[hidden-1\]\]/);
  assert.equal(messages.length, CHAT_HISTORY_LIMIT);
  assert.equal(messages.at(-1).content, `m${CHAT_HISTORY_LIMIT + 3}`);
});

test("an answer reads as words and change cards; blocks naming notes it was not given are dropped", async () => {
  const { parseChatAnswer, chatChanges } = await load();
  const refs = { n1: "m1", n2: "m2" };
  const parts = parseChatAnswer([
    "두 회의를 템플릿으로 바꿨습니다.",
    "<rewrite note=\"n1\">",
    "```markdown",
    "# 20261214",
    "## 요약",
    "```",
    "</rewrite>",
    "<new-note folder=\"회의\">\n# 회의 모음\n- 12/14\n</new-note>",
    "<move note=\"n2\" folder=\"\"/>",
    "<trash note=\"n2\" />",
    "<rewrite note=\"n9\">\n# 누구?\n</rewrite>",
    "<trash note=\"n7\"/>",
    "적용하면 반영됩니다.",
  ].join("\n"), refs);
  assert.deepEqual(parts.filter((part) => part.type === "text").map((part) => part.text), ["두 회의를 템플릿으로 바꿨습니다.", "적용하면 반영됩니다."]);
  assert.deepEqual(chatChanges(parts), [
    { key: "c0", kind: "rewrite", noteId: "m1", markdown: "# 20261214\n## 요약" },
    { key: "c1", kind: "create", folder: "회의", markdown: "# 회의 모음\n- 12/14" },
    { key: "c2", kind: "move", noteId: "m2", folder: "" },
    { key: "c3", kind: "trash", noteId: "m2" },
  ]);
});

test("while an answer is still coming, a block not yet closed shows as pending after the words", async () => {
  const { parseChatAnswer } = await load();
  assert.deepEqual(parseChatAnswer("Here is the plan.\n<rewrite note=\"n1\">\n# Half", { n1: "m1" }), [
    { type: "text", text: "Here is the plan." },
    { type: "pending" },
  ]);
  assert.deepEqual(parseChatAnswer("Just words, no blocks.", {}), [{ type: "text", text: "Just words, no blocks." }]);
});

test("applied changes become one batch: new folders first, Trash last, nothing for a note that is gone", async () => {
  const { chatChangesToOps } = await load();
  const ops = chatChangesToOps([
    { key: "c0", kind: "trash", noteId: "m2" },
    { key: "c1", kind: "rewrite", noteId: "m1", markdown: "# 20261214" },
    { key: "c2", kind: "create", folder: "회의 모음", markdown: "# 모음" },
    { key: "c3", kind: "move", noteId: "a", folder: "회의 모음" },
    { key: "c4", kind: "move", noteId: "m1", folder: "회의" },
    { key: "c5", kind: "move", noteId: "a", folder: "" },
    { key: "c6", kind: "rewrite", noteId: "gone", markdown: "x" },
    { key: "c7", kind: "create", folder: "ops", markdown: "# In Ops" },
  ], { notes, folders, toBlocksJSON: (markdown) => `blocks:${markdown}` });
  assert.deepEqual(ops, [
    { type: "createFolder", ref: "chat-folder-1", name: "회의 모음" },
    { type: "rewrite", noteId: "m1", blocksJSON: "blocks:# 20261214", markdown: "# 20261214" },
    { type: "createNote", blocksJSON: "blocks:# 모음", folderId: "chat-folder-1" },
    { type: "move", noteId: "a", folderId: "chat-folder-1" },
    { type: "createNote", blocksJSON: "blocks:# In Ops", folderId: "f-ops" },
    { type: "trash", noteId: "m2" },
  ]);
});

test("the estimate counts Korean closer to a token a letter than English", async () => {
  const { estimateTokens } = await load();
  assert.equal(estimateTokens("abcdefgh"), 2);
  assert.equal(estimateTokens("회의록정리"), 4);
  assert.equal(estimateTokens(""), 0);
});
