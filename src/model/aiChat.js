// The AI chat panel (docs/ai.md, "AI chat"): which notes a message sends, how the conversation is
// put to the model, and how the changes it proposes become cards and then the operations the
// main process applies (electron/noteBatch.cjs). Apart from React so it can be tested.
//
// The model sees only the notes the person attached (the open note, notes and folders picked
// with @), each in full as Markdown under a short id (n1, n2, …), and the names of the folders.
// It answers in words and may add change blocks: rewrite a note, write a new one, move a note to
// a folder, or move it to Trash. Nothing changes until the person applies a card.

import { HIDDEN_RULE } from "./aiRedact.js";

// Earlier messages sent with a new one; older ones stay on screen but are not sent again.
export const CHAT_HISTORY_LIMIT = 20;

export const CHANGE_KINDS = ["rewrite", "create", "move", "trash"];

function day(time) {
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : "";
}

function isLiveNote(note) {
  return Boolean(note) && !note.trashedAt && !note.versionOf;
}

/**
 * The notes a message sends, in order: the open note (while `includeCurrent`), then each
 * attachment, a folder standing for its notes in sidebar order. A note named twice goes once; a
 * note or folder that is gone is skipped.
 */
export function resolveChatNotes({ notes, attached, includeCurrent, currentNoteId }) {
  const live = notes.filter(isLiveNote);
  const byId = new Map(live.map((note) => [note.id, note]));
  const chosen = new Map();
  const add = (note) => {
    if (note && !chosen.has(note.id)) {
      chosen.set(note.id, note);
    }
  };
  if (includeCurrent) {
    add(byId.get(currentNoteId));
  }
  for (const entry of attached) {
    if (entry.kind === "note") {
      add(byId.get(entry.id));
    } else {
      live.filter((note) => note.folderId === entry.id).forEach(add);
    }
  }
  return [...chosen.values()];
}

/**
 * A rough token count for text, for the estimate before sending: about four characters a token
 * for Latin script and a little over one for Korean, Japanese and Chinese.
 */
export function estimateTokens(text) {
  let latin = 0;
  let other = 0;
  for (const char of String(text ?? "")) {
    if (char.charCodeAt(0) < 0x2e80) {
      latin += 1;
    } else {
      other += 1;
    }
  }
  return Math.ceil(latin / 4 + other / 1.5);
}

const CHAT_RULES = [
  "You are the AI chat inside NotePane, a note-taking app. You help the person with their notes: answer questions, summarize, compare, and propose changes.",
  "You can see only the notes given below, attached by the person. You cannot see any other note and there is no way to upload files. If they ask about notes you were not given, say they can add notes or folders to the chat by typing @.",
  "Unless they ask for another language, answer in the language they write in. Keep names, numbers, links and code exactly as written.",
  "When they ask you to change, rewrite, combine, write or organize notes, propose the changes as blocks after a short reply, one block per change:",
  "<rewrite note=\"n2\">\nthe whole new note in Markdown\n</rewrite>",
  "<new-note folder=\"Folder name\">\nthe whole new note in Markdown, starting with a \"# \" title line\n</new-note>",
  "<move note=\"n2\" folder=\"Folder name\"/>",
  "<trash note=\"n2\"/>",
  "A rewrite replaces the whole note, so write all of it, keep its first line (its title) as it is unless asked, and keep every fact, task, link and number unless asked to drop them. Keep checkbox states.",
  "folder: an existing folder's exact name, a new name to make that folder, or \"\" for no folder. Leave folder out of new-note for no folder.",
  "To combine notes, write one new-note with all of them and trash the ones it replaces.",
  "Do not put the blocks in code fences. Propose changes only when asked. Nothing changes until the person applies your blocks, so never say you changed a note; say what you propose.",
  HIDDEN_RULE,
];

function attribute(value) {
  return String(value ?? "").replace(/"/g, "'").replace(/\s+/g, " ").trim();
}

/**
 * The request for one message. `notes`: [{ ref, title, folder, edited, markdown }] as sent
 * (already held back); `folders`: every folder's name; `history`: [{ role, content }] of the
 * conversation so far, ending with the new message. The notes ride in the instructions, so each
 * message sends them as they are now.
 */
export function buildChatRequest({ notes, folders, history }) {
  const noteText = notes.length > 0
    ? notes.map((note) => [
        `<note id="${note.ref}" title="${attribute(note.title)}"${note.folder ? ` folder="${attribute(note.folder)}"` : ""}${note.edited ? ` edited="${note.edited}"` : ""}>`,
        note.markdown.trim(),
        "</note>",
      ].join("\n")).join("\n\n")
    : "No notes are attached.";
  const system = [
    ...CHAT_RULES,
    "",
    `Folders: ${folders.length > 0 ? folders.map((name) => `"${attribute(name)}"`).join(", ") : "none"}.`,
    "",
    "The attached notes:",
    noteText,
  ].join("\n");
  return { system, messages: history.slice(-CHAT_HISTORY_LIMIT) };
}

// A note as `buildChatRequest` takes it; `titleOf` and `markdown` are already held back.
export function describeChatNote(note, { ref, title, markdown, folders }) {
  return {
    ref,
    title,
    folder: folders.find((folder) => folder.id === note.folderId)?.name ?? null,
    edited: day(note.updatedAt),
    markdown,
  };
}

function readAttributes(text) {
  const values = {};
  for (const match of String(text ?? "").matchAll(/([a-z][\w-]*)\s*=\s*"([^"]*)"/gi)) {
    values[match[1].toLowerCase()] = match[2];
  }
  return values;
}

