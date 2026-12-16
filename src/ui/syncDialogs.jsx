import {
  Cloud,
  Copy,
  Download,
  Eye,
  FilePlus,
  FileText,
  Folder,
  GitCompare,
  Laptop,
  RefreshCw,
  Shield,
  Upload,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  electronApi,
} from "../constants.js";
import {
  preventFocusLoss,
} from "../editor/images.js";
import {
  usePresenceContext,
} from "../hooks/usePresence.js";
import {
  formatRelativeEditTime,
  getNoteDisplayTitle,
} from "../model/notes.js";
import {
  countLabel,
  getCompareLines,
  getThisDeviceLabel,
  getVersionBannerText,
  isRecoveryCodeComplete,
  markChangedLines,
} from "../model/sync.js";
import {
  alignVersions,
  foldSameRows,
} from "../model/versionDiff.js";

// The dialogs of device sync (design 3.4, 5.4, 5.5, 6.2, 7.1, 7.2) and the editor banner of a
// note with versions. Every dialog is a `.trash-confirm-backdrop`, so the app's own Escape
// handler leaves it to close itself, and words follow the design's table: a note with versions
// is something to choose, never a "conflict".

const thisDeviceName = () => getThisDeviceLabel(electronApi?.platform).replace(/^This /, "this ");

/**
 * A sync dialog: title, message and body over a row of actions. `local` keeps it inside the
 * Settings window (Settings > Sync's own confirmations); otherwise it covers the whole window,
 * Settings included. Escape runs `onCancel`.
 */
