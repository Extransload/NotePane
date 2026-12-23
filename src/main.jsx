import {
  BlockDragSelection,
} from "./editor/blockDragSelection.js";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  flushSync,
} from "react-dom";
import {
  createRoot,
} from "react-dom/client";
import "@blocknote/core/fonts/inter.css";
import {
  BlockNoteView,
} from "@blocknote/mantine";
import "@blocknote/mantine/style.css";
import {
  useCreateBlockNote,
} from "@blocknote/react";
import {
  size,
} from "@floating-ui/react";
import {
  mergeCells,
  splitCell,
} from "prosemirror-tables";
import {
  DecorationSet,
} from "@tiptap/pm/view";
import {
  Check,
  EyeOff,
  History,
  Plus,
  X,
} from "lucide-react";
import {
  RecentColorFormattingToolbarController,
  applyEditorColor,
  rememberEditorColor,
} from "./editor/colorFormatting.jsx";
import {
  BlockMenuHighlightController,
  NotePaneSideMenuController,
} from "./editor/sideMenu.jsx";
import {
  autoFitActiveTableColumn,
  previewActiveTableColumnResize,
} from "./editor/tableColumnSizing.js";
import {
  NotePaneTableHandlesController,
} from "./editor/tableHandles.jsx";
import {
  handleToggleBackspace,
  handleToggleEnter,
  handleToggleSpace,
} from "./editor/toggleKeyboard.js";
import {
  DEFAULT_APP_ZOOM,
  DEFAULT_EDITOR_PREFERENCES,
  DEFAULT_LAYOUT_MODE,
  EXPORT_TOAST_TIMEOUT_MS,
  LAYOUT_TRANSITION_TIMEOUT_MS,
  MAX_MARKDOWN_IMPORT_FILE_SIZE,
  PENDING_RENAME_TIMEOUT_MS,
  SESSION_TAB_ENTER_MS,
  SIDEBAR_COLLAPSE_WIDTH,
  SIDEBAR_COMPACT_WIDTH,
  RELEASES_URL,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  electronApi,
} from "./constants.js";
import {
  areTableOfContentsEntriesEqual,
  cutCurrentBlocks,
  extractTableOfContentsEntries,
  findBlockById,
  findImageBlockForElement,
  focusLastEditorBlock,
  focusOpenedNote,
  getEditorBlockElement,
  isBlankTableSurfacePointer,
  isEmptyParagraphBlock,
  isEmptySessionDocument,
  scrollEditorBlockIntoView,
} from "./editor/blocks.js";
import {
  guardPasteSerialisation,
  installEditorClipboardListeners,
  normalizePastedMarkdownForBlockNote,
  withSelfRemovingChangeSubscriptions,
} from "./editor/clipboard.js";
import {
  setActiveCodeTheme,
} from "./editor/codeHighlighter.js";
import {
  NotePaneLinkToolbarController,
  NotePaneMantineProvider,
  useBlockNoteFloatingMenuGuard,
} from "./editor/floatingMenus.js";
import {
  canCopyImageToClipboard,
  copyImageToClipboard,
  downloadInBrowser,
  ensurePngName,
  getCropSource,
  imageFileName,
  preventFocusLoss,
  preloadCropSource,
  uploadFile,
  storeDataUrlAsAsset,
} from "./editor/images.js";
import { connectCalloutDefaults } from "./editor/callout.jsx";
import { FILE_INSERTION_FAILED_EVENT, FileDrop } from "./editor/fileInsertion.js";
import { computeEditorDropPosition, NestDrop } from "./editor/nestDrop.js";
import { DuplicateBlockKey } from "./editor/blockActions.js";
import { handleNotePanePaste } from "./editor/paste.js";
import {
  installFocusedTableCellDecorations,
  installTableExtensionFocusRestore,
  SelectionDismissed,
} from "./editor/tableFocus.js";
import { MarkdownShortcutUndo } from "./editor/markdownShortcuts.js";
import { HangulCompositionEnter } from "./editor/hangulEnter.js";
import { LineBoundaryKeys } from "./editor/lineBoundaryKeys.js";
import { WebKitFocusScroll } from "./editor/webkitFocusScroll.js";
import { EditorMotion } from "./editor/editorMotion.js";
import { MediaDrag } from "./editor/mediaDrag.js";
import { ListMarkers } from "./editor/listMarkers.js";
import { TextLists } from "./editor/textLists.js";
import {
  EMPTY_BLOCKS,
  NOTE_PANE_TEMPLATE_BLOCKS,
  NOTE_PANE_TEMPLATE_BLOCKS_JSON,
  schema,
} from "./editor/schema.jsx";
import {
  hasVisibleTextSelection,
  isCurrentTableCellContentSelected,
  isCurrentTableFullySelected,
  isCurrentTableSelection,
  moveSelectedTableCell,
  moveTableTextCursorToAdjacentCell,
  selectAllBlocks,
  selectCurrentCodeBlockContent,
  selectCurrentTable,
  selectCurrentTableCell,
  selectCurrentTableCellContent,
} from "./editor/selection.js";
import {
  NotePaneSlashMenuController,
} from "./editor/slashMenu.jsx";
import {
  formatKeyboardShortcutLabel,
  formatShortcutTooltip,
  getSessionShortcutLabel,
  isKeyboardShortcutEnabled,
  isShortcutRecorderTarget,
  isWindowsRuntime,
  matchesKeyboardShortcut,
} from "./model/keyboardShortcuts.js";
import {
  deriveAutomaticTitleFromBlocks,
  getNoteDisplayTitle,
  getNoteIndexById,
  isTitleManuallyEdited,
  normalizeOrderedNoteIds,
  normalizeTitle,
  parseBlocksJSON,
} from "./model/notes.js";
import { assignBlockIds } from "./model/blockIds.js";
import {
  getEditorFontFamilyCss,
  getEditorFontFamilyOptions,
  normalizeAppTheme,
  normalizeEditorPreferences,
  normalizeLayoutMode,
  normalizeTheme,
  stepAppZoom,
} from "./model/preferences.js";
import {
  getSessionTabStyle,
  getStickyShellStyle,
  resolveSessionTabAccentColor,
  resolveStickyAccentColor,
} from "./style/themeStyles.js";
import {
  applyThemeToDocument,
  readInitialThemeId,
  runThemeTransition,
} from "./style/applyTheme.js";
import {
  getTheme,
} from "./style/themes.js";
import {
  AdaptiveTooltipPortal,
} from "./ui/AdaptiveTooltip.jsx";
import {
  CodeBlockTools,
  useCodeBlockToolTargets,
} from "./ui/CodeBlockTools.jsx";
import {
  CropDialog,
} from "./ui/CropDialog.jsx";
import {
  MediaBlockTools,
} from "./ui/MediaBlockTools.jsx";
import {
  MediaPreview,
} from "./ui/MediaPreview.jsx";
import {
  ColorPanel,
} from "./ui/colorPanel.jsx";
import {
  EditorWidthSwitch,
  ExportPdfButton,
  LayoutModeSwitch,
  PreferencesButton,
  SaveStatus,
  StickyPinButton,
  StickySettingsButton,
  StickyTrashButton,
} from "./ui/controls.jsx";
import {
  SessionCloseConfirmDialog,
  SessionTrashConfirmDialog,
  StickySettingsWindow,
  StickyTrashConfirmDialog,
} from "./ui/dialogs.jsx";
import {
  EllipsisIcon,
  NotePaneWordmark,
  SidebarToggleIcon,
} from "./ui/icons.jsx";
import {
  ExportFormatMenu,
  FolderContextMenu,
  getExportMenuAnchor,
  MarkdownImportDialog,
  MediaContextMenu,
  ProfileAvatar,
  ProfileMenu,
  SessionTabContextMenu,
  SidebarContextMenu,
} from "./ui/menus.jsx";
import {
  SessionFolderHeader,
} from "./ui/SessionFolderHeader.jsx";
import {
  getGroupedSessionOrder,
  groupSessionNotes,
} from "./model/folders.js";
import { useSessionFolders } from "./hooks/useSessionFolders.js";
import { usePaletteCommands } from "./hooks/usePaletteCommands.js";
import {
  AppZoomGauge,
  LayoutTransitionOverlay,
  StickyToast,
  TableOfContentsRail,
  VersionHistoryPanel,
} from "./ui/overlays.jsx";
import {
  PreferencesWindow,
  normalizePreferencePageId,
} from "./ui/preferencesWindow.jsx";
import {
  isEditableFormTarget,
  isPointInsideElement,
  isVisibleElement,
  moveFocusWithin,
} from "./utils/dom.js";
import { useAppliedTheme } from "./hooks/useAppliedTheme.js";
import { useLookStyles } from "./hooks/useLookStyles.js";
import { useEditorSurfaceShortcuts } from "./hooks/useEditorSurfaceShortcuts.js";
import { useSmoothCaret } from "./hooks/useSmoothCaret.js";
import { useMountWithoutFades } from "./hooks/useMountWithoutFades.js";
import { useLaunchIntro } from "./hooks/useLaunchIntro.js";
import { useWhatsNew } from "./hooks/useWhatsNew.js";
import { LaunchIntro } from "./ui/LaunchIntro.jsx";
import { WhatsNewCard } from "./ui/WhatsNewCard.jsx";
import { useAppUpdate } from "./hooks/useAppUpdate.js";
import { UpdatePill } from "./ui/UpdatePill.jsx";
import { useSync } from "./hooks/useSync.js";
import { useRemoteNoteContent } from "./hooks/useRemoteNoteContent.js";
import { useSyncRemovalNotice } from "./hooks/useSyncRemovalNotice.js";
import { useSyncArrivals } from "./hooks/useSyncArrivals.js";
import { useAiCommands, useAiStatus } from "./hooks/useAiCommands.js";
import { useAiChat, useAiChatShortcut } from "./hooks/useAiChat.js";
import { withFolderAiExclusion } from "./model/aiChat.js";
import { insertAnswerAtCursor } from "./editor/aiTarget.js";
import { AiChatPanel } from "./ui/AiChatPanel.jsx";
import { AiCommandBox } from "./ui/AiCommandBox.jsx";
import { OrganizeNotesDialog } from "./ui/OrganizeNotesDialog.jsx";
import { changedTopLevelIds } from "./editor/remoteBlocks.js";
import { findNoteToCheck, getVersionNoteDeviceName } from "./model/sync.js";
import { SyncStatusPill, useSyncPillGlyph } from "./ui/SyncStatusPill.jsx";
import { SyncOverlays } from "./ui/SyncOverlays.jsx";
import { SyncRemovedNoteOverlay, VersionNoteBanner } from "./ui/syncDialogs.jsx";
import { useFindInNote } from "./hooks/useFindInNote.js";
import { FindInNote, getFindSeedText } from "./editor/findInNote.js";
import { RemoteHighlight, highlightRemoteBlocks } from "./editor/remoteHighlight.js";
import { NoteSyncChip } from "./ui/NoteSyncChip.jsx";
import { FindBar } from "./ui/FindBar.jsx";
import { useNoteSearchPalette } from "./hooks/useNoteSearchPalette.js";
import { useSidebarStage } from "./hooks/useSidebarStage.js";
import { useSidebarVisibility } from "./hooks/useSidebarVisibility.js";
import { SearchPalette } from "./ui/SearchPalette.jsx";
import {
  useChromeShortcuts,
  useSessionNumberShortcuts,
  useTabModeShortcuts,
} from "./hooks/useKeyboardCommands.js";
import { useNoteAppearance } from "./hooks/useNoteAppearance.js";
import { useNotePersistence } from "./hooks/useNotePersistence.js";
import { useMediaContextMenu } from "./hooks/useMediaContextMenu.js";
import { useNoteExport } from "./hooks/useNoteExport.js";
import { useOverlayState } from "./hooks/useOverlayState.js";
import { EditorErrorBoundary } from "./ui/EditorErrorBoundary.jsx";
import { usePendingSaveFlush } from "./hooks/usePendingSaveFlush.js";
import { useReloadReveal } from "./hooks/useReloadReveal.js";
import { useWindowPaintReport } from "./hooks/useWindowPaintReport.js";
import { useSessionList } from "./hooks/useSessionList.js";
import { useSessionTabActions } from "./hooks/useSessionTabActions.js";
import { useSessionTabDrag } from "./hooks/useSessionTabDrag.js";
import { useStickyToasts } from "./hooks/useStickyToasts.js";
import { Presence } from "./hooks/usePresence.js";
import {
  animateSessionTabReorder,
  collectNewSessionTabIds,
  getReorderedNoteIdsForDrop,
  getSessionTabRects,
} from "./utils/sessionTabAnimation.js";
import {
  arraysEqual,
  clamp,
  moveArrayItem,
} from "./utils/values.js";
import {
  collectNoteTags,
  formatSearchQuery,
} from "./model/search.js";
import {
  DEFAULT_EXPORT_OPTIONS,
  ExportDialog,
} from "./ui/ExportDialog.jsx";
import {
  NoteTags,
} from "./ui/NoteTags.jsx";
import "./styles.css";

// The tabs sidebar's keyboard stops: each tab and each folder header not being renamed.
const SESSION_LIST_FOCUS_SELECTOR = ".session-tab-button, button.session-folder-header";

