// Bringing another device's version of the open note into the editor (design 5.3): only the
// difference between the version the editor started from (`from`) and the new one (`to`) is
// applied to what the editor shows now (`current`), block by top-level block, so the caret and
// selection stay where they are in every block the change leaves alone. A block the user has
// changed since `from` is never overwritten: the plan leaves it and reports itself incomplete,
// and the next save lets main merge that block three ways.

// Equal as JSON, whatever order the keys were written in: a merge in main writes blocks it did
// not change in its own key order.
export function sameValue(left, right) {
  if (left === right) {
    return true;
  }
  if (typeof left !== typeof right || left === null || right === null || typeof left !== "object") {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) {
    return false;
  }
  if (Array.isArray(left)) {
    return left.length === right.length && left.every((item, index) => sameValue(item, right[index]));
  }
  const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined);
  const rightKeys = Object.keys(right).filter((key) => right[key] !== undefined);
  return leftKeys.length === rightKeys.length &&
    leftKeys.every((key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]));
}

function blocksById(blocks) {
  const map = new Map();
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (block?.id) {
      map.set(block.id, block);
    }
  }
  return map;
}

// The ids of `left` that keep their order in `right` (a longest common subsequence).
function stableIds(left, right) {
  const table = Array.from({ length: left.length + 1 }, () => new Array(right.length + 1).fill(0));
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      table[i][j] = left[i] === right[j]
        ? table[i + 1][j + 1] + 1
        : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const stable = new Set();
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      stable.add(left[i]);
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return stable;
}

// Every block id in `blocks` and their children.
function collectIds(blocks, into = new Set()) {
  for (const block of blocks ?? []) {
    if (block?.id) {
      into.add(block.id);
    }
    collectIds(block?.children, into);
  }
  return into;
}

/**
 * What to do to `current` to take in the change from `from` to `to`, top-level block by
 * top-level block (a block carries its children):
 * - `removals`: blocks the other side deleted that the user did not touch;
 * - `replacements`: blocks only the other side changed, replaced whole, children included;
 * - `placements`: blocks to insert (new on the other side) or move (moved there), each after the
 *   block before it in `to`, or first; a moved block brings the other side's content unless the
 *   user changed it meanwhile;
 * - `complete`: false when something both sides changed was left as the user has it, or when a
 *   step would put a block id in the note twice (a block moved in or out of a parent the user
 *   changed), so main merges it on the next save.
 * The editor applies removals, then replacements, then placements, so an id leaving one parent
 * is gone before it arrives under another.
 */
export function planRemoteBlocks({ from, to, current }) {
  const fromMap = blocksById(from);
  const toMap = blocksById(to);
  const currentMap = blocksById(current);
  const touched = (id) =>
    currentMap.has(id) && (!fromMap.has(id) || !sameValue(currentMap.get(id), fromMap.get(id)));
  let complete = true;

  const removals = [];
  for (const id of fromMap.keys()) {
    if (toMap.has(id) || !currentMap.has(id)) {
      continue;
    }
    if (touched(id)) {
      complete = false;
    } else {
      removals.push(id);
    }
  }

  const changed = new Set();
  const inserted = new Set();
  for (const [id, block] of toMap) {
    if (currentMap.has(id)) {
      const base = fromMap.get(id);
      if (!base) {
        if (!sameValue(currentMap.get(id), block)) {
          complete = false;
        }
        continue;
      }
      if (!sameValue(base, block)) {
        if (touched(id)) {
          complete = false;
        } else {
          changed.add(id);
        }
      }
    } else if (fromMap.has(id)) {
      // Deleted here: the deletion stands unless the other side changed the block meanwhile.
      if (!sameValue(fromMap.get(id), block)) {
        complete = false;
      }
    } else {
      inserted.add(id);
    }
  }

  const fromOrder = [...fromMap.keys()].filter((id) => toMap.has(id));
  const toOrder = [...toMap.keys()];
  const stable = stableIds(fromOrder, toOrder.filter((id) => fromMap.has(id)));
  const moved = new Set(
    toOrder.filter((id) => fromMap.has(id) && currentMap.has(id) && !stable.has(id)),
  );

  // Ids that stay where they are: every top-level block left alone, with its children.
  const removed = new Set(removals);
  const staying = new Set();
  for (const [id, block] of currentMap) {
    const rewritten = changed.has(id) || (moved.has(id) && !touched(id));
    if (!removed.has(id) && !rewritten) {
      collectIds([block], staying);
    }
  }
  // New content must not bring an id the note keeps elsewhere.
  const arriving = new Set();
  const fits = (block) => {
    const ids = collectIds([block]);
    if ([...ids].some((id) => staying.has(id) || arriving.has(id))) {
      return false;
    }
    for (const id of ids) {
      arriving.add(id);
    }
    return true;
  };

  const replacements = [];
  for (const id of toOrder) {
    if (changed.has(id) && !moved.has(id)) {
      if (fits(toMap.get(id))) {
        replacements.push({ id, block: toMap.get(id) });
      } else {
        complete = false;
        collectIds([currentMap.get(id)], staying);
      }
    }
  }

  const placements = [];
  let previousId = null;
  for (const id of toOrder) {
    let present = currentMap.has(id) && !removed.has(id);
    if (inserted.has(id) || moved.has(id)) {
      const keepsOwn = moved.has(id) && touched(id);
      const block = keepsOwn ? currentMap.get(id) : toMap.get(id);
      if (keepsOwn || fits(block)) {
        placements.push({ id, afterId: previousId, block, existing: moved.has(id) });
        present = true;
      } else {
        complete = false;
      }
    }
    if (present) {
      previousId = id;
    }
  }

  return { removals, replacements, placements, complete };
}

