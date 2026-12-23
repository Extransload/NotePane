# Features

## Desktop

- Multiple sticky windows
- Tab session mode: one primary window with sidebar note/session tabs
- Sticky mode: each session opens as an individual sticky window
- Switching into Sticky mode arranges sessions as compact sticky-note windows
- Switching between Tabs and Sticky mode shows a short loading cover ("Opening sticky windows" / "Switching to
  tabs") over the current windows until the other layout's windows have drawn their notes; then they fade in, one
  after another, as the old ones fade out, so no window ever appears blank or half drawn (at once, without fades,
  under reduced motion)
- Closing an individual sticky window keeps it closed until Show All NotePanes or another Sticky-mode entry
- Sticky mode windows have per-session pastel color, opacity, pinning, layout, and editor controls in a header settings modal
- Sticky color/opacity carries back to the sidebar session tab color when returning to Tab session mode
- Custom NotePane shell
- Padded draggable header that shows, in tab session mode, the open note's title centred (the sidebar tab's text,
  following a rename) and its save status at the right: "Saving..." while a write is in flight, a muted "Saved" that
  fades after a moment, and "Not saved - retrying" in the danger colour while writes fail
- Editable title in sticky mode header
- Session rename by double-clicking a sidebar tab
- Hover-only session delete button in the sidebar tab row
- Below 760px of window width the tabs sidebar turns compact by itself and returns when the window is wider again;
  the show/hide choice made in a wide window is kept, and one made in a narrow window lasts until the window crosses
  the breakpoint
