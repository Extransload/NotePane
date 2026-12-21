import { useCallback, useEffect, useRef, useState } from "react";
import { electronApi } from "../constants.js";
import { applyAiAnswer, isAiTargetIntact, readAiTarget } from "../editor/aiTarget.js";
import { highlightRemoteBlocks } from "../editor/remoteHighlight.js";
import { isShortcutRecorderTarget } from "../model/keyboardShortcuts.js";
import { AI_ASK, AI_COMMAND_IDS, buildAiPrompt, cleanAiAnswer } from "../model/aiCommands.js";
import { createRedaction, describeHidden, redactSensitive, restoreHidden } from "../model/aiRedact.js";

/**
 * Whether AI commands are offered, as Settings › AI left it (`window.blocknoteSticky.ai`,
 * docs/ai.md): on, and which model. Lives in `App`, so switching notes does not ask main again.
 */
export function useAiStatus() {
  const api = electronApi?.ai ?? null;
  const [status, setStatus] = useState(null);
  useEffect(() => {
    if (!api) {
      return undefined;
    }
    let active = true;
    void api.getStatus().then((result) => {
      if (active && result?.ok) {
        setStatus(result.value);
      }
    });
    const unsubscribe = api.onStatus((next) => setStatus(next));
    return () => {
      active = false;
      unsubscribe();
    };
  }, [api]);
  return {
    available: Boolean(api),
    enabled: Boolean(api && status?.enabled),
    model: status?.model ?? null,
    // The whole status (connections with their efforts, the effort picked for each), or null.
    status,
  };
}

const NOTHING_TO_READ = {
  summarize: "This note is empty.",
  polish: "Put the cursor in some text, or select it.",
  continue: "Write a few words first.",
  todos: "This note is empty.",
  ask: "This note is empty.",
};

// What the box says in a note kept away from AI (docs/ai.md), instead of reading it: by its own
// switch ("note") or its folder's ("folder").
const excludedError = (by) => ({
  code: "ai_excluded",
  message: by === "folder"
    ? "This note's folder is kept away from AI. Turn that off from the folder's menu to use AI here."
    : "This note is kept away from AI. Turn that off from its tab menu or the command palette to use AI here.",
});

/**
 * The AI box in the open note (docs/ai.md, "Commands"): Mod+J opens it at the cursor with the four
 * commands; a command streams its answer into the box, and only Insert (or Replace) puts it into
 * the note, in one undo step, lit for a moment. Esc stops and closes it, leaving the note as it was.
 *
 * `box`: null, or { phase: "menu" | "running" | "done" | "error", commandId, target, answer,
 * error, anchorId, stopped, usage }. `usage` is { inputTokens, outputTokens } as the provider
 * reported them, or null. A typed request (`ask`) rides on its target as `target.request`.
 * `hidden` says what sensitive text was held back from the request ("1 password"), or "": it is
 * replaced by markers before sending (src/model/aiRedact.js) and put back in the answer here.
 * The menu holds each command's target as read when it opened
 * (`targets`), so what it says it will read is what a command then reads, whatever happens to
 * the selection while the box has the focus. `aiExcluded`: false, or "note" or "folder" when the
 * open note is kept away from AI by its own switch or its folder's, so no command reads it, and a
 * box still open closes when it turns on.
 */
