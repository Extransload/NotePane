// A note's synced file (docs/superpowers/specs/2026-12-02-remote-sync-design.md, 3.1): the fields
// a version of a note is made of, and the hash that names that version.

const { createHash } = require("crypto");

// Fields that describe a version rather than make it up, left out of its hash: the hash itself,
// the version vector and who wrote it, when, the Markdown copy (made from the blocks) and this
// device's base version.
const UNHASHED_FIELDS = new Set(["hash", "vv", "writtenBy", "updatedAt", "markdown", "markdownStale", "base"]);

// JSON with every object's keys in code-point order, so equal values give equal text whatever
// order their keys were written in.
function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

// The SHA-256 of every field of `note` but UNHASHED_FIELDS, unknown fields included.
function noteHash(note) {
  const hashed = Object.fromEntries(Object.entries(note).filter(([key]) => !UNHASHED_FIELDS.has(key)));
  return createHash("sha256").update(canonicalJson(hashed)).digest("hex");
}

// Twin in src/model/blockIds.js. A block ID made from a note ID and the block's position ("0", "3.1" for the second child of the
// fourth block), the same on every device and in the main process and the editor alike
// (docs/superpowers/specs/2026-12-02-remote-sync-design.md, 4장 1단계-5). cyrb128 gives 128 bits
// without a crypto API, which the renderer only has asynchronously; it is shaped as a UUID.
function deterministicBlockId(noteId, position, attempt = 0) {
  const text = `notepane-block:${noteId}:${position}${attempt ? `#${attempt}` : ""}`;
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    h1 = h2 ^ Math.imul(h1 ^ code, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ code, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ code, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ code, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  const hex = [h1, h2, h3, h4].map((value) => (value >>> 0).toString(16).padStart(8, "0")).join("");
  const variant = (8 | (parseInt(hex[16], 16) & 3)).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// `blocks` with an ID on every block, children included: a block without one (or every block,
// with `replace`) gets deterministicBlockId of its position. IDs already present are kept and
// never reused. Returns new block objects; `blocks` is not changed.
function assignBlockIds(noteId, blocks, { replace = false } = {}) {
  const used = new Set();
  const collect = (list) => {
    for (const block of Array.isArray(list) ? list : []) {
      if (!replace && block && typeof block === "object" && typeof block.id === "string" && block.id) {
        used.add(block.id);
      }
      collect(block?.children);
    }
  };
  collect(blocks);
  const assign = (list, prefix) => (Array.isArray(list) ? list : []).map((block, index) => {
    if (!block || typeof block !== "object") {
      return block;
    }
    const position = prefix ? `${prefix}.${index}` : String(index);
    const next = { ...block };
    if (replace || typeof block.id !== "string" || !block.id) {
      let attempt = 0;
      let id = deterministicBlockId(noteId, position);
      while (used.has(id)) {
        attempt += 1;
        id = deterministicBlockId(noteId, position, attempt);
      }
      used.add(id);
      next.id = id;
    }
    if (Array.isArray(block.children)) {
      next.children = assign(block.children, position);
    }
    return next;
  });
  return assign(blocks, "");
}

module.exports = {
  UNHASHED_FIELDS,
  assignBlockIds,
  deterministicBlockId,
  canonicalJson,
  noteHash,
};
