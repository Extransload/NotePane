import {
  collectBlocks,
} from "../editor/blocks.js";
import {
  formatRelativeEditTime,
  getBlockPreviewLine,
  parseBlocksJSON,
} from "./notes.js";

// What the renderer reads from the sync engine's status (electron/sync/syncEngine.cjs, design
// 9장): which states mean sync is set up, which ask the user for something, and the words each
// one shows outside the header pill, whose label the engine gives.

// States before or outside a connection: the Sync page offers Connect.
const DISCONNECTED_STATES = new Set(["unavailable", "off", "signing-in", "turned-off"]);

// States the header pill draws in the version-note orange: the user has something to choose or
// do. Never red: nothing is wrong with the notes (design 5.4).
const ATTENTION_STATES = new Set([
  "save-code",
  "needs-code",
  "to-check",
  "deletions-to-confirm",
  "cant-read",
  "sign-in-again",
  "new-code",
  "drive-full",
  "update-to-sync",
  "data-missing",
]);

export function isSyncConnected(status) {
  return Boolean(status?.state) && !DISCONNECTED_STATES.has(status.state);
}

// The pill shows once sync is set up, and for "Sync is off" after another device turned it off.
export function isSyncPillVisible(status) {
  if (!status?.state || !status.label) {
    return false;
  }
  return status.state !== "unavailable" && status.state !== "off" && status.state !== "signing-in";
}

export function getSyncPillTone(status) {
  return ATTENTION_STATES.has(status?.state) ? "attention" : "quiet";
}

