import {
  ArrowUp,
  Check,
  Copy,
  FileText,
  Folder,
  FolderInput,
  Lock,
  PenLine,
  Plus,
  RotateCcw,
  Settings2,
  Sparkles,
  SquarePen,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { preventFocusLoss } from "../editor/images.js";
import { noteToMarkdown } from "../editor/noteConversion.js";
import { formatTokens } from "../model/ai.js";
import { chatChanges, markdownTitle, parseChatAnswer } from "../model/aiChat.js";
import { getShortcutLabel } from "../model/keyboardShortcuts.js";
import { getNoteDisplayTitle } from "../model/notes.js";
import { alignVersions, foldSameRows } from "../model/versionDiff.js";
import { AnswerPreview } from "./AiCommandBox.jsx";

// The AI chat panel (docs/ai.md, "AI chat"), at the right of the tabs window: what each message
// sends, the conversation, and the changes an answer proposes as cards to apply or not.

const SETTINGS_ERRORS = new Set(["ai_off", "ai_no_model", "ai_no_key", "ai_signed_out"]);
const MENTION_LIMIT = 8;
const EXAMPLES = [
  "Summarize these notes",
  "What is still open across these notes?",
  "Rewrite each note in the same format",
];

const KIND_LABELS = { rewrite: "Rewrite", create: "New note", move: "Move", trash: "Move to Trash" };
const KIND_ICONS = { rewrite: PenLine, create: SquarePen, move: FolderInput, trash: Trash2 };

function ChatButton({ Icon, primary = false, children, keyLabel = null, ...props }) {
  return (
    <button
      type="button"
      className={`ai-box-button${primary ? " is-primary" : ""}`}
      onMouseDown={preventFocusLoss}
      {...props}
    >
      {Icon && <Icon size={13} aria-hidden="true" />}
      {children}
      {keyLabel && <kbd className="ai-box-key">{keyLabel}</kbd>}
    </button>
  );
}

// The `@query` just before the caret, or null.
function mentionAt(text, caret) {
  const match = text.slice(0, caret).match(/(^|\s)@([^\s@]*)$/);
  return match ? { query: match[2], start: caret - match[2].length - 1 } : null;
}

function useMentionOptions(query, { notes, folders, attached }) {
  return useMemo(() => {
    if (query === null) {
      return [];
    }
    const needle = query.toLocaleLowerCase();
    const taken = new Set(attached.map((entry) => `${entry.kind}:${entry.id}`));
    const folderOptions = folders
      .filter((folder) => folder.name.toLocaleLowerCase().includes(needle))
      .map((folder) => ({
        kind: "folder",
        id: folder.id,
        label: folder.name,
        detail: `${notes.filter((note) => note.folderId === folder.id).length} notes`,
      }));
    const noteOptions = notes
      .map((note) => ({ kind: "note", id: note.id, label: getNoteDisplayTitle(note), folderId: note.folderId }))
      .filter((option) => option.label.toLocaleLowerCase().includes(needle))
      .map((option) => ({ ...option, detail: folders.find((folder) => folder.id === option.folderId)?.name ?? "" }));
    return [...folderOptions, ...noteOptions]
      .filter((option) => !taken.has(`${option.kind}:${option.id}`))
      .slice(0, MENTION_LIMIT);
  }, [attached, folders, notes, query]);
}

// The note as it is now against the rewrite, line by line, with long runs of equal lines folded.
function RewriteDiff({ note, markdown }) {
  const [before, setBefore] = useState(null);
  useEffect(() => {
    let active = true;
    void noteToMarkdown(note).then((text) => {
      if (active) {
        setBefore(text);
      }
    });
    return () => {
      active = false;
    };
  }, [note]);
  if (before === null) {
    return null;
  }
  const lines = (text) => text.split("\n").map((line) => ({ text: line }));
  const rows = foldSameRows(alignVersions(lines(before.trimEnd()), lines(markdown.trimEnd())));
  return (
    <div className="ai-chat-diff" aria-label="Changes">
      {rows.map((row, index) => {
        if (row.kind === "fold") {
          return <div key={index} className="ai-chat-diff-fold">{`${row.count} unchanged lines`}</div>;
        }
        if (row.kind === "same") {
          return <div key={index} className="ai-chat-diff-line">{row.left.text || "\u00a0"}</div>;
        }
        return (
          <Fragment key={index}>
            {/* A line only one side has comes without parts, as a whole line taken out or put in. */}
            {row.left && (
              <div className="ai-chat-diff-line is-removed">
                {row.leftParts
                  ? row.leftParts.map((part, partIndex) => (part.changed ? <del key={partIndex}>{part.text}</del> : part.text))
                  : row.left.text}
              </div>
            )}
            {row.right && (
              <div className="ai-chat-diff-line is-added">
                {row.rightParts
                  ? row.rightParts.map((part, partIndex) => (part.changed ? <ins key={partIndex}>{part.text}</ins> : part.text))
                  : row.right.text}
              </div>
            )}
          </Fragment>
        );
      })}
    </div>
  );
}

function changeTitle(change, notesById) {
  if (change.kind === "create") {
    return markdownTitle(change.markdown) || "Untitled";
  }
  const note = notesById.get(change.noteId);
  return note ? getNoteDisplayTitle(note) : "A note that is gone";
}

function changeDetail(change) {
  if (change.kind === "create") {
    return change.folder ? `in ${change.folder}` : "";
  }
  if (change.kind === "move") {
    return change.folder ? `to ${change.folder}` : "out of its folder";
  }
  return "";
}

// One answer's proposed changes: each checked to apply, Compare to see it, then Apply (or Undo all).
function ChangeCards({ message, changes, notesById, chat, applyKey }) {
  const [checked, setChecked] = useState(() => new Set(changes.map((change) => change.key)));
  const [opened, setOpened] = useState(null);
  const applied = message.applied && !message.applied.undone ? message.applied : null;
  const undone = Boolean(message.applied?.undone);
  const chosen = changes.filter((change) => checked.has(change.key) && (change.kind === "create" || notesById.has(change.noteId)));
  const toggle = (key) => setChecked((current) => {
    const next = new Set(current);
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    return next;
  });

  return (
    <div className="ai-chat-changes" role="group" aria-label="Proposed changes">
      {changes.map((change) => {
        const Icon = KIND_ICONS[change.kind];
        const gone = change.kind !== "create" && !notesById.has(change.noteId);
        const isApplied = applied?.keys.includes(change.key);
        const canCompare = change.kind === "rewrite" ? !gone : change.kind === "create";
        return (
          <div key={change.key} className="ai-chat-change" data-kind={change.kind} data-applied={isApplied ? "true" : undefined}>
            <div className="ai-chat-change-head">
              {applied || undone ? (
                <span className="ai-chat-change-state" aria-hidden="true">{isApplied ? <Check size={13} /> : null}</span>
              ) : (
                <input
                  type="checkbox"
                  className="ai-chat-change-check"
                  aria-label={`${KIND_LABELS[change.kind]} ${changeTitle(change, notesById)}`}
                  checked={checked.has(change.key) && !gone}
                  disabled={gone || message.applying}
                  onChange={() => toggle(change.key)}
                />
              )}
              <Icon size={13} className="ai-chat-change-icon" aria-hidden="true" />
              <span className="ai-chat-change-kind">{KIND_LABELS[change.kind]}</span>
              <span className="ai-chat-change-title">{changeTitle(change, notesById)}</span>
              {changeDetail(change) && <span className="ai-chat-change-detail">{changeDetail(change)}</span>}
              {canCompare && (
                <button
                  type="button"
                  className="ai-chat-link"
                  aria-expanded={opened === change.key}
                  onMouseDown={preventFocusLoss}
                  onClick={() => setOpened((current) => (current === change.key ? null : change.key))}
                >
                  {opened === change.key ? "Hide" : change.kind === "rewrite" ? "Compare" : "Preview"}
                </button>
              )}
            </div>
            {opened === change.key && change.kind === "rewrite" && (
              <RewriteDiff note={notesById.get(change.noteId)} markdown={change.markdown} />
            )}
            {opened === change.key && change.kind === "create" && (
              <div className="ai-chat-preview"><AnswerPreview text={change.markdown} streaming={false} /></div>
            )}
          </div>
        );
      })}
      <div className="ai-chat-changes-actions">
        {!applied && !undone && (
          <ChatButton
            primary
            disabled={chosen.length === 0 || message.applying}
            keyLabel={applyKey}
            onClick={() => void chat.apply(message.id, chosen.map((change) => change.key))}
          >
            {chosen.length === 1 ? "Apply 1 change" : `Apply ${chosen.length} changes`}
          </ChatButton>
        )}
        {applied && (
          <>
            <span className="ai-chat-changes-note" role="status">
              {applied.keys.length === 1 ? "Applied 1 change." : `Applied ${applied.keys.length} changes.`}
            </span>
            <ChatButton Icon={RotateCcw} disabled={message.applying} onClick={() => void chat.undo(message.id)}>Undo all</ChatButton>
          </>
        )}
        {undone && <span className="ai-chat-changes-note" role="status">Undone. The notes are as they were.</span>}
      </div>
    </div>
  );
}

function AssistantMessage({ message, notesById, chat, applyKey }) {
  const parts = useMemo(() => parseChatAnswer(message.content, message.refs ?? {}), [message.content, message.refs]);
  const changes = useMemo(() => chatChanges(parts), [parts]);
  const words = parts.filter((part) => part.type === "text").map((part) => part.text).join("\n\n");
  const [copied, setCopied] = useState(false);
  return (
    <div className="ai-chat-message is-assistant">
      {parts.filter((part) => part.type === "text").map((part, index) => (
        <AnswerPreview key={index} text={part.text} streaming={false} />
      ))}
      {changes.length > 0 && (
        <ChangeCards message={message} changes={changes} notesById={notesById} chat={chat} applyKey={applyKey} />
      )}
      {message.stopped && <div className="ai-chat-meta">Stopped.</div>}
      <div className="ai-chat-meta">
        <span>{formatTokens(message.usage) || "Tokens not reported"}</span>
        {Number.isFinite(message.noteCount) && <span>{message.noteCount === 1 ? "1 note sent" : `${message.noteCount} notes sent`}</span>}
        {words && (
          <button
            type="button"
            className="ai-chat-link"
            onMouseDown={preventFocusLoss}
            onClick={() => {
              void navigator.clipboard?.writeText(words);
              setCopied(true);
            }}
          >
            <Copy size={11} aria-hidden="true" />
            {copied ? "Copied" : "Copy"}
          </button>
        )}
      </div>
    </div>
  );
}

function Chip({ Icon, label, detail = "", onRemove, removeLabel, muted = false, onClick = null }) {
  return (
    <span className={`ai-chat-chip${muted ? " is-muted" : ""}`}>
      {onClick ? (
        <button type="button" className="ai-chat-chip-main" onMouseDown={preventFocusLoss} onClick={onClick}>
          <Icon size={12} aria-hidden="true" />
          <span className="ai-chat-chip-label">{label}</span>
        </button>
      ) : (
        <>
          <Icon size={12} aria-hidden="true" />
          <span className="ai-chat-chip-label">{label}</span>
          {detail && <span className="ai-chat-chip-detail">{detail}</span>}
        </>
      )}
      {onRemove && (
        <button type="button" className="ai-chat-chip-remove" aria-label={removeLabel} onMouseDown={preventFocusLoss} onClick={onRemove}>
          <X size={11} aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

export function AiChatPanel({ chat, notes, folders, currentNote, modelName, shortcut, onOpenSettings, onFocusEditor }) {
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionClosed, setMentionClosed] = useState(false);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const liveNotes = useMemo(() => notes.filter((note) => !note.trashedAt && !note.versionOf), [notes]);
  const notesById = useMemo(() => new Map(liveNotes.map((note) => [note.id, note])), [liveNotes]);
  const mention = mentionClosed ? null : mentionAt(text, caret);
  const options = useMentionOptions(mention ? mention.query : null, { notes: liveNotes, folders, attached: chat.attached });
  const applyKey = getShortcutLabel("Mod+Enter");
  const running = Boolean(chat.pending);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, [chat.focusRequest]);

  // The newest message stays in view as it comes in.
  const lastLength = chat.pending?.text.length ?? 0;
  useEffect(() => {
    const list = listRef.current;
    if (list) {
      list.scrollTop = list.scrollHeight;
    }
  }, [chat.messages.length, lastLength, chat.error]);

  useEffect(() => {
    setMentionIndex(0);
  }, [mention?.query]);

  const pick = (option) => {
    chat.attach(option);
    const next = `${text.slice(0, mention.start)}${text.slice(caret)}`;
    setText(next);
    setCaret(mention.start);
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(mention.start, mention.start);
    });
  };

  // The newest answer whose cards are still to apply, for Mod+Enter.
  const latestUnapplied = [...chat.messages].reverse().find((message) => message.role === "assistant");
  const applyLatest = () => {
    if (!latestUnapplied || latestUnapplied.applied) {
      return;
    }
    const changes = chatChanges(parseChatAnswer(latestUnapplied.content, latestUnapplied.refs ?? {}))
      .filter((change) => change.kind === "create" || notesById.has(change.noteId));
    if (changes.length > 0) {
      void chat.apply(latestUnapplied.id, changes.map((change) => change.key));
    }
  };

  const submit = () => {
    if (chat.send(text)) {
      setText("");
      setCaret(0);
    }
  };

  const onKeyDown = (event) => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    if (options.length > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setMentionIndex((index) => (index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        pick(options[mentionIndex]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setMentionClosed(true);
        return;
      }
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (running) {
        chat.stop();
      } else {
        onFocusEditor();
      }
      return;
    }
    if (mod && event.key === "Enter") {
      event.preventDefault();
      applyLatest();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  const folderCount = (folderId) => liveNotes.filter((note) => note.folderId === folderId).length;
  const currentTitle = currentNote ? getNoteDisplayTitle(currentNote) : "";

  return (
    <aside className="ai-chat" aria-label="AI chat" data-testid="ai-chat">
      <div className="ai-chat-head">
        <span className="ai-box-mark" data-running={running ? "true" : undefined} aria-hidden="true"><Sparkles size={14} /></span>
        <span className="ai-chat-title">AI chat</span>
        {modelName && <span className="ai-box-model">{modelName}</span>}
        <button
          type="button"
          className="ai-chat-icon-button has-tooltip"
          aria-label="New chat"
          data-tooltip="New chat"
          disabled={chat.messages.length === 0 && !running}
          onMouseDown={preventFocusLoss}
          onClick={() => {
            chat.newChat();
            inputRef.current?.focus();
          }}
        >
          <SquarePen size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="ai-chat-icon-button has-tooltip"
          aria-label="Close AI chat"
          data-tooltip={shortcut ? `Close (${getShortcutLabel(shortcut)})` : "Close"}
          onMouseDown={preventFocusLoss}
          onClick={() => {
            chat.close();
            onFocusEditor();
          }}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>

      <div className="ai-chat-context" role="group" aria-label="Notes sent with each message">
        {currentNote && (chat.includeCurrent ? (
          <Chip
            Icon={FileText}
            label={currentTitle}
            detail="this note"
            removeLabel="Don't send this note"
            onRemove={() => chat.setIncludeCurrent(false)}
          />
        ) : (
          <Chip Icon={Plus} label="This note" muted onClick={() => chat.setIncludeCurrent(true)} />
        ))}
        {chat.attached.map((entry) => {
          if (entry.kind === "folder") {
            const folder = folders.find((item) => item.id === entry.id);
            return folder ? (
              <Chip
                key={`folder-${entry.id}`}
                Icon={Folder}
                label={folder.name}
                detail={String(folderCount(folder.id))}
                removeLabel={`Remove ${folder.name}`}
                onRemove={() => chat.detach(entry)}
              />
            ) : null;
          }
          const note = notesById.get(entry.id);
          return note ? (
            <Chip
              key={`note-${entry.id}`}
              Icon={FileText}
              label={getNoteDisplayTitle(note)}
              removeLabel={`Remove ${getNoteDisplayTitle(note)}`}
              onRemove={() => chat.detach(entry)}
            />
          ) : null;
        })}
        <button
          type="button"
          className="ai-chat-add"
          onMouseDown={preventFocusLoss}
          onClick={() => {
            const next = `${text}${text && !/\s$/.test(text) ? " " : ""}@`;
            setText(next);
            setCaret(next.length);
            setMentionClosed(false);
            window.requestAnimationFrame(() => {
              inputRef.current?.focus();
              inputRef.current?.setSelectionRange(next.length, next.length);
            });
          }}
        >
          <Plus size={12} aria-hidden="true" />
          Add
        </button>
        <span className="ai-chat-estimate" title="A rough count of what the next message sends">
          {`${chat.sendingNotes.length === 1 ? "1 note" : `${chat.sendingNotes.length} notes`} · about ${chat.estimate.toLocaleString("en-US")} tokens`}
        </span>
      </div>

      <div ref={listRef} className="ai-chat-list" aria-live="polite">
        {!chat.enabled && (
          <div className="ai-box-error is-hint" role="alert">
            AI is off. Turn it on and connect a model in Settings › AI.
            {onOpenSettings && <div className="ai-chat-hint-actions"><ChatButton Icon={Settings2} onClick={onOpenSettings}>Settings › AI</ChatButton></div>}
          </div>
        )}
        {chat.enabled && chat.messages.length === 0 && !running && (
          <div className="ai-chat-empty">
            <p>Ask about the notes above. Type <kbd className="ai-box-key">@</kbd> to add notes or a folder.</p>
            <p>Changes come as cards: nothing changes until you apply them, and Undo puts them back.</p>
            <div className="ai-chat-examples">
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  className="ai-chat-example"
                  onMouseDown={preventFocusLoss}
                  onClick={() => {
                    setText(example);
                    setCaret(example.length);
                    inputRef.current?.focus();
                  }}
                >
                  {example}
                </button>
              ))}
            </div>
          </div>
        )}
        {chat.messages.map((message) => (message.role === "user" ? (
          <div key={message.id} className="ai-chat-message is-user">{message.content}</div>
        ) : (
          <AssistantMessage key={message.id} message={message} notesById={notesById} chat={chat} applyKey={message === latestUnapplied ? applyKey : null} />
        )))}
        {chat.pending && (
          <div className="ai-chat-message is-assistant" data-pending="true">
            {chat.pending.hidden && (
              <div className="ai-box-hidden" role="note">
                <Lock size={12} aria-hidden="true" />
                {`Not sent to the model: ${chat.pending.hidden}.`}
              </div>
            )}
            {(() => {
              const parts = parseChatAnswer(chat.pending.text, {});
              const words = parts.filter((part) => part.type === "text").map((part) => part.text).join("\n\n");
              const writing = parts.some((part) => part.type !== "text");
              return (
                <>
                  {words && <AnswerPreview text={words} streaming={!writing} />}
                  {(writing || !words) && (
                    <div className="ai-box-waiting" role="status">
                      <span className="ai-box-shimmer" aria-hidden="true" />
                      {writing ? "Writing changes…" : `Reading ${chat.pending.noteCount === 1 ? "1 note" : `${chat.pending.noteCount} notes`}…`}
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        )}
        {chat.error && (
          <div className="ai-chat-error" role="alert">
            {chat.error.message || "The AI could not answer."}
            <div className="ai-chat-hint-actions">
              <ChatButton Icon={RotateCcw} onClick={chat.retry}>Try again</ChatButton>
              {SETTINGS_ERRORS.has(chat.error.code) && onOpenSettings && (
                <ChatButton Icon={Settings2} onClick={onOpenSettings}>Settings › AI</ChatButton>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="ai-chat-composer">
        {options.length > 0 && (
          <div className="ai-chat-mentions" role="listbox" aria-label="Add to the chat">
            {options.map((option, index) => (
              <button
                key={`${option.kind}-${option.id}`}
                type="button"
                role="option"
                aria-selected={index === mentionIndex ? "true" : "false"}
                className="ai-box-option"
                onMouseDown={preventFocusLoss}
                onMouseEnter={() => setMentionIndex(index)}
                onClick={() => pick(option)}
              >
                <span className="ai-box-option-icon" aria-hidden="true">
                  {option.kind === "folder" ? <Folder size={14} /> : <FileText size={14} />}
                </span>
                <span className="ai-box-option-label">{option.label}</span>
                <span className="ai-box-option-scope">{option.detail}</span>
              </button>
            ))}
          </div>
        )}
        <div className="ai-chat-input-row">
          <textarea
            ref={inputRef}
            className="ai-chat-input"
            aria-label="Message AI"
            placeholder={chat.enabled ? "Ask about your notes… (@ to add notes)" : "Turn on AI in Settings › AI"}
            rows={2}
            value={text}
            disabled={!chat.enabled}
            onChange={(event) => {
              setText(event.target.value);
              setCaret(event.target.selectionStart);
              setMentionClosed(false);
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
          />
          {running ? (
            <button type="button" className="ai-chat-send" aria-label="Stop" onMouseDown={preventFocusLoss} onClick={chat.stop}>
              <Square size={13} aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              className="ai-chat-send"
              aria-label="Send"
              disabled={!text.trim() || !chat.enabled}
              onMouseDown={preventFocusLoss}
              onClick={submit}
            >
              <ArrowUp size={14} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="ai-chat-keys">
          <span><kbd className="ai-box-key">⏎</kbd> send</span>
          <span><kbd className="ai-box-key">⇧⏎</kbd> new line</span>
          <span><kbd className="ai-box-key">@</kbd> add notes</span>
          <span><kbd className="ai-box-key">esc</kbd> back to the note</span>
        </div>
      </div>
    </aside>
  );
}
