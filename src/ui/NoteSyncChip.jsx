import { useEffect, useRef, useState } from "react";
import { syncGlyphHoldMs, useSteadyValue } from "../hooks/useSteadyValue.js";
import { isSyncConnected } from "../model/sync.js";
import { SyncGlyph } from "./SyncGlyph.jsx";

// How long the check stays after this note's sync ends.
const SYNCED_SHOWN_MS = 1600;

// What the open note's sync icon shows: "uploading" while this note is going up right now,
// "receiving" while a round takes changes in, "offline" while its edits wait for the network,
// else nothing. Edits saved here and waiting for the typing to pause show nothing: they are safe
// on this device and go up in a few seconds.
export function getNoteSyncState(status, noteId) {
  if (!isSyncConnected(status)) {
    return null;
  }
  if (status.state === "offline") {
    return status.pendingNoteIds?.includes(noteId) ? "offline" : null;
  }
  if (status.state === "syncing" && status.uploadingNoteIds?.includes(noteId)) {
    return "uploading";
  }
  return status.state === "syncing" && status.transferring ? "receiving" : null;
}

const LABELS = {
  uploading: "Uploading this note",
  receiving: "Getting changes",
  done: "Synced",
  offline: "Offline: saved on this device",
};

/**
 * A sticky window's sync state at its bottom right; the sticky layout has no header pill, and the
 * tabs layout shows only the pill, so one state never shows twice. Drawn by
 * src/ui/SyncGlyph.jsx: a turning ring around the cloud while this note
 * uploads or changes come in, a green check disc for a moment once done, a struck-through cloud
 * while its edits wait offline. Its words are only the tooltip and the accessible name. Nothing
 * shows while all is quiet.
 */
export function NoteSyncChip({ status, noteId }) {
  const state = useSteadyValue(getNoteSyncState(status, noteId), syncGlyphHoldMs);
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

  const shown = state ?? (justSynced ? "done" : null);
  if (!shown) {
    return null;
  }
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
        <SyncGlyph state={shown} size={32} />
      </span>
    </div>
  );
}
