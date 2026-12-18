import {
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  CornerDownLeft,
  FileText,
  Folder,
  Hash,
  SquareTerminal,
} from "lucide-react";
import {
  usePresenceContext,
} from "../hooks/usePresence.js";
import {
  formatRelativeEditTime,
} from "../model/notes.js";
import {
  COMMAND_PREFIX,
  matchCommands,
} from "../model/commands.js";
import {
  getShortcutLabel,
} from "../model/keyboardShortcuts.js";
import {
  formatSearchQuery,
  normalizeSearchText,
  parseSearchQuery,
} from "../model/search.js";
import {
  resolveNoteMarkColor,
} from "../style/themeStyles.js";

function formatMatchCount(count) {
  return `${count} ${count === 1 ? "match" : "matches"}`;
}

function sameFolderName(left, right) {
  return normalizeSearchText(String(left ?? "").trim()) === normalizeSearchText(String(right ?? "").trim());
}

// A long tag list would push the title aside, so a row names a few and counts the rest.
const RESULT_TAG_LIMIT = 3;

function ResultPath({ note, folderById }) {
  const folder = note.folderId ? folderById.get(note.folderId) : null;
  const tags = Array.isArray(note.tags) ? note.tags : [];
  if (!folder && tags.length === 0) {
    return null;
  }
  const shownTags = tags.slice(0, RESULT_TAG_LIMIT);
  return (
    <span className="search-result-path">
      {folder && (
        <span className="search-result-folder">
          <Folder size={12} strokeWidth={1.9} aria-hidden="true" />
          <span className="search-result-folder-name">{folder.name}</span>
        </span>
      )}
      {tags.length > 0 && (
        <span className="search-result-tags">
          {shownTags.map((tag) => `#${tag}`).join(" ")}
          {tags.length > shownTags.length ? ` +${tags.length - shownTags.length}` : ""}
        </span>
      )}
    </span>
  );
}

function FilterChip({ pressed, icon, label, ariaLabel, onToggle }) {
  return (
    <button
      type="button"
      className="search-filter-chip has-tooltip"
      aria-label={ariaLabel}
      aria-pressed={pressed}
      data-tooltip={label}
      data-tooltip-overflow=".search-filter-chip-label"
      // The query field keeps focus, so typing carries on after a chip is toggled.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onToggle}
    >
      {icon}
      <span className="search-filter-chip-label">{label}</span>
    </button>
  );
}

// The palette's filters as chips. The query text is the one source of truth:
// each chip reads its state from the parsed query and a toggle writes a new
// query, so typed `#tag` and `folder:` tokens and the chips always agree.
function SearchFilterChips({ query, folders, tags, onQueryChange }) {
  const parsed = parseSearchQuery(query);
  const writeQuery = (changes) => onQueryChange(formatSearchQuery({ ...parsed, ...changes }));
  const toggleTag = (tag) => writeQuery({
    tags: parsed.tags.includes(tag) ? parsed.tags.filter((candidate) => candidate !== tag) : [...parsed.tags, tag],
  });
  return (
    <div className="search-palette-filters" role="group" aria-label="Search filters">
      <FilterChip
        pressed={parsed.folder === null}
        icon={<Folder size={12} strokeWidth={1.9} aria-hidden="true" />}
        label="All folders"
        onToggle={() => writeQuery({ folder: null })}
      />
      {folders.map((folder) => {
        const pressed = parsed.folder !== null && sameFolderName(parsed.folder, folder.name);
        return (
          <FilterChip
            key={folder.id}
            pressed={pressed}
            icon={<Folder size={12} strokeWidth={1.9} aria-hidden="true" />}
            label={folder.name}
            onToggle={() => writeQuery({ folder: pressed ? null : folder.name })}
          />
        );
      })}
      {tags.length > 0 && <span className="search-palette-filters-gap" aria-hidden="true" />}
      {tags.map((tag) => (
        <FilterChip
          key={tag}
          pressed={parsed.tags.includes(tag)}
          icon={<Hash size={12} strokeWidth={1.9} aria-hidden="true" />}
          label={tag}
          ariaLabel={`#${tag}`}
          onToggle={() => toggleTag(tag)}
        />
      ))}
    </div>
  );
}

