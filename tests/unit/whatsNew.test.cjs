const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { MAX_RELEASES, fetchReleaseNotes, takeVersionChange } = require("../../electron/whatsNew.cjs");

function versionFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "notepane-whats-new-")), "local", "last-version.json");
}

test("a newer version than the one last run is a change, once; the first run and going back are not", () => {
  const filePath = versionFile();
  assert.equal(takeVersionChange({ filePath, version: "0.11.1" }), null);
  assert.deepEqual(JSON.parse(fs.readFileSync(filePath, "utf8")), { version: "0.11.1" });

  assert.deepEqual(takeVersionChange({ filePath, version: "0.12.1" }), { from: "0.11.1", to: "0.12.1" });
  assert.equal(takeVersionChange({ filePath, version: "0.12.1" }), null);
  // 0.10.0 is newer than 0.9.2 by its numbers, not its text.
  fs.writeFileSync(filePath, JSON.stringify({ version: "0.9.2" }));
  assert.deepEqual(takeVersionChange({ filePath, version: "0.10.0" }), { from: "0.9.2", to: "0.10.0" });
  assert.equal(takeVersionChange({ filePath, version: "0.9.9" }), null);
  assert.equal(JSON.parse(fs.readFileSync(filePath, "utf8")).version, "0.9.9");

  fs.writeFileSync(filePath, "{ not json");
  assert.equal(takeVersionChange({ filePath, version: "1.0.0" }), null);
});

const release = (tag, body, extra = {}) => ({
  tag_name: tag,
  body,
  html_url: `https://github.com/Extransload/NotePane/releases/tag/${tag}`,
  draft: false,
  prerelease: false,
  ...extra,
});

test("release notes are the published versions after the last one run, newest first", async () => {
  const requests = [];
  const fetch = async (url, init) => {
    requests.push([url, init.headers["User-Agent"]]);
    return {
      ok: true,
      json: async () => [
        release("v0.13.0", "too new"),
        release("v0.12.1", "## Fixes\n- One\n\n**Full Changelog**: https://github.com/x/compare/v0.12.0...v0.12.1"),
        release("v0.12.2", "draft", { draft: true }),
        release("v0.12.0", "## AI reads files"),
        release("v0.12.0-beta.1", "beta", { prerelease: true }),
        release("v0.11.1", "already seen"),
      ],
    };
  };
  const notes = await fetchReleaseNotes({ from: "0.11.1", to: "0.12.1", fetch, userAgent: "NotePane/0.12.1" });
  assert.deepEqual(notes, [
    { version: "0.12.1", notes: "## Fixes\n- One", url: "https://github.com/Extransload/NotePane/releases/tag/v0.12.1" },
    { version: "0.12.0", notes: "## AI reads files", url: "https://github.com/Extransload/NotePane/releases/tag/v0.12.0" },
  ]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0][1], "NotePane/0.12.1");
});

test("a long gap keeps the newest versions only, and an unreachable GitHub gives no notes", async () => {
  const many = Array.from({ length: 9 }, (_, index) => release(`v1.${index}.0`, `notes ${index}`));
  const notes = await fetchReleaseNotes({
    from: "0.9.0",
    to: "1.8.0",
    fetch: async () => ({ ok: true, json: async () => many }),
    userAgent: "NotePane",
  });
  assert.equal(notes.length, MAX_RELEASES);
  assert.equal(notes[0].version, "1.8.0");

  assert.deepEqual(await fetchReleaseNotes({ from: "1.0.0", to: "1.1.0", fetch: async () => ({ ok: false }), userAgent: "x" }), []);
  assert.deepEqual(await fetchReleaseNotes({ from: "1.0.0", to: "1.1.0", fetch: async () => { throw new Error("offline"); }, userAgent: "x" }), []);
});