export function SyncDialog({
  ariaLabel,
  title,
  message,
  className = "",
  local = false,
  onCancel,
  actions,
  children = null,
}) {
  const { isClosing, rootProps } = usePresenceContext();
  const dialogRef = useRef(null);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      const target = dialog?.querySelector("[data-autofocus]") ??
        dialog?.querySelector(".sync-primary:not(:disabled)");
      target?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (isClosing) {
      return undefined;
    }
    const handleKeyDown = (event) => {
      if (event.key !== "Escape" || event.isComposing) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onCancel?.();
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [isClosing, onCancel]);

  return (
    <div
      {...rootProps}
      className={`trash-confirm-backdrop sync-dialog-backdrop${local ? " is-local" : ""}`}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onCancel?.();
        }
      }}
    >
      <div
        ref={dialogRef}
        className={`trash-confirm-dialog sync-dialog ${className}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel ?? title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="sync-dialog-body">
          <div className="trash-confirm-title">{title}</div>
          {message && <div className="trash-confirm-message">{message}</div>}
          {children}
        </div>
        <div className="trash-confirm-actions sync-dialog-actions">{actions}</div>
      </div>
    </div>
  );
}

export function SyncDialogButton({ kind = "plain", children, ...props }) {
  const kindClass = kind === "primary" ? " sync-primary" : kind === "danger" ? " trash-confirm-danger" : "";
  return (
    <button
      type="button"
      className={`trash-confirm-button${kindClass}`}
      onMouseDown={preventFocusLoss}
      {...props}
    >
      {children}
    </button>
  );
}

// A row of a dialog's list: an icon in its tone, a bold line, a muted one, and a control.
export function SyncResultRow({ Icon, tone, title, detail, children = null }) {
  return (
    <div className="sync-result-row">
      <span className="sync-row-icon" data-tone={tone} aria-hidden="true">
        <Icon size={15} />
      </span>
      <span className="sync-result-text">
        <b>{title}</b>
        {detail && <small>{detail}</small>}
      </span>
      {children}
    </div>
  );
}

function saveCodeAsFile(code) {
  const blob = new Blob([
    "NotePane recovery code\n\n",
    `${code}\n\n`,
    "Enter this code once on each new device you sync. Nobody else has it, not NotePane and not Google.\n",
  ], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "NotePane recovery code.txt";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function RecoveryCodeBox({ code }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="sync-code-block">
      <div className="sync-code" data-testid="sync-recovery-code">{code}</div>
      <div className="sync-code-actions">
        <button
          type="button"
          className="preference-data-button"
          onMouseDown={preventFocusLoss}
          onClick={() => {
            void navigator.clipboard?.writeText(code).then(() => setCopied(true), () => {});
          }}
        >
          <Copy size={13} aria-hidden="true" />
          {copied ? "Copied" : "Copy code"}
        </button>
        <button
          type="button"
          className="preference-data-button"
          onMouseDown={preventFocusLoss}
          onClick={() => saveCodeAsFile(code)}
        >
          <Download size={13} aria-hidden="true" />
          Save as file…
        </button>
      </div>
    </div>
  );
}

/**
 * The recovery code to keep (design 3.4): after the first device made the vault, and after a key
 * change. Continue waits for "I saved my recovery code". `mode` "view" is Show code: the code and
 * Done.
 */
export function SaveRecoveryCodeDialog({ code, mode = "first", local = false, onContinue, onCancel }) {
  const [saved, setSaved] = useState(false);
  if (mode === "view") {
    return (
      <SyncDialog
        title="Your recovery code"
        message="Enter it once on each new device you sync. Keep it in a password manager or on paper."
        local={local}
        onCancel={onCancel}
        actions={<SyncDialogButton kind="primary" onClick={onCancel}>Done</SyncDialogButton>}
      >
        <RecoveryCodeBox code={code} />
      </SyncDialog>
    );
  }
  return (
    <SyncDialog
      title={mode === "rotated" ? "Save your new recovery code" : "Save your recovery code"}
      message={{
        rotated: "The old code no longer works. Every other device asks for this new code once.",
        protected: "Extra protection is on. Every other device asks for this code once, and so does each new one. Nobody else has it, not NotePane and not Google, so it can't be recovered if you lose it.",
      }[mode] ?? "You'll enter this code once on each new device. Nobody else has it, not NotePane and not Google, so it can't be recovered if you lose it. If you lose every device and the code, the notes in Google Drive can't be read."}
      local={local}
      onCancel={onCancel}
      actions={(
        <>
          {mode === "first" && <SyncDialogButton onClick={onCancel}>Cancel</SyncDialogButton>}
          <SyncDialogButton kind="primary" disabled={!saved} onClick={onContinue}>
            Continue
          </SyncDialogButton>
        </>
      )}
    >
      <RecoveryCodeBox code={code} />
      <label className="sync-check">
        <input
          type="checkbox"
          checked={saved}
          onChange={(event) => setSaved(event.target.checked)}
        />
        I saved my recovery code somewhere safe
      </label>
    </SyncDialog>
  );
}

/**
 * Joining a Google account that already syncs (design 3.4, 5.5), or a key changed on another
 * device ("new-code"). A wrong code says so at once; the dialog stays open for another try.
 */
export function EnterRecoveryCodeDialog({
  mode = "join",
  joinFrom,
  message,
  noteCount,
  onSubmit,
  onCancel,
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const inputRef = useRef(null);
  const thisDevice = thisDeviceName();

  const submit = async () => {
    if (!isRecoveryCodeComplete(code) || isBusy) {
      return;
    }
    setIsBusy(true);
    setError("");
    try {
      const result = await onSubmit(code);
      if (!result?.ok) {
        const errorCode = typeof result?.error === "string" ? result.error : result?.error?.code;
        setError(errorCode === "wrong-code"
          ? `That code doesn't match. Check the code you saved${joinFrom ? ` on ${joinFrom}` : ""}.`
          : errorCode === "update"
            ? "This Google account's sync data was written by a newer NotePane. Update NotePane to join."
            : result?.error?.message ?? result?.message ?? "Couldn't check the code. Try again.");
        inputRef.current?.focus();
      }
    } finally {
      setIsBusy(false);
    }
  };

  const title = mode === "new-code" ? "Enter the new recovery code" : "Enter your recovery code";
  const defaultMessage = mode === "new-code"
    ? "Extra protection was turned on, or its key changed, on another device. Enter the recovery code from that device to keep syncing. Your edits stay here meanwhile."
    : `This Google account already syncs NotePane${joinFrom ? ` from ${joinFrom}` : ""}. Enter the recovery code you saved when you first turned on sync.`;
  return (
    <SyncDialog
      title={title}
      message={message || defaultMessage}
      onCancel={onCancel}
      actions={(
        <>
          <SyncDialogButton onClick={onCancel}>Cancel</SyncDialogButton>
          <SyncDialogButton
            kind="primary"
            disabled={!isRecoveryCodeComplete(code) || isBusy}
            onClick={() => void submit()}
          >
            {mode === "new-code" ? "Continue" : isBusy ? "Joining…" : "Join"}
          </SyncDialogButton>
        </>
      )}
    >
      <input
        ref={inputRef}
        className="sync-code sync-code-input"
        aria-label="Recovery code"
        placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
        spellCheck={false}
        autoComplete="off"
        data-autofocus=""
        value={code}
        onChange={(event) => {
          setCode(event.target.value);
          setError("");
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void submit();
          }
        }}
      />
      {mode === "join" && (
        <div className="trash-confirm-message">
          {noteCount === 1
            ? `The note on ${thisDevice} stays and is added to the synced notes. Nothing is deleted.`
            : `The ${noteCount > 1 ? countLabel(noteCount, "note") : "notes"} on ${thisDevice} stay and are added to the synced notes. Nothing is deleted.`}
        </div>
      )}
      {error && <div className="sync-dialog-error" role="alert">{error}</div>}
    </SyncDialog>
  );
}

