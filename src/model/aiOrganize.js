// "Organize notes" (docs/ai.md, "Organize notes"): what the model is shown of every note, what it
// is asked to propose, and how its proposal becomes a checked list of suggestions and then the
// operations the main process applies (notes:organize-apply). Apart from React so it can be tested.
//
// The model sees each note's title, folder, tags, last edit, whether it is in Trash, and its
// first characters, under a short id (n1, n2, …) instead of the note's own. Notes it wants to
// merge are then sent in full, one group at a time. It may suggest: new folders (or existing
// ones) to gather notes in, tags, merging notes that repeat each other, moving notes to Trash,
// and taking notes out of Trash. It never deletes for good and never rewrites a note in place.

import { HIDDEN_RULE } from "./aiRedact.js";
import { normalizeTags } from "./tags.js";

export const ORGANIZE_SNIPPET_LENGTH = 280;
// Past this many suggestions of a kind the rest are dropped: a long list is not reviewed.
const MAX_FOLDERS = 8;
const MAX_MERGES = 3;
const MAX_TAGS_PER_SUGGESTION = 3;

function day(time) {
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : "";
}

// What is sent about each note, and the short ids that map back to the notes.
// `textOf(note)` is the note's plain text (src/model/search.js noteToPlainText).
export function buildOrganizeInput({ notes, trash, folders, titleOf, textOf }) {
  const folderName = new Map(folders.map((folder) => [folder.id, folder.name]));
  const ids = new Map();
  const entries = [...notes.map((note) => [note, false]), ...trash.map((note) => [note, true])].map(([note, trashed], index) => {
    const shortId = `n${index + 1}`;
    ids.set(shortId, note.id);
    const text = textOf(note).replace(/\s+/g, " ").trim();
    return {
      id: shortId,
      title: titleOf(note),
      folder: folderName.get(note.folderId) ?? null,
      tags: note.tags ?? [],
      edited: day(note.updatedAt),
      trashed,
      length: text.length,
      start: text.slice(0, ORGANIZE_SNIPPET_LENGTH),
    };
  });
  const text = JSON.stringify({ folders: folders.map((folder) => folder.name), notes: entries });
  return { text, ids, noteCount: notes.length, trashCount: trash.length };
}

// `request`: what the user asked for, if anything; it comes before the limits below.
// `folderName`: the notes are only those of this folder.
export function buildOrganizePrompt(inputText, { request = "", folderName = null } = {}) {
  const system = [
    "You help organize a person's notes in NotePane, a note-taking app.",
    "You get every note's title, folder, tags, last edit date, whether it is in Trash, its length in characters and its first characters.",
    "Propose a small, useful set of changes. Leave notes alone when nothing clearly helps. Never propose deleting anything for good.",
    "Answer with one JSON object only, no prose and no code fence, in exactly this shape:",
    "{\"folders\":[{\"name\":\"…\",\"notes\":[\"n1\"],\"why\":\"…\"}],\"tags\":[{\"note\":\"n2\",\"add\":[\"…\"],\"why\":\"…\"}],\"merge\":[{\"notes\":[\"n3\",\"n4\"],\"why\":\"…\"}],\"trash\":[{\"note\":\"n5\",\"why\":\"…\"}],\"restore\":[{\"note\":\"n6\",\"why\":\"…\"}]}",
    "folders: gather notes that belong together, outside Trash. Reuse an existing folder's exact name when it fits. At most 8 folders, each with at least 2 notes.",
    "tags: at most 3 short lowercase tags a note, only where they help find it later.",
    "merge: notes outside Trash that cover the same thing and would read better as one.",
    "trash: notes outside Trash that are empty (length 0), test scribbles, or plainly replaced by another note.",
    "restore: notes in Trash that still look useful.",
    "Write every name and every why in the language most of the notes are written in. A why is one short sentence.",
    "Use empty lists for kinds with nothing to propose.",
    HIDDEN_RULE,
    ...(folderName ? [`These are only the notes in the folder "${folderName}".`] : []),
    ...(request.trim()
      ? [
          `The person asks: "${request.trim()}"`,
          "Do what they ask with these kinds of changes. Their request comes first and may go past the limits above: for example, combine notes they ask to combine even when each is a separate dated entry. Leave out what these changes cannot do.",
        ]
      : []),
  ].join("\n");
  return { system, user: `My notes:\n${inputText}` };
}

// `notes`: [{ title, edited (YYYY-MM-DD), markdown }]. `request`: what the user asked for.
export function buildMergePrompt(notes, { request = "" } = {}) {
  const system = [
    "You combine notes into one note in NotePane.",
    "Keep every fact, task, link and number from all of them; remove only what repeats. Keep checkbox states.",
    "When the notes are separate entries (meetings, days, versions), keep each as its own section under a heading with its title, oldest first.",
    "Start with a \"# \" title line, then the combined note in Markdown.",
    "Write in the language of the notes. Answer with the note only, no preface and no code fence.",
    HIDDEN_RULE,
    ...(request.trim() ? [`The person asked for this: "${request.trim()}". Follow it for what goes in, the order and the form.`] : []),
  ].join("\n");
  const user = notes.map((note, index) => `--- Note ${index + 1}: ${note.title}${note.edited ? ` (edited ${note.edited})` : ""}\n${note.markdown}`).join("\n\n");
  return { system, user };
}

