const test = require("node:test");
const assert = require("node:assert/strict");
const {
  compareVersions,
  mergeBlocks,
  mergeHeads,
  mergeNote,
  planNote,
  primaryMerger,
  selectHeads,
  versionNoteId,
} = require("../../electron/sync/merge.cjs");
const { canonicalJson, noteHash } = require("../../electron/sync/noteFile.cjs");

// A block: `p("a", "text")`, with optional children.
const p = (id, text, children = []) => ({ id, type: "paragraph", props: {}, content: text, children });
const ids = (blocks) => blocks.map((block) => (block.children.length ? [block.id, ids(block.children)] : block.id));
const merged = (base, front, back) => ids(mergeBlocks(base, front, back));
const conflict = (base, front, back) => {
  const result = mergeNote({ id: "n", blocksJSON: JSON.stringify(base) }, { id: "n", blocksJSON: JSON.stringify(front) }, { id: "n", blocksJSON: JSON.stringify(back) });
  return result.conflict ?? null;
};
const textOf = (blocks, id) => {
  for (const block of blocks) {
    if (block.id === id) return block.content;
    const found = textOf(block.children, id);
    if (found !== undefined) return found;
  }
  return undefined;
};

test("versions compare by their vectors, and equal vectors with different hashes are concurrent", () => {
  assert.equal(compareVersions({ hash: "x", vv: { a: 2 } }, { hash: "x", vv: { a: 2 } }), "same");
  assert.equal(compareVersions({ hash: "y", vv: { a: 3, b: 1 } }, { hash: "x", vv: { a: 2 } }), "contains");
  assert.equal(compareVersions({ hash: "x", vv: { a: 2 } }, { hash: "y", vv: { a: 2, b: 1 } }), "contained");
  assert.equal(compareVersions({ hash: "x", vv: { a: 3 } }, { hash: "y", vv: { a: 2, b: 1 } }), "concurrent");
  assert.equal(compareVersions({ hash: "x", vv: { a: 2 } }, { hash: "y", vv: { a: 2 } }), "concurrent");
});

test("heads: one file per version, contained versions out, equal hashes as one head", () => {
  const { heads, duplicates } = selectHeads([
    { fileId: "f3", hash: "aa", vv: { a: 1 } },
    { fileId: "f1", hash: "aa", vv: { a: 1 } },
    { fileId: "f2", hash: "bb", vv: { a: 2 } },
    { fileId: "f4", hash: "cc", vv: { a: 1, b: 1 } },
    { fileId: "f5", hash: "dd", vv: { a: 2, c: 1 } },
    { fileId: "f6", hash: "dd", vv: { a: 1, d: 1 } },
  ]);
  assert.deepEqual(duplicates.map((file) => file.fileId), ["f3"]);
  assert.deepEqual(heads.map((head) => [head.hash, head.vv]), [
    ["cc", { a: 1, b: 1 }],
    ["dd", { a: 2, c: 1, d: 1 }],
  ]);
  assert.deepEqual(heads[1].sources.map((source) => source.fileId), ["f5", "f6"]);
});

test("this device's plan follows its base, its edit and the heads", () => {
  const base = { hash: "base", vv: { a: 2, b: 1 } };
  const plan = (heads, localHash, extra = {}) => planNote({ heads, base, localHash, deviceId: "a", ...extra });
  const steps = (result) => result.map((step) => step.type);
  const newer = { hash: "new", vv: { a: 2, b: 2 } };
  const older = { hash: "old", vv: { a: 1, b: 1 } };
  const forked = { hash: "fork", vv: { a: 1, b: 2 } };

  assert.deepEqual(plan([base], "base"), []);
  assert.deepEqual(plan([base], "edit"), [{ type: "upload", parents: [base], vv: { a: 3, b: 1 } }]);
  assert.deepEqual(steps(plan([newer], "base")), ["receive"]);
  assert.deepEqual(plan([newer], "edit"), [{ type: "mergeLocal", head: newer, parents: [newer], vv: { a: 3, b: 2 } }]);
  assert.deepEqual(steps(plan([older], "base")), ["reupload"]);
  assert.deepEqual(steps(plan([], "edit")), ["upload"]);
  assert.deepEqual(steps(plan([forked], "base")), ["mergeHeads"]);
  assert.deepEqual(steps(plan([forked], "base", { baseOnDrive: false })), ["reupload", "mergeHeads"]);
  assert.deepEqual(steps(plan([forked], "edit")), ["upload", "mergeHeads"]);
  assert.deepEqual(steps(plan([newer, forked], "edit")), ["upload", "mergeHeads"]);
  assert.deepEqual(steps(plan([newer, forked], "base")), ["mergeHeads"]);
});