/**
 * What joining did (design 5.5): the safety copy, the notes added, those that were already the
 * same, those that now have two versions, notes sharing a title (with Review), folders combined
 * and notes brought back.
 */
export function JoinResultDialog({ result, onShowSafetyCopy, onReviewSameTitle, onDone }) {
  const thisDevice = thisDeviceName();
  const rows = [];
  if (result.safetyCopyPath) {
    rows.push(
      <SyncResultRow key="safety" Icon={Shield} tone="restore" title="Saved a safety copy first" detail="Before merging, as a .notepane backup">
        <button type="button" className="preference-data-button" onMouseDown={preventFocusLoss} onClick={onShowSafetyCopy}>
          <Eye size={13} aria-hidden="true" />
          Show
        </button>
      </SyncResultRow>,
    );
  }
  if (result.added > 0) {
    rows.push(<SyncResultRow key="added" Icon={FilePlus} tone="export" title={`Added ${countLabel(result.added, "note")} from ${thisDevice}`} />);
  }
  if (result.alreadySame?.length > 0) {
    rows.push(
      <SyncResultRow
        key="same"
        Icon={Copy}
        tone="copy"
        title={`${countLabel(result.alreadySame.length, "note")} ${result.alreadySame.length === 1 ? "was" : "were"} already the same`}
        detail={result.alreadySame.join(", ")}
      />,
    );
  }
  if (result.twoVersions?.length > 0) {
    rows.push(
      <SyncResultRow
        key="versions"
        Icon={Copy}
        tone="pin"
        title={`${countLabel(result.twoVersions.length, "note")} had two versions, both kept`}
        detail={result.twoVersions.join(", ")}
      />,
    );
  }
  for (const group of result.sameTitles ?? []) {
    rows.push(
      <SyncResultRow
        key={`title-${group.title}`}
        Icon={FileText}
        tone="pin"
        title={`${countLabel(group.noteIds.length, "note")} are named “${group.title}”`}
        detail="All are kept"
      >
        <button
          type="button"
          className="preference-data-button"
          onMouseDown={preventFocusLoss}
          onClick={() => onReviewSameTitle(group)}
        >
          <GitCompare size={13} aria-hidden="true" />
          Review
        </button>
      </SyncResultRow>,
    );
  }
  for (const folder of result.combinedFolders ?? []) {
    rows.push(
      <SyncResultRow
        key={`folder-${folder.name}`}
        Icon={Folder}
        tone="tabs"
        title={`Folders named “${folder.name}” were combined`}
        detail={`${countLabel(folder.noteCount, "note")} inside`}
      />,
    );
  }
  if (result.revived?.length > 0) {
    rows.push(
      <SyncResultRow
        key="revived"
        Icon={RefreshCw}
        tone="restore"
        title={`${countLabel(result.revived.length, "note")} deleted on another device ${result.revived.length === 1 ? "was" : "were"} kept here`}
        detail={result.revived.join(", ")}
      />,
    );
  }
  return (
    <SyncDialog
      title="Your notes are combined"
      message={`Every synced device now shows the same ${countLabel(result.totalNotes ?? 0, "note")}.`}
      className="sync-result-dialog"
      onCancel={onDone}
      actions={<SyncDialogButton kind="primary" onClick={onDone}>Done</SyncDialogButton>}
    >
      {rows.length > 0 && <div className="sync-result">{rows}</div>}
    </SyncDialog>
  );
}

// The notes of `noteIds`, read from main, as { id, note } in order; null until they arrive.
function useLoadedNotes(noteIds) {
  const [loaded, setLoaded] = useState(null);
  const key = noteIds.join("\n");
  useEffect(() => {
    let active = true;
    setLoaded(null);
    void Promise.all(key.split("\n").map(async (id) => ({
      id,
      note: (await electronApi?.getNote?.(id)) ?? null,
    }))).then((notes) => {
      if (active) {
        setLoaded(notes);
      }
    });
    return () => {
      active = false;
    };
  }, [key]);
  return loaded;
}

function CompareLines({ lines }) {
  if (lines.length === 0) {
    return <ol className="sync-compare-lines"><li className="is-empty">Empty note</li></ol>;
  }
  return (
    <ol className="sync-compare-lines">
      {lines.map((line, index) =>
        line.rule
          ? <li key={index} className="is-rule" aria-hidden="true" />
          : <li key={index} className={line.changed ? "is-diff" : undefined}>{line.text}</li>,
      )}
    </ol>
  );
}

