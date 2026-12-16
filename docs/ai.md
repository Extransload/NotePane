# Connect your own AI

NotePane's AI features run on the user's own model. Settings › AI connects it; NotePane runs no
server and has no AI account of its own. The design follows TablePeek's Settings › AI
(`crates/tablepeek-server/src/ai.rs`, `web/src/components/settings/AiSettings.tsx`).

## Off by default

AI is off until **Use AI** is turned on. While off, nothing is sent anywhere and no AI command
shows. Asking while off fails with `ai_off`, and asking without a picked model fails with
`ai_no_model`, before any request leaves the computer.

## Connections

The page groups connections by model family. Each connection is set up on its own row.

| Family | Connection | Kind | What it needs |
|---|---|---|---|
| GPT · OpenAI | ChatGPT | sign-in | **Continue with ChatGPT** opens OpenAI's sign-in in the browser (Sign in with ChatGPT for local apps: PKCE, a client registered for the account on its first sign-in, ID token checked against OpenAI's keys). Requests use the user's ChatGPT plan through the Responses API. |
| Claude · Anthropic | API key | key | A key from the Claude Console. Requests are billed to that account. |
| Gemini · Google | API key | key | A key from Google AI Studio. Free-tier requests may be used by Google to improve its models. |
| On this computer | Ollama, LM Studio | local server | The server running at its address (`http://localhost:11434/v1`, `http://localhost:1234/v1`, or one the user types). It counts as running once its model list answers. Nothing leaves the computer. |

A key is checked before it is saved: NotePane lists the provider's models with it, and a key the
provider refuses is not kept.

The **Model** picker lists the models of every connection that is ready, grouped by connection
("GPT · ChatGPT", "Claude · API key"). Typing filters the list. A model that is not listed can be
used as typed, on any ready connection. The pick is one model on one connection.

**Usage** shows the ChatGPT plan's limits, from the headers of its last answer.

## What is stored where

