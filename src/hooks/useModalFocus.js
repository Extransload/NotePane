import {
  useLayoutEffect,
  useState,
} from "react";
import {
  usePresenceContext,
} from "./usePresence.js";

const EDITOR_SELECTOR = ".sticky-body .bn-editor[contenteditable='true']";

/**
 * Moves focus into a modal overlay when it opens and gives it back when it starts to close: to the
 * element that held focus before, when it is still on the page, or else to the note's editor.
 * `getInitialFocus(root)` picks the element to focus; the root itself by default (give it
 * `tabIndex={-1}`). Focus taken elsewhere meanwhile (another overlay, a click outside) is left
 * alone.
 */
export function useModalFocus(rootRef, getInitialFocus = null) {
  const { isClosing } = usePresenceContext();
  // Read while rendering: once the overlay commits, the page behind may turn inert and drop focus.
  const [previousFocus] = useState(() => document.activeElement);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const target = getInitialFocus?.(root) ?? root;
    target?.focus({ preventScroll: true });
    // Runs once on open; getInitialFocus only matters then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    if (!isClosing) {
      return undefined;
    }
    restoreFocus(rootRef.current, previousFocus);
    return undefined;
  }, [isClosing, previousFocus, rootRef]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    return () => restoreFocus(root, previousFocus);
  }, [previousFocus, rootRef]);
}

function restoreFocus(root, previousFocus) {
  const active = document.activeElement;
  if (active && active !== document.body && !root?.contains(active)) {
    return;
  }
  const target = previousFocus?.isConnected && previousFocus !== document.body && !root?.contains(previousFocus)
    ? previousFocus
    : document.querySelector(EDITOR_SELECTOR);
  target?.focus({ preventScroll: true });
}