- 51 app themes: NotePane Light (default) and NotePane Dark, Catppuccin Latte, Frappé, Macchiato and Mocha, Nord,
  Dracula and Tokyo Night, then 41 palettes adapted from TablePeek's theme catalogue (TablePeek's own two themes are
  not offered; a window that had one takes NotePane Light or Dark), and Neon Noir: the dark neon noir Tern theme as
  customised here (Dracula's surfaces, the iTerm2 palette, a teal accent)
- Theme picker in Settings > Appearance: preview cards that apply the theme at once to every window;
  All / Light / Dark chips and a name filter narrow the cards, and arrow keys move within the cards shown
- Every colour comes from the selected theme, code block syntax colours included
- Flat surfaces: menus, toolbars, the colour panel, sticky settings, toasts and the search palette draw one soft
  outer shadow and the theme's border, with no glass highlight along their top edge; buttons and the header are flat
  too
- Session and sticky colours are shown in each theme's tone (tone matching): the hue is kept, the stored colour never
  changes, and text on it stays readable
- No light/dark toggle and no light/dark shortcut; `Command/Ctrl + Shift + L` is unbound
- Settings window via sidebar footer button, native app menu, or `Command/Ctrl + ,`: a floating window like Tern's,
  with a search field and a page for each part of the app a setting changes, grouped under App (General, Appearance,
  Window, Sidebar, Editor, Search, Keyboard) and Data (Trash, Backup); it opens on its first page (General), and the
  version sits at the foot of the sidebar. The keyboard works it as Tern's does: up and down move a ring from setting
  to setting, left and right change page, Return or Space flips, steps or opens the ringed setting, typing searches,
  Escape steps back (out of a field, clears the search, then closes), and Tab stays inside the window. Search (`Command/Ctrl + F` while open) finds any setting, by its old name too, and
  opens its page with the row highlighted; holding the eye button hides the window to show the app behind it. Old
  page ids open where their settings went (About → General, Fonts → Editor, Background → Window, Tabs → Sidebar)
- Settings › General: Updates (the running version, with the Electron and Chromium versions in the desktop app;
  **Check for updates**, with a status line: checking, up to date, "NotePane x.y.z is available", "installs when
  NotePane quits" on Windows, "Update checks run in the installed app" in development, test builds and the browser
  preview, or "Could not check for updates" with the reason; Download updates automatically; What's new with a
  **Release notes** link to the GitHub releases page) and Startup (Show intro on launch)
- Settings › Appearance: Theme (the theme picker), Style (accent color and corner shape) and Interface (the font of
  the sidebar, menus and Settings)
- Settings › Window: Background (None, Color, Gradient or Picture, with its color, gradient or picture, fit and
  position, then blur, brightness, saturation, tint and dim in dark mode); once there is a background, Glass, the
  window over it as Tern sets it: Material (Solid, Frosted or Clear), one Opacity for every area (menus and Settings
  stay at least 80%), a Menu blur of their own (24px by default, 0 for clear: the note under an open menu, the search
  palette or Settings blurs instead of showing through sharp; the dim behind Settings and the palette fades by its
  colour, so the blur holds from the first frame, and a block's handles never show over them), Border, and Text glow
  (a soft halo behind text while the background shows through, on by default); and Sticky notes (show the background
  behind sticky notes)
- Settings › Sidebar: Tabs (style, height, corners, border, and its colour unless None), Colors as in Tern for tabs
  without a colour of their own (the tab bar, the active tab and the inactive tabs; More colors adds the text of
  each, which reads well on its fill unless chosen, fill opacity and a blur, and is open whenever one of them is
  set), Note colors (new tab colour, None or In order, and note color intensity) and Show (tab numbers, tab
  shortcuts). Turning numbers or shortcuts off gives their room to the title; the close button then shows at the
  tab's right end on hover
- Settings › Editor: a preview, then Text (font, size, line height, letter spacing, paragraph spacing), Headings
  (Same as text, Serif, Display, Rounded or any installed font; weight), Code (System monospace, Menlo, JetBrains
  Mono, Courier or any installed font, monospace names first; size, ligatures), Layout (text width, table of
  contents) and Typing (smooth caret). Each Font row, and the Interface font on Appearance, is the same searchable
  menu (presets first, then the installed fonts, each shown in its own face)
- Updates on a Mac as in TablePeek: a newer release is offered first, as "Update to x.y.z" in a pill in the tabs
  window's header and as **Download** on Settings › General (the sticky layout asks in a dialog); nothing downloads
  until one is clicked, unless Settings › General › **Download updates automatically** is on (off by default; turning
  it on takes a release already on offer). The pill then fills with the download ("Downloading 42%", then "Checking
  update…"); General shows the same with the size and a progress bar. Then **Restart to update** shows in both
  (the sticky layout asks again): it saves the notes, quits, swaps the new app in and opens it, the pill filling again
  while it restarts. A failed download says so and opens the release page; a copy run from the disk image or a folder
  it cannot write offers that page instead
- Settings > Keyboard lists every command as a 40px table row: name, on/off switch, the keys (click to record
  new ones) and Reset
- Default editor font family for every session; there is no font size setting, text size follows the app zoom
- App zoom with `Command/Ctrl + =`, `-` and `0`, from 50% to 200%: every window zooms together, a gauge shows the zoom
  between its smallest and largest step, and the zoom persists
- Right-click session tab context menu, opened at the pointer and kept inside the window: Rename (inline rename),
  Duplicate (a new session with the same content, colour and "<title> copy" as its name), Open as sticky (desktop
  tabs layout: the note opens in its own sticky window while the app stays in tabs; its tab then brings that window
  forward, and switching the window to tabs puts the note back), a row of one-click tab colours (No color and the
  six pastels), Color… for the full colour panel, and Move to Trash with its confirmation. The arrow keys reach a
  menu the pointer opened (Up and Down, Home and End), and closing it gives focus back to where it was
- Session tabs are plain (an outline) until given a colour; the colour panel offers the six pastels, "No color" to
  clear it, and a background/accent wheel with automatic contrast text
- Tab color wheel
- Color brightness/value slider that is preserved when the wheel color changes
- Color opacity slider for the sidebar tab accent
- Eyedropper for session tab color when the runtime supports the browser `EyeDropper` API
- Editable HEX/HSL/RGB/LCH session tab color values
- Copy buttons for HEX/HSL/RGB/LCH session tab color values
- New note/session: `Command/Ctrl + T` or `Command/Ctrl + N`
- New sidebar session: the `+` at the top of the sidebar, or a right click on the sidebar's empty space (New session,
  New folder)
- Profile button at the top of the sidebar, as in Tern: the Google account's picture while sync is on (else the first
  letter of its name, or a person). It opens the account and app menu: who is signed in, Sync now or Turn on sync…,
  New session, New folder, Search notes, AI chat (while AI is on), Version history, Import Markdown…, Trash, Settings
  and What's new
- Switch sidebar sessions: `Command/Ctrl + 1` through `Command/Ctrl + 9`
- Previous/next sidebar session: `Command/Ctrl + Option/Alt + Left/Right`, wrapping across the first and last tabs
- Close current tab in tab session mode: `Command/Ctrl + W`
- Show all sticky notes: `Command/Ctrl + Shift + 0`
- Cycle sticky windows: `Command/Ctrl + Backtick`
- Toggle always on top: `Command/Ctrl + Shift + P`
- Toggle Tab/Sticky mode: `Command/Ctrl + Shift + T`
- Open export menu: `Command/Ctrl + Shift + E`. The menu opens at the sidebar's export button, or under the right
  end of the header when the sidebar is not shown, and the formatting toolbar of a text selection hides while it is
  open and comes back after
- Delayed hover tooltips for clickable controls
- Short entrance motion: menus, popovers and the colour panel fade in (the slash menu and NotePane's own menus also
  slide a few pixels from their anchor), the sidebar slides between its width and the compact rail, Preferences and
  search fade in, and a switched note fades in. The motion is off when the system asks for reduced motion and in
  print and export
- Short exit motion for NotePane's own overlays: the session tab and export menus, dropdowns, the colour panels,
  dialogs (Preferences, sticky settings, the trash and close confirmations, Markdown import, version history, crop),
  the search palette, the find bar, tooltips and the zoom gauge fade back toward where they came from, and a backdrop
  fades with its dialog. While it leaves, an overlay takes no clicks or focus and is hidden from assistive technology;
  with reduced motion it is removed at once. BlockNote's own menus close with a shorter fade (Editor motion, below)
- Toasts spring up from the bottom and sink away. A toast that replaces another, such as an export finishing, changes
  its text and dot colour in place. The undo toast shows the time it has left on a thin bar, and any toast waits while
  the pointer or keyboard focus is on it
- Buttons press in slightly, menu items and list rows ease their hover colour, the zoom gauge springs in and glides
  between steps, and picking a theme in Preferences cross-fades that window to the new colours (other windows switch
  at once, and no window fades on its first paint)
- A reload (Cmd/Ctrl+R) keeps the window's colours: the new page paints the shell's last background and corners from
  its first frame, and the whole app fades in once the note shows (at once with reduced motion); a start slower than
  a moment shows a small spinner
- Shortcut labels read the same everywhere NotePane shows them (Settings, tooltips, slash menu badges, the
  formatting toolbar's merge and colour buttons): `⌘⌥⇧1` on a Mac, `Ctrl+Alt+Shift+1` elsewhere
- Sidebar footer actions (version history, export, Settings, layout, editor width) share one muted chrome tone;
  the theme's accent marks only the button under the pointer and a pressed toggle
- Window bounds persistence
- Editor area is explicitly non-drag so BlockNote mouse interactions remain intact
- Single share-style export icon: PDF or Markdown in one click, and Options... for the Export window (the open note,
  its folder or every note; PDF, Markdown, HTML or a PNG image; colours, page size, images beside the file, front
  matter; Copy as Markdown)
- PDF export hides app chrome and sticky background
- PDF export renders with NotePane Light colours unless the current theme is chosen in the Export window
- Folders in the tabs sidebar: New folder (from the command palette or a tab's menu), collapse and expand, rename,
  delete (notes move out), move a tab from its
  menu, by dropping it on a folder header, or by dragging it over another group's tabs (above the first tab, or onto
  an ungrouped tab, takes it out of its folder), new note in a folder; tab numbers and `Command/Ctrl + 1..9` follow
  the visible order; a folder name cut short shows in full in a tooltip
- Up and Down move the keyboard through the tabs and folder headers, Home and End to the ends, and the focus ring goes
  round the whole tab; renaming a tab keeps its number and title in place
- Switching sessions swaps the note in place: nothing in the sidebar or the editor fades in again. Opening a note puts
  the caret at its end and changes nothing in it, as opening a Notion page does, and a selection already made in it stays
- Tags on notes: chips above the first block, added with suggestions; a tag opens the search palette filtered to it.
  The palette (`Command/Ctrl + P`) filters by `#tag` and `folder:Name`, with folder and tag chips. A sticky window
  shows the tag row only once its note has tags

## Editor

BlockNote handles editor interaction directly.

- `/` slash menu
- `Enter` creates the next block
- `Shift + Enter` creates a line break inside the current block
- Side menu
- Drag handles
- Block drag/drop
- Block nesting
- Formatting toolbar
- Link toolbar, as in Notion: pointing at a link, or putting the caret inside one, shows a small box under it with the
  link's address on one line (cut short with an ellipsis; the full address is its tooltip, and clicking it opens the
  link), Copy (puts the address on the clipboard and briefly shows a check) and Edit, whose form changes the address
  and the text and has Remove link
- Table handles: a row or column handle selects its whole row or column, outlined as one rectangle, and opens
  Notion's menu: header row or column switch (first row or column), colour, insert above/below or left/right,
  duplicate (tables without merged cells), clear contents and delete
- A table handle's row or column goes with Delete or Backspace while its menu is open, and one Cmd+Z brings it
  back; cells selected another way, even a whole row, only have their contents cleared
- Tab moves to the next table cell; in the last cell it adds a row and moves to its first cell, as in Notion, and
  one Cmd+Z takes the row away
- Pasting plain text of several lines makes a block of each line, as in Notion, and blank lines make none; text that
  reads as Markdown (a list, a table, a heading) pastes as Markdown, and in a code block the lines stay in the block
- Escape widens the selection a step at a time, as in Notion: the caret in a table cell selects the cell, then its
  row, then the table; the caret or text in any other block, a code block included, selects that block; and Escape on
  a selected block leaves nothing selected. The editor keeps focus until that last step, which lets go of it, so
  Cmd+Z there waits for a click back in
- Table block menu (six-dot handle): fit to width (to the text column), header row and header column switches
- Column resizing, as in Notion: dragging a column border changes only that column, and the table is as wide as its
  columns add up to, narrower than the text column too. A new table fills the text column until its first resize,
  which keeps every other column at its drawn width; one Cmd+Z undoes a resize
- Wide tables, as in Notion: a top-level table whose columns add up to more than the text column keeps its left edge
  on the column and grows right, up to 24px short of the editor's edge (and short of the table of contents rail),
  before it scrolls. Tables in columns, lists and toggles stay inside their block
- Editor motion: a toggle's children open and close with their height and the chevron turns; blocks you create
  (Enter, the slash menu, a paste, a drop) rise in once, and a loaded or switched note does not; blocks moved by drag
  and drop or `Command/Ctrl + Shift + Up/Down` glide to their new place; a checklist box pops when it is ticked. The
  slash menu, the formatting and link toolbars, the six-dot block menu and the table handle menus close with a short
  fade that takes no clicks. All of it is off under reduced motion and in print and export
- Smooth caret (Settings > Editor, on by default): the caret is drawn in the theme's accent and glides to each new
  place in 45ms as you type or move it, stays solid while it moves and blinks once it rests. A click, a scroll or a jump
  of more than three lines moves it at once, and so does every move under reduced motion. A text selection, a selected
  block or cell, Korean and other IME composition, print and export use the native caret. While blocks move after an
  edit (a list item nesting or leaving its list, a new block rising in), the caret moves with the text. It stays on a
  table cell's text as a wide table scrolls sideways and is not drawn where the table has scrolled that text out of
  view; at a line's soft wrap it sits where the native caret would, at the line's end after `End` or `Command + Right`
- Toggles and checklists keep the caret in sight: closing a toggle over the caret moves it to the end of the toggle's
  title, `Backspace` at the start of the line below a closed toggle joins that line to the title (its hidden lines
  stay), `Delete` at the end of a closed toggle's title joins the block after the toggle, never a hidden line, and
  does nothing when a divider, a table or nothing follows, and ticking a checklist box leaves the caret where it
  was, so typing goes on there
- Launch intro (Settings › General › Startup, on by default): as the app opens in Tabs mode, three windows fly in from
  round the window and stack into the NotePane mark, its box is drawn round them and filled, and the name is written
  out, for about three seconds, over the window's own colour: the app does not show until the intro clears. It plays
  once per launch, never in a sticky window, a later window or a reload, and never under reduced motion. Any key or
  click clears it and still reaches the app
- The six-dot block menu stays inside the editor: when the sidebar leaves no room on the handle's left, it opens on its
  right
- `Command/Ctrl + A` selects all editor blocks
- `Command/Ctrl + X` cuts/removes the current block when no text is selected
- Search notes: `Command/Ctrl + P` searches titles and bodies of every note outside Trash and opens the chosen note at its first match.
  The palette is as tall as its results, up to 70% of the window, and scrolls past that with the keyboard selection
  kept in view, its edges fading where more lies beyond (as the tabs sidebar's do); each result shows its match count
  ("7 matches") and when the note was last edited ("5 min. ago"), and a title cut short shows in full in a tooltip.
  Like Tern's palette it has scopes, Notes, Commands, Folders and Tags: Tab and Shift+Tab move between them, and so
  do the side arrows while nothing is typed; `>` goes to Commands and Backspace on an empty query back to Notes. With
  nothing typed, Notes lists the open note, then the rest by last edit, and Commands lists recent commands, then all
  of them by group. Enter opens, runs, or lists a folder's or tag's notes; `Command/Ctrl + Enter` opens a note in a
  sticky window; Escape clears the query, then closes. A footer says what the keys do for the row in hand
- Settings › Search › Search palette: Width (520–1040px, 720 by default), Height (40–90% of the window, 72),
  Text size (12–18px, 14; the query is 2px larger and rows grow with it) and Position (Top or Center), each with
  its reset
- Commands in the same palette, by group, with their keys: Note (new, rename, duplicate, colour, find, version
  history, import Markdown, open as sticky or pin, Trash), Go to (next and previous note, move the note up or down,
  focus the note), Folders (new, move the note in or out, collapse or expand each), AI, Export, View (sidebar,
  layout, table of contents, text width, zoom), Settings (each page) and Theme. Typed words in Notes also list up to
  four matching commands under the notes
- The shortcut that opens the search palette, Settings, the find bar or the export menu closes it again
- Find in note: `Command/Ctrl + F` highlights matches, steps with `Enter` / `Shift + Enter`, and expands collapsed toggles that hold the current match
- Lists typed as text continue on `Enter`: a line starting "a) ", "b. ", "(c) ", "2) ", "(3) ", "iv) " or "(IX) "
  gets the next marker, Roman numerals in either case included; a lone "i) " under "h) " is a letter and one that
  starts a list is a numeral. `Enter` on a bare marker ends the list, and `Escape` right after `Enter` takes the new
  marker back
- Nested list markers follow Notion: bullets •, ◦, ▪ and numbers 1., a., i., then over again; bullets, numbers and
  toggle arrows sit at the middle of their text's first line, toggle headings included
- The table of contents rail opens over the note without moving its text
- Editor typography control with searchable font family dropdown and installed macOS font discovery where supported

## Blocks

- Paragraph
- Heading
- Toggle Heading
- Quote
- Callout: a box with an icon and nested blocks, from the slash menu (`/callout`) or the block menu's Turn into;
  Enter adds a line inside, Enter on an empty last line leaves it, and
  Backspace at the start of a line joins it to the text above inside the box. The
  icon comes from an emoji picker (filter, recent, random, categories) or an uploaded image, can be removed, and is
  edited from the icon or the block menu's Edit icon. A new callout starts with the icon (or no icon) and background
  colour last given to a callout, kept in the editor preferences; the first one has 💡 and the default colour.
  A block dragged onto a callout's line or padding lands in its body. A pasted callout keeps its own icon, colours
  and body: on an empty line it takes the line's place, at the start of a line it goes above it, in the middle it
  goes between the line's two halves, and in a callout's own text first in its body. Markdown export writes a quote
  that opens with the icon; pasting such a quote (one whose first line starts with an emoji and a space) back gives a
  callout again, without its colours
- 2 columns: two columns of blocks side by side, from the slash menu (`/columns`), outside a column only. Dragging
  the gutter between them resizes them in one undo step, and the ratio is saved with the note. Backspace at the start
  of a column stays in it; in an empty column it removes the column, and the other column's blocks stay in place. A
  marquee inside a column selects its blocks; one that also touches a block outside selects the whole layout.
  Markdown export writes the columns' blocks one after another
- Bookmark: a card for a web page with its title, description, site name and preview image on the right, from the
  slash menu (`/bookmark`, then paste an address and press Enter) or the six-dot menu's Turn into bookmark on a
  paragraph that is exactly one link. Pasting an address into an empty paragraph still gives a link. Clicking the card
  opens the page in the browser. The desktop app reads the page and keeps the preview image as a local asset; the
  browser preview shows the address alone. Markdown export writes `[title](url)`
- Bullet List
- Numbered List
- Check List
- Toggle List
- Code Block: as in Notion, its tools show only while the pointer is on the block: the language, whose menu has
  a search field (the arrow keys and Enter, or a click, pick a language; Escape closes it), Prettify for a language
  with a formatter, and Copy. A new code block starts in the language last picked from that menu (JavaScript until
  one is); a language written after the three backticks still wins. Prettify formats, offline and inside the app:
  JavaScript, JSX, TypeScript, TSX, JSON, JSON with Comments, CSS, PostCSS, SCSS, Less, HTML, Vue, Vue HTML,
  Markdown, MDX, YAML, GraphQL, PHP, XML, Svelte and GLSL (Prettier and its plugins); C, C++, Objective C, Java
  and C# (clang-format); Python (Ruff); Lua (StyLua); Shell (shfmt); LaTeX (tex-fmt); Rust (rustfmt); Swift
  (swift-format); Ruby (Syntax Tree); SQL (sql-formatter); Sass (sass-formatter); and JSON Lines, one value per
  line. Each formatter loads the first time its language is prettified. Code a formatter cannot parse stays as it
  was and the button shows Failed. Plain Text, RegExp, Mermaid, Ruby Haml, Pug, Julia, R, Haskell, Scala, Kotlin,
  WebAssembly and WGSL have no Prettify (the reasons are `CODE_LANGUAGES_WITHOUT_FORMATTER` in
  `src/editor/codeFormatting.js`). Backspace at the start of a code block, or Delete in an empty one, leaves the
  block; Escape selects it, and Delete or Backspace then removes it. Enter starts the new line at the indent (spaces
  or tabs) of the caret's line, as in Notion, and Enter on two blank lines at the end leaves the block
- Divider: a thin rule from `/divider`, or from `---` or `***` typed on an empty line; the caret moves on to
  a line below it. Backspace on the empty line below selects it and Backspace again deletes it. Markdown writes it as
  `---` and reads `---`, `***` and `___`
- Equations, rendered with KaTeX in the theme's text colour: an inline equation (`/inline equation`) inside the text,
  edited in a small popover opened by clicking it, where Enter or Escape commits and an emptied one is removed; and a
  block equation (`/block equation`) in display mode, whose TeX editor opens on a click, keeps Enter as a new line
  and commits on Escape or when focus leaves it. A source KaTeX cannot parse shows as that source in the theme's
  error colour. Markdown writes `$...$` and `$$` blocks, and pasting or importing reads them back; `$5 and $10`
  and code stay text
- Table
- File
- Image
- Video
- Audio

## Media tools

- One menu holds every action of an image, video, audio or file block. Right-clicking the block opens it at the
  pointer; as in Notion, a small ⋯ button ("More actions") opens the same menu under the button (Enter or Space opens
  it from the keyboard with its first item focused, the arrow keys move, Escape closes it and returns focus to the
  button). There is one ⋯ at most: on the block whose menu it opened, else the block under the pointer (also after the
  note scrolls under a still pointer), else the selected block. It sits inside the visible picture's top-right
  corner, 8px in, whatever the picture's size or wherever layout moves it (for a file, audio, or a picture shown as a
  file line, at the right end of the block row). Clicking a media block shows no formatting toolbar
- As in Notion, pressing on an image, video or file block's picture (a video's above its controls), file name or caption,
  or an audio block's caption, and dragging moves the block: the same drop line, drop targets (between blocks, into a
  column, into a callout) and one Cmd+Z as a drag by the six-dot handle. A press that moves only a few pixels is a click
  that selects the block. The video and audio controls, the image resize handles and the ⋯ button keep their own press
  and never start a move
