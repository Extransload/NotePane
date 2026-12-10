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

module.exports = {
  UNHASHED_FIELDS,
  canonicalJson,
  noteHash,
};
