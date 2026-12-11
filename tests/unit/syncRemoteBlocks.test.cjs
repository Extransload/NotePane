const test = require("node:test");
const assert = require("node:assert/strict");

// Another device's version applied to an editor that shows the version it started from
// (src/editor/remoteBlocks.js, design 5.3), on a headless BlockNote editor: the editor must end
// up showing exactly the new version, or say it did not, so the sync base never moves past
// content the editor does not show.

const load = async () => ({
  ...(await import("../../src/editor/remoteBlocks.js")),
  BlockNoteEditor: (await import("@blocknote/core")).BlockNoteEditor,
});

const p = (id, text, children = []) => ({ id, type: "paragraph", content: text, children });

// Blocks as BlockNote writes them, so they compare with `editor.document`.
async function normalized(blocks) {
  const { BlockNoteEditor } = await load();
  return BlockNoteEditor.create({ initialContent: blocks }).document;
}

async function applyVersion({ from, to, current = from }) {
  const { BlockNoteEditor, planRemoteBlocks, applyRemotePlan, isRemoteVersionShown } = await load();
  const [fromBlocks, toBlocks, currentBlocks] = await Promise.all([normalized(from), normalized(to), normalized(current)]);
  const editor = BlockNoteEditor.create({ initialContent: currentBlocks });
  const before = editor.document;
  const plan = planRemoteBlocks({ from: fromBlocks, to: toBlocks, current: before });
  applyRemotePlan(editor, plan, before);
  const after = editor.document;
  return {
    plan,
    after,
    toBlocks,
    shown: isRemoteVersionShown({ from: fromBlocks, to: toBlocks, before, after }),
  };
}

const text = (blocks) => blocks.map((block) => [
  block.id,
  block.content.map((item) => item.text).join(""),
  text(block.children),
]);

test("a block moved and edited on the other device arrives moved and edited", async () => {
  const { after, toBlocks, plan, shown } = await applyVersion({
    from: [p("a", "A"), p("b", "B"), p("c", "C")],
    to: [p("c", "C EDITED"), p("a", "A"), p("b", "B")],
  });
  assert.deepEqual(text(after), text(toBlocks));
  assert.equal(plan.complete, true);
  assert.equal(shown, true);
});

test("a block whose children were all deleted on the other device loses them here", async () => {
  const { after, toBlocks, shown } = await applyVersion({
    from: [p("p", "Parent", [p("x", "X"), p("y", "Y")]), p("z", "Z")],
    to: [p("p", "Parent"), p("z", "Z")],
  });
  assert.deepEqual(text(after), text(toBlocks));
  assert.equal(shown, true);
});

test("a block indented under the one above on the other device is indented here, once", async () => {
  const { after, toBlocks, shown } = await applyVersion({
    from: [p("p", "Parent"), p("a", "A")],
    to: [p("p", "Parent", [p("a", "A")])],
  });
  assert.deepEqual(text(after), text(toBlocks));
  assert.equal(shown, true);
});

test("a block taken out of its parent on the other device comes out here", async () => {
  const { after, toBlocks, shown } = await applyVersion({
    from: [p("p", "Parent", [p("a", "A")]), p("z", "Z")],
    to: [p("p", "Parent"), p("a", "A"), p("z", "Z")],
  });
  assert.deepEqual(text(after), text(toBlocks));
  assert.equal(shown, true);
});

test("new and deleted blocks arrive in their places", async () => {
  const { after, toBlocks, shown } = await applyVersion({
    from: [p("a", "A"), p("b", "B"), p("c", "C")],
    to: [p("n", "New first"), p("a", "A"), p("c", "C"), p("m", "New last")],
  });
  assert.deepEqual(text(after), text(toBlocks));
  assert.equal(shown, true);
});

test("a block the user changed meanwhile stays as the user has it", async () => {
  const { after, plan, shown } = await applyVersion({
    from: [p("a", "A"), p("b", "B")],
    current: [p("a", "A"), p("b", "B typed here")],
    to: [p("a", "A remote"), p("b", "B remote")],
  });
  assert.deepEqual(text(after), [["a", "A remote", []], ["b", "B typed here", []]]);
  // Both sides changed B: main has to merge it, so the editor does not claim the new version.
  assert.equal(plan.complete, false);
  assert.equal(shown, true);
});

test("an editor left different from the new version is reported, not taken as shown", async () => {
  const { isRemoteVersionShown } = await load();
  const from = await normalized([p("a", "A"), p("b", "B")]);
  const to = await normalized([p("b", "B"), p("a", "A remote")]);
  assert.equal(isRemoteVersionShown({ from, to, before: from, after: from }), false);
  assert.equal(isRemoteVersionShown({ from, to, before: from, after: await normalized([p("a", "A remote"), p("b", "B")]) }), false);
  assert.equal(isRemoteVersionShown({ from, to, before: from, after: to }), true);
});
