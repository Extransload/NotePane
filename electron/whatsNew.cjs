// What's new after an update: the first launch of a newer version shows the release notes of the
// versions since the one this device last ran (src/ui/WhatsNewCard.jsx). The last version run is
// this device's own, in local/last-version.json, and is never synced.
const fs = require("node:fs");
const { writeFileAtomic } = require("./atomicWrite.cjs");
const { compareVersions } = require("./appUpdates.cjs");

const RELEASES_API_URL = "https://api.github.com/repos/Extransload/NotePane/releases?per_page=30";
// Notes of at most this many versions, newest first, after a long gap between updates.
const MAX_RELEASES = 5;

/**
 * Records `version` as the one this device runs and answers { from, to } when it is newer than
 * the one recorded before, or null: on the first run ever (nothing recorded), on the same
 * version, and after going back to an older one.
 */
function takeVersionChange({ filePath, version }) {
  let last = null;
  try {
    const recorded = JSON.parse(fs.readFileSync(filePath, "utf8"))?.version;
    last = typeof recorded === "string" && recorded ? recorded : null;
  } catch {
    // Missing or unreadable: as on a first run.
  }
  if (last !== version) {
    try {
      writeFileAtomic(filePath, `${JSON.stringify({ version }, null, 2)}\n`);
    } catch (error) {
      console.error("[NotePane] Could not record the version:", error);
    }
  }
  return last && compareVersions(version, last) > 0 ? { from: last, to: version } : null;
}

// GitHub's own line under generated notes, which links a comparison nobody reading here needs.
const FULL_CHANGELOG = /^\s*\*\*Full Changelog\*\*:.*$/gim;

/**
 * The published releases after `from` up to `to`, newest first: [{ version, notes (Markdown),
 * url }]. Empty when GitHub cannot be reached or answers otherwise, so the card falls back to a
 * link to the releases page.
 */
async function fetchReleaseNotes({ from, to, fetch, userAgent }) {
  try {
    const response = await fetch(RELEASES_API_URL, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": userAgent },
    });
    if (!response.ok) {
      return [];
    }
    const releases = await response.json();
    return (Array.isArray(releases) ? releases : [])
      .filter((release) => release && !release.draft && !release.prerelease && typeof release.tag_name === "string")
      .map((release) => ({
        version: release.tag_name.replace(/^v/i, ""),
        notes: String(release.body ?? "").replace(FULL_CHANGELOG, "").trim(),
        url: typeof release.html_url === "string" ? release.html_url : null,
      }))
      .filter((release) => compareVersions(release.version, from) > 0 && compareVersions(release.version, to) <= 0)
      .sort((left, right) => compareVersions(right.version, left.version))
      .slice(0, MAX_RELEASES);
  } catch {
    return [];
  }
}

module.exports = {
  MAX_RELEASES,
  RELEASES_API_URL,
  fetchReleaseNotes,
  takeVersionChange,
};
