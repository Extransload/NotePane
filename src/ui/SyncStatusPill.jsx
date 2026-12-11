import {
  AlertCircle,
  Clock,
  CloudCheck,
  CloudDownload,
  CloudOff,
  CloudUpload,
  Copy,
  Download,
  FolderX,
  HardDrive,
  KeyRound,
  LogIn,
} from "lucide-react";
import { preventFocusLoss } from "../editor/images.js";
import { getSyncPillTone, isSyncPillVisible } from "../model/sync.js";

const STATE_ICONS = {
  synced: CloudCheck,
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

// The states that need no words: the cloud says it, and the tooltip names it.
const ICON_ONLY_STATES = new Set(["synced", "syncing", "offline"]);

/**
 * The sync icon for a state: while syncing, a cloud with its arrow going up when this device has
 * edits to upload, or coming down when it is taking changes in.
 */
export function getSyncIcon(state, uploading) {
  if (state === "syncing") {
    return uploading ? CloudUpload : CloudDownload;
  }
  return STATE_ICONS[state] ?? CloudCheck;
}

/**
 * Sync's state in the tabs header (design 4장 2단계-5, 9장). All well, syncing and offline are a
 * cloud alone (checked, its arrow moving, or struck through), named in the tooltip; states that
 * ask the user for something keep the engine's words ("1 note to check") and are orange. A click
 * opens Settings > Sync, or the confirmation itself while deletions wait for an answer. Nothing
 * shows before sync is set up. `compact` keeps only the icon, for a narrow sidebar.
 */
export function SyncStatusPill({ status, compact = false, onOpen }) {
  if (!isSyncPillVisible(status)) {
    return null;
  }
  const uploading = (status.pendingCount ?? 0) > 0;
  const Icon = getSyncIcon(status.state, uploading);
  const iconOnly = compact || ICON_ONLY_STATES.has(status.state);
  return (
    <button
      type="button"
      className={`sync-status-pill has-tooltip${iconOnly ? " is-compact" : ""}`}
      data-testid="sync-status-pill"
      data-state={status.state}
      data-tone={getSyncPillTone(status)}
      data-tooltip={iconOnly ? status.label : "Sync settings"}
      aria-label={`Sync: ${status.label}`}
      onMouseDown={preventFocusLoss}
      onClick={() => onOpen(status)}
    >
      <Icon
        size={iconOnly ? 15 : 13}
        aria-hidden="true"
        className={status.state === "syncing" ? (uploading ? "sync-arrow-up" : "sync-arrow-down") : undefined}
      />
      {!iconOnly && <span key={status.label} className="sync-status-label">{status.label}</span>}
    </button>
  );
}
