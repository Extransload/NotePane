import {
  useLayoutEffect,
  useState,
} from "react";

/**
 * The stage of the tabs sidebar as it slides between its width and the compact rail:
 * "expanded", "collapsing", "compact" or "expanding". Its width follows `isCompact` at once; the
 * compact structure (one column of icons, no labels) waits for the width to settle. Collapsing
 * fades the labels out while the width shrinks, then lays the rail out; expanding lays the full
 * sidebar out at once, labels hidden, and fades them in once the width has grown
 * (src/styles/motion.css). With no width transition to wait for (reduced motion, a drag on the
 * resize handle) a stage settles at once.
 */
export function useSidebarStage(isCompact, sidebarRef) {
  const [stage, setStage] = useState(isCompact ? "compact" : "expanded");
  const isMoving = stage === "collapsing" || stage === "expanding";

  // Adjusted while rendering, so the first frame of a toggle already has the new stage.
  let currentStage = stage;
  if (isCompact && (stage === "expanded" || stage === "expanding")) {
    currentStage = "collapsing";
  } else if (!isCompact && (stage === "compact" || stage === "collapsing")) {
    currentStage = "expanding";
  }
  if (currentStage !== stage) {
    setStage(currentStage);
  }

  useLayoutEffect(() => {
    if (!isMoving) {
      return undefined;
    }

    const settledStage = stage === "collapsing" ? "compact" : "expanded";
    const element = sidebarRef.current;
    const settle = () => setStage((current) => (current === stage ? settledStage : current));
    const widthTransitionMs = element ? getWidthTransitionMs(element) : 0;
    if (widthTransitionMs <= 0) {
      settle();
      return undefined;
    }

    const handleTransitionEnd = (event) => {
      if (event.target === element && event.propertyName === "width") {
        settle();
      }
    };
    element.addEventListener("transitionend", handleTransitionEnd);
    element.addEventListener("transitioncancel", handleTransitionEnd);
    // A width that does not change runs no transition, so nothing would end it.
    const timerId = window.setTimeout(settle, widthTransitionMs + 50);
    return () => {
      element.removeEventListener("transitionend", handleTransitionEnd);
      element.removeEventListener("transitioncancel", handleTransitionEnd);
      window.clearTimeout(timerId);
    };
  }, [isMoving, sidebarRef, stage]);

  return currentStage;
}

function getWidthTransitionMs(element) {
  const style = window.getComputedStyle(element);
  const properties = style.transitionProperty.split(",").map((value) => value.trim());
  const durations = style.transitionDuration.split(",").map((value) => value.trim());
  const delays = style.transitionDelay.split(",").map((value) => value.trim());
  const index = properties.findIndex((property) => property === "width" || property === "all");
  if (index < 0) {
    return 0;
  }
  const toMs = (value) => (value.endsWith("ms") ? parseFloat(value) : parseFloat(value) * 1000) || 0;
  return toMs(durations[index % durations.length]) + toMs(delays[index % delays.length]);
}
