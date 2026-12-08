import { createExtension } from "@blocknote/core";
import { Plugin } from "@tiptap/pm/state";

// In WebKit (the macOS app shell), ProseMirror ignores the first key pressed within half a second
// after a composition ends, because a Japanese or Chinese input method confirms its candidate with
// that Enter (inOrNearComposition in prosemirror-view). A Korean input method has no candidate to
// confirm: Enter ends the syllable and starts a new line, as it does in Chromium, where that
// composition ends after Enter's keydown. So after a composition that ended in Hangul, Enter goes
// to the editor's key handlers at once instead of needing a second press.
const IS_WEBKIT = typeof navigator !== "undefined" && /Apple Computer/.test(navigator.vendor);
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]/;
// prosemirror-view's window for the key it ignores.
const COMPOSITION_END_WINDOW_MS = 500;

export const HangulCompositionEnter = createExtension(() => {
  let hangulEndedAt = -Infinity;
  return {
    key: "notepane-hangul-composition-enter",
    prosemirrorPlugins: IS_WEBKIT ? [new Plugin({
      props: {
        handleDOMEvents: {
          compositionend(view, event) {
            hangulEndedAt = HANGUL.test(event.data || "") ? Date.now() : -Infinity;
            return false;
          },
          keydown(view, event) {
            if (
              event.key !== "Enter" ||
              event.isComposing ||
              event.keyCode === 229 ||
              Date.now() - hangulEndedAt >= COMPOSITION_END_WINDOW_MS
            ) {
              return false;
            }
            hangulEndedAt = -Infinity;
            if (!view.someProp("handleKeyDown", (handleKeyDown) => handleKeyDown(view, event))) {
              return false;
            }
            event.preventDefault();
            return true;
          },
        },
      },
    })] : [],
  };
})();
