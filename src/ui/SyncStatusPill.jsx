import {
  AlertCircle,
  Clock,
  CloudOff,
  Copy,
  Download,
  FolderX,
  HardDrive,
  KeyRound,
  LogIn,
} from "lucide-react";
import { preventFocusLoss } from "../editor/images.js";
import { syncGlyphHoldMs, useSteadyValue } from "../hooks/useSteadyValue.js";
import { getSyncPillTone, isSyncPillVisible } from "../model/sync.js";
import { SyncGlyph } from "./SyncGlyph.jsx";

const STATE_ICONS = {
  "turned-off": CloudOff,
  "to-check": Copy,
  "waiting-to-merge": Clock,
  "deletions-to-confirm": FolderX,
  "cant-read": AlertCircle,
  "sign-in-again": LogIn,
  "new-code": KeyRound,
  "save-code": KeyRound,
  "needs-code": KeyRound,
  "drive-full": HardDrive,
  "update-to-sync": Download,
  "data-missing": AlertCircle,
};

// The states that need no words: the glyph says them, and the tooltip names them. Edits waiting
// for the typing to pause are "pending", a quiet grey cloud, until they really go up.
function getGlyphState(status) {
  switch (status?.state) {
    case "synced":
      return "done";
    case "syncing":
      if (status.uploadingNoteIds?.length) {
        return "uploading";
      }
      if (status.transferring) {
        return "receiving";
      }
      return "pending";
    case "offline":
      return "offline";
    default:
      return null;
  }
}

const GLYPH_LABELS = {
  done: "Synced",
  pending: "Saved here, uploading shortly",
  uploading: "Uploading…",
  receiving: "Getting changes…",
  offline: "Offline",
};

/**
 * The header glyph's state, held steady (`syncGlyphHoldMs`) so a save does not blink it busy and
 * back, or null while the state needs words. Called in `App`, above the header: the header
 * remounts with every note switch (StickyEditor is keyed by the note id), and a hold kept there
 * would start over each time, showing the note switch's own short save as busy, then done.
 */
export function useSyncPillGlyph(status) {
  const rawGlyph = getGlyphState(status);
  const steadyGlyph = useSteadyValue(rawGlyph, syncGlyphHoldMs);
  return rawGlyph === null ? null : steadyGlyph ?? rawGlyph;
}

/**
 * Sync's state in the tabs header (design 4장 2단계-5, 9장). All well, syncing and offline are a
 * glyph alone (src/ui/SyncGlyph.jsx, `glyph` from `useSyncPillGlyph`), named in the tooltip;
 * states that ask the user for something keep the engine's words ("1 note to check") and are
 * orange, at once. A click opens Settings > Sync, or the confirmation itself while deletions wait
 * for an answer. Nothing shows before sync is set up. `compact` keeps only the icon, for a
 * narrow sidebar.
 */
export function SyncStatusPill({ status, glyph, compact = false, onOpen }) {
  if (!isSyncPillVisible(status)) {
    return null;
  }
  const label = glyph ? GLYPH_LABELS[glyph] : status.label;
  const Icon = STATE_ICONS[status.state] ?? AlertCircle;
  const iconOnly = compact || glyph !== null;
  return (
    <button
      type="button"
      className={`sync-status-pill has-tooltip${iconOnly ? " is-compact" : ""}`}
      data-testid="sync-status-pill"
      data-state={status.state}
      data-glyph={glyph ?? undefined}
      data-tone={getSyncPillTone(status)}
      data-tooltip={iconOnly ? label : "Sync settings"}
      aria-label={`Sync: ${label}`}
      onMouseDown={preventFocusLoss}
      onClick={() => onOpen(status)}
    >
      {glyph ? <SyncGlyph state={glyph} size={24} /> : <Icon size={13} aria-hidden="true" />}
      {!iconOnly && <span key={label} className="sync-status-label">{label}</span>}
    </button>
  );
}
