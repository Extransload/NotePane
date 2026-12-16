// The AI chat panel (docs/ai.md, "AI chat"): which notes a message sends, how the conversation is
// put to the model, the tools it looks through the notes with, and how the changes it proposes
// become cards and then the operations the main process applies (electron/noteBatch.cjs). Apart
// from React so it can be tested.
//
// The model gets the notes the person attached (the open note, notes and folders picked with @)
// in full as Markdown under short ids (n1, n2, …), and the folder names. With access to all notes
// (the default) it may also call tools, one round at a time: list notes, search them, and read
// some in full. Notes in Trash stay out of reach. It answers in words and may add change blocks:
// rewrite a note it has read, write a new one, move a note to a folder, or move it to Trash.
// Nothing changes until the person applies a card.

import { HIDDEN_RULE } from "./aiRedact.js";
import { normalizeSearchText } from "./search.js";

// Earlier messages sent with a new one; older ones stay on screen but are not sent again.
export const CHAT_HISTORY_LIMIT = 20;
// Tool rounds one answer may take before it must answer.
export const CHAT_TOOL_ROUNDS = 6;
// What one tool result may carry: notes listed, search hits, and characters read.
const LIST_LIMIT = 200;
const SEARCH_LIMIT = 30;
const READ_NOTE_LIMIT = 20000;
const READ_TOTAL_LIMIT = 60000;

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

const INTRO_RULES = [
  "You are the AI chat inside NotePane, a note-taking app. You help the person with their notes: answer questions, find notes, summarize, compare, and propose changes.",
  "Unless they ask for another language, answer in the language they write in. Keep names, numbers, links and code exactly as written. Use Markdown where it helps.",
];

const ATTACHED_ONLY_RULES = [
  "You can see only the notes given below, attached by the person. You cannot see any other note and there is no way to upload files. If they ask about notes you were not given, say they can add notes or folders to the chat by typing @, or let you look through all notes from the access menu under the field.",
];

const TOOL_RULES = [
  "Besides the attached notes below, you can look through all of the person's notes (not those in Trash) with tools. To call tools, write only the calls, one per line, and stop; the results come back in the next message, inside <tool-result> tags:",
  "<tool name=\"list_notes\">{\"folder\": \"Folder name\"}</tool>   every note's id, title, folder, tags, last edit and length; leave folder out for all notes, \"\" for notes in no folder",
  "<tool name=\"search_notes\">{\"query\": \"words\"}</tool>   notes whose title or text has every word, with a snippet",
  "<tool name=\"read_notes\">{\"notes\": [\"n3\", \"n4\"]}</tool>   the full text of those notes",
  `Find what you need yourself instead of asking the person to attach notes. Use up to ${CHAT_TOOL_ROUNDS} rounds of calls, then answer. Read a note in full before you rewrite it or say what it contains. Never invent note ids: use the ids the tools and the attached notes give.`,
];

