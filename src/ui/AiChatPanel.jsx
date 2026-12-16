import {
  ArrowUp,
  AtSign,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  FileText,
  Folder,
  FolderInput,
  Library,
  List,
  Lock,
  MessageSquareText,
  Paperclip,
  PenLine,
  Plus,
  RotateCcw,
  Search,
  Settings2,
  Sparkles,
  Square,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { electronApi } from "../constants.js";
import { preventFocusLoss } from "../editor/images.js";
import { noteToMarkdown } from "../editor/noteConversion.js";
import { CHAT_WIDTH } from "../hooks/useAiChat.js";
import { connectionName, formatTokens, pickerGroups } from "../model/ai.js";
import { chatChanges, markdownTitle, parseChatAnswer } from "../model/aiChat.js";
import { getShortcutLabel } from "../model/keyboardShortcuts.js";
import { getNoteDisplayTitle } from "../model/notes.js";
import { alignVersions, foldSameRows } from "../model/versionDiff.js";

// The AI chat panel (docs/ai.md, "AI chat"), at the right of the tabs window: the conversation,
// the changes an answer proposes as cards to apply or not, and the field with the notes each
// message sends. Its left edge drags to resize it.

const SETTINGS_ERRORS = new Set(["ai_off", "ai_no_model", "ai_no_key", "ai_signed_out"]);
const MENTION_LIMIT = 8;
const RESIZE_STEP = 16;
const EXAMPLES = [
  "Summarize these notes",
  "What is still open across these notes?",
  "Rewrite each note in the same format",
];

const KIND_LABELS = { rewrite: "Rewrite", create: "New note", move: "Move", trash: "Trash" };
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

// ---------------------------------------------------------------------------
// The answer's Markdown, read lightly: headings, lists and checkboxes, quotes, code, tables, and
// bold, italic, code and links inside a line. Links show as text, not as something to follow.

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*|__[^_\n]+__)|(\*[^*\s\n][^*\n]*\*|_[^_\s\n][^_\n]*_)|(\[[^\]\n]+\]\([^)\s]+\))/g;

function Inline({ text }) {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) {
      parts.push(text.slice(last, match.index));
    }
    const [token] = match;
    const key = parts.length;
    if (match[1]) {
      parts.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (match[2]) {
      parts.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (match[3]) {
      parts.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else {
      const link = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      parts.push(<span key={key} className="ai-chat-md-link" title={link[2]}>{link[1]}</span>);
    }
    last = match.index + token.length;
  }
  if (last < text.length) {
    parts.push(text.slice(last));
  }
  return parts;
}

const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());

