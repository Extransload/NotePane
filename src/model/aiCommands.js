// The AI commands in a note (docs/ai.md, "Commands"): what each asks the model, and how its
// answer is cleaned before it goes into the note. Apart from React and the editor so it can be
// tested.

import { HIDDEN_RULE } from "./aiRedact.js";

export const AI_COMMAND_IDS = ["summarize", "polish", "continue", "todos"];
// A request the user types into the AI box, over the selection or the whole note.
export const AI_ASK = "ask";

// The note's text the model sees at most. Beyond it the start (for Continue, the end) is kept.
export const AI_TEXT_LIMIT = 24000;

const SHARED_RULES = [
  "You work inside NotePane, a note-taking app.",
  "Write in the same language as the note. Keep names, numbers, links and code exactly as written.",
  "Answer with the result only: no preface, no explanation, no closing remark, no code fence around the whole answer.",
  HIDDEN_RULE,
];

const COMMANDS = {
  summarize: {
    system: [
      ...SHARED_RULES,
      "Summarize the text you are given as 3 to 5 short Markdown bullet points (\"- \"), most important first.",
      "Each bullet is one line. Do not add a heading.",
    ],
    user: (text) => `Summarize this:\n\n${text}`,
  },
  polish: {
    system: [
      ...SHARED_RULES,
      "Rewrite the text you are given so it reads clearly and naturally: fix spelling, grammar and awkward phrasing.",
      "Keep its meaning, its tone and its length roughly the same. Keep its Markdown structure (headings, lists, checkboxes) as it is.",
    ],
    user: (text) => `Polish this:\n\n${text}`,
  },
  continue: {
    system: [
      ...SHARED_RULES,
      "Continue the note from where it ends, in the same voice, style and format, for one to three short paragraphs or list items.",
      "Do not repeat any of the note. Start exactly where it stops.",
    ],
    user: (text) => `Continue this note:\n\n${text}`,
  },
  todos: {
    system: [
      ...SHARED_RULES,
      "List the action items in the text you are given as a Markdown checklist, one \"- [ ] \" line each, in the order they appear.",
      "Write each as a short task that starts with a verb. Include who or when only when the text says so.",
      "If there are none, answer with exactly NONE.",
    ],
    user: (text) => `Pull out the to-dos:\n\n${text}`,
  },
  ask: {
    system: [
      "You work inside NotePane, a note-taking app.",
      "Do what the person asks with the text they give you. When they ask for a change to the text, answer with the changed text; otherwise answer with what they asked for.",
      "You see only this text from one note; there is no way to upload files. If they ask about other notes or a folder, say in one sentence that AI chat (AI: Chat about notes in the command palette) reads several notes and folders.",
      "Unless they ask for another language, write in the language of the text. Keep names, numbers, links and code exactly as written.",
      "Use Markdown (lists, tables, headings, checkboxes) where it helps.",
      "Answer with the result only: no preface, no explanation, no closing remark, no code fence around the whole answer.",
      HIDDEN_RULE,
    ],
    user: (text, request) => `Request: ${request}\n\nText:\n${text}`,
  },
};

// Keeps `limit` characters of the text: the start, or the end (`fromEnd`) for Continue, which
// needs what comes right before the cursor.
export function clipText(text, limit = AI_TEXT_LIMIT, { fromEnd = false } = {}) {
  if (text.length <= limit) {
    return text;
  }
  return fromEnd ? `…${text.slice(text.length - limit)}` : `${text.slice(0, limit)}…`;
}

// { system, user } for one command over `text`. `inline`: the text is part of one line (a few
// words selected inside a paragraph), so a rewrite of it must stay one plain line. `request`:
// what the user typed, for `ask`.
export function buildAiPrompt(commandId, text, { inline = false, request = "" } = {}) {
  const command = COMMANDS[commandId];
  if (!command) {
    throw new TypeError(`Unknown AI command ${commandId}`);
  }
  const clipped = clipText(text, AI_TEXT_LIMIT, { fromEnd: commandId === "continue" });
  let rules = command.system;
  if (inline && commandId === "polish") {
    rules = [...rules, "The text is part of a single line: answer with plain text on one line, without Markdown."];
  } else if (inline && commandId === AI_ASK) {
    rules = [...rules, "The text is part of a single line: when you rewrite it, answer with plain text on one line."];
  }
  return { system: rules.join("\n"), user: command.user(clipped, request.trim()) };
}

// The answer as it goes into the note: without a fence the model put around all of it anyway,
// and without blank lines at either end. While it streams, a fence still open is left out too.
export function cleanAiAnswer(raw) {
  let text = String(raw ?? "");
  const fence = text.match(/^\s*```[^\n]*\n([\s\S]*?)(?:\n```\s*)?$/);
  if (fence) {
    text = fence[1];
  }
  return text.replace(/^\s*\n/, "").replace(/\s+$/, "");
}

// Whether a to-do answer found nothing.
export function isEmptyTodoAnswer(answer) {
  return /^\s*NONE\.?\s*$/i.test(answer);
}

// A to-do answer as checklist lines only: "* [ ]", "1. [ ]" and plain "- " items become "- [ ] ".
export function normalizeTodoAnswer(answer) {
  return answer
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const item = line.replace(/^(?:[-*+]|\d+[.)])\s+/, "").replace(/^\[[ xX]?\]\s*/, "");
      return `- [ ] ${item}`;
    })
    .join("\n");
}
