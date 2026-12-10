// The merge engine of device sync (docs/superpowers/specs/2026-12-02-remote-sync-design.md, 5.1
// and 5.2): how versions of one note relate, which of them are heads, what this device does with
// its own edit, who merges heads, and the block-level three-way merge. Pure functions over JSON:
// no Drive, no files, no clock, so every device that merges the same versions gets the same note.

const { createHash } = require("crypto");
const { canonicalJson } = require("./noteFile.cjs");

const MAX_TAGS = 20;

// ---- Versions -------------------------------------------------------------------------------

// How version `a` relates to version `b` ({ hash, vv }): "same", "contains" (a has every edit of
// b and more), "contained" (b has every edit of a and more) or "concurrent". Equal vectors with
// different hashes are concurrent: neither may be dropped.
function compareVersions(a, b) {
  const devices = new Set([...Object.keys(a.vv ?? {}), ...Object.keys(b.vv ?? {})]);
  let aAhead = false;
  let bAhead = false;
  for (const device of devices) {
    const aCount = a.vv?.[device] ?? 0;
    const bCount = b.vv?.[device] ?? 0;
    aAhead ||= aCount > bCount;
    bAhead ||= bCount > aCount;
  }
  if (aAhead && bAhead) {
    return "concurrent";
  }
  if (aAhead) {
    return "contains";
  }
  if (bAhead) {
    return "contained";
  }
  return a.hash === b.hash ? "same" : "concurrent";
}