function ChatMarkdown({ text, streaming = false }) {
  const lines = text.split("\n");
  const blocks = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const key = blocks.length;
    const fence = line.match(/^\s*```/);
    if (fence) {
      const code = [];
      index += 1;
      while (index < lines.length && !/^\s*```/.test(lines[index])) {
        code.push(lines[index]);
        index += 1;
      }
      blocks.push(<pre key={key} className="ai-chat-md-code"><code>{code.join("\n")}</code></pre>);
      continue;
    }
    if (line.includes("|") && TABLE_RULE.test(lines[index + 1] ?? "")) {
      const head = cells(line);
      const rows = [];
      index += 2;
      while (index < lines.length && lines[index].includes("|")) {
        rows.push(cells(lines[index]));
        index += 1;
      }
      index -= 1;
      blocks.push(
        <div key={key} className="ai-chat-md-table">
          <table>
            <thead><tr>{head.map((cell, cellIndex) => <th key={cellIndex}><Inline text={cell} /></th>)}</tr></thead>
            <tbody>{rows.map((row, rowIndex) => (
              <tr key={rowIndex}>{head.map((_, cellIndex) => <td key={cellIndex}><Inline text={row[cellIndex] ?? ""} /></td>)}</tr>
            ))}</tbody>
          </table>
        </div>,
      );
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      blocks.push(<div key={key} className={`ai-chat-md-heading is-h${Math.min(heading[1].length, 3)}`}><Inline text={heading[2]} /></div>);
      continue;
    }
    if (/^\s*([-*_])\s*\1\s*\1[\s\1]*$/.test(line)) {
      blocks.push(<hr key={key} className="ai-chat-md-rule" />);
      continue;
    }
    const indent = Math.min(Math.floor((line.match(/^\s*/)[0].length) / 2), 4);
    const todo = line.match(/^\s*[-*+]\s+\[([ xX]?)\]\s*(.*)$/);
    if (todo) {
      const done = todo[1].toLowerCase() === "x";
      blocks.push(
        <div key={key} className="ai-chat-md-item is-todo" data-done={done ? "true" : undefined} style={{ "--md-indent": indent }}>
          <span className="ai-chat-md-check" aria-hidden="true">{done && <Check size={10} />}</span>
          <span><Inline text={todo[2]} /></span>
        </div>,
      );
      continue;
    }
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bullet) {
      blocks.push(<div key={key} className="ai-chat-md-item is-bullet" style={{ "--md-indent": indent }}><Inline text={bullet[1]} /></div>);
      continue;
    }
    const numbered = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
    if (numbered) {
      blocks.push(
        <div key={key} className="ai-chat-md-item is-numbered" style={{ "--md-indent": indent }}>
          <span className="ai-chat-md-number">{`${numbered[1]}.`}</span>
          <span><Inline text={numbered[2]} /></span>
        </div>,
      );
      continue;
    }
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      blocks.push(<div key={key} className="ai-chat-md-quote"><Inline text={quote[1]} /></div>);
      continue;
    }
    if (!line.trim()) {
      blocks.push(<div key={key} className="ai-chat-md-gap" />);
      continue;
    }
    blocks.push(<p key={key} className="ai-chat-md-p"><Inline text={line} /></p>);
  }
  return (
    <div className="ai-chat-md">
      {blocks}
      {streaming && <span className="ai-box-caret" aria-hidden="true" />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The model and its reasoning effort, picked from the head: every ready connection's models
// (listed when the menu opens), filtered as you type, and the effort the picked connection
// offers. Both are Settings › AI's own settings, so the AI box uses them too.

const effortLabel = (value) => value[0].toUpperCase() + value.slice(1);

function ModelMenu({ status, onClose, onOpenSettings }) {
  const api = electronApi?.ai ?? null;
  const [models, setModels] = useState({});
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const menuRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    inputRef.current?.focus();
    let active = true;
    for (const connection of status.connections) {
      if (status.providers[connection.id]?.ready === false) {
        continue;
      }
      void api?.models(connection.id).then((result) => {
        if (active) {
          setModels((current) => ({
            ...current,
            [connection.id]: result?.ok ? { state: "ok", models: result.value } : { state: "error", models: [] },
          }));
        }
      });
    }
    return () => {
      active = false;
    };
  }, [api, status.connections, status.providers]);

  useEffect(() => {
    const handlePointerDown = (event) => {
      if (!menuRef.current?.contains(event.target) && !event.target.closest?.(".ai-chat-model")) {
        onClose();
      }
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [onClose]);

  const { groups, custom } = pickerGroups(status, models, query);
  const options = [
    ...groups.flatMap((group) => group.models.map((model) => ({ provider: group.provider, model: model.id, name: model.name || model.id, group: group.label }))),
    ...custom.map((entry) => ({ provider: entry.provider, model: entry.model, name: `Use “${entry.model}”`, group: entry.label })),
  ];
  const current = status.model;
  const connection = status.connections.find((entry) => entry.id === current?.provider);
  const efforts = connection?.efforts ?? [];
  const effort = status.effort?.[current?.provider] ?? connection?.defaultEffort;

  const choose = (option) => {
    void api?.configure({ model: { provider: option.provider, model: option.model } });
    setQuery("");
  };

  return (
    <div ref={menuRef} className="ai-chat-menu" role="dialog" aria-label="Model and effort">
      <input
        ref={inputRef}
        className="ai-chat-menu-search"
        aria-label="Find a model"
        placeholder="Find a model…"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setIndex(0);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setIndex((value) => (options.length ? (value + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length : 0));
          } else if (event.key === "Enter" && options[index]) {
            event.preventDefault();
            choose(options[index]);
          }
        }}
      />
      <div className="ai-chat-menu-list" role="listbox" aria-label="Models">
        {options.length === 0 && <div className="ai-chat-menu-empty">{Object.keys(models).length === 0 ? "Listing models…" : "No model matches."}</div>}
        {options.map((option, optionIndex) => {
          const picked = current?.provider === option.provider && current?.model === option.model;
          const head = optionIndex === 0 || options[optionIndex - 1].group !== option.group;
          return (
            <Fragment key={`${option.provider}/${option.model}/${optionIndex}`}>
              {head && <div className="ai-chat-menu-group">{option.group}</div>}
              <button
                type="button"
                role="option"
                aria-selected={optionIndex === index ? "true" : "false"}
                className="ai-chat-menu-option"
                data-picked={picked ? "true" : undefined}
                onMouseDown={preventFocusLoss}
                onMouseEnter={() => setIndex(optionIndex)}
                onClick={() => choose(option)}
              >
                <span className="ai-chat-menu-option-name">{option.name}</span>
                {picked && <Check size={13} aria-hidden="true" />}
              </button>
            </Fragment>
          );
        })}
      </div>
      {efforts.length > 0 && (
        <div className="ai-chat-menu-effort">
          <div className="ai-chat-menu-label">
            Reasoning effort
            <span>{connectionName(status, current.provider)}</span>
          </div>
          <div className="ai-chat-segmented" role="radiogroup" aria-label="Reasoning effort">
            {efforts.map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={value === effort ? "true" : "false"}
                onMouseDown={preventFocusLoss}
                onClick={() => void api?.configure({ effort: { provider: current.provider, value } })}
              >
                {effortLabel(value)}
              </button>
            ))}
          </div>
          <div className="ai-chat-menu-hint">Higher thinks longer and uses more tokens.</div>
        </div>
      )}
      {onOpenSettings && (
        <button type="button" className="ai-chat-menu-footer" onMouseDown={preventFocusLoss} onClick={onOpenSettings}>
          <Settings2 size={13} aria-hidden="true" />
          Connections in Settings › AI
        </button>
      )}
    </div>
  );
}

