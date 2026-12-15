// The AI commands in a note (docs/ai.md, "Commands"): what each asks the model, and how its
// answer is cleaned before it goes into the note. Apart from React and the editor so it can be
// tested.

export const AI_COMMAND_IDS = ["summarize", "polish", "continue", "todos"];

// The note's text the model sees at most. Beyond it the start (for Continue, the end) is kept.
export const AI_TEXT_LIMIT = 24000;

const SHARED_RULES = [
  "You work inside NotePane, a note-taking app.",
  "Write in the same language as the note. Keep names, numbers, links and code exactly as written.",
  "Answer with the result only: no preface, no explanation, no closing remark, no code fence around the whole answer.",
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
// words selected inside a paragraph), so a rewrite of it must stay one plain line.
export function buildAiPrompt(commandId, text, { inline = false } = {}) {
  const command = COMMANDS[commandId];
  if (!command) {
    throw new TypeError(`Unknown AI command ${commandId}`);
  }
  const clipped = clipText(text, AI_TEXT_LIMIT, { fromEnd: commandId === "continue" });
  const rules = inline && commandId === "polish"
    ? [...command.system, "The text is part of a single line: answer with plain text on one line, without Markdown."]
    : command.system;
  return { system: rules.join("\n"), user: command.user(clipped) };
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
