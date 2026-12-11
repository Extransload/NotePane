// The local storage layout of device sync (docs/superpowers/specs/2026-12-02-remote-sync-design.md,
// 3장, 4장 1단계, 8.2): where each file lives, a note or folder as its own file, replacing a whole
// directory in one rename, and the `notes.json` copy kept for older app versions together with
// the merge of what an older version changed in it. StickyStore (electron/store.cjs) owns the
// normalising and decides when to write; this module owns the file shapes.

const fs = require("fs");
const path = require("path");
const { createHash } = require("crypto");
const { renameWithRetry, writeFileAtomic } = require("../atomicWrite.cjs");
const { assignBlockIds, canonicalJson, noteHash } = require("./noteFile.cjs");
const { mergeNote, versionNoteId } = require("./merge.cjs");

const FILE_FORMAT = 1;
// The generation of editor block types a note uses (8.1).
const NOTE_SCHEMA = 1;
// notes.json as the release before the split wrote it; an older app reads this version.
const COMPAT_VERSION = 12;
const COMPAT_MARKER = "writtenByNewApp";
const BUILD_COMPLETE_FILE = ".complete";

// Fields of a note the store keeps in memory but never in its note file: window state belongs to
// this device (local/windows.json), and `sortOrder` is the note's rank, worked out from `order`
// for the renderer and for notes.json. The version fields are worked out on every write, and so is
// `bodyHash`, the hash of the blocks alone that an editor echoes back when it saves (5.3).
const NOTE_MEMORY_FIELDS = new Set(["bounds", "alwaysOnTop", "sortOrder", "hash", "vv", "writtenBy", "bodyHash"]);
// A folder's collapse state belongs to this device (local/device.json).
const FOLDER_MEMORY_FIELDS = new Set(["collapsed", "hash", "vv", "writtenBy"]);

// The note fields the release before the split knows, in the order it wrote them.
const COMPAT_NOTE_FIELDS = Object.freeze([
  "id", "title", "titleManuallyEdited", "blocksJSON", "unreadableBlocksJSON", "markdown", "bounds",
  "theme", "alwaysOnTop", "seedDemoContent", "editorFontFamily", "folderId", "tags", "trashedAt",
  "sortOrder", "createdAt", "updatedAt",
]);
// What an older app can change in a note's content, compared three ways on its return.
const COMPAT_CONTENT_FIELDS = Object.freeze([
  "id", "title", "titleManuallyEdited", "blocksJSON", "markdown", "theme", "seedDemoContent",
  "editorFontFamily", "folderId", "tags", "trashedAt", "createdAt", "updatedAt",
]);
const COMPAT_WINDOW_FIELDS = Object.freeze(["bounds", "alwaysOnTop"]);
const COMPAT_ROOT_FIELDS = Object.freeze(["appTheme", "layoutMode", "tabsWindow", "editorPreferences"]);
const OLDER_VERSION_TITLE_SUFFIX = " (older NotePane)";

function workspacePaths(userDataPath) {
  const localDirectory = path.join(userDataPath, "local");
  const workspaceDirectory = path.join(userDataPath, "workspace");
  return {
    userDataPath,
    localDirectory,
    // Note and folder files that did not parse, moved out of the workspace and kept.
    unreadableDirectory: path.join(userDataPath, "unreadable"),
    deviceFile: path.join(localDirectory, "device.json"),
    windowsFile: path.join(localDirectory, "windows.json"),
    compatBaseFile: path.join(localDirectory, "compat-base.json"),
    workspaceDirectory,
    notesDirectory: path.join(workspaceDirectory, "notes"),
    foldersDirectory: path.join(workspaceDirectory, "folders"),
    compatFile: path.join(userDataPath, "notes.json"),
  };
}

// ---- Files ----------------------------------------------------------------------------------

// The file name of a note or folder. A plain lower-case ID is the name itself; any other ID (a
// backup or an older version may carry one) is named by its SHA-256, so a name never reaches
// outside the directory, differs only by case (macOS and Windows ignore it) or is reserved on
// Windows. The store reads the ID from inside the file, never from its name.
const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/;
function itemFileName(id) {
  if (/^[a-z0-9-]{1,80}$/.test(id) && !WINDOWS_RESERVED_NAMES.test(id)) {
    return `${id}.json`;
  }
  return `_${createHash("sha256").update(String(id)).digest("hex").slice(0, 40)}.json`;
}

