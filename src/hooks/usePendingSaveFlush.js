import {
  electronApi,
} from "../constants.js";
import {
  registerEditorFlush,
} from "../model/pendingSaves.js";
import {
  useCallback,
  useEffect,
  useRef,
} from "react";

/**
 * Writes edits still waiting on a debounce or retry: the note content through
 * `saveNow`, and any queued appearance payloads. It runs when the editor
 * unmounts (switching notes), when the main process asks before destroying
 * the window or replacing the workspace, which skips the unmount, and when
 * sync removes the open note (`flushEditor` in src/model/pendingSaves.js,
 * before the session list shows another note). An IME composition still open
 * is committed first, so its text is saved too. The result tells main whether
 * every write landed. The session appearance refs hold Maps keyed by note id,
 * one timer and one payload per recoloured session tab.
 */
export function usePendingSaveFlush({
  appearanceTimerRef,
  editor,
  isEditorDirtyRef,
  noteId,
  pendingAppearanceRef,
  pendingSessionAppearanceRef,
  retrySaveNow,
  saveNow,
  saveRetryTimerRef,
  saveTimerRef,
  sessionAppearanceTimerRef,
}) {
  const saveNowRef = useRef(saveNow);
  const retrySaveNowRef = useRef(retrySaveNow);
  useEffect(() => {
    saveNowRef.current = saveNow;
    retrySaveNowRef.current = retrySaveNow;
  }, [retrySaveNow, saveNow]);

  const flushPendingSaves = useCallback(async () => {
    const view = editor?.prosemirrorView;
    if (view && !view.isDestroyed && view.composing) {
      // Leaving the editor commits the composition; its text reaches the document and the
      // change handler marks the note unsaved.
      view.dom.blur();
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    }
    const writes = [];
    const hasPendingContentSave = Boolean(
      saveTimerRef.current || saveRetryTimerRef.current || isEditorDirtyRef.current,
    );
    if (hasPendingContentSave) {
      retrySaveNowRef.current();
      writes.push(saveNowRef.current());
    }
    if (appearanceTimerRef.current) {
      window.clearTimeout(appearanceTimerRef.current);
      appearanceTimerRef.current = null;
    }
    for (const timer of sessionAppearanceTimerRef.current.values()) {
      window.clearTimeout(timer);
    }
    sessionAppearanceTimerRef.current.clear();
    if (pendingAppearanceRef.current) {
      writes.push(electronApi?.updateAppearance(pendingAppearanceRef.current));
      pendingAppearanceRef.current = null;
    }
    for (const payload of pendingSessionAppearanceRef.current.values()) {
      writes.push(electronApi?.updateAppearance(payload));
    }
    pendingSessionAppearanceRef.current.clear();
    const results = await Promise.allSettled(writes);
    return { ok: results.every((result) => result.status === "fulfilled") };
  }, [editor]);

  useEffect(() => electronApi?.onFlushRequested?.(flushPendingSaves), [flushPendingSaves]);

  useEffect(() => registerEditorFlush(noteId, flushPendingSaves), [flushPendingSaves, noteId]);

  // The editor remounts whenever the window switches notes. Flush whatever is
  // still waiting on a debounce or retry so the switch never drops edits.
  useEffect(() => {
    return () => {
      void flushPendingSaves();
    };
  }, [flushPendingSaves]);
}