const CHAT_RULES = [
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
 * conversation so far, ending with the new message (and, within one answer, its tool rounds).
 * The notes ride in the instructions, so each message sends them as they are now. `tools`: the
 * model may look through every note (access "all").
 */
export function buildChatRequest({ notes, folders, history, tools = false }) {
  const noteText = notes.length > 0
    ? notes.map((note) => [
        `<note id="${note.ref}" title="${attribute(note.title)}"${note.folder ? ` folder="${attribute(note.folder)}"` : ""}${note.edited ? ` edited="${note.edited}"` : ""}>`,
        note.markdown.trim(),
        "</note>",
      ].join("\n")).join("\n\n")
    : "No notes are attached.";
  const system = [
    ...INTRO_RULES,
    ...(tools ? TOOL_RULES : ATTACHED_ONLY_RULES),
    ...CHAT_RULES,
    "",
    `Folders: ${folders.length > 0 ? folders.map((name) => `"${attribute(name)}"`).join(", ") : "none"}.`,
    "",
    "The attached notes:",
    noteText,
  ].join("\n");
  return { system, messages: history.slice(-CHAT_HISTORY_LIMIT) };
}

// ---------------------------------------------------------------------------
// Tools.

const TOOL_CALL = /<tool\s+name\s*=\s*"([\w-]+)"\s*>([\s\S]*?)<\/tool\s*>/gi;

/**
 * The tool calls in an answer, in order: [{ name, args }]. Arguments that are not a JSON object
 * read as {}; the tool then says what it needed.
 */
export function parseToolCalls(raw) {
  const calls = [];
  for (const match of String(raw ?? "").matchAll(TOOL_CALL)) {
    let args = {};
    try {
      const value = JSON.parse(match[2].trim() || "{}");
      args = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch {
      args = {};
    }
    calls.push({ name: match[1].toLowerCase(), args });
  }
  return calls;
}

/**
 * The short ids notes get through one conversation: a note keeps its id once given, so a block
 * an earlier answer wrote still names it. `known`: { ref: noteId } from earlier messages.
 */
export function createRefBook(known = {}) {
  const byNote = new Map();
  const byRef = new Map();
  let next = 1;
  for (const [ref, noteId] of Object.entries(known)) {
    if (!byNote.has(noteId)) {
      byNote.set(noteId, ref);
    }
    byRef.set(ref, noteId);
    const number = Number.parseInt(ref.slice(1), 10);
    if (Number.isFinite(number) && number >= next) {
      next = number + 1;
    }
  }
  const refs = {};
  return {
    refFor(noteId) {
      let ref = byNote.get(noteId);
      if (!ref) {
        ref = `n${next}`;
        next += 1;
        byNote.set(noteId, ref);
        byRef.set(ref, noteId);
      }
      refs[ref] = noteId;
      return ref;
    },
    noteFor(ref) {
      return byRef.get(ref) ?? null;
    },
    // The ids given out (or looked up) in this answer.
    refs,
  };
}

function noteLine(note, { ref, title, folders, length }) {
  const folder = folders.find((entry) => entry.id === note.folderId)?.name;
  return [
    ref,
    attribute(title),
    folder ? `folder "${attribute(folder)}"` : "no folder",
    note.tags?.length ? `tags ${note.tags.map((tag) => `#${tag}`).join(" ")}` : "",
    note.updatedAt ? `edited ${day(note.updatedAt)}` : "",
    `${length.toLocaleString("en-US")} chars`,
  ].filter(Boolean).join(" | ");
}

function snippetAround(text, words) {
  const flat = text.replace(/\s+/g, " ").trim();
  const lower = normalizeSearchText(flat);
  const at = words.map((word) => lower.indexOf(word)).filter((index) => index >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, at - 60);
  const end = Math.min(flat.length, at + 140);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

/**
 * Runs one tool call over the live notes. `book`: the conversation's ids; `titleOf(note)`,
 * `textOf(note)` (plain text) and `markdownOf(note)` (async) give what is sent, already held
 * back. Returns { result (the text the model gets), step: { name, label, detail }, read (the
 * ids whose full text went, which a rewrite may then name) }.
 */
export async function runChatTool(call, { notes, folders, book, titleOf, textOf, markdownOf }) {
  const live = notes.filter(isLiveNote);
  const wrap = (body, extra = "") => `<tool-result name="${call.name}"${extra}>\n${body}\n</tool-result>`;
  const step = (label, detail = "") => ({ name: call.name, label, detail });
  if (call.name === "list_notes") {
    const folderName = typeof call.args.folder === "string" ? call.args.folder.trim() : null;
    let chosen = live;
    let label = "Listed all notes";
    if (folderName !== null) {
      const folder = folders.find((entry) => normalizeSearchText(entry.name) === normalizeSearchText(folderName));
      if (folderName && !folder) {
        return { result: wrap(`No folder is called "${attribute(folderName)}".`), step: step(`Looked for the folder ${folderName}`, "not found"), read: [] };
      }
      chosen = live.filter((note) => (note.folderId ?? null) === (folder?.id ?? null));
      label = folder ? `Listed notes in ${folder.name}` : "Listed notes in no folder";
    }
    const lines = chosen.slice(0, LIST_LIMIT).map((note) => noteLine(note, {
      ref: book.refFor(note.id),
      title: titleOf(note),
      folders,
      length: textOf(note).length,
    }));
    const more = chosen.length > LIST_LIMIT ? `\n…and ${chosen.length - LIST_LIMIT} more; narrow down with a folder or a search.` : "";
    return {
      result: wrap(lines.length > 0 ? `${lines.join("\n")}${more}` : "No notes."),
      step: step(label, chosen.length === 1 ? "1 note" : `${chosen.length} notes`),
      read: [],
    };
  }
  if (call.name === "search_notes") {
    const query = typeof call.args.query === "string" ? call.args.query.trim() : "";
    const words = normalizeSearchText(query).split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      return { result: wrap("search_notes needs a query."), step: step("Searched", "no query"), read: [] };
    }
    const hits = live.map((note) => {
      const title = titleOf(note);
      const text = textOf(note);
      const haystack = normalizeSearchText(`${title}\n${text}`);
      if (!words.every((word) => haystack.includes(word))) {
        return null;
      }
      const inTitle = words.filter((word) => normalizeSearchText(title).includes(word)).length;
      return { note, title, text, score: inTitle * 10 + words.reduce((sum, word) => sum + haystack.split(word).length - 1, 0) };
    }).filter(Boolean).sort((a, b) => b.score - a.score);
    const lines = hits.slice(0, SEARCH_LIMIT).map((hit) => `${noteLine(hit.note, {
      ref: book.refFor(hit.note.id),
      title: hit.title,
      folders,
      length: hit.text.length,
    })}\n  ${snippetAround(hit.text, words)}`);
    const more = hits.length > SEARCH_LIMIT ? `\n…and ${hits.length - SEARCH_LIMIT} more.` : "";
    return {
      result: wrap(lines.length > 0 ? `${lines.join("\n")}${more}` : "No note matches.", ` query="${attribute(query)}"`),
      step: step(`Searched “${query}”`, hits.length === 1 ? "1 note" : `${hits.length} notes`),
      read: [],
    };
  }
  if (call.name === "read_notes") {
    const asked = Array.isArray(call.args.notes) ? call.args.notes.map(String) : [];
    const byId = new Map(live.map((note) => [note.id, note]));
    const parts = [];
    const read = [];
    const missing = [];
    let total = 0;
    for (const ref of asked) {
      const note = byId.get(book.noteFor(ref));
      if (!note) {
        missing.push(ref);
        continue;
      }
      book.refFor(note.id);
      if (total >= READ_TOTAL_LIMIT) {
        parts.push(`<note id="${ref}">Not read: this result is full. Read it in another call.</note>`);
        continue;
      }
      const markdown = (await markdownOf(note)).trim();
      const room = Math.min(READ_NOTE_LIMIT, READ_TOTAL_LIMIT - total);
      const cut = markdown.length > room;
      const body = cut ? `${markdown.slice(0, room)}\n[cut: ${markdown.length - room} more characters; do not rewrite this note]` : markdown;
      total += body.length;
      if (!cut) {
        read.push(ref);
      }
      const folder = folders.find((entry) => entry.id === note.folderId)?.name;
      parts.push(`<note id="${ref}" title="${attribute(titleOf(note))}"${folder ? ` folder="${attribute(folder)}"` : ""} edited="${day(note.updatedAt)}">\n${body}\n</note>`);
    }
    if (missing.length > 0) {
      parts.push(`No note has the id ${missing.join(", ")}. Use ids from list_notes or search_notes.`);
    }
    const count = asked.length - missing.length;
    return {
      result: wrap(parts.length > 0 ? parts.join("\n\n") : "read_notes needs note ids."),
      step: step(count === 1 ? "Read 1 note" : `Read ${count} notes`),
      read,
    };
  }
  return {
    result: wrap(`There is no tool called ${call.name}. The tools are list_notes, search_notes and read_notes.`),
    step: step(`Unknown tool ${call.name}`),
    read: [],
  };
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
const OPENING = /<(rewrite|new-note|tool)\b[^>]*>?/i;

/**
 * The answer as parts in order: { type: "text", text } and { type: "change", change }, where a
 * change is { key, kind: "rewrite" | "create" | "move" | "trash", noteId?, folder?, markdown? }.
 * `refs` maps the short ids the message sent to note ids; a block naming another id, or with
 * nothing in it, is left out, and so is a rewrite of a note whose full text the model did not
 * get (`readable`, the ids it may rewrite; null for any). Tool calls are not shown. While the
 * answer is still coming, a block not yet closed shows as { type: "pending" } after the text
 * before it.
 */
export function parseChatAnswer(raw, refs, readable = null) {
  const text = String(raw ?? "").replace(TOOL_CALL, "");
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
      if (noteId && markdown.trim() && (!readable || readable.includes(attrs.note))) {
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