// `createDirectory: false` for a file that must not bring back a missing folder.
function writeJsonFile(filePath, value, options) {
  writeFileAtomic(filePath, JSON.stringify(value, null, 2), options);
}

function readJsonFile(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

// Every `*.json` file in `directory` as { fileName, value }, and those that did not parse as
// { fileName, error }. Throws when the directory itself cannot be read.
function readItemFiles(directory) {
  const items = [];
  const unreadable = [];
  for (const fileName of fs.readdirSync(directory).sort()) {
    if (!fileName.endsWith(".json")) {
      continue;
    }
    try {
      const value = readJsonFile(path.join(directory, fileName));
      if (!value || typeof value !== "object" || Array.isArray(value) || typeof value.id !== "string" || !value.id) {
        throw new Error("The file holds no item with an id.");
      }
      items.push({ fileName, value });
    } catch (error) {
      unreadable.push({ fileName, error });
    }
  }
  return { items, unreadable };
}

function removeFileIfPresent(filePath) {
  fs.rmSync(filePath, { force: true });
}

// Replaces `directory` with one `build(temporaryDirectory)` fills, in one rename: the new
// directory is built beside it, marked complete, then swapped in. Each rename is retried while a
// file is briefly locked, as atomicWrite does. When the new directory cannot be moved in, the old
// one is put back and the error thrown, so the caller still has what it had. A crash leaves the
// old directory, or the complete new one, which recoverDirectorySwap puts in place on the next
// start. Removing the old copy afterwards is clean-up: its failure does not undo the swap.
function replaceDirectory(directory, build) {
  const next = `${directory}.next`;
  const previous = `${directory}.previous`;
  fs.rmSync(next, { recursive: true, force: true });
  fs.mkdirSync(next, { recursive: true });
  try {
    build(next);
    writeFileAtomic(path.join(next, BUILD_COMPLETE_FILE), "");
  } catch (error) {
    fs.rmSync(next, { recursive: true, force: true });
    throw error;
  }
  const hadDirectory = fs.existsSync(directory);
  if (hadDirectory) {
    fs.rmSync(previous, { recursive: true, force: true });
    renameWithRetry(directory, previous);
  }
  try {
    renameWithRetry(next, directory);
  } catch (error) {
    // Not complete any more: if putting the old one back fails too, the next start restores it
    // (recoverDirectorySwap) instead of finishing a swap the caller was told had failed.
    fs.rmSync(path.join(next, BUILD_COMPLETE_FILE), { force: true });
    if (hadDirectory) {
      renameWithRetry(previous, directory);
    }
    fs.rmSync(next, { recursive: true, force: true });
    throw error;
  }
  try {
    fs.rmSync(path.join(directory, BUILD_COMPLETE_FILE), { force: true });
    fs.rmSync(previous, { recursive: true, force: true });
  } catch (error) {
    // Left for recoverDirectorySwap on the next start.
    console.error(`[NotePane] Failed to remove the replaced ${path.basename(directory)}:`, error);
  }
}

// Finishes or undoes a replaceDirectory a crash interrupted.
function recoverDirectorySwap(directory) {
  const next = `${directory}.next`;
  const previous = `${directory}.previous`;
  if (!fs.existsSync(directory)) {
    if (fs.existsSync(path.join(next, BUILD_COMPLETE_FILE))) {
      renameWithRetry(next, directory);
    } else if (fs.existsSync(previous)) {
      renameWithRetry(previous, directory);
    }
  }
  if (fs.existsSync(directory)) {
    fs.rmSync(path.join(directory, BUILD_COMPLETE_FILE), { force: true });
    fs.rmSync(next, { recursive: true, force: true });
    fs.rmSync(previous, { recursive: true, force: true });
  } else {
    // An unfinished first build: the source it was built from is still there, so it is built again.
    fs.rmSync(next, { recursive: true, force: true });
  }
}

// ---- Note and folder files --------------------------------------------------------------------

// The version vector of a note file (3.1). In the working copy it is the vector this version
// would be uploaded with: the base version's own vector while the content is the base's, else the
// base's with this device's count one higher. A note without a base (every note before sync is
// turned on) is this device's first version of it, { deviceId: 1 }, however often it is saved:
// counts number uploads, not saves, and must never skip (3.1).
function workingVector(base, hash, deviceId) {
  const baseVector = base && typeof base === "object" && base.vv && typeof base.vv === "object" ? base.vv : null;
  if (!baseVector || typeof base.hash !== "string") {
    return { [deviceId]: 1 };
  }
  if (base.hash === hash) {
    return { ...baseVector };
  }
  return { ...baseVector, [deviceId]: (Number(baseVector[deviceId]) || 0) + 1 };
}

// `writtenBy` stays with the device that wrote this content; new content is this device's.
function versionedFile(item, memoryFields, deviceId, extra) {
  const content = {};
  for (const [key, value] of Object.entries(item)) {
    if (!memoryFields.has(key) && value !== undefined) {
      content[key] = value;
    }
  }
  Object.assign(content, extra);
  const hash = noteHash(content);
  const { format, schema, id, ...rest } = content;
  return {
    format,
    ...(schema === undefined ? {} : { schema }),
    id,
    hash,
    vv: workingVector(item.base, hash, deviceId),
    writtenBy: hash === item.hash && typeof item.writtenBy === "string" ? item.writtenBy : deviceId,
    ...rest,
  };
}

function noteFileContent(note, deviceId) {
  const schema = Number.isInteger(note.schema) && note.schema > NOTE_SCHEMA ? note.schema : NOTE_SCHEMA;
  return versionedFile(note, NOTE_MEMORY_FIELDS, deviceId, { format: FILE_FORMAT, schema });
}

function folderFileContent(folder, deviceId) {
  return versionedFile(folder, FOLDER_MEMORY_FIELDS, deviceId, { format: FILE_FORMAT });
}

// ---- The copy for older app versions (8.2) ------------------------------------------------------

// `notes` given with their `sortOrder` rank and `folders` in display order.
function compatState({ appTheme, layoutMode, tabsWindow, editorPreferences, notes, folders }) {
  return {
    version: COMPAT_VERSION,
    [COMPAT_MARKER]: true,
    appTheme,
    layoutMode,
    tabsWindow,
    editorPreferences,
    notes: notes.map((note) => pickFields(note, COMPAT_NOTE_FIELDS)),
    folders: folders.map((folder) => ({ id: folder.id, name: folder.name, collapsed: folder.collapsed === true })),
  };
}

function isCompatCopy(value) {
  return value?.[COMPAT_MARKER] === true;
}

function pickFields(source, fields) {
  const picked = {};
  for (const field of fields) {
    if (source[field] !== undefined) {
      picked[field] = source[field];
    }
  }
  return picked;
}

function sameValue(a, b) {
  return canonicalJson(a) === canonicalJson(b);
}

// One side's change since `base` wins; when both changed it, `current` (this app) wins.
function threeWayValue(base, current, edited) {
  return !sameValue(edited, base) && sameValue(current, base) ? edited : current;
}

// Notes or folders in display order: by sortOrder (folders by list position), then creation.
function displaySequence(items) {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) =>
      (a.item.sortOrder ?? Number.POSITIVE_INFINITY) - (b.item.sortOrder ?? Number.POSITIVE_INFINITY) ||
      (a.item.createdAt ?? 0) - (b.item.createdAt ?? 0) ||
      a.index - b.index)
    .map(({ item }) => item.id);
}