// What the model did before it answered: what it said it would do, the searches, lists and notes
// it read. Open while the answer is being written; folded once it is there.
const STEP_ICONS = { list_notes: List, search_notes: Search, read_notes: BookOpen, note: MessageSquareText };

function ToolSteps({ steps, running = false }) {
  const [open, setOpen] = useState(false);
  const shown = running || open;
  const tools = steps.filter((step) => step.name !== "note").length;
  return (
    <div className="ai-chat-steps" data-open={shown ? "true" : undefined}>
      {!running && (
        <button type="button" className="ai-chat-steps-toggle" aria-expanded={open} onMouseDown={preventFocusLoss} onClick={() => setOpen((value) => !value)}>
          <Search size={12} aria-hidden="true" />
          {tools === 1 ? "Looked through notes · 1 step" : `Looked through notes · ${tools} steps`}
          <ChevronDown size={12} aria-hidden="true" />
        </button>
      )}
      {shown && (
        <ol className="ai-chat-steps-list" aria-label="Steps">
          {steps.map((step, index) => {
            const Icon = STEP_ICONS[step.name] ?? Search;
            return (
              <li key={index} className="ai-chat-step" data-kind={step.name === "note" ? "note" : "tool"}>
                <Icon size={12} aria-hidden="true" />
                <span className="ai-chat-step-label">{step.label}</span>
                {step.detail && <span className="ai-chat-step-detail">{step.detail}</span>}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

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
                  : row.left.text || "\u00a0"}
              </div>
            )}
            {row.right && (
              <div className="ai-chat-diff-line is-added">
                {row.rightParts
                  ? row.rightParts.map((part, partIndex) => (part.changed ? <ins key={partIndex}>{part.text}</ins> : part.text))
                  : row.right.text || "\u00a0"}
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
  const settled = Boolean(applied || undone);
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
    <div className="ai-chat-changes" role="group" aria-label="Proposed changes" data-state={applied ? "applied" : undone ? "undone" : undefined}>
      <div className="ai-chat-changes-head">
        <span>{changes.length === 1 ? "1 proposed change" : `${changes.length} proposed changes`}</span>
        {!settled && changes.length > 1 && (
          <button
            type="button"
            className="ai-chat-link"
            onMouseDown={preventFocusLoss}
            onClick={() => setChecked(chosen.length === changes.length ? new Set() : new Set(changes.map((change) => change.key)))}
          >
            {chosen.length === changes.length ? "Select none" : "Select all"}
          </button>
        )}
      </div>
      {changes.map((change) => {
        const Icon = KIND_ICONS[change.kind];
        const gone = change.kind !== "create" && !notesById.has(change.noteId);
        const isApplied = applied?.keys.includes(change.key);
        const canCompare = change.kind === "rewrite" ? !gone : change.kind === "create";
        const isOpen = opened === change.key;
        return (
          <div key={change.key} className="ai-chat-change" data-kind={change.kind} data-applied={isApplied ? "true" : undefined} data-open={isOpen ? "true" : undefined}>
            <div className="ai-chat-change-head">
              {settled ? (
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
              <span className="ai-chat-change-kind"><Icon size={12} aria-hidden="true" />{KIND_LABELS[change.kind]}</span>
              <span className="ai-chat-change-title">{changeTitle(change, notesById)}</span>
              {changeDetail(change) && <span className="ai-chat-change-detail">{changeDetail(change)}</span>}
              {canCompare && (
                <button
                  type="button"
                  className="ai-chat-change-toggle"
                  aria-expanded={isOpen}
                  onMouseDown={preventFocusLoss}
                  onClick={() => setOpened((current) => (current === change.key ? null : change.key))}
                >
                  {isOpen ? "Hide" : change.kind === "rewrite" ? "Compare" : "Preview"}
                  <ChevronDown size={12} aria-hidden="true" />
                </button>
              )}
            </div>
            {isOpen && change.kind === "rewrite" && (
              <RewriteDiff note={notesById.get(change.noteId)} markdown={change.markdown} />
            )}
            {isOpen && change.kind === "create" && (
              <div className="ai-chat-preview"><ChatMarkdown text={change.markdown} /></div>
            )}
          </div>
        );
      })}
      <div className="ai-chat-changes-actions">
        {!settled && (
          <>
            <span className="ai-chat-changes-note">Nothing changes until you apply.</span>
            <ChatButton
              primary
              disabled={chosen.length === 0 || message.applying}
              keyLabel={applyKey}
              onClick={() => void chat.apply(message.id, chosen.map((change) => change.key))}
            >
              {chosen.length === 1 ? "Apply 1 change" : `Apply ${chosen.length} changes`}
            </ChatButton>
          </>
        )}
        {applied && (
          <>
            <span className="ai-chat-changes-note is-done" role="status">
              <Check size={13} aria-hidden="true" />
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

function AssistantMessage({ message, notesById, chat, applyKey, isLast }) {
  const parts = useMemo(
    () => parseChatAnswer(message.content, message.refs ?? {}, message.readable ?? null),
    [message.content, message.readable, message.refs],
  );
  const changes = useMemo(() => chatChanges(parts), [parts]);
  const words = parts.filter((part) => part.type === "text").map((part) => part.text).join("\n\n");
  const [copied, setCopied] = useState(false);
  return (
    <div className="ai-chat-message is-assistant">
      {message.steps?.length > 0 && <ToolSteps steps={message.steps} />}
      {words && <ChatMarkdown text={words} />}
      {changes.length > 0 && (
        <ChangeCards message={message} changes={changes} notesById={notesById} chat={chat} applyKey={applyKey} />
      )}
      {message.stopped && <div className="ai-chat-meta">Stopped.</div>}
      <div className="ai-chat-meta">
        <span>{formatTokens(message.usage) || "Tokens not reported"}</span>
        {Number.isFinite(message.noteCount) && <span>{message.noteCount === 1 ? "1 note sent" : `${message.noteCount} notes sent`}</span>}
        <span className="ai-chat-meta-actions">
          {words && (
            <button
              type="button"
              className="ai-chat-meta-button"
              onMouseDown={preventFocusLoss}
              onClick={() => {
                void navigator.clipboard?.writeText(words);
                setCopied(true);
              }}
            >
              {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
              {copied ? "Copied" : "Copy"}
            </button>
          )}
          {isLast && (
            <button type="button" className="ai-chat-meta-button" onMouseDown={preventFocusLoss} onClick={chat.retry}>
              <RotateCcw size={11} aria-hidden="true" />
              Try again
            </button>
          )}
        </span>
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

// The left edge: drag to resize, double-click for the default width, arrow keys when focused.
function ResizeHandle({ width, setWidth }) {
  const start = (event) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    let latest = width;
    document.documentElement.dataset.aiChatResizing = "true";
    const move = (pointerEvent) => {
      latest = startWidth - (pointerEvent.clientX - startX);
      setWidth(latest, { persist: false });
    };
    const stop = () => {
      delete document.documentElement.dataset.aiChatResizing;
      setWidth(latest);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };
  return (
    <div
      className="ai-chat-resize"
      role="separator"
      aria-label="Resize AI chat"
      aria-orientation="vertical"
      aria-valuemin={CHAT_WIDTH.min}
      aria-valuemax={CHAT_WIDTH.max}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize · double-click for the default width"
      onPointerDown={start}
      onDoubleClick={() => setWidth(CHAT_WIDTH.default)}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          setWidth(width + (event.key === "ArrowLeft" ? RESIZE_STEP : -RESIZE_STEP));
        }
      }}
    />
  );
}

export function AiChatPanel({ chat, notes, folders, currentNote, aiStatus, shortcut, onOpenSettings, onFocusEditor }) {
  const { draft: text, setDraft: setText } = chat;
  const status = aiStatus?.status ?? null;
  const modelName = status?.model?.model ?? "";
  const pickedConnection = status?.connections?.find((entry) => entry.id === status?.model?.provider);
  const pickedEffort = pickedConnection?.efforts?.length
    ? status.effort?.[pickedConnection.id] ?? pickedConnection.defaultEffort
    : null;
  const [isModelMenuOpen, setIsModelMenuOpen] = useState(false);
  const [caret, setCaret] = useState(text.length);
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

  const placeCaret = (position) => {
    setCaret(position);
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(position, position);
    });
  };

  const pick = (option) => {
    chat.attach(option);
    setText(`${text.slice(0, mention.start)}${text.slice(caret)}`);
    placeCaret(mention.start);
  };

  const lastAssistant = [...chat.messages].reverse().find((message) => message.role === "assistant") ?? null;
  const lastMessage = chat.messages.at(-1) ?? null;
  const applyLatest = () => {
    if (!lastAssistant || lastAssistant.applied) {
      return;
    }
    const changes = chatChanges(parseChatAnswer(lastAssistant.content, lastAssistant.refs ?? {}, lastAssistant.readable ?? null))
      .filter((change) => change.kind === "create" || notesById.has(change.noteId));
    if (changes.length > 0) {
      void chat.apply(lastAssistant.id, changes.map((change) => change.key));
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
  const startMention = () => {
    const next = `${text}${text && !/\s$/.test(text) ? " " : ""}@`;
    setText(next);
    setMentionClosed(false);
    placeCaret(next.length);
  };

  return (
    <aside className="ai-chat" aria-label="AI chat" data-testid="ai-chat" style={{ width: chat.width, flexBasis: chat.width }}>
      <ResizeHandle width={chat.width} setWidth={chat.setWidth} />
      <div className="ai-chat-head">
        <span className="ai-box-mark" data-running={running ? "true" : undefined} aria-hidden="true"><Sparkles size={14} /></span>
        <span className="ai-chat-title">AI chat</span>
        {status && chat.enabled && (
          <button
            type="button"
            className="ai-chat-model"
            aria-label={`Model: ${modelName || "none"}${pickedEffort ? `, effort ${pickedEffort}` : ""}`}
            aria-expanded={isModelMenuOpen}
            onMouseDown={preventFocusLoss}
            onClick={() => setIsModelMenuOpen((value) => !value)}
          >
            <span className="ai-chat-model-name">{modelName || "Pick a model"}</span>
            {pickedEffort && <span className="ai-chat-model-effort">{effortLabel(pickedEffort)}</span>}
            <ChevronDown size={12} aria-hidden="true" />
          </button>
        )}
        <span className="ai-chat-head-spacer" />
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
          <SquarePen size={15} aria-hidden="true" />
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
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      {isModelMenuOpen && status && (
        <ModelMenu
          status={status}
          onClose={() => setIsModelMenuOpen(false)}
          onOpenSettings={onOpenSettings
            ? () => {
                setIsModelMenuOpen(false);
                onOpenSettings();
              }
            : null}
        />
      )}
      <div ref={listRef} className="ai-chat-list" aria-live="polite">
        {!chat.enabled && (
          <div className="ai-chat-empty">
            <span className="ai-chat-empty-mark" aria-hidden="true"><Sparkles size={20} /></span>
            <div className="ai-chat-empty-title">AI is off</div>
            <p role="alert">AI is off. Turn it on and connect a model in Settings › AI.</p>
            {onOpenSettings && <ChatButton Icon={Settings2} onClick={onOpenSettings}>Settings › AI</ChatButton>}
          </div>
        )}
        {chat.enabled && chat.messages.length === 0 && !running && (
          <div className="ai-chat-empty">
            <span className="ai-chat-empty-mark" aria-hidden="true"><Sparkles size={20} /></span>
            <div className="ai-chat-empty-title">Ask about your notes</div>
            <p>
              {chat.access === "all"
                ? "It finds and reads the notes it needs on its own, besides the ones below the field."
                : "It reads only the notes below the field."}
              {" "}Type <kbd className="ai-box-key">@</kbd> to add notes or a folder. Changes come as cards you apply or not.
            </p>
            <div className="ai-chat-examples">
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  className="ai-chat-example"
                  onMouseDown={preventFocusLoss}
                  onClick={() => {
                    setText(example);
                    placeCaret(example.length);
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
          <AssistantMessage
            key={message.id}
            message={message}
            notesById={notesById}
            chat={chat}
            applyKey={message === lastAssistant ? applyKey : null}
            isLast={message === lastMessage && !running}
          />
        )))}
        {chat.pending && (
          <div className="ai-chat-message is-assistant" data-pending="true">
            {chat.pending.steps?.length > 0 && <ToolSteps steps={chat.pending.steps} running />}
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
                  {words && <ChatMarkdown text={words} streaming={!writing} />}
                  {(writing || !words) && (
                    <div className="ai-box-waiting" role="status">
                      <span className="ai-box-shimmer" aria-hidden="true" />
                      {/<tool\b/i.test(chat.pending.text) || (!words && chat.pending.steps?.length)
                        ? "Looking through notes…"
                        : writing ? "Writing changes…" : "Thinking…"}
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
        <div className="ai-chat-box" data-disabled={chat.enabled ? undefined : "true"}>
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
          </div>
          <textarea
            ref={inputRef}
            className="ai-chat-input"
            aria-label="Message AI"
            placeholder={chat.enabled ? "Ask about your notes…" : "Turn on AI in Settings › AI"}
            rows={1}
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
          <div className="ai-chat-toolbar">
            <button
              type="button"
              className="ai-chat-tool has-tooltip"
              aria-label="Add notes or a folder"
              data-tooltip="Add notes or a folder (@)"
              disabled={!chat.enabled}
              onMouseDown={preventFocusLoss}
              onClick={startMention}
            >
              <AtSign size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="ai-chat-access has-tooltip"
              aria-label={chat.access === "all" ? "Access: all notes" : "Access: attached notes only"}
              data-tooltip={chat.access === "all"
                ? "It may search and read any note outside Trash. Click to limit it to the notes above."
                : "It reads only the notes above. Click to let it search and read all notes."}
              data-access={chat.access}
              disabled={!chat.enabled}
              onMouseDown={preventFocusLoss}
              onClick={() => chat.setAccess(chat.access === "all" ? "attached" : "all")}
            >
              {chat.access === "all" ? <Library size={13} aria-hidden="true" /> : <Paperclip size={13} aria-hidden="true" />}
              {chat.access === "all" ? "All notes" : "Attached only"}
            </button>
            <span className="ai-chat-estimate" title="A rough count of what the next message sends">
              {`${chat.sendingNotes.length === 1 ? "1 note" : `${chat.sendingNotes.length} notes`} · about ${chat.estimate.toLocaleString("en-US")} tokens`}
            </span>
            {running ? (
              <button type="button" className="ai-chat-send is-stop" aria-label="Stop" onMouseDown={preventFocusLoss} onClick={chat.stop}>
                <Square size={12} aria-hidden="true" />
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
                <ArrowUp size={15} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        <div className="ai-chat-keys">
          <span><kbd className="ai-box-key">⏎</kbd> send</span>
          <span><kbd className="ai-box-key">⇧⏎</kbd> new line</span>
          <span><kbd className="ai-box-key">esc</kbd> back to the note</span>
        </div>
      </div>
    </aside>
  );
}