// The JSON object in the model's answer, even inside a fence or with words around it.
function readJsonObject(raw) {
  const text = String(raw ?? "");
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) {
    return null;
  }
  try {
    const value = JSON.parse(text.slice(start, end + 1));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function why(value) {
  return typeof value === "string" ? value.trim().slice(0, 200) : "";
}

// The model's proposal as suggestions, each { key, kind, why, … } and checked by default.
// Ids that name no note, notes in the wrong place for the kind, and changes that change nothing
// are left out. A note goes into one suggestion that moves it at most: Trash first, then a merge,
// then a folder.
// kind "folder": { name, folderId (an existing folder's) | null, noteIds }
// kind "tags": { noteId, tags (the note's tags after) , added }
// kind "merge": { noteIds }
// kind "trash" | "restore": { noteId }
export function parseOrganizePlan(raw, { ids, notes, trash, folders }) {
  const plan = readJsonObject(raw);
  if (!plan) {
    return null;
  }
  const live = new Map(notes.map((note) => [note.id, note]));
  const trashed = new Map(trash.map((note) => [note.id, note]));
  const resolve = (shortId) => (typeof shortId === "string" ? ids.get(shortId.trim()) ?? null : null);
  const list = (value) => (Array.isArray(value) ? value : []);
  const taken = new Set();
  const suggestions = [];

  for (const entry of list(plan.trash)) {
    const noteId = resolve(entry?.note);
    if (noteId && live.has(noteId) && !taken.has(noteId)) {
      taken.add(noteId);
      suggestions.push({ key: `trash-${noteId}`, kind: "trash", noteId, why: why(entry.why) });
    }
  }
  for (const entry of list(plan.restore)) {
    const noteId = resolve(entry?.note);
    if (noteId && trashed.has(noteId) && !taken.has(noteId)) {
      taken.add(noteId);
      suggestions.push({ key: `restore-${noteId}`, kind: "restore", noteId, why: why(entry.why) });
    }
  }
  for (const entry of list(plan.merge).slice(0, MAX_MERGES)) {
    const noteIds = [...new Set(list(entry?.notes).map(resolve))].filter((noteId) => noteId && live.has(noteId) && !taken.has(noteId));
    if (noteIds.length >= 2) {
      noteIds.forEach((noteId) => taken.add(noteId));
      suggestions.push({ key: `merge-${noteIds.join("-")}`, kind: "merge", noteIds, why: why(entry.why) });
    }
  }
  const folderByName = new Map(folders.map((folder) => [folder.name.trim().toLowerCase(), folder]));
  for (const entry of list(plan.folders).slice(0, MAX_FOLDERS)) {
    const name = typeof entry?.name === "string" ? entry.name.trim().slice(0, 60) : "";
    if (!name) {
      continue;
    }
    const existing = folderByName.get(name.toLowerCase()) ?? null;
    const noteIds = [...new Set(list(entry.notes).map(resolve))].filter((noteId) =>
      noteId && live.has(noteId) && !taken.has(noteId) && (live.get(noteId).folderId ?? null) !== (existing?.id ?? "none"));
    if (noteIds.length === 0 || (!existing && noteIds.length < 2)) {
      continue;
    }
    noteIds.forEach((noteId) => taken.add(noteId));
    suggestions.push({
      key: `folder-${name}`,
      kind: "folder",
      name: existing?.name ?? name,
      folderId: existing?.id ?? null,
      noteIds,
      why: why(entry.why),
    });
  }
  for (const entry of list(plan.tags)) {
    const noteId = resolve(entry?.note);
    const note = live.get(noteId);
    if (!note || trashed.has(noteId)) {
      continue;
    }
    const current = note.tags ?? [];
    const added = normalizeTags(list(entry.add)).filter((tag) => !current.includes(tag)).slice(0, MAX_TAGS_PER_SUGGESTION);
    if (added.length > 0 && !suggestions.some((suggestion) => suggestion.key === `tags-${noteId}`)) {
      suggestions.push({ key: `tags-${noteId}`, kind: "tags", noteId, added, tags: normalizeTags([...current, ...added]), why: why(entry.why) });
    }
  }
  return suggestions;
}

// The operations for the suggestions the user kept. `merged` maps a merge suggestion's key to
// the combined note's blocks JSON (written by the model, read into blocks in the renderer).
// A merged note goes where its first note was; the notes it replaces go to Trash.
export function suggestionsToOps(suggestions, { notes, merged = {} }) {
  const live = new Map(notes.map((note) => [note.id, note]));
  const ops = [];
  suggestions.forEach((suggestion, index) => {
    switch (suggestion.kind) {
      case "folder": {
        const folderRef = suggestion.folderId ?? `new-${index}`;
        if (!suggestion.folderId) {
          ops.push({ type: "createFolder", ref: folderRef, name: suggestion.name });
        }
        for (const noteId of suggestion.noteIds) {
          ops.push({ type: "move", noteId, folderId: folderRef });
        }
        break;
      }
      case "tags":
        ops.push({ type: "tags", noteId: suggestion.noteId, tags: suggestion.tags });
        break;
      case "merge": {
        const blocksJSON = merged[suggestion.key];
        if (!blocksJSON) {
          break;
        }
        ops.push({ type: "createNote", blocksJSON, folderId: live.get(suggestion.noteIds[0])?.folderId ?? null });
        for (const noteId of suggestion.noteIds) {
          ops.push({ type: "trash", noteId });
        }
        break;
      }
      case "trash":
        ops.push({ type: "trash", noteId: suggestion.noteId });
        break;
      case "restore":
        ops.push({ type: "restore", noteId: suggestion.noteId });
        break;
      default:
        break;
    }
  });
  return ops;
}

// How many notes a suggestion changes, for "Apply 7 changes".
export function countChanges(suggestions) {
  return suggestions.reduce((sum, suggestion) => sum + (suggestion.noteIds?.length ?? 1), 0);
}
