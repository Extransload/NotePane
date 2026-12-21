import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  DEFAULT_EDITOR_FONT_FAMILY,
  DEFAULT_LAYOUT_MODE,
  DEFAULT_THEME,
  DEFAULT_TITLE,
  TRASH_UNDO_TOAST_TIMEOUT_MS,
  STICKY_PASTEL_PALETTE,
  electronApi,
} from "../constants.js";
import {
  NOTE_PANE_TEMPLATE_BLOCKS_JSON,
} from "../editor/schema.jsx";
import {
  createTemplateSessionNote,
  mergeNotes,
  mergeTrashedNotes,
  normalizeTitle,
  reorderNotesByIds,
} from "../model/notes.js";
import { normalizeFolderName } from "../model/folders.js";
import { normalizeTags } from "../model/tags.js";
import { flushEditor, hasPendingSave, waitForPendingSave } from "../model/pendingSaves.js";
import { useTimedToast } from "./useTimedToast.js";
import {
  normalizeAppTheme,
  normalizeEditorPreferences,
  normalizeLayoutMode,
} from "../model/preferences.js";
import {
  getNextCycledTabColor,
  normalizeLook,
} from "../model/look.js";

// With Preferences > Tabs > New tab colour set to Cycle, a new session takes the next pastel, so
// a run of new tabs tells apart at a glance. The desktop app saves the colour into the note.
async function colorNewSession(note, notes, editorPreferences) {
  if (normalizeLook(editorPreferences?.look).tabs.newTabColor !== "cycle") {
    return note;
  }
  const theme = {
    ...note.theme,
    tabTextColor: getNextCycledTabColor(notes, STICKY_PASTEL_PALETTE),
  };
  if (!electronApi) {
    return { ...note, theme };
  }
  const colored = await electronApi.updateAppearance({
    noteId: note.id,
    title: note.title,
    titleManuallyEdited: note.titleManuallyEdited,
    theme,
  });
  return colored ?? { ...note, theme };
}

/**
 * The window's session list: the open note, every session and the trash, their
 * create, select, reorder, trash, restore and purge commands, the folders that
 * group the sessions with their create, rename, collapse, delete and move
 * commands, a note's folder and tags (each with the browser preview's in-memory
 * equivalent), and the undo toast shown after a session moves to Trash. The
 * startup load also hands the stored app theme, layout mode and editor
 * preferences to the setters App owns.
 */
