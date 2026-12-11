import { useCallback, useEffect, useRef, useState } from "react";
import { electronApi } from "../constants.js";
import { normalizeLayoutMode } from "../model/preferences.js";
import { getNoteDisplayTitle } from "../model/notes.js";
import { useTimedToast } from "./useTimedToast.js";

const TRASHED_NOTICE_MS = 8000;

/**
 * The open note removed by another device (design 6.2 "열린 노트가 지워졌을 때"). In the tabs
 * layout the session list has already moved on to the next note, and a toast says why: Undo takes
 * a note moved to Trash out again, Keep a copy brings back a note deleted for good (it waits under
 * "Deleted on other devices" meanwhile). A sticky window keeps its note and shows `overlay`
 * instead, with the same way back or Close. Only `notes:changed` from sync counts, so this
 * device's own deletions keep their own toast.
 */
export function useSyncRemovalNotice({ available, layoutMode, note, onRestoreTrashedNote }) {
  const { hide, show, timer, toast } = useTimedToast();
  const [overlay, setOverlay] = useState(null);
  const noteRef = useRef(note);
  noteRef.current = note;
  const layoutModeRef = useRef(layoutMode);
  layoutModeRef.current = layoutMode;
  const restoreRef = useRef(onRestoreTrashedNote);
  restoreRef.current = onRestoreTrashedNote;

  const bringBack = useCallback(async ({ kind, noteId }) => {
    hide();
    setOverlay(null);
    if (kind === "deleted") {
      await electronApi?.sync?.restoreDeleted(noteId);
      return;
    }
    await restoreRef.current?.(noteId);
  }, [hide]);

  useEffect(() => {
    if (!available) {
      return undefined;
    }
    return electronApi?.onNotesChanged?.((payload) => {
      const openNote = noteRef.current;
      if (payload?.reason !== "sync" || !openNote) {
        return;
      }
      const deleted = payload.removedNoteIds?.includes(openNote.id);
      const trashed = !deleted && !openNote.trashedAt &&
        payload.trash?.some((trashedNote) => trashedNote.id === openNote.id);
      if (!deleted && !trashed) {
        if (payload.notes?.some((item) => item.id === openNote.id)) {
          setOverlay((current) => (current?.noteId === openNote.id ? null : current));
        }
        return;
      }
      const notice = { kind: deleted ? "deleted" : "trashed", noteId: openNote.id, title: getNoteDisplayTitle(openNote) };
      if (normalizeLayoutMode(layoutModeRef.current) === "sticky") {
        setOverlay(notice);
        return;
      }
      show({
        message: deleted
          ? `“${notice.title}” was deleted on another device.`
          : `“${notice.title}” was moved to Trash on another device.`,
        tone: "info",
        action: {
          label: deleted ? "Keep a copy" : "Undo",
          onClick: () => void bringBack(notice),
        },
      }, deleted ? 0 : TRASHED_NOTICE_MS);
    });
  }, [available, bringBack, show]);

  return {
    toast,
    timer,
    overlay,
    bringBack: () => overlay && bringBack(overlay),
    closeWindow: () => void electronApi?.closeCurrentWindow?.(),
  };
}
