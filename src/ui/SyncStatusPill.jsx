import {
  AlertCircle,
  Clock,
  CloudCheck,
  CloudOff,
  Copy,
  Download,
  FolderX,
  HardDrive,
  KeyRound,
  LogIn,
  RefreshCw,
} from "lucide-react";
import { preventFocusLoss } from "../editor/images.js";
import { getSyncPillTone, isSyncPillVisible } from "../model/sync.js";

const STATE_ICONS = {
  synced: CloudCheck,
  syncing: RefreshCw,
  offline: CloudOff,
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

/**
 * Sync's state in the tabs header (design 4장 2단계-5, 9장), in the engine's words: "Synced",
 * "1 note to check" and so on. States that ask the user for something are orange. A click opens
 * Settings > Sync, or the confirmation itself while deletions wait for an answer. Nothing shows
 * before sync is set up. `compact` keeps only the icon, for a narrow sidebar.
 */
export function SyncStatusPill({ status, compact = false, onOpen }) {
  if (!isSyncPillVisible(status)) {
    return null;
  }
  const Icon = STATE_ICONS[status.state] ?? CloudCheck;
  return (
    <button
      type="button"
      className={`sync-status-pill has-tooltip${compact ? " is-compact" : ""}`}
      data-testid="sync-status-pill"
      data-state={status.state}
      data-tone={getSyncPillTone(status)}
      data-tooltip={compact ? status.label : "Sync settings"}
      aria-label={`Sync: ${status.label}`}
      onMouseDown={preventFocusLoss}
      onClick={() => onOpen(status)}
    >
      <Icon size={13} aria-hidden="true" className={status.state === "syncing" ? "sync-spin" : undefined} />
      {!compact && <span key={status.label} className="sync-status-label">{status.label}</span>}
    </button>
  );
}