// A code fence the model put around a block anyway.
function stripFence(markdown) {
  const text = markdown.replace(/^\s*\n/, "").replace(/\s+$/, "");
  const fenced = text.match(/^```[\w-]*\n([\s\S]*?)\n```$/);
  return fenced ? fenced[1] : text;
}

const BLOCK = /<(rewrite|new-note)\b([^>]*)>([\s\S]*?)<\/\1\s*>|<(move|trash)\b([^>]*?)\/?>/gi;
const OPENING = /<(rewrite|new-note)\b[^>]*>?/i;

/**
 * The answer as parts in order: { type: "text", text } and { type: "change", change }, where a
 * change is { key, kind: "rewrite" | "create" | "move" | "trash", noteId?, folder?, markdown? }.
 * `refs` maps the short ids the message sent to note ids; a block naming another id, or with
 * nothing in it, is left out. While the answer is still coming, a block not yet closed shows as
 * { type: "pending" } after the text before it.
 */
export function parseChatAnswer(raw, refs) {
  const text = String(raw ?? "");
  const parts = [];
  const pushText = (value) => {
    const trimmed = value.replace(/\n?```[\w-]*\s*$/, "").replace(/^\s*```\s*\n?/, "").trim();
    if (trimmed) {
      parts.push({ type: "text", text: trimmed });
    }
  };
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(BLOCK)) {
    pushText(text.slice(last, match.index));
    last = match.index + match[0].length;
    const kind = (match[1] ?? match[4]).toLowerCase();
    const attrs = readAttributes(match[2] ?? match[5]);
    const noteId = attrs.note ? refs[attrs.note] ?? null : null;
    const key = `c${index}`;
    index += 1;
    if (kind === "rewrite") {
      const markdown = stripFence(match[3]);
      if (noteId && markdown.trim()) {
        parts.push({ type: "change", change: { key, kind: "rewrite", noteId, markdown } });
      }
    } else if (kind === "new-note") {
      const markdown = stripFence(match[3]);
      if (markdown.trim()) {
        parts.push({ type: "change", change: { key, kind: "create", folder: (attrs.folder ?? "").trim(), markdown } });
      }
    } else if (kind === "move") {
      if (noteId && "folder" in attrs) {
        parts.push({ type: "change", change: { key, kind: "move", noteId, folder: attrs.folder.trim() } });
      }
    } else if (noteId) {
      parts.push({ type: "change", change: { key, kind: "trash", noteId } });
    }
  }
  const rest = text.slice(last);
  const open = rest.search(OPENING);
  if (open === -1) {
    pushText(rest);
  } else {
    pushText(rest.slice(0, open));
    parts.push({ type: "pending" });
  }
  return parts;
}

export function chatChanges(parts) {
  return parts.filter((part) => part.type === "change").map((part) => part.change);
}

// The first "# " line of a new note's Markdown, for its card.
export function markdownTitle(markdown) {
  const line = String(markdown ?? "").split("\n").find((entry) => entry.trim());
  return line ? line.replace(/^#{1,6}\s+/, "").trim() : "";
}

/**
 * The operations for the changes the person applies. `notes`: the live notes now; `folders`:
 * { id, name }; `toBlocksJSON(markdown)` makes a note's blocks. A folder named by a change that
 * no folder has is made once, first. A change whose note is gone, or that changes nothing, is
 * left out.
 */
export function chatChangesToOps(changes, { notes, folders, toBlocksJSON }) {
  const byId = new Map(notes.filter(isLiveNote).map((note) => [note.id, note]));
  const folderByName = new Map(folders.map((folder) => [folder.name.trim().toLocaleLowerCase(), folder.id]));
  const created = new Map();
  const folderOps = [];
  const folderIdFor = (name) => {
    const trimmed = String(name ?? "").trim();
    if (!trimmed) {
      return null;
    }
    const key = trimmed.toLocaleLowerCase();
    if (folderByName.has(key)) {
      return folderByName.get(key);
    }
    if (!created.has(key)) {
      const ref = `chat-folder-${created.size + 1}`;
      created.set(key, ref);
      folderOps.push({ type: "createFolder", ref, name: trimmed });
    }
    return created.get(key);
  };
  const ops = [];
  for (const change of changes) {
    const note = change.noteId ? byId.get(change.noteId) : null;
    if (change.kind === "rewrite" && note) {
      ops.push({ type: "rewrite", noteId: note.id, blocksJSON: toBlocksJSON(change.markdown), markdown: change.markdown });
    } else if (change.kind === "create") {
      ops.push({ type: "createNote", blocksJSON: toBlocksJSON(change.markdown), folderId: folderIdFor(change.folder) });
    } else if (change.kind === "move" && note) {
      const folderId = folderIdFor(change.folder);
      if (folderId !== (note.folderId ?? null)) {
        ops.push({ type: "move", noteId: note.id, folderId });
      }
    } else if (change.kind === "trash" && note) {
      ops.push({ type: "trash", noteId: note.id });
    }
  }
  // Trash goes last, after any note it is folded into is written.
  const ordered = [...ops.filter((op) => op.type !== "trash"), ...ops.filter((op) => op.type === "trash")];
  return [...folderOps, ...ordered];
}