- The menu, in groups: Open (in the default app, or the browser for a web address), Preview (images and videos, shown
  large in the window), Show in Finder (a linked local file) · Caption and Rename... (edited in place in the menu:
  Enter keeps the text, Escape leaves it), Replace... (BlockNote's upload and embed panel), Crop... (images), Show
  preview / Hide preview (images and videos: the picture or player, or a file line in its place) · left/centre/right
  alignment (images and videos) · Save As..., Copy Image (images), Copy Link or Copy File Path (web and linked
  files) · Delete. The formatting toolbar of a text selection steps aside while the menu is open
- Save As... uses the desktop save dialog
- Crop... replaces the image block's picture with a cropped PNG, and cropping again starts from the original

## Sync

- Optional, off until Settings › Sync › Connect Google account; the app works the same without it
- Encrypted on the device and stored in a hidden NotePane folder of the user's own Google Drive (`drive.appdata` scope
  only); there is no NotePane server. By default the Google sign-in opens the notes on a new device; Settings › Sync ›
  Extra protection locks them with a 24-character recovery code only the user keeps (a new key too), so neither
  Google nor anyone in the Google account can read them, and turns back off to the sign-in
- Edits to different blocks of a note merge; the same block changed on two devices keeps every version, with a
  side-by-side Compare and Keep all / Keep only this version
