# Architecture

## Stack

- Electron for desktop windows
- React for the renderer
- BlockNote for the editor
- Vite for renderer build
- Local JSON files for persistence: one per note and per folder, device settings apart

## Runtime split

| Layer | Responsibility |
| --- | --- |
| `electron/main.cjs` | app lifecycle, tab/sticky window orchestration, native menu, note/session create/activate/delete IPC, export/download IPC; makes the sync engine right after the store (`startSync`), its `sync:*` IPC and `sync:status` broadcast, notes from other devices as `notes:changed` with `reason: "sync"` (no window opens for them), the purge and folder-delete intents, the additive backup import while sync is on, and the last sync round on quit (`flushSyncBeforeQuit`, at most 5 s) |
| `electron/store.cjs` | local JSON persistence behind the `StickyStore` API: the whole workspace in memory, each operation writing only the files it changed (see Storage layout); for sync also the working-copy access the engine needs (`applySyncedNote`, `setNoteSyncBase`, `removeSyncedNote`, `renameNote`, "Before sync" versions, `importBackupAdditively`) and the editor-save merge `saveEditorContent` (5.3: a save whose `baseBodyHash` is not the stored body's is merged three ways, else the stored body becomes a version note) |
| `electron/assetStore.cjs` | content-addressed media files under `userData/assets`, served as `notepane-asset://local/<sha256>.<ext>` |
| `electron/assetPreviews.cjs` | what `notepane-asset://` sends for a picture wider than the editor shows (2400 device px): a copy that wide, made once under `assets/previews` and deleted with its asset, so a large photo does not fill the renderer and GPU; `?original` (`originalImageUrl`, used by cropping) and the Look's background pictures get the file itself |
| `electron/sync/merge.cjs`, `electron/sync/noteFile.cjs` | device sync's merge engine (design: `docs/superpowers/specs/2026-12-02-remote-sync-design.md` 5.1, 5.2): version vectors, heads, this device's plan for a note, who merges, the block-level three-way merge with its checks (a failed merge leaves the later version as a version note), and a note version's hash; block IDs from a note ID and position (`assignBlockIds`, twin `src/model/blockIds.js`). Pure functions, tested by `tests/unit/syncMerge.test.cjs`; used by the sync engine, the editor-save merge and the merge of an older version's edits to `notes.json` |
| `electron/sync/workspace.cjs`, `electron/sync/orderKey.cjs` | the storage layout device sync needs (design 3장, 4장 1단계, 8.2): file names, note and folder files with their `hash`/`vv`/`writtenBy`, replacing a directory in one rename, the `notes.json` copy for older versions and the merge of what an older version changed in it (`mergeOlderAppEdits`); order keys (`keyBetween`, `rekeyInOrder`), so moving one note or folder rewrites only it; tested by `tests/unit/syncWorkspace.test.cjs` |
| `electron/sync/vault.cjs` | device sync's Drive encryption (design 3.4): the keyring (current key plus old keys kept after a rotation), the 24-character recovery code and its normalization, `vault.bin` (format 2 by default: the keyring sealed under HKDF(vaultId), opened by whoever can read the Drive app folder; format 1 with extra protection: under HKDF(code, salt = vaultId)), the AES-256-GCM file format with the keyId in its header and kind + ID authenticated, the inner-ID and asset sha256 checks, asset names (`assetFileName`), key rotation (`rewrapVault`, `dropOldKeys`). Node `crypto` only; tested by `tests/unit/syncVault.test.cjs` |
| `electron/sync/drive.cjs` | every Google Drive call device sync makes (design 3.3, 10장), one async interface twice: `createGoogleDrive` (Drive v3 REST over fetch in `appDataFolder`; retries with backoff on 429/5xx/rate limits/network, one forced token refresh on 401, multipart upload up to 5 MB and resumable chunks above, MD5 check of every upload, a create retried with its pre-generated ID returns the file the first try made) and `createFakeDrive` (a local folder several devices share, server times from an injectable clock, faults: late listing, failing calls, lost responses, invalid change token, corrupted upload, full Drive, expired sign-in); typed errors (`DriveAuthError`, `DriveQuotaError`, `InvalidPageTokenError`, …); tested by `tests/unit/syncDrive.test.cjs` |
| `electron/sync/googleAuth.cjs`, `electron/sync/config.cjs` | Google sign-in for sync (design 3.3): loopback flow on `127.0.0.1` with PKCE and `state`, 5-minute timeout and Cancel, `drive.appdata` scope only, token refresh, account pinning (another account is refused: "Sign in as …"); `createSecretsStore` for `local/secrets.json` (mode 0600 through `writeFileAtomic`'s `mode`, Electron `safeStorage` on Windows). `config.cjs` is the one place for the Google client ID and secret, read from the git-ignored `electron/sync/googleClient.json` that a release build writes from repository secrets (`scripts/write-google-client.mjs`, `docs/release.md`); without it sync is not available in this build (`isSyncAvailable`). In a test run (`BLOCKNOTE_STICKY_QUIET=1`) `NOTEPANE_TEST_FAKE_DRIVE` names a folder that `main.cjs` uses as Drive with a sign-in that needs no browser, so two app instances sync in `tests/e2e/electron.spec.mjs`. Tested by `tests/unit/syncAuth.test.cjs` |
| `electron/sync/syncEngine.cjs`, `electron/sync/syncLocal.cjs` | the sync engine (design 3장, 4장 2단계, 5.1, 5.4, 5.5, 6, 7, 9장, 11): connect (first device makes `vault.bin` and checks again before showing the code; others join with the code, a safety copy and a new device ID), the round (change list or full listing, `vault.bin` first, control files, intents, folders then notes by `planNote`/`mergeHeads`, deletions with the mass-delete pause, assets, the device file, key rotation, clean-up), status and labels (9장), choosing versions, recently deleted, removing devices, deleting Drive data, restoring a missing vault. `syncLocal.cjs` owns `local/sync-state.json`, `intents.json`, `sync-base/`, `recently-deleted/` and the one-time prompt flag. Tested with two or three devices on one fake Drive by `tests/unit/syncEngine*.test.cjs` (`syncEngineHarness.cjs`) |
| `electron/ai/aiService.cjs`, `electron/ai/providers.cjs`, `electron/ai/chatgpt.cjs`, `electron/ai/errors.cjs` | Connect your own AI (`docs/ai.md`): `local/ai.json` and `local/ai-secrets.json`, the connections by family (ChatGPT sign-in, Claude and Gemini API keys, Ollama and LM Studio), keys checked before they are saved, model lists, one streamed answer in the chat-completions, Anthropic Messages or Responses format, plan usage; IPC `ai:*` in `electron/main.cjs`; tested by `tests/unit/aiProviders.test.cjs`, `aiService.test.cjs`, `aiChatgpt.test.cjs` |
| `electron/noteBatch.cjs` | Organize notes' and AI chat's batch (`docs/ai.md`): create folders by reference, move, tag, move to Trash, take out of Trash, create a note, rewrite a note's content, each through the store call its own IPC uses, and the undo batch it returns (which alone may delete for good, and only a note the batch created); IPC `notes:apply-batch` in `electron/main.cjs` moves the window off a note it sent to Trash and broadcasts once; tested by `tests/unit/noteBatch.test.cjs` |
| `electron/assetOpen.cjs` | Open from the media menu: a web address goes to the browser, anything else opens as a copy named after its block in the temp folder, limited to media files so a note cannot launch a program (`assets:open`; `assets:reveal` shows a linked local file in Finder) |
| `electron/bookmarkMetadata.cjs` | the `bookmarks:fetch-metadata` IPC behind a bookmark card: reads a public http(s) page's title, description, site name and preview image, refusing other schemes and loopback, private and link-local addresses (redirects included), within 5 s and 1 MB |
| `electron/preload.cjs` | safe renderer bridge; device sync's calls and `sync:status` under `window.blocknoteSticky.sync` |
| `electron/appUpdates.cjs` | update checks for a packaged app against GitHub Releases: install on quit (Windows, a Developer ID Mac build), or hand each newer release to the Mac self-updater; `checkNow()` behind Settings > General's `app:check-for-updates` IPC, and `compareVersions` |
| `electron/macSelfUpdate.cjs` | the ad-hoc signed Mac build updating itself as TablePeek does: offer a newer release (`available`) and download it on `downloadOffered()`, or at once when `editorPreferences.autoDownloadUpdates` is on; the download reports `downloading` with `downloaded` and `total` bytes every 120 ms, then `verifying`; check its SHA-512 and version, and on "Restart to update" swap the bundle in with a detached script after the app quits; IPC `app-update:get-state`, `app-update:download`, `app-update:install`, `app-update:open-release` and the `app-update:state` broadcast in `electron/main.cjs`, which also asks in a dialog in the sticky layout |
| `electron-builder.config.cjs` | packaging, signing and publishing; `.github/workflows/release.yml` runs it on a version tag (see `docs/release.md`) |
| `scripts/homebrew-cask.mjs` | the Homebrew cask for a published release; `.github/workflows/homebrew.yml` pushes it to `Extransload/homebrew-tap` |
| `scripts/capture-readme-media.mjs` | the README's screenshots (`docs/images/*.png`), tour GIF and MP4 (`docs/images/tour.gif`, `docs/media/tour.mp4`): each scene runs the built app on a temporary data folder seeded with demo notes, through Playwright's Electron driver, then `sips` and `ffmpeg`; the sticky windows picture (`scatter`) captures each off-screen window alone and lays them out on a backdrop page, so no desktop shows |
| `electron/themes.json` | the theme definitions (palette, code theme, overrides), the single source read by the renderer (`src/style/themes.js`) and the main process (`electron/windowTheme.cjs`, `electron/store.cjs`) |
| `src/main.jsx` | composition only: the `App` shell and the `StickyEditor` component that wires everything below together |
| `src/styles.css` | ordered `@import` list for `src/styles/` |

## Code map

Renderer code is grouped by what it owns. Start here rather than reading `src/main.jsx` end to end.

| Directory | Owns | Notable files |
| --- | --- | --- |
| `src/` | entry point and shared constants | `main.jsx`, `constants.js` |
| `src/editor/` | editor engine and editor behaviour, independent of React state | `schema.jsx`, `callout.jsx`, `calloutIconPicker.jsx`, `columns.jsx`, `bookmark.jsx`, `divider.jsx`, `math.jsx`, `selection.js`, `blockSelection.js`, `blockSelectionRules.js`, `blockDragSelection.js`, `blocks.js`, `clipboard.js`, `paste.js`, `tableFocus.js`, `images.js` |
| `src/model/` | normalising and deriving stored data | `notes.js`, `preferences.js`, `keyboardShortcuts.js`, `blockIds.js` |
| `src/style/` | themes, theme tokens, tone matching, colour maths and computed inline styles | `themes.js`, `themeTokens.js`, `toneMatch.js`, `applyTheme.js`, `themeStyles.js`, `colorMath.js` |
| `src/ui/` | presentational React components | `icons.jsx`, `controls.jsx`, `preferencesWindow.jsx`, `CropDialog.jsx` |
| `src/hooks/` | stateful behaviour lifted out of `App` and `StickyEditor` | `useSessionList.js`, `useOverlayState.js`, `useNoteAppearance.js`, `useSessionTabActions.js`, `useNotePersistence.js`, `useEditorSurfaceShortcuts.js` |
| `src/utils/` | small generic helpers | `values.js`, `dom.js`, `sessionTabAnimation.js` |
| `src/styles/` | stylesheets, imported in cascade order | `tokens.css`, `chrome.css`, `blocknote.css`, `motion.css`, `editor-motion.css` |

### Where behaviour lives

| To change this | Look here |
| --- | --- |
| Block schema, template content, custom blocks | `src/editor/schema.jsx` |
| Callout block: Enter and Backspace in its text and body, drops into its body, pasting a copied callout, or blocks with a file, image or other block without text, whole beside the line at the caret or first in a callout's body (`handlePaste`), nested blocks lined up with a callout's text (one step in beside an icon, at the padding without one), Markdown export as a quote and reading such a quote back on paste (`parseMarkdownWithCallouts`, called from `src/editor/paste.js`), the remembered style of a new callout (`connectCalloutDefaults`, wired in `StickyEditor` to `editorPreferences.calloutDefaults`, normalised in `src/model/preferences.js` with a twin in `electron/store.cjs`, which also keeps its image asset; read by the slash menu and the block menu's Turn into, written by the icon picker and the block menu's background colour) | `src/editor/callout.jsx` |
| Callout icon picker: emoji data, recent icons, upload, remove | `src/editor/calloutIconPicker.jsx` |
| Columns: the `columnList` and `column` nodes (the layout BlockNote core knows; `@blocknote/xl-multi-column` is GPL-3.0 and not used), the resize gutter, Backspace at a column's start, the slash menu's "2 columns" | `src/editor/columns.jsx` |
| Bookmark card: the address field, the card, opening the page, the metadata request, Markdown export as a link, the six-dot menu's Turn into bookmark | `src/editor/bookmark.jsx` (fetching in `electron/bookmarkMetadata.cjs`) |
| Text selection, table cell selection and navigation, Tab in a table's last cell adding a row | `src/editor/selection.js` |
| Table row and column handle menus, the table items of the six-dot block menu | `src/editor/tableHandles.jsx` |
| The six-dot block menu: Turn into, Colors, a callout's icon, Copy, Duplicate and Delete, and for an image, video, audio or file block the actions of its ⋯ menu (Caption and Rename... open that menu's field under the six dots); the handles of a line nested in a callout moved out to the box's edge | `src/editor/sideMenu.jsx` |
| Duplicate: the six-dot menu's and Mod+D on selected blocks, a clicked image or file, or the caret's line | `src/editor/blockActions.js` |
| A dragged block, or a file from outside under a list item, dropped one nesting step right of a line becomes its first nested block, as in Notion, judged by where the dragged block starts rather than the pointer; the drop cursor hook (`computeEditorDropPosition`, with the callout's) draws that drop from where the nested text will start | `src/editor/nestDrop.js` |
| Table column widths: live resize, double-click auto-fit, fit to width | `src/editor/tableColumnSizing.js` |
| How far a wide table grows right of the text column before it scrolls (a container query on `.sticky-editor-surface`) | table section of `src/styles/blocknote.css` |
| Editor motion: toggle open and close, new blocks rising in (a ProseMirror decoration dropped with the next transaction), moved blocks gliding into place (FLIP), the checklist pop; all through the Web Animations API or decorations, never DOM writes ProseMirror would observe | `src/editor/editorMotion.js`, `src/styles/editor-motion.css` |
| The smooth caret: a drawn caret at the ProseMirror selection head (`coordsAtPos`, in the surface's scroll coordinates) that glides small moves and snaps clicks, scrolls and jumps, and follows the text frame by frame while anything in the note animates (BlockNote's margin slide as a block nests, a block rising in); the native caret is transparent only while it shows (`data-smooth-caret` on the surface), and comes back for a range, block or cell selection, an IME composition, another focused field, print and export; the `smoothCaret` editor preference | `src/editor/smoothCaret.js`, `src/hooks/useSmoothCaret.js`, `src/styles/caret.css` |
| Block selection model, exactly-selected blocks, block-set indent and move | `src/editor/blockSelection.js`, `src/editor/blockSelectionRules.js` |
| Marquee and drag selection gestures, edge auto-scroll (in WebKit also for a text drag held inside the surface's edge band, which only Chromium scrolls natively), and the keyboard (Enter, Tab, move, delete) and IME composition routing for a block set or the whole note | `src/editor/blockDragSelection.js` |
| Block lookup, cut, table of contents extraction | `src/editor/blocks.js` |
| Copy/paste normalisation, block clipboard formats for copy and cut, the document copy and cut listeners, and Markdown round-tripping | `src/editor/clipboard.js` |
| The editor's paste handler: files, a URL over a selection, NotePane and VS Code copies, Markdown, plain text of several lines as a block a line | `src/editor/paste.js` |
| The focused table cell and cell range decorations, keeping the focused cell across add or remove row and column | `src/editor/tableFocus.js` |
| Which element counts as an editor shortcut target | `src/editor/targets.js` |
| Backspace right after a Markdown shortcut such as `- ` gives back exactly the typed marker | `src/editor/markdownShortcuts.js` |
| Divider: the `---` / `***` shortcut (in `src/editor/schema.jsx`), its slash menu item, Markdown export as `---` | `src/editor/divider.jsx` |
| Inline and block equations: KaTeX rendering, their editors, slash menu items, Markdown `$...$` / `$$` export and the import that reads them | `src/editor/math.jsx` |
| BlockNote floating menu positioning and clamping, and how its floating UI closes: the controllers' close transition, the Mantine theme for menus (`NotePaneMantineProvider`), the link toolbar controller, and the fading copy of a block menu whose side menu hid | `src/editor/floatingMenus.js` |
| Link toolbar content: the address, Copy, Edit and its form with Remove link | `src/editor/linkToolbar.jsx` |
| Image download, crop geometry, upload | `src/editor/images.js` |
| Pasting and dropping files: where the file block goes, its upload, one undo step for both | `src/editor/fileInsertion.js` |
| Dragging an image, video, audio or file block by the object itself (picture, file name, caption) through BlockNote's six-dot drag (`blockDragStart`), and the parts that keep their own press: player controls, resize handles | `src/editor/mediaDrag.js` |
| Code block language detection, prettifying, Tab / Shift+Tab line indent and Enter keeping the line's indent; which formatter each language uses and why the others have none | `src/editor/codeFormatting.js` |
| The code block formatters that are not Prettier plugins, most of them WebAssembly, each loaded on first use. Their `.wasm` is inlined into its lazy chunk as a data: URL (`build.assetsInlineLimit` in `vite.config.js`) because the packaged renderer's file:// page cannot fetch a file beside it, and the CSP's `script-src` allows `'wasm-unsafe-eval'` to compile it | `src/editor/codeFormatEngines.js` |
| Code block languages: the language menu's list and search, the language a new code block starts in | `src/editor/codeLanguages.js` |
| Code block tool bar: showing on hover, the language menu, Prettify and Copy | `src/ui/CodeBlockTools.jsx`, `src/ui/CodeLanguageMenu.jsx`; placing it and finding its blocks: `src/hooks/useBlockTools.js` |
| Note search matching, snippets and plain-text extraction; the palette query's `#tag` and `folder:` filters (`parseSearchQuery`, `formatSearchQuery`, `filterSearchEntries`) | `src/model/search.js` |
| The search palette (Tern-style): scopes Notes, Commands, Folders and Tags switched with Tab/Shift+Tab or the side arrows while nothing is typed, `>` into Commands and Backspace on an empty query back to Notes; the open note then the rest by last edit while nothing is typed, recent commands first, commands grouped; Enter opens or runs, Mod+Enter opens a note in a sticky window, Escape clears then closes; the key hints footer; results with their folder and tags, match count and last-edited labels, the folder and tag filter chips, opening it on a query (`openPaletteWithQuery`) | `src/ui/SearchPalette.jsx`, `src/hooks/useNoteSearchPalette.js`, `formatRelativeEditTime` in `src/model/notes.js` |
| Palette commands: matching a query to commands, `>` for commands only (`matchCommands`, `parseCommandQuery`), and the list of commands with their group, actions and keys (`usePaletteCommands`: Note, Go to, Folders, AI, Export, View, Settings, Theme; it makes New folder now that the sidebar has no button for it) | `src/model/commands.js`, `src/hooks/usePaletteCommands.js` |
| A shortcut that opened the palette, the find bar or the export menu closing it again (`useChromeShortcuts`), and Settings (`handlePreferencesShortcut` in `src/main.jsx`) | `src/hooks/useKeyboardCommands.js` |
| Nested list markers (•, ◦, ▪ and 1., a., i., cycling): `data-list-depth` decorations, and the rules that draw them and centre bullets and toggle arrows on the first line | `src/editor/listMarkers.js`, list section of `src/styles/blocknote.css` |
| Lists typed as text ("a) ", "(b) ", "2) ", "iv) "): the next marker on Enter, Roman numerals and the item above telling a letter "i" from a numeral, the list ending on a bare marker, Escape taking a new marker back (`dismissTextListContinuation`, called by the surface's Escape handler) | `src/editor/textLists.js` |
| Tag rules: trimmed, without "#", lower-cased, spaces as "-", 1 to 32 characters, at most 20 a note (a twin in `electron/store.cjs`) | `src/model/tags.js` |
| The tag chips above a note's first block: open the palette on a tag, add with suggestions, remove | `src/ui/NoteTags.jsx`, tag section of `src/styles/editor-surface.css` |
| Folders in the tabs sidebar: grouping and visible order, folder names (store twin and IPC `folders:*`, `notes:set-folder`, `notes:set-tags` in `electron/store.cjs` / `electron/main.cjs`) | `src/model/folders.js` |
| Folder headers, inline rename, the folder menu and dropping a tab on a header | `src/ui/SessionFolderHeader.jsx`, `src/hooks/useSessionFolders.js` |
| Find in note decorations and navigation | `src/editor/findInNote.js`, `src/hooks/useFindInNote.js` |
| Note titles, ordering, trash previews | `src/model/notes.js` |
| Preference and font normalisation and defaults | `src/model/preferences.js` |
| Shortcut parsing, matching, display labels (`formatKeyboardShortcutLabel`, the one label for NotePane's and BlockNote's shortcut forms) | `src/model/keyboardShortcuts.js` |
| Theme list, lookup and the fallback for an unknown theme id | `src/style/themes.js` (data in `electron/themes.json`) |
| Every colour token a theme produces, derived from its palette; `--sticky-portal-menu-shadow` is the one flat shadow of every floating surface | `src/style/themeTokens.js` |
| Showing a user-painted colour in the theme's tone | `src/style/toneMatch.js` |
| Applying a theme to the document, the first-paint theme, the export theme | `src/style/applyTheme.js` |
| Applying the selected theme in a window, code theme included | `src/hooks/useAppliedTheme.js` |
| A reload's first frames: the shell's last paint under the app, then the app's fade-in | `public/boot.js`, `index.html`, `src/hooks/useReloadReveal.js` |
| A layout switch's choreography: each window tells main when it has drawn its note in a layout (`window:painted`); the windows a switch opens stay hidden until then, and windows fade in and out (see Window model) | `src/hooks/useWindowPaintReport.js`, `electron/main.cjs` (`applyLayoutMode`), `src/ui/overlays.jsx` (`LayoutTransitionOverlay`) |
| The launch intro: the app icon split into one layer per part (tile, three windows, three dots) flying into the mark, its box drawn by a turning half-plane sweep and filled, the name written out letter by letter, over an opaque veil in the window's colour; only transform and opacity animate, so the compositor runs it while the app mounts, and the motion starts once the app is first idle (at most 0.5 s). Once per launch in the tabs window: preload asks `app:take-launch-intro` synchronously (`sendSync`, `electron/main.cjs` answers yes once, never in a test run unless `BLOCKNOTE_STICKY_LAUNCH_INTRO=1`), so `App` renders it in its first frame, outside the per-note `StickyEditor`; skipped under reduced motion; the `launchIntro` editor preference | `src/ui/LaunchIntro.jsx`, `src/hooks/useLaunchIntro.js`, `src/styles/intro.css` |
| What's new after an update: the version change found at launch (`local/last-version.json`) and the release notes since it, from GitHub's releases API, handed once to the first window through `app:take-whats-new`; a card in the bottom right corner after the launch intro, lifted above a toast or the sync notice | `electron/whatsNew.cjs`, `src/hooks/useWhatsNew.js`, `src/ui/WhatsNewCard.jsx` |
| Markdown read lightly (headings, lists, checkboxes, quotes, code, tables, inline styles) for AI chat answers and release notes | `src/ui/Markdown.jsx` |
| Code block syntax colours per theme, re-highlighting on a theme change | `src/editor/codeHighlighter.js` |
| The theme picker in Preferences | `src/ui/ThemePicker.jsx` |
| The Settings window (Tern-style floating window): grouped page sidebar (App: General, Appearance, Window, Sidebar, Editor, Search, Keyboard, and AI where the desktop app has an AI bridge; Data: Trash, Backup, and Sync where the desktop app has a sync bridge; `PREFERENCE_PAGE_GROUPS`, which also gives the palette its `Settings: <page>` commands), the ids of merged pages opening where their settings went (`normalizePreferencePageId`: `about` → `general`, `fonts` → `editor`, `background` and `surfaces` → `window`, `tabs` → `sidebar`), search over every setting (`SETTINGS_INDEX`, whose keywords keep the old names of moved and renamed settings), the hold-to-peek eye button, and the cards each page is made of; the Keyboard page's shortcut list | `src/ui/preferencesWindow.jsx`, `src/ui/PreferencesCard.jsx`, `src/ui/preferencesSections.jsx`, `src/ui/trashPreferences.jsx` |
| The AI box in a note (`docs/ai.md`, Commands): `Mod+J` (`aiCommands`) or the palette's "AI: …" commands while AI is on; Summarize, Polish, Continue writing, Pull out to-dos; the answer streams into the box and goes into the note only on Insert, in one undo step, lit like a synced change; whether AI is on lives in `App` (`useAiStatus`) | `src/ui/AiCommandBox.jsx`, `src/hooks/useAiCommands.js`, `src/model/aiCommands.js` (prompts, answer clean-up), `src/editor/aiTarget.js` (what a command reads and where its answer goes), AI box section of `src/styles/ai.css` |
| AI chat (`docs/ai.md`, AI chat): `Mod+L` (`aiChat`), the palette's "AI: Chat about notes" or a folder's menu, tabs layout only; a resizable panel at the right of the editor, drawn with the sidebar's Settings › Window surface; the model and effort menu in its head; the notes each message sends as chips (`@` adds notes and folders); with access to all notes, tool rounds (`list_notes`, `search_notes`, `read_notes`) shown as steps; the conversation with light Markdown; change cards (rewrite, new note, move, Trash) applied as one batch with Undo all; slash commands (`CHAT_COMMANDS`) with cards of their own, chat history, edit and send again, Insert into the note; the conversation lives in `App` and the history is kept in `local/ai-chat.json` (IPC `ai:chat-load`, `ai:chat-save`) | `src/ui/AiChatPanel.jsx`, `src/hooks/useAiChat.js` (`useAiChat`, `useAiChatShortcut`), `src/model/aiChat.js` (request, tools, answer reading, operations), `src/styles/ai-chat.css`, AI chat rules in `src/styles/look.css` |
| Organize notes (`docs/ai.md`): the palette's "AI: Organize notes" in the tabs layout; what is sent shown first, the model's suggestions (folders, tags, combine, move to Trash, take out of Trash) each with a checkbox and a reason, Apply as one batch and Undo all; overlay `organizeNotes` | `src/ui/OrganizeNotesDialog.jsx`, `src/hooks/useOrganizeNotes.js`, `src/model/aiOrganize.js`, `markdownToBlocksJSON` in `src/editor/noteConversion.js`, Organize section of `src/styles/ai.css` |
| Settings › AI (`docs/ai.md`), shown where the desktop app has the `window.blocknoteSticky.ai` bridge: the Use AI switch, the model picker across ready connections, a row per connection with its state and one action, plan usage; status kept current by `ai:status` (`useAiSettings`); names, picker groups and usage lines (`src/model/ai.js`) | `src/ui/aiPreferences.jsx`, `src/hooks/useAiSettings.js`, `src/model/ai.js`, `src/styles/ai.css` |
| The Look pages and the controls they share: Appearance (Theme, Style with accent and corners, Interface font), Window (Background: what sits behind the window and its adjustments; then, only while there is a background, Glass: Material, Opacity, Menu blur, Border, Text glow; and Sticky notes), Sidebar (Tabs, Colors with the less used ones behind a More colors disclosure, Note colors, Show), Editor (a preview, then Text, Headings, Code, Layout, Typing, every Font row the same searchable menu `EditorFontFamilyControl`) and Search (the Search palette group) | `src/ui/lookPreferences.jsx`, `src/ui/EditorFontControls.jsx`, `src/ui/settingsControls.jsx` |
| The look settings (`editorPreferences.look`): defaults, ranges, the surface style (`getSurfaceStyle`, `applySurfaceStyle`): the window's areas from one material, menus and Settings from their own blur (`FLOATING_BLUR_RANGE`, 0 for clear), all read back from the stored `surfaces`; `readableText`, built-in background pictures; the store keeps a twin normaliser and keeps background pictures through asset clean-up | `src/model/look.js`, `electron/store.cjs` |
| Applying the look: attributes and `--look-*` variables on `<html>` (`useLookStyles`, its pure half `getLookStyles`) and the rules that read them, `data-look-readable` for the text halo over a see-through window; the shell's stacking context over a background, raised above BlockNote's body-portalled handles while one of its dialogs is open; the default look changes nothing on screen | `src/hooks/useLookStyles.js`, `src/styles/look.css` |
| Tab colours (`look.tabs`: `barColor`, `activeFill`/`activeText`, `inactiveFill`/`inactiveText`, `fillOpacity`, `border`, `borderColor`, `blur`): `data-tab-*` attributes and `--look-tab-*` variables, a fill without a text colour getting black or white, whichever reads better; hidden numbers and shortcuts narrowing their grid columns and the close button moving over the right end | `getTabColorProperties` in `src/hooks/useLookStyles.js`, tabs section of `src/styles/look.css`, the Sidebar page in `src/ui/lookPreferences.jsx` |
| The search palette's size (`look.palette`: `width` px, `maxHeight` % of the window, `textSize` px, `position` top or center; a twin normaliser in `electron/store.cjs`): `--look-palette-width`, `--look-palette-max-height`, `--look-palette-text-size` and `data-palette-position`, read by `src/styles/search.css` with the original 560px and 13px as fallbacks; rows are sized in em so they grow with the text | `src/model/look.js`, `getLookStyles` in `src/hooks/useLookStyles.js`, the Search page in `src/ui/lookPreferences.jsx` |
| Picking a background picture: `look:pick-background` stores the file as an asset (at most 32 MB), scaled down to the largest display's longest edge in device pixels (at least 2560), which also happens once at startup to pictures stored before; a GIF or a turned (EXIF) photo is kept as it is | `electron/main.cjs`, `electron/backgroundPicture.cjs`, `electron/preload.cjs` |
| Settings > General: the version and Electron/Chromium versions, the manual update check (`app:info`, `app:check-for-updates`), Download for a release on offer, the Mac self-updater's progress (status, size, a progress bar), Restart to update, the Download updates automatically switch, What's new, and Show intro on launch | `src/ui/generalPreferences.jsx` |
| The update pill in the tabs header: "Update to x.y.z" for a release on offer (a click downloads it), the download filling it, Restart to update, the restart filling it again, a failed download, or the release page for a copy that cannot replace itself; what each state says and how far it has got, shared with Settings > General | `src/ui/UpdatePill.jsx`, `src/model/appUpdate.js`, `src/hooks/useAppUpdate.js`, update pill section of `src/styles/chrome.css` |
| A gauge: a box filling from the left behind its contents, following a value or creeping toward 90% when the length is unknown | `src/ui/Gauge.jsx`, gauge section of `src/styles/chrome.css` |
| Device sync's renderer (design `docs/superpowers/specs/2026-12-02-remote-sync-design.md` 4장 2단계, 5.4, 6.1, 6.2, 7, 9장): the status from `window.blocknoteSticky.sync` (absent in the browser preview, so no sync UI shows there) and the dialog the user opened (`useSync`, in `App`); the header pill beside Saved (in the sidebar's top bar on Windows, which has no header), orange when something waits for the user, opening Settings > Sync or the deletions to confirm; the header pill for synced, syncing and offline in the tabs layout, and in a sticky window (which has no pill) the note's own icon at the window's bottom right (`src/ui/NoteSyncChip.jsx`), so one state never shows in two places (the header glyph's hold lives in `App`, `useSyncPillGlyph`, and a glyph mounted already done stands drawn, so a note switch, which remounts the header, neither blinks nor redraws it; the update pill likewise comes in once per release), both drawn by `src/ui/SyncGlyph.jsx` so busy and done never look alike (one drawing that changes in place: busy, a comet of accent light running round a faint ring while the small cloud's arrow rises when uploading (accent, clockwise) or falls when receiving (purple, counter-clockwise); done, the ring closing in green as a check draws in; offline, a grey struck-through cloud; words only in the tooltip), from `pendingNoteIds` and `transferring` in the status; Settings > Data > Sync (connect, signing in, the status card with what waits, devices with Remove, recovery code and Change key, Drive space, Disconnect, Delete synced data typed by device name; "not available in this build" without a client ID); Trash's "Deleted on other devices"; the full-window dialogs (recovery code to save or enter, what joining combined, notes sharing a title, comparing a note's versions with Keep all / Keep only this version, deletions from another device, the one-time offer and the post-update notice); a version note's orange dot and device tag in the sidebar and the banner over its note. Words and state helpers in `src/model/sync.js`; never "conflict" | `src/hooks/useSync.js`, `src/model/sync.js`, `src/ui/SyncStatusPill.jsx`, `src/ui/syncPreferences.jsx`, `src/ui/syncDialogs.jsx`, `src/ui/SyncOverlays.jsx`, `src/styles/sync.css` |
| The open editor and another device's version of its note (design 5.3): each save carries `baseBodyHash`, the version the editor fully shows; a save main merged (`{ note, merged: true }`) or a `notes:changed` from sync that gives the open note a new `bodyHash` is applied as a difference of top-level blocks (remove, then replace whole, then insert or move, a moved block bringing the new content) in one transaction kept out of the undo history and out of the save path, so the caret and selection stay in blocks it leaves alone; the base moves on only when the editor is checked to show the new version (`isRemoteVersionShown`), else the next save lets main merge it, or with nothing unsaved the note is redrawn and a "before-sync" version kept; with nothing unsaved the difference is taken from what the editor shows, not the stored base; the blocks that came in light up for a moment (node decorations, so a redraw keeps the light); a note changed while another was open marks its sidebar tab with a purple dot (`src/hooks/useSyncArrivals.js`), and opening it sweeps light over the blocks changed since this window last had it, top to bottom, then clears the dot; a block the user changed meanwhile stays as it is; an IME composition, a block drag or a table cell range defers it. A save main answers with null is a failure and is retried. When sync removes the open note, the tabs layout saves the editor's waiting edits (an IME composition committed) before showing another note and offers Undo or Keep a copy in a toast; a sticky window keeps the note under a notice with Restore or Keep a copy and Close | `src/hooks/useRemoteNoteContent.js`, `src/editor/remoteBlocks.js`, `src/editor/remoteHighlight.js` (tested headless in `tests/unit/syncRemoteBlocks.test.cjs`), `src/hooks/useNotePersistence.js`, `src/hooks/usePendingSaveFlush.js` and `flushEditor` in `src/model/pendingSaves.js`, `src/hooks/useSyncRemovalNotice.js` |
| Sticky shell and session tab computed styles | `src/style/themeStyles.js` |
| Colour conversion and contrast | `src/style/colorMath.js` |
| The window's session list and trash: load on startup, `notes:changed` updates, create, select, reorder, move to Trash, restore, purge, the undo toast after a move to Trash | `src/hooks/useSessionList.js` |
| Saving, debouncing, version snapshots | `src/hooks/useNotePersistence.js` |
| Debounced title and colour writes, for the open note and for each recoloured session tab | `src/hooks/useNoteAppearance.js` |
| Flushing pending saves on unmount or when main asks | `src/hooks/usePendingSaveFlush.js` |
| Keys handled on the editor surface | `src/hooks/useEditorSurfaceShortcuts.js` |
| Toggle keys (`> ` and Space, Enter, Backspace on a toggle title), the caret moving to a toggle's title when its chevron closes it over the caret, Backspace joining the line below a closed toggle to its title, Delete at a closed toggle's title end joining the block after it | `src/editor/toggleKeyboard.js` |
| Enter right after a Korean (Hangul) composition starting a new line at once in WebKit, where ProseMirror otherwise drops the first key after a composition for Japanese and Chinese candidate confirmation | `src/editor/hangulEnter.js` |
| Home and End in WebKit on macOS moving the caret to its visual line's start or end when nothing in the editor's scroll chain can scroll that way, as Chromium does; otherwise they keep their native scroll | `src/editor/lineBoundaryKeys.js` |
| The editor taking focus back with `preventScroll` in WebKit without scrolling the note to the caret it had when it lost focus (WebKit ignores `preventScroll` there), so a table handle's menu opens beside its handle | `src/editor/webkitFocusScroll.js` |
| Window, session and tab-mode keyboard commands | `src/hooks/useKeyboardCommands.js` |
| Session tab rename, duplicate, open as sticky, move to Trash, and closing the current tab | `src/hooks/useSessionTabActions.js` |
| The session tab menu (with its one-click tab colours), the media menu (its Caption and Rename... fields) and the export format menu, placed at their anchor and clamped to the window | `src/ui/menus.jsx` |
| Right-clicking an image, video, audio or file block or clicking its ⋯ button, and what its menu does (caption, rename, replace, preview toggle, crop, save, copy, alignment, delete) | `src/hooks/useMediaContextMenu.js` |
| The one ⋯ "More actions" button: which media block it is on (menu's block, then hovered, then selected), and its CSS anchor positioning on the picture's top-right corner | `src/ui/MediaBlockTools.jsx`, `.media-block-tools` in `src/styles/blocknote.css` |
| An image or video shown large from its menu | `src/ui/MediaPreview.jsx` |
| Session tab drag and drop: reordering, and a tab joining the group of the tabs it is dragged over (`previewNoteFolder` in `useSessionList` shows it there, the drop stores it with `notes:set-folder`, a cancelled drag puts it back); dragend is heard on the dragged row itself, since a tab that changes group is drawn again elsewhere | `src/hooks/useSessionTabDrag.js` |
| A session switch remounts `StickyEditor`; the fades its sidebar labels and folders show as they appear jump to their end before the first paint | `src/hooks/useMountWithoutFades.js` |
| Whether the tabs sidebar is open: the user's choice, and the compact sidebar of a narrow window | `src/hooks/useSidebarVisibility.js` |
| Export toast and zoom gauge timing | `src/hooks/useStickyToasts.js` |
| Zoom gauge, export toast and other overlays; the table of contents rail, whose slot keeps the closed rail's size in the note's flow while the panel opens over the text | `src/ui/overlays.jsx`, table of contents section of `src/styles/editor-surface.css` |
| Which panels, menus and confirmations are open, which ones close each other, and the order Escape closes them in | `src/hooks/useOverlayState.js` |

`src/main.jsx` keeps only `App` (theme, layout and preference state, IPC subscriptions, and the session list from
`useSessionList`) and `StickyEditor`
(editor instance, the remaining per-note state, and the rendered tree). A new non-trivial behaviour belongs in a
module above, not in `main.jsx`.

### Stylesheets

`src/styles.css` contains nothing but `@import` lines. Later files intentionally override earlier ones, so the import
order is part of the contract and must not be rearranged. The built stylesheet is byte-identical to the previous single
file. KaTeX's own stylesheet is imported just before `blocknote.css`, which gives equations the theme's colours; its
fonts are bundled from the package, as the packaged renderer's `font-src 'self' data:` policy requires.

### Reference check

`npm run check:refs` parses every file under `src/` and fails on an identifier that is referenced but never declared,
imported, or provided by the runtime. It runs in about a second and catches an import dropped during a refactor long
before the browser suites would. It is the first step of both `verify:quick` and `verify`.

### Colour check

Every colour must come from the theme. `npm run check:colors` scans `src/**/*.{css,js,jsx}`, `electron/**/*.cjs` and
`index.html` for colour literals: hex, `rgb()`, `hsl()`, `oklch()`, `lch()`, and the 148 CSS named colours in any case
wherever they are colours: in the value of a colour property (any `*-color`, shorthands, shadows, gradients, filters
and masks), read whole even when it spans several lines, inside a colour function or a shadow, in comments, and in JS
style values such as `{ borderLeftColor: "red" }`, `{ "--x": "white" }`, `"border-color: " + (on ? "red" : x)` or
`setAttribute("fill", "white")`. A deliberate literal goes in `scripts/check-colors-allowlist.json` with its reason,
one entry per literal line; an entry that no longer covers a literal fails the check. It runs right after
`check:refs` in `verify:quick` and `verify`. The theme leak detector (`tests/e2e/renderer/theme-leaks.spec.mjs`)
renders each screen under two test-only themes that share no colour and fails on any visible colour that stays the
same; its themes and test hook load only in a dev build, and `scripts/verify-dist.mjs` fails if they reach the built
bundle. The colour migration is finished, so neither check keeps a known-debt list: a committed
`scripts/check-colors-known.json` or `tests/e2e/fixtures/theme-leaks-known.json` fails it.

The renderer owns editor behavior. The desktop shell does not override BlockNote keyboard or mouse behavior.

## Storage layout

```text
userData/
  local/device.json          this device: deviceId (random UUID), deviceName (os.hostname()), splitDone (the
                             split marker), appTheme, layoutMode, tabsWindow, editorPreferences, collapsedFolderIds
  local/windows.json         { windows: { noteId: { bounds, alwaysOnTop, closed? } } }: each note's sticky window
  local/compat-base.json     what notes.json held when this version last wrote it
  local/secrets.json         Google refresh token, sync keyring, recovery code with extra protection (0600; safeStorage on Windows)
  local/ai.json              AI on/off, the picked model, local server addresses, ChatGPT's last usage (docs/ai.md)
  local/ai-secrets.json      AI API keys and the ChatGPT sign-in (0600; safeStorage on Windows)
  local/sync-state.json      vaultId, account, change-list position, the Drive file table (name, times, md5, and
                             for files read once their vector, parents, writer, keyId), bases index, own versions,
                             asset "unused since", kept/paused-deletion notices, the last join result
  local/intents.json         purge, folder delete, undelete, choice, upload and merge intents, each with its vaultId
  local/sync-base/<hash>.json the content of a base version (and recent ones) for three-way merges
  local/recently-deleted/<id>.json a note another device deleted for good, kept 30 days
  workspace/notes/<id>.json  one note: format, schema, id, hash, vv, writtenBy, then its fields with `order` and,
                             once synced, `base` { vaultId, hash, vv }
  workspace/folders/<id>.json one folder: format, id, hash, vv, writtenBy, name, parentId, order (and `base`)
  sync-safety-copies/        a backup of this device's notes written before each connect (design 5.5)
  note-history.json, assets/ as before
  notes.json                 the copy for older versions (writtenByNewApp: true)
  notes.pre-split-<time>.json the notes.json the split read, kept
```

- Drive (`appDataFolder`, design 3장) holds `vault.bin`, `note-<id>.<hash>.bin` and `folder-<id>.<hash>.bin` (one
  per version: an encrypted `{ id, hash, vv, parents, writtenBy, content }`, `content` being the note file without
  `base` and the version fields, so `hash` is `noteHash(content)`), `asset-<HMAC>.bin`, `device-<id>.bin`
  (name, this run's nonce, the sha256 list of assets it uses), `deleted-<id>.bin`, `deleted-folder-<id>.bin`,
  `revoked-<id>.bin`, and `vault-closed.bin` / `rotate-lock.bin` while those apply. Every file is encrypted with
  `kind` and ID as authenticated data.

- `StickyStore` keeps the old in-memory `state` (settings, notes, folders). A note in memory also has its window
  state (`bounds`, `alwaysOnTop`) and `sortOrder`, its rank by `order` (a fractional order key) that the renderer and
  `notes.json` sort by; none of the three is in the note file. A folder's `collapsed` is in `device.json`.
- A file is named by its ID when the ID is lower-case letters, digits and hyphens (every UUID), otherwise `_` and the
  ID's SHA-256 (`itemFileName`); the ID is always read from inside the file.
- Every block of a note the main process creates or takes in (templates, the split, an older version's new notes) has
  an ID made from the note ID and its position (`assignBlockIds` in `electron/sync/noteFile.cjs`, twin
  `src/model/blockIds.js`); the editor gives Markdown-only notes' converted blocks the same IDs.
- `hash` is `noteHash` of the file (3.1); `vv` is `{ deviceId: 1 }` while a note has no sync base (every note until
  sync exists); `writtenBy` is the device that wrote the current content. A note file keeps fields this version does
  not know (`normalizeNote` with `keepUnknownFields`); `notes.json` and backups keep only known ones, as before.
- First start after the update (no marker, no `workspace/`): `notes.pre-split-<time>.json` is kept (once, byte for
  byte), the workspace is built in `workspace.next` and renamed into place (`replaceDirectory`; a crash leaves the old
  state or the complete new one, `recoverDirectorySwap`), `windows.json` and the marker follow. A `workspace/` without
  the marker (only `local/` lost) is kept and only the marker and settings are written again, from `notes.json`.
- Marker but no readable `workspace/notes`: recovery. The store reads and writes nothing and main asks
  (`recoverMissingWorkspace`) whether to rebuild from `notes.json` or `notes.pre-split-*`, or quit; rebuilding moves an
  unreadable workspace aside (`workspace.unreadable-<time>`) and keeps the `notes.json` it replaces as
  `notes.pre-recovery-<time>.json`. That start reports the recovery (a `recovered` load issue) and so cleans up no
  assets. With no copy at all the app starts empty and reports it.
- A note or folder file that does not parse is moved to `userData/unreadable/`, outside the workspace, so a backup
  import keeps it. The images that `workspace.unreadable-*`, `unreadable/`, `notes.pre-split-*` and
  `notes.pre-recovery-*` use count as used (`listKeptCopyFiles`), so restoring one of them later finds its pictures.
- Note and folder writes never create a missing folder: if `workspace/` goes away while the app runs, saves fail
  and the next start offers recovery, instead of a new workspace holding only the notes saved since.
- `replaceDirectory` retries each rename while a file is briefly locked. When the new directory cannot be moved in,
  it puts the old one back and throws; if even that fails, the new one loses its completion mark, so the next start
  restores the old one. Failing to delete the replaced copy afterwards is only logged.
- A store that cannot open at all (`openStickyStore`) shows an error naming the data folder, and the app quits.
- `notes.json` is written in the 0.5.19 form (`version` 12, numeric `sortOrder`, window state on each note) with
  `writtenByNewApp: true`, then `compat-base.json` with the same content: at startup when anything changed, once a
  minute when anything changed (`writeCompatCopy` in main) and on quit. A `notes.json` without the marker at startup
  was saved by an older version: `mergeOlderAppEdits` compares base, workspace and that file on the fields the older
  version knows, note by note (`mergeNote` of `electron/sync/merge.cjs`), and only adds: a note the older version
  removed stays, a new one is added, a note both changed beyond merging keeps this version's content and the older
  one becomes a note of its own, "<title> (older NotePane)", right after it. An older version's reorder, settings,
  folder names and window state are taken in when only it changed them.
- A sticky window closed by hand is `closed` in `windows.json`, so a restart in the sticky layout leaves it closed;
  entering the sticky layout, Show All NotePanes, opening the note or a backup import clears it.

## Persistence flow

1. BlockNote emits `onChange`.
2. Renderer serializes `editor.document` to `blocksJSON`.
3. Renderer also stores a lossy markdown fallback.
4. IPC sends the payload to Electron main.
5. `StickyStore` writes that note's file, `workspace/notes/<id>.json`, atomically (`electron/atomicWrite.cjs`): the
   temporary file is fsynced before the rename, and a rename blocked by a briefly locked file (EPERM/EBUSY/EACCES)
   is retried with a short backoff. Window bounds and pins write `local/windows.json`, settings `local/device.json`.

Before main destroys windows (the Windows layout switch) or reads or replaces the workspace (backup export and
import), it sends `notes:flush-requested` to every note window and waits, up to 1.5 s per window, for
`notes:flush-done` after the renderer has written its debounced content and appearance edits. A backup import
builds the new workspace beside the old one and swaps it in with one rename.

Uploaded media never stays in note JSON. Upload and crop store bytes through the `assets:store` IPC and insert a
`notepane-asset://local/<sha256>.<ext>` URL. Any base64 data URL that still reaches the store (pasted HTML, Markdown
import, backup restore) is moved into an asset file on save. On startup the store migrates inline images left in
the note files and `note-history.json` (keeping `notes.pre-assets-<timestamp>.json`, in the `notes.json` form, and
`note-history.pre-assets-<timestamp>.json`), then deletes asset files that no note file, trashed note, history
version, setting or kept copy (see Storage layout) references. It skips both steps when a store file failed to load
or the workspace was just recovered. Workspace
backups and Markdown export inline the assets again, so those files stay self-contained. The browser preview has no
asset store and keeps data URLs.

Appearance changes use a separate IPC path and persist the note title, optional sidebar tab accent color/opacity, and
per-note editor typography in the note's file. The app theme is app-wide state and is persisted
in `local/device.json` as `appTheme`, `{ themeId, mode }`. `appTheme.themeId` names the selected
theme; `mode` is always that theme's scheme (`light` or `dark`), written so an older build reading `notes.json`, or
restoring a backup, still gets a matching light or dark theme. On reading, a known `themeId` wins; otherwise
`mode: "dark"` gives NotePane Dark and anything else NotePane Light, so an unknown id from a newer build or a
hand-edited file falls back by `mode`. Backups go through the same normalisation and keep format version 1. Layout
mode is also app-wide and is stored as `layoutMode` in `local/device.json`.

The renderer keeps a built-in font list for browser preview mode. In Electron, the preload bridge exposes `fonts:list`;
the main process reads macOS installed font families through `system_profiler SPFontsDataType`, caches the result, and
returns family names only. Windows and other unsupported platforms use the built-in font list only. Installed fonts are stored as `local:<font family>` so the setting can survive app restart
without copying font files into the app. The heading and code fonts (`look.fonts.headingFont`/`codeFont`) are a preset
id or a bare family name instead: `normalizeFontChoice` in `src/model/look.js` (twin in `electron/store.cjs`) keeps a
trimmed name of at most 120 characters without quotes, `;`, braces, backslashes or control characters, and
`getLookStyles` writes it as `"<name>"` (code adds `ui-monospace, monospace`; look.css puts the text font after a
heading font). `getLookFontOptions` builds both menus from the presets and the installed families.

Editor defaults are app-wide preferences stored at `editorPreferences` in `local/device.json`. New sessions copy those defaults
into their own per-note typography fields at creation time; changing defaults does not mutate existing sessions.
The app font family is also stored there and applies immediately to interface text in every open window. There is no
font size setting: as in Notion, text size follows the app zoom (`appZoom`), which the main process applies as page
zoom to every window (`setZoomFactor`) when preferences change and each time a window loads.
A window shows a preference change at once and sends it to the main process, which stores it and broadcasts the stored
preferences to every window before it answers. While a window still waits for an answer, any broadcast it receives is
older than what it shows (an earlier change of its own, or another window's that its pending change replaces), so it
passes broadcasts over then and takes the stored preferences from the answer to its last change.
Zoom presses (Cmd/Ctrl+= and -) do not send a zoom: they ask the main process for one step (`app-zoom:step`), taken
from the stored zoom, so quick presses each take their own step in order however late a window hears back; the
gauge shows the expected zoom at once and the stored one when the answer comes.

Sidebar session changes use note list/create/activate/delete IPC calls. Activating a session changes the note bound to
the current window, then remounts the BlockNote editor with that note's stored document. Deleting the active session
switches the current window to the next remaining session. The final remaining session cannot be deleted.

## Window model

The app supports two layout modes.

- Default size: `960 x 720`
- Minimum size: `640 x 500`
- `alwaysOnTop` defaults to `false`
- transparent window background for native note transparency
- Bounds are saved on move/resize/close, in `local/windows.json`; window state is this device's and is not an edit
  of the note, so it leaves the note's file and `updatedAt` alone
- The tabs window keeps its own always-on-top flag and bounds at `tabsWindow` in `local/device.json`; sticky windows
  keep theirs per note in `local/windows.json`, so pinning or resizing one never carries over to the other
- Tab session mode keeps every session in one primary tabs window
- Sticky mode opens every session as its own compact sticky-note window when entering the mode
- Sticky mode arranges note windows in a small grid using the current primary display work area
- Switching layouts never shows a blank or half-drawn window. Every open window shows its loading cover
  (`LayoutTransitionOverlay`, faded in, `layout-mode:transition`) and keeps its look under it: main sends
  `layout-mode:changed` only to a window that may change now, and the renderer clears the cover with it. The windows
  the switch opens are created hidden (`revealOnPaint`) and shown only once their renderer reports `window:painted`
  for the new layout (`src/hooks/useWindowPaintReport.js`, two frames after the editor is in the page; 4.5 s at most):
  - Tabs to sticky: the other notes' sticky windows open hidden at their grid places (stored in one write). Once
    drawn, they show at opacity 0 and fade in (160 ms, 40 ms apart) as the tabs window fades out; out of sight the
    tabs window takes its grid place, gets `layout-mode:changed`, draws the sticky layout and fades back in. It is the
    same window, so Settings open in it closes
  - Sticky to tabs: the sticky windows' edits are flushed, the tabs window opens hidden and, once drawn, fades in
    with focus as the sticky windows fade out, let clicks through, flush again and are destroyed (`close()` would
    first ask each page whether it may unload, holding up the main process up to 100 ms per window). One whose edits
    were not written shows again and closes the usual way, which asks
  - Windows: the replacement windows (see `recreateWindowsForLayoutMode`) open hidden the same way, and the old ones
    fade out and are destroyed once the new ones show
  - Under reduced motion windows show and go at once, still only once drawn. Test windows stay see-through
    (`hiddenTestWindows`) and skip the fades
  - A window at opacity 0 may count as hidden on macOS and stop drawing, so a window that changes or answers a
    flush out of sight runs with background throttling off
  - Switches run one at a time (`updateLayoutMode` queues `applyLayoutMode`). A quit waits for the switch in
    progress before its flush (`flushThenQuit`), and no switch starts once a quit has: a window opened after the
    quit has asked every window to close is never asked, and keeps the app running
  - Mid-switch the old and new windows are open together, so the window count can already read its final value;
    the Electron tests wait for every window to show the new layout (`expectLayoutSwitchEnded`)
- Closing an individual sticky window records it as manually closed (`closed` in `local/windows.json`, kept across
  restarts) and does not immediately recreate it; a sticky layout that would open with every window closed opens
  them all
- Show All NotePanes clears manually closed sticky windows and opens every note window again
- `Command/Ctrl + T` creates a new sidebar session tab; `Command/Ctrl + N` remains available for new note/session
- The dashed `+` directly under the last sidebar session tab creates a new note/session in the current tabs window
- Sidebar tab close appears only on row hover and deletes a note/session when more than one session exists
- `Command/Ctrl + 1` through `Command/Ctrl + 9` activates the matching sidebar session
- `Command/Ctrl + Option/Alt + Left/Right` activates the previous/next sidebar session and wraps at the ends
- `Command/Ctrl + W` moves the current sidebar session to Trash in tab session mode instead of closing the primary
  window; the confirmation and the undo toast both say so
- Sidebar tab double-click starts inline rename
- Open as sticky (session tab menu) calls `notes:open-sticky`: in the tabs layout, the note gets its own sticky
  window, marked `detachedSticky`, and the app's `layoutMode` stays `tabs`. `layout-mode:get` answers `sticky` to
  that window, layout syncs in the tabs layout keep it open, `notes:activate` from the tabs window for its note
  brings it forward instead, and `layout-mode:update` to `tabs` from it closes it after its flush and shows the note
  in the tabs window. Entering the sticky layout makes it an ordinary sticky window

## BlockNote configuration

The renderer uses:

- `BlockNoteView`
- default BlockNote UI
- `portalElements={{ default: document.body }}`
- code block extension from `@blocknote/code-block`
- advanced table options
- data URL file uploads for local persistence

## Export and media

- Export is opened from one icon: its menu exports the open note as PDF or Markdown in one click, and Options... opens
  the Export window (`src/ui/ExportDialog.jsx`, run by `src/hooks/useNoteExport.js`): the open note, its folder or every
  note; PDF (light or current theme colours, A4 or Letter), Markdown (images inside the file or in a folder beside
  it; attached files always in that folder under the name their link shows, never as base64 in the text —
  `externalizeMarkdownAssets` in `electron/noteExport.cjs`; optional title/tags/dates front matter), HTML (one
  self-contained page) or an image; Copy as Markdown.
- An image export renders the note's HTML page in a hidden window and captures it whole (`renderHtmlToPng` in
  `electron/noteExport.cjs`, cut at 16000 px). A folder or every note exports Markdown or HTML, one file per note in a
  folder the user picks, notes in folders written into sub-folders, same titles numbered (`export:notes`). Notes
  that are not open are converted by a detached editor (`src/editor/noteConversion.js`).
- PDF export uses Electron `printToPDF` with print CSS that hides app chrome, in two steps: `export:print-pdf` prints
  while the note is laid out for print and keeps the PDF, the renderer puts the window back, and `export:save-pdf`
  then asks where to save it, so the save dialog never sits over the print layout.
- Both export paths temporarily remove app chrome/background styling so the exported content has no NotePane shell background.
- PDF export renders with NotePane Light's colours whatever theme is selected, its GitHub dark code blocks included, so
  exports stay printable and look the same in every theme; the selected theme returns afterwards.
- Image download is handled in Electron main so `data:`, `notepane-asset:`, `file:`, and `http(s):` image URLs can be saved through the native save dialog.
- Copy image puts the image pixels, not its URL, on the clipboard: Electron reads the URL through the same reader as download (`assets:copy-image`) and writes a native image; the browser preview writes a PNG `ClipboardItem` and hides the action when the async clipboard is unavailable.
- Image toolbar actions resolve the clicked image's block from its rendered `.bn-block-outer[data-id]`, because identical images share one asset URL.
- Image crop is renderer-side canvas processing; the cropped PNG is stored as an asset and replaces the block URL.
- A bookmark card's metadata comes from the main process through `bookmarks:fetch-metadata` (preload
  `fetchBookmarkMetadata(url)`, `electron/bookmarkMetadata.cjs`). Only http(s) addresses on public hosts are fetched:
  the host name is resolved and refused when any address is loopback, private, link-local, CGNAT, multicast or
  reserved, IPv4-mapped and NAT64 IPv6 included, and every redirect (at most four) is checked the same way. Each read
  stops after 5 s; a page is read up to 1 MB and parsed with a small regular-expression reader of `<title>`, the meta
  description and the `og:` tags. The preview image (PNG, JPEG, GIF, WebP or AVIF, up to 2 MB) is stored as an asset,
  so the card never hot-links it. The renderer writes the fetched fields without an undo step of their own. The
  browser preview has no bridge and shows the address alone. Clicking a card calls `window.open`, which main hands to
  `shell.openExternal` through `openExternalUrl`.

## Themes and Preferences panel

The app ships the original nine themes first, in picker order:

| Theme id | Name | Scheme |
| --- | --- | --- |
| `notepane-light` | NotePane Light (the default) | light |
| `notepane-dark` | NotePane Dark | dark |
| `catppuccin-latte` | Catppuccin Latte | light |
| `catppuccin-frappe` | Catppuccin Frappé | dark |
| `catppuccin-macchiato` | Catppuccin Macchiato | dark |
| `catppuccin-mocha` | Catppuccin Mocha | dark |
| `nord` | Nord | dark |
| `dracula` | Dracula | dark |
| `tokyo-night` | Tokyo Night | dark |

The picker then offers 41 themes adapted from TablePeek's catalog palettes not already present above; TablePeek's own two default themes are not offered, and a stored `tablepeek-dark` or `tablepeek-light` falls back by its `mode` to NotePane Dark or Light. Their window, sidebar, header, accent, text and status colours come from TablePeek's `web/src/palette.ts` and `web/src/themeCatalog.ts`. NotePane adjusts text where needed for readability, maps TablePeek's data type colours to editor colours, and uses a bundled Shiki theme with the same light or dark scheme for code blocks. Rosé Pine uses a stronger tint so its pastel note colours remain distinct. The original seven themes shared by both apps keep their existing NotePane palettes.

Last comes Neon Noir (`neon-noir`), NotePane's own: the dark neon noir Tern theme with the customisations in
`~/dotfiles/tern/themes/gyu.css` (Dracula's surfaces, the iTerm2 ANSI palette for the named colours, the `#287d8e`
teal of its active tab as the accent) and the Dracula code theme.

A theme is data in `electron/themes.json`: a `scheme`, a `palette` of 27 primitive colours (surfaces, lines, text,
roles, the nine named colours, code colours), a Shiki `codeTheme`, and `overrides`. `buildThemeTokens`
(`src/style/themeTokens.js`) derives every CSS custom property the stylesheets read from the palette; NotePane Light
and Dark use `overrides`, each with a recorded reason, to keep today's hand-tuned values exactly. The renderer sets the
tokens on the document root together with `data-theme-id`, `data-theme-scheme` and `color-scheme`, so BlockNote's
menus portalled to `document.body` inherit them. Stylesheets and components use tokens only (see Colour check). The
scheme is internal: it drives tone matching, BlockNote's `theme` prop, `color-scheme` and the wordmark, which keeps its
brand colours in every theme (the light PNG for light themes, the dark PNG for dark themes).

The theme is chosen in Settings > Appearance ("The colors of every window, light or dark."): a radio group of
preview cards, each a small window drawn in that theme's colours. Clicking a card, or moving with the arrow keys,
applies the theme at once in every open window, sticky windows and their portalled menus included, through the
`app-theme:update` and `app-theme:changed` IPC broadcast. There is no light/dark toggle: the former Light/Dark switch,
its `toggleThemeMode` command and its `Command/Ctrl + Shift + L` shortcut are gone, and `Command/Ctrl + Shift + L` is
left unbound. A stored custom binding for the removed command is dropped on load.

Colours the user paints are stored unchanged and shown through tone matching (`src/style/toneMatch.js`): the hue is
kept, and lightness and chroma move into the theme's own range, measured from its palette. A sticky window surface
becomes a quiet tint; a session tab fill does too on light themes, and on dark themes becomes a bright pastel in the
tone of the theme's named colours, like NotePane Dark's tabs. A small mark such as a search result dot takes the tone
of the theme's named colours, and whites, greys and blacks map onto the theme's neutral surfaces. Text on a painted
colour is the theme text colour that reaches 4.5:1, or black or white when neither does. NotePane Light and Dark skip
tone matching and show the pastels as they are, the contrast fallback being their only change. Preferences swatches
and the colour panel preview show the tone-matched colour. Named editor colours (the formatting menu's text and
background colours) are stored by name and take the theme's named colours directly.

A session tab is plain until its note has a colour of its own: an outline, faintly filled on hover and when open
(`.session-tab-row.is-plain`), and its search result dot is an empty ring. A sticky window without a colour still shows
the pastel of its place in the stored note order. Once a session has an accent colour, the tab's active, inactive, and
hover backgrounds are derived from it, tone-matched to the current theme, and the title text color is calculated from
the effective background so the tab remains readable in every theme. The colour panel's "No color" swatch clears it.
Full-window custom background colors are deliberately not supported
because they conflict with editor-level colors such as text color, code background, code text, and user authored
inline colors.

Code blocks are highlighted with the theme's Shiki theme: GitHub dark in NotePane Light and Dark, and the matching
bundled theme in the others. A theme change re-highlights the open code blocks without saving the note or touching
undo history.

A code block's background is `--sticky-code-surface` (`codeSurfaceColour` in `src/style/themeTokens.js`), the same for
highlighted and plain blocks: the code theme's background where it already stands 0.06 OKLab lightness from the page,
otherwise the page raised towards the code text by just enough. Most themes paint code on their page colour, which
left a block marked only by its edge. The raise never takes the code text below 4.5:1, or below what it already reads
at on the page, so Everforest Light, Solarized Dark and Light and Material Lighter stand apart by less or only by the
edge. NotePane Light keeps GitHub dark's `#24292e`, and NotePane Dark takes GitHub dark dimmed's `#2d333b`. Only the
block paints: the `pre` inside is transparent, so the block's 1px inset edge shows on every side.

The theme is global for the whole app. Switching sidebar sessions or opening another sticky window does not change it.
The main process passes the theme id in each new window's URL, and the renderer applies the theme before React mounts,
so a window opened under a dark theme never shows a light frame. On Windows, where windows are opaque, the window
background colour is the theme's window colour; on macOS and Linux windows stay transparent.

Settings is opened from the sidebar footer button, the app menu's Settings… item, or `Command/Ctrl + ,` and keeps app-wide/default settings:

- app theme
- default editor font family and size for newly created sessions
- keyboard shortcut reference

Settings opens in the tabs window only, because a sticky window is too small for it. The menu item is disabled in the
sticky layout, a window that turns sticky closes Settings, and the shortcut does nothing in a sticky window.

Session tab color is a per-session setting opened from each session tab's right-click context menu:

- circular hue/saturation wheel
- brightness/value slider that remains unchanged when hue/saturation changes
- opacity slider for the sidebar tab accent alpha channel
- eyedropper integration through the browser `EyeDropper` API when available
- editable HEX/HSL/RGB/LCH fields
- HEX/HSL/RGB/LCH copy buttons

The selected or typed accent color is parsed back into the target session's `theme.tabTextColor`.
The opacity slider is parsed back into the target session's `theme.tabTextOpacity`.
Sticky-mode settings use the same fields for the sticky background, so returning to Tab session mode
keeps the selected color/opacity on that session tab.

## Sticky chrome boundary

Sticky styling is applied outside the BlockNote editor:

- `.sticky-header` shows the note's display title, centred and not editable, and the save status in tab session
  mode. Both are text only, so the header stays one drag region. The status follows `onSaveStateChanged` from
  `useNotePersistence`: `saving` when a write starts, `saved` after it lands, `failed` for each failed attempt.
- `.sticky-header` contains editable title in sticky mode.
- `.sticky-header` contains the sidebar toggle or title, drag strip, and mode-specific action controls.
- Sticky mode uses a shorter header.
- The sticky header exposes a gear button that opens per-sticky window settings for background color/opacity, pinning, layout, and editor controls.
- Sticky mode calculates text, border, code, and table colors from the current sticky background to keep contrast readable, and fits each title bar icon tone that would show below 3:1 on it (`getStickyShellStyle` in `src/style/themeStyles.js`).
- The session tab context menu exposes per-tab color/opacity settings in Tab session mode.
- The export control uses a share-style icon and opens PDF/Markdown choices and the Export window.
- `.sticky-header` is the only drag region.
- `.sticky-editor-surface` is explicitly `no-drag`.
- Sidebar controls, header toggle, and image tools are explicitly `no-drag`.
- Clickable controls use pointer cursor, small hover animation, and delayed shortcut tooltips. A `data-tooltip` target with `data-tooltip-overflow` (a selector of its label, or empty for itself) shows its tooltip only while that label is cut short (`src/ui/AdaptiveTooltip.jsx`).
- A scrolling list with the `scroll-fade` class (`src/styles/tokens.css`) fades out at an edge with more beyond it, driven by its own scroll position.
- BlockNote floating UI still portals to `document.body`.
- BlockNote block internals are not restyled.