function HighlightedText({ text, ranges }) {
  const parts = [];
  let cursor = 0;
  ranges.forEach((range, index) => {
    if (range.start > cursor) {
      parts.push(<span key={`text-${index}`}>{text.slice(cursor, range.start)}</span>);
    }
    parts.push(<mark key={`match-${index}`}>{text.slice(range.start, range.end)}</mark>);
    cursor = range.end;
  });
  if (cursor < text.length) {
    parts.push(<span key="text-end">{text.slice(cursor)}</span>);
  }
  return parts;
}

// The palette's scopes (Tern's, docs/architecture.md): what the list holds. Tab and Shift+Tab move
// between them, and so do the side arrows while nothing is typed.
const SCOPES = [
  { id: "notes", label: "Notes", placeholder: "Search notes, #tag, folder:Name", Icon: FileText },
  { id: "commands", label: "Commands", placeholder: "Run a command", Icon: SquareTerminal },
  { id: "folders", label: "Folders", placeholder: "Find a folder", Icon: Folder },
  { id: "tags", label: "Tags", placeholder: "Find a tag", Icon: Hash },
];

// Commands run lately in this window, newest first, listed first while nothing is typed.
const RECENT_COMMAND_LIMIT = 5;
const recentCommandIds = [];

function rememberCommand(id) {
  const index = recentCommandIds.indexOf(id);
  if (index !== -1) {
    recentCommandIds.splice(index, 1);
  }
  recentCommandIds.unshift(id);
  recentCommandIds.length = Math.min(recentCommandIds.length, RECENT_COMMAND_LIMIT);
}

// How many matching commands a note search also lists, under its notes.
const COMMANDS_UNDER_NOTES = 4;

function matchesName(name, query) {
  const words = normalizeSearchText(query).split(/\s+/).filter(Boolean);
  const haystack = normalizeSearchText(name);
  return words.every((word) => haystack.includes(word));
}

// The rows of a scope, each { key, kind, group }: kind "note" (with `result`), "command" (with
// `command`), "folder" (with `folder`, `count`) or "tag" (with `tag`, `count`). Rows of one group
// follow each other; the list draws the group's name over the first.
function scopeItems({ scope, query, results, commands, folders, tags, notes, currentNoteId }) {
  if (scope === "commands") {
    const matched = matchCommands(commands, `${COMMAND_PREFIX}${query}`);
    if (query.trim()) {
      return matched.map((command) => ({ key: `command-${command.id}`, kind: "command", command, group: null }));
    }
    const recent = recentCommandIds.map((id) => commands.find((command) => command.id === id)).filter(Boolean);
    return [
      ...recent.map((command) => ({ key: `recent-${command.id}`, kind: "command", command, group: "Recent" })),
      ...matched.map((command) => ({ key: `command-${command.id}`, kind: "command", command, group: command.group ?? "Commands" })),
    ];
  }
  if (scope === "folders") {
    return folders
      .filter((folder) => matchesName(folder.name, query))
      .map((folder) => ({
        key: `folder-${folder.id}`,
        kind: "folder",
        folder,
        count: notes.filter((note) => note.folderId === folder.id).length,
        group: null,
      }));
  }
  if (scope === "tags") {
    return tags
      .filter((tag) => matchesName(tag, query))
      .map((tag) => ({
        key: `tag-${tag}`,
        kind: "tag",
        tag,
        count: notes.filter((note) => Array.isArray(note.tags) && note.tags.includes(tag)).length,
        group: null,
      }));
  }
  const parsed = parseSearchQuery(query);
  const browsing = !parsed.text.trim();
  // With nothing typed it is a note switcher: the open note, then the rest by last edit.
  const ordered = browsing
    ? [...results].sort((left, right) => (left.note.id === currentNoteId ? -1 : right.note.id === currentNoteId ? 1 : (right.note.updatedAt ?? 0) - (left.note.updatedAt ?? 0)))
    : results;
  const rows = ordered.map((result) => ({
    key: `note-${result.note.id}`,
    kind: "note",
    result,
    group: browsing ? (result.note.id === currentNoteId ? "Open" : "Recent") : null,
  }));
  if (!browsing) {
    const matched = matchCommands(commands, parsed.text).slice(0, COMMANDS_UNDER_NOTES);
    rows.push(...matched.map((command) => ({ key: `command-${command.id}`, kind: "command", command, group: "Commands" })));
  }
  return rows;
}

