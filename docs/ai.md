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

**Reasoning effort**, under the Model picker, sets how long the model thinks before it answers.
It is kept per connection and shown only for a connection that offers it; every AI request (the
⌘J AI box, Organize notes, AI chat) uses it.

| Connection | Choices (default) | What is sent |
|---|---|---|
| ChatGPT | Low, **Medium**, High | Responses `reasoning: { effort }`. |
| Claude · API key | **Off**, Low, Medium, High | Off sends no thinking. Otherwise `thinking: { type: "enabled", budget_tokens }` with 2048, 8192 or 24576 tokens, and `max_tokens` raised by the budget. Only the answer's text is shown; the thinking is not. |
| Gemini · API key | **Low**, Medium, High | `reasoning_effort`, only to models that think (2.5 and later). |
| Ollama, LM Studio | none | Nothing. |

**Usage** shows the ChatGPT plan's limits, from the headers of its last answer.

## What is stored where

| File | Holds |
|---|---|
| `userData/local/ai.json` | `enabled`, `model` (`{ provider, model }`), `urls` (a local server's address when it is not the default), `effort` (the reasoning effort picked per connection, `{ provider: value }`; a connection without an entry uses its default), `chatgptUsage` (the windows from the last ChatGPT answer), and `tokens` (this month's and last month's token totals by `provider/model`: `inputTokens`, `outputTokens`, `requests`). |
| `userData/local/ai-chat.json` | The AI chat's history: the open chat and up to 29 earlier ones, each with its messages, chips, whether the open note is sent and its access (see "AI chat"). |
| `userData/local/ai-secrets.json` | The API keys (`key:anthropic`, `key:gemini`) and the ChatGPT sign-in (`chatgpt`). The file is written with mode 0600, and encrypted with Electron `safeStorage` on Windows. It is kept apart from sync's `secrets.json`, because a sync disconnect clears that file. |

These files belong to this device. Sync never carries them.

## Code

| Part | File |
|---|---|
| The error type the renderer branches on (`code`, `message`, `details`) | `electron/ai/errors.cjs` |
| The connection table, model lists, and one streamed answer in the three wire formats (chat completions, Anthropic Messages, Responses), with server-sent event parsing and provider refusals | `electron/ai/providers.cjs` |
| Sign in with ChatGPT and its tokens, models and usage headers | `electron/ai/chatgpt.cjs` |
| Settings, keys, status, and `ask` over the picked model | `electron/ai/aiService.cjs` |
| IPC `ai:*` and the `ai:status` / `ai:event` messages | `electron/main.cjs`, `electron/preload.cjs` |
| The page, its hook, and its words | `src/ui/aiPreferences.jsx`, `src/hooks/useAiSettings.js`, `src/model/ai.js`, `src/styles/ai.css` |

An answer streams as events. `{ type: "text", text }` is a piece to append,
`{ type: "usage", inputTokens, outputTokens }` is the tokens it took (once, before the end, when
the provider reports them), and `{ type: "done" }` ends it. A failure is an `AiError` with one of these codes: `ai_network`, `ai_provider_error`,
`ai_rate_limited`, `ai_usage_limit`, `ai_signed_out`, `ai_no_key`, `ai_off`, `ai_no_model`,
`ai_cancelled`. `ai:cancel` stops an answer that is on its way.

## Sensitive information

Before any text leaves the computer, `src/model/aiRedact.js` replaces sensitive values with
markers (`[[hidden-1]]`, …): values labeled as passwords (`password:`, `비밀번호:`, `pw=` …),
API keys and tokens (`sk-…`, GitHub, Slack, AWS, Google and Stripe keys, JWTs, `Bearer …`, and
values labeled `api key:`, `token:`, `secret:`), private key blocks, Korean resident registration
numbers, card numbers that pass the Luhn check, and labeled bank account numbers. A label stays and
only its value is hidden. Names, e-mail addresses and phone numbers are not held back. Every prompt
tells the model to keep the markers where they belong and not to guess them. The originals stay in
memory on this computer; the AI box and Organize notes' combine step put them back into the answer
before it is shown or goes into a note. The box says what it held back ("Not sent to the model:
1 password"), and Organize notes says so before sending and with its suggestions. The same value
gets the same marker in every text of one request or one Organize run. Screening matches the
labels above only: a `.env` line such as `DB_PASSWORD=…` is not caught, which is what keeping a
note away from AI (below) is for.

## Notes kept away from AI

A note can be kept away from AI from its tab menu (**Keep away from AI**) or the command palette
(**AI: Keep this note away from AI**), whether AI is on or off. The note then carries
`aiExcluded: true` in its file (written only while on, so turning it off leaves the file as it
was), which syncs to other devices like its tags, and its tab shows a closed eye. No AI feature
reads it:

- AI chat sends, lists, searches, reads and changes only notes that pass `isAiReadable`
  (`src/model/aiChat.js`): not in Trash, not a version note, not kept away. Its @ list and folder
  counts leave it out, and the field shows the open note as "kept from AI" instead of attaching it.
- The AI box (Mod+J, the slash menu, the toolbar's Ask AI, the palette's AI commands) says the
  note is kept away and sends nothing; a box still open closes when the note is kept away.
- Organize notes leaves it out of the notes and Trash it reads.

Store: `setNoteAiExcluded` (`electron/store.cjs`), IPC `notes:set-ai-excluded`.

A whole folder can be kept away from its menu (**Keep folder away from AI**). The folder file
carries `aiExcluded: true` (written only while on, synced with the folder), its header shows the
closed eye, and every note in it, trashed ones included, counts as kept away:
`withFolderAiExclusion` (`src/model/aiChat.js`) gives AI features copies of those notes marked
`aiExcluded`, so the rules above apply to them without changing the notes, and AI features get
the folder list without the folder. Its menu offers neither AI chat nor Organize notes while it is
on. Store: `updateFolder({ id, aiExcluded })`, IPC `folders:update`.

## Tokens

Each provider's own count is read from its stream: the Responses API's `response.completed`
usage, Anthropic's `message_start` and `message_delta` usage (cached input counted as input), and,
for chat completions (Gemini, Ollama, LM Studio), the last chunk's `usage`, asked for with
`stream_options.include_usage`. A provider that reports nothing leaves the count out. The AI box
shows an answer's count next to Discard ("1,204 in · 312 out tokens", or "Tokens not reported"),
Organize notes shows the sum of its requests, and Settings › AI › **Tokens used** shows this month's
and last month's totals by model. The totals are counted on this device; the provider's own page
is the bill.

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
| the command palette | "AI: Ask…", "AI: Summarize" and so on, and "AI: Organize notes" |

The box's menu starts with a request field. With something typed, Enter asks it (`ask`) over the
selection, or the whole note; with the field empty, the digits and Enter pick a command. The
answer to a request goes after what it read with **Insert**, or in place of the selection with
**Replace**.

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

With AI on, the command palette's **AI: Organize notes** (tabs layout), the AI box's last entry, or
a folder's right-click **Organize with AI…** opens a dialog that goes through four steps. It works
on every note and Trash, or on one folder's notes (Trash left out), picked at the top; the folder's
menu starts it there. An optional request in the user's words goes to the model with the notes and
comes before the default limits (for example, combining a folder's dated meeting notes into one).
The combine step gets it too, with each note's last edit date, and keeps separate entries as
sections, oldest first, unless the request says otherwise. The dialog is `src/ui/OrganizeNotesDialog.jsx` and its steps are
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

## AI chat

With AI on, **Mod+L** (Settings › Keyboard › AI chat), the palette's **AI: Chat about notes**, or a
folder's right-click **Chat with AI about this folder** opens a panel at the right of the tabs
window. Mod+L or Esc in the panel goes back to the note; Mod+L there, or its close button, closes
it. The panel is `src/ui/AiChatPanel.jsx`. Its state is `src/hooks/useAiChat.js`, which lives in
`App` so a conversation goes on while the user switches notes. The request, the reading of the
answer and the operations are `src/model/aiChat.js`.

- **The panel.** The head holds the model button: it shows the picked model and its reasoning
  effort, and opens a menu that lists every ready connection's models (typed to filter, arrows and
  Enter to pick, a name not listed taken as typed) and the effort the connection offers. Both are
  Settings › AI's settings, so the AI box follows them. While a ChatGPT model is picked, a row
  under the head shows what is left of each plan limit (5-hour, weekly) and when it resets, from
  the headers of the last ChatGPT answer (`status.chatgptUsage`, brought up to date after every
  answer). API keys have no such row: the providers do not tell a key its balance. The left edge
  drags to resize the panel (300–720 px; double-click for 380, arrow keys when focused); the width
  and whether the panel is open are remembered in the window's local storage. The panel takes the
  sidebar's surface from
  Settings › Window (material, opacity, blur, border; `src/styles/look.css`), so a background
  shows through it as through the sidebar.
- **What is sent.** Chips in the field card show the notes each message sends in full: the open
  note (removable), and the notes and folders added with `@` in the field or the @ button. A
  folder stands for its notes outside Trash. They go as Markdown, as they are at that moment,
  under short ids (`n1`, `n2`, …) that stay the same for a note through the conversation, with the
  folder names and the last 20 messages. Sensitive text is held back as in the AI box, in tool
  results too. The field gives a rough token estimate before sending; each answer shows the
  tokens the provider reported over all its rounds and how many notes were attached.
- **Pictures and files.** A picture or an attached file in a note the chat sends (attached, or
  read with `read_notes`) becomes a marker in the note text (`[image 1: caption]`,
  `[file 2: name]`), and the thing itself goes with the user turn after it, led by a line naming
  its number and note: a picture as an image part (`{ type: "image", mediaType, data }`), a PDF as
  a file part (`{ type: "file", mediaType, data, name }`), and a text, HTML, data or code file as
  its text (an HTML file as what it shows, without scripts and styles; a Word, Excel or PowerPoint
  file as its paragraphs, sheets or slides, read from its ZIP parts in `src/editor/officeText.js`;
  cut at 100,000 characters). `electron/ai/providers.cjs` writes each part in its wire's own shape (Anthropic
  `image`/`document`, Responses `input_image`/`input_file`, chat completions
  `image_url`/`file`). Pictures the person pastes, drops or picks with the picture button go with
  that message alone, labelled "Pasted picture". A picture is scaled to 1568 px on its longer side
  and sent as JPEG (PNG when it has see-through parts); PDFs over 20 MB are not sent
  (`src/editor/aiImages.js`). NotePane's own files and `data:` pictures are read in the window; a
  picture on the web is fetched by the main process (IPC `ai:fetch-file`, at most 25 MB). Each
  picture and file is read once per chat and kept in memory for its later messages, so a web
  picture is fetched from its site once, not with every message; one that could not be read is
  tried again with the next message. Video, sound and other files that are not text, Office
  files or PDFs are marked as not read, with the reason. One answer sends at most
  50 pictures and files; the rest are marked as not sent. A file's text is screened for sensitive
  information like the notes; text inside a picture or PDF cannot be, and each answer says how
  many pictures and PDFs went unscreened. `/images off` stops sending a chat's note pictures and files (kept with the chat).
  The chat file keeps a pasted picture's small preview, never the picture.
- **Looking through notes.** With access set to **All notes** (the default, the button under the
  field), the model may call tools before it answers, as text blocks it writes and stops after:
  `list_notes` (every note's id, title, folder, tags, last edit and length, or one folder's),
  `search_notes` (notes with every word of a query, with a snippet) and `read_notes` (the full
  text of notes by id, up to 20,000 characters a note and 60,000 a round). Notes in Trash are out
  of reach. The results go back as the next message and the model is asked again, up to six
  rounds; the last is asked without tools. Each round is a request of its own to the provider.
  What it did shows above the answer as steps (open while it works, folded after). **Attached
  only** offers no tools, and the model sees the chips' notes alone. The choice is kept with the
  conversation.
- **Changes.** The model may end an answer with blocks that rewrite a note (`<rewrite note>`),
  write a new note (`<new-note folder>`), move a note to a folder (`<move note folder>`), or move
  it to Trash (`<trash note>`). A block that names a note the answer never got an id for is
  dropped, and so is a rewrite of a note whose full text it did not get (attached, or read whole).
  The blocks show as cards with a checkbox each; Compare shows a rewrite against the note line by
  line, and Preview shows a new note. **Apply** (Mod+Enter for the newest answer) makes the
  checked cards in one batch through `electron/noteBatch.cjs` (`rewrite` saves the note's content
  as an editor save does, so an open editor takes it as a change), and **Undo all** applies the
  undo the batch returned. A folder a card names that does not exist is made. Nothing changes
  before Apply.
- **Slash commands.** A message that starts with `/` is a command; typing `/` lists them, the
  list narrows as the word is typed, ↑↓ and Enter run one (Tab, or a command that needs words
  after it, fills it in). The commands are `CHAT_COMMANDS` in `src/model/aiChat.js`. Some run in
  the panel and send nothing: `/help`, `/new` (`/clear`), `/history`, `/usage` (`/cost`: this
  chat's tokens, this month's by model, and the ChatGPT plan's limits left), `/context` (what the next
  message sends), `/model`, `/effort`, `/access`, `/images`, `/add`, `/retry`, `/compact` (the model sums up
  the chat and the summary stands in for its messages), `/insert`, `/save` (the chat as a new
  note), `/copy` (`/export`, as Markdown) and `/settings`. Their output is a card in the
  conversation that is never sent and never kept. The others send a request written for them,
  shown in the bubble as typed: `/summarize`, `/todos`, `/find`, `/ask`, `/organize`, `/template`
  (rewrite notes in the open note's format), `/merge`, `/translate` and `/polish`.
- **More in the conversation.** A sent message's pencil takes the conversation back to before it
  and puts it in the field to edit and send again (changes already applied stay). An answer's
  **Insert** puts its words into the note under the block the cursor was last in, in one undo
  step. ↑ and ↓ in an empty field bring back earlier messages. Code blocks have a copy button.
- **Stored.** The chat history is kept in `userData/local/ai-chat.json` on this device only: the
  open chat and up to 29 earlier ones (empty ones are not kept), each with its last 200 messages,
  chips and access; sync never carries it. **New chat** moves the open chat into the history, the
  history button (or `/history`) opens an earlier one, and its trash button deletes it. With the
  history empty and the open chat empty, the file is removed.

The AI box (Mod+J) still reads only the open note; its typed request tells the model so, and to
point to AI chat when asked about other notes.
