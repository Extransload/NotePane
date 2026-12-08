import { createExtension } from "@blocknote/core";
import { Plugin, Selection } from "@tiptap/pm/state";
import { isAppleRuntime } from "../model/keyboardShortcuts.js";

// On macOS a bare Home or End is scrollToBeginningOfDocument / scrollToEndOfDocument. Chromium
// scrolls the focused editor's scroll chain (its scrollers, then the document), and only when none
// of them can scroll that way does it move the caret to the start or end of its visual line.
// WebKit (the macOS app shell) only scrolls, so in a note that fits the window Home and End would
// do nothing. Here WebKit falls back as Chromium does; where something can scroll, the key keeps its
// native scroll. Shift+Home and Shift+End extend to the note's start and end in both engines.
const IS_WEBKIT = typeof navigator !== "undefined" && /Apple Computer/.test(navigator.vendor);
const USER_SCROLLABLE = new Set(["auto", "scroll", "overlay"]);

// Whether an element the user can scroll has room to scroll up (Home) or down (End).
const canScroll = (element, up) => {
  const room = up
    ? element.scrollTop
    : element.scrollHeight - element.clientHeight - element.scrollTop;
  return room >= 1;
};

const canScrollChain = (editorView, up) => {
  const ownerDocument = editorView.dom.ownerDocument;
  const root = ownerDocument.scrollingElement;
  for (let element = editorView.dom; element && element !== root; element = element.parentElement) {
    const { overflowY } = ownerDocument.defaultView.getComputedStyle(element);
    if (USER_SCROLLABLE.has(overflowY) && canScroll(element, up)) {
      return true;
    }
  }
  if (!root) {
    return false;
  }
  const { overflowY } = ownerDocument.defaultView.getComputedStyle(root);
  return overflowY !== "hidden" && overflowY !== "clip" && canScroll(root, up);
};

export const LineBoundaryKeys = createExtension(() => ({
  key: "notepane-line-boundary-keys",
  prosemirrorPlugins: IS_WEBKIT && isAppleRuntime() ? [new Plugin({
    props: {
      handleKeyDown(view, event) {
        if (
          (event.key !== "Home" && event.key !== "End") ||
          event.shiftKey ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.isComposing
        ) {
          return false;
        }
        const home = event.key === "Home";
        const domSelection = view.dom.ownerDocument.getSelection();
        if (!domSelection?.focusNode || canScrollChain(view, home)) {
          return false;
        }
        // The browser's own line move: the visual line, and a caret at a soft wrap's line end after
        // End, which ProseMirror leaves in place because the selection it sets is the same. The
        // selection is taken up at once and scrolled into view, as Chromium reveals its moved caret.
        domSelection.modify("move", home ? "backward" : "forward", "lineboundary");
        if (!view.dom.contains(domSelection.focusNode)) {
          return true;
        }
        const $head = view.state.doc.resolve(view.posAtDOM(domSelection.focusNode, domSelection.focusOffset));
        view.dispatch(view.state.tr.setSelection(Selection.near($head)).scrollIntoView());
        return true;
      },
    },
  })] : [],
}))();
