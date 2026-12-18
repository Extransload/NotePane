import {
  AlignLeft,
  FolderTree,
  ListChecks,
  Lock,
  PenLine,
  RotateCcw,
  Settings2,
  Sparkles,
  Square,
  WandSparkles,
} from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  createPortal,
} from "react-dom";
import {
  preventFocusLoss,
} from "../editor/images.js";
import {
  formatTokens,
} from "../model/ai.js";
import {
  AI_ASK,
  isEmptyTodoAnswer,
} from "../model/aiCommands.js";
import {
  getShortcutLabel,
} from "../model/keyboardShortcuts.js";
import {
  diffInline,
} from "../model/versionDiff.js";
import {
  useMergedRefs,
  usePresenceContext,
} from "../hooks/usePresence.js";

// The AI box (docs/ai.md, "Commands"), under the line it works on: first the four commands (and
// Organize notes, where the window has it), then the answer as it streams, with Insert (Replace
// for Polish), Try again and Discard. Nothing goes into the note until Insert.

const COMMANDS = [
  { id: "summarize", label: "Summarize", result: "Summary", Icon: AlignLeft },
  { id: "polish", label: "Polish", result: "Polished", Icon: WandSparkles },
  { id: "continue", label: "Continue writing", result: "Continued", Icon: PenLine },
  { id: "todos", label: "Pull out to-dos", result: "To-dos", Icon: ListChecks },
];

// What the user types into the box's field.
const ASK = { id: AI_ASK, label: "Ask AI", result: "Answer", Icon: Sparkles };

// Not a command on this note: it opens its own dialog over every note.
const ORGANIZE = { id: "organize", label: "Organize notes…", Icon: FolderTree, scope: "All notes" };

const SETTINGS_ERRORS = new Set(["ai_off", "ai_no_model", "ai_no_key", "ai_signed_out"]);
const BOX_GAP = 8;
const BOX_MARGIN = 12;
// The least height the box keeps on its side, scrolling its answer inside when that is short.
const BOX_MIN_HEIGHT = 160;
// What the box wants of a side before it would rather open on the other one.
const BOX_WANTED_HEIGHT = 220;

function commandById(id) {
  return id === AI_ASK ? ASK : COMMANDS.find((command) => command.id === id);
}

// What a command reads, said in the menu and the answer's head: the selection, the line, the note.
function scopeLabel(target) {
  return {
    selection: "Selection",
    block: "This line",
    note: "Whole note",
    "before-cursor": "From the cursor",
  }[target?.scope] ?? "";
}

