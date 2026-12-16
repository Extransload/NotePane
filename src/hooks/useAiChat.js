import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { electronApi } from "../constants.js";
import { markdownToBlocksJSON, noteToMarkdown } from "../editor/noteConversion.js";
import {
  buildChatRequest,
  chatChanges,
  chatChangesToOps,
  describeChatNote,
  estimateTokens,
  parseChatAnswer,
  resolveChatNotes,
} from "../model/aiChat.js";
import { createRedaction, describeHidden, redactSensitive, restoreHidden } from "../model/aiRedact.js";
import { isShortcutRecorderTarget } from "../model/keyboardShortcuts.js";
import { getNoteDisplayTitle } from "../model/notes.js";
import { noteToPlainText } from "../model/search.js";

// What the rules and the folder list add to every request, for the estimate.
const RULES_TOKENS = 700;

function newId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// The short id each note had in the conversation so far, so a block an earlier answer wrote
// still names the same note: { noteId: "n3" }.
function conversationRefs(messages) {
  const refs = new Map();
  for (const message of messages) {
    for (const [ref, noteId] of Object.entries(message.refs ?? {})) {
      if (!refs.has(noteId)) {
        refs.set(noteId, ref);
      }
    }
  }
  return refs;
}

/**
 * The AI chat's key (Mod+L by default) in the tabs window: opens the panel and puts the cursor in
 * its field; pressed in the panel, closes it and goes back to the note.
 */