test("the writer of a head made at the fork merges; else the smallest writer", () => {
  const fork = { hash: "f", vv: { a: 1 } };
  assert.equal(primaryMerger([
    { hash: "x", vv: { a: 1, z: 1 }, writtenBy: "z", parents: [fork] },
    { hash: "y", vv: { a: 2, m: 1 }, writtenBy: "m", parents: [{ hash: "g", vv: { a: 2 } }] },
  ]), "z");
  assert.equal(primaryMerger([
    { hash: "x", vv: { q: 1 }, writtenBy: "q", parents: [] },
    { hash: "y", vv: { p: 1 }, writtenBy: "p", parents: [] },
  ]), "p");
});

test("blocks one side changed take that side; the same change on both sides is kept once", () => {
  const base = [p("a", "one"), p("b", "two")];
  const result = mergeBlocks(base, [p("a", "ONE"), p("b", "two")], [p("a", "one"), p("b", "TWO")]);
  assert.equal(textOf(result, "a"), "ONE");
  assert.equal(textOf(result, "b"), "TWO");
  assert.equal(textOf(mergeBlocks(base, [p("a", "x"), p("b", "two")], [p("a", "x"), p("b", "two")]), "a"), "x");
});

test("a block changed differently on both sides cannot be merged", () => {
  assert.match(conflict([p("a", "one")], [p("a", "front")], [p("a", "back")]), /changed differently/);
});

test("new blocks land after the nearest block before them that remains, ties in ID order", () => {
  const base = [p("a", "1"), p("c", "3")];
  assert.deepEqual(merged(base, [p("a", "1"), p("b", "2"), p("c", "3")], [p("a", "1"), p("c", "3"), p("d", "4")]), ["a", "b", "c", "d"]);
  assert.deepEqual(merged(base, [p("a", "1"), p("y", "y"), p("c", "3")], [p("a", "1"), p("x", "x"), p("c", "3")]), ["a", "x", "y", "c"]);
  // A run inserted on one side stays together when the other side inserts at the same place.
  assert.deepEqual(
    merged(base, [p("a", "1"), p("m", "m"), p("n", "n"), p("c", "3")], [p("a", "1"), p("k", "k"), p("c", "3")]),
    ["a", "k", "m", "n", "c"],
  );
  assert.deepEqual(merged(base, [p("z", "0"), p("a", "1"), p("c", "3")], [p("a", "1"), p("c", "3")]), ["z", "a", "c"]);
});

test("a block deleted on one side goes only when the other side left it and everything under it alone", () => {
  const base = [p("a", "1"), p("b", "2", [p("c", "3")]), p("d", "4")];
  assert.deepEqual(merged(base, [p("a", "1"), p("d", "4")], base), ["a", "d"]);
  // The other side changed it: it stays, with that change.
  const kept = mergeBlocks(base, [p("a", "1"), p("d", "4")], [p("a", "1"), p("b", "two", [p("c", "3")]), p("d", "4")]);
  assert.deepEqual(ids(kept), ["a", ["b", ["c"]], "d"]);
  assert.equal(textOf(kept, "b"), "two");
  // The other side changed a block under it or put one into it.
  assert.deepEqual(merged(base, [p("a", "1"), p("d", "4")], [p("a", "1"), p("b", "2", [p("c", "three")]), p("d", "4")]), ["a", ["b", ["c"]], "d"]);
  assert.deepEqual(merged(base, [p("a", "1"), p("d", "4")], [p("a", "1"), p("b", "2", [p("c", "3"), p("e", "5")]), p("d", "4")]), ["a", ["b", ["c", "e"]], "d"]);
  // The other side moved it.
  assert.deepEqual(merged(base, [p("a", "1"), p("d", "4")], [p("b", "2", [p("c", "3")]), p("a", "1"), p("d", "4")]), [["b", ["c"]], "a", "d"]);
});

