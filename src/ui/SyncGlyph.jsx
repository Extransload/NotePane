import { Check, CloudDownload, CloudOff, CloudUpload } from "lucide-react";

/**
 * Sync's state drawn so busy and done never look alike (the header pill and the editor's corner):
 * - "uploading" / "receiving": the cloud with its arrow going up or coming down, inside a ring
 *   that keeps turning: work going on.
 * - "done": a solid green disc with a white check: finished, nothing moving.
 * - "offline": the cloud struck through, grey.
 * `size` is the outer box in px.
 */
export function SyncGlyph({ state, size = 18 }) {
  const style = { "--sync-glyph-size": `${size}px` };
  if (state === "done") {
    return (
      <span className="sync-glyph" data-state="done" style={style} aria-hidden="true">
        <Check size={Math.round(size * 0.62)} strokeWidth={3} />
      </span>
    );
  }
  if (state === "offline") {
    return (
      <span className="sync-glyph" data-state="offline" style={style} aria-hidden="true">
        <CloudOff size={Math.round(size * 0.85)} />
      </span>
    );
  }
  const Icon = state === "uploading" ? CloudUpload : CloudDownload;
  return (
    <span className="sync-glyph" data-state="busy" style={style} aria-hidden="true">
      <span className="sync-glyph-ring" />
      <Icon size={Math.round(size * 0.58)} className={state === "uploading" ? "sync-arrow-up" : "sync-arrow-down"} />
    </span>
  );
}
