import { useCallback, useEffect, useRef, useState } from "react";
import { electronApi } from "../constants.js";

/**
 * Notes another device changed while they were not the open one (design 5.3): the sidebar marks
 * their tabs, and opening one lights up what changed since this window last had it, then the mark
 * goes. For each such note the blocks it had before the first unseen change are kept, so several
 * changes in a row still show everything that is new. The open note takes changes in live
 * (src/hooks/useRemoteNoteContent.js) and is never marked.
 */
export function useSyncArrivals({ available, notes, noteId }) {
  const knownRef = useRef(new Map());
  const arrivalsRef = useRef(new Map());
  const noteIdRef = useRef(noteId);
  noteIdRef.current = noteId;
  const [unseen, setUnseen] = useState(() => new Set());

  // What each note held as this window last saw it.
  useEffect(() => {
    for (const item of notes) {
      knownRef.current.set(item.id, item.blocksJSON ?? null);
    }
  }, [notes]);

  useEffect(() => {
    if (!available) {
      return undefined;
    }
    return electronApi?.onNotesChanged?.((payload) => {
      const known = knownRef.current;
      if (payload?.reason === "sync") {
        const arrived = new Set([...(payload.noteIds ?? []), ...(payload.createdNoteIds ?? [])]);
        let added = false;
        for (const item of payload.notes ?? []) {
          if (!arrived.has(item.id) || item.id === noteIdRef.current || arrivalsRef.current.has(item.id)) {
            continue;
          }
          if ((known.get(item.id) ?? null) === (item.blocksJSON ?? null) && known.has(item.id)) {
            continue;
          }
          arrivalsRef.current.set(item.id, { before: known.get(item.id) ?? null });
          added = true;
        }
        for (const id of payload.removedNoteIds ?? []) {
          added = arrivalsRef.current.delete(id) || added;
        }
        if (added) {
          setUnseen(new Set(arrivalsRef.current.keys()));
        }
      }
      for (const item of payload?.notes ?? []) {
        known.set(item.id, item.blocksJSON ?? null);
      }
    });
  }, [available]);

  // The open note: what it held before the changes it has not shown yet, or null. Taking it
  // clears the mark.
  const take = useCallback((id) => {
    const arrival = arrivalsRef.current.get(id) ?? null;
    if (arrival) {
      arrivalsRef.current.delete(id);
      setUnseen(new Set(arrivalsRef.current.keys()));
    }
    return arrival;
  }, []);

  // The same, without clearing the mark (for reading during a render).
  const peek = useCallback((id) => arrivalsRef.current.get(id) ?? null, []);

  return { unseen, take, peek };
}
