import { createExtension } from "@blocknote/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

// Blocks another device just changed, lit for a moment where they landed in the open editor
// (design 5.3; src/styles/sync.css `.is-remote-change`). The ids live in plugin state and render
// as node decorations, so the light survives the editor redrawing a block, and setting or
// clearing it never changes the document, the undo history or the save state.

const remoteHighlightKey = new PluginKey("notepaneRemoteHighlight");
// How long a changed block stays lit; the CSS animation fades within it. A reveal (a note opened
// after other devices changed it) lights its blocks one after another, REVEAL_STEP_MS apart.
const REMOTE_HIGHLIGHT_MS = 1800;
const REVEAL_MS = 2600;
const REVEAL_STEP_MS = 70;
// Past this many blocks the cascade stops getting longer.
const REVEAL_MAX_STEPS = 12;

// A decoration takes its style as CSS text.
function inlineStyle(properties) {
  return Object.entries(properties).map(([name, value]) => `${name}: ${value}`).join("; ");
}

function decorate(doc, lit) {
  if (lit.ids.size === 0) {
    return DecorationSet.empty;
  }
  const decorations = [];
  let order = 0;
  doc.descendants((node, pos) => {
    if (node.type.name === "blockContainer" && lit.ids.has(node.attrs.id)) {
      const attrs = lit.reveal
        ? { class: "is-remote-change is-remote-reveal", style: inlineStyle({ "--remote-order": Math.min(order, REVEAL_MAX_STEPS) }) }
        : { class: "is-remote-change" };
      decorations.push(Decoration.node(pos, pos + node.nodeSize, attrs));
      order += 1;
      // A changed block carries its children; they need no light of their own.
      return false;
    }
    return true;
  });
  return DecorationSet.create(doc, decorations);
}

const NOTHING_LIT = { ids: new Set(), reveal: false };

const remoteHighlightPlugin = new Plugin({
  key: remoteHighlightKey,
  state: {
    init: () => ({ lit: NOTHING_LIT, decorations: DecorationSet.empty }),
    apply(tr, value, _oldState, newState) {
      const meta = tr.getMeta(remoteHighlightKey);
      if (meta) {
        const lit = { ids: new Set(meta.ids), reveal: Boolean(meta.reveal) };
        return { lit, decorations: decorate(newState.doc, lit) };
      }
      return tr.docChanged
        ? { lit: value.lit, decorations: decorate(newState.doc, value.lit) }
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

function setHighlighted(editor, ids, reveal = false) {
  const view = editor?.prosemirrorView;
  if (!view || view.isDestroyed) {
    return;
  }
  view.dispatch(view.state.tr.setMeta(remoteHighlightKey, { ids, reveal }).setMeta("addToHistory", false));
}

/**
 * Lights the blocks with `ids` for a moment; a new call replaces the blocks lit before.
 * `reveal` lights them one after another, top to bottom, for a note just opened.
 */
export function highlightRemoteBlocks(editor, ids, { reveal = false } = {}) {
  if (ids.length === 0) {
    return;
  }
  window.clearTimeout(clearTimers.get(editor));
  setHighlighted(editor, ids, reveal);
  const duration = reveal ? REVEAL_MS + Math.min(ids.length, REVEAL_MAX_STEPS) * REVEAL_STEP_MS : REMOTE_HIGHLIGHT_MS;
  clearTimers.set(editor, window.setTimeout(() => setHighlighted(editor, []), duration));
}
