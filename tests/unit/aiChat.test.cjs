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

const toolNotes = [
  { id: "a", folderId: null, updatedAt: Date.UTC(2026, 11, 1), title: "Launch plan", text: "Ship on Friday", markdown: "# Launch plan\nShip on Friday" },
  { id: "m1", folderId: "f-meet", updatedAt: Date.UTC(2026, 11, 14), tags: ["weekly"], title: "20261214", text: "배포 일정 논의", markdown: "# 20261214\n배포 일정 논의" },
  { id: "m2", folderId: "f-meet", updatedAt: Date.UTC(2026, 11, 15), title: "20261215", text: "계정 공유와 배포 확인", markdown: "# 20261215\n계정 공유와 배포 확인" },
  { id: "gone", folderId: "f-meet", trashedAt: 1, title: "Old", text: "배포 old", markdown: "old" },
];

async function tool(call, book) {
  const { runChatTool } = await load();
  return runChatTool(call, {
    notes: toolNotes,
    folders,
    book,
    titleOf: (note) => note.title,
    textOf: (note) => note.text,
    markdownOf: async (note) => note.markdown,
  });
}

test("tool calls are read from an answer, with arguments that are not an object read as {}", async () => {
  const { parseToolCalls } = await load();
  assert.deepEqual(parseToolCalls([
    "회의 노트를 찾아볼게요.",
    "<tool name=\"search_notes\">{\"query\": \"배포\"}</tool>",
    "<tool name=\"READ_NOTES\">not json</tool>",
  ].join("\n")), [
    { name: "search_notes", args: { query: "배포" } },
    { name: "read_notes", args: {} },
  ]);
  assert.deepEqual(parseToolCalls("No tools here."), []);
});

test("a note keeps its short id through the conversation, and new notes get the next free one", async () => {
  const { createRefBook } = await load();
  const book = createRefBook({ n1: "a", n4: "m1" });
  assert.equal(book.refFor("m1"), "n4");
  assert.equal(book.refFor("m2"), "n5");
  assert.equal(book.noteFor("n1"), "a");
  assert.deepEqual(book.refs, { n4: "m1", n5: "m2" });
});