export function useAiChatShortcut({ chat, enabled, matchesEnabledKeyboardShortcut, editor }) {
  const { available, isOpen, open, close } = chat;
  useEffect(() => {
    if (!enabled || !available) {
      return undefined;
    }
    const handleKeyDown = (event) => {
      if (!matchesEnabledKeyboardShortcut(event, "aiChat") || isShortcutRecorderTarget(event.target)) {
        return;
      }
      event.preventDefault();
      const panel = document.querySelector('[data-testid="ai-chat"]');
      if (isOpen && panel?.contains(document.activeElement)) {
        close();
        editor.focus();
      } else {
        open();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [available, close, editor, enabled, isOpen, matchesEnabledKeyboardShortcut, open]);
}

/**
 * The AI chat panel (docs/ai.md, "AI chat"): a conversation about the notes the person attaches,
 * kept on this device (local/ai-chat.json) until New chat. Lives in `App`, so it goes on while
 * the person switches notes.
 *
 * Each message sends the open note (while `includeCurrent`) and the notes and folders in
 * `attached`, in full and as they are now, with the last messages of the conversation; sensitive
 * text is held back (src/model/aiRedact.js) and put back in the answer. An answer's change
 * blocks become cards; `apply` makes the chosen ones in one batch (electron/noteBatch.cjs) and
 * `undo` puts them all back.
 *
 * `pending`: the answer being written, { text, noteCount } or null. `error`: the last message's
 * failure, or null.
 */
export function useAiChat({ notes, folders, currentNoteId, aiStatus }) {
  const api = electronApi?.ai ?? null;
  const [isOpen, setIsOpen] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [messages, setMessages] = useState([]);
  const [attached, setAttached] = useState([]);
  const [includeCurrent, setIncludeCurrent] = useState(true);
  const [pending, setPending] = useState(null);
  const [error, setError] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const requestRef = useRef(null);
  const stateRef = useRef(null);
  stateRef.current = { messages, attached, includeCurrent, notes, folders, currentNoteId };

  useEffect(() => {
    if (!api?.chatLoad) {
      setLoaded(true);
      return;
    }
    let active = true;
    void api.chatLoad().then((result) => {
      if (active && result?.ok) {
        setMessages(result.value.messages);
        setAttached(result.value.attached);
        setIncludeCurrent(result.value.includeCurrent);
      }
      if (active) {
        setLoaded(true);
      }
    });
    return () => {
      active = false;
    };
  }, [api]);

  // Saved after each change once the saved conversation is in, so loading it does not write it.
  useEffect(() => {
    if (loaded && api?.chatSave) {
      void api.chatSave({ messages, attached, includeCurrent });
    }
  }, [api, attached, includeCurrent, loaded, messages]);

  const cancel = useCallback(() => {
    const requestId = requestRef.current;
    requestRef.current = null;
    if (requestId) {
      void api?.cancel(requestId);
    }
  }, [api]);
  useEffect(() => cancel, [cancel]);

  const sendingNotes = useMemo(
    () => resolveChatNotes({ notes, attached, includeCurrent, currentNoteId }),
    [attached, currentNoteId, includeCurrent, notes],
  );
  const estimate = useMemo(() => {
    const noteTokens = sendingNotes.reduce((sum, note) => sum + estimateTokens(noteToPlainText(note)), 0);
    const historyTokens = messages.slice(-20).reduce((sum, message) => sum + estimateTokens(message.content), 0);
    return RULES_TOKENS + noteTokens + historyTokens;
  }, [messages, sendingNotes]);

  // Asks with the conversation as it is (its last message is the person's).
  const ask = useCallback(async (conversation) => {
    const state = stateRef.current;
    const chosen = resolveChatNotes({ ...state, notes: state.notes });
    const known = conversationRefs(conversation);
    let next = known.size + 1;
    const refs = {};
    const redaction = createRedaction();
    const described = await Promise.all(chosen.map(async (note) => {
      let ref = known.get(note.id);
      if (!ref) {
        ref = `n${next}`;
        next += 1;
      }
      refs[ref] = note.id;
      return describeChatNote(note, {
        ref,
        title: redactSensitive(getNoteDisplayTitle(note), redaction),
        markdown: redactSensitive(await noteToMarkdown(note), redaction),
        folders: state.folders,
      });
    }));
    const history = conversation.map((message) => ({
      role: message.role,
      content: redactSensitive(message.content, redaction),
    }));
    const request = buildChatRequest({
      notes: described,
      folders: state.folders.map((folder) => folder.name),
      history,
    });
    const hidden = describeHidden(redaction);
    const requestId = `chat-${newId()}`;
    requestRef.current = requestId;
    setError(null);
    setPending({ text: "", noteCount: described.length, hidden });
    let raw = "";
    let usage = null;
    const result = await api.ask({ requestId, ...request }, (event) => {
      if (requestRef.current !== requestId) {
        return;
      }
      if (event.type === "text") {
        raw += event.text;
        setPending((current) => (current ? { ...current, text: restoreHidden(raw, redaction) } : current));
      } else if (event.type === "usage") {
        usage = { inputTokens: event.inputTokens, outputTokens: event.outputTokens };
      }
    });
    // New chat drops this answer (it clears the request); a Stop keeps what came so far.
    if (requestRef.current !== requestId) {
      return;
    }
    const stopped = result?.error?.code === "ai_cancelled";
    requestRef.current = null;
    setPending(null);
    if (result?.ok || (stopped && raw.trim())) {
      setMessages((current) => [...current, {
        id: newId(),
        role: "assistant",
        content: restoreHidden(raw, redaction),
        at: Date.now(),
        usage,
        refs,
        noteCount: described.length,
        hidden,
        ...(stopped ? { stopped: true } : {}),
      }]);
    } else if (!stopped) {
      setError(result?.error ?? { code: "ai_failed", message: "The AI could not answer." });
    }
  }, [api]);

  const send = useCallback((text) => {
    const content = String(text ?? "").trim();
    if (!content || !api || requestRef.current) {
      return false;
    }
    const conversation = [...stateRef.current.messages, { id: newId(), role: "user", content, at: Date.now() }];
    setMessages(conversation);
    void ask(conversation);
    return true;
  }, [api, ask]);

  // Asks again for the last message, after a failure or to get another answer.
  const retry = useCallback(() => {
    if (requestRef.current) {
      return;
    }
    const current = stateRef.current.messages;
    const lastUser = current.map((message) => message.role).lastIndexOf("user");
    if (lastUser === -1) {
      return;
    }
    const conversation = current.slice(0, lastUser + 1);
    setMessages(conversation);
    void ask(conversation);
  }, [ask]);

  const stop = useCallback(() => {
    const requestId = requestRef.current;
    if (requestId) {
      void api?.cancel(requestId);
    }
  }, [api]);

  const newChat = useCallback(() => {
    cancel();
    setPending(null);
    setError(null);
    setMessages([]);
  }, [cancel]);

  const attach = useCallback((entry) => {
    setAttached((current) => (current.some((item) => item.kind === entry.kind && item.id === entry.id)
      ? current
      : [...current, { kind: entry.kind, id: entry.id }]));
  }, []);
  const detach = useCallback((entry) => {
    setAttached((current) => current.filter((item) => !(item.kind === entry.kind && item.id === entry.id)));
  }, []);

  const updateMessage = useCallback((messageId, patch) => {
    setMessages((current) => current.map((message) => (message.id === messageId ? { ...message, ...patch } : message)));
  }, []);

  // Makes the chosen cards of one answer, in one batch that one Undo takes back.
  const apply = useCallback(async (messageId, keys) => {
    const state = stateRef.current;
    const message = state.messages.find((entry) => entry.id === messageId);
    if (!message || !electronApi?.applyNoteBatch) {
      return;
    }
    const chosen = chatChanges(parseChatAnswer(message.content, message.refs ?? {}))
      .filter((change) => keys.includes(change.key));
    const ops = chatChangesToOps(chosen, { notes: state.notes, folders: state.folders, toBlocksJSON: markdownToBlocksJSON });
    if (ops.length === 0) {
      return;
    }
    updateMessage(messageId, { applying: true });
    const result = await electronApi.applyNoteBatch(ops);
    updateMessage(messageId, { applying: false, applied: { keys, undo: result?.undo ?? [], undone: false } });
  }, [updateMessage]);

  const undo = useCallback(async (messageId) => {
    const message = stateRef.current.messages.find((entry) => entry.id === messageId);
    if (!message?.applied || message.applied.undone) {
      return;
    }
    updateMessage(messageId, { applying: true });
    await electronApi.applyNoteBatch(message.applied.undo);
    updateMessage(messageId, { applying: false, applied: { ...message.applied, undone: true } });
  }, [updateMessage]);

  const open = useCallback(() => {
    setIsOpen(true);
    setFocusRequest((value) => value + 1);
  }, []);
  const close = useCallback(() => setIsOpen(false), []);

  return {
    available: Boolean(api),
    enabled: Boolean(aiStatus?.enabled),
    isOpen,
    focusRequest,
    open,
    close,
    messages,
    attached,
    includeCurrent,
    setIncludeCurrent,
    sendingNotes,
    estimate,
    pending,
    error,
    send,
    retry,
    stop,
    newChat,
    attach,
    detach,
    apply,
    undo,
  };
}
