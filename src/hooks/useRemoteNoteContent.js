import { useCallback, useEffect, useMemo, useRef } from "react";
import { electronApi } from "../constants.js";
import {
  applyRemotePlan,
  isRemotePlanEmpty,
  isRemoteVersionShown,
  planRemoteBlocks,
  replaceWithRemoteBlocks,
} from "../editor/remoteBlocks.js";
import { highlightRemoteBlocks } from "../editor/remoteHighlight.js";
import { getNoteDisplayTitle, isTitleManuallyEdited, parseBlocksJSON } from "../model/notes.js";

// How often a change waiting for a composition, a block drag or a cell range to end looks again.
const DEFERRED_RETRY_MS = 120;

/**
 * The open editor's side of sync (design 5.3). The editor keeps the version it last fully shows
 * (its base: main's `bodyHash` and the blocks); every save sends that `baseBodyHash`, so main can
 * tell a save made from an older version and merge it instead of overwriting. What comes back
 * from such a merge, or a version another device sent while nothing here waits to be saved, is
 * applied as a difference (src/editor/remoteBlocks.js): only the blocks that changed, out of the
 * undo history, without a save of its own. A block the user changed meanwhile is left as it is
 * and the base stays, so the next save merges it again in main (5.3-4). While an IME composition,
 * a block drag or a table cell range is under way, the change waits for it to end (5.3-8).
 *
 * `saveNowRef` holds the editor's save (useNotePersistence comes after this hook); a save with
 * `{ force: true }` writes even when the blocks are unchanged, to refresh the Markdown copy main
 * could not make for a merged version (`markdownStale`).
 */
