import { createExtension } from "@blocknote/core";
import { getBlocksForClipboard } from "./blocks.js";

// A block without its ID, nested blocks included, so the copy gets IDs of its own.
function withoutIds({ id: _id, children, ...block }) {
  return { ...block, children: (children ?? []).map(withoutIds) };
}

/** Puts a copy of `blocks` right after the last of them, as one undo step, as Notion's Duplicate. */
export function duplicateBlocks(editor, blocks) {
  if (!blocks.length) {
    return;
  }
  editor.insertBlocks(blocks.map(withoutIds), blocks.at(-1), "after");
}

// Mod+D duplicates the selected blocks or the image, file or other block selected by a click, and
// otherwise the line the caret is in.
export const DuplicateBlockKey = createExtension(() => ({
  key: "notepaneDuplicateBlock",
  keyboardShortcuts: {
    "Mod-d": ({ editor }) => {
      const selected = getBlocksForClipboard(editor);
      duplicateBlocks(editor, selected.length ? selected : [editor.getTextCursorPosition().block]);
      return true;
    },
  },
}))();
