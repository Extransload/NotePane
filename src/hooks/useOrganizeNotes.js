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
import { cleanAiAnswer } from "../model/aiCommands.js";
import { getNoteDisplayTitle } from "../model/notes.js";
import { noteToPlainText } from "../model/search.js";

// One whole answer from the picked model (the box streams; this waits for the end).
async function askWhole(api, requestRef, { system, user }) {
  const requestId = `organize-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  requestRef.current = requestId;
  let raw = "";
  const result = await api.ask({ requestId, system, user }, (event) => {
    if (event.type === "text") {
      raw += event.text;
    } else if (event.type === "answer") {
      raw = event.text;
    }
  });
  const current = requestRef.current === requestId;
  if (current) {
    requestRef.current = null;
  }
  return { ...result, text: raw, current };
}

/**
 * Organize notes (docs/ai.md, "Organize notes"): the steps of the dialog, from what will be sent
 * to the result. `phase`: "intro" (what goes to the model, before anything does), "reading" (the
 * model reads every note), "merging" (notes it wants combined, sent in full one group at a time),
 * "review" (the suggestions, each checked to keep or not), "done" (applied, with Undo), "undone",
 * or "error". Nothing changes in the notes before Apply, and Undo puts back everything Apply did.
 */
export function useOrganizeNotes({ notes, trashedNotes, folders }) {
  const api = electronApi?.ai ?? null;
  const [phase, setPhase] = useState("intro");
  const [suggestions, setSuggestions] = useState([]);
  const [checked, setChecked] = useState(() => new Set());
  const [merged, setMerged] = useState({});
  const [progress, setProgress] = useState("");
  const [error, setError] = useState(null);
  const [applied, setApplied] = useState(null);
  const requestRef = useRef(null);
  // The lists as the dialog opened, so suggestions keep naming the notes they were made for.
  const snapshot = useRef(null);
  snapshot.current ??= {
    notes: notes.filter((note) => !note.trashedAt && !note.versionOf),
    trash: trashedNotes,
    folders,
  };

  const input = useMemo(() => buildOrganizeInput({
    ...snapshot.current,
    titleOf: getNoteDisplayTitle,
    textOf: noteToPlainText,
  }), []);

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
    const answer = await askWhole(api, requestRef, buildOrganizePrompt(input.text));
    if (!answer.current) {
      return;
    }
    if (!answer.ok) {
      setError(answer.error);
      setPhase("error");
      return;
    }
    const plan = parseOrganizePlan(answer.text, { ids: input.ids, ...snapshot.current });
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
      const byId = new Map(snapshot.current.notes.map((note) => [note.id, note]));
      const sources = await Promise.all(suggestion.noteIds.map(async (noteId) => ({
        title: getNoteDisplayTitle(byId.get(noteId)),
        markdown: await noteToMarkdown(byId.get(noteId)),
      })));
      const result = await askWhole(api, requestRef, buildMergePrompt(sources));
      if (!result.current) {
        return;
      }
      const markdown = result.ok ? cleanAiAnswer(result.text) : "";
      if (markdown) {
        combined[suggestion.key] = { markdown, blocksJSON: markdownToBlocksJSON(markdown) };
      }
    }
    const kept = plan.filter((suggestion) => suggestion.kind !== "merge" || combined[suggestion.key]);
    setMerged(combined);
    setSuggestions(kept);
    setChecked(new Set(kept.map((suggestion) => suggestion.key)));
    setPhase("review");
  }, [api, input]);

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
      notes: snapshot.current.notes,
      merged: Object.fromEntries(Object.entries(merged).map(([key, value]) => [key, value.blocksJSON])),
    });
    setPhase("applying");
    const result = await electronApi.applyNoteBatch(ops);
    setApplied({ count: chosen.length, undo: result?.undo ?? [] });
    setPhase("done");
  }, [checked, merged, suggestions]);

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
    notes: snapshot.current,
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
