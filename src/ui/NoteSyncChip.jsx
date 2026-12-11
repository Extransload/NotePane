import { CloudCheck, CloudOff, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isSyncConnected } from "../model/sync.js";

// How long "Synced" stays after this note's sync ends.
const SYNCED_SHOWN_MS = 1600;

// What the open note's sync chip says: "syncing" while this note has edits not uploaded yet or a
// round is moving changes, "offline" while its edits wait for the network, else nothing.
export function getNoteSyncState(status, noteId) {
  if (!isSyncConnected(status)) {
    return null;
  }
  const pending = status.pendingNoteIds?.includes(noteId) ?? false;
  if (status.state === "offline") {
    return pending ? "offline" : null;
  }
  if (pending || (status.state === "syncing" && status.transferring)) {
    return "syncing";
  }
  return null;
}

/**
 * The open note's own sync state, at the bottom right of the editor (the header pill speaks for
 * every note): a turning arrow while it syncs, a check for a moment once done, and a cloud with a
 * line through it while its edits wait offline. Nothing shows while all is quiet.
 */
export function NoteSyncChip({ status, noteId }) {
  const state = getNoteSyncState(status, noteId);
  const [justSynced, setJustSynced] = useState(false);
  const previousRef = useRef(state);
  useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = state;
    if (previous === "syncing" && state === null) {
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
  const Icon = shown === "syncing" ? RefreshCw : shown === "offline" ? CloudOff : CloudCheck;
  const label = shown === "syncing" ? "Syncing" : shown === "offline" ? "Offline · saved here" : "Synced";
  return (
    <div className="note-sync-dock">
      <span className="note-sync-chip" data-state={shown} role="status" data-testid="note-sync-chip">
        <Icon size={12} aria-hidden="true" className={shown === "syncing" ? "sync-spin" : undefined} />
        {label}
      </span>
    </div>
  );
}
