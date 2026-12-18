import {
  ArrowUp,
  AtSign,
  ImagePlus,
  BookOpen,
  CornerDownLeft,
  History,
  Pencil,
  SquareSlash,
  Check,
  ChevronDown,
  Copy,
  EyeOff,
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
import { cloneElement, Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { electronApi } from "../constants.js";
import { preventFocusLoss } from "../editor/images.js";
import { noteToMarkdown } from "../editor/noteConversion.js";
import { loadImageForAi } from "../editor/aiImages.js";
import { CHAT_WIDTH } from "../hooks/useAiChat.js";
import { Presence, useMergedRefs, usePresenceContext } from "../hooks/usePresence.js";
import { connectionName, formatTokens, pickerGroups, tokenMonths, windowLeft } from "../model/ai.js";
import {
  CHAT_COMMANDS,
  CHAT_IMAGE_LIMIT,
  chatChanges,
  chatTitle,
  chatTranscript,
  chatUsage,
  expandPromptCommand,
  isAiReadable,
  markdownTitle,
  matchChatCommands,
  parseChatAnswer,
  parseChatCommand,
} from "../model/aiChat.js";
import { getShortcutLabel } from "../model/keyboardShortcuts.js";
import { formatRelativeEditTime, getNoteDisplayTitle } from "../model/notes.js";
import { alignVersions, foldSameRows } from "../model/versionDiff.js";

// The AI chat panel (docs/ai.md, "AI chat"), at the right of the tabs window: the conversation,
// the changes an answer proposes as cards to apply or not, and the field with the notes each
// message sends. Its left edge drags to resize it.

const SETTINGS_ERRORS = new Set(["ai_off", "ai_no_model", "ai_no_key", "ai_signed_out"]);
const MENTION_LIMIT = 8;
const RESIZE_STEP = 16;
// The share of the window the panel may take; ai-chat.css caps `.ai-chat` at the same.
const CHAT_MAX_SHARE = 0.62;
// How close to the bottom the conversation counts as following the newest message.
const STICK_DISTANCE = 24;
// How long Copy says Copied.
const COPIED_MS = 1500;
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

// `copied` is true for a moment after `copy()`.
function useCopied() {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) {
      return undefined;
    }
    const timer = window.setTimeout(() => setCopied(false), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = useCallback((text) => {
    void navigator.clipboard?.writeText(text);
    setCopied(true);
  }, []);
  return [copied, copy];
}

// A code block in an answer, with a button that copies it.
function CodeBlock({ code }) {
  const [copied, copy] = useCopied();
  return (
    <div className="ai-chat-md-code-wrap">
      <pre className="ai-chat-md-code"><code>{code}</code></pre>
      <button
        type="button"
        className="ai-chat-md-code-copy"
        aria-label="Copy code"
        onMouseDown={preventFocusLoss}
        onClick={() => copy(code)}
      >
        {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
      </button>
    </div>
  );
}

const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());

function markdownBlocks(text) {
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
      blocks.push(<CodeBlock key={key} code={code.join("\n")} />);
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
  return blocks;
}

const CARET = <span className="ai-box-caret" aria-hidden="true" />;
// Blocks that end in a line of text, where the caret goes right after the last word.
const TEXT_BLOCK = /\bai-chat-md-(p|heading|item|quote)\b/;

function ChatMarkdown({ text, streaming = false }) {
  const blocks = useMemo(() => markdownBlocks(text), [text]);
  const last = blocks.at(-1);
  const caretInLast = streaming && last && TEXT_BLOCK.test(last.props.className ?? "");
  return (
    <div className="ai-chat-md">
      {caretInLast ? [...blocks.slice(0, -1), cloneElement(last, undefined, last.props.children, CARET)] : blocks}
      {streaming && !caretInLast && CARET}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The model and its reasoning effort, picked from the head: every ready connection's models
// (listed when the menu opens), filtered as you type, and the effort the picked connection
// offers. Both are Settings › AI's own settings, so the AI box uses them too.

const effortLabel = (value) => value[0].toUpperCase() + value.slice(1);

const optionKey = (option) => `${option.custom ? "custom" : "model"}:${option.provider}/${option.model}`;

// Keeps the option the arrows reach in view inside `listRef`'s list.
function useSelectedInView(listRef, index) {
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [listRef, index]);
}

function ModelMenu({ status, initialQuery = "", onClose, onOpenSettings }) {
  const api = electronApi?.ai ?? null;
  const [models, setModels] = useState({});
  const [query, setQuery] = useState(initialQuery);
  // The highlighted option by its key, so models arriving above it do not move the highlight.
  // It starts on the picked model.
  const [activeKey, setActiveKey] = useState(() => (status.model ? optionKey({ ...status.model, custom: false }) : null));
  const menuRef = useRef(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const { rootProps, isClosing } = usePresenceContext();
  const rootRef = useMergedRefs(menuRef, rootProps.ref);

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
    if (isClosing) {
      return undefined;
    }
    const handlePointerDown = (event) => {
      if (!menuRef.current?.contains(event.target) && !event.target.closest?.(".ai-chat-model")) {
        onClose();
      }
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [isClosing, onClose]);

  // The rows in connection order: a connection still listing its models holds a loading row where
  // its group will be; the models typed by hand come last.
  const { groups, custom } = pickerGroups(status, models, query);
  const rows = [];
  const listed = new Set();
  const addGroup = (group) => {
    listed.add(group);
    rows.push(...group.models.map((model) => ({ provider: group.provider, model: model.id, name: model.name || model.id, group: group.label })));
  };
  for (const connection of status.connections) {
    if (status.providers[connection.id]?.ready !== false && !models[connection.id]) {
      rows.push({ loading: connection.id, group: connectionName(status, connection.id) });
    }
    groups.filter((group) => group.provider === connection.id).forEach(addGroup);
  }
  groups.filter((group) => !listed.has(group)).forEach(addGroup);
  rows.push(...custom.map((entry) => ({ provider: entry.provider, model: entry.model, name: `Use “${entry.model}”`, group: entry.label, custom: true })));
  const options = rows.filter((row) => !row.loading);
  const index = Math.max(0, options.findIndex((option) => optionKey(option) === activeKey));
  useSelectedInView(listRef, index);
  const current = status.model;
  const connection = status.connections.find((entry) => entry.id === current?.provider);
  const efforts = connection?.efforts ?? [];
  const effort = status.effort?.[current?.provider] ?? connection?.defaultEffort;

  const choose = (option) => {
    void api?.configure({ model: { provider: option.provider, model: option.model } });
    setQuery("");
  };

  return (
    <div {...rootProps} ref={rootRef} className="ai-chat-menu" role="dialog" aria-label="Model and effort">
      <input
        ref={inputRef}
        className="ai-chat-menu-search"
        aria-label="Find a model"
        placeholder="Find a model…"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActiveKey(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (options.length) {
              setActiveKey(optionKey(options[(index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length]));
            }
          } else if (event.key === "Enter" && options[index]) {
            event.preventDefault();
            choose(options[index]);
          }
        }}
      />
      <div ref={listRef} className="ai-chat-menu-list" role="listbox" aria-label="Models">
        {rows.length === 0 && <div className="ai-chat-menu-empty">No model matches.</div>}
        {rows.map((row, rowIndex) => {
          const head = rowIndex === 0 || rows[rowIndex - 1].group !== row.group;
          if (row.loading) {
            return (
              <Fragment key={`loading:${row.loading}`}>
                {head && <div className="ai-chat-menu-group">{row.group}</div>}
                <div className="ai-chat-menu-loading" role="status">Listing models…</div>
              </Fragment>
            );
          }
          const option = row;
          const optionIndex = options.indexOf(option);
          const picked = current?.provider === option.provider && current?.model === option.model;
          return (
            <Fragment key={`${optionKey(option)}/${rowIndex}`}>
              {head && <div className="ai-chat-menu-group">{option.group}</div>}
              <button
                type="button"
                role="option"
                aria-selected={optionIndex === index ? "true" : "false"}
                className="ai-chat-menu-option"
                data-picked={picked ? "true" : undefined}
                onMouseDown={preventFocusLoss}
                onMouseEnter={() => setActiveKey(optionKey(option))}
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
              <span className="ai-chat-change-title" title={changeTitle(change, notesById)}>{changeTitle(change, notesById)}</span>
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

// ---------------------------------------------------------------------------
// The panel's own cards, from the slash commands that run here: the commands, the tokens used, what
// the next message sends, and short notices. They are shown, never sent and never kept.

function InfoCard({ message }) {
  const { kind, data } = message;
  if (kind === "help") {
    return (
      <div className="ai-chat-info" role="note" aria-label="Commands">
        <div className="ai-chat-info-title"><SquareSlash size={13} aria-hidden="true" />Commands</div>
        <div className="ai-chat-info-grid">
          {CHAT_COMMANDS.map((command) => (
            <Fragment key={command.name}>
              <code>{`/${command.name}${command.args ? ` ${command.args}` : ""}`}</code>
              <span>{command.description}</span>
            </Fragment>
          ))}
        </div>
        <div className="ai-chat-info-title">Keys</div>
        <div className="ai-chat-info-grid">
          {data.keys.map(([key, what]) => (
            <Fragment key={key}><kbd className="ai-box-key">{key}</kbd><span>{what}</span></Fragment>
          ))}
        </div>
      </div>
    );
  }
  if (kind === "usage") {
    return (
      <div className="ai-chat-info" role="note" aria-label="Usage">
        <div className="ai-chat-info-title">This chat</div>
        <div className="ai-chat-info-row">
          <span>{data.chat.answers === 1 ? "1 answer" : `${data.chat.answers} answers`}</span>
          <span>{formatTokens(data.chat) || "No tokens yet"}</span>
        </div>
        {data.month && (
          <>
            <div className="ai-chat-info-title">{data.month.label}</div>
            {data.month.rows.map((row) => (
              <div key={`${row.provider}/${row.model}`} className="ai-chat-info-row">
                <span>{row.model}</span>
                <span>{`${formatTokens(row)} · ${row.requests === 1 ? "1 request" : `${row.requests} requests`}`}</span>
              </div>
            ))}
            <div className="ai-chat-info-row is-total"><span>Total</span><span>{formatTokens(data.month.total)}</span></div>
          </>
        )}
        {data.plan?.length > 0 && (
          <>
            <div className="ai-chat-info-title">ChatGPT plan</div>
            {data.plan.map((line) => (
              <div key={line.name} className="ai-chat-info-meter" data-tone={line.tone}>
                <span>{`${line.name}: ${line.left}% left${line.resets ? ` · resets ${line.resets}` : ""}`}</span>
                <span className="ai-chat-info-bar"><span style={{ width: `${line.left}%` }} /></span>
              </div>
            ))}
          </>
        )}
      </div>
    );
  }
  if (kind === "context") {
    return (
      <div className="ai-chat-info" role="note" aria-label="Context">
        <div className="ai-chat-info-title">The next message sends</div>
        <div className="ai-chat-info-row"><span>Model</span><span>{data.model}</span></div>
        <div className="ai-chat-info-row"><span>Access</span><span>{data.access}</span></div>
        <div className="ai-chat-info-row"><span>Attached notes</span><span>{data.notes.length > 0 ? data.notes.join(", ") : "None"}</span></div>
        <div className="ai-chat-info-row"><span>Earlier messages</span><span>{data.turns}</span></div>
        <div className="ai-chat-info-row"><span>Pictures and files</span><span>{data.pictures}</span></div>
        <div className="ai-chat-info-row is-total"><span>About</span><span>{`${data.estimate.toLocaleString("en-US")} tokens before any tool`}</span></div>
      </div>
    );
  }
  return <div className="ai-chat-info is-notice" role="status">{data.text}</div>;
}

// What is left of the ChatGPT plan, under the head while a ChatGPT model is picked: each limit's
// share left and when it resets, as the last answer reported them.
function PlanMeter({ usage }) {
  const lines = usage.windows.map((window) => windowLeft(window));
  return (
    <div className="ai-chat-plan" role="status" aria-label="ChatGPT plan left">
      {lines.map((line) => (
        <div
          key={line.name}
          className="ai-chat-plan-line"
          data-tone={line.tone}
          title={line.resets ? `${line.name} resets ${line.resets}` : line.name}
        >
          <span className="ai-chat-plan-name">{line.name.replace(/ limit$/, "")}</span>
          <span className="ai-chat-info-bar"><span style={{ width: `${line.left}%` }} /></span>
          <span className="ai-chat-plan-left">{`${line.left}% left`}</span>
          {line.resets && <span className="ai-chat-plan-resets">{line.resets.replace(/^in /, "↻ ")}</span>}
        </div>
      ))}
    </div>
  );
}

// The chat history: earlier chats, newest first, typed to filter; Enter opens one.
function HistoryMenu({ chats, onOpen, onDelete, onClose }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const menuRef = useRef(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const { rootProps, isClosing } = usePresenceContext();
  const rootRef = useMergedRefs(menuRef, rootProps.ref);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  useEffect(() => {
    if (isClosing) {
      return undefined;
    }
    const handlePointerDown = (event) => {
      if (!menuRef.current?.contains(event.target) && !event.target.closest?.(".ai-chat-history-button")) {
        onClose();
      }
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [isClosing, onClose]);
  const needle = query.trim().toLocaleLowerCase();
  const shown = chats.filter((chat) => !needle || chatTitle(chat.messages).toLocaleLowerCase().includes(needle));
  useSelectedInView(listRef, index);
  return (
    <div {...rootProps} ref={rootRef} className="ai-chat-menu" role="dialog" aria-label="Chat history">
      <input
        ref={inputRef}
        className="ai-chat-menu-search"
        aria-label="Find a chat"
        placeholder="Find a chat…"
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
            setIndex((value) => (shown.length ? (value + (event.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length : 0));
          } else if (event.key === "Enter" && shown[index]) {
            event.preventDefault();
            onOpen(shown[index].id);
          }
        }}
      />
      <div ref={listRef} className="ai-chat-menu-list" role="listbox" aria-label="Earlier chats">
        {shown.length === 0 && <div className="ai-chat-menu-empty">{chats.length === 0 ? "No earlier chats yet." : "No chat matches."}</div>}
        {shown.map((chat, chatIndex) => (
          <div key={chat.id} className="ai-chat-history-row">
            <button
              type="button"
              role="option"
              aria-selected={chatIndex === index ? "true" : "false"}
              className="ai-chat-menu-option"
              onMouseDown={preventFocusLoss}
              onMouseEnter={() => setIndex(chatIndex)}
              onClick={() => onOpen(chat.id)}
            >
              <span className="ai-chat-menu-option-name">{chatTitle(chat.messages)}</span>
              <span className="ai-chat-history-when">{formatRelativeEditTime(chat.updatedAt)}</span>
            </button>
            <button
              type="button"
              className="ai-chat-history-delete"
              aria-label={`Delete ${chatTitle(chat.messages)}`}
              onMouseDown={preventFocusLoss}
              onClick={() => {
                onDelete(chat.id);
                // The highlight stays on a row that is still there, so Enter still opens one.
                setIndex((value) => Math.max(0, Math.min(value, shown.length - 2)));
              }}
            >
              <Trash2 size={12} aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

// Memoized: a streaming answer re-renders the panel every frame, and the answers before it stay
// as they are. `chat` is the stable part of the chat (apply, undo, retry).
const AssistantMessage = memo(function AssistantMessage({ message, notesById, chat, applyKey, isLast, onInsert }) {
  const parts = useMemo(
    () => parseChatAnswer(message.content, message.refs ?? {}, message.readable ?? null),
    [message.content, message.readable, message.refs],
  );
  const changes = useMemo(() => chatChanges(parts), [parts]);
  const words = parts.filter((part) => part.type === "text").map((part) => part.text).join("\n\n");
  const [copied, copy] = useCopied();
  return (
    <div className="ai-chat-message is-assistant">
      {message.steps?.length > 0 && <ToolSteps steps={message.steps} />}
      {message.summary && (
        <div className="ai-chat-summary-head">{`Summary of ${message.summary.count} earlier messages`}</div>
      )}
      {words && <ChatMarkdown text={words} />}
      {changes.length > 0 && (
        <ChangeCards message={message} changes={changes} notesById={notesById} chat={chat} applyKey={applyKey} />
      )}
      {message.stopped && <div className="ai-chat-meta">Stopped.</div>}
      <div className="ai-chat-meta">
        <span>{formatTokens(message.usage) || "Tokens not reported"}</span>
        {Number.isFinite(message.noteCount) && <span>{message.noteCount === 1 ? "1 note sent" : `${message.noteCount} notes sent`}</span>}
        {message.pictures > 0 && <span>{message.pictures === 1 ? "1 attachment" : `${message.pictures} attachments`}</span>}
        {message.unscreened > 0 && (
          <span
            className="ai-chat-meta-warn"
            title="Passwords, keys and ID numbers are held back from note text and text files, but not from the text inside pictures and PDFs."
          >
            {message.unscreened === 1 ? "1 picture or PDF not screened" : `${message.unscreened} pictures or PDFs not screened`}
          </span>
        )}
        <span className="ai-chat-meta-actions">
          {words && (
            <button
              type="button"
              className="ai-chat-meta-button ai-chat-meta-copy"
              onMouseDown={preventFocusLoss}
              onClick={() => copy(words)}
            >
              {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
              {copied ? "Copied" : "Copy"}
            </button>
          )}
          {words && onInsert && (
            <button
              type="button"
              className="ai-chat-meta-button"
              title="Put this answer into the note at the cursor"
              onMouseDown={preventFocusLoss}
              onClick={() => onInsert(words)}
            >
              <CornerDownLeft size={11} aria-hidden="true" />
              Insert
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
});

// The command or @ list over the field, fading out as it closes.
function MentionList({ listRef = null, label, children }) {
  const { rootProps } = usePresenceContext();
  const rootRef = useMergedRefs(listRef, rootProps.ref);
  return (
    <div {...rootProps} ref={rootRef} className="ai-chat-mentions" role="listbox" aria-label={label}>
      {children}
    </div>
  );
}

function Chip({ Icon, label, detail = "", onRemove, removeLabel, muted = false, onClick = null }) {
  return (
    <span className={`ai-chat-chip${muted ? " is-muted" : ""}`}>
      {onClick ? (
        <button type="button" className="ai-chat-chip-main" onMouseDown={preventFocusLoss} onClick={onClick}>
          <Icon size={12} aria-hidden="true" />
          <span className="ai-chat-chip-label" title={label}>{label}</span>
        </button>
      ) : (
        <>
          <Icon size={12} aria-hidden="true" />
          <span className="ai-chat-chip-label" title={label}>{label}</span>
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

// The widths the panel can take in its window now: its own bounds, and at most the share
// ai-chat.css allows, so what is set is what shows.
function clampPanelWidth(panel, value) {
  const max = Math.max(CHAT_WIDTH.min, Math.min(CHAT_WIDTH.max, (panel.parentElement?.clientWidth ?? Infinity) * CHAT_MAX_SHARE));
  return Math.round(Math.min(max, Math.max(CHAT_WIDTH.min, value)));
}

// The left edge: drag to resize, double-click for the default width, arrow keys when focused.
// While dragging, the panel follows the pointer on its own (once a frame); the width is set once,
// where the drag ends, so the window does not re-render on every move.
function ResizeHandle({ width, setWidth, panelRef }) {
  const start = (event) => {
    const panel = panelRef.current;
    if (event.button !== 0 || !panel) {
      return;
    }
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = panel.getBoundingClientRect().width;
    let latest = clampPanelWidth(panel, startWidth);
    let frame = 0;
    document.documentElement.dataset.aiChatResizing = "true";
    const move = (pointerEvent) => {
      latest = clampPanelWidth(panel, startWidth - (pointerEvent.clientX - startX));
      if (!frame) {
        frame = window.requestAnimationFrame(() => {
          frame = 0;
          panel.style.width = `${latest}px`;
          panel.style.flexBasis = `${latest}px`;
        });
      }
    };
    const stop = () => {
      window.cancelAnimationFrame(frame);
      delete document.documentElement.dataset.aiChatResizing;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
      handle.removeEventListener("lostpointercapture", stop);
      panel.style.width = `${latest}px`;
      panel.style.flexBasis = `${latest}px`;
      setWidth(latest);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
    handle.addEventListener("lostpointercapture", stop);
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
        const panel = panelRef.current;
        if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && panel) {
          event.preventDefault();
          const shown = panel.getBoundingClientRect().width;
          setWidth(clampPanelWidth(panel, shown + (event.key === "ArrowLeft" ? RESIZE_STEP : -RESIZE_STEP)));
        }
      }}
    />
  );
}

const HELP_KEYS = [
  ["⏎", "Send"],
  ["⇧⏎", "New line"],
  ["/", "Commands"],
  ["@", "Attach a note or folder"],
  ["↑ ↓", "Earlier messages in an empty field"],
  ["⌘⏎", "Apply the newest answer's changes"],
  ["esc", "Back to the note, or stop an answer"],
];

export function AiChatPanel({ chat, notes, folders, currentNote, aiStatus, shortcut, onOpenSettings, onFocusEditor, onInsert }) {
  const { draft: text, setDraft: setText } = chat;
  const status = aiStatus?.status ?? null;
  const modelName = status?.model?.model ?? "";
  const pickedConnection = status?.connections?.find((entry) => entry.id === status?.model?.provider);
  const pickedEffort = pickedConnection?.efforts?.length
    ? status.effort?.[pickedConnection.id] ?? pickedConnection.defaultEffort
    : null;
  const [isModelMenuOpen, setIsModelMenuOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState("");
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [commandIndex, setCommandIndex] = useState(0);
  // Where ↑ is in the person's earlier messages, or null while the field is their own.
  const [recall, setRecall] = useState(null);
  const [caret, setCaret] = useState(text.length);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionClosed, setMentionClosed] = useState(false);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const panelRef = useRef(null);
  const { rootProps } = usePresenceContext();
  const rootRef = useMergedRefs(panelRef, rootProps.ref);
  const liveNotes = useMemo(() => notes.filter(isAiReadable), [notes]);
  const notesById = useMemo(() => new Map(liveNotes.map((note) => [note.id, note])), [liveNotes]);
  const mention = mentionClosed ? null : mentionAt(text, caret);
  const options = useMentionOptions(mention ? mention.query : null, { notes: liveNotes, folders, attached: chat.attached });
  const commands = mentionClosed ? [] : matchChatCommands(text);
  const applyKey = getShortcutLabel("Mod+Enter");
  const running = Boolean(chat.pending);
  // What an answer needs of the chat, kept the same between renders so answers already shown
  // are not drawn again while a new one streams in.
  const messageActions = useMemo(
    () => ({ apply: chat.apply, undo: chat.undo, retry: chat.retry }),
    [chat.apply, chat.undo, chat.retry],
  );
  const insertRef = useRef(onInsert);
  useLayoutEffect(() => {
    insertRef.current = onInsert;
  });
  const insert = useCallback((markdown) => insertRef.current?.(markdown), []);
  const sentByPerson = chat.messages.filter((message) => message.role === "user").map((message) => message.display ?? message.content);

  useEffect(() => {
    setCommandIndex(0);
  }, [text]);

  // The option the arrows reach stays in view in a list longer than its box.
  const commandListRef = useRef(null);
  useEffect(() => {
    commandListRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [commandIndex]);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, [chat.focusRequest]);

  // The newest message stays in view as it comes in, while the conversation is scrolled to its
  // bottom: scrolled up to read, it stays where it is. A message just sent brings it back down.
  const stickRef = useRef(true);
  const lastLength = chat.pending?.text.length ?? 0;
  const stepCount = chat.pending?.steps?.length ?? 0;
  const sentLast = chat.messages.at(-1)?.role === "user";
  useLayoutEffect(() => {
    const list = listRef.current;
    if (sentLast) {
      stickRef.current = true;
    }
    if (list && stickRef.current) {
      list.scrollTop = list.scrollHeight;
    }
  }, [chat.messages.length, sentLast, lastLength, stepCount, chat.error]);
  // A field grown taller (more lines, pictures) or a window resized keeps the bottom in view.
  useEffect(() => {
    const list = listRef.current;
    if (!list) {
      return undefined;
    }
    const observer = new ResizeObserver(() => {
      if (stickRef.current) {
        list.scrollTop = list.scrollHeight;
      }
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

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

  const clearField = () => {
    setText("");
    setCaret(0);
    setRecall(null);
  };

  const notice = (value) => chat.addInfo("notice", { text: value });

  // A slash command: the ones that run here act on the panel and add a card at most; the others
  // send the request written for them, shown as typed.
  const runCommand = async ({ command, args }) => {
    clearField();
    if (command.kind === "prompt") {
      if (!args && command.args?.startsWith("<")) {
        notice(`Write ${command.args.slice(1, -1)} after /${command.name}.`);
        return;
      }
      chat.send(expandPromptCommand(command, args, { openTitle: currentNote ? getNoteDisplayTitle(currentNote) : "" }), { display: `/${command.name}${args ? ` ${args}` : ""}` });
      return;
    }
    switch (command.name) {
      case "help":
        chat.addInfo("help", { keys: HELP_KEYS });
        break;
      case "new":
        chat.newChat();
        break;
      case "history":
        setIsHistoryOpen(true);
        break;
      case "usage": {
        const months = tokenMonths(status?.tokens);
        const plan = status?.providers?.chatgpt?.ready
          ? (status.chatgptUsage?.windows ?? []).map((window) => windowLeft(window))
          : [];
        chat.addInfo("usage", { chat: chatUsage(chat.messages), month: months[0] ?? null, plan });
        break;
      }
      case "context":
        chat.addInfo("context", {
          model: modelName ? `${modelName}${pickedEffort ? ` · effort ${pickedEffort}` : ""}` : "None picked",
          access: chat.access === "all" ? "All notes (it may search and read)" : "Attached notes only",
          notes: chat.sendingNotes.map((note) => getNoteDisplayTitle(note)),
          turns: Math.min(20, chat.messages.filter((message) => message.role !== "info").length),
          estimate: chat.estimate.tokens,
          pictures: chat.images
            ? `${chat.estimate.pictures} (text files are screened; pictures and PDFs go as they are)`
            : "Off (/images on to send them)",
        });
        break;
      case "model":
        setModelQuery(args);
        setIsModelMenuOpen(true);
        break;
      case "effort": {
        const efforts = pickedConnection?.efforts ?? [];
        if (!args) {
          setModelQuery("");
          setIsModelMenuOpen(true);
        } else if (efforts.length === 0) {
          notice(`${modelName || "This model"} has no effort to set.`);
        } else if (!efforts.includes(args.toLowerCase())) {
          notice(`Effort can be ${efforts.join(", ")}.`);
        } else {
          void electronApi?.ai?.configure({ effort: { provider: pickedConnection.id, value: args.toLowerCase() } });
          notice(`Reasoning effort set to ${args.toLowerCase()}.`);
        }
        break;
      }
      case "images": {
        const next = /^off/i.test(args) ? false : /^on/i.test(args) ? true : !chat.images;
        chat.setImages(next);
        notice(next
          ? "Pictures and files in notes now go with your messages. Text in pictures and PDFs is not screened."
          : "Pictures and files in notes are no longer sent; their places are marked in the text.");
        break;
      }
      case "access": {
        const next = /^attach/i.test(args) ? "attached" : /^all/i.test(args) ? "all" : chat.access === "all" ? "attached" : "all";
        chat.setAccess(next);
        notice(next === "all" ? "It may now search and read all notes outside Trash." : "It now reads only the attached notes.");
        break;
      }
      case "add": {
        const needle = args.toLocaleLowerCase();
        const folder = needle && folders.find((entry) => entry.name.toLocaleLowerCase() === needle || entry.name.toLocaleLowerCase().includes(needle));
        const note = needle && !folder && liveNotes.find((entry) => getNoteDisplayTitle(entry).toLocaleLowerCase().includes(needle));
        if (folder) {
          chat.attach({ kind: "folder", id: folder.id });
          notice(`Attached the folder ${folder.name}.`);
        } else if (note) {
          chat.attach({ kind: "note", id: note.id });
          notice(`Attached ${getNoteDisplayTitle(note)}.`);
        } else {
          notice(args ? `No note or folder matches “${args}”.` : "Write a note's or folder's name after /add, or type @.");
        }
        break;
      }
      case "retry":
        chat.retry();
        break;
      case "compact":
        void chat.compact();
        break;
      case "insert": {
        const answer = lastAssistant ? parseChatAnswer(lastAssistant.content, {}).filter((part) => part.type === "text").map((part) => part.text).join("\n\n") : "";
        if (answer && onInsert) {
          onInsert(answer);
          notice("Put the last answer into the note.");
        } else {
          notice("There is no answer to insert yet.");
        }
        break;
      }
      case "save":
        void chat.saveAsNote();
        break;
      case "copy":
        void navigator.clipboard?.writeText(chatTranscript(chat.messages, { title: `AI chat · ${chatTitle(chat.messages)}` }));
        notice("Copied this chat as Markdown.");
        break;
      case "settings":
        onOpenSettings?.();
        break;
      default:
        break;
    }
  };

  const submit = () => {
    const parsed = parseChatCommand(text);
    if (parsed) {
      void runCommand(parsed);
      return;
    }
    if (chat.send(text, { attachments: chat.attachments })) {
      clearField();
      chat.setAttachments([]);
    }
  };

  // Pictures pasted, dropped or picked go with the next message, read and scaled down here.
  const fileInputRef = useRef(null);
  const addPictures = async (files) => {
    const pictures = [...files].filter((file) => file.type.startsWith("image/"));
    if (pictures.length === 0) {
      return false;
    }
    const loaded = (await Promise.all(pictures.map(async (file) => {
      const picture = await loadImageForAi(file);
      return picture ? { name: file.name || "Pasted picture", mediaType: picture.mediaType, data: picture.data, preview: picture.preview } : null;
    }))).filter(Boolean);
    if (loaded.length < pictures.length) {
      notice("A picture could not be read.");
    }
    chat.setAttachments((current) => [...current, ...loaded].slice(0, CHAT_IMAGE_LIMIT));
    inputRef.current?.focus();
    return true;
  };

  // Picks a command from the list: one that needs something after it waits for it, the rest run.
  const chooseCommand = (command, { run = true } = {}) => {
    if (!run || command.args?.startsWith("<")) {
      const next = `/${command.name} `;
      setText(next);
      placeCaret(next.length);
      return;
    }
    void runCommand({ command, args: "" });
  };

  const onKeyDown = (event) => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    if (commands.length > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setCommandIndex((index) => (index + (event.key === "ArrowDown" ? 1 : -1) + commands.length) % commands.length);
        return;
      }
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
        event.preventDefault();
        chooseCommand(commands[commandIndex], { run: event.key === "Enter" });
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setMentionClosed(true);
        return;
      }
    }
    // ↑ in an empty field (or one ↑ filled) brings back the person's earlier messages.
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && !event.shiftKey && (text === "" || recall !== null) && sentByPerson.length > 0) {
      const from = recall ?? sentByPerson.length;
      const next = event.key === "ArrowUp" ? Math.max(0, from - 1) : from + 1;
      if (event.key === "ArrowDown" && recall === null) {
        return;
      }
      event.preventDefault();
      if (next >= sentByPerson.length) {
        clearField();
      } else {
        setRecall(next);
        setText(sentByPerson[next]);
        placeCaret(sentByPerson[next].length);
      }
      return;
    }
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
  const estimate = [
    `~${chat.estimate.tokens.toLocaleString("en-US")} tokens`,
    chat.sendingNotes.length === 1 ? "1 note" : `${chat.sendingNotes.length} notes`,
    chat.estimate.pictures > 0 ? (chat.estimate.pictures === 1 ? "1 attachment" : `${chat.estimate.pictures} attachments`) : null,
  ].filter(Boolean).join(" · ");

  return (
    <aside
      {...rootProps}
      ref={rootRef}
      className="ai-chat"
      aria-label="AI chat"
      data-testid="ai-chat"
      style={{ width: chat.width, flexBasis: chat.width }}
      onDragOver={(event) => {
        if (chat.enabled && [...(event.dataTransfer?.items ?? [])].some((item) => item.kind === "file")) {
          event.preventDefault();
        }
      }}
      onDrop={(event) => {
        const files = [...(event.dataTransfer?.files ?? [])];
        if (chat.enabled && files.some((file) => file.type.startsWith("image/"))) {
          event.preventDefault();
          void addPictures(files);
        }
      }}
    >
      <ResizeHandle width={chat.width} setWidth={chat.setWidth} panelRef={panelRef} />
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
          className="ai-chat-icon-button ai-chat-history-button has-tooltip"
          aria-label="Chat history"
          aria-expanded={isHistoryOpen}
          data-tooltip="Chat history"
          onMouseDown={preventFocusLoss}
          onClick={() => setIsHistoryOpen((value) => !value)}
        >
          <History size={15} aria-hidden="true" />
        </button>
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

      {status?.model?.provider === "chatgpt" && status.chatgptUsage?.windows?.length > 0 && (
        <PlanMeter usage={status.chatgptUsage} />
      )}
      <Presence when={isHistoryOpen}>
        {() => (
        <HistoryMenu
          chats={chat.pastChats}
          onOpen={(id) => {
            chat.openChat(id);
            setIsHistoryOpen(false);
            inputRef.current?.focus();
          }}
          onDelete={chat.deleteChat}
          onClose={() => {
            setIsHistoryOpen(false);
            inputRef.current?.focus();
          }}
        />
        )}
      </Presence>
      <Presence when={isModelMenuOpen && status}>
        {(menuStatus) => (
        <ModelMenu
          status={menuStatus}
          initialQuery={modelQuery}
          onClose={() => {
            setIsModelMenuOpen(false);
            inputRef.current?.focus();
          }}
          onOpenSettings={onOpenSettings
            ? () => {
                setIsModelMenuOpen(false);
                onOpenSettings();
              }
            : null}
        />
        )}
      </Presence>
      <div
        ref={listRef}
        className="ai-chat-list"
        aria-live="polite"
        onScroll={(event) => {
          const list = event.currentTarget;
          stickRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < STICK_DISTANCE;
        }}
      >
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
          <div key={message.id} className="ai-chat-message is-user">
            {message.attachments?.length > 0 && (
              <span className="ai-chat-pictures is-sent">
                {message.attachments.map((picture, index) => (
                  <span key={index} className="ai-chat-picture">
                    {picture.preview ? <img src={picture.preview} alt={picture.name} /> : <ImagePlus size={14} aria-label={picture.name} />}
                  </span>
                ))}
              </span>
            )}
            {message.display ?? message.content}
            <button
              type="button"
              className="ai-chat-edit has-tooltip"
              aria-label="Edit and send again"
              data-tooltip="Edit and send again (the answers after it go)"
              disabled={running}
              onMouseDown={preventFocusLoss}
              onClick={() => {
                const back = chat.rewind(message.id);
                if (back !== null) {
                  setText(back);
                  placeCaret(back.length);
                }
              }}
            >
              <Pencil size={11} aria-hidden="true" />
            </button>
          </div>
        ) : message.role === "info" ? (
          <InfoCard key={message.id} message={message} />
        ) : (
          <AssistantMessage
            key={message.id}
            message={message}
            notesById={notesById}
            chat={messageActions}
            applyKey={message === lastAssistant ? applyKey : null}
            isLast={message === lastMessage && !running}
            onInsert={onInsert ? insert : null}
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
            {chat.pending.pictures > 0 && (
              <div className="ai-box-hidden" role="note">
                <ImagePlus size={12} aria-hidden="true" />
                {`${chat.pending.pictures === 1 ? "1 attachment goes" : `${chat.pending.pictures} attachments go`} with it: text in pictures and PDFs is not screened.`}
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
        <Presence when={commands.length > 0 ? commands : null}>
          {(shownCommands) => (
          <MentionList listRef={commandListRef} label="Commands">
            {shownCommands.map((command, index) => (
              <button
                key={command.name}
                type="button"
                role="option"
                aria-selected={index === commandIndex ? "true" : "false"}
                className="ai-box-option ai-chat-command"
                onMouseDown={preventFocusLoss}
                onMouseEnter={() => setCommandIndex(index)}
                onClick={() => chooseCommand(command)}
              >
                <span className="ai-chat-command-name">{`/${command.name}`}</span>
                {command.args && <span className="ai-chat-command-args">{command.args}</span>}
                <span className="ai-box-option-scope">{command.description}</span>
              </button>
            ))}
          </MentionList>
          )}
        </Presence>
        <Presence when={options.length > 0 ? options : null}>
          {(shownOptions) => (
          <MentionList label="Add to the chat">
            {shownOptions.map((option, index) => (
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
          </MentionList>
          )}
        </Presence>
        <div className="ai-chat-box" data-disabled={chat.enabled ? undefined : "true"}>
          <div className="ai-chat-context" role="group" aria-label="Notes sent with each message">
            {currentNote?.aiExcluded ? (
              <span title="This note is kept away from AI. Turn that off from its tab menu or the command palette.">
                <Chip Icon={EyeOff} label={currentTitle} detail="kept from AI" muted />
              </span>
            ) : currentNote && (chat.includeCurrent ? (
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
            placeholder={chat.enabled ? "Ask about your notes · / for commands" : "Turn on AI in Settings › AI"}
            rows={1}
            value={text}
            disabled={!chat.enabled}
            onChange={(event) => {
              setText(event.target.value);
              setCaret(event.target.selectionStart);
              setMentionClosed(false);
              setRecall(null);
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            onPaste={(event) => {
              const files = [...(event.clipboardData?.files ?? [])];
              if (files.some((file) => file.type.startsWith("image/"))) {
                event.preventDefault();
                void addPictures(files);
              }
            }}
          />
          {chat.attachments.length > 0 && (
            <div className="ai-chat-pictures" role="group" aria-label="Pictures for the next message">
              {chat.attachments.map((picture, index) => (
                <span key={index} className="ai-chat-picture">
                  <img src={picture.preview} alt={picture.name} />
                  <button
                    type="button"
                    className="ai-chat-picture-remove"
                    aria-label={`Remove ${picture.name}`}
                    onMouseDown={preventFocusLoss}
                    onClick={() => chat.setAttachments((current) => current.filter((_, position) => position !== index))}
                  >
                    <X size={10} aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          )}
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
              className="ai-chat-tool has-tooltip"
              aria-label="Add a picture"
              data-tooltip="Add a picture (or paste one)"
              disabled={!chat.enabled}
              onMouseDown={preventFocusLoss}
              onClick={() => fileInputRef.current?.click()}
            >
              <ImagePlus size={14} aria-hidden="true" />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              aria-label="Picture file"
              onChange={(event) => {
                void addPictures(event.target.files ?? []);
                event.target.value = "";
              }}
            />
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
            <span className="ai-chat-estimate" title={`About what the next message sends: ${estimate}`}>
              {estimate}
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
                disabled={(!text.trim() && chat.attachments.length === 0) || !chat.enabled}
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
          <span><kbd className="ai-box-key">/</kbd> commands</span>
          <span><kbd className="ai-box-key">esc</kbd> back to the note</span>
        </div>
      </div>
    </aside>
  );
}
