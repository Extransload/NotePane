import { useChangedSinceMount } from "../hooks/useChangedSinceMount.js";

/**
 * Sync's state for the header pill and the editor's corner, drawn as one piece that changes in
 * place, so busy and done never look alike and one turns into the other:
 * - "uploading" / "receiving": a comet of light runs round a faint ring while a small cloud's
 *   arrow rises or falls in the middle.
 * - "done": the ring closes in green and a check draws itself in.
 * - "pending": a quiet grey cloud: edits saved here, going up once the typing pauses.
 * - "offline": a grey cloud with a stroke through it.
 * The pieces stay mounted and CSS moves between them (src/styles/sync.css `.sync-glyph`). Until
 * the state first changes (`data-still`) the glyph is drawn as it is, so a header remounted on a
 * note switch does not draw its check in again.
 * `size` is the outer box in px.
 */
export function SyncGlyph({ state, size = 18 }) {
  const phase = state === "uploading" || state === "receiving" ? "busy" : state;
  const moved = useChangedSinceMount(state);
  return (
    <span
      className="sync-glyph"
      data-state={phase}
      data-still={moved ? undefined : ""}
      data-direction={state === "receiving" ? "down" : "up"}
      style={{ "--sync-glyph-size": `${size}px` }}
      aria-hidden="true"
    >
      <span className="sync-glyph-comet" />
      <svg className="sync-glyph-art" viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round">
        <circle className="sync-glyph-track" cx="12" cy="12" r="10.5" />
        <circle className="sync-glyph-seal" cx="12" cy="12" r="10.5" pathLength="1" />
        <g className="sync-glyph-cloud">
          <path d="M8.2 16.2h7.4a3 3 0 0 0 .5-5.96 4.2 4.2 0 0 0-8.1-.9A2.9 2.9 0 0 0 8.2 16.2Z" />
          <path className="sync-glyph-arrow" d="M12 16.4v-6.2m-2.5 2.5L12 10.2l2.5 2.5" />
        </g>
        <path className="sync-glyph-check" d="M7.6 12.4l3 3 5.8-6.4" pathLength="1" />
        <path className="sync-glyph-strike" d="M5.5 5.5l13 13" />
      </svg>
    </span>
  );
}
