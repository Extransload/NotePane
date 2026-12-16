// Where an AI command reads from and where its answer goes in the open note (docs/ai.md,
// "Commands"). Read once when the command starts; applied once, in one undo step, when the user
// accepts the answer. Block ids, not positions, say where, so typing elsewhere or another
// device's edit arriving meanwhile does not move the answer.

import { getSelectedBlocks } from "./blockSelection.js";
import { highlightRemoteBlocks } from "./remoteHighlight.js";
import { isEmptyTodoAnswer, normalizeTodoAnswer } from "../model/aiCommands.js";

function isEmptyParagraph(block) {
  return block?.type === "paragraph" && (!block.content || block.content.length === 0) && block.children.length === 0;
}

// Text selected inside one line: { from, to, text }, or null when the selection is empty, spans
// blocks, or is the line's whole text (that is a block of its own then).
function inlineSelection(editor) {
  const selection = editor.prosemirrorView?.state.selection;
  if (!selection || selection.empty || !selection.$from || !selection.$to) {
    return null;
  }
  const { $from, $to } = selection;
  if ($from.parent !== $to.parent || !$from.parent.isTextblock) {
    return null;
  }
  if ($from.parentOffset === 0 && $to.parentOffset === $from.parent.content.size) {
    return null;
  }
  const text = selection.$from.doc.textBetween(selection.from, selection.to, "\n");
  return text.trim() ? { from: selection.from, to: selection.to, text } : null;
}

// The top-level blocks from the note's start through the one holding `blockId`.
function blocksThrough(document, blockId) {
  const contains = (block) => block.id === blockId || block.children.some(contains);
  const index = document.findIndex(contains);
  return index === -1 ? document : document.slice(0, index + 1);
}

// What a command works on, read from the editor now:
// { scope: "selection" | "block" | "note" | "before-cursor", text, inline?, from?, to?,
//   blockIds, anchorId, placement: "replace" | "after" | "top", docAtStart }
export function readAiTarget(editor, commandId) {
  const docAtStart = editor.prosemirrorState.doc;
  const cursorBlock = editor.getTextCursorPosition().block;
  const inline = inlineSelection(editor);
  const selectedBlocks = inline ? [] : getSelectedBlocks(editor);
  const hasBlockSelection = selectedBlocks.length > 1
    || (selectedBlocks.length === 1 && !editor.prosemirrorView.state.selection.empty);

  if (commandId === "continue") {
    const before = editor.blocksToMarkdownLossy(blocksThrough(editor.document, cursorBlock.id));
    return {
      scope: "before-cursor",
      text: before,
      blockIds: [cursorBlock.id],
      anchorId: cursorBlock.id,
      placement: isEmptyParagraph(cursorBlock) ? "replace" : "after",
      docAtStart,
    };
  }

  if (inline) {
    return {
      scope: "selection",
      text: inline.text,
      inline: true,
      from: inline.from,
      to: inline.to,
      blockIds: [cursorBlock.id],
      anchorId: cursorBlock.id,
      placement: commandId === "polish" ? "replace" : "after",
      docAtStart,
    };
  }

  if (hasBlockSelection) {
    const ids = selectedBlocks.map((block) => block.id);
    return {
      scope: "selection",
      text: editor.blocksToMarkdownLossy(selectedBlocks),
      blockIds: ids,
      anchorId: ids.at(-1),
      placement: commandId === "polish" ? "replace" : "after",
      docAtStart,
    };
  }

  if (commandId === "polish") {
    // Nothing selected: the line the cursor is on.
    return {
      scope: "block",
      text: editor.blocksToMarkdownLossy([cursorBlock]),
      blockIds: [cursorBlock.id],
      anchorId: cursorBlock.id,
      placement: "replace",
      docAtStart,
    };
  }

  // Nothing selected: the whole note. A summary goes at the top (under a leading heading, which
  // is the note's title), to-dos where the cursor is.
  const document = editor.document;
  const leadingHeading = document[0]?.type === "heading" ? document[0] : null;
  return {
    scope: "note",
    text: editor.blocksToMarkdownLossy(document),
    blockIds: document.map((block) => block.id),
    anchorId: commandId === "summarize" ? leadingHeading?.id ?? document[0]?.id : cursorBlock.id,
    placement: commandId === "summarize" ? (leadingHeading ? "after" : "top") : "after",
    docAtStart,
  };
}

// Whether the text a command read can be found as it was, now that it is time to apply the answer.
export function isAiTargetIntact(editor, target) {
  if (target.inline) {
    const { doc } = editor.prosemirrorState;
    return target.to <= doc.content.size && doc.textBetween(target.from, target.to, "\n") === target.text;
  }
  return target.blockIds.every((id) => editor.getBlock(id));
}

// The answer as blocks for this command: a checklist for to-dos, else the Markdown as written.
function answerBlocks(editor, commandId, answer) {
  const markdown = commandId === "todos" ? normalizeTodoAnswer(answer) : answer;
  return editor.tryParseMarkdownToBlocks(markdown);
}

// AI chat's Insert: an answer's Markdown goes under the block the cursor was last in, in one undo
// step, lit for a moment. Returns how many blocks went in.
export function insertAnswerAtCursor(editor, markdown) {
  const anchorId = editor.getTextCursorPosition()?.block?.id ?? editor.document.at(-1)?.id;
  const ids = applyAiAnswer(editor, { placement: "after", anchorId }, "ask", markdown);
  highlightRemoteBlocks(editor, ids, { reveal: true });
  return ids.length;
}

// Puts the accepted answer into the note in one undo step and returns the ids of the blocks it
// added or changed (to light them up). Nothing is applied for an empty answer or "no to-dos".
export function applyAiAnswer(editor, target, commandId, answer) {
  const text = answer.trim();
  if (!text || (commandId === "todos" && isEmptyTodoAnswer(text))) {
    return [];
  }
  if (target.inline && target.placement === "replace") {
    editor.transact((tr) => {
      tr.insertText(text.replace(/\s*\n\s*/g, " "), target.from, target.to);
    });
    return [target.anchorId];
  }
  const blocks = answerBlocks(editor, commandId, text);
  if (blocks.length === 0) {
    return [];
  }
  let inserted = [];
  editor.transact(() => {
    if (target.placement === "replace") {
      inserted = editor.replaceBlocks(target.blockIds, blocks).insertedBlocks;
    } else if (target.placement === "top") {
      inserted = editor.insertBlocks(blocks, editor.document[0], "before");
    } else {
      const anchor = editor.getBlock(target.anchorId) ?? editor.document.at(-1);
      inserted = editor.insertBlocks(blocks, anchor, "after");
    }
  });
  const last = inserted.at(-1);
  if (last) {
    editor.setTextCursorPosition(last, "end");
  }
  return inserted.map((block) => block.id);
}