function sameRelativeOrder(first, second) {
  const shared = new Set(first.filter((id) => second.includes(id)));
  const a = first.filter((id) => shared.has(id));
  const b = second.filter((id) => shared.has(id));
  return a.every((id, index) => id === b[index]);
}

// `sequence` with each of `extraIds` put right after the nearest item before it in `source`
// that is already placed, or first when there is none.
function insertAfterPredecessors(sequence, extraIds, source) {
  const result = [...sequence];
  const extras = new Set(extraIds);
  for (const id of source.filter((candidate) => extras.has(candidate))) {
    const before = source.slice(0, source.indexOf(id)).reverse().find((candidate) => result.includes(candidate));
    result.splice(before === undefined ? 0 : result.indexOf(before) + 1, 0, id);
  }
  for (const id of extraIds) {
    if (!result.includes(id)) {
      result.push(id);
    }
  }
  return result;
}

// A note's blocks with `children` on every block, to compare two versions' blocks by content.
function blockTree(blocksJSON) {
  let blocks;
  try {
    blocks = Array.isArray(blocksJSON) ? blocksJSON : JSON.parse(blocksJSON ?? "[]");
  } catch {
    return blocksJSON;
  }
  const normalize = (list) => (Array.isArray(list) ? list : [])
    .map((block) => ({ ...block, children: normalize(block?.children) }));
  return normalize(blocks);
}