export function useSessionList({
  editorPreferences,
  layoutMode,
  setAppTheme,
  setEditorPreferences,
  setLayoutMode,
}) {
  const [note, setNote] = useState(null);
  const [notes, setNotes] = useState([]);
  const [trashedNotes, setTrashedNotes] = useState([]);
  const [folders, setFolders] = useState([]);
  const {
    hide: hideSessionUndoToast,
    show: showSessionUndoToast,
    timer: sessionUndoToastTimer,
    toast: sessionUndoToast,
  } = useTimedToast();

  const showSessionMovedToTrashToast = useCallback(({ noteId, title, source = "trash" }) => {
    showSessionUndoToast(
      {
        noteId,
        title: normalizeTitle(title),
        source,
      },
      TRASH_UNDO_TOAST_TIMEOUT_MS,
    );
  }, [showSessionUndoToast]);

  useEffect(() => {
    let cancelled = false;

    async function loadNote() {
      const noteId = new URLSearchParams(window.location.search).get("noteId");

      if (!electronApi) {
        const previewNote = {
          id: noteId || "browser-preview",
          title: DEFAULT_TITLE,
          titleManuallyEdited: false,
          blocksJSON: null,
          markdown: "",
          theme: DEFAULT_THEME,
          seedDemoContent: new URLSearchParams(window.location.search)
            .get("template") === "1",
          editorFontFamily: DEFAULT_EDITOR_FONT_FAMILY,
	          trashedAt: null,
	          sortOrder: notes.length + 1,
	          createdAt: Date.now(),
	          updatedAt: Date.now(),
	        };
        setNotes([previewNote]);
        setTrashedNotes([]);
        setNote(previewNote);
        setLayoutMode(DEFAULT_LAYOUT_MODE);
        return;
      }

      const resolvedNoteId = noteId || await electronApi.getCurrentNoteId();
      const [
        loadedNotes,
        loadedAppTheme,
        loadedLayoutMode,
        loadedEditorPreferences,
        loadedTrashedNotes,
        loadedFolders,
      ] = await Promise.all([
        electronApi.listNotes(),
        electronApi.getAppTheme?.(),
        electronApi.getLayoutMode?.(),
        electronApi.getEditorPreferences?.(),
        electronApi.listTrash?.(),
        electronApi.listFolders?.(),
      ]);
      const loadedNote = resolvedNoteId
        ? await electronApi.getNote(resolvedNoteId)
        : null;

      if (!cancelled) {
        setAppTheme(normalizeAppTheme(loadedAppTheme));
        setLayoutMode(normalizeLayoutMode(loadedLayoutMode));
        setEditorPreferences(normalizeEditorPreferences(loadedEditorPreferences));
        const fallbackNote =
          loadedNote ??
          loadedNotes[0] ?? {
            id: "missing-note",
            title: DEFAULT_TITLE,
            titleManuallyEdited: false,
            blocksJSON: null,
            markdown: "",
            theme: DEFAULT_THEME,
            seedDemoContent: false,
            editorFontFamily: DEFAULT_EDITOR_FONT_FAMILY,
            trashedAt: null,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
        setNotes(mergeNotes(loadedNotes, fallbackNote));
        setTrashedNotes(Array.isArray(loadedTrashedNotes) ? loadedTrashedNotes : []);
        setFolders(Array.isArray(loadedFolders) ? loadedFolders : []);
        setNote(fallbackNote);
      }
    }

    loadNote();

    return () => {
      cancelled = true;
    };
  }, []);

  const noteRef = useRef(note);
  useEffect(() => {
    noteRef.current = note;
  }, [note]);
  const layoutModeRef = useRef(layoutMode);
  layoutModeRef.current = layoutMode;

  // Showing a note whose previous editor is still writing would load the
  // pre-save content from disk and then save it back over the edit.
  const adoptNote = useCallback(async (candidate) => {
    if (!candidate?.id || !hasPendingSave(candidate.id)) {
      setNote(candidate);
      return candidate;
    }
    await waitForPendingSave(candidate.id);
    const freshNote = (await electronApi?.getNote?.(candidate.id)) ?? candidate;
    setNotes((currentNotes) => mergeNotes(currentNotes, freshNote));
    setNote(freshNote);
    return freshNote;
  }, []);

  useEffect(() => {
    return electronApi?.onNotesChanged?.((payload) => {
      const nextNotes = Array.isArray(payload?.notes) ? payload.notes : [];
      const nextTrashedNotes = Array.isArray(payload?.trash) ? payload.trash : null;
      const activeNote = payload?.activeNote;

      setNotes(nextNotes);
      if (nextTrashedNotes) {
        setTrashedNotes(nextTrashedNotes);
      }
      if (Array.isArray(payload?.folders)) {
        setFolders(payload.folders);
      }
      const currentNoteId = noteRef.current?.id;
      const fromSync = payload?.reason === "sync";
      const currentRemoved = Boolean(currentNoteId) &&
        !nextNotes.some((item) => item.id === currentNoteId);
      // A sticky window whose note another device removed keeps showing it, under a notice that
      // offers it back or closes the window (design 6.2, src/hooks/useSyncRemovalNotice.js).
      if (fromSync && currentRemoved && normalizeLayoutMode(layoutModeRef.current) === "sticky") {
        return;
      }
      const candidate = activeNote?.id
        ? activeNote
        : nextNotes.find((item) => item.id === currentNoteId) ?? nextNotes[0] ?? null;
      if (!candidate) {
        return;
      }
      if (candidate.id !== currentNoteId) {
        if (fromSync && currentRemoved) {
          // The edits still waiting in the editor (a debounce, an IME composition) are saved
          // before another note takes its place.
          void flushEditor(currentNoteId).then(() => adoptNote(candidate));
          return;
        }
        void adoptNote(candidate);
        return;
      }
      setNote(candidate);
    });
  }, [adoptNote]);

  const selectNote = useCallback(
    async (noteId) => {
      const nextNote = electronApi
        ? await electronApi.activateNote(noteId)
        : notes.find((candidate) => candidate.id === noteId);

      if (nextNote) {
        setNotes((currentNotes) => mergeNotes(currentNotes, nextNote));
        return adoptNote(nextNote);
      }
      return null;
    },
    [adoptNote, notes],
  );

  // `options.folderId` creates the session inside that folder ("New note in folder"). The store
  // checks the folder exists; the sidebar shows a note of an unknown folder as ungrouped.
  const createSidebarNote = useCallback(async (options = {}) => {
    const template = options?.template === "default" ? "default" : "blank";
    const folderId = typeof options?.folderId === "string" ? options.folderId : null;
    const createdNote = electronApi
      ? await electronApi.createNote({ template, folderId })
      : {
          id: crypto.randomUUID(),
          title: template === "default" ? "NotePane" : DEFAULT_TITLE,
          titleManuallyEdited: false,
          blocksJSON:
            template === "default" ? NOTE_PANE_TEMPLATE_BLOCKS_JSON : null,
          markdown: "",
          theme: DEFAULT_THEME,
          seedDemoContent: false,
          editorFontFamily: editorPreferences.editorFontFamily,
          folderId,
          tags: [],
          trashedAt: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
    const nextNote = await colorNewSession(createdNote, notes, editorPreferences);

    setNotes((currentNotes) => mergeNotes(currentNotes, nextNote));

    if (electronApi) {
      const currentLayoutMode = normalizeLayoutMode(
        await electronApi.getLayoutMode?.() ?? layoutMode,
      );
      if (currentLayoutMode === "sticky") {
        return nextNote;
      }

      const activatedNote = await electronApi.activateNote(nextNote.id);
      setNote(activatedNote ?? nextNote);
      return;
    }

    setNote(nextNote);
  }, [editorPreferences, layoutMode, notes]);

  // A new session holding a copy of `source` (title, blocks, Markdown and colour), shown in
  // this window. The desktop app creates a blank note, saves the content and the title into it,
  // then opens it; the browser preview copies it in memory.
  const duplicateSidebarNote = useCallback(async (source) => {
    const title = `${normalizeTitle(source.title)} copy`;
    const blocksJSON =
      source.blocksJSON ?? (source.seedDemoContent ? NOTE_PANE_TEMPLATE_BLOCKS_JSON : null);
    const markdown = source.markdown ?? "";
    const theme = source.theme ?? DEFAULT_THEME;

    if (!electronApi) {
      const now = Date.now();
      const copy = {
        id: crypto.randomUUID(),
        title,
        titleManuallyEdited: true,
        blocksJSON,
        markdown,
        theme,
        seedDemoContent: false,
        editorFontFamily: editorPreferences.editorFontFamily,
        trashedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      setNotes((currentNotes) => mergeNotes(currentNotes, copy));
      setNote(copy);
      return copy;
    }

    const created = await electronApi.createNote({ template: "blank" });
    if (blocksJSON) {
      await electronApi.saveContent({ noteId: created.id, blocksJSON, markdown });
    }
    const named = await electronApi.updateAppearance({
      noteId: created.id,
      title,
      titleManuallyEdited: true,
      theme,
    });
    setNotes((currentNotes) => mergeNotes(currentNotes, named ?? created));
    const activatedNote = await electronApi.activateNote(created.id);
    return adoptNote(activatedNote ?? named ?? created);
  }, [adoptNote, editorPreferences]);

  const reorderNotes = useCallback(
    async (orderedNoteIds, options = {}) => {
      const shouldPersist = options.persist !== false;
      setNotes((currentNotes) => reorderNotesByIds(currentNotes, orderedNoteIds));

      if (!electronApi || !shouldPersist) {
        return null;
      }

      const result = await electronApi.reorderNotes?.(orderedNoteIds);
      if (Array.isArray(result?.notes)) {
        setNotes(result.notes);
      }
      if (result?.activeNote) {
        setNote(result.activeNote);
      }
      return result;
    },
    [],
  );

  const deleteSidebarNote = useCallback(
    async (noteId, noteSnapshot = null) => {
      if (electronApi) {
        const result = await electronApi.deleteNote(noteId);
        const nextNotes = Array.isArray(result?.notes)
          ? result.notes
          : await electronApi.listNotes();
        const nextTrashedNotes = Array.isArray(result?.trash)
          ? result.trash
          : await electronApi.listTrash?.();
        const nextNote =
          result?.activeNote ??
          (note?.id === noteId
            ? nextNotes[0]
            : nextNotes.find((candidate) => candidate.id === note?.id));

        setNotes(nextNotes);
        if (Array.isArray(nextTrashedNotes)) {
          setTrashedNotes(nextTrashedNotes);
        }
        if (nextNote) {
          await adoptNote(nextNote);
        }
        return result;
      }

      const storedDeletedNote = notes.find((candidate) => candidate.id === noteId);
      const deletedNote =
        noteSnapshot?.id === noteId
          ? { ...storedDeletedNote, ...noteSnapshot }
          : storedDeletedNote;
      if (!deletedNote) {
        return {
          deleted: false,
          notes,
          trash: trashedNotes,
          activeNote: note,
        };
      }
      const deletedNoteIndex = notes.findIndex((candidate) => candidate.id === noteId);
      const nextNotes = notes.filter((candidate) => candidate.id !== noteId);
      const now = Date.now();
      const trashedNote = {
        ...deletedNote,
        alwaysOnTop: false,
        trashedAt: now,
        updatedAt: now,
      };
      const templateNote =
        nextNotes.length === 0 ? createTemplateSessionNote(deletedNote, now) : null;
      const visibleNotes = templateNote ? [templateNote] : nextNotes;
      setNotes(visibleNotes);
      setTrashedNotes((currentTrashedNotes) =>
        mergeTrashedNotes(currentTrashedNotes, trashedNote),
      );
      const nextNote =
        templateNote ??
        (note?.id === noteId
          ? nextNotes[deletedNoteIndex] ?? nextNotes[deletedNoteIndex - 1] ?? null
          : note);
      if (nextNote) {
        setNote(nextNote);
      }

      return {
        deleted: true,
        notes: visibleNotes,
        trash: mergeTrashedNotes(trashedNotes, trashedNote),
        activeNote: nextNote,
      };
    },
    [adoptNote, note, notes, trashedNotes],
  );

  const restoreTrashedNote = useCallback(
    async (noteId, options = {}) => {
      if (electronApi) {
        const result = await electronApi.restoreNote?.(noteId);
        const nextNotes = Array.isArray(result?.notes)
          ? result.notes
          : await electronApi.listNotes();
        const nextTrashedNotes = Array.isArray(result?.trash)
          ? result.trash
          : await electronApi.listTrash?.();
        const restoredNote = result?.note ?? nextNotes.find((candidate) => candidate.id === noteId);
        const nextNote =
          options.activate && restoredNote
            ? await electronApi.activateNote(restoredNote.id)
            : result?.activeNote ?? restoredNote ?? nextNotes[0] ?? null;

        setNotes(nextNotes);
        if (Array.isArray(nextTrashedNotes)) {
          setTrashedNotes(nextTrashedNotes);
        }
        if (nextNote) {
          await adoptNote(nextNote);
        }
        return {
          ...result,
          activeNote: nextNote,
        };
      }

      const restoredNote = trashedNotes.find((candidate) => candidate.id === noteId);
      if (!restoredNote) {
        return;
      }

      const activeNote = {
        ...restoredNote,
        alwaysOnTop: false,
        trashedAt: null,
        updatedAt: Date.now(),
      };
      setTrashedNotes((currentTrashedNotes) =>
        currentTrashedNotes.filter((candidate) => candidate.id !== noteId),
      );
      setNotes((currentNotes) => mergeNotes(currentNotes, activeNote));
      if (options.activate) {
        setNote(activeNote);
      } else {
        setNote((currentNote) => currentNote ?? activeNote);
      }
      return {
        restored: true,
        note: activeNote,
        activeNote,
      };
    },
    [adoptNote, trashedNotes],
  );

  const undoSessionMoveToTrash = useCallback(async () => {
    const noteId = sessionUndoToast?.noteId;
    if (!noteId) {
      return;
    }

    hideSessionUndoToast();
    await restoreTrashedNote(noteId, { activate: true });
  }, [hideSessionUndoToast, restoreTrashedNote, sessionUndoToast?.noteId]);

  const purgeTrashedNote = useCallback(
    async (noteId) => {
      if (electronApi) {
        const result = await electronApi.purgeNote?.(noteId);
        const nextTrashedNotes = Array.isArray(result?.trash)
          ? result.trash
          : await electronApi.listTrash?.();
        if (Array.isArray(result?.notes)) {
          setNotes(result.notes);
        }
        if (Array.isArray(nextTrashedNotes)) {
          setTrashedNotes(nextTrashedNotes);
        }
        if (result?.activeNote) {
          await adoptNote(result.activeNote);
        }
        return;
      }

      setTrashedNotes((currentTrashedNotes) =>
        currentTrashedNotes.filter((candidate) => candidate.id !== noteId),
      );
    },
    [adoptNote],
  );

  const updateNoteInList = useCallback((updatedNote) => {
    setNotes((currentNotes) => mergeNotes(currentNotes, updatedNote));
    setNote((currentNote) =>
      currentNote?.id === updatedNote.id
        ? { ...currentNote, ...updatedNote }
      : currentNote,
    );
  }, []);

  // The browser preview, and a test page whose stand-in bridge lacks the folder
  // calls, keep folders in memory; the desktop app stores them and broadcasts the
  // change to every window.
  const createFolder = useCallback(async (name) => {
    if (electronApi?.createFolder) {
      const folder = await electronApi.createFolder({ name });
      if (folder) {
        setFolders((currentFolders) => mergeFolder(currentFolders, folder));
      }
      return folder ?? null;
    }

    const folder = {
      id: crypto.randomUUID(),
      name: normalizeFolderName(name),
      collapsed: false,
    };
    setFolders((currentFolders) => [...currentFolders, folder]);
    return folder;
  }, []);

  // Applied at once and then stored, so a collapse or a rename never waits on the
  // main process.
  const updateFolder = useCallback(async (folderId, changes) => {
    const folder = folders.find((candidate) => candidate.id === folderId);
    if (!folder) {
      return null;
    }

    const updated = {
      ...folder,
      ...(Object.hasOwn(changes, "name")
        ? { name: normalizeFolderName(changes.name, folder.name) }
        : {}),
      ...(Object.hasOwn(changes, "collapsed") ? { collapsed: Boolean(changes.collapsed) } : {}),
      ...(Object.hasOwn(changes, "aiExcluded") ? { aiExcluded: changes.aiExcluded === true } : {}),
    };
    setFolders((currentFolders) => mergeFolder(currentFolders, updated));
    if (!electronApi?.updateFolder) {
      return updated;
    }

    const stored = await electronApi.updateFolder({ id: folderId, ...changes });
    if (stored) {
      setFolders((currentFolders) => mergeFolder(currentFolders, stored));
    }
    return stored ?? null;
  }, [folders]);

  const renameFolder = useCallback(
    (folderId, name) => updateFolder(folderId, { name }),
    [updateFolder],
  );

  const setFolderAiExcluded = useCallback(
    (folderId, excluded) => updateFolder(folderId, { aiExcluded: excluded }),
    [updateFolder],
  );

  const toggleFolderCollapsed = useCallback((folderId) => {
    const folder = folders.find((candidate) => candidate.id === folderId);
    return folder ? updateFolder(folderId, { collapsed: !folder.collapsed }) : null;
  }, [folders, updateFolder]);

  // The folder's notes move out to the ungrouped tabs; none is deleted.
  const deleteFolder = useCallback(async (folderId) => {
    if (electronApi?.deleteFolder && !(await electronApi.deleteFolder(folderId))) {
      return false;
    }

    const moveOut = (candidate) =>
      candidate?.folderId === folderId ? { ...candidate, folderId: null } : candidate;
    setFolders((currentFolders) =>
      currentFolders.filter((folder) => folder.id !== folderId),
    );
    setNotes((currentNotes) => currentNotes.map(moveOut));
    setTrashedNotes((currentTrashedNotes) => currentTrashedNotes.map(moveOut));
    setNote(moveOut);
    return true;
  }, []);

  const moveFolder = useCallback(async (folderId, toIndex) => {
    if (electronApi?.moveFolder) {
      const storedFolders = await electronApi.moveFolder({ id: folderId, toIndex });
      if (Array.isArray(storedFolders)) {
        setFolders(storedFolders);
      }
      return storedFolders;
    }

    const index = folders.findIndex((folder) => folder.id === folderId);
    if (index < 0) {
      return folders;
    }
    const nextFolders = [...folders];
    const [folder] = nextFolders.splice(index, 1);
    nextFolders.splice(Math.min(Math.max(toIndex, 0), nextFolders.length), 0, folder);
    setFolders(nextFolders);
    return nextFolders;
  }, [folders]);

  // `folderId` null takes the session out of its folder. A session that changes
  // group goes to the end of the group it joins, as the store orders it. The
  // in-memory move does not check the folder against `folders`: the tab menu's
  // New folder… moves the tab into a folder created a moment before, which this
  // render has not seen yet.
  const moveNoteToFolder = useCallback(async (noteId, folderId) => {
    if (electronApi?.setNoteFolder) {
      const updated = await electronApi.setNoteFolder({ noteId, folderId });
      if (updated) {
        updateNoteInList(updated);
      }
      return updated ?? null;
    }

    const targetFolderId = folderId ?? null;
    setNotes((currentNotes) => {
      const moved = currentNotes.find((candidate) => candidate.id === noteId);
      if (!moved || (moved.folderId ?? null) === targetFolderId) {
        return currentNotes;
      }
      return reorderNotesByIds(
        currentNotes.map((candidate) =>
          candidate.id === noteId ? { ...candidate, folderId: targetFolderId } : candidate,
        ),
        [
          ...currentNotes
            .filter((candidate) => candidate.id !== noteId)
            .map((candidate) => candidate.id),
          noteId,
        ],
      );
    });
    setNote((currentNote) =>
      currentNote?.id === noteId ? { ...currentNote, folderId: targetFolderId } : currentNote,
    );
    const moved = notes.find((candidate) => candidate.id === noteId);
    return moved ? { ...moved, folderId: targetFolderId } : null;
  }, [notes, updateNoteInList]);

  // A tab dragged across a group's edge shows in the group it would join. Nothing is stored:
  // the drop stores the move (moveNoteToFolder), and a cancelled drag sets the folder back.
  const previewNoteFolder = useCallback((noteId, folderId) => {
    const targetFolderId = folderId ?? null;
    const withFolder = (candidate) =>
      candidate?.id === noteId && (candidate.folderId ?? null) !== targetFolderId
        ? { ...candidate, folderId: targetFolderId }
        : candidate;
    setNotes((currentNotes) => currentNotes.map(withFolder));
    setNote(withFolder);
  }, []);

  // Tags are stored normalised (src/model/tags.js), so the returned note holds
  // exactly what the tag chips should show.
  const setNoteTags = useCallback(async (noteId, tags) => {
    const updated = electronApi?.setNoteTags
      ? await electronApi.setNoteTags({ noteId, tags })
      : { id: noteId, tags: normalizeTags(tags) };
    if (updated) {
      updateNoteInList(updated);
    }
    return updated ?? null;
  }, [updateNoteInList]);

  // Keeps a note away from AI, or lets AI read it again (docs/ai.md).
  const setNoteAiExcluded = useCallback(async (noteId, excluded) => {
    const updated = electronApi?.setNoteAiExcluded
      ? await electronApi.setNoteAiExcluded({ noteId, excluded })
      : null;
    // Written as false rather than left out, since the list merges the returned note into the
    // one it holds, and a field left out would keep its old value.
    if (updated) {
      updateNoteInList({ ...updated, aiExcluded: updated.aiExcluded === true });
    }
    return updated;
  }, [updateNoteInList]);

  return {
    createFolder,
    createSidebarNote,
    deleteFolder,
    deleteSidebarNote,
    duplicateSidebarNote,
    folders,
    moveFolder,
    moveNoteToFolder,
    note,
    notes,
    previewNoteFolder,
    purgeTrashedNote,
    renameFolder,
    reorderNotes,
    restoreTrashedNote,
    selectNote,
    sessionUndoToast,
    sessionUndoToastTimer,
    setFolderAiExcluded,
    setNoteAiExcluded,
    setNoteTags,
    showSessionMovedToTrashToast,
    toggleFolderCollapsed,
    trashedNotes,
    undoSessionMoveToTrash,
    updateNoteInList,
  };
}

// The folder list with `folder` replacing the one of the same id, or appended.
function mergeFolder(folders, folder) {
  return folders.some((candidate) => candidate.id === folder.id)
    ? folders.map((candidate) => (candidate.id === folder.id ? folder : candidate))
    : [...folders, folder];
}
