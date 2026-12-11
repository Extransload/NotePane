// Saves still in flight per note, across editor instances. A window that
// switches away from a note and back must not read the note from disk before
// the previous editor's last save (and its retries) has landed.
const pendingSaves = new Map();

export function trackPendingSave(noteId, promise) {
  const settled = promise.then(
    () => undefined,
    () => undefined,
  );
  pendingSaves.set(noteId, settled);
  void settled.then(() => {
    if (pendingSaves.get(noteId) === settled) {
      pendingSaves.delete(noteId);
    }
  });
  return promise;
}

export function hasPendingSave(noteId) {
  return pendingSaves.has(noteId);
}

export function waitForPendingSave(noteId) {
  return pendingSaves.get(noteId) ?? Promise.resolve();
}

// The open editors' own flush, per note: what usePendingSaveFlush runs to write edits still
// waiting on a debounce, a retry or an IME composition. The session list runs it before it
// shows another note in place of one sync removed, so that note's last edits are saved first.
const editorFlushes = new Map();

export function registerEditorFlush(noteId, flush) {
  editorFlushes.set(noteId, flush);
  return () => {
    if (editorFlushes.get(noteId) === flush) {
      editorFlushes.delete(noteId);
    }
  };
}

// Waits at most `timeoutMs`, as main waits for a window's flush: a save that keeps failing must
// not keep the window on a note that is gone.
export async function flushEditor(noteId, timeoutMs = 1500) {
  const flush = editorFlushes.get(noteId);
  let timer = null;
  await Promise.race([
    (async () => {
      if (flush) {
        await flush();
      }
      await waitForPendingSave(noteId);
    })(),
    new Promise((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]);
  clearTimeout(timer);
}
