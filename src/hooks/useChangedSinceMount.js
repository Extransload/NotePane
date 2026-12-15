import { useRef } from "react";

/**
 * Whether `value` has changed since this component mounted. The tabs window remounts its header
 * on every note switch (StickyEditor is keyed by the note id), so an animation that marks a
 * change plays only once this is true, not again with each note opened.
 */
export function useChangedSinceMount(value) {
  const mountedWith = useRef(value);
  const changed = useRef(false);
  if (!Object.is(value, mountedWith.current)) {
    changed.current = true;
  }
  return changed.current;
}
