import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { electronApi } from "../constants.js";
import { markdownToBlocksJSON, noteToMarkdown } from "../editor/noteConversion.js";
import {
  buildMergePrompt,
  buildOrganizeInput,
  buildOrganizePrompt,
  parseOrganizePlan,
  suggestionsToOps,
} from "../model/aiOrganize.js";
import { isAiReadable } from "../model/aiChat.js";
import { cleanAiAnswer } from "../model/aiCommands.js";
import { createRedaction, describeHidden, redactSensitive, restoreHidden } from "../model/aiRedact.js";
import { getNoteDisplayTitle } from "../model/notes.js";
import { noteToPlainText } from "../model/search.js";

// One whole answer from the picked model (the box streams; this waits for the end), with the
// tokens the provider reported for it (`usage`, or null).
async function askWhole(api, requestRef, { system, user }) {
  const requestId = `organize-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  requestRef.current = requestId;
  let raw = "";
  let usage = null;
  const result = await api.ask({ requestId, system, user }, (event) => {
    if (event.type === "text") {
      raw += event.text;
    } else if (event.type === "usage") {
      usage = { inputTokens: event.inputTokens, outputTokens: event.outputTokens };
    }
  });
  const current = requestRef.current === requestId;
  if (current) {
    requestRef.current = null;
  }
  return { ...result, text: raw, usage, current };
}

// Token counts of several answers added up; a count no answer reported stays null.
function addUsage(total, usage) {
  if (!usage) {
    return total;
  }
  const add = (a, b) => (a == null && b == null ? null : (a ?? 0) + (b ?? 0));
  return {
    inputTokens: add(total?.inputTokens ?? null, usage.inputTokens),
    outputTokens: add(total?.outputTokens ?? null, usage.outputTokens),
  };
}

/**
 * Organize notes (docs/ai.md, "Organize notes"): the steps of the dialog, from what will be sent
 * to the result. `phase`: "intro" (what goes to the model, before anything does), "reading" (the
 * model reads every note), "merging" (notes it wants combined, sent in full one group at a time),
 * "review" (the suggestions, each checked to keep or not), "done" (applied, with Undo), "undone",
 * or "error". Nothing changes in the notes before Apply, and Undo puts back everything Apply did.
 *
 * `folderId` (null for every note) limits it to one folder's notes, leaving Trash out; `request`
 * is what the user asks for in their own words. `usage` adds up the tokens of every answer.
 */
export function useOrganizeNotes({ notes, trashedNotes, folders, initialFolderId = null }) {
  const api = electronApi?.ai ?? null;
  const [phase, setPhase] = useState("intro");
  const [suggestions, setSuggestions] = useState([]);
  const [checked, setChecked] = useState(() => new Set());
  const [merged, setMerged] = useState({});
  const [progress, setProgress] = useState("");
  const [error, setError] = useState(null);
  const [applied, setApplied] = useState(null);
  const [usage, setUsage] = useState(null);
  const [folderId, setFolderId] = useState(
    () => (folders.some((folder) => folder.id === initialFolderId) ? initialFolderId : null),
  );
  const [request, setRequest] = useState("");
  const requestRef = useRef(null);
  // The lists as the dialog opened, so suggestions keep naming the notes they were made for.
  const opened = useRef(null);
  opened.current ??= {
    notes: notes.filter(isAiReadable),
    trash: trashedNotes.filter((note) => !note.aiExcluded),
    folders,
  };
  // What is organized: every note and Trash, or one folder's notes.
  const scoped = useMemo(() => (folderId
    ? { ...opened.current, notes: opened.current.notes.filter((note) => note.folderId === folderId), trash: [] }
    : opened.current), [folderId]);
  const folderName = folderId ? opened.current.folders.find((folder) => folder.id === folderId)?.name ?? null : null;

  // Sensitive text in titles and notes is held back as markers; `input.redaction` keeps the
  // originals here, and the combine step adds what it holds back to the same map.
  const input = useMemo(() => {
    const redaction = createRedaction();
    return {
      ...buildOrganizeInput({
        ...scoped,
        titleOf: (note) => redactSensitive(getNoteDisplayTitle(note), redaction),
        textOf: (note) => redactSensitive(noteToPlainText(note), redaction),
      }),
      redaction,
    };
  }, [scoped]);

  const cancel = useCallback(() => {
    const requestId = requestRef.current;
    requestRef.current = null;
    if (requestId) {
      void api?.cancel(requestId);
    }
  }, [api]);
  useEffect(() => cancel, [cancel]);

  const start = useCallback(async () => {
    setError(null);
    setPhase("reading");
    setProgress(`Reading ${input.noteCount + input.trashCount} notes…`);
    let total = null;
    const asked = redactSensitive(request, input.redaction);
    const answer = await askWhole(api, requestRef, buildOrganizePrompt(input.text, { request: asked, folderName }));
    if (!answer.current) {
      return;
    }
    total = addUsage(total, answer.usage);
    setUsage(total);
    if (!answer.ok) {
      setError(answer.error);
      setPhase("error");
      return;
    }
    const plan = parseOrganizePlan(answer.text, { ids: input.ids, ...scoped });
    if (!plan) {
      setError({ code: "ai_unreadable", message: "The answer could not be read as suggestions. Try again." });
      setPhase("error");
      return;
    }
    // Notes it wants combined go in full, one group at a time; a group that fails is left out.
    const combined = {};
    const merges = plan.filter((suggestion) => suggestion.kind === "merge");
    for (const [index, suggestion] of merges.entries()) {
      setPhase("merging");
      setProgress(`Combining notes (${index + 1} of ${merges.length})…`);
      const byId = new Map(scoped.notes.map((note) => [note.id, note]));
      const sources = await Promise.all(suggestion.noteIds.map(async (noteId) => ({
        title: redactSensitive(getNoteDisplayTitle(byId.get(noteId)), input.redaction),
        edited: Number.isFinite(byId.get(noteId).updatedAt) ? new Date(byId.get(noteId).updatedAt).toISOString().slice(0, 10) : "",
        markdown: redactSensitive(await noteToMarkdown(byId.get(noteId)), input.redaction),
      })));
      const result = await askWhole(api, requestRef, buildMergePrompt(sources, { request: asked }));
      if (!result.current) {
        return;
      }
      total = addUsage(total, result.usage);
      setUsage(total);
      const markdown = result.ok ? restoreHidden(cleanAiAnswer(result.text), input.redaction) : "";
      if (markdown) {
        combined[suggestion.key] = { markdown, blocksJSON: markdownToBlocksJSON(markdown) };
      }
    }
    const kept = plan.filter((suggestion) => suggestion.kind !== "merge" || combined[suggestion.key]);
    setMerged(combined);
    setSuggestions(kept);
    setChecked(new Set(kept.map((suggestion) => suggestion.key)));
    setPhase("review");
  }, [api, folderName, input, request, scoped]);

  const toggle = useCallback((key) => {
    setChecked((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  const apply = useCallback(async () => {
    const chosen = suggestions.filter((suggestion) => checked.has(suggestion.key));
    const ops = suggestionsToOps(chosen, {
      notes: scoped.notes,
      merged: Object.fromEntries(Object.entries(merged).map(([key, value]) => [key, value.blocksJSON])),
    });
    setPhase("applying");
    const result = await electronApi.applyNoteBatch(ops);
    setApplied({ count: chosen.length, undo: result?.undo ?? [] });
    setPhase("done");
  }, [checked, merged, scoped, suggestions]);

  const undo = useCallback(async () => {
    if (!applied) {
      return;
    }
    setPhase("applying");
    await electronApi.applyNoteBatch(applied.undo);
    setPhase("undone");
  }, [applied]);

  return {
    phase,
    input,
    suggestions,
    checked,
    merged,
    progress,
    error,
    applied,
    usage,
    // What was held back from the model so far ("2 passwords"), or "".
    hidden: describeHidden(input.redaction),
    folderId,
    setFolderId,
    request,
    setRequest,
    notes: opened.current,
    start,
    stop: () => {
      cancel();
      setPhase("intro");
    },
    toggle,
    apply,
    undo,
  };
}
