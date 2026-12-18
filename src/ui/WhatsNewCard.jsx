import { ExternalLink, Sparkles, X } from "lucide-react";
import { electronApi } from "../constants.js";
import { usePresenceContext } from "../hooks/usePresence.js";
import { ChatMarkdown } from "./Markdown.jsx";

/**
 * What's new after an update (src/hooks/useWhatsNew.js): a card in the bottom right corner with the
 * release notes of every version since the one this device last ran, newest first. It takes no
 * focus, so typing goes on in the note; Escape closes it while focus is inside it. Without notes
 * (GitHub could not be reached) it says so and keeps the link to the release page.
 */
export function WhatsNewCard({ whatsNew, onClose }) {
  const { rootProps } = usePresenceContext();
  const { from, to, releases = [], url } = whatsNew;
  const several = releases.length > 1;
  const openReleasePage = () => {
    if (electronApi?.openUpdateRelease) {
      void electronApi.openUpdateRelease(to);
    } else {
      window.open(url, "_blank", "noopener");
    }
  };

  return (
    <section
      {...rootProps}
      className="whats-new"
      role="dialog"
      aria-modal="false"
      aria-labelledby="whats-new-title"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <header className="whats-new-head">
        <span className="whats-new-icon" aria-hidden="true">
          <Sparkles size={15} />
        </span>
        <div className="whats-new-title">
          <strong id="whats-new-title">{`Updated to NotePane ${to}`}</strong>
          <span>{several ? `What's new since ${from}` : "What's new"}</span>
        </div>
        <button type="button" className="whats-new-close" aria-label="Close what's new" onClick={onClose}>
          <X size={14} aria-hidden="true" />
        </button>
      </header>
      <div className="whats-new-body">
        {releases.length > 0 ? releases.map((release) => (
          <article key={release.version} className="whats-new-version">
            {several && <div className="whats-new-version-label">{release.version}</div>}
            {release.notes
              ? <ChatMarkdown text={release.notes} />
              : <p className="whats-new-missing">No notes were written for this version.</p>}
          </article>
        )) : (
          <p className="whats-new-missing">The release notes could not be loaded. They are on GitHub.</p>
        )}
      </div>
      <footer className="whats-new-foot">
        <button type="button" onClick={openReleasePage}>
          <ExternalLink size={12} aria-hidden="true" />
          Release notes on GitHub
        </button>
        <button type="button" onClick={onClose}>Close</button>
      </footer>
    </section>
  );
}