test("a move on one side and an edit on the other both reach the block", () => {
  const base = [p("a", "1"), p("b", "2"), p("c", "3")];
  const result = mergeBlocks(base, [p("b", "2"), p("c", "3"), p("a", "1")], [p("a", "ONE"), p("b", "2"), p("c", "3")]);
  assert.deepEqual(ids(result), ["b", "c", "a"]);
  assert.equal(textOf(result, "a"), "ONE");
  // Indented on one side.
  assert.deepEqual(merged(base, [p("a", "1", [p("b", "2")]), p("c", "3")], base), [["a", ["b"]], "c"]);
});

test("the same block moved differently on both sides takes the front version's place", () => {
  const base = [p("a", "1"), p("b", "2"), p("c", "3")];
  assert.deepEqual(merged(base, [p("b", "2"), p("c", "3"), p("a", "1")], [p("b", "2"), p("a", "1"), p("c", "3")]), ["b", "c", "a"]);
  assert.deepEqual(merged(base, [p("b", "2", [p("a", "1")]), p("c", "3")], [p("b", "2"), p("c", "3", [p("a", "1")])]), [["b", ["a"]], "c"]);
});

test("two blocks nested inside each other cannot be merged", () => {
  const base = [p("a", "1"), p("b", "2")];
  assert.match(conflict(base, [p("a", "1", [p("b", "2")])], [p("b", "2", [p("a", "1")])]), /nested inside each other/);
});

test("tables merge cell by cell while their rows and columns stay as they were", () => {
  const table = (cells) => ({
    id: "t",
    type: "table",
    props: {},
    content: { type: "tableContent", rows: cells.map((row) => ({ cells: row.map((text) => ({ type: "tableCell", content: text, props: {} })) })) },
    children: [],
  });
  const base = [table([["a", "b"], ["c", "d"]])];
  const result = mergeBlocks(base, [table([["A", "b"], ["c", "d"]])], [table([["a", "b"], ["c", "D"]])]);
  assert.deepEqual(result[0].content.rows.map((row) => row.cells.map((cell) => cell.content)), [["A", "b"], ["c", "D"]]);
  assert.match(conflict(base, [table([["A", "b"], ["c", "d"]])], [table([["Z", "b"], ["c", "d"]])]), /table cell/);
  assert.match(conflict(base, [table([["A", "b"], ["c", "d"]])], [table([["a", "b"], ["c", "d"], ["e", "f"]])]), /table changed/);
});

test("a merge that leaves a column list with one column is not taken", () => {
  const column = (id, children) => ({ id, type: "column", props: { width: 1 }, children });
  const columns = (children) => ({ id: "l", type: "columnList", props: {}, children });
  const base = [columns([column("c1", [p("a", "1")]), column("c2", [p("b", "2")])])];
  const front = [columns([column("c1", [p("a", "1")])])];
  assert.match(conflict(base, front, base), /column list/);
});

test("without the version they forked from, both sides' blocks stay and a block they both have must match", () => {
  const front = { id: "n", blocksJSON: JSON.stringify([p("a", "1"), p("b", "2")]) };
  const back = { id: "n", blocksJSON: JSON.stringify([p("a", "1"), p("c", "3")]) };
  assert.deepEqual(ids(JSON.parse(mergeNote(null, front, back).note.blocksJSON)), ["a", "b", "c"]);
  const differs = { id: "n", blocksJSON: JSON.stringify([p("a", "other")]) };
  assert.match(mergeNote(null, front, differs).conflict, /new block differs/);
});

test("note fields: tags and trash by change, the demo flag off when either turned it off", () => {
  const base = { id: "n", blocksJSON: "[]", tags: ["x", "y"], trashedAt: 5, seedDemoContent: true, folderId: "f1", theme: { c: 1 }, createdAt: 10 };
  const front = { ...base, tags: ["x", "y", "front"], trashedAt: null, folderId: "f2", createdAt: 10 };
  const back = { ...base, tags: ["x", "back"], trashedAt: 9, seedDemoContent: false, theme: { c: 2 }, extra: "kept", createdAt: 8 };
  const { note } = mergeNote(base, front, back);
  assert.deepEqual(note.tags, ["x", "front", "back"]);
  assert.equal(note.trashedAt, null);
  assert.equal(note.seedDemoContent, false);
  assert.equal(note.folderId, "f2");
  assert.deepEqual(note.theme, { c: 2 });
  assert.equal(note.extra, "kept");
  assert.equal(note.createdAt, 8);

  const many = Array.from({ length: 12 }, (_, index) => `f${index}`);
  const tagged = mergeNote({ ...base, tags: [] }, { ...base, tags: many }, { ...base, tags: many.map((tag) => `b${tag}`) }).note;
  assert.deepEqual(tagged.tags, many);
});

