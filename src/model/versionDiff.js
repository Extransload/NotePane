// Two versions of a note lined up for the compare dialog (design 5.4), the way a side-by-side
// code diff reads: equal lines sit level on both sides, lines that differ are paired row by row
// with what changed inside them marked, and a line only one side has faces an empty slot.
// Lines are `{ text, rule }` as getCompareLines (src/model/sync.js) makes them.

const lineKey = (line) => (line.rule ? "\u0000rule" : line.text);

// Index pairs [i, j] of a longest common subsequence of `left` and `right` under `same`.
function commonPairs(left, right, same) {
  const table = Array.from({ length: left.length + 1 }, () => new Array(right.length + 1).fill(0));
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      table[i][j] = same(left[i], right[j])
        ? table[i + 1][j + 1] + 1
        : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const pairs = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (same(left[i], right[j])) {
      pairs.push([i, j]);
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return pairs;
}

// Runs of `{ text, changed }` covering `chars`, where `kept` holds the indexes the other side
// shares.
function toParts(chars, kept) {
  const parts = [];
  chars.forEach((char, index) => {
    const changed = !kept.has(index);
    const last = parts.at(-1);
    if (last && last.changed === changed) {
      last.text += char;
    } else {
      parts.push({ text: char, changed });
    }
  });
  return parts;
}

// Longer lines are compared word by word rather than letter by letter, which keeps the table
// small and reads better.
const LETTER_DIFF_LIMIT = 400;

function tokens(text) {
  return text.length > LETTER_DIFF_LIMIT ? text.match(/\s+|[^\s]+/g) ?? [] : Array.from(text);
}

/**
 * What differs inside a pair of lines: each side as runs of `{ text, changed }`, `changed` on
 * the letters (or words, for long lines) the other side does not have.
 */
export function diffInline(leftText, rightText) {
  const left = tokens(leftText);
  const right = tokens(rightText);
  const pairs = commonPairs(left, right, (a, b) => a === b);
  return [
    toParts(left, new Set(pairs.map(([i]) => i))),
    toParts(right, new Set(pairs.map(([, j]) => j))),
  ];
}

/**
 * Rows for a side-by-side view of `left` and `right`: `{ kind: "same", left, right }` for a line
 * both have, and `{ kind: "change", left, right, leftParts, rightParts }` where they differ, a
 * missing side being null. Lines between two shared lines are paired in order.
 */
export function alignVersions(left, right) {
  const pairs = commonPairs(left, right, (a, b) => lineKey(a) === lineKey(b));
  const rows = [];
  let i = 0;
  let j = 0;
  const flush = (untilI, untilJ) => {
    while (i < untilI || j < untilJ) {
      const l = i < untilI ? left[i] : null;
      const r = j < untilJ ? right[j] : null;
      const both = l && r && !l.rule && !r.rule;
      const [leftParts, rightParts] = both ? diffInline(l.text, r.text) : [null, null];
      rows.push({ kind: "change", left: l, right: r, leftParts, rightParts });
      if (l) {
        i += 1;
      }
      if (r) {
        j += 1;
      }
    }
  };
  for (const [pi, pj] of pairs) {
    flush(pi, pj);
    rows.push({ kind: "same", left: left[pi], right: right[pj] });
    i = pi + 1;
    j = pj + 1;
  }
  flush(left.length, right.length);
  return rows;
}

// Equal lines kept around each change; longer runs of equal lines fold into one row.
const CONTEXT_LINES = 2;

/**
 * `rows` with long runs of equal lines folded: `{ kind: "fold", count, rows }` keeps the hidden
 * rows so the dialog can open them. A fold of one line is not worth it and stays open.
 */
export function foldSameRows(rows, context = CONTEXT_LINES) {
  const result = [];
  let run = [];
  const close = (atStart, atEnd) => {
    const keepBefore = atStart ? 0 : context;
    const keepAfter = atEnd ? 0 : context;
    if (run.length - keepBefore - keepAfter <= 1) {
      result.push(...run);
    } else {
      result.push(...run.slice(0, keepBefore));
      result.push({ kind: "fold", count: run.length - keepBefore - keepAfter, rows: run.slice(keepBefore, run.length - keepAfter) });
      result.push(...run.slice(run.length - keepAfter));
    }
    run = [];
  };
  for (const row of rows) {
    if (row.kind === "same") {
      run.push(row);
      continue;
    }
    if (run.length) {
      close(result.length === 0, false);
    }
    result.push(row);
  }
  if (run.length) {
    close(result.length === 0, true);
  }
  return result;
}
