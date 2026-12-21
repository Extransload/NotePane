import { createExtension, getNodeById } from "@blocknote/core";
import { Plugin, Selection } from "@tiptap/pm/state";
import { computeCalloutDropPosition, findCalloutDropTarget, isBlockDrag } from "./callout.jsx";
import { isFileTransfer } from "./images.js";

// How far right of a line's start a dragged block or file has to be to land inside that line, as
// its first nested block: one nesting step, where a nested block's text starts.
const NEST_INDENT = 24;
const NEST_CURSOR_CLASS = "notepane-drop-cursor-nest";

// Blocks whose own drop rules apply: a callout's body (src/editor/callout.jsx), and the layout
// nodes of columns, which are not blocks.
const OWN_DROP_TYPES = new Set(["callout", "column", "columnList"]);
// The lines a file from outside nests under. Dropped under any other line it stays beside it, so a
// picture dropped in the middle of a page is not tucked into the paragraph above.
const FILE_NEST_TYPES = new Set(["bulletListItem", "numberedListItem", "checkListItem", "toggleListItem"]);

// Where the pointer was when a block drag started.
let blockDragStartX = null;

// How far right of the dragged block's start the pointer holds it: an image dragged by its middle is
// that far right of where the block itself is.
function grabOffset(view) {
  const dragged = view.nodeDOM(view.state.selection.from);
  const content = dragged instanceof Element ? dragged.querySelector(".bn-block-content") : null;
  if (!content || blockDragStartX === null) {
    return 0;
  }
  return Math.max(0, blockDragStartX - content.getBoundingClientRect().left);
}

// The line a drop at the pointer falls under: the innermost block line the pointer is over, in its
// lower half, or the line just above the gap the pointer is in.
function lineAbovePointer(view, clientX, clientY) {
  let over = null;
  let above = null;
  for (const content of view.dom.querySelectorAll(".bn-block-content")) {
    const rect = content.getBoundingClientRect();
    if (rect.height === 0 || clientX > rect.right) {
      continue;
    }
    if (rect.top <= clientY && clientY <= rect.bottom) {
      // Later lines in document order are nested deeper, so the innermost one wins.
      over = { content, rect };
    } else if (rect.bottom < clientY && (!above || rect.bottom >= above.rect.bottom)) {
      above = { content, rect };
    }
  }
  if (over) {
    return clientY >= over.rect.top + over.rect.height / 2 ? over : null;
  }
  return above;
}

/**
 * Where a block dragged under a line lands when it is held one nesting step right of that line's
 * start: first among its nested blocks, as in Notion. That works for a line without nested blocks
 * too, which ProseMirror's own drop never nests into. A file from outside nests so under a list
 * item. Null when the drop is not one.
 */
export function findNestDropTarget(view, event) {
  const isMove = isBlockDrag(view);
  if (!isMove && !isFileTransfer(event.dataTransfer)) {
    return null;
  }
  if (findCalloutDropTarget(view, event)) {
    return null;
  }
  const line = lineAbovePointer(view, event.clientX, event.clientY);
  // The dragged block's own start, not the pointer, has to be one step in.
  const left = event.clientX - (isMove ? grabOffset(view) : 0);
  if (!line || left < line.rect.left + NEST_INDENT) {
    return null;
  }
  const type = line.content.dataset.contentType;
  if (OWN_DROP_TYPES.has(type) || (!isMove && !FILE_NEST_TYPES.has(type))) {
    return null;
  }
  const blockId = line.content.closest(".bn-block-outer[data-id]")?.dataset.id;
  const found = blockId ? getNodeById(blockId, view.state.doc) : null;
  if (!found) {
    return null;
  }
  const { from, to } = view.state.selection;
  // Never into a block that is itself being dragged. A file moves no block.
  if (isMove && found.posBeforeNode >= from && found.posBeforeNode < to) {
    return null;
  }
  const afterLine = found.posBeforeNode + 1 + found.node.firstChild.nodeSize;
  const hasNested = found.node.childCount > 1;
  return { blockPos: found.posBeforeNode, hasNested, pos: hasNested ? afterLine + 1 : afterLine };
}

/** Puts `blocks` first among the nested blocks of a nest drop target; gives where they start. */
export function insertAtNestDropTarget(tr, target, blocks) {
  const blockPos = tr.mapping.map(target.blockPos);
  const block = tr.doc.nodeAt(blockPos);
  const afterLine = blockPos + 1 + block.firstChild.nodeSize;
  if (block.childCount > 1) {
    tr.insert(afterLine + 1, blocks);
  } else {
    tr.insert(afterLine, tr.doc.type.schema.nodes.blockGroup.create(null, blocks));
  }
  return afterLine + 1;
}

// Under a line without nested blocks, BlockNote draws the drop cursor along that line. Drawn from
// where a nested block's text starts instead, it shows the block will be nested.
function markNestCursor(view, isNest) {
  queueMicrotask(() => {
    view.dom.offsetParent
      ?.querySelector(":scope > .prosemirror-dropcursor-block")
      ?.classList.toggle(NEST_CURSOR_CLASS, isNest);
  });
}

/** The drop cursor hook: inside a callout, nested under a line, or where ProseMirror drops. */
export function computeEditorDropPosition(context) {
  const { view, event, defaultPosition } = context;
  if (findCalloutDropTarget(view, event)) {
    markNestCursor(view, false);
    return computeCalloutDropPosition(context);
  }
  const target = findNestDropTarget(view, event);
  markNestCursor(view, Boolean(target && !target.hasNested));
  return target ? { pos: target.pos, orientation: "block-horizontal" } : defaultPosition;
}

// A dragged block dropped as a nested block. A dropped file is placed in src/editor/fileInsertion.js.
export const NestDrop = createExtension(() => ({
  key: "notepaneNestDrop",
  mount({ root, signal }) {
    root.addEventListener("dragstart", (event) => {
      blockDragStartX = event.clientX;
    }, { capture: true, signal });
  },
  prosemirrorPlugins: [new Plugin({
    props: {
      handleDrop(view, event, slice, moved) {
        const target = findNestDropTarget(view, event);
        if (!target) {
          return false;
        }
        const { tr } = view.state;
        if (moved) {
          tr.deleteSelection();
        }
        const insertAt = insertAtNestDropTarget(tr, target, slice.content);
        // As ProseMirror's own drop does: the dropped block holds the selection and the view follows.
        tr.setSelection(Selection.near(tr.doc.resolve(insertAt), 1));
        tr.setMeta("uiEvent", "drop");
        view.focus();
        view.dispatch(tr.scrollIntoView());
        return true;
      },
    },
  })],
}))();