function App({ bindTestThemeSetter }) {
  const [pendingFind, setPendingFind] = useState(null);
  // The note whose tab a double click asked to rename while its first click was still switching
  // to it. The switch remounts StickyEditor, so the request waits here for the new one.
  const [pendingRenameNoteId, setPendingRenameNoteId] = useState(null);
  // A rename asked for by a double click on another tab belongs to the switch that click starts; a
  // request that no switch picks up soon must not open the field on a later visit.
  useEffect(() => {
    if (!pendingRenameNoteId) {
      return undefined;
    }
    const timer = window.setTimeout(() => setPendingRenameNoteId(null), PENDING_RENAME_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [pendingRenameNoteId]);
  const [appTheme, setAppTheme] = useState(() =>
    normalizeAppTheme({ themeId: readInitialThemeId() }),
  );
  const [layoutMode, setLayoutMode] = useState(DEFAULT_LAYOUT_MODE);
  const [installedFontFamilies, setInstalledFontFamilies] = useState([]);
  const [editorPreferences, setEditorPreferences] = useState(
    DEFAULT_EDITOR_PREFERENCES,
  );
  const {
    createFolder,
    createSidebarNote,
    deleteFolder,
    deleteSidebarNote,
    duplicateSidebarNote,
    folders,
    moveNoteToFolder,
    note,
    notes,
    previewNoteFolder,
    purgeTrashedNote,
    renameFolder,
    reorderNotes,
    restoreTrashedNote,
    selectNote,
    sessionUndoToast,
    sessionUndoToastTimer,
    showSessionMovedToTrashToast,
    toggleFolderCollapsed,
    trashedNotes,
    undoSessionMoveToTrash,
    setFolderAiExcluded,
    setNoteAiExcluded,
    setNoteTags,
    updateNoteInList,
  } = useSessionList({
    editorPreferences,
    layoutMode,
    setAppTheme,
    setEditorPreferences,
    setLayoutMode,
  });
  useLookStyles(editorPreferences.look, {
    scheme: normalizeAppTheme(appTheme).mode,
    layoutMode: normalizeLayoutMode(layoutMode),
  });
  const sync = useSync();
  const syncGlyph = useSyncPillGlyph(sync.status);
  const syncRemovalNotice = useSyncRemovalNotice({
    available: sync.available,
    layoutMode,
    note,
    onRestoreTrashedNote: restoreTrashedNote,
  });
  const syncArrivals = useSyncArrivals({ available: sync.available, notes, noteId: note?.id ?? null });
  const aiStatus = useAiStatus();
  // AI features see a note in a folder kept away from AI as kept away itself, and not that folder.
  const aiNotes = useMemo(() => withFolderAiExclusion(notes, folders), [folders, notes]);
  const aiFolders = useMemo(() => folders.filter((folder) => !folder.aiExcluded), [folders]);
  const aiChat = useAiChat({ notes: aiNotes, folders: aiFolders, currentNoteId: note?.id ?? null, aiStatus });
  const sessionUndoStickyToast = useMemo(
    () =>
      sessionUndoToast && {
        id: sessionUndoToast.id,
        timeout: sessionUndoToast.timeout,
        message:
          sessionUndoToast.source === "close"
            ? `${sessionUndoToast.title} closed and moved to Trash.`
            : `${sessionUndoToast.title} moved to Trash.`,
        tone: "success",
        action: {
          label: "Undo",
          onClick: () => void undoSessionMoveToTrash(),
        },
      },
    [sessionUndoToast, undoSessionMoveToTrash],
  );
  const [recentEditorColors, setRecentEditorColors] = useState([]);
  const { isSidebarOpen, setIsSidebarOpen } = useSidebarVisibility();
  const [isEditorWide, setIsEditorWide] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_DEFAULT_WIDTH);
  const [layoutTransition, setLayoutTransition] = useState(null);
  const layoutTransitionTimerRef = useRef(null);

  const rememberRecentEditorColor = useCallback((colorChoice) => {
    setRecentEditorColors((currentColors) =>
      rememberEditorColor(currentColors, colorChoice),
    );
  }, []);

  const clearLayoutTransition = useCallback(() => {
    if (layoutTransitionTimerRef.current) {
      window.clearTimeout(layoutTransitionTimerRef.current);
      layoutTransitionTimerRef.current = null;
    }
    setLayoutTransition(null);
  }, []);

  const showLayoutTransition = useCallback(
    (payload = {}) => {
      if (layoutTransitionTimerRef.current) {
        window.clearTimeout(layoutTransitionTimerRef.current);
        layoutTransitionTimerRef.current = null;
      }

      setLayoutTransition({
        sourceMode: normalizeLayoutMode(payload.sourceMode),
        targetMode: normalizeLayoutMode(payload.targetMode),
        noteCount: Number.isFinite(payload.noteCount)
          ? payload.noteCount
          : notes.length,
      });
      layoutTransitionTimerRef.current = window.setTimeout(() => {
        setLayoutTransition(null);
        layoutTransitionTimerRef.current = null;
      }, LAYOUT_TRANSITION_TIMEOUT_MS);
    },
    [notes.length],
  );

  useEffect(() => {
    return () => {
      if (layoutTransitionTimerRef.current) {
        window.clearTimeout(layoutTransitionTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    return electronApi?.onAppThemeChanged?.((nextAppTheme) => {
      setAppTheme(normalizeAppTheme(nextAppTheme));
    });
  }, []);

  // Main sends the new layout once this window may change: a tabs window turning sticky does it out
  // of sight, so its loading cover goes with the old layout.
  useEffect(() => {
    return electronApi?.onLayoutModeChanged?.((nextLayoutMode) => {
      setLayoutMode(normalizeLayoutMode(nextLayoutMode));
      clearLayoutTransition();
    });
  }, [clearLayoutTransition]);

  useEffect(() => {
    return electronApi?.onLayoutModeTransition?.((payload) => {
      if (payload?.phase === "start") {
        showLayoutTransition(payload);
        return;
      }

      if (payload?.phase === "finish") {
        clearLayoutTransition();
      }
    });
  }, [clearLayoutTransition, showLayoutTransition]);

  useEffect(() => {
    if (!electronApi?.takePendingFind) {
      return undefined;
    }
    // Pull on startup for a window created by a reveal, and on `find:open` for a
    // window that was already loaded. Whichever comes first takes the query.
    const takePendingFind = async () => {
      const request = await electronApi.takePendingFind();
      if (request) {
        setPendingFind(request);
      }
    };
    void takePendingFind();
    return electronApi.onFindOpenRequested?.(() => void takePendingFind());
  }, []);

  // This window's preference updates still on their way through the main process. The main process
  // sends each update to every window before it answers it, so a broadcast that comes while one
  // is on its way holds an older state than this window shows: an earlier update of its own, as
  // after two quick zoom presses, or another window's, which the update on its way replaces. Such
  // a broadcast would undo the newer state, so it is passed over, and the answer to the last
  // update brings the stored one.
  const pendingEditorPreferenceUpdatesRef = useRef(0);

  useEffect(() => {
    return electronApi?.onEditorPreferencesChanged?.((nextEditorPreferences) => {
      if (pendingEditorPreferenceUpdatesRef.current === 0) {
        setEditorPreferences(normalizeEditorPreferences(nextEditorPreferences));
      }
    });
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadInstalledFonts() {
      const fontFamilies = await electronApi?.listFonts?.();
      if (!cancelled && Array.isArray(fontFamilies)) {
        setInstalledFontFamilies(fontFamilies);
      }
    }

    void loadInstalledFonts();

    return () => {
      cancelled = true;
    };
  }, []);

  const updateAppTheme = useCallback(async (themeId, { crossFade = false } = {}) => {
    const nextAppTheme = normalizeAppTheme({ themeId });
    if (crossFade) {
      runThemeTransition(nextAppTheme.themeId, () => flushSync(() => setAppTheme(nextAppTheme)));
    } else {
      setAppTheme(nextAppTheme);
    }
    await electronApi?.updateAppTheme?.(nextAppTheme);
  }, []);

  // A theme picked in Preferences cross-fades in this window. A view transition drops the
  // pointer's hover for its length, so other windows, which take the change over IPC and may have
  // a hovered menu or tooltip open, switch at once, as do the startup load and the test hook.
  const pickAppTheme = useCallback(
    (themeId) => updateAppTheme(themeId, { crossFade: true }),
    [updateAppTheme],
  );

  // Dev-only test hook (src/style/sentinelThemes.js); null in production.
  useEffect(() => bindTestThemeSetter?.(updateAppTheme), [bindTestThemeSetter, updateAppTheme]);

  const updateLayoutMode = useCallback(async (mode) => {
    const previousLayoutMode = normalizeLayoutMode(layoutMode);
    const nextLayoutMode = normalizeLayoutMode(mode);
    const isChangingMode = previousLayoutMode !== nextLayoutMode;

    if (isChangingMode) {
      showLayoutTransition({
        sourceMode: previousLayoutMode,
        targetMode: nextLayoutMode,
        noteCount: notes.length,
      });
    }

    // The layout changes when main says so (onLayoutModeChanged), not here: this window keeps its
    // look under the loading cover while the other layout's windows open hidden.
    try {
      const resolvedLayoutMode = await electronApi?.updateLayoutMode?.(nextLayoutMode);
      setLayoutMode(normalizeLayoutMode(resolvedLayoutMode ?? nextLayoutMode));
    } catch (error) {
      console.error("Layout mode update failed", error);
    } finally {
      if (isChangingMode) {
        clearLayoutTransition();
      }
    }
  }, [clearLayoutTransition, layoutMode, notes.length, showLayoutTransition]);

  const updateEditorPreferences = useCallback(async (nextEditorPreferences) => {
    const normalizedEditorPreferences =
      normalizeEditorPreferences(nextEditorPreferences);
    setEditorPreferences(normalizedEditorPreferences);
    if (!electronApi?.updateEditorPreferences) {
      return;
    }
    pendingEditorPreferenceUpdatesRef.current += 1;
    try {
      const storedEditorPreferences =
        await electronApi.updateEditorPreferences(normalizedEditorPreferences);
      if (pendingEditorPreferenceUpdatesRef.current === 1 && storedEditorPreferences) {
        setEditorPreferences(normalizeEditorPreferences(storedEditorPreferences));
      }
    } finally {
      pendingEditorPreferenceUpdatesRef.current -= 1;
    }
  }, []);

  useReloadReveal(Boolean(note));
  useWindowPaintReport(normalizeLayoutMode(layoutMode), Boolean(note));
  // Here rather than in StickyEditor, which remounts for each note: the intro covers the app from
  // its first frame, the loading screen too, and stays one intro however the note changes. Its key
  // keeps it mounted as the loading screen gives way to the editor.
  const { isLaunchIntroVisible, finishLaunchIntro } = useLaunchIntro();
  const launchIntro = isLaunchIntroVisible && (
    <LaunchIntro key="launch-intro" onDone={finishLaunchIntro} />
  );
  const { whatsNew, dismissWhatsNew } = useWhatsNew(Boolean(note) && !isLaunchIntroVisible);

  if (!note) {
    return (
      <>
        <div className="loading">
          <span>Loading…</span>
        </div>
        {launchIntro}
      </>
    );
  }

  return (
    <>
      <EditorErrorBoundary key={`boundary-${note.id}`}>
      <StickyEditor
        key={note.id}
        note={note}
        notes={notes}
        folders={folders}
        trashedNotes={trashedNotes}
        appTheme={appTheme}
        layoutMode={layoutMode}
        isSidebarOpen={isSidebarOpen}
        isEditorWide={isEditorWide}
        onEditorWidthChange={setIsEditorWide}
        setIsSidebarOpen={setIsSidebarOpen}
        sidebarWidth={sidebarWidth}
        setSidebarWidth={setSidebarWidth}
        onCreateNote={createSidebarNote}
        onDeleteNote={deleteSidebarNote}
        onDuplicateNote={duplicateSidebarNote}
        onRestoreTrashedNote={restoreTrashedNote}
        onPurgeTrashedNote={purgeTrashedNote}
        onSelectNote={selectNote}
        onNoteChanged={updateNoteInList}
        onAppThemeChanged={pickAppTheme}
        onLayoutModeChanged={updateLayoutMode}
        onReorderNotes={reorderNotes}
        onCreateFolder={createFolder}
        onRenameFolder={renameFolder}
        onToggleFolderCollapsed={toggleFolderCollapsed}
        onDeleteFolder={deleteFolder}
        onMoveNoteToFolder={moveNoteToFolder}
        onPreviewNoteFolder={previewNoteFolder}
        onSetNoteTags={setNoteTags}
        onSetNoteAiExcluded={setNoteAiExcluded}
        onSetFolderAiExcluded={setFolderAiExcluded}
        onSessionMovedToTrash={showSessionMovedToTrashToast}
        installedFontFamilies={installedFontFamilies}
        editorPreferences={editorPreferences}
        onEditorPreferencesChanged={updateEditorPreferences}
        recentEditorColors={recentEditorColors}
        onEditorColorUsed={rememberRecentEditorColor}
        layoutTransition={layoutTransition}
        pendingFind={pendingFind}
        onFindRequested={setPendingFind}
        onPendingFindHandled={() => setPendingFind(null)}
        pendingRenameNoteId={pendingRenameNoteId}
        onRenameRequested={setPendingRenameNoteId}
        onPendingRenameHandled={() => setPendingRenameNoteId(null)}
        sync={sync}
        syncGlyph={syncGlyph}
        syncArrivals={syncArrivals}
        aiStatus={aiStatus}
        aiChat={aiChat}
      />
      </EditorErrorBoundary>
      <StickyToast toast={sessionUndoStickyToast} timer={sessionUndoToastTimer} />
      <StickyToast toast={syncRemovalNotice.toast} timer={syncRemovalNotice.timer} />
      <Presence when={syncRemovalNotice.overlay}>
        {(notice) => (
          <SyncRemovedNoteOverlay
            notice={notice}
            onBringBack={() => void syncRemovalNotice.bringBack()}
            onClose={syncRemovalNotice.closeWindow}
          />
        )}
      </Presence>
      <Presence when={whatsNew}>
        {(value) => <WhatsNewCard whatsNew={value} onClose={dismissWhatsNew} />}
      </Presence>
      {launchIntro}
    </>
  );
}

function StickyEditor({
  note,
  notes,
  folders,
  trashedNotes,
  appTheme,
  layoutMode,
  isSidebarOpen,
  isEditorWide,
  onEditorWidthChange,
  setIsSidebarOpen,
  sidebarWidth,
  setSidebarWidth,
  onCreateNote,
  onDeleteNote,
  onDuplicateNote,
  onRestoreTrashedNote,
  onPurgeTrashedNote,
  onSelectNote,
  onNoteChanged,
  onAppThemeChanged,
  onLayoutModeChanged,
  onReorderNotes,
  onCreateFolder,
  onRenameFolder,
  onToggleFolderCollapsed,
  onDeleteFolder,
  onMoveNoteToFolder,
  onPreviewNoteFolder,
  onSetNoteTags,
  onSetNoteAiExcluded,
  onSetFolderAiExcluded,
  onSessionMovedToTrash,
  installedFontFamilies,
  editorPreferences,
  onEditorPreferencesChanged,
  recentEditorColors,
  onEditorColorUsed,
  layoutTransition,
  pendingFind,
  onFindRequested,
  onPendingFindHandled,
  pendingRenameNoteId,
  onRenameRequested,
  onPendingRenameHandled,
  sync,
  syncGlyph,
  syncArrivals,
  aiStatus,
  aiChat,
}) {
  const parsedStoredBlocks = useMemo(
    () => parseBlocksJSON(note.blocksJSON),
    [note.blocksJSON],
  );
  const initialEditorContent = useMemo(
    () =>
      parsedStoredBlocks ??
      (note.seedDemoContent ? NOTE_PANE_TEMPLATE_BLOCKS : EMPTY_BLOCKS),
    [note.seedDemoContent, parsedStoredBlocks],
  );
  const initialDisplayTitle = useMemo(
    () => getNoteDisplayTitle(note, initialEditorContent),
    [initialEditorContent, note],
  );

  const editor = useCreateBlockNote({
    schema,
    extensions: [
      BlockDragSelection,
      FindInNote,
      RemoteHighlight,
      FileDrop,
      NestDrop,
      DuplicateBlockKey,
      MediaDrag,
      MarkdownShortcutUndo,
      EditorMotion,
      ListMarkers,
      TextLists,
      SelectionDismissed,
      WebKitFocusScroll,
      // After the other keydown handlers, so only a Home or End none of them took falls back.
      LineBoundaryKeys,
      // Last, so every other keydown handler sees the Enter it takes.
      HangulCompositionEnter,
    ],
    initialContent: initialEditorContent,
    tabBehavior: "prefer-indent",
    // BlockNote paints this onto the drop cursor element, which resolves the token itself and
    // so follows a theme change without a new editor.
    dropCursor: {
      color: "var(--notepane-drop-cursor)",
      hooks: { computeDropPosition: computeEditorDropPosition },
    },
    tables: {
      splitCells: true,
      cellBackgroundColor: true,
      cellTextColor: true,
      headers: true,
    },
    uploadFile,
    pasteHandler: handleNotePanePaste,
  });
  const findInNote = useFindInNote(editor);
  const { openFind } = findInNote;
  const openFindInNote = useCallback(
    () => openFind(getFindSeedText(editor)),
    [editor, openFind],
  );
  useBlockNoteFloatingMenuGuard();
  useEffect(() => guardPasteSerialisation(editor), [editor]);
  const codeBlockToolTargets = useCodeBlockToolTargets();

  useEffect(() => installEditorClipboardListeners(editor), [editor]);

  const [title, setTitle] = useState(initialDisplayTitle);
  const editorSurfaceRef = useRef(null);
  const suppressFocusedTableCellRef = useRef(false);
  const pendingTableExtensionFocusRef = useRef(null);
  const focusedTableDecorationsRef = useRef(null);
  const [isTableCellSelectionDismissed, setIsTableCellSelectionDismissed] =
    useState(false);
  // Escape on selected cells hides the formatting toolbar and keeps the editor focused, so the next
  // selection the user makes, by keyboard too, brings it back.
  useEffect(() => editor.onSelectionChange(() => setIsTableCellSelectionDismissed(false)), [editor]);
  const [isMultiTableCellSelection, setIsMultiTableCellSelection] = useState(
    false,
  );
  const updateFocusedTableCell = useCallback(() => {}, []);
  useEffect(() => installFocusedTableCellDecorations(editor, {
    focusedTableDecorationsRef,
    pendingTableExtensionFocusRef,
    suppressFocusedTableCellRef,
  }), [editor]);
  useEffect(() => installTableExtensionFocusRestore(editor, {
    onRestore: updateFocusedTableCell,
    pendingTableExtensionFocusRef,
  }), [editor, updateFocusedTableCell]);
  const updateTableCellSelectionMode = useCallback(() => {
    const selection = editor.prosemirrorView?.state.selection;
    setIsMultiTableCellSelection(
      Boolean(
        selection?.$anchorCell &&
          selection?.$headCell &&
          selection.$anchorCell.pos !== selection.$headCell.pos,
      ),
    );
  }, [editor]);
  const [theme, setTheme] = useState(normalizeTheme(note.theme));
  const normalizedEditorPreferences = useMemo(
    () => normalizeEditorPreferences(editorPreferences),
    [editorPreferences],
  );
  const editorFontFamily = normalizedEditorPreferences.editorFontFamily;
  const appFontFamily = normalizedEditorPreferences.appFontFamily;
  const showTableOfContents = normalizedEditorPreferences.showTableOfContents;
  const keyboardShortcuts = normalizedEditorPreferences.keyboardShortcuts;
  const keyboardShortcutEnabled =
    normalizedEditorPreferences.keyboardShortcutEnabled;
  const matchesEnabledKeyboardShortcut = useCallback(
    (event, commandId) =>
      isKeyboardShortcutEnabled(keyboardShortcutEnabled, commandId) &&
      matchesKeyboardShortcut(event, keyboardShortcuts[commandId]),
    [keyboardShortcutEnabled, keyboardShortcuts],
  );
  const getEnabledShortcut = useCallback(
    (commandId) =>
      isKeyboardShortcutEnabled(keyboardShortcutEnabled, commandId)
        ? keyboardShortcuts[commandId]
        : "",
    [keyboardShortcutEnabled, keyboardShortcuts],
  );
  // AI features see a note in a folder kept away from AI as kept away itself, and not that folder.
  const aiNotes = useMemo(() => withFolderAiExclusion(notes, folders), [folders, notes]);
  const aiTrashedNotes = useMemo(() => withFolderAiExclusion(trashedNotes, folders), [folders, trashedNotes]);
  const aiFolders = useMemo(() => folders.filter((folder) => !folder.aiExcluded), [folders]);
  const [aiNote] = useMemo(() => withFolderAiExclusion([note], folders), [folders, note]);
  const aiCommands = useAiCommands({
    editor,
    aiStatus,
    aiExcluded: aiNote.aiExcludedByFolder ? "folder" : aiNote.aiExcluded === true && "note",
    matchesEnabledKeyboardShortcut,
  });
  const editorFontOptions = useMemo(
    () => getEditorFontFamilyOptions(installedFontFamilies, editorFontFamily),
    [editorFontFamily, installedFontFamilies],
  );
  const appFontOptions = useMemo(
    () => getEditorFontFamilyOptions(installedFontFamilies, appFontFamily),
    [appFontFamily, installedFontFamilies],
  );
  const appTypographyStyle = useMemo(() => {
    const appFontFamilyCss = getEditorFontFamilyCss(
      appFontFamily,
      appFontOptions,
    );
    return {
      "--notepane-ui-font": appFontFamilyCss,
      "--notepane-display-font": appFontFamilyCss,
      "--notepane-app-zoom": String(normalizedEditorPreferences.appZoom),
    };
  }, [appFontFamily, appFontOptions, normalizedEditorPreferences.appZoom]);
  const activeTheme = useAppliedTheme(normalizeAppTheme(appTheme).themeId);
  const normalizedLayoutMode = normalizeLayoutMode(layoutMode);
  useAiChatShortcut({
    chat: aiChat,
    enabled: normalizedLayoutMode === "tabs",
    matchesEnabledKeyboardShortcut,
    editor,
  });
  // The tabs sidebar groups sessions by folder; its visible order numbers the
  // tabs and drives Cmd+1..9 and the next/previous tab commands. The sticky
  // layout has no sidebar and keeps the plain session order.
  const sessionGrouping = useMemo(
    () => groupSessionNotes(notes, folders, note.id),
    [folders, note.id, notes],
  );
  const visibleSessionNotes =
    normalizedLayoutMode === "tabs" ? sessionGrouping.visibleNotes : notes;
  const visibleSessionNoteIds = useMemo(
    () => visibleSessionNotes.map((sessionNote) => sessionNote.id),
    [visibleSessionNotes],
  );
  const visibleSessionIndexById = useMemo(
    () => new Map(visibleSessionNoteIds.map((noteId, index) => [noteId, index])),
    [visibleSessionNoteIds],
  );
  const noteIndexById = useMemo(() => getNoteIndexById(notes), [notes]);
  const noteIndex = noteIndexById.get(note.id) ?? 0;
  const stickyAccentColor = resolveStickyAccentColor(theme, noteIndex);
  const stickyChromeStyle = useMemo(
    () =>
      normalizedLayoutMode === "sticky"
        ? getStickyShellStyle(theme, stickyAccentColor, activeTheme)
        : {},
    [activeTheme, normalizedLayoutMode, stickyAccentColor, theme],
  );
  const shellStyle = {
    ...stickyChromeStyle,
    ...appTypographyStyle,
    "--editor-font-family": getEditorFontFamilyCss(
      editorFontFamily,
      editorFontOptions,
    ),
  };
  const {
    close: closeOverlay,
    closeExclusive: closeExclusiveOverlays,
    closeTopmost: closeTopmostOverlay,
    exportFormatMenu,
    folderMenu,
    isAnyOpen: isAnyOverlayOpen,
    isColorPanelOpen,
    isExportDialogOpen,
    isMarkdownImportOpen,
    isModalOpen: isModalOverlayOpen,
    organizeNotes,
    mediaMenu,
    mediaPreviewBlockId,
    isPreferencesWindowOpen,
    isStickyActionBarOpen,
    isStickySettingsOpen,
    isStickyTrashConfirmOpen,
    isVersionHistoryOpen,
    open: openOverlay,
    pendingSessionCloseNote,
    pendingSessionTrashNote,
    profileMenu,
    sessionColorPanelNoteId,
    sessionTabMenu,
    sidebarMenu,
  } = useOverlayState();
  const [preferencesInitialPage, setPreferencesInitialPage] = useState(() => normalizePreferencePageId());
  const [isDefaultTemplateSuggestionVisible, setIsDefaultTemplateSuggestionVisible] =
    useState(
      () =>
        normalizedLayoutMode === "tabs" &&
        isEmptySessionDocument(initialEditorContent),
    );
  const [isEditorActive, setIsEditorActive] = useState(false);
  const [enteringSessionIds, setEnteringSessionIds] = useState(() => new Set());
  const [revealedSessionIds, setRevealedSessionIds] = useState(() => new Set());
  const [draggingSessionNoteId, setDraggingSessionNoteId] = useState(null);
  const [isPinned, setIsPinned] = useState(Boolean(note.alwaysOnTop));
  const [activeImageBlockId, setActiveImageBlockId] = useState(null);
  const [cropState, setCropState] = useState(null);
  const {
    exportToast,
    exportToastTimer,
    hideExportToast,
    showExportToast,
    showZoomGauge,
    zoomGauge,
  } = useStickyToasts();
  useEffect(() => {
    const reportFailedFile = (event) => {
      showExportToast(`Could not add ${event.detail.name}.`, "error");
    };
    window.addEventListener(FILE_INSERTION_FAILED_EVENT, reportFailedFile);
    return () => window.removeEventListener(FILE_INSERTION_FAILED_EVENT, reportFailedFile);
  }, [showExportToast]);
  const [noteVersions, setNoteVersions] = useState([]);
  const [isVersionBusy, setIsVersionBusy] = useState(false);
  const [tableOfContentsEntries, setTableOfContentsEntries] = useState(() =>
    extractTableOfContentsEntries(initialEditorContent),
  );
  const [activeTableOfContentsEntryIds, setActiveTableOfContentsEntryIds] =
    useState(() => (tableOfContentsEntries[0]?.id ? [tableOfContentsEntries[0].id] : []));
  const saveTimerRef = useRef(null);
  const saveRetryTimerRef = useRef(null);
  const isEditorDirtyRef = useRef(false);
  const {
    appearanceTimerRef,
    pendingAppearanceRef,
    pendingSessionAppearanceRef,
    scheduleAppearanceSave,
    scheduleSessionAppearanceSave,
    sessionAppearanceTimerRef,
  } = useNoteAppearance(note.id);
  const sessionTabRowsRef = useRef(new Map());
  const previousSessionTabRectsRef = useRef(null);
  // What the note holds on disk, as the editor serializes it, so opening a note (and any
  // transaction the editor's extensions make on mount) is not taken for an edit to write. A
  // template seed or a Markdown-only note starts empty: its blocks are new and get written.
  const lastSavedBlocksRef = useRef(null);
  if (lastSavedBlocksRef.current === null) {
    lastSavedBlocksRef.current = parsedStoredBlocks ? JSON.stringify(editor.document) : "";
  }
  const isSidebarCompact = normalizedLayoutMode === "tabs" && !isSidebarOpen;
  const sidebarState = isSidebarCompact ? "compact" : "expanded";
  // The width follows isSidebarCompact at once; the rail's structure only once the width settles.
  const sidebarRef = useRef(null);
  const sidebarStage = useSidebarStage(isSidebarCompact, sidebarRef);
  const isSidebarRailLayout = sidebarStage === "compact";
  const sidebarStyle = {
    "--session-sidebar-width": `${
      isSidebarCompact ? SIDEBAR_COMPACT_WIDTH : sidebarWidth
    }px`,
  };
  const isTableOfContentsVisible =
    normalizedLayoutMode === "tabs" &&
    showTableOfContents &&
    tableOfContentsEntries.length > 0;
  const shouldRenderChromeHeader =
    normalizedLayoutMode === "sticky" || !isWindowsRuntime();

  useEffect(() => {
    const portalStyleEntries = Object.entries({
      ...stickyChromeStyle,
      ...appTypographyStyle,
    });

    for (const [name, value] of portalStyleEntries) {
      document.body.style.setProperty(name, value);
    }

    return () => {
      for (const [name] of portalStyleEntries) {
        document.body.style.removeProperty(name);
      }
    };
  }, [appTypographyStyle, stickyChromeStyle]);

  useEffect(() => {
    setIsPinned(Boolean(note.alwaysOnTop));
  }, [note.alwaysOnTop, note.id]);

  useEffect(() => {
    setTitle(getNoteDisplayTitle(note, editor.document));
  }, [
    editor,
    note.blocksJSON,
    note.id,
    note.markdown,
    note.title,
    note.titleManuallyEdited,
  ]);

  // The window takes the page title as its own, which Mission Control and the Dock list it by.
  useEffect(() => {
    document.title = title;
  }, [title]);

  useEffect(() => {
    if (normalizedLayoutMode !== "sticky") {
      closeOverlay("stickySettings", "stickyTrashConfirm", "stickyActionBar");
    }
    if (normalizedLayoutMode !== "tabs") {
      closeOverlay("sessionTrashConfirm", "sessionCloseConfirm", "preferencesWindow");
    }
  }, [closeOverlay, normalizedLayoutMode, note.id]);

  useEffect(() => {
    if (!pendingSessionTrashNote) {
      return;
    }

    const stillVisible = visibleSessionNotes.some(
      (sessionNote) => sessionNote.id === pendingSessionTrashNote.id,
    );
    if (!stillVisible) {
      closeOverlay("sessionTrashConfirm");
    }
  }, [closeOverlay, pendingSessionTrashNote, visibleSessionNotes]);

  useEffect(() => {
    const handlePointerDown = (event) => {
      const target = event.target;
      if (!(target instanceof Element)) {
        return;
      }

      if (
        target.closest(".editor-font-setting-control") ||
        target.closest(".editor-floating-menu") ||
        target.closest(".session-tab-context-menu") ||
        target.closest(".export-format-menu") ||
        target.closest(".export-icon-button") ||
        target.closest(".profile-button") ||
        target.closest(".media-block-tools")
      ) {
        return;
      }

      closeOverlay("sessionTabMenu", "folderMenu", "exportFormatMenu", "mediaMenu", "profileMenu", "sidebarMenu");
      if (!target.closest(".sticky-header-actions")) {
        closeOverlay("stickyActionBar");
      }

      if (
        !target.closest("[data-testid='sticky-editor-surface']")
      ) {
        setIsEditorActive(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [closeOverlay]);

  // A note stored as Markdown only (from an old version) becomes blocks here. The blocks get IDs
  // from the note ID and their position (design 4장 1단계-5), as the main process gives template
  // blocks, so every device that converts the same note gets the same block IDs.
  useEffect(() => {
    if (parsedStoredBlocks || !note.markdown?.trim()) {
      return;
    }

    try {
      const blocks = assignBlockIds(note.id, editor.tryParseMarkdownToBlocks(note.markdown), { replace: true });
      if (blocks.length > 0) {
        editor.replaceBlocks(editor.document, blocks);
        setTableOfContentsEntries(extractTableOfContentsEntries(blocks));
      }
    } catch {
      const fallbackBlocks = assignBlockIds(note.id, [
        {
          type: "paragraph",
          content: note.markdown,
        },
      ]);
      editor.replaceBlocks(editor.document, fallbackBlocks);
      setTableOfContentsEntries(extractTableOfContentsEntries(fallbackBlocks));
    }
  }, [editor, note.id, note.markdown, parsedStoredBlocks]);

  const saveFailureShownRef = useRef(false);
  // Shown in the tabs header. A "saved" report only counts after a write it followed: a save
  // that found nothing to write leaves the status alone.
  const [saveStatus, setSaveStatus] = useState({ status: "idle", sequence: 0 });
  const handleSaveStateChanged = useCallback((state) => {
    setSaveStatus((current) =>
      state.status === "saved" && current.status !== "saving" && current.status !== "failed"
        ? current
        : { status: state.status, sequence: current.sequence + 1 },
    );
    if (state.status === "saving") {
      return;
    }
    if (state.status === "failed") {
      saveFailureShownRef.current = true;
      const reason = String(state.error?.message || "unknown error")
        .replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
      showExportToast(`Could not save this note: ${reason} Retrying...`, "error", { timeout: 0 });
      return;
    }
    if (saveFailureShownRef.current) {
      saveFailureShownRef.current = false;
      showExportToast("Note saved", "success");
    }
  }, [showExportToast]);

  const saveNowRef = useRef(null);
  const remoteContent = useRemoteNoteContent({
    editor,
    note,
    initialBlocks: parsedStoredBlocks,
    isEditorDirtyRef,
    lastSavedBlocksRef,
    saveNowRef,
  });

  // Opened after another device changed it (src/hooks/useSyncArrivals.js): what changed since
  // this window last had it lights up top to bottom, the first of it scrolled into view, and the
  // tab's mark goes.
  const syncArrival = useMemo(() => syncArrivals?.peek(note.id) ?? null, []);
  useEffect(() => {
    if (!syncArrival) {
      return undefined;
    }
    syncArrivals.take(note.id);
    const ids = changedTopLevelIds(parseBlocksJSON(syncArrival.before) ?? [], parsedStoredBlocks ?? []);
    if (ids.length === 0) {
      return undefined;
    }
    const frame = window.requestAnimationFrame(() => {
      highlightRemoteBlocks(editor, ids, { reveal: true });
      editor.domElement
        ?.querySelector(`.bn-block-outer[data-id="${CSS.escape(ids[0])}"]`)
        ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
    return () => window.cancelAnimationFrame(frame);
    // Once per opened note: the editor remounts for another note.
  }, []);

  const {
    getCurrentNoteSnapshot,
    retrySaveNow,
    saveNow,
    saveVersionNow,
    scheduleSave,
    updateAutomaticTitleFromBlocks,
  } = useNotePersistence({
    editor,
    isEditorDirtyRef,
    isVersionHistoryOpen,
    lastSavedBlocksRef,
    note,
    onNoteChanged,
    onSaveStateChanged: handleSaveStateChanged,
    saveRetryTimerRef,
    saveTimerRef,
    setNoteVersions,
    setTitle,
    remoteContent,
  });
  saveNowRef.current = saveNow;

  // Runs on every editor change. Unchanged entries and an already empty active list keep their
  // arrays, so React skips the renders: a new array each keystroke chained synchronous renders
  // until fast typing hit React's nested-update limit, which threw inside the editor's
  // transaction.
  const refreshTableOfContents = useCallback(() => {
    const entries = extractTableOfContentsEntries(editor.document);
    setTableOfContentsEntries((previous) => (
      areTableOfContentsEntriesEqual(previous, entries) ? previous : entries
    ));
  }, [editor]);

  useEffect(() => {
    const surface = editorSurfaceRef.current;
    if (!surface || !isTableOfContentsVisible || tableOfContentsEntries.length === 0) {
      setActiveTableOfContentsEntryIds((previous) => (previous.length === 0 ? previous : []));
      return undefined;
    }

    let frameId = 0;
    const updateActiveHeading = () => {
      frameId = 0;
      const surfaceTop = surface.getBoundingClientRect().top;
      const activationLine = surfaceTop + 48;
      const blocks = tableOfContentsEntries
        .map((entry) => ({ entry, element: getEditorBlockElement(entry.id) }))
        .filter(({ element }) => element);
      if (blocks.length === 0) return;

      const currentIndex = blocks.reduce((index, block, nextIndex) => (
        block.element.getBoundingClientRect().top <= activationLine ? nextIndex : index
      ), 0);
      const current = blocks[currentIndex];
      const activeIds = [current.entry.id];
      for (let index = currentIndex - 1; index >= 0; index -= 1) {
        if (blocks[index].entry.level < current.entry.level) {
          activeIds.push(blocks[index].entry.id);
          break;
        }
      }

      setActiveTableOfContentsEntryIds((previous) => (
        previous.length === activeIds.length && previous.every((id, index) => id === activeIds[index])
          ? previous
          : activeIds
      ));
    };
    const scheduleActiveHeadingUpdate = () => {
      if (!frameId) frameId = window.requestAnimationFrame(updateActiveHeading);
    };

    surface.addEventListener("scroll", scheduleActiveHeadingUpdate, { passive: true });
    window.addEventListener("resize", scheduleActiveHeadingUpdate);
    scheduleActiveHeadingUpdate();
    return () => {
      surface.removeEventListener("scroll", scheduleActiveHeadingUpdate);
      window.removeEventListener("resize", scheduleActiveHeadingUpdate);
      if (frameId) window.cancelAnimationFrame(frameId);
    };
  }, [isTableOfContentsVisible, tableOfContentsEntries]);

  const handleEditorChange = useCallback(() => {
    if (!isEmptySessionDocument(editor.document)) {
      setIsDefaultTemplateSuggestionVisible(false);
    }
    updateAutomaticTitleFromBlocks(editor.document);
    refreshTableOfContents();
    // Another device's version coming in is not an edit to save (design 5.3-6).
    if (remoteContent.isApplying()) {
      return;
    }
    isEditorDirtyRef.current = true;
    scheduleSave();
  }, [editor, refreshTableOfContents, remoteContent, scheduleSave, updateAutomaticTitleFromBlocks]);

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      if (isEditorDirtyRef.current) {
        void saveNow();
      }
    }, 30000);
    const flushWhenHidden = () => {
      if (document.visibilityState === "hidden" && isEditorDirtyRef.current) {
        void saveNow();
      }
    };
    document.addEventListener("visibilitychange", flushWhenHidden);
    window.addEventListener("pagehide", flushWhenHidden);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", flushWhenHidden);
      window.removeEventListener("pagehide", flushWhenHidden);
    };
  }, [saveNow]);

  const openVersionHistory = useCallback(async () => {
    openOverlay("versionHistory");
    setIsVersionBusy(true);
    try {
      setNoteVersions(await electronApi?.listNoteVersions?.(note.id) ?? []);
    } finally {
      setIsVersionBusy(false);
    }
  }, [note.id, openOverlay]);

  const restoreVersion = useCallback(async (version) => {
    setIsVersionBusy(true);
    try {
      await saveNow();
      const restored = await electronApi?.restoreNoteVersion?.({ noteId: note.id, versionId: version.id });
      if (!restored) return;
      const blocks = JSON.parse(restored.blocksJSON);
      editor.replaceBlocks(editor.document, blocks);
      lastSavedBlocksRef.current = restored.blocksJSON;
      remoteContent.adoptShown(restored);
      setTitle(restored.title);
      onNoteChanged(restored);
      setNoteVersions(await electronApi.listNoteVersions(note.id));
    } finally {
      setIsVersionBusy(false);
    }
  }, [editor, note.id, onNoteChanged, remoteContent, saveNow]);

  useEffect(() => {
    refreshTableOfContents();
  }, [note.id, refreshTableOfContents]);

  const updateTheme = useCallback(
    (nextTheme) => {
      const normalizedTheme = normalizeTheme(nextTheme);
      setTheme(normalizedTheme);
      onNoteChanged({
        ...note,
        title: normalizeTitle(title),
        titleManuallyEdited: isTitleManuallyEdited(note),
        theme: normalizedTheme,
      });
      scheduleAppearanceSave(title, normalizedTheme);
    },
    [note, onNoteChanged, scheduleAppearanceSave, title],
  );

  const updateSessionNoteTheme = useCallback(
    (sessionNoteId, nextTheme) => {
      const targetNote =
        notes.find((sessionNote) => sessionNote.id === sessionNoteId) ??
        (note.id === sessionNoteId ? note : null);

      if (!targetNote) {
        return;
      }

      const normalizedTheme = normalizeTheme(nextTheme);
      const updatedNote = {
        ...targetNote,
        title: getNoteDisplayTitle(
          targetNote,
          targetNote.id === note.id ? editor.document : null,
        ),
        titleManuallyEdited: isTitleManuallyEdited(targetNote),
        theme: normalizedTheme,
      };

      if (targetNote.id === note.id) {
        setTheme(normalizedTheme);
      }

      onNoteChanged(updatedNote);
      scheduleSessionAppearanceSave(updatedNote, normalizedTheme);
    },
    [
      note,
      notes,
      editor,
      onNoteChanged,
      scheduleSessionAppearanceSave,
    ],
  );

  const updateGlobalEditorPreferences = useCallback(
    (nextEditorPreferences) => {
      void onEditorPreferencesChanged?.(normalizeEditorPreferences(
        nextEditorPreferences,
        normalizedEditorPreferences,
      ));
    },
    [normalizedEditorPreferences, onEditorPreferencesChanged],
  );

  // A new callout starts with the icon and background colour last given to one.
  useEffect(() => connectCalloutDefaults(
    editor,
    normalizedEditorPreferences.calloutDefaults,
    (calloutDefaults) => updateGlobalEditorPreferences({ ...normalizedEditorPreferences, calloutDefaults }),
  ), [editor, normalizedEditorPreferences, updateGlobalEditorPreferences]);

  // Cmd/Ctrl+=, - and 0 zoom the whole app as Notion does; Electron applies the stored zoom to every
  // window. The gauge also shows at either end, so a press that cannot zoom further still answers.
  // The zoom this window asked for last. A press that comes before this window's preferences show
  // it steps from it, so every press takes its step.
  const requestedAppZoomRef = useRef(null);
  useEffect(() => {
    if (requestedAppZoomRef.current === normalizedEditorPreferences.appZoom) {
      requestedAppZoomRef.current = null;
    }
  }, [normalizedEditorPreferences.appZoom]);

  const setAppZoom = useCallback(
    (nextAppZoom) => {
      requestedAppZoomRef.current = nextAppZoom;
      updateGlobalEditorPreferences({
        ...normalizedEditorPreferences,
        appZoom: nextAppZoom,
      });
      showZoomGauge(nextAppZoom);
    },
    [normalizedEditorPreferences, showZoomGauge, updateGlobalEditorPreferences],
  );

  const toggleTableOfContents = useCallback(() => {
    updateGlobalEditorPreferences({
      ...normalizedEditorPreferences,
      showTableOfContents: !showTableOfContents,
    });
  }, [normalizedEditorPreferences, showTableOfContents, updateGlobalEditorPreferences]);

  // In the desktop app the step is taken in the main process, from the stored zoom, one press
  // after another: a step worked out here could start from a zoom this window has not caught up
  // with yet, and two presses would then ask for the same zoom. The gauge shows the zoom expected
  // at once, then the one stored.
  const adjustAppZoom = useCallback(
    (direction) => {
      const expectedAppZoom =
        stepAppZoom(requestedAppZoomRef.current ?? normalizedEditorPreferences.appZoom, direction);
      if (!electronApi?.stepAppZoom) {
        setAppZoom(expectedAppZoom);
        return;
      }
      requestedAppZoomRef.current = expectedAppZoom;
      showZoomGauge(expectedAppZoom);
      void electronApi.stepAppZoom(direction).then((storedEditorPreferences) => {
        const storedAppZoom = storedEditorPreferences?.appZoom;
        if (typeof storedAppZoom === "number" && requestedAppZoomRef.current === expectedAppZoom) {
          requestedAppZoomRef.current = null;
          showZoomGauge(storedAppZoom);
        }
      });
    },
    [normalizedEditorPreferences.appZoom, setAppZoom, showZoomGauge],
  );

  const resetAppZoom = useCallback(() => {
    setAppZoom(DEFAULT_APP_ZOOM);
  }, [setAppZoom]);

  const selectTableOfContentsEntry = useCallback(
    (entry) => {
      const block = findBlockById(editor.document, entry?.id);
      if (!block) {
        return;
      }

      try {
        editor.focus();
        editor.setTextCursorPosition(block, "start");
      } catch {
        try {
          editor.setSelection(block, block);
        } catch {
          // The scroll target is still useful if this block type rejects selection.
        }
      }

      window.requestAnimationFrame(() => {
        scrollEditorBlockIntoView(entry.id);
      });
    },
    [editor],
  );

  const focusEditor = useCallback(() => {
    setIsEditorActive(true);
    window.requestAnimationFrame(() => {
      focusLastEditorBlock(editor);
    });
  }, [editor]);

  useEffect(() => {
    setIsEditorActive(true);
    const animationFrame = window.requestAnimationFrame(() => {
      // A note opened from note search has already focused its find field.
      if (isEditableFormTarget(document.activeElement)) {
        return;
      }
      focusOpenedNote(editor);
    });

    return () => {
      window.cancelAnimationFrame(animationFrame);
    };
  }, [editor]);

  const applyDefaultTemplate = useCallback(() => {
    const templateBlocks = JSON.parse(NOTE_PANE_TEMPLATE_BLOCKS_JSON);
    editor.replaceBlocks(editor.document, templateBlocks);
    setIsDefaultTemplateSuggestionVisible(false);
    handleEditorChange();
    focusEditor();
  }, [editor, focusEditor, handleEditorChange]);

  const useTemplateSession = useCallback(async () => {
    if (!note.seedDemoContent) {
      return;
    }

    // The template is already in the editor; writing it marks the note as no
    // longer a template seed, so it is written even though no edit was made.
    isEditorDirtyRef.current = true;
    const savedNote = electronApi ? await saveNow({ force: true }) : null;
    const nextNote = savedNote?.id
      ? savedNote
      : {
          ...note,
          blocksJSON: JSON.stringify(editor.document),
          markdown: "",
          seedDemoContent: false,
          updatedAt: Date.now(),
        };

    setTitle(getNoteDisplayTitle(nextNote, editor.document));
    onNoteChanged(nextNote);
    focusEditor();
  }, [editor, focusEditor, note, onNoteChanged, saveNow]);

  // A sticky window is too small for Preferences; it opens from the tabs window only.
  const canOpenPreferences = normalizedLayoutMode !== "sticky";

  // Without a page, Settings opens on the first page of its sidebar.
  const openPreferencesPage = useCallback((pageId) => {
    if (!canOpenPreferences) {
      return;
    }
    setPreferencesInitialPage(normalizePreferencePageId(pageId));
    openOverlay("preferencesWindow");
  }, [canOpenPreferences, openOverlay]);

  const openPreferences = useCallback(() => {
    openPreferencesPage();
  }, [openPreferencesPage]);

  // The sync pill opens Settings > Sync, or the confirmation itself while deletions from another
  // device wait for an answer.
  const openSyncFromPill = useCallback((status) => {
    if (status?.state === "deletions-to-confirm") {
      sync.setRequest({ type: "deletions" });
      return;
    }
    openPreferencesPage("sync");
  }, [openPreferencesPage, sync]);

  const requestNewSession = useCallback(() => {
    closeExclusiveOverlays();
    void onCreateNote({ template: "blank" });
  }, [closeExclusiveOverlays, onCreateNote]);

  // The profile button opens its menu under itself; a second click closes it.
  const toggleProfileMenu = useCallback((event) => {
    if (profileMenu) {
      closeOverlay("profileMenu");
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    openOverlay("profileMenu", { left: rect.left, top: rect.top, width: rect.width, height: rect.height, align: "start" });
  }, [closeOverlay, openOverlay, profileMenu]);

  const openStickySettings = useCallback(() => {
    openOverlay("stickySettings");
  }, [openOverlay]);

  const toggleLayoutMode = useCallback(() => {
    closeExclusiveOverlays();
    void onLayoutModeChanged(normalizedLayoutMode === "tabs" ? "sticky" : "tabs");
  }, [closeExclusiveOverlays, normalizedLayoutMode, onLayoutModeChanged]);

  const openSidebar = useCallback(() => {
    setSidebarWidth((currentWidth) =>
      Math.max(currentWidth || SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MIN_WIDTH),
    );
    setIsSidebarOpen(true);
  }, []);

  const togglePin = useCallback(async () => {
    const nextPinned = !isPinned;
    setIsPinned(nextPinned);
    closeOverlay("colorPanel");
    onNoteChanged({
      ...note,
      title: normalizeTitle(title),
      titleManuallyEdited: isTitleManuallyEdited(note),
      theme,
      alwaysOnTop: nextPinned,
    });

    try {
      const resolvedPinned = electronApi
        ? await electronApi.setAlwaysOnTop(nextPinned)
        : nextPinned;
      setIsPinned(Boolean(resolvedPinned));
      onNoteChanged({
        ...note,
        title: normalizeTitle(title),
        titleManuallyEdited: isTitleManuallyEdited(note),
        theme,
        alwaysOnTop: Boolean(resolvedPinned),
      });
    } catch (error) {
      setIsPinned(!nextPinned);
      onNoteChanged({
        ...note,
        title: normalizeTitle(title),
        titleManuallyEdited: isTitleManuallyEdited(note),
        theme,
        alwaysOnTop: !nextPinned,
      });
      showExportToast(error.message || "Pin failed.", "error");
    }
  }, [closeOverlay, isPinned, note, onNoteChanged, showExportToast, theme, title]);

  const closeCurrentWindow = useCallback(() => {
    closeOverlay("stickyActionBar");
    void electronApi?.closeCurrentWindow?.();
  }, [closeOverlay]);

  const { runExport, copyMarkdown } = useNoteExport({
    editor,
    note,
    title,
    notes,
    folders,
    showToast: showExportToast,
    hideToast: hideExportToast,
  });

  // The export menu's one-click PDF and Markdown, and the export shortcut: the open note with the
  // usual settings (light colours, A4, images inside the file, no front matter).
  const exportNote = useCallback(async (type = "pdf") => {
    closeOverlay("exportFormatMenu");
    await runExport({
      scope: "note",
      format: type,
      options: { ...DEFAULT_EXPORT_OPTIONS, frontMatter: false },
    });
  }, [closeOverlay, runExport]);

  const openExportFormatMenu = useCallback((event) => {
    openOverlay("exportFormatMenu", getExportMenuAnchor(event.currentTarget));
  }, [openOverlay]);

  const importMarkdownFile = useCallback(async (file) => {
    if (!file || typeof file.text !== "function") {
      throw new Error("Choose a Markdown file to import.");
    }
    if (!/\.(md|markdown)$/i.test(file.name || "")) {
      throw new Error("Only .md and .markdown files can be imported.");
    }
    if (file.size > MAX_MARKDOWN_IMPORT_FILE_SIZE) {
      throw new Error("This Markdown file is larger than the 512 MB import limit.");
    }

    try {
      const markdown = await file.text();
      // The blocks pasting this Markdown gives. Paste parses BlockNote's HTML of the parsed blocks
      // once more, which drops whitespace BlockNote's Markdown parser keeps: a space at the start of
      // each line after a hard break, and runs of spaces.
      const blocks = editor.tryParseHTMLToBlocks(withSelfRemovingChangeSubscriptions(
        editor,
        () => editor.blocksToFullHTML(
          editor.tryParseMarkdownToBlocks(normalizePastedMarkdownForBlockNote(markdown).markdown),
        ),
      ));
      if (blocks.length === 0) {
        throw new Error("This Markdown file is empty.");
      }
      const cursorBlock = editor.getTextCursorPosition().block;
      const insertedBlocks = editor.insertBlocks(blocks, cursorBlock, "after");
      if (isEmptyParagraphBlock(cursorBlock)) {
        editor.removeBlocks([cursorBlock]);
      }
      const firstInsertedBlock = insertedBlocks?.[0];
      if (firstInsertedBlock) {
        editor.focus();
        try {
          editor.setTextCursorPosition(firstInsertedBlock, "start");
        } catch {
          // Media-only Markdown imports may not expose a text cursor.
        }
      }
      refreshTableOfContents();
      scheduleSave();
      closeOverlay("markdownImport");
      showExportToast(`${file.name || "Markdown file"} imported`, "success");
    } catch (error) {
      throw new Error(error.message || "Markdown import failed.");
    }
  }, [closeOverlay, editor, refreshTableOfContents, scheduleSave, showExportToast]);

  const exportDataBackup = useCallback(async () => {
    if (!electronApi?.exportBackup) {
      showExportToast("Data backup is available in the desktop app.", "error");
      return { canceled: true };
    }

    showExportToast("Exporting backup...", "progress", { timeout: 0 });
    try {
      await saveNow();
      const result = await electronApi.exportBackup();
      if (result?.canceled) {
        hideExportToast();
        return result;
      }
      showExportToast("Backup exported", "success");
      return result;
    } catch (error) {
      showExportToast(error.message || "Backup export failed.", "error");
      return { canceled: true, error: true };
    }
  }, [electronApi, hideExportToast, saveNow, showExportToast]);

  const importDataBackup = useCallback(async () => {
    if (!electronApi?.importBackup) {
      showExportToast("Data restore is available in the desktop app.", "error");
      return { canceled: true };
    }

    try {
      await saveNow();
      const result = await electronApi.importBackup();
      if (result?.canceled) {
        return result;
      }
      showExportToast("Backup imported", "success");
      return result;
    } catch (error) {
      showExportToast(error.message || "Backup import failed.", "error");
      return { canceled: true, error: true };
    }
  }, [electronApi, saveNow, showExportToast]);

  useEffect(() => {
    return electronApi?.onOpenPreferences?.(openPreferences);
  }, [openPreferences]);

  useEffect(() => {
    return electronApi?.onCreateNoteRequested?.(requestNewSession);
  }, [requestNewSession]);

  useEffect(() => {
    const handlePreferencesShortcut = (event) => {
      // Left unhandled in a sticky window, where the app menu item is disabled too.
      if (
        !canOpenPreferences ||
        isShortcutRecorderTarget(event.target) ||
        !matchesEnabledKeyboardShortcut(event, "preferences")
      ) {
        return;
      }

      event.preventDefault();
      // The shortcut that opened Settings closes it again.
      if (isPreferencesWindowOpen) {
        closeOverlay("preferencesWindow");
        return;
      }
      openPreferences();
    };

    document.addEventListener("keydown", handlePreferencesShortcut, true);
    return () => {
      document.removeEventListener("keydown", handlePreferencesShortcut, true);
    };
  }, [
    canOpenPreferences,
    closeOverlay,
    isPreferencesWindowOpen,
    matchesEnabledKeyboardShortcut,
    openPreferences,
  ]);

  // Resolves to the id of the note the window landed on, or null when the
  // switch failed.
  const selectSidebarNote = useCallback(
    async (noteId) => {
      if (noteId === note.id) {
        return noteId;
      }

      await saveNow();
      const landedNote = await onSelectNote(noteId);
      return landedNote?.id ?? null;
    },
    [note.id, onSelectNote, saveNow],
  );

  const notePalette = useNoteSearchPalette({
    editor,
    folders,
    normalizedLayoutMode,
    note,
    notes,
    onFindRequested,
    onPendingFindHandled,
    openFind,
    pendingFind,
    selectSidebarNote,
  });

  useChromeShortcuts({
    adjustAppZoom,
    closeFindInNote: findInNote.closeFind,
    closeOverlay,
    closeSearchPalette: notePalette.closePalette,
    isExportFormatMenuOpen: Boolean(exportFormatMenu),
    isFindInNoteOpen: findInNote.isOpen,
    isSearchPaletteOpen: notePalette.query !== null,
    openFindInNote,
    openOverlay,
    openSearchPalette: notePalette.openPalette,
    normalizedLayoutMode,
    exportNote,
    focusEditor,
    matchesEnabledKeyboardShortcut,
    onEditorWidthChange,
    requestNewSession,
    resetAppZoom,
    saveVersionNow,
    setIsSidebarOpen,
    showExportToast,
    toggleLayoutMode,
    toggleTableOfContents,
  });

  useEffect(() => {
    if (!isAnyOverlayOpen) {
      return undefined;
    }

    // Escape closes the topmost layer only. A dialog or menu that handles its
    // own Escape (confirmations, dropdowns, the crop dialog, the shortcut
    // recorder) keeps it, so the panel beneath stays open.
    const handleEscape = (event) => {
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        isShortcutRecorderTarget(event.target) ||
        document.querySelector(
          ":is(.trash-confirm-backdrop, .markdown-import-backdrop, .notepane-dropdown-menu, .crop-dialog):not([data-state='closing'])",
        )
      ) {
        return;
      }
      if (closeTopmostOverlay()) {
        event.preventDefault();
      }
    };

    document.addEventListener("keydown", handleEscape, true);
    return () => {
      document.removeEventListener("keydown", handleEscape, true);
    };
  }, [
    closeTopmostOverlay,
    isAnyOverlayOpen,
    isColorPanelOpen,
    isPreferencesWindowOpen,
    isStickySettingsOpen,
    isStickyTrashConfirmOpen,
    isStickyActionBarOpen,
    isVersionHistoryOpen,
    pendingSessionTrashNote,
    pendingSessionCloseNote,
    sessionColorPanelNoteId,
    sessionTabMenu,
    exportFormatMenu,
    isMarkdownImportOpen,
  ]);

  useSmoothCaret(editor, editorSurfaceRef, normalizedEditorPreferences);
  const shellRef = useRef(null);
  useMountWithoutFades(shellRef);
  const { update: appUpdate, downloadUpdate, installUpdate, openRelease } = useAppUpdate();

  useEditorSurfaceShortcuts({
    activeImageBlockId,
    editor,
    isAnyOverlayOpen,
    isEditorActive,
    recentEditorColors,
    scheduleSave,
    setIsEditorActive,
    setIsTableCellSelectionDismissed,
    updateFocusedTableCell,
  });

  useEffect(() => {
    const handleImageClick = (event) => {
      const target = event.target;
      if (!(target instanceof Element)) {
        return;
      }

      if (
        target.closest(".image-tools, .bn-formatting-toolbar, .crop-dialog, .media-block-tools")
      ) {
        return;
      }

      const image = target.closest("img.bn-visual-media");
      if (!image) {
        setActiveImageBlockId(null);
        return;
      }

      const block = findImageBlockForElement(editor.document, image);
      if (!block) {
        return;
      }

      setActiveImageBlockId(block.id);
      try {
        editor.setSelection(block, block);
      } catch {
        // Media selection is best-effort; the toolbar still works from block id.
      }
    };

    // BlockNote's caption and rename fields close on Enter or Escape and leave focus nowhere, so
    // Cmd+Z would do nothing until the user clicked back in. The editor takes focus back with the
    // file block still selected. This runs after the field's own key handler.
    const returnFocusFromFileField = (event) => {
      if (
        (event.key === "Enter" || event.key === "Escape") &&
        !event.isComposing &&
        event.target instanceof Element &&
        event.target.matches("input[name='file-caption'], input[name='file-name']")
      ) {
        editor.focus();
      }
    };

    document.addEventListener("click", handleImageClick, true);
    document.addEventListener("keydown", returnFocusFromFileField);
    return () => {
      document.removeEventListener("click", handleImageClick, true);
      document.removeEventListener("keydown", returnFocusFromFileField);
    };
  }, [editor]);

  const downloadActiveImage = useCallback(async (selectedBlock) => {
    const block = selectedBlock?.id
      ? findBlockById(editor.document, selectedBlock.id) ?? selectedBlock
      : findBlockById(editor.document, activeImageBlockId);
    const url = block?.props?.url;
    if (!url) {
      return;
    }

    const defaultName = block.props.name?.trim() || imageFileName("", url);
    if (electronApi?.saveAsset) {
      await electronApi.saveAsset({
        url,
        defaultName,
        kind: block.type === "image" ? "image" : "file",
      });
      return;
    }

    downloadInBrowser(url, defaultName);
  }, [activeImageBlockId, editor]);

  const copyActiveImage = useCallback(async (selectedBlock) => {
    const url = findBlockById(editor.document, selectedBlock?.id ?? activeImageBlockId)
      ?.props?.url;
    if (!url) {
      return;
    }

    try {
      await copyImageToClipboard(url);
      showExportToast("Image copied", "success");
    } catch (error) {
      showExportToast(error.message || "Image copy failed.", "error");
    }
  }, [activeImageBlockId, editor, showExportToast]);

  const openCropDialog = useCallback(async (selectedBlock) => {
    const block = findBlockById(editor.document, selectedBlock?.id ?? activeImageBlockId);
    const { url, crop } = getCropSource(block?.props);
    if (!url) {
      return;
    }

    await preloadCropSource(url);
    setCropState({
      blockId: block.id,
      sourceUrl: url,
      crop,
    });
  }, [activeImageBlockId, editor]);

  const { getMediaActions, openMediaMenuAtButton } = useMediaContextMenu({
    editor,
    openOverlay,
    closeOverlay,
    showToast: showExportToast,
    onSave: downloadActiveImage,
    onCopyImage: canCopyImageToClipboard() ? copyActiveImage : undefined,
    onCrop: openCropDialog,
  });
  // The six-dot menu's Caption and Rename...: the media menu's field, under the six dots.
  const editMediaFieldFromBlockMenu = useCallback((blockId, field, handleRect) => {
    openOverlay("mediaMenu", { blockId, x: handleRect.left, y: handleRect.bottom + 4, field });
  }, [openOverlay]);
  const mediaMenuBlock = mediaMenu ? findBlockById(editor.document, mediaMenu.blockId) : null;
  const mediaPreviewBlock = mediaPreviewBlockId
    ? findBlockById(editor.document, mediaPreviewBlockId)
    : null;

  const startHeaderWindowDrag = useCallback(
    (event) => {
      const target = event.target;
      if (
        target instanceof Element &&
        (isEditableFormTarget(target) ||
          target.closest("button, a, [role='button'], [role='switch'], [role='tab']"))
      ) {
        return;
      }

      if (
        event.button !== 0 ||
        normalizedLayoutMode !== "sticky" ||
        !electronApi?.moveWindowBy
      ) {
        return;
      }

      let previousScreenX = event.screenX;
      let previousScreenY = event.screenY;

      const moveWindow = (pointerEvent) => {
        const deltaX = pointerEvent.screenX - previousScreenX;
        const deltaY = pointerEvent.screenY - previousScreenY;
        previousScreenX = pointerEvent.screenX;
        previousScreenY = pointerEvent.screenY;

        if (deltaX === 0 && deltaY === 0) {
          return;
        }

        void electronApi.moveWindowBy({ deltaX, deltaY });
      };

      const stopWindowDrag = () => {
        window.removeEventListener("pointermove", moveWindow);
        window.removeEventListener("pointerup", stopWindowDrag);
        window.removeEventListener("pointercancel", stopWindowDrag);
      };

      event.currentTarget.setPointerCapture?.(event.pointerId);
      window.addEventListener("pointermove", moveWindow);
      window.addEventListener("pointerup", stopWindowDrag);
      window.addEventListener("pointercancel", stopWindowDrag);
    },
    [normalizedLayoutMode],
  );

  const applyCrop = useCallback(
    async (croppedDataUrl, crop) => {
      const croppedUrl = await storeDataUrlAsAsset(croppedDataUrl);
      const block = findBlockById(editor.document, cropState?.blockId);
      if (!block) {
        return;
      }

      editor.updateBlock(block, {
        props: {
          url: croppedUrl,
          originalUrl: cropState.sourceUrl,
          croppedUrl,
          cropX: crop.x,
          cropY: crop.y,
          cropWidth: crop.width,
          cropHeight: crop.height,
          name: ensurePngName(block.props.name || "cropped-image.png"),
          showPreview: true,
        },
      });
      setActiveImageBlockId(block.id);
      setCropState(null);
      scheduleSave();
    },
    [cropState, editor, scheduleSave],
  );


  const sessionColorPanelNote = useMemo(
    () =>
      visibleSessionNotes.find(
        (sessionNote) => sessionNote.id === sessionColorPanelNoteId,
      ) ??
      notes.find((sessionNote) => sessionNote.id === sessionColorPanelNoteId) ??
      null,
    [notes, sessionColorPanelNoteId, visibleSessionNotes],
  );

  const sessionTabMenuNote = useMemo(
    () =>
      visibleSessionNotes.find(
        (sessionNote) => sessionNote.id === sessionTabMenu?.noteId,
      ) ??
      notes.find((sessionNote) => sessionNote.id === sessionTabMenu?.noteId) ??
      null,
    [notes, sessionTabMenu, visibleSessionNotes],
  );

  const getSessionDisplayTitle = useCallback(
    (sessionNote) =>
      getNoteDisplayTitle(
        sessionNote,
        sessionNote?.id === note.id ? editor.document : null,
      ),
    [editor, note.id],
  );

  const openSessionTabMenu = useCallback((sessionNote, event) => {
    event.preventDefault();
    openOverlay("sessionTabMenu", {
      noteId: sessionNote.id,
      x: event.clientX,
      y: event.clientY,
    });
  }, [openOverlay]);

  const openSessionColorPanel = useCallback((sessionNoteId) => {
    openOverlay("sessionColorPanel", sessionNoteId);
  }, [openOverlay]);

  // Every session counts, hidden ones in a collapsed folder too, so opening a folder reveals its
  // tabs with the folder's fade rather than the new session animation.
  useEffect(() => {
    const sessionIds = notes.map((sessionNote) => sessionNote.id);

    const newSessionIds = collectNewSessionTabIds(sessionIds);

    if (newSessionIds.length === 0) {
      return undefined;
    }

    setEnteringSessionIds((currentIds) => {
      const nextIds = new Set(currentIds);
      newSessionIds.forEach((id) => nextIds.add(id));
      return nextIds;
    });

    const timerId = window.setTimeout(() => {
      setEnteringSessionIds((currentIds) => {
        const nextIds = new Set(currentIds);
        newSessionIds.forEach((id) => nextIds.delete(id));
        return nextIds;
      });
    }, SESSION_TAB_ENTER_MS);

    return () => window.clearTimeout(timerId);
  }, [notes]);

  // A folder that opens fades in only the rows it reveals: sessions that existed but were hidden.
  // The open note's tab, which a closed folder keeps, was showing already, so it never fades. Set
  // before paint, so a revealed row never shows a frame at full opacity first.
  const previousSessionVisibilityRef = useRef(null);
  useLayoutEffect(() => {
    const visibleIds = new Set(sessionGrouping.visibleNotes.map((sessionNote) => sessionNote.id));
    const knownIds = new Set(notes.map((sessionNote) => sessionNote.id));
    const previous = previousSessionVisibilityRef.current;
    previousSessionVisibilityRef.current = { visibleIds, knownIds };
    if (!previous) {
      return undefined;
    }

    const revealedIds = [...visibleIds].filter(
      (id) => !previous.visibleIds.has(id) && previous.knownIds.has(id),
    );
    if (revealedIds.length === 0) {
      return undefined;
    }

    // The timer is not cleared by the next change, so a row's class always goes and a later
    // reveal of the same row fades again.
    setRevealedSessionIds((currentIds) => new Set([...currentIds, ...revealedIds]));
    window.setTimeout(() => {
      setRevealedSessionIds((currentIds) => {
        const nextIds = new Set(currentIds);
        revealedIds.forEach((id) => nextIds.delete(id));
        return nextIds;
      });
    }, SESSION_TAB_ENTER_MS);
    return undefined;
  }, [notes, sessionGrouping]);

  const {
    cancelSessionRename,
    changeDraftSessionTitle,
    commitSessionRename,
    confirmCloseCurrentTab,
    confirmDeleteSessionNote,
    draftSessionTitle,
    duplicateSessionNote,
    editingSessionId,
    openSessionAsSticky,
    removingSessionIds,
    requestDeleteSessionNote,
    requestSessionRename,
    selectSessionTab,
    startSessionRename,
  } = useSessionTabActions({
    closeCurrentWindow,
    closeOverlay,
    editor,
    getCurrentNoteSnapshot,
    getSessionDisplayTitle,
    matchesEnabledKeyboardShortcut,
    normalizedLayoutMode,
    note,
    onDeleteNote,
    onDuplicateNote,
    onNoteChanged,
    onPendingRenameHandled,
    onRenameRequested,
    onSessionMovedToTrash,
    openOverlay,
    pendingRenameNoteId,
    pendingSessionCloseNote,
    pendingSessionTrashNote,
    saveNow,
    scheduleAppearanceSave,
    selectSidebarNote,
    setTitle,
    showExportToast,
    theme,
    visibleSessionNotes,
  });

  const getSessionTabRowClassName = useCallback(
    (sessionNote) =>
      [
        "session-tab-row",
        resolveSessionTabAccentColor(sessionNote.theme) ? "" : "is-plain",
        sessionNote.id === note.id ? "active" : "",
        enteringSessionIds.has(sessionNote.id) ? "is-entering" : "",
        revealedSessionIds.has(sessionNote.id) ? "is-revealed" : "",
        removingSessionIds.has(sessionNote.id) ? "is-leaving" : "",
        draggingSessionNoteId === sessionNote.id ? "is-dragging" : "",
        sessionNote.versionOf ? "is-sync-version" : "",
        sessionNote.id !== note.id && syncArrivals?.unseen.has(sessionNote.id) ? "has-sync-arrival" : "",
      ]
        .filter(Boolean)
        .join(" "),
    [
      draggingSessionNoteId,
      enteringSessionIds,
      note.id,
      removingSessionIds,
      revealedSessionIds,
      syncArrivals?.unseen,
    ],
  );

  const setSessionTabRowRef = useCallback((noteId, element) => {
    if (element) {
      sessionTabRowsRef.current.set(noteId, element);
      return;
    }

    sessionTabRowsRef.current.delete(noteId);
  }, []);

  const captureSessionTabRects = useCallback(() => {
    previousSessionTabRectsRef.current = getSessionTabRects(sessionTabRowsRef.current);
  }, []);

  const reorderSessionNotes = useCallback(
    async (orderedNoteIds, options = {}) => {
      if (normalizedLayoutMode !== "tabs") {
        return null;
      }

      const normalizedOrderedNoteIds = normalizeOrderedNoteIds(orderedNoteIds);
      if (normalizedOrderedNoteIds.length === 0) {
        return null;
      }

      // The order comes from the visible tabs; it is spread over every session,
      // hidden ones included, with each session kept in its folder.
      const groupedNoteIds = getGroupedSessionOrder(normalizedOrderedNoteIds, sessionGrouping);
      if (
        options.persist === false &&
        arraysEqual(groupedNoteIds, notes.map((sessionNote) => sessionNote.id))
      ) {
        return null;
      }

      captureSessionTabRects();
      return await onReorderNotes?.(groupedNoteIds, options);
    },
    [captureSessionTabRects, normalizedLayoutMode, notes, onReorderNotes, sessionGrouping],
  );

  const moveCurrentSessionNote = useCallback(
    async (direction) => {
      if (normalizedLayoutMode !== "tabs" || visibleSessionNoteIds.length <= 1) {
        return;
      }

      const currentIndex = visibleSessionNoteIds.indexOf(note.id);
      if (currentIndex < 0) {
        return;
      }

      const nextIndex = clamp(
        currentIndex + direction,
        0,
        visibleSessionNoteIds.length - 1,
        currentIndex,
      );
      if (nextIndex === currentIndex) {
        return;
      }

      await reorderSessionNotes(
        moveArrayItem(visibleSessionNoteIds, currentIndex, nextIndex),
        { persist: true },
      );
    },
    [
      normalizedLayoutMode,
      note.id,
      reorderSessionNotes,
      visibleSessionNoteIds,
    ],
  );

  useLayoutEffect(() => {
    const previousRects = previousSessionTabRectsRef.current;
    if (!previousRects) {
      return;
    }

    previousSessionTabRectsRef.current = null;
    animateSessionTabReorder(sessionTabRowsRef.current, previousRects);
  }, [visibleSessionNoteIds]);

  const selectRelativeSessionNote = useCallback(
    async (direction) => {
      if (normalizedLayoutMode !== "tabs" || visibleSessionNotes.length <= 1) {
        return;
      }

      const currentIndex = visibleSessionNotes.findIndex(
        (sessionNote) => sessionNote.id === note.id,
      );
      if (currentIndex < 0) {
        return;
      }

      const nextIndex =
        (currentIndex + direction + visibleSessionNotes.length) %
        visibleSessionNotes.length;
      const nextSessionNote = visibleSessionNotes[nextIndex];
      if (!nextSessionNote || nextSessionNote.id === note.id) {
        return;
      }

      await selectSidebarNote(nextSessionNote.id);
    },
    [normalizedLayoutMode, note.id, selectSidebarNote, visibleSessionNotes],
  );

  const requestMoveCurrentStickyNoteToTrash = useCallback(() => {
    if (notes.length <= 1) {
      showExportToast("At least one session must remain.", "error");
      return;
    }

    openOverlay("stickyTrashConfirm");
  }, [notes.length, openOverlay, showExportToast]);

  const moveCurrentStickyNoteToTrash = useCallback(async () => {
    if (notes.length <= 1) {
      showExportToast("At least one session must remain.", "error");
      return;
    }

    closeExclusiveOverlays();
    await saveNow();
    await onDeleteNote(note.id, getCurrentNoteSnapshot());
  }, [
    closeExclusiveOverlays,
    getCurrentNoteSnapshot,
    note.id,
    notes.length,
    onDeleteNote,
    saveNow,
    showExportToast,
  ]);

  useSessionNumberShortcuts({
    keyboardShortcutEnabled,
    note,
    selectSidebarNote,
    visibleSessionNotes,
  });

  useTabModeShortcuts({
    normalizedLayoutMode,
    matchesEnabledKeyboardShortcut,
    moveCurrentSessionNote,
    selectRelativeSessionNote,
    visibleSessionNotes,
  });

  const {
    cancelSessionTabReorder,
    dropSessionTab,
    handleSessionTabDragOver,
    handleSessionTabsDragOver,
    previewSessionTabReorder,
    startSessionTabDrag,
  } = useSessionTabDrag({
    draggingSessionNoteId,
    normalizedLayoutMode,
    onMoveNoteToFolder,
    onPreviewNoteFolder,
    reorderSessionNotes,
    sessionGrouping,
    sessionTabRowsRef,
    setDraggingSessionNoteId,
    visibleSessionNoteIds,
  });

  const {
    cancelFolderRename,
    changeDraftFolderName,
    commitFolderRename,
    createFolderAndRename,
    draftFolderName,
    editingFolderId,
    folderDropTargetId,
    handleFolderDragOverCapture,
    handleFolderDropCapture,
    moveSessionToNewFolder,
    openFolderMenu,
    startFolderRename,
  } = useSessionFolders({
    cancelSessionTabReorder,
    draggingSessionNoteId,
    onCreateFolder,
    onMoveNoteToFolder,
    onRenameFolder,
    openOverlay,
  });

  const openOrganizeNotes = useCallback(
    (folderId = null) => openOverlay("organizeNotes", { folderId }),
    [openOverlay],
  );
  const aiSlashMenu = useMemo(() => (aiStatus.enabled
    ? { open: aiCommands.open, runNow: aiCommands.runNow, shortcut: getEnabledShortcut("aiCommands") }
    : null), [aiCommands.open, aiCommands.runNow, aiStatus.enabled, getEnabledShortcut]);
  const paletteCommands = usePaletteCommands({
    activeThemeId: activeTheme.id,
    aiAvailable: aiStatus.available,
    aiEnabled: aiStatus.enabled,
    runAiCommand: aiCommands.runNow,
    openAiBox: aiCommands.open,
    openAiChat: aiChat.open,
    setNoteAiExcluded: onSetNoteAiExcluded,
    focusEditor,
    isPinned,
    moveCurrentSessionNote,
    onToggleFolderCollapsed,
    openSessionColorPanel,
    selectRelativeSessionNote,
    togglePin,
    openOrganizeNotes,
    adjustAppZoom,
    createFolderAndRename,
    duplicateSessionNote,
    exportNote,
    folders,
    isTabsLayout: normalizedLayoutMode === "tabs",
    note,
    onAppThemeChanged,
    onEditorWidthChange,
    onMoveNoteToFolder,
    openOverlay,
    openFindInNote,
    openPreferencesPage,
    openSessionAsSticky,
    openVersionHistory,
    requestDeleteSessionNote,
    requestNewSession,
    requestSessionRename,
    resetAppZoom,
    setIsSidebarOpen,
    toggleLayoutMode,
    toggleTableOfContents,
  });

  const folderMenuFolder = useMemo(
    () => folders.find((folder) => folder.id === folderMenu?.folderId) ?? null,
    [folderMenu, folders],
  );

  const startSidebarResize = useCallback(
    (event) => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = isSidebarOpen ? sidebarWidth : SIDEBAR_COMPACT_WIDTH;

      const resize = (pointerEvent) => {
        const nextWidth = startWidth + pointerEvent.clientX - startX;
        if (nextWidth <= SIDEBAR_COLLAPSE_WIDTH) {
          setIsSidebarOpen(false);
          return;
        }

        setSidebarWidth(clamp(nextWidth, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH));
        setIsSidebarOpen(true);
      };

      const stopResize = () => {
        window.removeEventListener("pointermove", resize);
        window.removeEventListener("pointerup", stopResize);
        window.removeEventListener("pointercancel", stopResize);
      };

      window.addEventListener("pointermove", resize);
      window.addEventListener("pointerup", stopResize);
      window.addEventListener("pointercancel", stopResize);
    },
    [isSidebarOpen, sidebarWidth],
  );

  usePendingSaveFlush({
    appearanceTimerRef,
    editor,
    isEditorDirtyRef,
    noteId: note.id,
    pendingAppearanceRef,
    pendingSessionAppearanceRef,
    retrySaveNow,
    saveNow,
    saveRetryTimerRef,
    saveTimerRef,
    sessionAppearanceTimerRef,
  });

  // One session tab: its rename field while it is renamed, else the tab with its number, delete
  // button and shortcut. Its number is its place among the visible tabs, folders included.
  const renderSessionTabRow = (sessionNote) => {
    const index = visibleSessionIndexById.get(sessionNote.id) ?? 0;
    return editingSessionId === sessionNote.id ? (
      <div
        key={sessionNote.id}
        ref={(element) => setSessionTabRowRef(sessionNote.id, element)}
        className={getSessionTabRowClassName(sessionNote)}
        data-note-id={sessionNote.id}
        style={getSessionTabStyle(sessionNote.theme, activeTheme)}
      >
        <div
          role="tab"
          aria-selected={sessionNote.id === note.id}
          className="session-tab-edit"
        >
          <span className="session-dot">{index + 1}</span>
          <input
            aria-label="Session name"
            value={draftSessionTitle}
            autoFocus
            spellCheck={false}
            onFocus={(event) => event.target.select()}
            onChange={(event) => changeDraftSessionTitle(event.target.value)}
            onBlur={() => void commitSessionRename(sessionNote)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) {
                return;
              }
              if (event.key === "Enter") {
                event.preventDefault();
                void commitSessionRename(sessionNote);
              }
              if (event.key === "Escape") {
                event.preventDefault();
                cancelSessionRename();
              }
            }}
          />
        </div>
      </div>
    ) : (
      <div
        key={sessionNote.id}
        ref={(element) => setSessionTabRowRef(sessionNote.id, element)}
        className={getSessionTabRowClassName(sessionNote)}
        data-note-id={sessionNote.id}
        style={getSessionTabStyle(sessionNote.theme, activeTheme)}
        draggable={normalizedLayoutMode === "tabs"}
        aria-grabbed={
          draggingSessionNoteId === sessionNote.id ? "true" : undefined
        }
        onContextMenu={(event) =>
          openSessionTabMenu(sessionNote, event)
        }
        // A middle click moves the session to Trash, as it closes a browser tab; the press itself
        // would start Windows' auto-scroll.
        onMouseDown={(event) => {
          if (event.button === 1) {
            event.preventDefault();
          }
        }}
        onAuxClick={(event) => {
          if (event.button === 1) {
            event.preventDefault();
            requestDeleteSessionNote(sessionNote);
          }
        }}
        onDragStart={(event) => startSessionTabDrag(sessionNote, event)}
        onDragOver={(event) => handleSessionTabDragOver(sessionNote, event)}
        onDrop={(event) => void dropSessionTab(event)}
      >
        {isSidebarRailLayout ? (
          <button
            type="button"
            role="tab"
            // An explicit tab stop: WebKit focuses a button on a click only when it has one, so
            // the arrow keys, and a tab menu's closing, keep the tab the pointer pressed.
            tabIndex={0}
            aria-selected={sessionNote.id === note.id}
            className="session-tab-button has-tooltip"
            data-tooltip={formatShortcutTooltip(
              `Open ${getSessionDisplayTitle(sessionNote)}`,
              isKeyboardShortcutEnabled(
                keyboardShortcutEnabled,
                "selectTabByNumber",
              )
                ? `Mod+${index + 1}`
                : "",
            )}
            onMouseDown={(event) => {
              if (event.button === 0 && event.detail > 1 && sessionNote.id !== note.id) {
                requestSessionRename(sessionNote);
              }
            }}
            onClick={() => void selectSessionTab(sessionNote.id)}
            onDoubleClick={(event) => {
              event.preventDefault();
              requestSessionRename(sessionNote);
            }}
          >
            <span className="session-dot">{index + 1}</span>
            <span className="session-name">
              {getSessionDisplayTitle(sessionNote)}
            </span>
            {getVersionNoteDeviceName(sync.status, sessionNote) && (
              <span className="session-version-tag">{getVersionNoteDeviceName(sync.status, sessionNote)}</span>
            )}
            {sessionNote.id !== note.id && syncArrivals?.unseen.has(sessionNote.id) && (
              <span className="session-sync-arrival" role="img" aria-label="Updated on another device" title="Updated on another device" />
            )}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="session-index-button session-delete-button has-tooltip"
              aria-label={`Delete session ${getSessionDisplayTitle(sessionNote)}`}
              disabled={removingSessionIds.has(sessionNote.id)}
              data-tooltip={
                sessionNote.id === note.id
                  ? "Move current session to Trash"
                  : "Move session to Trash"
              }
              onMouseDown={(event) => {
                preventFocusLoss(event);
                event.stopPropagation();
              }}
              onClick={(event) => {
                event.stopPropagation();
                requestDeleteSessionNote(sessionNote);
              }}
            >
              <span className="session-index-label">{index + 1}</span>
              <span className="session-index-delete" aria-hidden="true">
                <X
                  className="session-index-delete-icon"
                  size={14}
                  strokeWidth={2.25}
                />
              </span>
            </button>
            <button
              type="button"
              role="tab"
              // See the compact tab above: WebKit focuses a pressed button only with a tab stop.
              tabIndex={0}
              aria-selected={sessionNote.id === note.id}
              className="session-tab-button has-tooltip"
              data-tooltip={formatShortcutTooltip(
                `Open ${getSessionDisplayTitle(sessionNote)}`,
                isKeyboardShortcutEnabled(
                  keyboardShortcutEnabled,
                  "selectTabByNumber",
                )
                  ? `Mod+${index + 1}`
                  : "",
              )}
              onMouseDown={(event) => {
                if (event.button === 0 && event.detail > 1 && sessionNote.id !== note.id) {
                  requestSessionRename(sessionNote);
                }
              }}
              onClick={() => void selectSessionTab(sessionNote.id)}
              onDoubleClick={(event) => {
                event.preventDefault();
                requestSessionRename(sessionNote);
              }}
            >
              <span className="session-name">
                {getSessionDisplayTitle(sessionNote)}
              </span>
              {sessionNote.aiExcluded && (
                <EyeOff
                  className="session-ai-excluded"
                  size={12}
                  strokeWidth={2}
                  role="img"
                  aria-label="Kept away from AI"
                />
              )}
              {getVersionNoteDeviceName(sync.status, sessionNote) && (
                <span className="session-version-tag">{getVersionNoteDeviceName(sync.status, sessionNote)}</span>
              )}
              {sessionNote.id !== note.id && syncArrivals?.unseen.has(sessionNote.id) && (
                <span className="session-sync-arrival" role="img" aria-label="Updated on another device" title="Updated on another device" />
              )}
            </button>
            <span className="session-tab-trailing">
              {index < 9 && (
                <span
                  className="session-shortcut"
                  aria-label={`Shortcut ${getSessionShortcutLabel(index)}`}
                >
                  {isKeyboardShortcutEnabled(
                    keyboardShortcutEnabled,
                    "selectTabByNumber",
                  )
                    ? getSessionShortcutLabel(index)
                    : ""}
                </span>
              )}
            </span>
          </>
        )}
      </div>
    );
  };

  return (
    <main
      ref={shellRef}
      className={`sticky-shell layout-${normalizedLayoutMode} sidebar-${sidebarState}`}
      style={shellStyle}
      data-testid="sticky-shell"
      data-theme-mode={activeTheme.scheme}
      data-layout-mode={normalizedLayoutMode}
    >
      {shouldRenderChromeHeader && (
        <header
          className="sticky-header"
          data-testid="sticky-header"
          data-window-drag-handle={normalizedLayoutMode === "sticky" ? "true" : undefined}
          onPointerDown={startHeaderWindowDrag}
        >
        <div className="sticky-drag-strip" aria-hidden="true" />
        {normalizedLayoutMode === "tabs" && (
          <>
            {/* The title stays centred; the save state hangs off its right end. */}
            <div className="sticky-header-center">
              <div className="sticky-header-title" data-testid="sticky-header-title">
                {getSessionDisplayTitle(
                  visibleSessionNotes.find((sessionNote) => sessionNote.id === note.id) ?? note,
                )}
              </div>
              <SaveStatus status={saveStatus.status} sequence={saveStatus.sequence} />
            </div>
            {sync.available && (
              <SyncStatusPill status={sync.status} glyph={syncGlyph} onOpen={openSyncFromPill} />
            )}
            <UpdatePill
              update={appUpdate}
              onDownload={downloadUpdate}
              onInstall={installUpdate}
              onOpenRelease={openRelease}
            />
          </>
        )}
        <div
          className={`sticky-header-actions${
            isStickyActionBarOpen ? " is-open" : ""
          }`}
          aria-label="Sticky controls"
        >
          {normalizedLayoutMode === "sticky" && (
            <>
              <div className="sticky-header-action-list">
                <StickyPinButton
                  isPinned={isPinned}
                  shortcut={getEnabledShortcut("toggleAlwaysOnTop")}
                  onClick={() => void togglePin()}
                />
                <ExportPdfButton
                  shortcut={getEnabledShortcut("exportPdf")}
                  onClick={openExportFormatMenu}
                />
                <button
                  type="button"
                  className="preferences-icon-button sticky-history-button has-tooltip"
                  aria-label="Version history"
                  data-tooltip="Version history"
                  onMouseDown={preventFocusLoss}
                  onClick={() => void openVersionHistory()}
                >
                  <History
                    className="notepane-action-icon notepane-icon-history"
                    data-icon-family="system-symbol"
                    data-icon-pack="lucide"
                    data-icon-tone="restore"
                    size={24}
                    strokeWidth={1.9}
                    aria-hidden="true"
                  />
                </button>
                <LayoutModeSwitch
                  mode={normalizedLayoutMode}
                  compact
                  shortcut={getEnabledShortcut("toggleLayoutMode")}
                  onChange={toggleLayoutMode}
                />
                <EditorWidthSwitch
                  wide={isEditorWide}
                  shortcut={getEnabledShortcut("toggleEditorWidth")}
                  onChange={() => onEditorWidthChange?.((value) => !value)}
                />
                <StickySettingsButton
                  active={isStickySettingsOpen}
                  onClick={openStickySettings}
                />
                <StickyTrashButton
                  onClick={requestMoveCurrentStickyNoteToTrash}
                />
              </div>
              <button
                type="button"
                className="sticky-header-action-preview has-tooltip"
                aria-label={
                  isStickyActionBarOpen
                    ? "Close window"
                    : "Show sticky actions"
                }
                aria-expanded={isStickyActionBarOpen}
                data-tooltip={
                  isStickyActionBarOpen
                    ? formatShortcutTooltip(
                        "Close window",
                        getEnabledShortcut("closeWindow"),
                      )
                    : "Show sticky actions"
                }
                onMouseDown={preventFocusLoss}
                onClick={(event) => {
                  if (isStickyActionBarOpen) {
                    // The first click of a double click opened the actions and turned this button
                    // into Close under the pointer; only a click of its own closes the window.
                    if (event.detail > 1) {
                      return;
                    }
                    closeCurrentWindow();
                    return;
                  }
                  openOverlay("stickyActionBar");
                }}
              >
                {isStickyActionBarOpen ? (
                  <X className="notepane-action-icon" data-icon-tone="delete" />
                ) : (
                  <EllipsisIcon />
                )}
              </button>
            </>
          )}
        </div>
        </header>
      )}
      <div className="sticky-body" inert={isModalOverlayOpen || cropState !== null}>
        {normalizedLayoutMode === "tabs" && (
          <aside
            ref={sidebarRef}
            className={`session-sidebar ${isSidebarRailLayout ? "is-compact" : ""}`}
            data-testid="session-sidebar"
            data-sidebar-state={sidebarState}
            data-sidebar-stage={sidebarStage}
            style={sidebarStyle}
          >
            <div className="session-sidebar-topbar">
              <NotePaneWordmark />
              {/* Windows draws no header in the tabs layout, so the sync state sits here. */}
              {sync.available && !shouldRenderChromeHeader && (
                <SyncStatusPill status={sync.status} glyph={syncGlyph} compact={isSidebarRailLayout} onOpen={openSyncFromPill} />
              )}
              {/* As in Tern: + starts a session, the picture opens the account and app menu. */}
              <button
                type="button"
                className="session-new-button has-tooltip"
                aria-label="New session"
                data-tooltip={formatShortcutTooltip("New session", getEnabledShortcut("newSession"))}
                onMouseDown={preventFocusLoss}
                onClick={requestNewSession}
              >
                <Plus aria-hidden="true" size={17} strokeWidth={2} />
              </button>
              <button
                type="button"
                className="profile-button has-tooltip"
                aria-label="Account and app menu"
                aria-haspopup="menu"
                aria-expanded={Boolean(profileMenu)}
                data-tooltip={sync.status?.account?.email ?? "Account and app"}
                onMouseDown={preventFocusLoss}
                onClick={toggleProfileMenu}
              >
                <ProfileAvatar account={sync.status?.account} size={24} />
              </button>
              <button
                type="button"
                className="sidebar-toggle has-tooltip"
                aria-label={isSidebarCompact ? "Show sidebar" : "Hide sidebar"}
                data-tooltip={formatShortcutTooltip(
                  isSidebarCompact ? "Show sidebar" : "Hide sidebar",
                  getEnabledShortcut("toggleSidebar"),
                )}
                onMouseDown={preventFocusLoss}
                onClick={() => {
                  if (isSidebarCompact) {
                    openSidebar();
                    return;
                  }
                  setIsSidebarOpen(false);
                }}
              >
                <SidebarToggleIcon expanded={!isSidebarCompact} />
              </button>
            </div>
            <div
              className="session-sidebar-content scroll-fade"
              data-testid="session-sidebar-scroll"
              // The empty space around the tabs: a tab's or folder's own menu has already
              // claimed a right click on it.
              onContextMenu={(event) => {
                if (event.defaultPrevented) {
                  return;
                }
                event.preventDefault();
                openOverlay("sidebarMenu", { x: event.clientX, y: event.clientY });
              }}
            >
              <div
                className="session-tabs"
                role="tablist"
                aria-label="Note sessions"
                aria-orientation="vertical"
                // Busy while a session moves to Trash. Moving the open note shows the next one,
                // which remounts this editor, so the flag clears only once that note is showing.
                aria-busy={removingSessionIds.size > 0 ? "true" : undefined}
                // Up and Down move focus through the tabs and folder headers, Home and End to the
                // ends; Enter or Space opens the focused tab.
                onKeyDown={(event) => moveFocusWithin(event, SESSION_LIST_FOCUS_SELECTOR)}
                onDragOverCapture={handleFolderDragOverCapture}
                onDropCapture={(event) => void handleFolderDropCapture(event)}
                onDragOver={handleSessionTabsDragOver}
                onDrop={(event) => void dropSessionTab(event)}
              >
                {sessionGrouping.ungrouped.map(renderSessionTabRow)}
                {sessionGrouping.sections.map(({ folder, notes: folderNotes, visibleNotes }) => (
                  <div key={folder.id} className="session-folder" data-folder-id={folder.id}>
                    <SessionFolderHeader
                      folder={folder}
                      count={folderNotes.length}
                      isCompact={isSidebarRailLayout}
                      isDropTarget={folderDropTargetId === folder.id}
                      isRenaming={editingFolderId === folder.id}
                      draftName={draftFolderName}
                      onDraftNameChange={changeDraftFolderName}
                      onCommitRename={(name) => commitFolderRename(folder.id, name)}
                      onCancelRename={cancelFolderRename}
                      onToggle={() => void onToggleFolderCollapsed(folder.id)}
                      onContextMenu={(event) => openFolderMenu(folder, event)}
                    />
                    {visibleNotes.length > 0 && (
                      // Stays mounted as the folder opens or closes, so the open note's tab that
                      // a closed folder keeps never fades; only the rows it reveals do.
                      <div className="session-folder-body">
                        {visibleNotes.map(renderSessionTabRow)}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
            <div
              className="session-sidebar-footer"
              data-testid="session-sidebar-footer"
              aria-label="Session sidebar controls"
            >
              <div className="session-sidebar-footer-row">
                <button
                  type="button"
                  className="preferences-icon-button has-tooltip"
                  aria-label="Version history"
                  data-tooltip="Version history"
                  onMouseDown={preventFocusLoss}
                  onClick={() => void openVersionHistory()}
                >
                  <History
                    className="notepane-action-icon notepane-icon-history"
                    data-icon-family="system-symbol"
                    data-icon-pack="lucide"
                    data-icon-tone="restore"
                    size={24}
                    strokeWidth={1.9}
                    aria-hidden="true"
                  />
                </button>
                <ExportPdfButton
                  shortcut={getEnabledShortcut("exportPdf")}
                  onClick={openExportFormatMenu}
                />
                <PreferencesButton
                  shortcut={getEnabledShortcut("preferences")}
                  onClick={openPreferences}
                />
                <LayoutModeSwitch
                  mode={normalizedLayoutMode}
                  compact={isSidebarRailLayout}
                  shortcut={getEnabledShortcut("toggleLayoutMode")}
                  onChange={toggleLayoutMode}
                />
                <EditorWidthSwitch
                  wide={isEditorWide}
                  shortcut={getEnabledShortcut("toggleEditorWidth")}
                  onChange={() => onEditorWidthChange?.((value) => !value)}
                />
              </div>
            </div>
            <div
              className="sidebar-resize-handle"
              role="separator"
              aria-label="Resize sidebar"
              aria-orientation="vertical"
              onPointerDown={startSidebarResize}
            />
          </aside>
        )}
        <section
          ref={editorSurfaceRef}
          className={[
            "sticky-editor-surface",
            isTableOfContentsVisible ? "has-table-of-contents" : "",
            isEditorWide ? "is-editor-wide" : "is-editor-reading-width",
            note.seedDemoContent ? "is-template-session" : "",
            isMultiTableCellSelection ? "has-multi-table-cell-selection" : "",
          ].filter(Boolean).join(" ")}
          data-testid="sticky-editor-surface"
          data-editor-active={isEditorActive ? "true" : "false"}
          data-toc-visible={isTableOfContentsVisible ? "true" : "false"}
          data-editor-width={isEditorWide ? "wide" : "reading"}
          onFocusCapture={() => {
            setIsEditorActive(true);
            setIsTableCellSelectionDismissed(false);
          }}
          onBlurCapture={(event) => {
            const nextTarget = event.relatedTarget;
            if (
              !(nextTarget instanceof Element) ||
              (!event.currentTarget.contains(nextTarget) &&
                !nextTarget.closest(".editor-floating-menu"))
            ) {
              setIsEditorActive(false);
            }
          }}
          onPointerDownCapture={(event) => {
            setIsEditorActive(true);
            setIsTableCellSelectionDismissed(false);
            suppressFocusedTableCellRef.current = isBlankTableSurfacePointer(event);
            if (suppressFocusedTableCellRef.current) {
              event.preventDefault();
              const view = editor.prosemirrorView;
              if (view && !view.isDestroyed) {
                view.setProps({ decorations: () => DecorationSet.empty });
              }
            }
          }}
          onPointerUpCapture={(event) => {
            if (!suppressFocusedTableCellRef.current) {
              const view = editor.prosemirrorView;
              if (view && !view.isDestroyed && focusedTableDecorationsRef.current) {
                view.setProps({ decorations: focusedTableDecorationsRef.current });
              }
              window.requestAnimationFrame(() => updateFocusedTableCell(event.target));
            }
          }}
          onClickCapture={(event) => {
            if (!suppressFocusedTableCellRef.current) {
              window.requestAnimationFrame(() => updateFocusedTableCell(event.target));
            }
          }}
        >
          <Presence when={findInNote.isOpen}>
            {() => (
              <div className="find-bar-dock">
                <FindBar
                  query={findInNote.query}
                  current={findInNote.current}
                  total={findInNote.total}
                  focusRequest={findInNote.focusRequest}
                  onQueryChange={findInNote.updateQuery}
                  onStep={findInNote.step}
                  onClose={findInNote.closeFind}
                />
              </div>
            )}
          </Presence>
          <Presence when={zoomGauge}>
            {(zoom) => (
              <div className="app-zoom-gauge-dock">
                <AppZoomGauge zoom={zoom} />
              </div>
            )}
          </Presence>
          {isTableOfContentsVisible && (
            <TableOfContentsRail
              entries={tableOfContentsEntries}
              activeEntryIds={activeTableOfContentsEntryIds}
              onSelectEntry={selectTableOfContentsEntry}
            />
          )}
          {note.seedDemoContent && (
            <button
              type="button"
              className="template-use-button"
              aria-label="Use this template"
              onMouseDown={preventFocusLoss}
              onClick={() => void useTemplateSession()}
            >
              <Check className="template-use-icon" aria-hidden="true" />
              <span>Use this template</span>
            </button>
          )}
          {isDefaultTemplateSuggestionVisible && (
            <div className="default-template-suggestion" role="status">
              <span>Start with the default template?</span>
              <button
                type="button"
                onMouseDown={preventFocusLoss}
                onClick={applyDefaultTemplate}
              >
                <Plus className="default-template-suggestion-icon" aria-hidden="true" />
                Add default template
              </button>
            </div>
          )}
          {sync.available && findNoteToCheck(sync.status, note.id) && (
            <VersionNoteBanner
              entry={findNoteToCheck(sync.status, note.id)}
              noteId={note.id}
              onCompare={() => sync.setRequest({ type: "compare", noteId: note.id })}
            />
          )}
          {/* A sticky window stays a bare note: its tag row shows only once the note has tags,
              which are added from the tabs window. */}
          {(normalizedLayoutMode !== "sticky" || note.tags?.length > 0) && (
            <NoteTags
              key={note.id}
              tags={note.tags ?? []}
              allTags={collectNoteTags(notes)}
              onChange={(tags) => void onSetNoteTags(note.id, tags)}
              onOpenTag={(tag) => void notePalette.openPaletteWithQuery(formatSearchQuery({ tags: [tag] }))}
            />
          )}
          <NotePaneMantineProvider>
            <BlockNoteView
              editor={editor}
              theme={activeTheme.scheme}
              onChange={handleEditorChange}
              onSelectionChange={() => {
                window.requestAnimationFrame(() => {
                  updateFocusedTableCell();
                  updateTableCellSelectionMode();
                });
              }}
              portalElements={{ default: document.body }}
              formattingToolbar={false}
              linkToolbar={false}
              sideMenu={false}
              slashMenu={false}
              tableHandles={false}
            >
              <NotePaneLinkToolbarController />
              <NotePaneSlashMenuController
                editor={editor}
                onImportMarkdown={() => openOverlay("markdownImport")}
                ai={aiSlashMenu}
              />
              <RecentColorFormattingToolbarController
                recentColors={recentEditorColors}
                onColorUsed={onEditorColorUsed}
                onAskAi={aiStatus.enabled ? aiCommands.open : null}
                askAiShortcut={getEnabledShortcut("aiCommands")}
                portalElement={document.body}
                // The export menu stands for the whole note, and the media menu for its block:
                // the toolbar of a selection would sit under either, so it is hidden until the
                // menu closes.
                hidden={isTableCellSelectionDismissed || Boolean(exportFormatMenu) || Boolean(mediaMenu)}
              />
              <BlockMenuHighlightController />
              <NotePaneSideMenuController
                recentColors={recentEditorColors}
                onColorUsed={onEditorColorUsed}
                getMediaActions={getMediaActions}
                onEditMediaField={editMediaFieldFromBlockMenu}
              />
              <NotePaneTableHandlesController
                recentColors={recentEditorColors}
                onColorUsed={onEditorColorUsed}
              />
            </BlockNoteView>
          </NotePaneMantineProvider>
          {codeBlockToolTargets.map(({ blockId, element }) => (
            <CodeBlockTools
              key={`code-block-tools-${blockId}`}
              editor={editor}
              blockId={blockId}
              targetElement={element}
            />
          ))}
          <MediaBlockTools
            editor={editor}
            activeImageBlockId={activeImageBlockId}
            menuBlockId={mediaMenu?.anchor ? mediaMenu.blockId : null}
            onOpenMenu={openMediaMenuAtButton}
            onCloseMenu={() => closeOverlay("mediaMenu")}
          />
        </section>
        <Presence when={normalizedLayoutMode === "tabs" && aiChat.isOpen}>
          {() => (
            <AiChatPanel
              chat={aiChat}
              notes={aiNotes}
              folders={aiFolders}
              currentNote={aiNote}
              aiStatus={aiStatus}
              shortcut={getEnabledShortcut("aiChat")}
              onOpenSettings={canOpenPreferences ? () => openPreferencesPage("ai") : null}
              onFocusEditor={() => editor.focus()}
              onInsert={(markdown) => insertAnswerAtCursor(editor, markdown)}
            />
          )}
        </Presence>
        {/* The tabs layout has the header (or sidebar) pill; a sticky window has no pill, so its
            note's sync state shows in the corner instead. */}
        {sync.available && normalizedLayoutMode === "sticky" && (
          <NoteSyncChip status={sync.status} noteId={note.id} />
        )}
      </div>
      <Presence when={isVersionHistoryOpen}>
        {() => (
          <VersionHistoryPanel
            versions={noteVersions}
            isBusy={isVersionBusy}
            scheme={activeTheme.scheme}
            onClose={() => closeOverlay("versionHistory")}
            onRestore={(version) => void restoreVersion(version)}
          />
        )}
      </Presence>
      <Presence when={layoutTransition}>
        {(transition) => <LayoutTransitionOverlay transition={transition} />}
      </Presence>
      <Presence
        when={sessionTabMenu && sessionTabMenuNote
          ? { menu: sessionTabMenu, menuNote: sessionTabMenuNote }
          : null}
      >
        {({ menu, menuNote }) => (
          <SessionTabContextMenu
            x={menu.x}
            y={menu.y}
            sessionNote={menuNote}
            activeTheme={activeTheme}
            canOpenAsSticky={
              Boolean(electronApi?.openStickyNote) &&
              normalizedLayoutMode === "tabs" &&
              visibleSessionNotes.length > 1
            }
            onRename={() => {
              closeOverlay("sessionTabMenu");
              startSessionRename(menuNote);
            }}
            onDuplicate={() => {
              closeOverlay("sessionTabMenu");
              void duplicateSessionNote(menuNote);
            }}
            onOpenAsSticky={() => {
              closeOverlay("sessionTabMenu");
              void openSessionAsSticky(menuNote);
            }}
            canKeepFromAi={aiStatus.available}
            onToggleAiExcluded={() => {
              closeOverlay("sessionTabMenu");
              void onSetNoteAiExcluded(menuNote.id, !menuNote.aiExcluded);
            }}
            onPickColor={(color) => {
              closeOverlay("sessionTabMenu");
              updateSessionNoteTheme(menuNote.id, {
                ...normalizeTheme(menuNote.theme),
                tabTextColor: color,
              });
            }}
            onOpenColor={() => openSessionColorPanel(menuNote.id)}
            folders={folders}
            onMoveToFolder={(folderId) => {
              closeOverlay("sessionTabMenu");
              void onMoveNoteToFolder(menuNote.id, folderId);
            }}
            onNewFolder={() => {
              closeOverlay("sessionTabMenu");
              void moveSessionToNewFolder(menuNote.id);
            }}
            onMoveToTrash={() => {
              closeOverlay("sessionTabMenu");
              requestDeleteSessionNote(menuNote);
            }}
          />
        )}
      </Presence>
      <Presence
        when={folderMenu && folderMenuFolder
          ? { menu: folderMenu, folder: folderMenuFolder }
          : null}
      >
        {({ menu, folder }) => (
          <FolderContextMenu
            x={menu.x}
            y={menu.y}
            folder={folder}
            onNewNote={() => {
              closeExclusiveOverlays();
              void onCreateNote({ template: "blank", folderId: folder.id });
            }}
            onRename={() => {
              closeOverlay("folderMenu");
              startFolderRename(folder);
            }}
            onToggleCollapsed={() => {
              closeOverlay("folderMenu");
              void onToggleFolderCollapsed(folder.id);
            }}
            canKeepFromAi={aiStatus.available}
            onToggleAiExcluded={() => {
              closeOverlay("folderMenu");
              void onSetFolderAiExcluded(folder.id, !folder.aiExcluded);
            }}
            onOrganize={aiStatus.enabled && !folder.aiExcluded ? () => openOrganizeNotes(folder.id) : null}
            onChat={aiStatus.enabled && !folder.aiExcluded
              ? () => {
                  closeOverlay("folderMenu");
                  aiChat.attach({ kind: "folder", id: folder.id });
                  aiChat.open();
                }
              : null}
            onDelete={() => {
              closeOverlay("folderMenu");
              void onDeleteFolder(folder.id);
            }}
          />
        )}
      </Presence>
      <Presence when={mediaMenu && mediaMenuBlock ? { menu: mediaMenu, block: mediaMenuBlock } : null}>
        {({ menu, block }) => (
          <MediaContextMenu
            x={menu.x}
            y={menu.y}
            anchor={menu.anchor}
            focusOnOpen={menu.focusOnOpen}
            initialField={menu.field}
            {...getMediaActions(block)}
          />
        )}
      </Presence>
      <Presence when={mediaPreviewBlock}>
        {(block) => {
          const { name, onOpen, onSave } = getMediaActions(block);
          return (
            <MediaPreview
              block={block}
              name={name}
              onOpen={onOpen}
              onSave={onSave}
              onClose={() => closeOverlay("mediaPreview")}
            />
          );
        }}
      </Presence>
      <Presence when={profileMenu}>
        {(anchor) => {
          const account = sync.status?.account ?? null;
          const close = () => closeOverlay("profileMenu");
          return (
            <ProfileMenu
              anchor={anchor}
              account={account}
              syncLabel={sync.available ? sync.status?.label ?? null : null}
              shortcuts={{
                newSession: getEnabledShortcut("newSession"),
                searchNotes: getEnabledShortcut("searchNotes"),
                aiChat: getEnabledShortcut("aiChat"),
                preferences: getEnabledShortcut("preferences"),
              }}
              onNewSession={requestNewSession}
              onNewFolder={() => {
                close();
                void createFolderAndRename();
              }}
              onSearch={() => {
                close();
                void notePalette.openPalette();
              }}
              onAiChat={aiStatus.enabled ? () => {
                close();
                aiChat.open();
              } : null}
              onSyncNow={sync.available && account ? () => {
                close();
                void sync.api.syncNow();
              } : null}
              onOpenSync={sync.available && !account ? () => openPreferencesPage("sync") : null}
              onVersionHistory={() => {
                close();
                void openVersionHistory();
              }}
              onImportMarkdown={() => {
                close();
                openOverlay("markdownImport");
              }}
              onTrash={() => openPreferencesPage("trash")}
              onSettings={openPreferences}
              onWhatsNew={() => {
                close();
                window.open(RELEASES_URL, "_blank", "noopener");
              }}
            />
          );
        }}
      </Presence>
      <Presence when={sidebarMenu}>
        {(menu) => (
          <SidebarContextMenu
            x={menu.x}
            y={menu.y}
            newSessionShortcut={getEnabledShortcut("newSession")}
            onNewSession={requestNewSession}
            onNewFolder={() => {
              closeOverlay("sidebarMenu");
              void createFolderAndRename();
            }}
          />
        )}
      </Presence>
      <Presence when={exportFormatMenu}>
        {(anchor) => (
          <ExportFormatMenu
            anchor={anchor}
            onExport={(type) => void exportNote(type)}
            onOpenOptions={() => {
              closeOverlay("exportFormatMenu");
              openOverlay("exportDialog");
            }}
          />
        )}
      </Presence>
      <Presence when={isExportDialogOpen}>
        {() => {
          const folder = folders.find((candidate) => candidate.id === note.folderId) ?? null;
          const liveNotes = notes.filter((candidate) => !candidate.trashedAt);
          return (
            <ExportDialog
              noteTitle={getSessionDisplayTitle(note)}
              folderName={folder?.name ?? null}
              folderNoteCount={folder ? liveNotes.filter((candidate) => candidate.folderId === folder.id).length : 0}
              noteCount={liveNotes.length}
              onExport={(request) => {
                closeOverlay("exportDialog");
                void runExport(request);
              }}
              onCopyMarkdown={() => {
                closeOverlay("exportDialog");
                void copyMarkdown();
              }}
              onClose={() => closeOverlay("exportDialog")}
            />
          );
        }}
      </Presence>
      <Presence when={isMarkdownImportOpen}>
        {() => (
          <MarkdownImportDialog
            onClose={() => closeOverlay("markdownImport")}
            onImport={importMarkdownFile}
          />
        )}
      </Presence>
      <Presence when={isColorPanelOpen}>
        {() => (
          <ColorPanel
            theme={theme}
            activeTheme={activeTheme}
            variant="sticky"
            defaultColor={
              normalizedLayoutMode === "sticky" ? stickyAccentColor : undefined
            }
            onChange={updateTheme}
            onClose={() => closeOverlay("colorPanel")}
          />
        )}
      </Presence>
      <Presence when={sessionColorPanelNote}>
        {(panelNote) => (
          <ColorPanel
            theme={normalizeTheme(panelNote.theme)}
            activeTheme={activeTheme}
            variant="tabs"
            defaultColor={resolveSessionTabAccentColor(
              panelNote.theme,
              resolveStickyAccentColor(
                panelNote.theme,
                noteIndexById.get(panelNote.id) ?? 0,
              ),
            )}
            onChange={(nextTheme) =>
              updateSessionNoteTheme(panelNote.id, nextTheme)
            }
            onClose={() => closeOverlay("sessionColorPanel")}
          />
        )}
      </Presence>
      <Presence when={pendingSessionTrashNote}>
        {(trashNote) => (
          <SessionTrashConfirmDialog
            noteTitle={getSessionDisplayTitle(trashNote)}
            onCancel={() => closeOverlay("sessionTrashConfirm")}
            onConfirm={() => void confirmDeleteSessionNote()}
          />
        )}
      </Presence>
      <Presence when={pendingSessionCloseNote}>
        {(closeNote) => (
          <SessionCloseConfirmDialog
            noteTitle={getSessionDisplayTitle(closeNote)}
            onCancel={() => closeOverlay("sessionCloseConfirm")}
            onConfirm={() => void confirmCloseCurrentTab()}
          />
        )}
      </Presence>
      <Presence when={isStickySettingsOpen}>
        {() => (
          <StickySettingsWindow
            noteTitle={title}
            theme={theme}
            activeTheme={activeTheme}
            defaultColor={stickyAccentColor}
            onThemeChange={updateTheme}
            onClose={() => closeOverlay("stickySettings")}
          />
        )}
      </Presence>
      <Presence when={isStickyTrashConfirmOpen}>
        {() => (
          <StickyTrashConfirmDialog
            noteTitle={title}
            onCancel={() => closeOverlay("stickyTrashConfirm")}
            onConfirm={() => void moveCurrentStickyNoteToTrash()}
          />
        )}
      </Presence>
      <Presence when={isPreferencesWindowOpen}>
        {() => (
          <PreferencesWindow
            initialPage={preferencesInitialPage}
            appThemeId={activeTheme.id}
            editorPreferences={editorPreferences}
            keyboardShortcuts={keyboardShortcuts}
            appFontOptions={appFontOptions}
            fontOptions={editorFontOptions}
            trashedNotes={trashedNotes}
            onAppThemeChange={onAppThemeChanged}
            onEditorPreferencesChange={updateGlobalEditorPreferences}
            onPickBackground={electronApi?.pickBackground}
            onExportBackup={exportDataBackup}
            onImportBackup={importDataBackup}
            onRestoreTrashedNote={onRestoreTrashedNote}
            onPurgeTrashedNote={onPurgeTrashedNote}
            sync={sync}
            onOpenSyncDialog={sync.setRequest}
            onClose={() => closeOverlay("preferencesWindow")}
          />
        )}
      </Presence>
      {sync.available && (
        <SyncOverlays
          sync={sync}
          layoutMode={normalizedLayoutMode}
          noteCount={notes.filter((candidate) => !candidate.trashedAt).length}
          request={sync.request}
          onRequestChange={sync.setRequest}
          onOpenSyncPage={() => openPreferencesPage("sync")}
          onMoveNoteToTrash={(noteId) => onDeleteNote(noteId)}
        />
      )}
      <StickyToast toast={exportToast} timer={exportToastTimer} />
      <Presence when={notePalette.query !== null ? notePalette : null}>
        {(palette) => (
          <SearchPalette
            query={palette.query}
            scope={palette.scope}
            results={palette.results}
            commands={paletteCommands}
            activeTheme={activeTheme}
            folders={palette.folders}
            tags={palette.tags}
            notes={palette.notes}
            currentNoteId={note.id}
            canOpenAsSticky={normalizedLayoutMode === "tabs"}
            formatShortcut={(commandId) => formatKeyboardShortcutLabel(getEnabledShortcut(commandId))}
            onQueryChange={palette.setQuery}
            onScopeChange={palette.setScope}
            onChoose={(result, { sticky = false } = {}) => {
              if (sticky) {
                palette.closePalette();
                void openSessionAsSticky(result.note);
                return;
              }
              void palette.chooseResult(result);
            }}
            onRunCommand={(command) => {
              palette.closePalette();
              command.run();
            }}
            onClose={palette.closePalette}
          />
        )}
      </Presence>
      <AdaptiveTooltipPortal />
      <Presence when={cropState}>
        {(crop) => (
          <CropDialog
            sourceUrl={crop.sourceUrl}
            initialCrop={crop.crop}
            onApply={applyCrop}
            onClose={() => setCropState(null)}
          />
        )}
      </Presence>
      <Presence when={organizeNotes}>
        {(organizeRequest) => (
          <OrganizeNotesDialog
            notes={aiNotes}
            trashedNotes={aiTrashedNotes}
            folders={aiFolders}
            initialFolderId={organizeRequest.folderId}
            modelName={aiStatus.model?.model ?? ""}
            onOpenSettings={canOpenPreferences
              ? () => {
                  closeOverlay("organizeNotes");
                  openPreferencesPage("ai");
                }
              : null}
            onClose={() => closeOverlay("organizeNotes")}
          />
        )}
      </Presence>
      <Presence when={aiCommands.box}>
        {(box) => (
          <AiCommandBox
            editor={editor}
            ai={aiCommands}
            box={box}
            modelName={aiStatus.model?.model ?? ""}
            onOrganizeNotes={normalizedLayoutMode === "tabs" ? openOrganizeNotes : null}
            onOpenSettings={canOpenPreferences
              ? () => {
                  aiCommands.close({ focus: false });
                  openPreferencesPage("ai");
                }
              : null}
          />
        )}
      </Presence>
    </main>
  );
}

function renderApp(bindTestThemeSetter = null) {
  // Before React mounts, so the first frame already has the window's theme and the first code
  // block is highlighted with its code theme.
  const initialTheme = getTheme(readInitialThemeId());
  applyThemeToDocument(initialTheme);
  setActiveCodeTheme(initialTheme.codeTheme);
  createRoot(document.getElementById("root")).render(
    <App bindTestThemeSetter={bindTestThemeSetter} />,
  );
}

// Dev-only: `?sentinelThemes` registers the leak detector's sentinel themes before the first
// theme is applied. Production builds drop this branch and the module it loads. If the dev chunk
// fails to load, the app still renders, without the sentinels; an error while rendering is not
// retried.
if (import.meta.env.DEV && new URLSearchParams(window.location.search).has("sentinelThemes")) {
  import("./style/sentinelThemes.js").then(
    ({ installSentinelThemes }) => {
      renderApp(installSentinelThemes());
    },
    (error) => {
      console.error(error);
      renderApp();
    },
  );
} else {
  renderApp();
}