function FooterHint({ keys, children }) {
  return (
    <span className="search-palette-hint">
      <kbd>{keys}</kbd>
      {children}
    </span>
  );
}

export function SearchPalette({
  query,
  scope = "notes",
  results,
  commands = [],
  folders = [],
  tags = [],
  notes = [],
  currentNoteId = null,
  activeTheme,
  formatShortcut = () => null,
  canOpenAsSticky = false,
  onQueryChange,
  onScopeChange,
  onChoose,
  onRunCommand,
  onClose,
}) {
  const inputRef = useRef(null);
  const noteMarkColor = (result) => resolveNoteMarkColor(result.note.theme, activeTheme);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const lastPointerRef = useRef(null);
  const { rootProps } = usePresenceContext();
  const folderById = useMemo(
    () => new Map(folders.map((folder) => [folder.id, folder])),
    [folders],
  );
  const scopes = SCOPES.filter((entry) => (entry.id === "folders" ? folders.length > 0 : entry.id === "tags" ? tags.length > 0 : true));
  const currentScope = scopes.find((entry) => entry.id === scope) ?? scopes[0];
  const items = useMemo(
    () => scopeItems({ scope: currentScope.id, query, results, commands, folders, tags, notes, currentNoteId }),
    [commands, currentNoteId, currentScope.id, folders, notes, query, results, tags],
  );
  const itemCount = items.length;

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // A new query or scope starts on the first row. Reset while rendering, so the row that was
  // selected in the old list never paints highlighted in the new one.
  const selectionKey = `${currentScope.id}\u0000${query}`;
  const [selectionKeyShown, setSelectionKeyShown] = useState(selectionKey);
  if (selectionKeyShown !== selectionKey) {
    setSelectionKeyShown(selectionKey);
    setSelectedIndex(0);
  }

  // Results can shrink while the palette is open, for example when the stored
  // notes arrive, so the selection is clamped to the current list.
  const activeIndex = Math.max(0, Math.min(selectedIndex, itemCount - 1));

  const moveSelection = (delta, { clamp = false } = {}) => {
    if (itemCount === 0) {
      return;
    }
    setSelectedIndex(clamp
      ? Math.max(0, Math.min(itemCount - 1, activeIndex + delta))
      : (activeIndex + delta + itemCount) % itemCount);
  };

  const switchScope = (delta) => {
    const index = scopes.indexOf(currentScope);
    onScopeChange(scopes[(index + delta + scopes.length) % scopes.length].id);
  };

  const runCommand = (command) => {
    rememberCommand(command.id);
    onRunCommand(command);
  };

  // Enter: open the note, run the command, or list the folder's or tag's notes. With Mod, a note
  // opens in a sticky window of its own.
  const choose = (item, { alternate = false } = {}) => {
    if (!item) {
      return;
    }
    if (item.kind === "note") {
      onChoose(item.result, { sticky: alternate && canOpenAsSticky });
    } else if (item.kind === "command") {
      runCommand(item.command);
    } else {
      onScopeChange("notes");
      onQueryChange(formatSearchQuery(item.kind === "folder" ? { folder: item.folder.name } : { tags: [item.tag] }));
    }
  };

  const handleQueryChange = (value) => {
    // A leading ">" goes to the commands, as in VS Code and Tern.
    if (value.trimStart().startsWith(COMMAND_PREFIX)) {
      onScopeChange("commands");
      onQueryChange(value.trimStart().slice(COMMAND_PREFIX.length).trimStart());
      return;
    }
    onQueryChange(value);
  };

  const handleKeyDown = (event) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    const empty = query === "";
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        event.preventDefault();
        const down = event.key === "ArrowDown";
        if (mod) {
          setSelectedIndex(down ? Math.max(0, itemCount - 1) : 0);
        } else {
          moveSelection(down ? 1 : -1);
        }
        return;
      }
      case "PageDown":
      case "PageUp":
        event.preventDefault();
        moveSelection(event.key === "PageDown" ? 8 : -8, { clamp: true });
        return;
      case "Tab":
        event.preventDefault();
        switchScope(event.shiftKey ? -1 : 1);
        return;
      case "ArrowRight":
      case "ArrowLeft":
        // Once something is typed, the side arrows move the caret again.
        if (empty && !mod && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          switchScope(event.key === "ArrowRight" ? 1 : -1);
        }
        return;
      case "Backspace":
        if (empty && currentScope.id !== "notes") {
          event.preventDefault();
          onScopeChange("notes");
        }
        return;
      case "Enter":
        event.preventDefault();
        choose(items[activeIndex], { alternate: mod });
        return;
      case "Escape":
        // One step back: clear what is typed, then close.
        event.preventDefault();
        event.stopPropagation();
        if (empty) {
          onClose();
        } else {
          onQueryChange("");
        }
        return;
      default:
    }
  };

  // Escape from anywhere else in the palette (a chip under the pointer, a scope tab) closes it.
  const handleDialogKeyDown = (event) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  const itemId = (item) => `search-${item.key}`;
  const activeItem = itemCount > 0 ? items[activeIndex] : null;
  const activeItemId = activeItem ? itemId(activeItem) : null;

  // The list scrolls once it reaches the palette's height; the keyboard selection stays in view.
  useEffect(() => {
    if (activeItemId) {
      document.getElementById(activeItemId)?.scrollIntoView({ block: "nearest" });
    }
  }, [activeItemId]);

  const emptyText = {
    notes: ["No matching notes", "Try fewer words, or press Tab for commands."],
    commands: ["No matching commands", "Try fewer words."],
    folders: ["No matching folders", "Try fewer letters."],
    tags: ["No matching tags", "Try fewer letters."],
  }[currentScope.id];

  const enterLabel = {
    note: "Open",
    command: "Run",
    folder: "Show its notes",
    tag: "Show its notes",
  }[activeItem?.kind] ?? "Open";

  const renderItem = (item, index) => {
    const selected = index === activeIndex;
    const common = {
      id: itemId(item),
      role: "option",
      "aria-selected": selected,
      // Moving the pointer selects, not a row scrolling under a still pointer as the keys move.
      // A move event whose pointer did not move (sent after a scroll) is ignored.
      onMouseMove: (event) => {
        const last = lastPointerRef.current;
        lastPointerRef.current = { x: event.clientX, y: event.clientY };
        if (last && last.x === event.clientX && last.y === event.clientY) {
          return;
        }
        if (index !== activeIndex) {
          setSelectedIndex(index);
        }
      },
      onMouseDown: (event) => {
        event.preventDefault();
        choose(item, { alternate: event.metaKey || event.ctrlKey });
      },
    };
    if (item.kind === "command") {
      const shortcut = item.command.shortcut ? formatShortcut(item.command.shortcut) : null;
      return (
        <li key={item.key} {...common} className={selected ? "search-command is-selected" : "search-command"}>
          <CornerDownLeft className="search-command-icon" size={13} strokeWidth={2} aria-hidden="true" />
          <span className="search-command-title">{item.command.title}</span>
          {!item.group && item.command.group && <span className="search-command-group">{item.command.group}</span>}
          {shortcut && <kbd className="search-command-shortcut">{shortcut}</kbd>}
        </li>
      );
    }
    if (item.kind === "folder" || item.kind === "tag") {
      const Icon = item.kind === "folder" ? Folder : Hash;
      return (
        <li key={item.key} {...common} className={selected ? "search-command is-selected" : "search-command"}>
          <Icon className="search-command-icon" size={13} strokeWidth={2} aria-hidden="true" />
          <span className="search-command-title">{item.kind === "folder" ? item.folder.name : `#${item.tag}`}</span>
          <span className="search-command-group">{`${item.count} ${item.count === 1 ? "note" : "notes"}`}</span>
        </li>
      );
    }
    const { result } = item;
    return (
      <li key={item.key} {...common} className={selected ? "search-result is-selected" : "search-result"}>
        <span
          className={noteMarkColor(result) ? "search-result-dot" : "search-result-dot is-plain"}
          aria-hidden="true"
          style={{ background: noteMarkColor(result) ?? undefined }}
        />
        <span
          className="search-result-title has-tooltip"
          data-tooltip={result.title}
          data-tooltip-overflow=""
        >
          <HighlightedText text={result.title} ranges={result.titleRanges} />
        </span>
        <span className="search-result-meta">
          <ResultPath note={result.note} folderById={folderById} />
          {result.matchCount > 0 && (
            <span className="search-result-count">
              {formatMatchCount(result.matchCount)}
            </span>
          )}
          {result.note.updatedAt > 0 && (
            <time
              className="search-result-time"
              dateTime={new Date(result.note.updatedAt).toISOString()}
              title={`Edited ${new Date(result.note.updatedAt).toLocaleString()}`}
            >
              {formatRelativeEditTime(result.note.updatedAt)}
            </time>
          )}
        </span>
        {result.snippet.text && (
          <span className="search-result-snippet">
            {result.snippet.clippedStart ? "…" : ""}
            <HighlightedText text={result.snippet.text} ranges={result.snippet.ranges} />
            {result.snippet.clippedEnd ? "…" : ""}
          </span>
        )}
      </li>
    );
  };

  return (
    <div
      {...rootProps}
      className="search-palette-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="search-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Search notes"
        data-scope={currentScope.id}
        onKeyDown={handleDialogKeyDown}
      >
        <div className="search-palette-scopes" role="tablist" aria-label="Palette scopes">
          {scopes.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              tabIndex={-1}
              aria-selected={entry === currentScope}
              className="search-palette-scope"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onScopeChange(entry.id)}
            >
              <entry.Icon size={13} strokeWidth={2} aria-hidden="true" />
              {entry.label}
            </button>
          ))}
        </div>
        <input
          ref={inputRef}
          className="search-palette-input"
          aria-label="Search notes"
          placeholder={currentScope.placeholder}
          spellCheck={false}
          value={query}
          aria-controls="search-palette-results"
          aria-activedescendant={activeItemId ?? undefined}
          onChange={(event) => handleQueryChange(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        {currentScope.id === "notes" && (folders.length > 0 || tags.length > 0) && (
          <SearchFilterChips
            query={query}
            folders={folders}
            tags={tags}
            onQueryChange={onQueryChange}
          />
        )}
        {itemCount === 0 ? (
          <div className="search-palette-empty">
            <p>{emptyText[0]}</p>
            <p className="search-palette-empty-hint">{emptyText[1]}</p>
          </div>
        ) : (
          <ul
            id="search-palette-results"
            className="search-palette-results scroll-fade"
            role="listbox"
            aria-label={currentScope.label}
          >
            {items.flatMap((item, index) => {
              const rows = [];
              if (item.group && item.group !== items[index - 1]?.group) {
                rows.push(<li key={`group-${item.group}-${index}`} role="presentation" className="search-palette-group">{item.group}</li>);
              }
              rows.push(renderItem(item, index));
              return rows;
            })}
          </ul>
        )}
        <div className="search-palette-footer" aria-hidden="true">
          <FooterHint keys="↵">{enterLabel}</FooterHint>
          {activeItem?.kind === "note" && canOpenAsSticky && <FooterHint keys={getShortcutLabel("Mod+Enter")}>Sticky window</FooterHint>}
          <FooterHint keys="↑↓">Move</FooterHint>
          <FooterHint keys="⇥">{scopes[(scopes.indexOf(currentScope) + 1) % scopes.length].label}</FooterHint>
          <FooterHint keys="esc">{query ? "Clear" : "Close"}</FooterHint>
        </div>
      </div>
    </div>
  );
}
