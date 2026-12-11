const test = require("node:test");
const assert = require("node:assert/strict");

// Two versions of a note lined up for the compare dialog (src/model/versionDiff.js): equal lines
// level, differing lines paired with what changed inside them, long equal runs folded.

const load = () => import("../../src/model/versionDiff.js");
const lines = (...texts) => texts.map((text) => ({ rule: false, text }));

test("equal lines sit level and differing lines pair up with the changed letters marked", async () => {
  const { alignVersions } = await load();
  const rows = alignVersions(
    lines("one", "two", "아니 내가 언제", "four"),
    lines("one", "two", "아니 내가 언제 ㅎㅎ", "extra", "four"),
  );
  assert.deepEqual(rows.map((row) => row.kind), ["same", "same", "change", "change", "same"]);
  const changed = rows[2];
  assert.deepEqual(changed.leftParts, [{ text: "아니 내가 언제", changed: false }]);
  assert.deepEqual(changed.rightParts, [{ text: "아니 내가 언제", changed: false }, { text: " ㅎㅎ", changed: true }]);
  // A line only one side has faces an empty slot.
  assert.equal(rows[3].left, null);
  assert.equal(rows[3].right.text, "extra");
});

test("long runs of equal lines fold, keeping two lines of context around each change", async () => {
  const { alignVersions, foldSameRows } = await load();
  const same = Array.from({ length: 10 }, (_, index) => `line ${index}`);
  const rows = foldSameRows(alignVersions(lines(...same, "end A"), lines(...same, "end B")));
  assert.deepEqual(rows.map((row) => row.kind), ["fold", "same", "same", "change"]);
  assert.equal(rows[0].count, 8);
  assert.equal(rows[0].rows.length, 8);
  // A one-line fold stays open.
  const short = foldSameRows(alignVersions(lines("a", "b", "c", "x"), lines("a", "b", "c", "y")));
  assert.deepEqual(short.map((row) => row.kind), ["same", "same", "same", "change"]);
});
