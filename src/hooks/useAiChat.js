import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { electronApi } from "../constants.js";
import { markdownToBlocksJSON, noteToMarkdown } from "../editor/noteConversion.js";
import {
  buildChatRequest,
  buildCompactRequest,
  CHAT_TOOL_ROUNDS,
  chatChanges,
  chatChangesToOps,
  chatTitle,
  chatTranscript,
  createRefBook,
  describeChatNote,
  estimateTokens,
  parseChatAnswer,
  parseToolCalls,
  resolveChatNotes,
  runChatTool,
} from "../model/aiChat.js";
import { createRedaction, describeHidden, redactSensitive, restoreHidden } from "../model/aiRedact.js";
import { isShortcutRecorderTarget } from "../model/keyboardShortcuts.js";
import { getNoteDisplayTitle } from "../model/notes.js";
import { noteToPlainText } from "../model/search.js";

// What the rules and the folder list add to every request, for the estimate.
const RULES_TOKENS = 700;

// The panel's width, dragged at its left edge, and whether it was open, remembered on this
// device as the other small things the window remembers.
export const CHAT_WIDTH = Object.freeze({ min: 300, default: 380, max: 720 });
const WIDTH_KEY = "notepane.aiChat.width";
const OPEN_KEY = "notepane.aiChat.open";

