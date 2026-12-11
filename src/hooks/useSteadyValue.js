import { useEffect, useRef, useState } from "react";

/**
 * `value`, taken only once it has held for `holdMs(next, shown)` milliseconds, so a state that
 * flickers (sync going busy for a moment after every save) shows as one steady state. A hold of
 * 0 takes the new value at once.
 */
export function useSteadyValue(value, holdMs) {
  const [shown, setShown] = useState(value);
  const holdRef = useRef(holdMs);
  holdRef.current = holdMs;
  useEffect(() => {
    if (value === shown) {
      return undefined;
    }
    const delay = holdRef.current(value, shown);
    if (delay <= 0) {
      setShown(value);
      return undefined;
    }
    const timer = window.setTimeout(() => setShown(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, shown]);
  return shown;
}

const BUSY = new Set(["uploading", "receiving"]);

/**
 * How long a sync glyph state must hold before it shows: work that ends within 0.7 s never
 * shows as busy, busy stays until 0.9 s pass without work, edits waiting for the typing to pause
 * ("pending") show only after 2.5 s so a quick edit leaves the check alone, and offline shows at
 * once.
 */
export function syncGlyphHoldMs(next, shown) {
  if (next === "offline" || shown === "offline") {
    return 0;
  }
  if (BUSY.has(next)) {
    return BUSY.has(shown) ? 400 : 700;
  }
  if (next === "pending" && !BUSY.has(shown)) {
    return 2500;
  }
  return BUSY.has(shown) ? 900 : 0;
}