// Places the box under the anchor block (over it when there is more room there), as wide as the
// note's text column. The side is picked once for the anchor and kept as the answer grows: over
// the line, the box's bottom edge stays by the line and it grows upward; either way it takes at
// most the room on its side and scrolls its answer inside.
function useBoxPosition(editor, anchorId, boxRef) {
  const [style, setStyle] = useState(null);
  const sideRef = useRef(null);
  const update = useCallback(() => {
    const anchor = editor.domElement?.querySelector(`.bn-block-outer[data-id="${CSS.escape(anchorId ?? "")}"]`);
    const column = editor.domElement?.getBoundingClientRect();
    if (!anchor || !column) {
      setStyle(null);
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const width = Math.max(300, Math.min(600, column.width - 24));
    const left = Math.min(Math.max(BOX_MARGIN, column.left + 12), window.innerWidth - width - BOX_MARGIN);
    // The box's own cap in ai.css: min(60vh, 520px).
    const cap = Math.min(window.innerHeight * 0.6, 520);
    const roomBelow = window.innerHeight - BOX_MARGIN - (rect.bottom + BOX_GAP);
    const roomAbove = rect.top - BOX_GAP - BOX_MARGIN;
    if (sideRef.current === null) {
      const wanted = Math.min(cap, Math.max(boxRef.current?.offsetHeight ?? 0, BOX_WANTED_HEIGHT));
      sideRef.current = roomBelow >= wanted || roomBelow >= roomAbove ? "below" : "above";
    }
    if (sideRef.current === "below") {
      const maxHeight = Math.min(cap, Math.max(BOX_MIN_HEIGHT, roomBelow));
      const top = Math.min(rect.bottom + BOX_GAP, window.innerHeight - BOX_MARGIN - maxHeight);
      setStyle({ top: Math.max(BOX_MARGIN, top), left, width, maxHeight });
    } else {
      const maxHeight = Math.min(cap, Math.max(BOX_MIN_HEIGHT, roomAbove));
      const bottom = Math.min(window.innerHeight - rect.top + BOX_GAP, window.innerHeight - BOX_MARGIN - maxHeight);
      setStyle({ bottom: Math.max(BOX_MARGIN, bottom), left, width, maxHeight });
    }
  }, [anchorId, boxRef, editor]);

  useLayoutEffect(() => {
    sideRef.current = null;
  }, [anchorId]);

  useLayoutEffect(() => {
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [update]);
  return style;
}

// A light reading of the answer's Markdown while it streams: checklist items, bullets, headings
// and paragraphs, enough to see what will go in.
export function AnswerPreview({ text, streaming }) {
  const lines = text.split("\n");
  return (
    <div className="ai-box-answer" aria-live="polite">
      {lines.map((line, index) => {
        const caret = streaming && index === lines.length - 1 ? <span className="ai-box-caret" aria-hidden="true" /> : null;
        const todo = line.match(/^\s*[-*+]\s+\[([ xX]?)\]\s*(.*)$/);
        if (todo) {
          return <div key={index} className="ai-box-line is-todo"><span className="ai-box-check" aria-hidden="true" />{todo[2]}{caret}</div>;
        }
        const bullet = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(.*)$/);
        if (bullet) {
          return <div key={index} className="ai-box-line is-bullet">{bullet[1]}{caret}</div>;
        }
        const heading = line.match(/^#{1,6}\s+(.*)$/);
        if (heading) {
          return <div key={index} className="ai-box-line is-heading">{heading[1]}{caret}</div>;
        }
        return <div key={index} className={`ai-box-line${line.trim() ? "" : " is-gap"}`}>{line}{caret}</div>;
      })}
    </div>
  );
}

// Polish, once written: the original with what goes struck through, then the new text with what
// came in marked.
function PolishDiff({ before, after }) {
  const [leftParts, rightParts] = diffInline(before, after);
  return (
    <div className="ai-box-diff">
      <div className="ai-box-diff-side is-before">
        {leftParts.map((part, index) => (
          <Fragment key={index}>{part.changed ? <del>{part.text}</del> : part.text}</Fragment>
        ))}
      </div>
      <div className="ai-box-diff-side is-after">
        {rightParts.map((part, index) => (
          <Fragment key={index}>{part.changed ? <ins>{part.text}</ins> : part.text}</Fragment>
        ))}
      </div>
    </div>
  );
}

function Key({ children }) {
  return <kbd className="ai-box-key">{children}</kbd>;
}

function BoxButton({ Icon, primary = false, children, keyLabel = null, ...props }) {
  return (
    <button
      type="button"
      className={`ai-box-button${primary ? " is-primary" : ""}`}
      onMouseDown={preventFocusLoss}
      {...props}
    >
      {Icon && <Icon size={13} aria-hidden="true" />}
      {children}
      {keyLabel && <Key>{keyLabel}</Key>}
    </button>
  );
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

// `box` is the box's state while it is open and its last state while it fades out (Presence).
export function AiCommandBox({ editor, ai, box, modelName, onOpenSettings, onOrganizeNotes = null }) {
  const { rootProps, isClosing } = usePresenceContext();
  const entries = onOrganizeNotes ? [...COMMANDS, ORGANIZE] : COMMANDS;
  const choose = (entry) => {
    if (entry === ORGANIZE) {
      ai.close({ focus: false });
      onOrganizeNotes();
    } else {
      ai.run(entry.id);
    }
  };
  const boxRef = useRef(null);
  const rootRef = useMergedRefs(boxRef, rootProps.ref);
  const askRef = useRef(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [request, setRequest] = useState("");
  const style = useBoxPosition(editor, box.anchorId, boxRef);
  const running = box.phase === "running";
  const seconds = useElapsedSeconds(running);
  const command = commandById(box.commandId);

  // The box takes the keys while it is open, the menu in its request field. Focus waits for its
  // first placement: an element not yet shown cannot take it.
  const placed = style !== null;
  useEffect(() => {
    if (placed) {
      (box.phase === "menu" ? askRef.current : boxRef.current)?.focus({ preventScroll: true });
    }
  }, [box.phase, placed]);

  // The selection's formatting toolbar would sit over the box while it is open.
  useEffect(() => {
    document.documentElement.dataset.aiBoxOpen = "true";
    return () => {
      delete document.documentElement.dataset.aiBoxOpen;
    };
  }, []);

  // A click elsewhere closes the menu; an answer stays until Insert or Discard, so a stray click
  // does not throw it away.
  const isMenu = box.phase === "menu";
  useEffect(() => {
    if (!isMenu || isClosing) {
      return undefined;
    }
    const handlePointerDown = (event) => {
      if (!boxRef.current?.contains(event.target)) {
        ai.close({ focus: false });
      }
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [ai, isClosing, isMenu]);

  const onKeyDown = (event) => {
    const mod = event.metaKey || event.ctrlKey;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      ai.close();
      return;
    }
    if (box.phase === "menu") {
      // With a request typed, Enter asks it; an empty field leaves the digits to the commands.
      const typed = request.trim() !== "";
      const digit = Number.parseInt(event.key, 10);
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        if (typed) {
          ai.ask(request);
        } else {
          choose(entries[activeIndex]);
        }
      } else if (!typed && !mod && !event.isComposing && digit >= 1 && digit <= entries.length) {
        event.preventDefault();
        choose(entries[digit - 1]);
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((index) => (index + (event.key === "ArrowDown" ? 1 : -1) + entries.length) % entries.length);
      }
      return;
    }
    if (mod && event.key === "Enter") {
      event.preventDefault();
      ai.accept();
    } else if (event.key === "Enter" && box.phase === "done" && !event.isComposing) {
      event.preventDefault();
      ai.accept();
    }
  };

  const nothingFound = box.phase === "done" && box.commandId === "todos" && isEmptyTodoAnswer(box.answer);
  const canInsert = box.phase === "done" && box.answer.trim() && !nothingFound;
  const replaces = box.target?.placement === "replace" && box.commandId === "polish";
  // A typed request over a selection may go after it (Insert) or in its place (Replace).
  const mayReplace = box.commandId === AI_ASK && box.target?.scope === "selection";
  const tokens = box.phase === "done" || box.phase === "error"
    ? formatTokens(box.usage) || (box.phase === "done" && !box.stopped ? "Tokens not reported" : "")
    : "";

  return createPortal(
    <div
      {...rootProps}
      ref={rootRef}
      className="ai-box"
      data-phase={box.phase}
      role="dialog"
      aria-label={command ? `AI · ${command.label}` : "AI commands"}
      tabIndex={-1}
      style={style ?? { opacity: 0, pointerEvents: "none" }}
      onKeyDown={onKeyDown}
    >
      <div className="ai-box-head">
        <span className="ai-box-mark" data-running={running ? "true" : undefined} aria-hidden="true">
          {command ? <command.Icon size={14} /> : <Sparkles size={14} />}
        </span>
        <span className="ai-box-title">{command ? command.result : "AI"}</span>
        {box.target && <span className="ai-box-scope">{scopeLabel(box.target)}</span>}
        {modelName && <span className="ai-box-model">{modelName}</span>}
      </div>

      {box.phase !== "menu" && box.target?.request && <div className="ai-box-request">{box.target.request}</div>}
      {box.phase !== "menu" && box.hidden && (
        <div className="ai-box-hidden" role="note">
          <Lock size={12} aria-hidden="true" />
          {`Not sent to the model: ${box.hidden}. Your note keeps it as written.`}
        </div>
      )}

      {box.phase === "menu" && (
        <div className="ai-box-ask">
          <Sparkles size={15} aria-hidden="true" />
          <input
            ref={askRef}
            className="ai-box-ask-input"
            aria-label="Ask AI"
            placeholder="Ask AI to… make a table, translate, shorten"
            value={request}
            onChange={(event) => setRequest(event.target.value)}
          />
          <span className="ai-box-option-scope">{scopeLabel(box.targets?.[AI_ASK])}</span>
        </div>
      )}

      {box.phase === "menu" && (
        <div className="ai-box-menu" role="listbox" aria-label="AI commands">
          {entries.map((entry, index) => (
            <button
              key={entry.id}
              type="button"
              role="option"
              aria-selected={index === activeIndex ? "true" : "false"}
              className={entry === ORGANIZE ? "ai-box-option is-apart" : "ai-box-option"}
              onMouseDown={preventFocusLoss}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => choose(entry)}
            >
              <span className="ai-box-option-icon" aria-hidden="true"><entry.Icon size={15} /></span>
              <span className="ai-box-option-label">{entry.label}</span>
              <span className="ai-box-option-scope">{entry.scope ?? scopeLabel(box.targets?.[entry.id])}</span>
              <Key>{index + 1}</Key>
            </button>
          ))}
        </div>
      )}

      {(box.phase === "running" || box.phase === "done") && (
        <div className="ai-box-body">
          {running && !box.answer && (
            <div className="ai-box-waiting" role="status">
              <span className="ai-box-shimmer" aria-hidden="true" />
              {`Writing… ${seconds}s`}
            </div>
          )}
          {nothingFound && <div className="ai-box-empty" role="status">No to-dos in this text.</div>}
          {!nothingFound && box.answer && (box.phase === "done" && box.commandId === "polish"
            ? <PolishDiff before={box.target.text} after={box.answer} />
            : <AnswerPreview text={box.answer} streaming={running} />)}
          {box.phase === "done" && box.stopped && <div className="ai-box-note">Stopped. What came so far can still go in.</div>}
        </div>
      )}

      {box.phase === "error" && (
        // Without a command, the box only says AI needs setting up: a hint, not a failure.
        <div className={box.commandId ? "ai-box-error" : "ai-box-error is-hint"} role="alert">
          {box.error?.message || "The AI could not answer."}
        </div>
      )}

      {box.phase !== "menu" && (
        <div className="ai-box-actions">
          {running && <BoxButton Icon={Square} onClick={ai.stop}>Stop</BoxButton>}
          {box.phase === "done" && (
            <BoxButton primary disabled={!canInsert} keyLabel={getShortcutLabel("Mod+Enter")} onClick={() => ai.accept()}>
              {replaces ? "Replace" : "Insert"}
            </BoxButton>
          )}
          {box.phase === "done" && mayReplace && (
            <BoxButton disabled={!canInsert} onClick={() => ai.accept({ replace: true })}>Replace</BoxButton>
          )}
          {(box.phase === "done" || box.phase === "error") && box.commandId && box.error?.code !== "ai_nothing" && (
            <BoxButton Icon={RotateCcw} onClick={ai.retry}>Try again</BoxButton>
          )}
          {box.phase === "error" && SETTINGS_ERRORS.has(box.error?.code) && onOpenSettings && (
            <BoxButton Icon={Settings2} onClick={onOpenSettings}>Settings › AI</BoxButton>
          )}
          <span className="ai-box-actions-spacer" />
          {tokens && <span className="ai-box-tokens" title="Tokens sent to and received from the model">{tokens}</span>}
          <BoxButton keyLabel="Esc" onClick={() => ai.close()}>{box.phase === "done" ? "Discard" : "Close"}</BoxButton>
        </div>
      )}
    </div>,
    document.body,
  );
}