| File | Holds |
|---|---|
| `userData/local/ai.json` | `enabled`, `model` (`{ provider, model }`), `urls` (a local server's address when it is not the default), and `chatgptUsage` (the windows from the last ChatGPT answer). |
| `userData/local/ai-secrets.json` | The API keys (`key:anthropic`, `key:gemini`) and the ChatGPT sign-in (`chatgpt`). The file is written with mode 0600, and encrypted with Electron `safeStorage` on Windows. It is kept apart from sync's `secrets.json`, because a sync disconnect clears that file. |

Both files belong to this device. Sync never carries them.

## Code

| Part | File |
|---|---|
| The error type the renderer branches on (`code`, `message`, `details`) | `electron/ai/errors.cjs` |
| The connection table, model lists, and one streamed answer in the three wire formats (chat completions, Anthropic Messages, Responses), with server-sent event parsing and provider refusals | `electron/ai/providers.cjs` |
| Sign in with ChatGPT and its tokens, models and usage headers | `electron/ai/chatgpt.cjs` |
| Settings, keys, status, and `ask` over the picked model | `electron/ai/aiService.cjs` |
| IPC `ai:*` and the `ai:status` / `ai:event` messages | `electron/main.cjs`, `electron/preload.cjs` |
| The page, its hook, and its words | `src/ui/aiPreferences.jsx`, `src/hooks/useAiSettings.js`, `src/model/ai.js`, `src/styles/ai.css` |

An answer streams as events. `{ type: "text", text }` is a piece to append, and `{ type: "done" }`
ends it. A failure is an `AiError` with one of these codes: `ai_network`, `ai_provider_error`,
`ai_rate_limited`, `ai_usage_limit`, `ai_signed_out`, `ai_no_key`, `ai_off`, `ai_no_model`,
`ai_cancelled`. `ai:cancel` stops an answer that is on its way.

Over IPC, every piece and then the end (`{ end: { ok } }` or `{ end: { ok: false, error } }`)
arrive as `ai:event` messages tagged with the request ID. The end does not ride on the
`ai:ask` reply, because Electron does not order an invoke's reply after the messages sent before
it, and pieces arriving after the reply were lost.

## Commands

With AI on, the commands are found in four places:

| Where | What it does |
|---|---|
| `Mod+J` in a note | opens the AI box under the line the cursor is on, with the four commands and, in the tabs layout, **Organize notes…** last |
| **Ask AI** at the top of a selection's formatting toolbar | opens the same box, reading the selection |
| the slash menu's AI group (`/ai`) | **Ask AI** opens the box; **Continue writing**, **Summarize note** and **Pull out to-dos** run at once |
| the command palette | "AI: Summarize" and so on, and "AI: Organize notes" |

With AI off (or no model picked), `Mod+J` opens the box with only that message and a **Settings › AI**
button, and the palette has "AI: Set up…". Settings › AI lists these places under **How to use**,
with the user's own shortcut. The box is
`src/ui/AiCommandBox.jsx`, its state is `src/hooks/useAiCommands.js`, the prompts are
`src/model/aiCommands.js`, and where a command reads and writes is `src/editor/aiTarget.js`.

| Command | Reads | The answer goes |
|---|---|---|
| Summarize | the selection, or the whole note | after the selection; for the whole note, at the top (under a leading heading) |
| Polish | the selection, or the line the cursor is on | in place of what it read. Words selected inside one line are rewritten as one plain line |
| Continue writing | the note from its start through the cursor's block | after the cursor's block, or into it when that block is empty |
| Pull out to-dos | the selection, or the whole note | after the cursor's block, as a checklist. "NONE" from the model says there are none |

The answer streams into the box, never into the note. **Insert** (**Replace** for Polish), with
`Mod+Enter` or `Enter`, puts it in, in one undo step, and lights the new blocks for a moment.
**Try again** asks again with what the command first read. **Stop** keeps what came so far.
**Discard** or `Esc` leaves the note as it was. Polish shows the original with removed words struck
through above the new text with added words marked.

A command remembers what it read by block id (and, for words inside one line, by position and
text). When that text is gone or changed by the time of Insert, the box says so instead of
writing in the wrong place. The note's text is cut to 24,000 characters (for Continue, its last
24,000).

## Organize notes

With AI on, the command palette's **AI: Organize notes** (tabs layout) opens a dialog that goes
through four steps. The dialog is `src/ui/OrganizeNotesDialog.jsx` and its steps are
`src/hooks/useOrganizeNotes.js`. The prompts, the reading of the plan and the operations are
`src/model/aiOrganize.js`. The batch is applied in main by `electron/noteBatch.cjs` over IPC
`notes:apply-batch`.

1. **What is sent.** Before anything leaves the computer, the dialog shows how many notes, notes
   in Trash and folders there are, and what goes to the model: for each note its title, folder,
   tags, last edit date, length and first 280 characters, under a short id (`n1`, `n2`, …) instead
   of the note's own id. The dialog also says how many characters that comes to.
2. **Suggestions.** The model answers with one JSON object listing new or existing folders to
   gather notes in, tags to add (at most 3 a note), notes to combine, notes to move to Trash, and
   notes to take out of Trash. Ids that name no note, a note in the wrong place for the kind, and
   changes that change nothing are dropped. A note gets at most one suggestion that moves it: Trash
   first, then a combine, then a folder. Notes it wants combined are then sent in full, one group
   at a time, and the combined note it writes can be previewed. A group that fails is left out.
3. **Review.** Every suggestion has a checkbox and the model's reason. All are checked at first.
4. **Apply and Undo.** The suggestions the user kept become one batch:
   - folders are created and named by reference;
   - a combined note becomes a new note where the first of its notes was, and those notes go to
     Trash.

   Applying the batch returns its undo. **Undo all** applies that undo and puts every note and
   folder back. A note the batch created is the only thing the undo deletes for good.

Nothing is ever deleted for good by a suggestion. Emptying Trash stays in Settings › Trash. If
the window's open note goes to Trash, the window moves on to the first note left, as it does when
a tab is moved to Trash.
