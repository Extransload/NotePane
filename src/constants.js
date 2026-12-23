export const electronApi = window.blocknoteSticky;

export const DEFAULT_TITLE = "Untitled";

export const AUTO_TITLE_MAX_LENGTH = 48;

export const DEFAULT_APP_THEME = {
  themeId: "notepane-light",
  mode: "light",
};

export const DEFAULT_LAYOUT_MODE = "tabs";

export const DEFAULT_THEME = {
  tabTextColor: null,
  tabTextOpacity: 1,
};

export const DEFAULT_EDITOR_FONT_FAMILY = "system";

export const DEFAULT_APP_FONT_FAMILY = "system";

// The page electron/appUpdates.cjs checks for releases (its RELEASES_URL): What's new links here.
export const RELEASES_URL = "https://github.com/Extransload/NotePane/releases";

// Page zoom steps for the whole app, as browsers offer them. Cmd/Ctrl+= and Cmd/Ctrl+- move one step.
export const APP_ZOOM_LEVELS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
export const DEFAULT_APP_ZOOM = 1;

export const DEFAULT_KEYBOARD_SHORTCUTS = {
  newSession: "Mod+T",
  newNote: "Mod+N",
  closeWindow: "Mod+W",
  focusEditor: "Mod+Enter",
  searchNotes: "Mod+P",
  findInNote: "Mod+F",
  previousTab: "Mod+Alt+ArrowLeft",
  nextTab: "Mod+Alt+ArrowRight",
  moveTabLeft: "Mod+Shift+[",
  moveTabRight: "Mod+Shift+]",
  toggleSidebar: "Mod+Shift+B",
  toggleLayoutMode: "Mod+Shift+T",
  toggleEditorWidth: "Mod+Shift+W",
  toggleTableOfContents: "Mod+Shift+O",
  exportPdf: "Mod+Shift+E",
  preferences: "Mod+,",
  zoomIn: "Mod+=",
  zoomOut: "Mod+-",
  resetZoom: "Mod+0",
  toggleAlwaysOnTop: "Mod+Shift+P",
  aiCommands: "Mod+J",
  aiChat: "Mod+L",
};

export const KEYBOARD_SHORTCUT_COMMAND_IDS = Object.keys(DEFAULT_KEYBOARD_SHORTCUTS);

export const KEYBOARD_SHORTCUT_TOGGLE_COMMAND_IDS = [
  ...KEYBOARD_SHORTCUT_COMMAND_IDS,
  "selectTabByNumber",
];

export const DEFAULT_KEYBOARD_SHORTCUT_ENABLED = Object.fromEntries(
  KEYBOARD_SHORTCUT_TOGGLE_COMMAND_IDS.map((commandId) => [commandId, true]),
);

// The style a new callout starts with: the icon (an emoji, a stored image's URL, or null for none)
// and background colour last given to a callout. These are the first callout's.
export const DEFAULT_CALLOUT_DEFAULTS = {
  icon: "💡",
  backgroundColor: "default",
};

export const DEFAULT_EDITOR_PREFERENCES = {
  editorFontFamily: DEFAULT_EDITOR_FONT_FAMILY,
  appFontFamily: DEFAULT_APP_FONT_FAMILY,
  appZoom: DEFAULT_APP_ZOOM,
  showTableOfContents: false,
  smoothCaret: true,
  launchIntro: true,
  autoDownloadUpdates: false,
  keyboardShortcuts: DEFAULT_KEYBOARD_SHORTCUTS,
  keyboardShortcutEnabled: DEFAULT_KEYBOARD_SHORTCUT_ENABLED,
  calloutDefaults: DEFAULT_CALLOUT_DEFAULTS,
};

export const LOCAL_FONT_VALUE_PREFIX = "local:";

