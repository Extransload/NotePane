# Usage guide

[Back to README](../README.md)

The shortcuts below use the default macOS bindings: `⌘` is Command,
`⌥` is Option, and `⇧` is Shift. On Windows, use Ctrl for Command and Alt
for Option. Configurable shortcuts can be changed in Preferences.

### Sessions and windows

| Shortcut | Action |
| --- | --- |
| `⌘T` / `⌘N` | New session |
| `⌘1` … `⌘9` | Jump to a session |
| `⌘⌥←` / `⌘⌥→` | Previous / next session, wrapping at the ends |
| `⌘W` | Close the current session tab |
| `⌘⇧[` / `⌘⇧]` | Move the current session along the sidebar |
| `⌘⇧B` | Show or hide the sidebar |
| `⌘⇧T` | Switch between Tab sessions mode and Sticky windows mode |
| `⌘⇧0` | Show every sticky window again |
| `` ⌘` `` | Cycle sticky windows |
| `⌘⇧P` | Keep the current window above others |

### Writing

| Shortcut | Action |
| --- | --- |
| `/` | Open the block palette |
| `Enter` / `Shift+Enter` | New block / line break inside a block |
| `⌘A` | Select the whole note; in a table, the cell text, the cell, the table, then the note; in a code block, its code |
| `⌘P` | Search every note and jump to a match |
| `⌘F` | Find in the current note (`Enter` / `⇧Enter` to step, `Esc` to close) |
| `⌘X` | Cut the current block when nothing is selected |
| `⌘⇧W` | Toggle the wide canvas |
| `⌘⇧O` | Table of contents |
| `⌘↩` | Move focus back into the editor |

### Appearance and output

| Shortcut | Action |
| --- | --- |
| `⌘,` | Settings |
| `⌘⇧E` | Export menu |
| `⌘=` / `⌘-` / `⌘0` | Zoom the whole app in, out, or back to 100% |

Zoom works like Notion's: every window scales together, from 50% to 200%, and
the zoom is kept after a restart. While you zoom, a gauge at the top of the
editor shows where the zoom sits between the smallest and the largest step.

Choose the app theme in Settings > Appearance. 51 themes are
available: NotePane Light (the default), NotePane Dark, Catppuccin Latte,
Frappé, Macchiato and Mocha, Nord, Dracula and Tokyo Night, then 41 more
palettes such as Aura, Ayu, GitHub, Gruvbox and Rosé Pine, and Neon Noir. Click a card, or
move between cards with the arrow keys, and the theme applies at once to every
window. There is no separate light/dark toggle and no light/dark shortcut:
pick a light or a dark theme instead.

Settings (`⌘,`) has a page for each part of the app: General (updates and the
intro at launch), Appearance (theme, accent color, corners and the interface
font), Window (a background and the glass over it), Sidebar (the tabs and their
colors), Editor (the note's fonts, text width, table of contents and caret),
Search (the size and place of the `⌘P` palette), Keyboard, Trash and Backup.
The field at the top of its sidebar finds any setting by name.

Per-session colour is set from a tab's
right-click menu, with a colour wheel, opacity, an eyedropper where the
browser supports it, and editable HEX/HSL/RGB/LCH values. That colour becomes
the sticky window's background in Sticky windows mode and returns to the tab in Tab sessions
mode. Each theme shows it in its own tone, keeping the hue and keeping the
text on it readable; the colour you picked is stored unchanged, so switching
themes never loses it.

Export produces a PDF of the note with all app chrome removed, or an editable
Markdown file. A PDF uses NotePane Light's colours whatever theme is selected.

### Sync across devices

Sync is off until you turn it on, and NotePane works the same without it. It keeps every Mac and PC you use in step
through a hidden NotePane folder in your own Google Drive. NotePane has no server and never receives your notes
([privacy policy](https://extransload.github.io/notepane/privacy/)).

**The first device.** Settings › Sync › **Connect Google account** opens Google's sign-in in your browser. NotePane asks
only for its own app folder, not the rest of your Drive.

**Every other device.** Connect the same Google account, and the notes of both devices are combined; nothing on either
side is deleted.

**Extra protection.** Notes are encrypted in Drive, and by default your Google sign-in is what opens them on a new
device, so someone who gets into your Google account, or Google itself, could read them. Settings › Sync ›
**Extra protection** locks them with a 24-character **recovery code** only you keep instead: save or copy it and tick
"I saved my recovery code somewhere safe". Every other device asks for the code once, and so does each new one; a
connected device shows it again under **Show code**. Turning it on also changes the key. Lose every device and the code,
and the notes in Drive can't be read. Turning it off goes back to the Google sign-in.

**While you work.**

| You see | It means |
| --- | --- |
| A cloud in the window header, turning blue | Your edits are going up. They wait until you pause typing |
| The same cloud turning purple, then a green check | Changes from another device came in and are saved here |
| Lines lighting up purple in the open note | Those lines just came in from another device |
| A purple dot on a sidebar tab | That note changed on another device; open it to see what lit up |
| A struck-through cloud | You are offline; edits wait and go up when you are back |

Edits to different parts of a note merge. When two devices change the same part before they meet, the note shows
"Also edited on Mac mini. Both versions are kept." with **Compare**, which puts the versions side by side: **Keep all**
keeps each as its own note, **Keep only this version** keeps the one you pick.

A note moved to Trash on one device moves to Trash on the others. A note deleted for good on another device is kept
here for 30 days under Settings › Trash › Deleted on other devices, where **Restore** brings it back. When another
device deletes many notes at once, nothing is deleted here until you choose **Delete here too** or **Keep them here**.

**Turning it off.** Settings › Sync › Turn off sync › **Disconnect** stops this device and keeps its notes.
**Delete synced data** removes NotePane's folder from your Drive and turns sync off on every device; the notes stay on
each one. With extra protection on, **Change key…** makes a new recovery code, for example if the old one was seen by
someone else.