- Changes from other devices light up in the open note and mark their sidebar tab; uploads wait for a pause in typing
- Notes deleted for good elsewhere stay 30 days in Settings › Trash › Deleted on other devices; a large batch of
  deletions waits for confirmation
- How it works: `docs/superpowers/specs/2026-12-02-remote-sync-design.md`; how to use it: `docs/usage.md`

## Local storage

The user data folder holds one file per note in `workspace/notes/` and per folder in `workspace/folders/`, this
device's settings and window state in `local/`, `notes.json` as a copy older app versions can still open,
`note-history.json` for version history, and pictures and files in `assets/`. The first start after the update keeps
the old `notes.json` as `notes.pre-split-<time>.json`.

Stored fields:

- note id
- BlockNote document JSON
- markdown fallback
- window bounds
- always-on-top flag
- app-wide tabs window state: `tabsWindow.alwaysOnTop` and `tabsWindow.bounds`, apart from every note
- note title
- app-wide theme: `appTheme.themeId`, one of the theme ids in `electron/themes.json`, with `appTheme.mode` (`light` or `dark`, the theme's
  scheme) kept so older versions fall back to the matching NotePane theme
- app-wide layout mode: `layoutMode`, either `tabs` or `sticky`
- app-wide editor defaults: default font family
- app-wide zoom: `editorPreferences.appZoom`, one of the zoom steps from 0.5 to 2
- optional sidebar tab accent color
- optional sidebar tab accent opacity
- per-note editor font family
- timestamps