function readStored(key, fallback) {
  try {
    const value = window.localStorage.getItem(key);
    return value === null ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
}

function clampWidth(value) {
  const number = Number.isFinite(value) ? value : CHAT_WIDTH.default;
  return Math.round(Math.min(CHAT_WIDTH.max, Math.max(CHAT_WIDTH.min, number)));
}

function newId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// The short ids notes had in the conversation so far, so a block an earlier answer wrote still
// names the same note: { ref: noteId }.
function conversationRefs(messages) {
  const refs = {};
  for (const message of messages) {
    Object.assign(refs, message.refs ?? {});
  }
  return refs;
}

// The messages a request carries: the person's and the answers, never the panel's own cards. A
// conversation /compact summed up starts with the summary, an answer; providers want the first
// message to be the person's, so one says to go on from it.
function conversationTurns(messages) {
  const turns = messages.filter((message) => message.role === "user" || message.role === "assistant");
  return turns[0]?.role === "assistant"
    ? [{ id: "start", role: "user", content: "Let us go on from this summary of our conversation." }, ...turns]
    : turns;
}

function emptyChat() {
  return { id: `chat-${newId()}`, messages: [] };
}

function addUsage(total, usage) {
  if (!usage) {
    return total;
  }
  const add = (a, b) => (a == null && b == null ? null : (a ?? 0) + (b ?? 0));
  return { inputTokens: add(total?.inputTokens, usage.inputTokens), outputTokens: add(total?.outputTokens, usage.outputTokens) };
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
 * kept on this device (local/ai-chat.json) with the earlier chats (`pastChats`, newest first) until
 * they are deleted from the history. Lives in `App`, so it goes on while the person switches notes.
 * Slash commands that run in the panel add cards (role "info", `kind` and `data`) that are shown
 * but never sent or kept.
 *
 * Each message sends the open note (while `includeCurrent`) and the notes and folders in
 * `attached`, in full and as they are now, with the last messages of the conversation; sensitive
 * text is held back (src/model/aiRedact.js) and put back in the answer. An answer's change
 * blocks become cards; `apply` makes the chosen ones in one batch (electron/noteBatch.cjs) and
 * `undo` puts them all back.
 *
 * `pending`: the answer being written, { text, noteCount } or null. `error`: the last message's
 * failure, or null. `draft` is what is typed in the field, kept here so a note switch (which
 * mounts the panel again) does not lose it.
 */
export function useAiChat({ notes, folders, currentNoteId, aiStatus }) {
  const api = electronApi?.ai ?? null;
  const [isOpen, setIsOpen] = useState(() => readStored(OPEN_KEY, false) === true);
  const [width, setWidthState] = useState(() => clampWidth(readStored(WIDTH_KEY, CHAT_WIDTH.default)));
  const [draft, setDraft] = useState("");
  const [focusRequest, setFocusRequest] = useState(0);
  const [chatId, setChatId] = useState(() => emptyChat().id);
  const [pastChats, setPastChats] = useState([]);
  const [messages, setMessages] = useState([]);
  const [attached, setAttached] = useState([]);
  const [includeCurrent, setIncludeCurrent] = useState(true);
  // "all": the model may list, search and read every note outside Trash; "attached": only the
  // notes in the chips.
  const [access, setAccess] = useState("all");
  const [pending, setPending] = useState(null);
  const [error, setError] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const requestRef = useRef(null);
  // The answer Stop was pressed for: between rounds no request is running to cancel.
  const stoppedRef = useRef(null);
  const stateRef = useRef(null);
  stateRef.current = { chatId, pastChats, messages, attached, includeCurrent, access, notes, folders, currentNoteId };

  useEffect(() => {
    if (!api?.chatLoad) {
      setLoaded(true);
      return;
    }
    let active = true;
    void api.chatLoad().then((result) => {
      if (active && result?.ok) {
        const [current, ...past] = result.value.chats;
        setChatId(current.id);
        setPastChats(past);
        setMessages(current.messages);
        setAttached(current.attached);
        setIncludeCurrent(current.includeCurrent);
        setAccess(current.access === "attached" ? "attached" : "all");
      }
      if (active) {
        setLoaded(true);
      }
    });
    return () => {
      active = false;
    };
  }, [api]);

  // Saved after each change once the saved chats are in, so loading them does not write them.
  useEffect(() => {
    if (loaded && api?.chatSave) {
      const kept = messages.filter((message) => message.role !== "info");
      const current = { id: chatId, updatedAt: kept.at(-1)?.at ?? 0, messages: kept, attached, includeCurrent, access };
      void api.chatSave({ chats: [current, ...pastChats], currentId: chatId });
    }
  }, [access, api, attached, chatId, includeCurrent, loaded, messages, pastChats]);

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
    const historyTokens = conversationTurns(messages).slice(-20).reduce((sum, message) => sum + estimateTokens(message.content), 0);
    return RULES_TOKENS + noteTokens + historyTokens;
  }, [messages, sendingNotes]);

  // Asks with the conversation as it is (its last message is the person's). With access to all
  // notes, an answer that calls tools gets their results and is asked again, up to
  // CHAT_TOOL_ROUNDS rounds; the last round is asked without tools so it answers. One request
  // ID covers the whole answer, so Stop and New chat reach whichever round is running.
  const ask = useCallback(async (conversation) => {
    const state = stateRef.current;
    const tools = state.access === "all";
    const chosen = resolveChatNotes(state);
    const book = createRefBook(conversationRefs(conversation));
    const redaction = createRedaction();
    const titleOf = (note) => redactSensitive(getNoteDisplayTitle(note), redaction);
    const markdownOf = async (note) => redactSensitive(await noteToMarkdown(note), redaction);
    const described = await Promise.all(chosen.map(async (note) => describeChatNote(note, {
      ref: book.refFor(note.id),
      title: titleOf(note),
      markdown: await markdownOf(note),
      folders: state.folders,
    })));
    // Notes whose full text went: a rewrite may name only these.
    const readable = new Set(described.map((note) => note.ref));
    const history = conversationTurns(conversation).map((message) => ({
      role: message.role,
      content: redactSensitive(message.content, redaction),
    }));
    const requestId = `chat-${newId()}`;
    requestRef.current = requestId;
    setError(null);
    const steps = [];
    let usage = null;
    let raw = "";
    let result = null;
    const show = (patch) => setPending((current) => ({ ...(current ?? {}), ...patch }));
    show({ text: "", steps: [], noteCount: described.length, hidden: describeHidden(redaction) });
    const stoppedResult = { ok: false, error: { code: "ai_cancelled", message: "Stopped" } };
    for (let round = 0; round <= CHAT_TOOL_ROUNDS; round += 1) {
      if (stoppedRef.current === requestId) {
        result = stoppedResult;
        break;
      }
      const request = buildChatRequest({
        notes: described,
        folders: state.folders.map((folder) => folder.name),
        history,
        tools: tools && round < CHAT_TOOL_ROUNDS,
      });
      raw = "";
      let roundUsage = null;
      result = await api.ask({ requestId, ...request }, (event) => {
        if (requestRef.current !== requestId) {
          return;
        }
        if (event.type === "text") {
          raw += event.text;
          show({ text: restoreHidden(raw, redaction) });
        } else if (event.type === "usage") {
          roundUsage = { inputTokens: event.inputTokens, outputTokens: event.outputTokens };
        }
      });
      usage = addUsage(usage, roundUsage);
      if (requestRef.current !== requestId || !result?.ok) {
        break;
      }
      const calls = tools ? parseToolCalls(raw) : [];
      if (calls.length === 0) {
        break;
      }
      // What the model wrote before its calls shows as a step, then each call as it runs.
      const said = restoreHidden(raw.replace(/<tool\b[\s\S]*$/i, ""), redaction).trim();
      if (said) {
        steps.push({ name: "note", label: said, detail: "" });
      }
      const results = [];
      for (const call of calls) {
        const ran = await runChatTool(call, {
          notes: stateRef.current.notes,
          folders: state.folders,
          book,
          titleOf,
          textOf: (note) => redactSensitive(noteToPlainText(note), redaction),
          markdownOf,
        });
        ran.read.forEach((ref) => readable.add(ref));
        steps.push(ran.step);
        results.push(ran.result);
        show({ steps: [...steps], text: "", hidden: describeHidden(redaction) });
      }
      history.push({ role: "assistant", content: raw }, { role: "user", content: results.join("\n\n") });
      raw = "";
    }
    // New chat drops this answer (it clears the request); a Stop keeps what came so far.
    if (requestRef.current !== requestId) {
      return;
    }
    const stopped = result?.error?.code === "ai_cancelled";
    requestRef.current = null;
    setPending(null);
    if (result?.ok || stopped) {
      const content = restoreHidden(raw, redaction);
      if (!content.trim() && steps.length === 0) {
        return;
      }
      setMessages((current) => [...current, {
        id: newId(),
        role: "assistant",
        content,
        at: Date.now(),
        usage,
        refs: { ...conversationRefs(conversation), ...book.refs },
        readable: [...readable],
        steps,
        noteCount: described.length,
        hidden: describeHidden(redaction),
        ...(stopped ? { stopped: true } : {}),
      }]);
    } else {
      setError(result?.error ?? { code: "ai_failed", message: "The AI could not answer." });
    }
  }, [api]);

  // `display`: what the field showed when that is not what is sent (a prompt command's request).
  const send = useCallback((text, { display = null } = {}) => {
    const content = String(text ?? "").trim();
    if (!content || !api || requestRef.current) {
      return false;
    }
    const message = { id: newId(), role: "user", content, at: Date.now(), ...(display ? { display } : {}) };
    const conversation = [...stateRef.current.messages, message];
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
      stoppedRef.current = requestId;
      void api?.cancel(requestId);
    }
  }, [api]);

  // The open chat as the history keeps it, or null when it has nothing worth keeping.
  const currentChat = useCallback(() => {
    const state = stateRef.current;
    const kept = state.messages.filter((message) => message.role !== "info");
    return kept.length > 0
      ? { id: state.chatId, updatedAt: kept.at(-1)?.at ?? Date.now(), messages: kept, attached: state.attached, includeCurrent: state.includeCurrent, access: state.access }
      : null;
  }, []);

  // The open chat goes to the history and an empty one opens, with the same notes attached.
  const newChat = useCallback(() => {
    cancel();
    setPending(null);
    setError(null);
    const current = currentChat();
    if (current) {
      setPastChats((past) => [current, ...past.filter((chat) => chat.id !== current.id)]);
    }
    setChatId(emptyChat().id);
    setMessages([]);
  }, [cancel, currentChat]);

  const openChat = useCallback((id) => {
    const chosen = stateRef.current.pastChats.find((chat) => chat.id === id);
    if (!chosen) {
      return;
    }
    cancel();
    setPending(null);
    setError(null);
    const current = currentChat();
    setPastChats((past) => [...(current ? [current] : []), ...past.filter((chat) => chat.id !== id)]);
    setChatId(chosen.id);
    setMessages(chosen.messages);
    setAttached(chosen.attached ?? []);
    setIncludeCurrent(chosen.includeCurrent !== false);
    setAccess(chosen.access === "attached" ? "attached" : "all");
  }, [cancel, currentChat]);

  const deleteChat = useCallback((id) => {
    setPastChats((past) => past.filter((chat) => chat.id !== id));
  }, []);

  // A card of the panel's own, shown in the conversation and never sent.
  const addInfo = useCallback((kind, data = {}) => {
    setMessages((current) => [...current, { id: newId(), role: "info", kind, data, content: "", at: Date.now() }]);
  }, []);

  // Takes the conversation back to before one of the person's messages, which comes back to the
  // field to edit and send again. Changes already applied stay.
  const rewind = useCallback((messageId) => {
    if (requestRef.current) {
      return null;
    }
    const current = stateRef.current.messages;
    const index = current.findIndex((message) => message.id === messageId);
    if (index === -1) {
      return null;
    }
    setError(null);
    setMessages(current.slice(0, index));
    return current[index].display ?? current[index].content;
  }, []);

  // /compact: the conversation is summed up by the model and the summary stands in for it.
  const compact = useCallback(async () => {
    const turns = stateRef.current.messages.filter((message) => message.role === "user" || message.role === "assistant");
    if (!api || requestRef.current || turns.length < 2) {
      addInfo("notice", { text: "There is not enough in this chat to sum up yet." });
      return;
    }
    const redaction = createRedaction();
    const { system, user } = buildCompactRequest(turns);
    const requestId = `chat-${newId()}`;
    requestRef.current = requestId;
    setPending({ text: "", steps: [{ name: "note", label: "Summing up this chat…", detail: "" }], noteCount: 0, hidden: "" });
    let raw = "";
    let usage = null;
    const result = await api.ask({ requestId, system: redactSensitive(system, redaction), user: redactSensitive(user, redaction) }, (event) => {
      if (event.type === "text") {
        raw += event.text;
      } else if (event.type === "usage") {
        usage = { inputTokens: event.inputTokens, outputTokens: event.outputTokens };
      }
    });
    if (requestRef.current !== requestId) {
      return;
    }
    requestRef.current = null;
    setPending(null);
    if (!result?.ok || !raw.trim()) {
      setError(result?.error ?? { code: "ai_failed", message: "The AI could not sum up this chat." });
      return;
    }
    setMessages([
      {
        id: newId(),
        role: "assistant",
        content: restoreHidden(raw.trim(), redaction),
        at: Date.now(),
        usage,
        refs: conversationRefs(turns),
        summary: { count: turns.length },
      },
    ]);
  }, [addInfo, api]);

  // /save: the conversation as a new note.
  const saveAsNote = useCallback(async () => {
    const turns = stateRef.current.messages.filter((message) => message.role === "user" || message.role === "assistant");
    if (turns.length === 0 || !electronApi?.applyNoteBatch) {
      addInfo("notice", { text: "There is nothing in this chat to save yet." });
      return;
    }
    const title = `AI chat · ${chatTitle(turns)}`;
    await electronApi.applyNoteBatch([{ type: "createNote", blocksJSON: markdownToBlocksJSON(chatTranscript(turns, { title })), folderId: null }]);
    addInfo("notice", { text: `Saved as a new note, “${title}”.` });
  }, [addInfo]);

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
    const chosen = chatChanges(parseChatAnswer(message.content, message.refs ?? {}, message.readable ?? null))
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
  useEffect(() => {
    window.localStorage.setItem(OPEN_KEY, JSON.stringify(isOpen));
  }, [isOpen]);

  // `persist`: false while a drag is under way, so only where it ends is written.
  const setWidth = useCallback((value, { persist = true } = {}) => {
    const next = clampWidth(value);
    setWidthState(next);
    if (persist) {
      window.localStorage.setItem(WIDTH_KEY, JSON.stringify(next));
    }
  }, []);

  return {
    available: Boolean(api),
    enabled: Boolean(aiStatus?.enabled),
    isOpen,
    focusRequest,
    open,
    close,
    width,
    setWidth,
    draft,
    setDraft,
    chatId,
    pastChats,
    openChat,
    deleteChat,
    addInfo,
    rewind,
    compact,
    saveAsNote,
    messages,
    attached,
    includeCurrent,
    setIncludeCurrent,
    access,
    setAccess,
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
