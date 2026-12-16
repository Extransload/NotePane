const test = require("node:test");
const assert = require("node:assert/strict");

// Organize notes' prompt input, plan reading and operations (src/model/aiOrganize.js,
// docs/ai.md "Organize notes").

const load = () => import("../../src/model/aiOrganize.js");

const folders = [{ id: "f-meet", name: "Meetings" }];
const notes = [
  { id: "a", title: "Standup", folderId: null, tags: [], updatedAt: Date.UTC(2026, 11, 1), text: "Standup Monday: ship sync" },
  { id: "b", title: "Retro", folderId: null, tags: ["team"], updatedAt: Date.UTC(2026, 11, 2), text: "Retro notes" },
  { id: "c", title: "Untitled", folderId: null, tags: [], updatedAt: Date.UTC(2026, 11, 3), text: "" },
  { id: "d", title: "Weekly sync", folderId: "f-meet", tags: [], updatedAt: Date.UTC(2026, 11, 4), text: "Weekly" },
  { id: "e", title: "Launch plan", folderId: null, tags: [], updatedAt: Date.UTC(2026, 11, 5), text: "x".repeat(400) },
];
const trash = [{ id: "t", title: "Old roadmap", folderId: null, tags: [], updatedAt: Date.UTC(2026, 10, 1), text: "Roadmap 2027" }];

async function input() {
  const { buildOrganizeInput } = await load();
  return buildOrganizeInput({ notes, trash, folders, titleOf: (note) => note.title, textOf: (note) => note.text });
}

test("each note goes as a short id with its title, place, date and first characters only", async () => {
  const { ids, text, noteCount, trashCount } = await input();
  const sent = JSON.parse(text);
  assert.deepEqual(sent.folders, ["Meetings"]);
  assert.equal(noteCount, 5);
  assert.equal(trashCount, 1);
  assert.deepEqual(sent.notes[3], { id: "n4", title: "Weekly sync", folder: "Meetings", tags: [], edited: "2026-12-04", trashed: false, length: 6, start: "Weekly" });
  assert.equal(sent.notes[4].start.length, 280);
  assert.equal(sent.notes[4].length, 400);
  assert.equal(sent.notes[5].trashed, true);
  assert.equal(ids.get("n6"), "t");
  assert.equal(text.includes("\"a\""), false);
});

test("the plan keeps only what names real notes in the right place, one move a note", async () => {
  const { parseOrganizePlan } = await load();
  const { ids } = await input();
  const answer = `Here you go:\n\`\`\`json\n${JSON.stringify({
    folders: [
      { name: "meetings", notes: ["n1", "n2", "n4"], why: "Team meetings" },
      { name: "Lonely", notes: ["n5"], why: "Only one" },
      { name: "Ghost", notes: ["n99", "n98"] },
    ],
    tags: [{ note: "n5", add: ["#Launch", "Q4 Plan", "launch", "a", "b"], why: "Find it" }, { note: "n6", add: ["x"] }],
    merge: [{ notes: ["n1", "n3"], why: "Same" }, { notes: ["n2"], why: "Alone" }],
    trash: [{ note: "n3", why: "Empty" }, { note: "n6", why: "Already there" }],
    restore: [{ note: "n6", why: "Still useful" }, { note: "n1", why: "Not in Trash" }],
  })}\n\`\`\``;
  const plan = parseOrganizePlan(answer, { ids, notes, trash, folders });
  assert.deepEqual(plan.map((suggestion) => suggestion.key), [
    "trash-c",
    "restore-t",
    "folder-meetings",
    "tags-e",
  ]);
  // The empty note went to Trash first, so the merge with it fell to one note and was dropped.
  const folder = plan.find((suggestion) => suggestion.kind === "folder");
  assert.equal(folder.folderId, "f-meet");
  assert.equal(folder.name, "Meetings");
  assert.deepEqual(folder.noteIds, ["a", "b"]);
  const tags = plan.find((suggestion) => suggestion.kind === "tags");
  assert.deepEqual(tags.added, ["launch", "q4-plan", "a"]);
  assert.equal(parseOrganizePlan("I could not do it", { ids, notes, trash, folders }), null);
});

test("kept suggestions become operations: a new folder by reference, a merge as a new note and Trash", async () => {
  const { suggestionsToOps, countChanges } = await load();
  const suggestions = [
    { key: "folder-Work", kind: "folder", name: "Work", folderId: null, noteIds: ["a", "b"] },
    { key: "merge-d-e", kind: "merge", noteIds: ["d", "e"] },
    { key: "merge-x-y", kind: "merge", noteIds: ["a", "c"] },
    { key: "restore-t", kind: "restore", noteId: "t" },
  ];
  const ops = suggestionsToOps(suggestions, { notes, merged: { "merge-d-e": "[blocks]" } });
  assert.deepEqual(ops, [
    { type: "createFolder", ref: "new-0", name: "Work" },
    { type: "move", noteId: "a", folderId: "new-0" },
    { type: "move", noteId: "b", folderId: "new-0" },
    { type: "createNote", blocksJSON: "[blocks]", folderId: "f-meet" },
    { type: "trash", noteId: "d" },
    { type: "trash", noteId: "e" },
    { type: "restore", noteId: "t" },
  ]);
  assert.equal(countChanges(suggestions), 7);
});

test("a request and a folder go to the model ahead of the defaults, and the combine keeps entries by date", async () => {
  const { buildOrganizePrompt, buildMergePrompt } = await load();
  const plain = buildOrganizePrompt("{}");
  assert.doesNotMatch(plain.system, /The person asks/);
  const asked = buildOrganizePrompt("{}", { request: "회의 노트 하나로 합쳐줘", folderName: "회의" });
  assert.match(asked.system, /only the notes in the folder "회의"/);
  assert.match(asked.system, /The person asks: "회의 노트 하나로 합쳐줘"/);
  assert.match(asked.system, /comes first/);
  const merge = buildMergePrompt(
    [{ title: "20261030", edited: "2026-10-30", markdown: "a" }, { title: "20261105", edited: "", markdown: "b" }],
    { request: "날짜순으로" },
  );
  assert.match(merge.system, /oldest first/);
  assert.match(merge.system, /The person asked for this: "날짜순으로"/);
  assert.equal(merge.user, "--- Note 1: 20261030 (edited 2026-10-30)\na\n\n--- Note 2: 20261105\nb");
});
