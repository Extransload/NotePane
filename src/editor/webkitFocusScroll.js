import { createExtension } from "@blocknote/core";
import { Plugin } from "@tiptap/pm/state";

// WebKit (the macOS app shell) ignores `preventScroll` when the editor takes focus back: it scrolls
// the note to the DOM caret the editor had when it lost focus. ProseMirror's view.focus() passes
// `preventScroll` and writes its own selection only afterwards, so focusing the editor from a
// control that took focus away jumped the note to the old caret. A table handle's menu does this
// on open: the note scrolled the handle out of view, and the menu, which hides with its anchor,
// never showed. Here a focus with `preventScroll` puts back every scroll position it moved, which
// it does synchronously, before any frame is drawn, as Chromium leaves them.
const IS_WEBKIT = typeof navigator !== "undefined" && /Apple Computer/.test(navigator.vendor);

function keepScrollOnFocusView(view) {
  const editorDom = view.dom;
  editorDom.focus = function focusWithoutScroll(options) {
    if (!options?.preventScroll) {
      HTMLElement.prototype.focus.call(this, options);
      return;
    }
    const positions = [];
    for (let node = editorDom.parentElement; node; node = node.parentElement) {
      positions.push([node, node.scrollTop, node.scrollLeft]);
    }
    HTMLElement.prototype.focus.call(this, options);
    for (const [node, top, left] of positions) {
      if (node.scrollTop !== top) node.scrollTop = top;
      if (node.scrollLeft !== left) node.scrollLeft = left;
    }
  };
  return {
    destroy() {
      delete editorDom.focus;
    },
  };
}

export const WebKitFocusScroll = createExtension(() => ({
  key: "notepane-webkit-focus-scroll",
  prosemirrorPlugins: IS_WEBKIT ? [new Plugin({ view: keepScrollOnFocusView })] : [],
}))();