export function useAiCommands({ editor, aiStatus, aiExcluded = false, matchesEnabledKeyboardShortcut }) {
  const api = electronApi?.ai ?? null;
  const [box, setBox] = useState(null);
  const requestRef = useRef(null);
  const boxRef = useRef(null);
  boxRef.current = box;
  const excludedRef = useRef(aiExcluded);
  excludedRef.current = aiExcluded;

  const cancelRequest = useCallback(() => {
    const requestId = requestRef.current;
    requestRef.current = null;
    if (requestId) {
      void api?.cancel(requestId);
    }
  }, [api]);

  const close = useCallback(({ focus = true } = {}) => {
    cancelRequest();
    setBox(null);
    if (focus) {
      editor.focus();
    }
  }, [cancelRequest, editor]);

  // With AI off or no model picked, the box says where that is fixed instead of offering commands.
  const open = useCallback(() => {
    const anchorId = editor.getTextCursorPosition().block.id;
    if (!aiStatus.enabled || !aiStatus.model) {
      const error = aiStatus.enabled
        ? { code: "ai_no_model", message: "Pick a model in Settings › AI to use AI here." }
        : { code: "ai_off", message: "AI is off. Turn it on and connect a model in Settings › AI." };
      setBox({ phase: "error", anchorId, answer: "", error });
      return;
    }
    if (excludedRef.current) {
      setBox({ phase: "error", anchorId, answer: "", error: excludedError(excludedRef.current) });
      return;
    }
    const targets = Object.fromEntries([...AI_COMMAND_IDS, AI_ASK].map((commandId) => [commandId, readAiTarget(editor, commandId)]));
    setBox({ phase: "menu", anchorId, targets });
  }, [aiStatus.enabled, aiStatus.model, editor]);

  const start = useCallback((commandId, target) => {
    cancelRequest();
    if (excludedRef.current) {
      setBox({ phase: "error", commandId, target, anchorId: target.anchorId, answer: "", error: excludedError(excludedRef.current) });
      return;
    }
    if (!target.text.trim()) {
      setBox({ phase: "error", commandId, target, anchorId: target.anchorId, answer: "", error: { code: "ai_nothing", message: NOTHING_TO_READ[commandId] } });
      return;
    }
    const requestId = `ai-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    requestRef.current = requestId;
    const redaction = createRedaction();
    const { system, user } = buildAiPrompt(commandId, redactSensitive(target.text, redaction), {
      inline: target.inline,
      request: redactSensitive(target.request ?? "", redaction),
    });
    const hidden = describeHidden(redaction);
    setBox({ phase: "running", commandId, target, anchorId: target.anchorId, answer: "", error: null, stopped: false, usage: null, hidden });
    const readAnswer = (text) => restoreHidden(cleanAiAnswer(text), redaction);
    let raw = "";
    void api.ask({ requestId, system, user }, (event) => {
      if (requestRef.current !== requestId) {
        return;
      }
      if (event.type === "usage") {
        const usage = { inputTokens: event.inputTokens, outputTokens: event.outputTokens };
        setBox((current) => (current ? { ...current, usage } : current));
        return;
      }
      if (event.type !== "text") {
        return;
      }
      raw += event.text;
      const answer = readAnswer(raw);
      setBox((current) => (current?.phase === "running" ? { ...current, answer } : current));
    }).then((result) => {
      if (requestRef.current !== requestId) {
        return;
      }
      requestRef.current = null;
      setBox((current) => {
        if (!current) {
          return current;
        }
        if (result.ok) {
          return { ...current, phase: "done", answer: readAnswer(raw) };
        }
        return { ...current, phase: "error", error: result.error };
      });
    });
  }, [api, cancelRequest]);

  const run = useCallback((commandId) => {
    start(commandId, boxRef.current?.targets?.[commandId] ?? readAiTarget(editor, commandId));
  }, [editor, start]);

  // What the user typed into the box, over the selection, or the whole note.
  const ask = useCallback((request) => {
    const target = boxRef.current?.targets?.[AI_ASK] ?? readAiTarget(editor, AI_ASK);
    start(AI_ASK, { ...target, request: request.trim() });
  }, [editor, start]);

  // Asks again with what the command first read, so a retry does not depend on the selection.
  const retry = useCallback(() => {
    const current = boxRef.current;
    if (current?.commandId && current.target) {
      start(current.commandId, current.target);
    }
  }, [start]);

  // Stop keeps what came so far, to insert or discard.
  const stop = useCallback(() => {
    cancelRequest();
    setBox((current) => (current?.phase === "running"
      ? { ...current, phase: "done", stopped: true }
      : current));
  }, [cancelRequest]);

  // `replace`: a typed request's answer goes in place of the selection it read, not after it.
  const accept = useCallback(({ replace = false } = {}) => {
    const current = boxRef.current;
    if (current?.phase !== "done" || !current.answer.trim()) {
      return;
    }
    if (!isAiTargetIntact(editor, current.target)) {
      setBox({ ...current, phase: "error", error: { code: "ai_target_changed", message: "That text changed while the answer was written. Try again." } });
      return;
    }
    const target = replace && current.target.scope === "selection"
      ? { ...current.target, placement: "replace" }
      : current.target;
    const ids = applyAiAnswer(editor, target, current.commandId, current.answer);
    setBox(null);
    editor.focus();
    highlightRemoteBlocks(editor, ids, { reveal: true });
  }, [editor]);

  // A switch to another note drops a box still open; turning AI off closes it.
  useEffect(() => () => cancelRequest(), [cancelRequest]);
  useEffect(() => {
    if ((!aiStatus.enabled || aiExcluded) && boxRef.current) {
      close({ focus: false });
    }
  }, [aiExcluded, aiStatus.enabled, close]);

  // From the command palette or the slash menu: runs one command at once, without the menu.
  const runNow = useCallback((commandId) => {
    if (aiStatus.enabled) {
      run(commandId);
    }
  }, [aiStatus.enabled, run]);

  useEffect(() => {
    if (!api) {
      return undefined;
    }
    const handleKeyDown = (event) => {
      if (!matchesEnabledKeyboardShortcut(event, "aiCommands") || isShortcutRecorderTarget(event.target)) {
        return;
      }
      if (boxRef.current) {
        event.preventDefault();
        close();
        return;
      }
      if (!(event.target instanceof Element) || !editor.domElement?.contains(event.target)) {
        return;
      }
      event.preventDefault();
      open();
    };
    // Heard as the key bubbles up, after ProseMirror's own keydown has read the selection the
    // keys before it made (it reads it lazily, and skips a key prevented earlier).
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [api, close, editor, matchesEnabledKeyboardShortcut, open]);

  return {
    box,
    open,
    run,
    ask,
    retry,
    stop,
    accept,
    close,
    runNow,
  };
}