function maxVector(vectors) {
  const result = {};
  for (const vector of vectors) {
    for (const [device, count] of Object.entries(vector ?? {})) {
      result[device] = Math.max(result[device] ?? 0, count);
    }
  }
  return result;
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// The heads among a note's version files ([{ fileId, hash, vv, parents?, writtenBy? }], 5.1-1):
// - files with the same hash and vector are one version; the one with the smallest file ID stays
//   and the others are `duplicates` to delete;
// - a version contained in another is not a head;
// - heads with the same hash but different vectors are one head whose vector is their maximum
//   (`collapsed`: its `sources` are the files it stands for), the same on every device.
function selectHeads(files) {
  const duplicates = [];
  const byVersion = new Map();
  for (const file of [...files].sort((a, b) => compareText(a.fileId, b.fileId))) {
    const key = `${file.hash}:${canonicalJson(file.vv)}`;
    if (byVersion.has(key)) {
      duplicates.push(file);
    } else {
      byVersion.set(key, file);
    }
  }
  const versions = [...byVersion.values()];
  const heads = versions.filter((version) =>
    !versions.some((other) => other !== version && compareVersions(other, version) === "contains"));
  const byHash = new Map();
  for (const head of heads) {
    byHash.set(head.hash, [...(byHash.get(head.hash) ?? []), head]);
  }
  const result = [];
  for (const [hash, group] of byHash) {
    if (group.length === 1) {
      result.push(group[0]);
    } else {
      result.push({ ...group[0], hash, vv: maxVector(group.map((head) => head.vv)), collapsed: true, sources: group });
    }
  }
  result.sort((a, b) => compareText(a.hash, b.hash));
  return { heads: result, duplicates };
}

// The vector of a version this device writes on top of `vectors`: their maximum with this
// device's own count one higher. Counts are never skipped (3.1).
function nextVector(vectors, deviceId) {
  const vector = maxVector(vectors);
  vector[deviceId] = (vector[deviceId] ?? 0) + 1;
  return vector;
}

// What this device does with one note in a sync round (5.1-3). `base` is this device's base
// version ({ hash, vv }), `localHash` the hash of its working copy, `baseOnDrive` whether the base
// version's file is still on Drive. Returns steps in order:
// - { type: "receive", head }: write the head to the working copy and make it the base;
// - { type: "upload", parents, vv }: upload the working copy;
// - { type: "mergeLocal", head, parents, vv }: merge (base, working copy, head) here and upload;
// - { type: "reupload" }: upload the base version again;
// - { type: "mergeHeads" }: there are two or more heads (5.1-4).
function planNote({ heads, base, localHash, deviceId, baseOnDrive = true }) {
  const edited = localHash !== base.hash;
  const upload = () => ({ type: "upload", parents: [{ hash: base.hash, vv: base.vv }], vv: nextVector([base.vv], deviceId) });
  const own = () => (edited ? upload() : { type: "reupload" });
  if (heads.length === 0) {
    return [own()];
  }
  if (heads.length > 1) {
    return edited ? [upload(), { type: "mergeHeads" }] : [{ type: "mergeHeads" }];
  }
  const [head] = heads;
  switch (compareVersions(head, base)) {
    case "same":
      return edited ? [upload()] : [];
    case "contains":
      return edited
        ? [{
          type: "mergeLocal",
          head,
          parents: [{ hash: head.hash, vv: head.vv }],
          vv: nextVector([head.vv], deviceId),
        }]
        : [{ type: "receive", head }];
    case "contained":
      return [own()];
    default:
      return baseOnDrive && !edited ? [{ type: "mergeHeads" }] : [own(), { type: "mergeHeads" }];
  }
}

// The device that merges two or more heads (5.1-4): the writer of a head made where they forked,
// that is a head with a parent every head contains, since it kept that parent's content. Of
// several, the smallest device ID; with none, the smallest writer.
function primaryMerger(heads) {
  const containsParent = (head, parent) => ["same", "contains"].includes(compareVersions(head, parent));
  const forkWriters = heads
    .filter((head) => (head.parents ?? []).some((parent) => heads.every((other) => containsParent(other, parent))))
    .map((head) => head.writtenBy);
  const writers = forkWriters.length ? forkWriters : heads.map((head) => head.writtenBy);
  return writers.filter(Boolean).sort(compareText)[0] ?? null;
}

// ---- Notes ----------------------------------------------------------------------------------

// Fields of a note file the merge does not decide: they describe a version, not its content, or
// are worked out by the caller from the versions merged.
const VERSION_FIELDS = new Set([
  "id", "hash", "vv", "parents", "writtenBy", "updatedAt", "markdown", "markdownStale", "base", "format",
]);

function equalValues(a, b) {
  return canonicalJson(a) === canonicalJson(b);
}

// The smallest or largest of the numbers among `values`; undefined when there is none.
function extreme(pick, values) {
  const numbers = values.filter(Number.isFinite);
  return numbers.length ? pick(...numbers) : undefined;
}

// A field both versions may have changed since `base`: the one side that changed it, else the
// front version's. `bothDiffer` tells the caller both changed it differently.
function threeWay(base, front, back) {
  const frontChanged = !equalValues(front, base);
  const backChanged = !equalValues(back, base);
  if (frontChanged && backChanged && !equalValues(front, back)) {
    return { value: front, bothDiffer: true };
  }
  return { value: backChanged && !frontChanged ? back : front, bothDiffer: false };
}

// Tags: what either side added or removed since `base`. More than MAX_TAGS together keeps the
// front version's tags.
function mergeTags(base = [], front = [], back = []) {
  const baseSet = new Set(base);
  const frontSet = new Set(front);
  const backSet = new Set(back);
  const removed = new Set([...baseSet].filter((tag) => !frontSet.has(tag) || !backSet.has(tag)));
  const result = [];
  for (const tag of [...front, ...back]) {
    if (!removed.has(tag) && !result.includes(tag)) {
      result.push(tag);
    }
  }
  return result.length > MAX_TAGS ? front : result;
}

// Trash: one side's change since `base` wins; opposite changes keep the note out of the trash.
function mergeTrashedAt(base = null, front = null, back = null) {
  const { value, bothDiffer } = threeWay(base, front, back);
  return bothDiffer && (front === null || back === null) ? null : value;
}

// ---- Blocks ---------------------------------------------------------------------------------

function parseBlocks(blocksJSON) {
  if (Array.isArray(blocksJSON)) {
    return blocksJSON;
  }
  if (typeof blocksJSON !== "string" || blocksJSON.trim() === "") {
    return [];
  }
  const parsed = JSON.parse(blocksJSON);
  return Array.isArray(parsed) ? parsed : [];
}

class MergeConflict extends Error {}

// A block tree by ID: each block's own part (all but its children), its parent and the order of
// every parent's children. The root's ID is null.
function indexBlocks(blocks) {
  const byId = new Map();
  const childrenOf = new Map([[null, []]]);
  const visit = (list, parentId) => {
    for (const block of list ?? []) {
      if (typeof block?.id !== "string" || block.id === "") {
        throw new MergeConflict("a block has no ID");
      }
      if (byId.has(block.id)) {
        throw new MergeConflict(`block ${block.id} appears twice`);
      }
      const { children, ...own } = block;
      byId.set(block.id, { id: block.id, parentId, own });
      childrenOf.get(parentId).push(block.id);
      childrenOf.set(block.id, []);
      visit(children, block.id);
    }
  };
  visit(blocks, null);
  return { byId, childrenOf };
}

// The blocks of `sequence` that keep their order relative to `reference`: a longest common
// subsequence of the two.
function longestCommonSubsequence(reference, sequence) {
  const lengths = Array.from({ length: reference.length + 1 }, () => new Array(sequence.length + 1).fill(0));
  for (let i = reference.length - 1; i >= 0; i -= 1) {
    for (let j = sequence.length - 1; j >= 0; j -= 1) {
      lengths[i][j] = reference[i] === sequence[j]
        ? lengths[i + 1][j + 1] + 1
        : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const kept = new Set();
  let i = 0;
  let j = 0;
  while (i < reference.length && j < sequence.length) {
    if (reference[i] === sequence[j]) {
      kept.add(sequence[j]);
      i += 1;
      j += 1;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return kept;
}

// What one side did to the blocks since the base: which it moved (to another parent, or out of
// the base's relative order under the same parent) and which it touched at all (content, place,
// or a child put into it). When a reorder can be read as either of two blocks moving (b before a
// is a moved before b, or b after a), both count as touched, so neither is lost to a deletion on
// the other side.
function describeSide(base, side) {
  const moved = new Set();
  const touched = new Set();
  for (const [parentId, order] of side.childrenOf) {
    if (!order.length) {
      continue;
    }
    const baseOrder = (base.childrenOf.get(parentId) ?? []).filter((id) => side.byId.get(id)?.parentId === parentId);
    const sideOrder = order.filter((id) => base.byId.get(id)?.parentId === parentId);
    const kept = longestCommonSubsequence(baseOrder, sideOrder);
    const keptFromEnd = longestCommonSubsequence([...baseOrder].reverse(), [...sideOrder].reverse());
    for (const id of order) {
      const baseBlock = base.byId.get(id);
      if (!baseBlock) {
        // A new block touches the block it was put into.
        if (parentId !== null) {
          touched.add(parentId);
        }
        continue;
      }
      if (baseBlock.parentId !== parentId) {
        moved.add(id);
        touched.add(id);
        if (parentId !== null) {
          touched.add(parentId);
        }
      } else if (!kept.has(id)) {
        moved.add(id);
        touched.add(id);
      } else if (!keptFromEnd.has(id)) {
        touched.add(id);
      }
      if (!equalValues(baseBlock.own, side.byId.get(id).own)) {
        touched.add(id);
      }
    }
  }
  return { moved, touched };
}

// Whether `id` or anything under it, in the base or in `side`, was touched by `side`.
function subtreeTouched(id, base, side, touched) {
  const seen = new Set();
  const visit = (blockId) => {
    if (seen.has(blockId)) {
      return false;
    }
    seen.add(blockId);
    if (touched.has(blockId)) {
      return true;
    }
    const children = [...(base.childrenOf.get(blockId) ?? []), ...(side.childrenOf.get(blockId) ?? [])];
    return children.some(visit);
  };
  return visit(id);
}

function tableShape(content) {
  return canonicalJson((content?.rows ?? []).map((row) =>
    (row.cells ?? []).map((cell) => [cell?.props?.colspan ?? 1, cell?.props?.rowspan ?? 1])));
}

// A table both sides changed: cell by cell when neither changed its rows and columns.
function mergeTable(base, front, back) {
  const [baseContent, frontContent, backContent] = [base.content, front.content, back.content];
  const shape = tableShape(baseContent);
  if (tableShape(frontContent) !== shape || tableShape(backContent) !== shape) {
    throw new MergeConflict("a table changed differently on both sides");
  }
  const strict = (baseValue, frontValue, backValue) => {
    const { value, bothDiffer } = threeWay(baseValue, frontValue, backValue);
    if (bothDiffer) {
      throw new MergeConflict("a table cell changed differently on both sides");
    }
    return value;
  };
  const { rows: _baseRows, ...baseRest } = baseContent;
  const { rows: _frontRows, ...frontRest } = frontContent;
  const { rows: _backRows, ...backRest } = backContent;
  const restKeys = new Set([...Object.keys(baseRest), ...Object.keys(frontRest), ...Object.keys(backRest)]);
  const content = {};
  for (const key of restKeys) {
    content[key] = strict(baseRest[key], frontRest[key], backRest[key]);
  }
  content.rows = baseContent.rows.map((row, rowIndex) => ({
    ...row,
    cells: row.cells.map((cell, cellIndex) => strict(
      cell,
      frontContent.rows[rowIndex].cells[cellIndex],
      backContent.rows[rowIndex].cells[cellIndex],
    )),
  }));
  const { content: _baseContent, ...baseOwn } = base;
  const { content: _frontContent, ...frontOwn } = front;
  const { content: _backContent, ...backOwn } = back;
  return { ...strict(baseOwn, frontOwn, backOwn), content };
}

// A block's own part (all but its children) from both sides.
function mergeOwn(baseOwn, frontOwn, backOwn) {
  if (!baseOwn) {
    if (frontOwn && backOwn && !equalValues(frontOwn, backOwn)) {
      throw new MergeConflict("a new block differs on both sides");
    }
    return frontOwn ?? backOwn;
  }
  if (!frontOwn || !backOwn) {
    return frontOwn ?? backOwn;
  }
  const { value, bothDiffer } = threeWay(baseOwn, frontOwn, backOwn);
  if (!bothDiffer) {
    return value;
  }
  if ([baseOwn, frontOwn, backOwn].every((own) => own.type === "table")) {
    return mergeTable(baseOwn, frontOwn, backOwn);
  }
  throw new MergeConflict("a block changed differently on both sides");
}

// Puts each block of `decided` (in that side's sibling order) after the nearest block before it
// on that side that is already in `list`, or first. Blocks that land in the same place go in ID
// order, each with the blocks that follow it.
function placeBlocks(list, decided, sideOrder, anchors) {
  for (const id of decided) {
    const position = sideOrder.indexOf(id);
    let anchor = null;
    for (let index = position - 1; index >= 0; index -= 1) {
      if (list.includes(sideOrder[index])) {
        anchor = sideOrder[index];
        break;
      }
    }
    let at = anchor === null ? 0 : list.indexOf(anchor) + 1;
    const skipped = new Set();
    while (at < list.length) {
      const next = list[at];
      if (!anchors.has(next)) {
        break;
      }
      const nextAnchor = anchors.get(next);
      if ((nextAnchor === anchor && compareText(next, id) < 0) || skipped.has(nextAnchor)) {
        skipped.add(next);
        at += 1;
      } else {
        break;
      }
    }
    list.splice(at, 0, id);
    anchors.set(id, anchor);
  }
}

// The column rules the editor keeps (src/editor/columns.jsx): a column list holds two or more
// columns and nothing else, and every column holds a block.
function checkColumns(byId, childrenOf) {
  for (const [id, block] of byId) {
    const children = childrenOf.get(id) ?? [];
    if (block.own.type === "columnList") {
      if (children.length < 2 || children.some((childId) => byId.get(childId).own.type !== "column")) {
        throw new MergeConflict("a column list lost its columns");
      }
    }
    if (block.own.type === "column") {
      if (!children.length || byId.get(block.parentId)?.own.type !== "columnList") {
        throw new MergeConflict("a column is empty or outside a column list");
      }
    }
  }
}

// The three-way merge of a note's blocks (5.2). Throws MergeConflict when they cannot be merged.
function mergeBlocks(baseBlocks, frontBlocks, backBlocks) {
  const base = indexBlocks(baseBlocks);
  const front = indexBlocks(frontBlocks);
  const back = indexBlocks(backBlocks);
  const frontChanges = describeSide(base, front);
  const backChanges = describeSide(base, back);

  // A block one side deleted stays when the other side touched it or anything under it, and then
  // everything under it on that side stays with it.
  const keptDespiteDelete = new Set();
  for (const [keeper, keeperChanges, deleter] of [[front, frontChanges, back], [back, backChanges, front]]) {
    const keepSubtree = (id) => {
      keptDespiteDelete.add(id);
      for (const childId of keeper.childrenOf.get(id) ?? []) {
        keepSubtree(childId);
      }
    };
    for (const id of keeper.byId.keys()) {
      if (base.byId.has(id) && !deleter.byId.has(id) && subtreeTouched(id, base, keeper, keeperChanges.touched)) {
        keepSubtree(id);
      }
    }
  }

  // Which blocks stay, with what content, under which parent.
  const result = new Map();
  const ids = new Set([...base.byId.keys(), ...front.byId.keys(), ...back.byId.keys()]);
  for (const id of ids) {
    const [inBase, inFront, inBack] = [base.byId.get(id), front.byId.get(id), back.byId.get(id)];
    if (inBase && (!inFront || !inBack) && !keptDespiteDelete.has(id)) {
      continue;
    }
    const own = mergeOwn(inBase?.own, inFront?.own, inBack?.own);
    let parentId;
    if (inFront && inBack) {
      const frontMovedParent = !inBase || inFront.parentId !== inBase.parentId;
      const backMovedParent = inBase && inBack.parentId !== inBase.parentId;
      parentId = backMovedParent && !frontMovedParent ? inBack.parentId : inFront.parentId;
    } else {
      parentId = (inFront ?? inBack).parentId;
    }
    result.set(id, { id, parentId, own });
  }

  // Every parent is in the note, and no block is its own ancestor.
  for (const block of result.values()) {
    const seen = new Set();
    for (let parentId = block.parentId; parentId !== null; parentId = result.get(parentId).parentId) {
      if (!result.has(parentId)) {
        throw new MergeConflict(`block ${block.id} lost its parent`);
      }
      if (seen.has(parentId)) {
        throw new MergeConflict("blocks were nested inside each other");
      }
      seen.add(parentId);
    }
  }

  // The order under every parent.
  const childrenOf = new Map([[null, []]]);
  for (const id of result.keys()) {
    childrenOf.set(id, []);
  }
  const membersOf = new Map();
  for (const block of result.values()) {
    membersOf.set(block.parentId, [...(membersOf.get(block.parentId) ?? []), block.id]);
  }
  for (const [parentId, members] of membersOf) {
    const memberSet = new Set(members);
    const isStable = (id) => base.byId.get(id)?.parentId === parentId &&
      !(front.byId.has(id) && frontChanges.moved.has(id)) &&
      !(back.byId.has(id) && backChanges.moved.has(id));
    const list = (base.childrenOf.get(parentId) ?? []).filter((id) => memberSet.has(id) && isStable(id));
    const placedByFront = (front.childrenOf.get(parentId) ?? []).filter((id) => memberSet.has(id) && !isStable(id) &&
      (!base.byId.has(id) || frontChanges.moved.has(id) || !back.byId.has(id)));
    const frontPlaced = new Set(placedByFront);
    const placedByBack = (back.childrenOf.get(parentId) ?? []).filter((id) =>
      memberSet.has(id) && !isStable(id) && !frontPlaced.has(id));
    const anchors = new Map();
    placeBlocks(list, placedByFront, front.childrenOf.get(parentId) ?? [], anchors);
    placeBlocks(list, placedByBack, back.childrenOf.get(parentId) ?? [], anchors);
    if (list.length !== members.length) {
      throw new MergeConflict("blocks could not be ordered");
    }
    childrenOf.set(parentId, list);
  }

  checkColumns(result, childrenOf);

  const build = (parentId) => childrenOf.get(parentId).map((id) => {
    const children = build(id);
    return { id, ...result.get(id).own, children };
  });
  return build(null);
}

// The three-way merge of a note (5.2): `base` (or null when no device has the version they forked
// from), `front` and `back` (the earlier and later version in hash order). Returns `{ note }`, or
// `{ conflict }` naming why `back` cannot be merged into `front`; then `back` becomes a version
// note (5.4) and the note stays `front`.
function mergeNote(base, front, back) {
  const origin = base ?? {};
  try {
    const keys = new Set([...Object.keys(origin), ...Object.keys(front), ...Object.keys(back)]);
    const note = { ...front };
    for (const key of keys) {
      if (VERSION_FIELDS.has(key)) {
        continue;
      }
      if (key === "blocksJSON") {
        continue;
      }
      if (key === "tags") {
        note.tags = mergeTags(origin.tags, front.tags, back.tags);
      } else if (key === "trashedAt") {
        note.trashedAt = mergeTrashedAt(origin.trashedAt ?? null, front.trashedAt ?? null, back.trashedAt ?? null);
      } else if (key === "seedDemoContent") {
        note.seedDemoContent = front.seedDemoContent === true && back.seedDemoContent === true;
      } else if (key === "createdAt") {
        note.createdAt = extreme(Math.min, [front.createdAt, back.createdAt]);
      } else if (key === "schema") {
        note.schema = extreme(Math.max, [front.schema, back.schema]);
      } else if (key === "title") {
        const { value, bothDiffer } = threeWay(origin.title, front.title, back.title);
        if (bothDiffer && (front.titleManuallyEdited || back.titleManuallyEdited)) {
          throw new MergeConflict("the title was changed differently on both sides");
        }
        note.title = value;
      } else {
        const { value } = threeWay(origin[key], front[key], back[key]);
        if (value === undefined) {
          delete note[key];
        } else {
          note[key] = value;
        }
      }
    }

    const blocks = mergeBlocks(parseBlocks(origin.blocksJSON), parseBlocks(front.blocksJSON), parseBlocks(back.blocksJSON));
    const sameAs = [front, back].find((version) => equalValues(parseBlocks(version.blocksJSON), blocks));
    if (sameAs) {
      note.blocksJSON = sameAs.blocksJSON;
      note.markdown = sameAs.markdown;
      note.markdownStale = sameAs.markdownStale ?? false;
    } else {
      // The Markdown copy is made by an editor (src/editor/noteConversion.js), not here.
      note.blocksJSON = JSON.stringify(blocks);
      note.markdownStale = true;
    }
    const updatedAt = extreme(Math.max, [front.updatedAt, back.updatedAt]);
    if (updatedAt !== undefined) {
      note.updatedAt = updatedAt;
    }
    return { note };
  } catch (error) {
    if (error instanceof MergeConflict) {
      return { conflict: error.message };
    }
    throw error;
  }
}

// The ID of the version note made from `fromHash` of note `noteId` (5.4): the same on every
// device, so two devices that make it make one note.
function versionNoteId(noteId, fromHash) {
  const hex = createHash("sha256").update(`notepane-version-note:${noteId}:${fromHash}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${(8 | (parseInt(hex[16], 16) & 3)).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function versionNote(noteId, version) {
  return {
    ...version.note,
    id: versionNoteId(noteId, version.hash),
    versionOf: { noteId, fromHash: version.hash, device: version.writtenBy ?? null },
    vv: version.vv,
  };
}

// Merges two or more heads of a note on the merging device (5.1-4). `heads` are
// [{ hash, vv, writtenBy, note }]; `base` the content of the version they forked from, or null.
// Heads go in hash order, each merged into what came before it; one that cannot be merged becomes
// a version note. The result has every head's edits or keeps them in its version notes, its
// vector is the heads' maximum with the merging device one higher, and its parents are the heads.
function mergeHeads({ base, heads, deviceId }) {
  const ordered = [...heads].sort((a, b) => compareText(a.hash, b.hash));
  let note = ordered[0].note;
  const versionNotes = [];
  for (const head of ordered.slice(1)) {
    const merged = mergeNote(base, note, head.note);
    if (merged.conflict) {
      versionNotes.push({ ...versionNote(note.id, head), conflict: merged.conflict });
    } else {
      note = merged.note;
    }
  }
  return {
    note,
    versionNotes,
    vv: nextVector(ordered.map((head) => head.vv), deviceId),
    parents: ordered.map((head) => ({ hash: head.hash, vv: head.vv })),
    updatedAt: extreme(Math.max, ordered.map((head) => head.note.updatedAt)),
  };
}

module.exports = {
  compareVersions,
  mergeBlocks,
  mergeHeads,
  mergeNote,
  nextVector,
  planNote,
  primaryMerger,
  selectHeads,
  versionNoteId,
  MergeConflict,
};
