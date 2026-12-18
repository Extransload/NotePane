import {
  ArchiveRestore,
  Check,
  FolderPlus,
  FolderInput,
  Layers,
  Lock,
  RotateCcw,
  Settings2,
  Sparkles,
  Square,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
} from "react";
import {
  preventFocusLoss,
} from "../editor/images.js";
import {
  useModalFocus,
} from "../hooks/useModalFocus.js";
import {
  usePresenceContext,
} from "../hooks/usePresence.js";
import {
  formatTokens,
} from "../model/ai.js";
import {
  useOrganizeNotes,
} from "../hooks/useOrganizeNotes.js";
import {
  countChanges,
} from "../model/aiOrganize.js";
import {
  getNoteDisplayTitle,
} from "../model/notes.js";

// Organize notes (docs/ai.md, "Organize notes"): what goes to the model first, then its
// suggestions to keep or leave, applied together and undone together.

const SETTINGS_ERRORS = new Set(["ai_off", "ai_no_model", "ai_no_key", "ai_signed_out"]);

const SECTIONS = [
  { kind: "folder", label: "Folders", Icon: FolderPlus },
  { kind: "merge", label: "Combine", Icon: Layers },
  { kind: "tags", label: "Tags", Icon: Tag },
  { kind: "trash", label: "Move to Trash", Icon: Trash2 },
  { kind: "restore", label: "Take out of Trash", Icon: ArchiveRestore },
];

function plural(count, word) {
  return `${count} ${count === 1 ? word : `${word}s`}`;
}

function useElapsedSeconds(running) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!running) {
      return undefined;
    }
    const started = Date.now();
    setSeconds(0);
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 500);
    return () => window.clearInterval(timer);
  }, [running]);
  return seconds;
}

function NoteChips({ noteIds, titleOf }) {
  return (
    <span className="organize-chips">
      {noteIds.map((noteId) => <span key={noteId} className="organize-chip" title={titleOf(noteId)}>{titleOf(noteId)}</span>)}
    </span>
  );
}

