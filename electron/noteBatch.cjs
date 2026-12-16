// A batch of note and folder changes applied at once, and the batch that undoes it (docs/ai.md,
// "Organize notes", "AI chat"). Organize notes and AI chat send the changes the user kept; Undo
// sends back what this returned. Each operation goes through the same store call its own IPC
// uses, so a batch writes, syncs and orders notes exactly as those single changes do.
//
// Operations, in order:
//   { type: "createFolder", ref, name }      a later op names the new folder by `ref`
//   { type: "move", noteId, folderId }       folderId: a folder id, a `ref`, or null
//   { type: "tags", noteId, tags }
//   { type: "trash", noteId }
//   { type: "restore", noteId }
//   { type: "createNote", blocksJSON, folderId }
//   { type: "rewrite", noteId, blocksJSON, markdown }  the note's content, as an editor's save
//                                            would write it; an open editor takes it as a change
//   { type: "deleteFolder", folderId }       only as the undo of a createFolder
//   { type: "purgeCreated", noteId }         only as the undo of a createNote: the note this
//                                            batch made goes for good, never a note of the user's
//
// Nothing here deletes a note for good except purgeCreated, and that only for a note the undone
// batch itself created.

function applyNoteBatch(store, ops, { bounds = null, onTrashed = () => {}, onPurge = () => {}, onFolderDelete = () => {} } = {}) {
  const refs = new Map();
  const undo = [];
  const trashed = [];
  const restored = [];
  const created = [];
  const folderIdOf = (value) => (value === null || value === undefined ? null : refs.get(value) ?? value);

  for (const op of Array.isArray(ops) ? ops : []) {
    switch (op?.type) {
      case "createFolder": {
        const folder = store.createFolder({ name: op.name });
        refs.set(op.ref, folder.id);
        undo.unshift({ type: "deleteFolder", folderId: folder.id });
        break;
      }
      case "move": {
        const note = store.getNote(op.noteId);
        if (!note) {
          break;
        }
        const before = note.folderId ?? null;
        const moved = store.setNoteFolder({ noteId: op.noteId, folderId: folderIdOf(op.folderId) });
        if (moved && (moved.folderId ?? null) !== before) {
          undo.unshift({ type: "move", noteId: op.noteId, folderId: before });
        }
        break;
      }
      case "tags": {
        const note = store.getNote(op.noteId);
        if (!note) {
          break;
        }
        const before = [...(note.tags ?? [])];
        store.setNoteTags({ noteId: op.noteId, tags: op.tags });
        undo.unshift({ type: "tags", noteId: op.noteId, tags: before });
        break;
      }
      case "trash": {
        if (!store.getNote(op.noteId)) {
          break;
        }
        const result = store.deleteNote(op.noteId);
        if (result.deleted !== false) {
          trashed.push(op.noteId);
          onTrashed(op.noteId);
          undo.unshift({ type: "restore", noteId: op.noteId });
        }
        break;
      }
      case "restore": {
        const result = store.restoreNote(op.noteId);
        if (result.restored) {
          restored.push(op.noteId);
          undo.unshift({ type: "trash", noteId: op.noteId });
        }
        break;
      }
      case "rewrite": {
        const note = store.getNote(op.noteId);
        if (!note) {
          break;
        }
        const before = { blocksJSON: note.blocksJSON, markdown: note.markdown ?? "" };
        store.saveEditorContent({ noteId: op.noteId, blocksJSON: op.blocksJSON, markdown: op.markdown ?? "" });
        undo.unshift({ type: "rewrite", noteId: op.noteId, ...before });
        break;
      }
      case "createNote": {
        const note = store.createNote(bounds, { folderId: folderIdOf(op.folderId) });
        store.saveEditorContent({ noteId: note.id, blocksJSON: op.blocksJSON, markdown: "" });
        created.push(note.id);
        undo.unshift({ type: "purgeCreated", noteId: note.id });
        break;
      }
      case "deleteFolder": {
        const folder = store.getFolder(op.folderId);
        if (folder) {
          onFolderDelete(folder);
          store.deleteFolder(op.folderId);
        }
        break;
      }
      case "purgeCreated": {
        if (store.getNote(op.noteId)) {
          store.deleteNote(op.noteId);
          onTrashed(op.noteId);
        }
        const stored = store.getStoredNote(op.noteId);
        if (stored?.trashedAt) {
          onPurge(stored);
          store.purgeNote(op.noteId);
        }
        break;
      }
      default:
        break;
    }
  }
  return { undo, trashed, restored, created };
}

module.exports = { applyNoteBatch };