export function useRemoteNoteContent({
  editor,
  note,
  initialBlocks,
  isEditorDirtyRef,
  lastSavedBlocksRef,
  saveNowRef,
}) {
  // The base blocks as the editor holds them (BlockNote fills in default props the stored JSON
  // may leave out), so a block nobody touched compares equal to the base.
  const baseRef = useRef(null);
  if (baseRef.current === null) {
    baseRef.current = { bodyHash: note.bodyHash ?? null, blocks: initialBlocks ? editor.document : [] };
  }
  const applyingRef = useRef(false);
  const pendingRef = useRef(null);
  const retryTimerRef = useRef(null);
  const noteRef = useRef(note);
  noteRef.current = note;

  const shouldDefer = useCallback(() => {
    const view = editor.prosemirrorView;
    if (!view || view.isDestroyed) {
      return true;
    }
    if (view.composing || view.dragging) {
      return true;
    }
    return Boolean(view.state.selection?.$anchorCell);
  }, [editor]);

  const run = useCallback((job) => {
    const current = editor.document;
    const currentJSON = JSON.stringify(current);
    // Nothing typed since: for a merged save, the editor still shows what it sent; for another
    // device's version, nothing waits to be saved.
    const wasSaved = job.sentJSON !== undefined
      ? currentJSON === job.sentJSON
      : !isEditorDirtyRef.current;
    // With nothing unsaved here, every difference from the editor is the other side's: take the
    // change from what the editor shows, not from the stored base, which may be written
    // differently (key order, props filled in) and would read as an edit of this device.
    const from = job.sentJSON === undefined && wasSaved ? current : job.from;
    let complete = true;
    let redraw = false;
    applyingRef.current = true;
    try {
      try {
        const plan = planRemoteBlocks({ from, to: job.to, current });
        if (!isRemotePlanEmpty(plan)) {
          applyRemotePlan(editor, plan);
          highlightRemoteBlocks(editor, [...plan.replacements, ...plan.placements].map(({ id }) => id));
        }
        // The base may only move to `to` when the editor really shows it (where the user left
        // it alone); a step that went wrong would otherwise save old content as new.
        const shown = isRemoteVersionShown({ from, to: job.to, before: current, after: editor.document });
        complete = plan.complete && shown;
        redraw = !shown && wasSaved;
      } catch (error) {
        console.error(error);
        redraw = true;
      }
      if (redraw) {
        // Applying went wrong and nothing here waits to be saved: show the new version whole
        // and keep what the editor showed as a "Before sync" version (design 5.3-9).
        replaceWithRemoteBlocks(editor, job.to);
        complete = true;
        const openNote = noteRef.current;
        void electronApi?.createNoteVersion?.({
          noteId: openNote.id,
          title: getNoteDisplayTitle(openNote, current),
          titleManuallyEdited: isTitleManuallyEdited(openNote),
          blocksJSON: currentJSON,
          markdown: "",
          source: "before-sync",
        });
      }
    } finally {
      applyingRef.current = false;
    }

    if (!complete) {
      // Something both sides changed stays as the user has it; saving from the old base lets
      // main merge it (and keep a version note if it can't).
      isEditorDirtyRef.current = true;
      void saveNowRef.current?.();
      return;
    }
    baseRef.current = { bodyHash: job.bodyHash, blocks: job.to };
    if (wasSaved) {
      lastSavedBlocksRef.current = JSON.stringify(editor.document);
      isEditorDirtyRef.current = false;
      if (job.markdownStale) {
        void saveNowRef.current?.({ force: true });
      }
    } else {
      isEditorDirtyRef.current = true;
      void saveNowRef.current?.();
    }
  }, [editor, isEditorDirtyRef, lastSavedBlocksRef, saveNowRef]);

  const flushPending = useCallback(() => {
    window.clearTimeout(retryTimerRef.current);
    retryTimerRef.current = null;
    const job = pendingRef.current;
    if (!job) {
      return;
    }
    if (shouldDefer()) {
      retryTimerRef.current = window.setTimeout(flushPending, DEFERRED_RETRY_MS);
      return;
    }
    pendingRef.current = null;
    run(job);
  }, [run, shouldDefer]);

  const schedule = useCallback((job) => {
    pendingRef.current = job;
    flushPending();
  }, [flushPending]);

  // A composition's end is the usual moment a waiting change can go in.
  useEffect(() => {
    const view = editor.prosemirrorView;
    const dom = view?.dom;
    if (!dom) {
      return undefined;
    }
    const retrySoon = () => {
      if (pendingRef.current) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = window.setTimeout(flushPending, 0);
      }
    };
    dom.addEventListener("compositionend", retrySoon);
    dom.addEventListener("dragend", retrySoon);
    return () => {
      dom.removeEventListener("compositionend", retrySoon);
      dom.removeEventListener("dragend", retrySoon);
      window.clearTimeout(retryTimerRef.current);
    };
  }, [editor, flushPending]);

  // Another device's version reached this note (`notes:changed` with reason "sync" gives the
  // note a new bodyHash). Unsaved edits go to main first, which merges them with it; otherwise
  // the difference is applied here.
  const bodyHash = note.bodyHash ?? null;
  useEffect(() => {
    if (!bodyHash || bodyHash === baseRef.current.bodyHash || bodyHash === pendingRef.current?.bodyHash ||
      !electronApi?.getNote) {
      return undefined;
    }
    if (isEditorDirtyRef.current) {
      void saveNowRef.current?.();
      return undefined;
    }
    let active = true;
    void electronApi.getNote(note.id).then((freshNote) => {
      if (!active || !freshNote?.bodyHash || freshNote.bodyHash === baseRef.current.bodyHash) {
        return;
      }
      if (isEditorDirtyRef.current) {
        void saveNowRef.current?.();
        return;
      }
      schedule({
        from: baseRef.current.blocks,
        to: parseBlocksJSON(freshNote.blocksJSON) ?? [],
        bodyHash: freshNote.bodyHash,
        markdownStale: Boolean(freshNote.markdownStale),
      });
    });
    return () => {
      active = false;
    };
  }, [bodyHash, isEditorDirtyRef, note.id, saveNowRef, schedule]);

  // A merged version main wrote on first showing this note still needs its Markdown copy.
  useEffect(() => {
    if (note.markdownStale && electronApi?.saveContent) {
      void saveNowRef.current?.({ force: true });
    }
    // Once per note: the editor remounts for another note.
  }, []);

  return useMemo(() => ({
    isApplying: () => applyingRef.current,
    getBaseBodyHash: () => baseRef.current.bodyHash ?? undefined,
    // A save main took as it was: the editor now fully shows that version.
    adoptSaved: (savedNote, sentBlocks) => {
      if (savedNote?.bodyHash) {
        baseRef.current = { bodyHash: savedNote.bodyHash, blocks: sentBlocks };
      }
    },
    // A save main merged with a newer version: apply "what was sent -> the merge" (5.3-3).
    applyMergedSave: (mergedNote, sentBlocks, sentJSON) => {
      schedule({
        from: sentBlocks,
        to: parseBlocksJSON(mergedNote.blocksJSON) ?? [],
        bodyHash: mergedNote.bodyHash ?? null,
        markdownStale: Boolean(mergedNote.markdownStale),
        sentJSON,
      });
    },
    // Content the editor was given whole (a restored version, a template).
    adoptShown: (shownNote) => {
      pendingRef.current = null;
      baseRef.current = {
        bodyHash: shownNote?.bodyHash ?? baseRef.current.bodyHash,
        blocks: parseBlocksJSON(shownNote?.blocksJSON) ?? editor.document,
      };
    },
  }), [editor, schedule]);
}