function withBlockIds(note) {
  if (typeof note.blocksJSON !== "string") {
    return note;
  }
  try {
    const blocks = JSON.parse(note.blocksJSON);
    if (!Array.isArray(blocks)) {
      return note;
    }
    const withIds = assignBlockIds(note.id, blocks);
    return sameValue(withIds, blocks) ? note : { ...note, blocksJSON: JSON.stringify(withIds) };
  } catch {
    return note;
  }
}

// What an older app changed in notes.json since this app last wrote it (8.2). `base` is the copy
// this app last wrote (local/compat-base.json, null when it is gone), `current` the workspace as
// that same copy, `edited` the notes.json the older app left; all three as compatState shapes,
// normalised alike. Only fields the older app knows are compared. Nothing is ever deleted: a
// note or folder the older app removed stays, and one this app removed comes back only when the
// older app changed it. A note both changed in ways that do not merge keeps this app's version,
// and the older app's becomes a note of its own beside it.
//
// Returns { notes: [{ id, fields, added }], noteOrder, folders: [{ id, fields, added }],
// folderOrder, root }: the fields to set on each note or folder (compat fields), the new display
// order (ids, or null when it is unchanged and nothing was added) and the root fields to set.
function mergeOlderAppEdits({ base, current, edited }) {
  const baseNotes = new Map((base?.notes ?? []).map((note) => [note.id, note]));
  const currentNotes = new Map(current.notes.map((note) => [note.id, note]));
  const noteChanges = [];
  const addedNoteIds = [];
  const placedAfter = new Map();

  for (const editedNote of edited.notes) {
    const baseNote = baseNotes.get(editedNote.id) ?? null;
    const currentNote = currentNotes.get(editedNote.id) ?? null;
    if (!currentNote) {
      // New in the older app, or removed here since the copy was written but changed there.
      const changedThere = !baseNote || !sameValue(
        pickFields(baseNote, COMPAT_CONTENT_FIELDS),
        pickFields(editedNote, COMPAT_CONTENT_FIELDS),
      );
      if (changedThere) {
        noteChanges.push({ id: editedNote.id, fields: withBlockIds(editedNote), added: true });
        addedNoteIds.push(editedNote.id);
      }
      continue;
    }

    const project = (note) => (note ? withBlockIds({ ...pickFields(note, COMPAT_CONTENT_FIELDS), id: editedNote.id }) : null);
    const baseContent = project(baseNote);
    const currentContent = project(currentNote);
    const editedContent = project(editedNote);
    const fields = {};
    if (!sameValue(editedContent, baseContent ?? currentContent)) {
      let merged;
      try {
        merged = mergeNote(baseContent, currentContent, editedContent);
      } catch (error) {
        merged = { conflict: error?.message ?? String(error) };
      }
      if (merged.conflict) {
        const versionId = versionNoteId(editedNote.id, noteHash(editedContent));
        if (!currentNotes.has(versionId)) {
          noteChanges.push({
            id: versionId,
            fields: {
              ...withBlockIds({ ...editedNote, id: versionId }),
              title: `${editedNote.title}${OLDER_VERSION_TITLE_SUFFIX}`,
              titleManuallyEdited: true,
            },
            added: true,
          });
          addedNoteIds.push(versionId);
          placedAfter.set(versionId, editedNote.id);
        }
      } else {
        const result = { ...merged.note };
        // The merge writes each block in one shape (`children` always there); when its blocks are
        // one side's, that side's text and Markdown copy are kept as they were.
        const resultBlocks = blockTree(result.blocksJSON);
        const currentBlocks = blockTree(currentContent.blocksJSON);
        const editedBlocks = blockTree(editedContent.blocksJSON);
        const side = sameValue(resultBlocks, currentBlocks)
          ? currentContent
          : sameValue(resultBlocks, editedBlocks) ? editedContent : null;
        if (side) {
          result.blocksJSON = side.blocksJSON;
          result.markdown = sameValue(currentBlocks, editedBlocks)
            ? threeWayValue(baseContent?.markdown, currentContent.markdown, editedContent.markdown)
            : side.markdown;
          delete result.markdownStale;
        }
        for (const field of COMPAT_CONTENT_FIELDS) {
          if (field !== "id" && !sameValue(result[field], currentNote[field])) {
            fields[field] = result[field];
          }
        }
        if (result.markdownStale) {
          fields.markdownStale = true;
        }
      }
    }
    if (baseNote) {
      for (const field of COMPAT_WINDOW_FIELDS) {
        const value = threeWayValue(baseNote[field], currentNote[field], editedNote[field]);
        if (!sameValue(value, currentNote[field])) {
          fields[field] = value;
        }
      }
    }
    if (Object.keys(fields).length > 0) {
      noteChanges.push({ id: editedNote.id, fields, added: false });
    }
  }

  // Only the sidebar's order counts: an older app numbers the notes outside the Trash afresh when
  // it reorders them and leaves trashed ones as they were.
  const outsideTrash = (notes) => notes.filter((note) => !note.trashedAt);
  const currentSequence = displaySequence(current.notes);
  const editedSequence = [...displaySequence(edited.notes)];
  for (const [versionId, originalId] of placedAfter) {
    editedSequence.splice(editedSequence.indexOf(originalId) + 1, 0, versionId);
  }
  let noteOrder = null;
  if (base && !sameRelativeOrder(displaySequence(outsideTrash(base.notes)), displaySequence(outsideTrash(edited.notes)))) {
    // The older app reordered: its order wins, and the other notes keep their neighbours.
    const shown = new Set([
      ...outsideTrash(edited.notes).map((note) => note.id),
      ...noteChanges.filter((change) => change.added && !change.fields.trashedAt).map((change) => change.id),
    ]);
    const kept = editedSequence.filter((id) => shown.has(id) && (currentNotes.has(id) || addedNoteIds.includes(id)));
    noteOrder = insertAfterPredecessors(kept, currentSequence.filter((id) => !kept.includes(id)), currentSequence);
    noteOrder = insertAfterPredecessors(noteOrder, addedNoteIds.filter((id) => !noteOrder.includes(id)), editedSequence);
  } else if (addedNoteIds.length > 0) {
    noteOrder = insertAfterPredecessors(currentSequence, addedNoteIds, editedSequence);
  }

  const baseFolders = new Map((base?.folders ?? []).map((folder) => [folder.id, folder]));
  const currentFolders = new Map(current.folders.map((folder) => [folder.id, folder]));
  const folderChanges = [];
  const addedFolderIds = [];
  for (const editedFolder of edited.folders) {
    const baseFolder = baseFolders.get(editedFolder.id) ?? null;
    const currentFolder = currentFolders.get(editedFolder.id) ?? null;
    if (!currentFolder) {
      if (!baseFolder || baseFolder.name !== editedFolder.name) {
        folderChanges.push({ id: editedFolder.id, fields: { ...editedFolder }, added: true });
        addedFolderIds.push(editedFolder.id);
      }
      continue;
    }
    const fields = {};
    for (const field of ["name", "collapsed"]) {
      const value = baseFolder
        ? threeWayValue(baseFolder[field], currentFolder[field], editedFolder[field])
        : currentFolder[field];
      if (!sameValue(value, currentFolder[field])) {
        fields[field] = value;
      }
    }
    if (Object.keys(fields).length > 0) {
      folderChanges.push({ id: editedFolder.id, fields, added: false });
    }
  }
  const baseFolderSequence = (base?.folders ?? []).map((folder) => folder.id);
  const currentFolderSequence = current.folders.map((folder) => folder.id);
  const editedFolderSequence = edited.folders.map((folder) => folder.id);
  let folderOrder = null;
  if (base && !sameRelativeOrder(baseFolderSequence, editedFolderSequence)) {
    const kept = editedFolderSequence.filter((id) => currentFolders.has(id) || addedFolderIds.includes(id));
    folderOrder = insertAfterPredecessors(
      kept,
      currentFolderSequence.filter((id) => !kept.includes(id)),
      currentFolderSequence,
    );
  } else if (addedFolderIds.length > 0) {
    folderOrder = insertAfterPredecessors(currentFolderSequence, addedFolderIds, editedFolderSequence);
  }

  const root = {};
  if (base) {
    for (const field of COMPAT_ROOT_FIELDS) {
      const value = threeWayValue(base[field], current[field], edited[field]);
      if (!sameValue(value, current[field])) {
        root[field] = value;
      }
    }
  }

  return { notes: noteChanges, noteOrder, folders: folderChanges, folderOrder, root };
}

module.exports = {
  COMPAT_MARKER,
  FILE_FORMAT,
  NOTE_SCHEMA,
  compatState,
  folderFileContent,
  isCompatCopy,
  itemFileName,
  mergeOlderAppEdits,
  noteFileContent,
  readItemFiles,
  readJsonFile,
  recoverDirectorySwap,
  removeFileIfPresent,
  replaceDirectory,
  workingVector,
  workspacePaths,
  writeJsonFile,
};