function suggestionLine(suggestion, titleOf) {
  switch (suggestion.kind) {
    case "folder":
      return (
        <>
          {suggestion.folderId ? "Move to " : "New folder "}
          <b>{suggestion.name}</b>
          <NoteChips noteIds={suggestion.noteIds} titleOf={titleOf} />
        </>
      );
    case "merge":
      return <>Combine into one note <NoteChips noteIds={suggestion.noteIds} titleOf={titleOf} /></>;
    case "tags":
      return (
        <>
          <b>{titleOf(suggestion.noteId)}</b>
          {suggestion.added.map((tag) => <span key={tag} className="organize-tag">#{tag}</span>)}
        </>
      );
    case "trash":
    case "restore":
      return <b>{titleOf(suggestion.noteId)}</b>;
    default:
      return null;
  }
}

function Footer({ children }) {
  return <footer className="export-dialog-footer organize-footer">{children}</footer>;
}

function FooterButton({ primary = false, Icon, children, ...props }) {
  return (
    <button
      type="button"
      className={primary ? "export-dialog-primary" : "export-dialog-secondary"}
      onMouseDown={preventFocusLoss}
      {...props}
    >
      {Icon && <Icon size={15} strokeWidth={2} aria-hidden="true" />}
      {children}
    </button>
  );
}

// `initialFolderId`: opened from a folder's menu, it starts on that folder's notes.
export function OrganizeNotesDialog({ notes, trashedNotes, folders, initialFolderId = null, modelName, onOpenSettings, onClose }) {
  const { rootProps } = usePresenceContext();
  const dialogRef = useRef(null);
  const organize = useOrganizeNotes({ notes, trashedNotes, folders, initialFolderId });
  const tokens = formatTokens(organize.usage);
  const { phase, input, suggestions, checked, merged } = organize;
  const working = phase === "reading" || phase === "merging" || phase === "applying";
  const seconds = useElapsedSeconds(phase === "reading" || phase === "merging");
  const all = [...organize.notes.notes, ...organize.notes.trash];
  const titleOf = (noteId) => {
    const note = all.find((candidate) => candidate.id === noteId);
    return note ? getNoteDisplayTitle(note) : "Note";
  };
  const chosen = suggestions.filter((suggestion) => checked.has(suggestion.key));

  // Focus moves into the dialog as it opens (on Organize) and back to where it was as it closes.
  useModalFocus(dialogRef, (dialog) => dialog?.querySelector(".export-dialog-primary"));

  // While the changes are being applied the dialog stays: closing now would lose Undo all.
  const applying = phase === "applying";
  useEffect(() => {
    if (!applying) {
      return undefined;
    }
    const holdEscape = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("keydown", holdEscape, true);
    return () => window.removeEventListener("keydown", holdEscape, true);
  }, [applying]);

  return (
    <div
      {...rootProps}
      className="export-dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !working) {
          onClose();
        }
      }}
    >
      <div ref={dialogRef} className="export-dialog organize-dialog" role="dialog" aria-modal="true" aria-label="Organize notes" data-phase={phase} tabIndex={-1}>
        <header className="export-dialog-header">
          <span className="organize-mark" aria-hidden="true"><Sparkles size={15} /></span>
          <h2>Organize notes</h2>
          {modelName && <span className="organize-model">{modelName}</span>}
          <button
            type="button"
            className="export-dialog-close"
            aria-label="Close organize notes"
            disabled={applying}
            onMouseDown={preventFocusLoss}
            onClick={onClose}
          >
            <X size={16} strokeWidth={2} aria-hidden="true" />
          </button>
        </header>

        <div className="export-dialog-body organize-body">
          {phase === "intro" && (
            <>
              <label className="organize-field">
                <span>Notes</span>
                <select
                  className="organize-scope"
                  value={organize.folderId ?? ""}
                  onChange={(event) => organize.setFolderId(event.target.value || null)}
                >
                  <option value="">All notes and Trash</option>
                  {folders.map((folder) => <option key={folder.id} value={folder.id}>{`Folder: ${folder.name}`}</option>)}
                </select>
              </label>
              <label className="organize-field">
                <span>Ask for something <em>(optional)</em></span>
                <textarea
                  className="organize-request"
                  rows={2}
                  placeholder="Combine these meeting notes into one, oldest first"
                  value={organize.request}
                  onChange={(event) => organize.setRequest(event.target.value)}
                />
              </label>
              <div className="organize-stats" aria-label="Your notes">
                <span><b>{input.noteCount}</b> notes</span>
                {!organize.folderId && <span><b>{input.trashCount}</b> in Trash</span>}
                {!organize.folderId && <span><b>{folders.length}</b> {folders.length === 1 ? "folder" : "folders"}</span>}
              </div>
              <ul className="organize-facts">
                <li>
                  {`The title, folder, tags, last edit and first ${280} characters of each note go to your model (about ${input.text.length.toLocaleString("en-US")} characters).`}
                </li>
                <li>Notes it wants to combine are then sent in full.</li>
                <li>
                  {organize.hidden
                    ? `Passwords, keys and ID or card numbers are held back and stay on this computer: ${organize.hidden} found so far.`
                    : "Passwords, keys and ID or card numbers are held back and stay on this computer."}
                </li>
                <li>Nothing changes until you apply. Undo puts it all back. Nothing is deleted for good.</li>
              </ul>
            </>
          )}

          {(phase === "reading" || phase === "merging" || phase === "applying") && (
            <div className="organize-working" role="status">
              <span className="ai-box-shimmer" aria-hidden="true" />
              <span>{phase === "applying" ? "Applying…" : `${organize.progress} ${seconds}s`}</span>
            </div>
          )}

          {phase === "review" && suggestions.length === 0 && (
            <div className="organize-empty" role="status">
              <Check size={18} aria-hidden="true" />
              Your notes look organized. Nothing to change.
            </div>
          )}

          {phase === "review" && SECTIONS.map(({ kind, label, Icon }) => {
            const items = suggestions.filter((suggestion) => suggestion.kind === kind);
            if (items.length === 0) {
              return null;
            }
            return (
              <section key={kind} className="organize-section" aria-label={label} data-kind={kind}>
                <h3><Icon size={14} aria-hidden="true" />{label}</h3>
                {items.map((suggestion) => (
                  <label key={suggestion.key} className="organize-item">
                    <input
                      type="checkbox"
                      checked={checked.has(suggestion.key)}
                      onChange={() => organize.toggle(suggestion.key)}
                    />
                    <span className="organize-item-text">
                      <span className="organize-item-line">{suggestionLine(suggestion, titleOf)}</span>
                      {suggestion.why && <span className="organize-item-why">{suggestion.why}</span>}
                      {suggestion.kind === "merge" && merged[suggestion.key] && (
                        <details className="organize-merged">
                          <summary>Preview the combined note</summary>
                          <pre>{merged[suggestion.key].markdown}</pre>
                        </details>
                      )}
                    </span>
                  </label>
                ))}
              </section>
            );
          })}

          {phase === "done" && (
            <div className="organize-empty" role="status">
              <Check size={18} aria-hidden="true" />
              {`Applied ${plural(organize.applied.count, "change")}.`}
            </div>
          )}
          {phase === "undone" && (
            <div className="organize-empty" role="status">
              <RotateCcw size={18} aria-hidden="true" />
              Put back as it was.
            </div>
          )}
          {phase === "error" && (
            <div className="organize-error" role="alert">{organize.error?.message || "The AI could not answer."}</div>
          )}
          {phase !== "intro" && !working && organize.hidden && (
            <div className="organize-hidden" role="note">
              <Lock size={13} aria-hidden="true" />
              {`Not sent to the model: ${organize.hidden}. They stay on this computer.`}
            </div>
          )}
          {phase !== "intro" && !working && (tokens || phase === "review") && (
            <div className="organize-tokens" title="Tokens sent to and received from the model, for every request">
              {tokens || "Tokens not reported"}
            </div>
          )}
        </div>

        <Footer>
          <span className="export-dialog-spacer" />
          {phase === "intro" && (
            <>
              <FooterButton onClick={onClose}>Cancel</FooterButton>
              <FooterButton primary Icon={Sparkles} onClick={() => void organize.start()}>Organize</FooterButton>
            </>
          )}
          {(phase === "reading" || phase === "merging") && (
            <FooterButton Icon={Square} onClick={organize.stop}>Stop</FooterButton>
          )}
          {phase === "review" && (
            <>
              <FooterButton onClick={onClose}>Cancel</FooterButton>
              {suggestions.length > 0 && (
                <FooterButton primary Icon={FolderInput} disabled={chosen.length === 0} onClick={() => void organize.apply()}>
                  {`Apply ${plural(countChanges(chosen), "change")}`}
                </FooterButton>
              )}
            </>
          )}
          {phase === "done" && (
            <>
              <FooterButton Icon={RotateCcw} onClick={() => void organize.undo()}>Undo all</FooterButton>
              <FooterButton primary onClick={onClose}>Close</FooterButton>
            </>
          )}
          {phase === "undone" && <FooterButton primary onClick={onClose}>Close</FooterButton>}
          {phase === "error" && (
            <>
              {SETTINGS_ERRORS.has(organize.error?.code) && onOpenSettings && (
                <FooterButton Icon={Settings2} onClick={onOpenSettings}>Settings › AI</FooterButton>
              )}
              <FooterButton onClick={onClose}>Close</FooterButton>
              <FooterButton primary Icon={RotateCcw} onClick={() => void organize.start()}>Try again</FooterButton>
            </>
          )}
        </Footer>
      </div>
    </div>
  );
}