test("list and search reach every note outside Trash, read sends full text, and unknown ids are said", async () => {
  const { createRefBook } = await load();
  const book = createRefBook({ n1: "a" });
  const listed = await tool({ name: "list_notes", args: { folder: "회의" } }, book);
  assert.equal(listed.step.label, "Listed notes in 회의");
  assert.match(listed.result, /n2 \| 20261214 \| folder "회의" \| tags #weekly \| edited 2026-12-14 \| 8 chars/);
  assert.doesNotMatch(listed.result, /Old/);
  assert.deepEqual(listed.read, []);

  const searched = await tool({ name: "search_notes", args: { query: "배포 확인" } }, book);
  assert.equal(searched.step.detail, "1 note");
  assert.match(searched.result, /n3 \| 20261215/);
  assert.match(searched.result, /계정 공유와 배포 확인/);

  const read = await tool({ name: "read_notes", args: { notes: ["n2", "n9"] } }, book);
  assert.deepEqual(read.read, ["n2"]);
  assert.match(read.result, /<note id="n2" title="20261214" folder="회의" edited="2026-12-14">\n# 20261214\n배포 일정 논의\n<\/note>/);
  assert.match(read.result, /No note has the id n9/);

  const missing = await tool({ name: "list_notes", args: { folder: "Nope" } }, book);
  assert.match(missing.result, /No folder is called "Nope"/);
  const unknown = await tool({ name: "delete_everything", args: {} }, book);
  assert.match(unknown.result, /There is no tool called delete_everything/);
});

test("a rewrite of a note whose full text the model did not get is dropped; tool calls never show", async () => {
  const { parseChatAnswer, chatChanges } = await load();
  const answer = "<tool name=\"list_notes\">{}</tool>\nDone.\n<rewrite note=\"n2\">\n# A\n</rewrite>\n<rewrite note=\"n3\">\n# B\n</rewrite>\n<trash note=\"n3\"/>";
  const parts = parseChatAnswer(answer, { n2: "m1", n3: "m2" }, ["n2"]);
  assert.deepEqual(parts.filter((part) => part.type === "text").map((part) => part.text), ["Done."]);
  assert.deepEqual(chatChanges(parts).map((change) => `${change.kind}:${change.noteId}`), ["rewrite:m1", "trash:m2"]);
});

test("with tools the request says how to call them; without, it says only the attached notes are seen", async () => {
  const { buildChatRequest } = await load();
  const withTools = buildChatRequest({ notes: [], folders: [], history: [{ role: "user", content: "hi" }], tools: true });
  assert.match(withTools.system, /<tool name="search_notes">/);
  assert.doesNotMatch(withTools.system, /You can see only the notes given below/);
  const without = buildChatRequest({ notes: [], folders: [], history: [{ role: "user", content: "hi" }] });
  assert.doesNotMatch(without.system, /<tool name=/);
  assert.match(without.system, /You can see only the notes given below/);
});

test("slash commands: the list narrows as the word is typed, and a known command reads with its words", async () => {
  const { matchChatCommands, parseChatCommand } = await load();
  assert.deepEqual(matchChatCommands("/us").map((command) => command.name), ["usage"]);
  assert.deepEqual(matchChatCommands("/cl").map((command) => command.name), ["new"]);
  assert.ok(matchChatCommands("/").length > 15);
  assert.deepEqual(matchChatCommands("/effort high"), []);
  assert.deepEqual(matchChatCommands("hello /us"), []);
  const parsed = parseChatCommand("/effort  high ");
  assert.equal(parsed.command.name, "effort");
  assert.equal(parsed.args, "high");
  assert.equal(parseChatCommand("/clear").command.name, "new");
  assert.equal(parseChatCommand("/nope"), null);
  assert.equal(parseChatCommand("not a command"), null);
});

test("prompt commands write their request; /template follows the open note", async () => {
  const { expandPromptCommand, parseChatCommand } = await load();
  const template = parseChatCommand("/template 회의").command;
  const request = expandPromptCommand(template, "회의", { openTitle: "공통 템플릿" });
  assert.match(request, /the notes in 회의/);
  assert.match(request, /format of the open note "공통 템플릿"/);
  assert.match(request, /Do not rewrite the open note itself/);
  assert.match(expandPromptCommand(parseChatCommand("/translate").command, ""), /into English/);
  assert.equal(expandPromptCommand(parseChatCommand("/ask").command, "언제 배포해?").split("\n")[0], "언제 배포해?");
});

test("a chat reads as Markdown, with its title, tokens, and blocks as one line each", async () => {
  const { chatTranscript, chatTitle, chatUsage, buildCompactRequest } = await load();
  const messages = [
    { role: "user", content: "Rewrite the meeting notes", display: "/template 회의" },
    { role: "assistant", content: "Here it is.\n<rewrite note=\"n2\">\n# 20261214\n</rewrite>\n<new-note>\n# 모음\n</new-note>\n<trash note=\"n3\"/>", usage: { inputTokens: 100, outputTokens: 20 } },
    { role: "info", kind: "usage", content: "" },
    { role: "assistant", content: "More.", usage: { inputTokens: 50, outputTokens: 5 } },
  ];
  assert.equal(chatTitle(messages), "/template 회의");
  assert.equal(chatTitle([]), "New chat");
  assert.deepEqual(chatUsage(messages), { inputTokens: 150, outputTokens: 25, answers: 2 });
  const transcript = chatTranscript(messages, { title: "Chat" });
  assert.equal(transcript, [
    "# Chat",
    "",
    "**You:** /template 회의",
    "",
    "**AI:** Here it is.\n_(proposed a rewrite of n2)_\n_(proposed a new note: 모음)_\n_(proposed moving n3 to Trash)_",
    "",
    "**AI:** More.",
  ].join("\n"));
  assert.match(buildCompactRequest(messages).system, /keep their ids such as n3 exactly/);
});

test("pictures in a note become numbered markers, and those past the limit say they were not sent", async () => {
  const { extractImages, countNoteImages, withImages } = await load();
  let count = 0;
  const next = () => (count < 2 ? (count += 1) : null);
  const { markdown, images } = extractImages([
    "# 요금",
    "![표](notepane-asset://local/abc.png)",
    "![](data:image/png;base64,AAAA)",
    "![logo](https://example.com/logo.png)",
    "![third](notepane-asset://local/def.png)",
  ].join("\n"), next);
  assert.equal(markdown, "# 요금\n[image 1: 표]\n[image 2]\n[image: logo, not sent]\n[image: third, not sent]");
  assert.deepEqual(images, [
    { number: 1, url: "notepane-asset://local/abc.png", alt: "표", kind: "image", name: "표" },
    { number: 2, url: "data:image/png;base64,AAAA", alt: "", kind: "image", name: "" },
  ]);
  assert.equal(countNoteImages([
    { type: "image", props: { url: "notepane-asset://local/a.png" }, children: [] },
    { type: "paragraph", children: [{ type: "image", props: { url: "data:image/png;base64,A" }, children: [] }] },
    { type: "image", props: { url: "https://example.com/x.png" }, children: [] },
    { type: "file", props: { url: "notepane-asset://local/b.pdf" }, children: [] },
    { type: "file", props: { url: "notepane-asset://local/c.mp4" }, children: [] },
  ]), 4);
  assert.equal(withImages("hi", []), "hi");
  assert.deepEqual(withImages("hi", [{ label: "Image 1", mediaType: "image/jpeg", data: "QQ" }]), [
    { type: "text", text: "hi" },
    { type: "text", text: "Image 1" },
    { type: "image", mediaType: "image/jpeg", data: "QQ" },
  ]);
});

test("a captioned picture, written as an HTML figure, reads as a picture with its caption", async () => {
  const { extractImages } = await load();
  let count = 0;
  const { markdown, images } = extractImages(
    "B2C는 1.5배.\n<figure><img alt=\"price.png\" src=\"notepane-asset://local/abc.png\"><figcaption>요금 &amp; 할인</figcaption></figure>\n<img src=\"https://example.com/a.png\" alt=\"a\">",
    () => (count += 1),
  );
  assert.equal(markdown, "B2C는 1.5배.\n[image 1: 요금 & 할인]\n[image 2: a]");
  assert.deepEqual(images.map((image) => image.url), ["notepane-asset://local/abc.png", "https://example.com/a.png"]);
});

test("attached files become numbered file markers; video and sound are marked as not read", async () => {
  const { extractImages, withImages } = await load();
  let count = 0;
  const { markdown, images } = extractImages([
    "[usd_krw_source.html](notepane-asset://local/aaa.html)",
    "[report.pdf](notepane-asset://local/bbb.pdf)",
    "![clip.mp4](notepane-asset://local/ccc.mp4)",
    "<audio src=\"notepane-asset://local/ddd.mp3\" controls></audio>",
    "[a web page](https://example.com/page)",
  ].join("\n"), () => (count += 1));
  assert.equal(markdown, [
    "[file 1: usd_krw_source.html]",
    "[file 2: report.pdf]",
    "[video or sound: clip.mp4, not read]",
    "[sound: ddd.mp3, not read]",
    "[a web page](https://example.com/page)",
  ].join("\n"));
  assert.deepEqual(images.map((image) => [image.kind, image.name]), [["file", "usd_krw_source.html"], ["file", "report.pdf"]]);
  assert.deepEqual(withImages("q", [
    { label: "File 1", text: "body" },
    { label: "File 2", document: { mediaType: "application/pdf", data: "UERG", name: "report.pdf" } },
  ]), [
    { type: "text", text: "q" },
    { type: "text", text: "File 1\nbody" },
    { type: "text", text: "File 2" },
    { type: "file", mediaType: "application/pdf", data: "UERG", name: "report.pdf" },
  ]);
});
