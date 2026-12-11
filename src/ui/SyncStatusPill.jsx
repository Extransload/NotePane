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

// The states that need no words: the glyph says them, and the tooltip names them.
function getGlyphState(status) {
  switch (status.state) {
    case "synced":
      return "done";
    case "syncing":
      return (status.pendingCount ?? 0) > 0 ? "uploading" : "receiving";
    case "offline":
      return "offline";
    default:
      return null;
  }
}

/**
 * Sync's state in the tabs header (design 4장 2단계-5, 9장). All well, syncing and offline are a
 * glyph alone (src/ui/SyncGlyph.jsx: a green check disc, a turning ring around the cloud's moving
 * arrow, a struck-through cloud), named in the tooltip; states that ask the user for something
 * keep the engine's words ("1 note to check") and are orange. A click opens Settings > Sync, or
 * the confirmation itself while deletions wait for an answer. Nothing shows before sync is set
 * up. `compact` keeps only the icon, for a narrow sidebar.
 */
export function SyncStatusPill({ status, compact = false, onOpen }) {
  if (!isSyncPillVisible(status)) {
    return null;
  }
  const glyph = getGlyphState(status);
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
      data-tooltip={iconOnly ? status.label : "Sync settings"}
      aria-label={`Sync: ${status.label}`}
      onMouseDown={preventFocusLoss}
      onClick={() => onOpen(status)}
    >
      {glyph ? <SyncGlyph state={glyph} size={18} /> : <Icon size={13} aria-hidden="true" />}
      {!iconOnly && <span key={status.label} className="sync-status-label">{status.label}</span>}
    </button>
  );
}
