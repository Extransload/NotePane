import { CloudCheck, CloudDownload, CloudOff, CloudUpload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isSyncConnected } from "../model/sync.js";

// How long the check stays after this note's sync ends.
const SYNCED_SHOWN_MS = 1600;

// What the open note's sync icon shows: "uploading" while this note has edits not uploaded yet,
// "receiving" while a round takes changes in, "offline" while its edits wait for the network,
// else nothing.
export function getNoteSyncState(status, noteId) {
  if (!isSyncConnected(status)) {
    return null;
  }
  const pending = status.pendingNoteIds?.includes(noteId) ?? false;
  if (status.state === "offline") {
    return pending ? "offline" : null;
  }
  if (pending) {
    return "uploading";
  }
  return status.state === "syncing" && status.transferring ? "receiving" : null;
}

const ICONS = {
  uploading: CloudUpload,
  receiving: CloudDownload,
  synced: CloudCheck,
  offline: CloudOff,
};

const LABELS = {
  uploading: "Uploading this note",
  receiving: "Getting changes",
  synced: "Synced",
  offline: "Offline: saved on this device",
};

/**
 * The open note's own sync state, an icon at the bottom right of the window (the header pill
 * speaks for every note): a cloud with its arrow going up while this note uploads or coming down
 * while changes come in, checked for a moment once done, struck through while its edits wait
 * offline. Its words are only the tooltip and the accessible name. Nothing shows while all is
 * quiet.
 */
export function NoteSyncChip({ status, noteId }) {
  const state = getNoteSyncState(status, noteId);
  const [justSynced, setJustSynced] = useState(false);
  const previousRef = useRef(state);
  useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = state;
    if ((previous === "uploading" || previous === "receiving") && state === null) {
      setJustSynced(true);
      const timer = window.setTimeout(() => setJustSynced(false), SYNCED_SHOWN_MS);
      return () => window.clearTimeout(timer);
    }
    if (state !== null) {
      setJustSynced(false);
    }
    return undefined;
  }, [state]);

  const shown = state ?? (justSynced ? "synced" : null);
  if (!shown) {
    return null;
  }
  const Icon = ICONS[shown];
  const motion = shown === "uploading" ? "sync-arrow-up" : shown === "receiving" ? "sync-arrow-down" : undefined;
  return (
    <div className="note-sync-dock">
      <span
        className="note-sync-chip"
        data-state={shown}
        role="status"
        aria-label={LABELS[shown]}
        title={LABELS[shown]}
        data-testid="note-sync-chip"
      >
        <Icon size={15} aria-hidden="true" className={motion} />
      </span>
    </div>
  );
}
