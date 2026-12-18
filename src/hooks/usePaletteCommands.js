import { useMemo } from "react";
import { listBuiltInThemes } from "../style/themes.js";
import { PREFERENCE_PAGES } from "../ui/preferencesWindow.jsx";

/**
 * The commands the search palette runs (src/model/commands.js matches them to the query). Each
 * is { id, title, group, keywords, shortcut, run }: `group` heads it in the Commands scope, and
 * `shortcut` names the keyboard command whose key the row shows. Commands that need the tabs
 * window are left out of a sticky window.
 */
export function usePaletteCommands({
  activeThemeId,
  aiAvailable,
  aiEnabled,
  runAiCommand,
  openAiBox,
  openAiChat,
  openOrganizeNotes,
  setNoteAiExcluded,
  createFolderAndRename,
  duplicateSessionNote,
  exportNote,
  focusEditor,
  folders,
  isPinned,
  isTabsLayout,
  moveCurrentSessionNote,
  note,
  onAppThemeChanged,
  onEditorWidthChange,
  onMoveNoteToFolder,
  onToggleFolderCollapsed,
  openOverlay,
  openFindInNote,
  openPreferencesPage,
  openSessionAsSticky,
  openSessionColorPanel,
  openVersionHistory,
  adjustAppZoom,
  requestDeleteSessionNote,
  requestNewSession,
  requestSessionRename,
  resetAppZoom,
  selectRelativeSessionNote,
  setIsSidebarOpen,
  toggleLayoutMode,
  togglePin,
  toggleTableOfContents,
}) {
  return useMemo(() => {
    const commands = [];
    // Each command belongs to the group named last; the palette's Commands scope lists them under it.
    let group = "Note";
    const add = (id, title, run, extra = {}) => commands.push({ id, title, run, group, ...extra });
    const folderOfNote = folders.find((folder) => folder.id === note.folderId) ?? null;

    add("new-note", "New note", requestNewSession, { keywords: "session page create add", shortcut: "newSession" });
    if (isTabsLayout) {
      add("rename-note", "Rename note", () => requestSessionRename(note), { keywords: "title" });
    }
    add("duplicate-note", "Duplicate note", () => void duplicateSessionNote(note), { keywords: "copy clone" });
    add("note-color", "Note color…", () => (isTabsLayout ? openSessionColorPanel(note.id) : openOverlay("colorPanel")), {
      keywords: "colour theme background tint paint",
    });
    add("find-in-note", "Find in note", openFindInNote, { keywords: "search text", shortcut: "findInNote" });
    add("version-history", "Version history", () => void openVersionHistory(), { keywords: "versions restore undo snapshot" });
    add("import-markdown", "Import Markdown…", () => openOverlay("markdownImport"), { keywords: "md file insert open" });
    if (isTabsLayout) {
      add("open-as-sticky", "Open note as sticky window", () => void openSessionAsSticky(note), {
        keywords: "detach float window",
      });
    } else {
      add("toggle-pin", isPinned ? "Unpin window" : "Pin window on top", () => void togglePin(), {
        keywords: "always on top float keep", shortcut: "toggleAlwaysOnTop",
      });
    }
    add("move-to-trash", "Move note to Trash", () => requestDeleteSessionNote(note), { keywords: "delete remove close" });

    if (isTabsLayout) {
      group = "Go to";
      add("next-note", "Next note", () => void selectRelativeSessionNote(1), { keywords: "tab switch forward", shortcut: "nextTab" });
      add("previous-note", "Previous note", () => void selectRelativeSessionNote(-1), { keywords: "tab switch back", shortcut: "previousTab" });
      add("move-note-up", "Move note up", () => void moveCurrentSessionNote(-1), { keywords: "tab reorder left", shortcut: "moveTabLeft" });
      add("move-note-down", "Move note down", () => void moveCurrentSessionNote(1), { keywords: "tab reorder right", shortcut: "moveTabRight" });
    }
    add("focus-editor", "Focus the note", focusEditor, { keywords: "editor cursor type write", shortcut: "focusEditor" });

    if (isTabsLayout) {
      group = "Folders";
      add("new-folder", "New folder", () => void createFolderAndRename(), { keywords: "group create add" });
      for (const folder of folders) {
        if (folder.id !== folderOfNote?.id) {
          add(`move-to-${folder.id}`, `Move note to ${folder.name}`, () => void onMoveNoteToFolder(note.id, folder.id), {
            keywords: "folder group",
          });
        }
      }
      if (folderOfNote) {
        add("remove-from-folder", `Take note out of ${folderOfNote.name}`, () => void onMoveNoteToFolder(note.id, null), {
          keywords: "folder group remove ungroup",
        });
      }
      for (const folder of folders) {
        add(`toggle-folder-${folder.id}`, `${folder.collapsed ? "Expand" : "Collapse"} ${folder.name}`, () => void onToggleFolderCollapsed(folder.id), {
          keywords: "folder fold open close",
        });
      }
    }

    // AI commands show only while Settings › AI has AI on (docs/ai.md); until then, a way there.
    group = "AI";
    // Offered whether AI is on or off, so a note can be kept away before AI is turned on.
    if (aiAvailable) {
      add(
        "ai-exclude-note",
        note.aiExcluded ? "AI: Let AI read this note" : "AI: Keep this note away from AI",
        () => void setNoteAiExcluded(note.id, !note.aiExcluded),
        { keywords: "private secret keys env password hide exclude privacy block" },
      );
    }
    if (!aiEnabled && aiAvailable && isTabsLayout) {
      add("ai-set-up", "AI: Set up…", () => openPreferencesPage("ai"), { keywords: "chatgpt claude gemini ollama connect model summarize" });
    }
    if (aiEnabled) {
      add("ai-ask", "AI: Ask…", openAiBox, { keywords: "request prompt chat translate table rewrite", shortcut: "aiCommands" });
      add("ai-summarize", "AI: Summarize", () => runAiCommand("summarize"), { keywords: "summary shorten tldr" });
      add("ai-polish", "AI: Polish", () => runAiCommand("polish"), { keywords: "rewrite fix grammar spelling improve" });
      add("ai-continue", "AI: Continue writing", () => runAiCommand("continue"), { keywords: "write more next autocomplete" });
      add("ai-todos", "AI: Pull out to-dos", () => runAiCommand("todos"), { keywords: "tasks action items checklist todo" });
      if (isTabsLayout) {
        add("ai-chat", "AI: Chat about notes", openAiChat, { keywords: "conversation assistant panel ask folder several notes", shortcut: "aiChat" });
        add("ai-organize", "AI: Organize notes", () => openOrganizeNotes(), { keywords: "folders tags tidy clean up trash merge sort" });
      }
    }

    group = "Export";
    add("export-pdf", "Export as PDF", () => void exportNote("pdf"), { keywords: "print save download", shortcut: "exportPdf" });
    add("export-markdown", "Export as Markdown", () => void exportNote("md"), { keywords: "md save download" });
    add("export-window", "Export…", () => openOverlay("exportDialog"), {
      keywords: "html image png folder all notes options",
    });

    group = "View";
    if (isTabsLayout) {
      add("toggle-sidebar", "Show or hide the sidebar", () => setIsSidebarOpen((value) => !value), {
        keywords: "sidebar tabs panel toggle", shortcut: "toggleSidebar",
      });
    }
    add("toggle-layout", isTabsLayout ? "Switch to sticky windows" : "Switch to tab sessions", toggleLayoutMode, {
      keywords: "layout mode sticky tabs windows", shortcut: "toggleLayoutMode",
    });
    if (isTabsLayout) {
      add("toggle-toc", "Show or hide the table of contents", toggleTableOfContents, {
        keywords: "toc outline headings contents", shortcut: "toggleTableOfContents",
      });
    }
    add("toggle-width", "Toggle wide text", () => onEditorWidthChange?.((value) => !value), {
      keywords: "width full wide narrow", shortcut: "toggleEditorWidth",
    });
    add("zoom-in", "Zoom in", () => adjustAppZoom(1), { keywords: "bigger larger", shortcut: "zoomIn" });
    add("zoom-out", "Zoom out", () => adjustAppZoom(-1), { keywords: "smaller", shortcut: "zoomOut" });
    add("zoom-reset", "Actual size", resetAppZoom, { keywords: "zoom reset 100", shortcut: "resetZoom" });

    if (isTabsLayout) {
      group = "Settings";
      add("settings", "Settings…", () => openPreferencesPage(), { keywords: "preferences options", shortcut: "preferences" });
      for (const page of PREFERENCE_PAGES) {
        add(`settings-${page.id}`, `Settings: ${page.label}`, () => openPreferencesPage(page.id), {
          keywords: "preferences options",
        });
      }
    }

    group = "Theme";
    for (const theme of listBuiltInThemes()) {
      if (theme.id !== activeThemeId) {
        add(`theme-${theme.id}`, `Theme: ${theme.label}`, () => onAppThemeChanged(theme.id), {
          keywords: `colour color appearance ${theme.scheme}`,
        });
      }
    }
    return commands;
  }, [
    activeThemeId,
    adjustAppZoom,
    aiAvailable,
    aiEnabled,
    runAiCommand,
    openAiBox,
    openAiChat,
    openOrganizeNotes,
    setNoteAiExcluded,
    createFolderAndRename,
    duplicateSessionNote,
    exportNote,
    focusEditor,
    folders,
    isPinned,
    isTabsLayout,
    moveCurrentSessionNote,
    note,
    onAppThemeChanged,
    onEditorWidthChange,
    onMoveNoteToFolder,
    onToggleFolderCollapsed,
    openOverlay,
    openFindInNote,
    openPreferencesPage,
    openSessionAsSticky,
    openSessionColorPanel,
    openVersionHistory,
    requestDeleteSessionNote,
    requestNewSession,
    requestSessionRename,
    resetAppZoom,
    selectRelativeSessionNote,
    setIsSidebarOpen,
    toggleLayoutMode,
    togglePin,
    toggleTableOfContents,
  ]);
}