export const EDITOR_BUILTIN_FONT_FAMILY_OPTIONS = [
  {
    value: "system",
    label: "System",
    css: '-apple-system, BlinkMacSystemFont, "Segoe UI", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif',
  },
  {
    value: "inter",
    label: "Inter",
    css: 'Inter, -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif',
  },
  {
    value: "sf-pro",
    label: "SF Pro",
    css: '"SF Pro Text", -apple-system, BlinkMacSystemFont, sans-serif',
  },
  {
    value: "avenir",
    label: "Avenir",
    css: 'Avenir, "Avenir Next", -apple-system, BlinkMacSystemFont, sans-serif',
  },
  {
    value: "helvetica",
    label: "Helvetica",
    css: '"Helvetica Neue", Helvetica, Arial, sans-serif',
  },
  {
    value: "arial",
    label: "Arial",
    css: 'Arial, Helvetica, sans-serif',
  },
  {
    value: "verdana",
    label: "Verdana",
    css: 'Verdana, Geneva, sans-serif',
  },
  {
    value: "trebuchet",
    label: "Trebuchet",
    css: '"Trebuchet MS", Trebuchet, sans-serif',
  },
  {
    value: "serif",
    label: "Serif",
    css: 'ui-serif, Georgia, Cambria, "Times New Roman", Times, serif',
  },
  {
    value: "mono",
    label: "Mono",
    css: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
  },
  {
    value: "rounded",
    label: "Rounded",
    css: '"SF Pro Rounded", ui-rounded, -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif',
  },
  {
    value: "georgia",
    label: "Georgia",
    css: 'Georgia, Cambria, "Times New Roman", Times, serif',
  },
  {
    value: "palatino",
    label: "Palatino",
    css: 'Palatino, "Palatino Linotype", "Book Antiqua", Georgia, serif',
  },
  {
    value: "garamond",
    label: "Garamond",
    css: 'Garamond, Baskerville, "Baskerville Old Face", Georgia, serif',
  },
  {
    value: "times",
    label: "Times",
    css: '"Times New Roman", Times, serif',
  },
  {
    value: "menlo",
    label: "Menlo",
    css: 'Menlo, Monaco, Consolas, "Liberation Mono", monospace',
  },
  {
    value: "courier",
    label: "Courier",
    css: '"Courier New", Courier, monospace',
  },
];

export const SESSION_TAB_ENTER_MS = 190;

export const SESSION_TAB_EXIT_MS = 170;

export const SESSION_TAB_REORDER_ANIMATION_MS = 180;

export const STICKY_PASTEL_PALETTE = [
  "#fff2b8",
  "#ffd7e8",
  "#dff4d7",
  "#d9efff",
  "#eadcff",
  "#ffe4ca",
];

export const DEFAULT_STICKY_ACCENT_COLOR = STICKY_PASTEL_PALETTE[0];

export const DEFAULT_CROP = { x: 0, y: 0, width: 1, height: 1 };

export const MIN_CROP_SIZE = 0.02;

export const CROP_RESIZE_HANDLES = [
  { id: "nw", label: "top left" },
  { id: "n", label: "top" },
  { id: "ne", label: "top right" },
  { id: "e", label: "right" },
  { id: "se", label: "bottom right" },
  { id: "s", label: "bottom" },
  { id: "sw", label: "bottom left" },
  { id: "w", label: "left" },
];

export const SIDEBAR_DEFAULT_WIDTH = 204;

export const SIDEBAR_MIN_WIDTH = 156;

export const SIDEBAR_MAX_WIDTH = 340;

export const SIDEBAR_COLLAPSE_WIDTH = 124;

export const SIDEBAR_COMPACT_WIDTH = 64;

export const EXPORT_TOAST_TIMEOUT_MS = 2600;

export const TRASH_UNDO_TOAST_TIMEOUT_MS = 5200;

export const ZOOM_GAUGE_TIMEOUT_MS = 1400;

// How long a rename asked for by a double click on another tab waits for that tab to open.
export const PENDING_RENAME_TIMEOUT_MS = 1500;

export const SLASH_MENU_MAX_HEIGHT = 400;

export const MAX_MARKDOWN_IMPORT_FILE_SIZE = 512 * 1024 * 1024;

export const LAYOUT_TRANSITION_TIMEOUT_MS = 6500;