/**
 * The top-level blocks of `after` that `before` did not have as they are: new ones and changed
 * ones (children included), in `after`'s order. With no `before`, every block.
 */
export function changedTopLevelIds(before, after) {
  const beforeMap = blocksById(before);
  return (Array.isArray(after) ? after : [])
    .filter((block) => block?.id && !sameValue(beforeMap.get(block.id), block))
    .map((block) => block.id);
}

export function isRemotePlanEmpty(plan) {
  return plan.replacements.length === 0 && plan.removals.length === 0 && plan.placements.length === 0;
}

/**
 * Applies `plan` to the editor as one transaction kept out of the undo history, so ⌘Z only
 * undoes the user's own edits (design 5.3-7).
 */
export function applyRemotePlan(editor, plan) {
  editor.transact((transaction) => {
    transaction.setMeta("addToHistory", false);
    if (plan.removals.length > 0) {
      editor.removeBlocks(plan.removals);
    }
    for (const { id, block } of plan.replacements) {
      editor.replaceBlocks([id], [block]);
    }
    for (const { id, afterId, block, existing } of plan.placements) {
      if (existing) {
        editor.removeBlocks([id]);
      }
      if (afterId) {
        editor.insertBlocks([block], afterId, "after");
      } else {
        const first = editor.document[0];
        if (first) {
          editor.insertBlocks([block], first.id, "before");
        } else {
          editor.replaceBlocks(editor.document, [block]);
        }
      }
    }
  });
}

/**
 * Whether the editor (`after`) now shows the other side's version `to` everywhere the user left
 * alone since `from` (`before` is what the editor showed when the change came): every untouched
 * block as `to` has it, in `to`'s order, and nothing `to` deleted. Only then may the editor take
 * `to` as its base; otherwise its next save would carry old content as if it were new.
 */
export function isRemoteVersionShown({ from, to, before, after }) {
  const fromMap = blocksById(from);
  const toMap = blocksById(to);
  const beforeMap = blocksById(before);
  const afterMap = blocksById(after);
  const touched = (id) =>
    beforeMap.has(id) && (!fromMap.has(id) || !sameValue(beforeMap.get(id), fromMap.get(id)));
  for (const [id, block] of toMap) {
    if (touched(id) || (fromMap.has(id) && !beforeMap.has(id))) {
      continue;
    }
    if (!afterMap.has(id) || !sameValue(afterMap.get(id), block)) {
      return false;
    }
  }
  for (const id of fromMap.keys()) {
    if (!toMap.has(id) && afterMap.has(id) && !touched(id)) {
      return false;
    }
  }
  const order = [...afterMap.keys()].filter((id) => toMap.has(id));
  const expected = [...toMap.keys()].filter((id) => afterMap.has(id));
  return order.length === expected.length && order.every((id, index) => id === expected[index]);
}

// Shows `blocks` whole, out of the undo history: when applying a change failed part way
// (design 5.3-9).
export function replaceWithRemoteBlocks(editor, blocks) {
  editor.transact((transaction) => {
    transaction.setMeta("addToHistory", false);
    editor.replaceBlocks(editor.document, blocks);
  });
}