test("a title both sides wrote differently by hand cannot be merged; automatic titles take the front one", () => {
  const base = { id: "n", blocksJSON: "[]", title: "Old", titleManuallyEdited: false };
  assert.match(
    mergeNote(base, { ...base, title: "Front", titleManuallyEdited: true }, { ...base, title: "Back", titleManuallyEdited: true }).conflict,
    /title/,
  );
  assert.equal(mergeNote(base, { ...base, title: "Front" }, { ...base, title: "Back" }).note.title, "Front");
});

test("the Markdown copy comes along when the blocks are one side's, and is marked stale when merged", () => {
  const base = { id: "n", blocksJSON: JSON.stringify([p("a", "1"), p("b", "2")]), markdown: "1\n\n2" };
  const front = { ...base, blocksJSON: JSON.stringify([p("a", "ONE"), p("b", "2")]), markdown: "ONE\n\n2" };
  assert.deepEqual(mergeNote(base, front, base).note, { ...front, markdownStale: false });
  const back = { ...base, blocksJSON: JSON.stringify([p("a", "1"), p("b", "TWO")]), markdown: "1\n\nTWO" };
  const both = mergeNote(base, front, back).note;
  assert.equal(both.markdownStale, true);
  assert.deepEqual(JSON.parse(both.blocksJSON).map((block) => block.content), ["ONE", "TWO"]);
});

test("merging heads gives the same note in any order, keeping a head that cannot merge as a version note", () => {
  const baseNote = { id: "n", blocksJSON: JSON.stringify([p("a", "1"), p("b", "2")]), updatedAt: 1 };
  const head = (hash, device, text, updatedAt) => ({
    hash,
    vv: { [device]: 1 },
    writtenBy: device,
    note: { ...baseNote, blocksJSON: JSON.stringify([p("a", text), p("b", "2")]), updatedAt },
  });
  const heads = [head("h1", "d1", "1", 5), head("h2", "d2", "1", 7), head("h3", "d3", "1", 6)];
  heads[0].note.blocksJSON = JSON.stringify([p("a", "1"), p("b", "TWO")]);
  heads[1].note.blocksJSON = JSON.stringify([p("a", "ONE"), p("b", "2")]);
  heads[2].note.blocksJSON = JSON.stringify([p("a", "uno"), p("b", "2")]);

  const one = mergeHeads({ base: baseNote, heads, deviceId: "d1" });
  const other = mergeHeads({ base: baseNote, heads: [...heads].reverse(), deviceId: "d1" });
  assert.equal(canonicalJson(one), canonicalJson(other));
  assert.deepEqual(JSON.parse(one.note.blocksJSON).map((block) => block.content), ["ONE", "TWO"]);
  assert.deepEqual(one.vv, { d1: 2, d2: 1, d3: 1 });
  assert.deepEqual(one.parents.map((parent) => parent.hash), ["h1", "h2", "h3"]);
  assert.equal(one.updatedAt, 7);
  assert.equal(one.versionNotes.length, 1);
  assert.equal(one.versionNotes[0].id, versionNoteId("n", "h3"));
  assert.deepEqual(one.versionNotes[0].versionOf, { noteId: "n", fromHash: "h3", device: "d3" });
  assert.deepEqual(one.versionNotes[0].vv, { d3: 1 });
});

test("a version note's ID is the same on every device and shaped like a UUID", () => {
  assert.equal(versionNoteId("n", "h"), versionNoteId("n", "h"));
  assert.notEqual(versionNoteId("n", "h"), versionNoteId("n", "g"));
  assert.match(versionNoteId("n", "h"), /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("a note's hash ignores key order and the fields that describe the version", () => {
  const note = { id: "n", title: "T", blocksJSON: "[]", tags: ["a"] };
  const reordered = { tags: ["a"], blocksJSON: "[]", title: "T", id: "n" };
  assert.equal(noteHash(note), noteHash(reordered));
  assert.equal(noteHash(note), noteHash({ ...note, vv: { a: 1 }, writtenBy: "a", updatedAt: 5, markdown: "x", markdownStale: true, hash: "h", base: {} }));
  assert.notEqual(noteHash(note), noteHash({ ...note, title: "U" }));
  assert.notEqual(noteHash(note), noteHash({ ...note, unknown: 1 }));
});
