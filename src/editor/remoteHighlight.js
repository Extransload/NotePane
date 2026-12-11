import { createExtension } from "@blocknote/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

// Blocks another device just changed, lit for a moment where they landed in the open editor
// (design 5.3; src/styles/sync.css `.is-remote-change`). The ids live in plugin state and render
// as node decorations, so the light survives the editor redrawing a block, and setting or
// clearing it never changes the document, the undo history or the save state.

const remoteHighlightKey = new PluginKey("notepaneRemoteHighlight");
// How long a changed block stays lit; the CSS animation fades within it.
const REMOTE_HIGHLIGHT_MS = 1800;

function decorate(doc, ids) {
  if (ids.size === 0) {
    return DecorationSet.empty;
  }
  const decorations = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "blockContainer" && ids.has(node.attrs.id)) {
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: "is-remote-change" }));
      // A changed block carries its children; they need no light of their own.
      return false;
    }
    return true;
  });
  return DecorationSet.create(doc, decorations);
}

const remoteHighlightPlugin = new Plugin({
  key: remoteHighlightKey,
  state: {
    init: () => ({ ids: new Set(), decorations: DecorationSet.empty }),
    apply(tr, value, _oldState, newState) {
      const meta = tr.getMeta(remoteHighlightKey);
      if (meta) {
        const ids = new Set(meta.ids);
        return { ids, decorations: decorate(newState.doc, ids) };
      }
      return tr.docChanged
        ? { ids: value.ids, decorations: decorate(newState.doc, value.ids) }
        : value;
    },
  },
  props: {
    decorations: (state) => remoteHighlightKey.getState(state)?.decorations ?? DecorationSet.empty,
  },
});

export const RemoteHighlight = createExtension({
  key: "notepaneRemoteHighlight",
  prosemirrorPlugins: [remoteHighlightPlugin],
});

const clearTimers = new WeakMap();

function setHighlighted(editor, ids) {
  const view = editor?.prosemirrorView;
  if (!view || view.isDestroyed) {
    return;
  }
  view.dispatch(view.state.tr.setMeta(remoteHighlightKey, { ids }).setMeta("addToHistory", false));
}

/** Lights the blocks with `ids` for a moment; a new call replaces the blocks lit before. */
export function highlightRemoteBlocks(editor, ids) {
  if (ids.length === 0) {
    return;
  }
  window.clearTimeout(clearTimers.get(editor));
  setHighlighted(editor, ids);
  clearTimers.set(editor, window.setTimeout(() => setHighlighted(editor, []), REMOTE_HIGHLIGHT_MS));
}