export function countLabel(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

// The status card's headline on Settings > Sync.
export function getSyncHeadline(status, now = Date.now()) {
  const notesToCheck = status?.notesToCheck ?? [];
  switch (status?.state) {
    case "synced": {
      const when = formatRelativeEditTime(status.lastSyncedAt, now);
      return when ? `Synced ${when}` : "Synced";
    }
    case "syncing":
      return "Syncing…";
    case "offline":
      return "Offline";
    case "to-check":
      if (notesToCheck.length === 1) {
        const versionCount = notesToCheck[0].versions?.length ?? 2;
        return versionCount === 2
          ? "1 note has two versions"
          : `1 note has ${versionCount} versions`;
      }
      return `${countLabel(notesToCheck.length, "note")} to check`;
    case "waiting-to-merge":
      return `${countLabel(status.waitingCount ?? 1, "note")} waiting to merge`;
    case "deletions-to-confirm": {
      const count = status.pendingDeletions?.notes?.length ?? 0;
      return `${countLabel(count, "deletion")} to confirm`;
    }
    case "cant-read":
      return `${countLabel(status.unreadableCount ?? 1, "file")} can't be read`;
    case "sign-in-again":
      return "Sign in again";
    case "new-code":
      return "Enter new recovery code";
    case "drive-full":
      return "Google Drive is full";
    case "update-to-sync":
      return "Update to sync";
    case "data-missing":
      return "Sync data is missing";
    case "save-code":
      return "Save your recovery code";
    case "needs-code":
      return "Enter your recovery code";
    default:
      return status?.label ?? "";
  }
}

// What the device row under "Devices" says: this device its state, the others when they last
// synced.
export function describeDevice(device, status, now = Date.now()) {
  if (device.isThisDevice) {
    return status?.state === "synced" || status?.state === "syncing" ? "Syncing" : status?.label ?? "";
  }
  const when = formatRelativeEditTime(device.lastSyncedAt, now);
  return when ? `Last synced ${when}` : "Not synced yet";
}

// "This Mac", "This PC" or "This device", from the bridge's `platform`.
export function getThisDeviceLabel(platform) {
  if (platform === "darwin") {
    return "This Mac";
  }
  if (platform === "win32") {
    return "This PC";
  }
  return "This device";
}

export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) {
    return "";
  }
  if (value < 1024 * 1024) {
    return `${Math.max(1, Math.round(value / 1024))} KB`;
  }
  if (value < 1024 * 1024 * 1024) {
    return `${Math.round(value / (1024 * 1024))} MB`;
  }
  return `${(value / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

// The days a note deleted on another device still waits under Trash, counted up from today.
export function daysLeft(expiresAt, now = Date.now()) {
  const value = Number(expiresAt);
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.ceil((value - now) / (24 * 60 * 60 * 1000)));
}

// The note to check that the note `noteId` belongs to, as the original or as one of its version
// notes (design 5.4), or null.
export function findNoteToCheck(status, noteId) {
  if (!noteId) {
    return null;
  }
  return (status?.notesToCheck ?? []).find((entry) =>
    entry.noteId === noteId || entry.versions?.some((version) => version.noteId === noteId),
  ) ?? null;
}

// The device name the sidebar shows beside a version note. The note's `versionOf.device` is a
// device ID (so every device builds the same version note); the status names it.
export function getVersionNoteDeviceName(status, note) {
  const deviceId = note?.versionOf?.device;
  if (!deviceId) {
    return "";
  }
  return status?.deviceNames?.[deviceId] ?? getVersionNoteDevices(status).get(note.id) ?? "";
}

// Version note id -> the device name the sidebar shows beside it.
export function getVersionNoteDevices(status) {
  const devices = new Map();
  for (const entry of status?.notesToCheck ?? []) {
    for (const version of entry.versions ?? []) {
      if (version.noteId !== entry.noteId) {
        devices.set(version.noteId, version.device);
      }
    }
  }
  return devices;
}

// The editor banner of a note with versions (design 5.4 table): the other devices are every
// version's device but the one this note's own version came from.
export function getVersionBannerText(entry, noteId) {
  const versions = entry?.versions ?? [];
  const own = versions.find((version) => version.noteId === noteId);
  const others = [...new Set(
    versions
      .filter((version) => version !== own && version.device !== own?.device)
      .map((version) => version.device),
  )];
  if (versions.length <= 2) {
    return `Also edited on ${others[0] ?? "another device"}. Both versions are kept.`;
  }
  return `Also edited on ${countLabel(others.length, "other device")}. All ${versions.length} versions are kept.`;
}

// Who wrote which version, for Settings > Sync: "TODO List was edited on Mac mini and MacBook
// Air at the same time."
export function describeVersionDevices(entry) {
  const devices = [...new Set((entry?.versions ?? []).map((version) => version.device))];
  if (devices.length <= 1) {
    return "on two devices";
  }
  if (devices.length === 2) {
    return `on ${devices[0]} and on ${devices[1]}`;
  }
  return `on ${devices.slice(0, -1).join(", ")} and ${devices.at(-1)}`;
}

// One line of plain text per block, nested blocks included, for the compare dialog. A divider
// is a rule.
export function getCompareLines(blocksJSON) {
  const blocks = parseBlocksJSON(blocksJSON);
  if (!Array.isArray(blocks)) {
    return [];
  }
  const lines = [];
  collectBlocks(blocks, (block) => {
    if (block?.type === "divider") {
      lines.push({ rule: true, text: "" });
      return;
    }
    const text = getBlockPreviewLine(block);
    if (text) {
      lines.push({ rule: false, text });
    }
  });
  return lines;
}

// Marks the lines of `lines` that the longest common run of lines with `reference` leaves out,
// so the dialog colours what differs from the other version.
export function markChangedLines(lines, reference) {
  const left = lines.map((line) => (line.rule ? "\u0000rule" : line.text));
  const right = reference.map((line) => (line.rule ? "\u0000rule" : line.text));
  const table = Array.from({ length: left.length + 1 }, () => new Array(right.length + 1).fill(0));
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      table[i][j] = left[i] === right[j]
        ? table[i + 1][j + 1] + 1
        : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const changed = new Array(left.length).fill(true);
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      changed[i] = false;
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return lines.map((line, index) => ({ ...line, changed: !line.rule && changed[index] }));
}

// A recovery code as the user types it: the engine ignores case, spaces and hyphens
// (`normalizeRecoveryCode`), so the field only checks there are 24 letters and digits.
export function isRecoveryCodeComplete(text) {
  return String(text ?? "").replace(/[\s-]/g, "").length === 24;
}