function DiffText({ parts, text }) {
  if (!parts) {
    return text;
  }
  return parts.map((part, index) =>
    part.changed
      ? <mark key={index} className="sync-diff-mark">{part.text}</mark>
      : <span key={index}>{part.text}</span>,
  );
}

function DiffCell({ side, line, parts, kind }) {
  if (!line) {
    return <div className="sync-diff-cell is-missing" data-side={side} aria-hidden="true" />;
  }
  if (line.rule) {
    return <div className="sync-diff-cell is-rule" data-side={side} data-kind={kind}><hr /></div>;
  }
  return (
    <div className="sync-diff-cell" data-side={side} data-kind={kind}>
      <span className="sync-diff-sign" aria-hidden="true">{kind === "change" ? "●" : ""}</span>
      <span className="sync-diff-text"><DiffText parts={parts} text={line.text} /></span>
    </div>
  );
}

/**
 * Two versions side by side as a code diff reads: one scroll for both, equal lines level and
 * quiet, differing lines tinted in each version's colour (blue for the first, purple for the
 * second) with the letters that differ marked, a line only one side has facing a hatched slot,
 * and long runs of equal lines folded into a row that opens them.
 */
function SplitVersionDiff({ columns, selectedIndex, onSelect, describe }) {
  const rows = useMemo(() => alignVersions(columns[0].rawLines, columns[1].rawLines), [columns]);
  const [openFolds, setOpenFolds] = useState(() => new Set());
  const folded = useMemo(() => foldSameRows(rows), [rows]);
  const changes = rows.filter((row) => row.kind === "change").length;
  return (
    <div className="sync-diff">
      <div className="sync-diff-heads" role="radiogroup" aria-label="Versions">
        {columns.map((column, index) => (
          <button
            key={column.version.noteId}
            type="button"
            role="radio"
            aria-checked={index === selectedIndex}
            className="sync-diff-head"
            data-side={index === 0 ? "a" : "b"}
            onMouseDown={preventFocusLoss}
            onClick={() => onSelect(index)}
          >
            <span className="sync-diff-swatch" aria-hidden="true" />
            <span className="sync-diff-head-text">
              <b><Laptop size={13} aria-hidden="true" />{column.version.device}</b>
              <small>{describe(column, index)}</small>
            </span>
            <span className="sync-diff-radio" aria-hidden="true" />
          </button>
        ))}
      </div>
      <div className="sync-diff-summary">
        {changes === 0 ? "The text is the same; they differ in formatting or attachments." : countLabel(changes, "line differs", "lines differ")}
      </div>
      <div className="sync-diff-body" data-testid="sync-diff">
        {folded.map((row, index) => {
          if (row.kind === "fold") {
            if (openFolds.has(index)) {
              return row.rows.map((inner, innerIndex) => (
                <div key={`${index}-${innerIndex}`} className="sync-diff-row" data-kind="same">
                  <DiffCell side="a" line={inner.left} kind="same" />
                  <DiffCell side="b" line={inner.right} kind="same" />
                </div>
              ));
            }
            return (
              <button
                key={index}
                type="button"
                className="sync-diff-fold"
                onMouseDown={preventFocusLoss}
                onClick={() => setOpenFolds((current) => new Set(current).add(index))}
              >
                {`⋯ ${countLabel(row.count, "unchanged line")}`}
              </button>
            );
          }
          return (
            <div key={index} className="sync-diff-row" data-kind={row.kind}>
              <DiffCell side="a" line={row.left} parts={row.leftParts} kind={row.kind} />
              <DiffCell side="b" line={row.right} parts={row.rightParts} kind={row.kind} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Comparing the versions of a note (design 5.4): two side by side, three or more as a list and
 * a preview. Lines that differ from the other version (two) or from the original note (more)
 * are coloured. Keep all is the default; Keep only this version keeps the selected one in the
 * original note and moves the others to Trash.
 */
export function CompareVersionsDialog({ entry, onChoose, onCancel }) {
  const versions = entry.versions ?? [];
  const loaded = useLoadedNotes(versions.map((version) => version.noteId));
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState("");
  const now = Date.now();
  const columns = useMemo(() => {
    if (!loaded) {
      return null;
    }
    const lines = loaded.map(({ note }) => getCompareLines(note?.blocksJSON));
    return versions.map((version, index) => {
      const reference = versions.length === 2 ? lines[1 - index] : lines[0];
      return {
        version,
        title: loaded[index].note ? getNoteDisplayTitle(loaded[index].note) : entry.title,
        rawLines: lines[index],
        lines: markChangedLines(lines[index], reference),
      };
    });
  }, [entry.title, loaded, versions]);

  const choose = async (keep) => {
    setIsBusy(true);
    setError("");
    try {
      const result = await onChoose(keep);
      if (result && result.ok === false) {
        setError(result.error?.message ?? result.message ?? "Couldn't keep that version. Try again.");
      }
    } finally {
      setIsBusy(false);
    }
  };

  const describe = (column, index) => {
    const when = formatRelativeEditTime(column.version.updatedAt, now);
    const what = index === 0 ? `in ${column.title}` : `${column.version.device} version`;
    return when ? `${what} · ${when}` : what;
  };
  const header = (column, index) => (
    <>
      <Laptop size={13} aria-hidden="true" />
      <span className="sync-compare-device">{column.version.device}</span>
      <small>{describe(column, index)}</small>
    </>
  );
  const many = versions.length > 2;

  return (
    <SyncDialog
      title={`${many ? `${versions.length} versions` : "Two versions"} of “${entry.title}”`}
      message={many
        ? `It was edited on ${versions.length} devices at the same time. Pick a version to see it.`
        : "It was edited on both devices at the same time. Pick the version to keep, or keep both."}
      className="sync-compare-dialog"
      onCancel={onCancel}
      actions={(
        <>
          {error && <span className="sync-dialog-error" role="alert">{error}</span>}
          <SyncDialogButton
            disabled={isBusy || !columns}
            onClick={() => void choose(versions[selectedIndex].noteId)}
          >
            Keep only this version
          </SyncDialogButton>
          <SyncDialogButton kind="primary" disabled={isBusy} onClick={() => void choose("all")}>
            Keep all
          </SyncDialogButton>
        </>
      )}
    >
      {!columns ? (
        <div className="sync-compare-loading" role="status">Loading versions…</div>
      ) : many ? (
        <div className="sync-versions">
          <div className="sync-version-list" role="radiogroup" aria-label="Versions">
            {columns.map((column, index) => (
              <button
                key={column.version.noteId}
                type="button"
                role="radio"
                aria-checked={index === selectedIndex}
                className={`sync-version${index === selectedIndex ? " is-selected" : ""}`}
                onMouseDown={preventFocusLoss}
                onClick={() => setSelectedIndex(index)}
              >
                <b><Laptop size={13} aria-hidden="true" />{column.version.device}</b>
                <small>{describe(column, index)}</small>
              </button>
            ))}
          </div>
          <section className="sync-compare-col" aria-label={`${columns[selectedIndex].version.device} version`}>
            <header>{header(columns[selectedIndex], selectedIndex)}</header>
            <CompareLines lines={columns[selectedIndex].lines} />
          </section>
        </div>
      ) : (
        <SplitVersionDiff columns={columns} selectedIndex={selectedIndex} onSelect={setSelectedIndex} describe={describe} />
      )}
    </SyncDialog>
  );
}

/**
 * Notes that only share a title after joining (design 5.5): written apart, so nothing was
 * combined. Keep all, or move one of them to Trash.
 */
export function SameTitleDialog({ group, onMoveToTrash, onCancel }) {
  const loaded = useLoadedNotes(group.noteIds);
  return (
    <SyncDialog
      title={`${countLabel(group.noteIds.length, "note")} named “${group.title}”`}
      message="They were written separately, so nothing was combined."
      className="sync-compare-dialog"
      onCancel={onCancel}
      actions={<SyncDialogButton kind="primary" onClick={onCancel}>Keep all</SyncDialogButton>}
    >
      {!loaded ? (
        <div className="sync-compare-loading" role="status">Loading notes…</div>
      ) : (
        <div className="sync-compare-cols">
          {loaded.map(({ id, note }) => (
            <section key={id} className="sync-compare-col" aria-label={getNoteDisplayTitle(note)}>
              <header>
                <FileText size={13} aria-hidden="true" />
                <span className="sync-compare-device">{getNoteDisplayTitle(note)}</span>
                <small>{formatRelativeEditTime(note?.updatedAt)}</small>
              </header>
              <CompareLines lines={getCompareLines(note?.blocksJSON).map((line) => ({ ...line, changed: false }))} />
              <div className="sync-compare-col-actions">
                <button
                  type="button"
                  className="preference-data-button"
                  onMouseDown={preventFocusLoss}
                  onClick={() => onMoveToTrash(id)}
                >
                  Move to Trash
                </button>
              </div>
            </section>
          ))}
        </div>
      )}
    </SyncDialog>
  );
}

const MASS_DELETE_LISTED = 5;

/**
 * Another device permanently deleted many notes at once (design 6.2): nothing goes here until
 * the user answers. Delete here too keeps them 30 days under Settings > Trash.
 */
export function MassDeleteDialog({ pending, onAnswer, onCancel }) {
  const [isBusy, setIsBusy] = useState(false);
  const notes = pending?.notes ?? [];
  const listed = notes.slice(0, MASS_DELETE_LISTED);
  const answer = async (deleteHere) => {
    setIsBusy(true);
    try {
      await onAnswer(deleteHere);
    } finally {
      setIsBusy(false);
    }
  };
  return (
    <SyncDialog
      title={`${pending?.device ?? "Another device"} deleted ${countLabel(notes.length, "note")}`}
      message={`They were permanently deleted there. Nothing has been deleted on ${thisDeviceName()} yet. Deleted notes wait 30 days under Settings > Trash.`}
      onCancel={onCancel}
      actions={(
        <>
          <SyncDialogButton disabled={isBusy} onClick={() => void answer(false)}>Keep them here</SyncDialogButton>
          <SyncDialogButton kind="danger" disabled={isBusy} onClick={() => void answer(true)}>Delete here too</SyncDialogButton>
        </>
      )}
    >
      <div className="sync-result" aria-label="Notes to delete">
        {listed.map((note) => (
          <SyncResultRow key={note.id} Icon={FileText} tone="trash" title={note.title} />
        ))}
        {notes.length > listed.length && (
          <SyncResultRow Icon={FileText} tone="trash" title={`…and ${notes.length - listed.length} more`} />
        )}
      </div>
    </SyncDialog>
  );
}

/**
 * Connecting an empty Google account that is not the one this device last synced with (design
 * 7.3): this device would start a new set of synced notes there, so it asks once more.
 */
export function EmptyAccountDialog({ email, message, onStart, onCancel }) {
  return (
    <SyncDialog
      title="This Google account has no NotePane data. Start syncing with it?"
      message={message || `${email || "This account"} has no synced notes yet. The notes on ${thisDeviceName()} become the first ones there; the account this device synced with before keeps its own.`}
      onCancel={onCancel}
      actions={(
        <>
          <SyncDialogButton onClick={onCancel}>Cancel</SyncDialogButton>
          <SyncDialogButton kind="primary" onClick={onStart}>Start syncing</SyncDialogButton>
        </>
      )}
    />
  );
}

/**
 * The first-run offer (design 4장 2단계-2): sign in with Google now, or not now. Settings > Sync
 * turns it on later.
 */
export function SyncWelcomeDialog({ onStart, onLater }) {
  return (
    <SyncDialog
      title="Keep your notes on every device"
      message="Sign in with Google to sync your notes between your Macs and PCs. You can do this later in Settings."
      className="sync-welcome"
      onCancel={onLater}
      actions={(
        <>
          <SyncDialogButton onClick={onLater}>Not now</SyncDialogButton>
          <SyncDialogButton kind="primary" onClick={onStart}>Sync with Google Drive</SyncDialogButton>
        </>
      )}
    >
      <span className="sync-hero-icon sync-welcome-icon" aria-hidden="true"><Cloud size={22} /></span>
      <ul className="sync-welcome-points">
        <li>Notes are encrypted before they leave {thisDeviceName()}.</li>
        <li>NotePane only uses its own hidden folder in your Drive.</li>
        <li>Everything keeps working offline.</li>
      </ul>
    </SyncDialog>
  );
}

/**
 * A sticky window's note removed by another device (design 6.2): the window stays, with the
 * note under this notice, until the user brings it back or closes the window.
 */
export function SyncRemovedNoteOverlay({ notice, onBringBack, onClose }) {
  const deleted = notice.kind === "deleted";
  return (
    <SyncDialog
      title={deleted ? "This note was deleted on another device." : "This note was moved to Trash on another device."}
      message={deleted
        ? `“${notice.title}” is kept for 30 days under Settings > Trash, Deleted on other devices.`
        : `“${notice.title}” is in the Trash.`}
      className="sync-removed-note"
      onCancel={onClose}
      actions={(
        <>
          <SyncDialogButton onClick={onClose}>Close</SyncDialogButton>
          <SyncDialogButton kind="primary" onClick={onBringBack}>
            {deleted ? "Keep a copy" : "Restore"}
          </SyncDialogButton>
        </>
      )}
    />
  );
}

// The small notice someone who used NotePane before sees once after the update brings sync.
export function SyncUpdateNotice({ onSetUp, onDismiss }) {
  return (
    <div className="sync-update-notice" role="status" aria-label="Sync is new">
      <Cloud size={15} aria-hidden="true" />
      <span>NotePane can now sync your notes between your devices through Google Drive.</span>
      <button type="button" className="preference-data-button" onMouseDown={preventFocusLoss} onClick={onSetUp}>
        Set up
      </button>
      <button type="button" className="preference-data-button" onMouseDown={preventFocusLoss} onClick={onDismiss}>
        Not now
      </button>
    </div>
  );
}

// Above the editor of a note that has versions (design 5.4).
export function VersionNoteBanner({ entry, noteId, onCompare }) {
  return (
    <div className="default-template-suggestion sync-version-banner" role="status">
      <span>{getVersionBannerText(entry, noteId)}</span>
      <button type="button" onMouseDown={preventFocusLoss} onClick={onCompare}>
        <GitCompare className="default-template-suggestion-icon" aria-hidden="true" />
        Compare
      </button>
    </div>
  );
}

/**
 * Disconnecting this device (design 3.3): sync once more first, then show what is still only
 * here before asking.
 */
export function DisconnectDialog({ status, onSyncNow, onConfirm, onCancel }) {
  const thisDevice = thisDeviceName();
  return (
    <SyncDialog
      title={`Disconnect ${thisDevice}?`}
      message={`${thisDevice.charAt(0).toUpperCase()}${thisDevice.slice(1)} stops syncing. Your notes stay here and in Google Drive.`}
      local
      onCancel={onCancel}
      actions={(
        <>
          <SyncDialogButton onClick={onCancel}>Cancel</SyncDialogButton>
          <SyncDialogButton kind="danger" onClick={onConfirm}>Disconnect</SyncDialogButton>
        </>
      )}
    >
      <PendingWorkRows status={status} onSyncNow={onSyncNow} />
    </SyncDialog>
  );
}

// Edits not uploaded yet, steps (deletions, restores, version choices, merges) not finished, and
// attachments only on other devices, each with Sync now.
function PendingWorkRows({ status, onSyncNow }) {
  const pending = status?.pendingCount ?? 0;
  const intents = status?.pendingIntentCount ?? 0;
  const missing = status?.missingAssetCount ?? 0;
  if (pending === 0 && intents === 0 && missing === 0) {
    return null;
  }
  const syncButton = (
    <button type="button" className="preference-data-button" onMouseDown={preventFocusLoss} onClick={onSyncNow}>
      <RefreshCw size={13} aria-hidden="true" />
      Sync now
    </button>
  );
  return (
    <div className="sync-result" aria-label="Not synced yet">
      {pending > 0 && (
        <SyncResultRow
          Icon={Upload}
          tone="pin"
          title={`${countLabel(pending, "change")} ${pending === 1 ? "hasn't" : "haven't"} been uploaded yet`}
          detail={`They stay on ${thisDeviceName()} only.`}
        >
          {syncButton}
        </SyncResultRow>
      )}
      {intents > 0 && (
        <SyncResultRow
          Icon={RefreshCw}
          tone="pin"
          title={`${countLabel(intents, "step")} from ${thisDeviceName()} ${intents === 1 ? "hasn't" : "haven't"} reached the other devices yet`}
          detail="Deletions, restores or version choices made here."
        >
          {syncButton}
        </SyncResultRow>
      )}
      {missing > 0 && (
        <SyncResultRow
          Icon={Download}
          tone="pin"
          title={`${countLabel(missing, "attachment")} ${missing === 1 ? "is" : "are"} only on other devices`}
          detail="Those files won't open here after sync turns off."
        >
          {syncButton}
        </SyncResultRow>
      )}
    </div>
  );
}

/**
 * Deleting NotePane's data from Google Drive (design 7.2). It can't be undone, so the device's
 * name has to be typed first.
 */
export function DeleteDriveDataDialog({ status, onSyncNow, onConfirm, onCancel }) {
  const [typed, setTyped] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const deviceName = status?.deviceName ?? "";
  const matches = typed.trim() === deviceName.trim() && deviceName.trim() !== "";
  const confirm = useCallback(async () => {
    if (!matches || isBusy) {
      return;
    }
    setIsBusy(true);
    try {
      await onConfirm();
    } finally {
      setIsBusy(false);
    }
  }, [isBusy, matches, onConfirm]);
  return (
    <SyncDialog
      title="Delete synced data from Google Drive?"
      message="NotePane's data in your Drive is deleted and sync turns off on every device. The notes on each device stay. This can't be undone."
      local
      onCancel={onCancel}
      actions={(
        <>
          <SyncDialogButton onClick={onCancel}>Cancel</SyncDialogButton>
          <SyncDialogButton kind="danger" disabled={!matches || isBusy} onClick={() => void confirm()}>
            {isBusy ? "Deleting…" : "Delete"}
          </SyncDialogButton>
        </>
      )}
    >
      <PendingWorkRows status={status} onSyncNow={onSyncNow} />
      <input
        className="sync-code sync-code-input"
        aria-label="Device name"
        placeholder={`Type ${deviceName} to confirm`}
        spellCheck={false}
        autoComplete="off"
        data-autofocus=""
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
      />
    </SyncDialog>
  );
}

/**
 * Removing another device (design 7.1). "This device was lost" goes on to change the key, since
 * the lost device still holds it.
 */
export function RemoveDeviceDialog({ device, protection = "code", onConfirm, onCancel }) {
  const [lost, setLost] = useState(false);
  // Without extra protection the Google sign-in is the key: a lost device is shut out in Google.
  if (protection !== "code") {
    return (
      <SyncDialog
        title={`Remove ${device.name}?`}
        message={`${device.name} stops syncing the next time it opens. Its notes stay on it. To sync again it connects again.`}
        local
        onCancel={onCancel}
        actions={(
          <>
            <SyncDialogButton onClick={onCancel}>Cancel</SyncDialogButton>
            <SyncDialogButton kind="danger" onClick={() => onConfirm({ lost: false })}>Remove</SyncDialogButton>
          </>
        )}
      >
        <div className="trash-confirm-message">
          If it was lost, also remove NotePane's access in your Google Account's security settings. Every device then signs in again.
        </div>
      </SyncDialog>
    );
  }
  return (
    <SyncDialog
      title={`Remove ${device.name}?`}
      message={`${device.name} stops syncing the next time it opens. Its notes stay on it. To sync again it needs the recovery code.`}
      local
      onCancel={onCancel}
      actions={(
        <>
          <SyncDialogButton onClick={onCancel}>Cancel</SyncDialogButton>
          <SyncDialogButton kind="danger" onClick={() => onConfirm({ lost })}>Remove</SyncDialogButton>
        </>
      )}
    >
      <label className="sync-check">
        <input type="checkbox" checked={lost} onChange={(event) => setLost(event.target.checked)} />
        This device was lost. Also change the key.
      </label>
      {lost && (
        <div className="trash-confirm-message">
          After the key changes, also remove NotePane's access in your Google Account's security settings. Every device then signs in again.
        </div>
      )}
    </SyncDialog>
  );
}

// Turning extra protection on (a new key and a recovery code, shown next) or off (the Google sign-in
// opens the notes again).
export function ProtectionDialog({ on, error, isBusy, onConfirm, onCancel }) {
  return (
    <SyncDialog
      title={on ? "Turn on extra protection?" : "Turn off extra protection?"}
      message={on
        ? "Your notes in Google Drive are locked again with a new key and a recovery code only you keep. Google can't read them, and nobody who gets into your Google account can either. Every other device asks for the code once. If you lose every device and the code, the notes in Google Drive can't be read."
        : "Your Google sign-in opens your notes on a new device again, and the recovery code is no longer needed. Anyone who gets into your Google account, or Google itself, could then read the notes in Google Drive."}
      local
      onCancel={onCancel}
      actions={(
        <>
          {error && <span className="sync-dialog-error" role="alert">{error}</span>}
          <SyncDialogButton onClick={onCancel}>Cancel</SyncDialogButton>
          <SyncDialogButton kind={on ? "primary" : "danger"} disabled={isBusy} onClick={onConfirm}>
            {isBusy ? (on ? "Turning on…" : "Turning off…") : (on ? "Turn on" : "Turn off")}
          </SyncDialogButton>
        </>
      )}
    />
  );
}

// Changing the key (design 3.4): the new code shows next.
export function ChangeKeyDialog({ error, isBusy, onConfirm, onCancel }) {
  return (
    <SyncDialog
      title="Change the key?"
      message="Everything in Google Drive is locked again with a new key, and you get a new recovery code. Every other device asks for the new code once."
      local
      onCancel={onCancel}
      actions={(
        <>
          {error && <span className="sync-dialog-error" role="alert">{error}</span>}
          <SyncDialogButton onClick={onCancel}>Cancel</SyncDialogButton>
          <SyncDialogButton kind="primary" disabled={isBusy} onClick={onConfirm}>
            {isBusy ? "Changing…" : "Change key"}
          </SyncDialogButton>
        </>
      )}
    />
  );
}
