import {
  ChevronDown,
  Plus,
  X,
} from "lucide-react";
import {
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  preventFocusLoss,
} from "../editor/images.js";
import {
  DEFAULT_EDITOR_PREFERENCES,
} from "../constants.js";
import {
  formatKeyboardShortcutLabel,
} from "../model/keyboardShortcuts.js";
import {
  BUILTIN_BACKGROUNDS,
  CODE_FONT_PRESETS,
  DEFAULT_LOOK,
  HEADING_FONT_PRESETS,
  LOOK_ACCENTS,
  FLOATING_BLUR_RANGE,
  PALETTE_HEIGHT_RANGE,
  PALETTE_TEXT_SIZE_RANGE,
  PALETTE_WIDTH_RANGE,
  SURFACE_MATERIALS,
  applySurfaceStyle,
  getLookFontOptions,
  getSurfaceStyle,
  normalizeFontChoice,
} from "../model/look.js";
import {
  normalizeEditorFontFamily,
  normalizeEditorPreferences,
} from "../model/preferences.js";
import {
  BLACK,
  WHITE,
  isHexColor,
} from "../style/colorMath.js";
import {
  EditorFontFamilyControl,
} from "./EditorFontControls.jsx";
import {
  ColorInput,
  PositionGrid,
  Segmented,
  SettingRow,
  SettingsGroup,
  Slider,
  Switch,
  SwatchPicker,
} from "./settingsControls.jsx";
import {
  ThemePicker,
} from "./ThemePicker.jsx";

// The Look pages of Settings: Appearance, Window, Sidebar, Editor and Search. Each page draws
// only its groups; the window draws the page title. `look` arrives normalized, and every change
// hands a whole new look to `onLookChange`, leaving the old object untouched.

const formatPx = (value) => `${value}px`;
const formatPercent = (value) => `${value}%`;
const formatDegrees = (value) => `${value}°`;
const formatLineHeight = (value) => value.toFixed(2);
const formatEm = (value) => `${value.toFixed(2)}em`;
const PALETTE_POSITION_OPTIONS = [
  { value: "top", label: "Top" },
  { value: "center", label: "Center" },
];

const DEFAULT_PICTURE = BUILTIN_BACKGROUNDS[0]?.id ?? DEFAULT_LOOK.background.picture;
const MAX_USER_PICTURES = 12;

// A custom colour starts from what the user sees now: the theme's value of the token when it
// resolves to a plain #rrggbb, else the given fallback.
function readThemeColor(element, token, fallback) {
  if (!element) {
    return fallback;
  }
  const value = getComputedStyle(element).getPropertyValue(token).trim().toLowerCase();
  return isHexColor(value) ? value : fallback;
}

function cssUrl(url) {
  return `url(${JSON.stringify(url)})`;
}

// One section of the look (fonts, background, tabs): a setter that merges a patch into it and
// the changed/onReset props of a row covering some of its keys.
function useLookSection(look, onLookChange, section) {
  const set = useCallback(
    (patch) => onLookChange({ ...look, [section]: { ...look[section], ...patch } }),
    [look, onLookChange, section],
  );
  const reset = (...keys) => ({
    changed: keys.some((key) => look[section][key] !== DEFAULT_LOOK[section][key]),
    onReset: () =>
      set(Object.fromEntries(keys.map((key) => [key, DEFAULT_LOOK[section][key]]))),
  });
  return [look[section], set, reset];
}

const ACCENT_OPTIONS = Object.entries(LOOK_ACCENTS).map(([name, color]) => ({
  value: color,
  label: name.charAt(0).toUpperCase() + name.slice(1),
  color,
}));

const CORNER_OPTIONS = [
  { value: "sharp", label: "Sharp" },
  { value: "default", label: "Default" },
  { value: "round", label: "Round" },
];

// Settings > Appearance: the theme, then the accent and corners of the app around the notes,
// then the font of the interface (the note's fonts are on Editor).
export function AppearanceLookPage({
  look,
  onLookChange,
  appThemeId,
  themes,
  onAppThemeChange,
  appFontFamily,
  appFontOptions,
  onAppFontFamilyChange,
}) {
  const pageRef = useRef(null);
  const setLook = (patch) => onLookChange({ ...look, ...patch });
  const isCustomAccent =
    look.accentColor != null && !ACCENT_OPTIONS.some((option) => option.value === look.accentColor);

  return (
    <div ref={pageRef} className="look-page">
      <SettingsGroup label="Theme">
        <SettingRow
          id="appTheme"
          title="App theme"
          description="The colors of every window, light or dark."
          wide
          className="app-theme-setting"
        >
          <ThemePicker themeId={appThemeId} themes={themes} onChange={onAppThemeChange} />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup label="Style">
        <SettingRow
          id="accentColor"
          title="Accent color"
          description="Colors buttons, switches and selections."
          changed={look.accentColor !== DEFAULT_LOOK.accentColor}
          onReset={() => setLook({ accentColor: DEFAULT_LOOK.accentColor })}
        >
          <SwatchPicker
            label="Accent color"
            value={look.accentColor}
            options={ACCENT_OPTIONS}
            allowNone
            noneLabel="Theme's accent"
            allowCustom
            customFallback={readThemeColor(
              pageRef.current,
              "--notepane-control-accent",
              LOOK_ACCENTS.blue,
            )}
            onChange={(accentColor) => setLook({ accentColor })}
          />
        </SettingRow>
        {isCustomAccent && (
          <SettingRow
            id="accentCustomColor"
            title="Custom accent"
            description="Type a hex color or pick one."
          >
            <ColorInput
              label="Custom accent"
              value={look.accentColor}
              onChange={(accentColor) => setLook({ accentColor })}
            />
          </SettingRow>
        )}
        <SettingRow
          id="corners"
          title="Corners"
          description="How round windows, menus and buttons are."
          changed={look.corners !== DEFAULT_LOOK.corners}
          onReset={() => setLook({ corners: DEFAULT_LOOK.corners })}
        >
          <Segmented
            label="Corners"
            value={look.corners}
            options={CORNER_OPTIONS}
            onChange={(corners) => setLook({ corners })}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup label="Interface">
        <SettingRow
          id="appFontFamily"
          title="Font"
          description="The sidebar, the AI chat, menus and Settings."
          className="app-font-family-setting"
        >
          <EditorFontFamilyControl
            className="preferences-font-family-control"
            fontFamily={appFontFamily}
            fontOptions={appFontOptions}
            inputAriaLabel="App font family"
            menuButtonAriaLabel="Open app font menu"
            optionsAriaLabel="App font family options"
            onFontFamilyChange={onAppFontFamilyChange}
          />
        </SettingRow>
      </SettingsGroup>
    </div>
  );
}

// Settings > Search: the size and place of the search palette.
export function SearchLookPage({ look, onLookChange, editorPreferences }) {
  const [palette, setPalette, resetPalette] = useLookSection(look, onLookChange, "palette");
  const { keyboardShortcuts } = normalizeEditorPreferences(editorPreferences);

  return (
    <div className="look-page">
      <SettingsGroup
        label="Search palette"
        description={`The window ${formatKeyboardShortcutLabel(keyboardShortcuts.searchNotes)} opens.`}
      >
        <SettingRow
          id="paletteWidth"
          title="Width"
          description="How wide the palette opens."
          {...resetPalette("width")}
        >
          <Slider
            label="Search palette width"
            value={palette.width}
            {...PALETTE_WIDTH_RANGE}
            format={formatPx}
            onChange={(width) => setPalette({ width })}
          />
        </SettingRow>
        <SettingRow
          id="paletteHeight"
          title="Height"
          description="How much of the window the results fill before they scroll."
          {...resetPalette("maxHeight")}
        >
          <Slider
            label="Search palette height"
            value={palette.maxHeight}
            {...PALETTE_HEIGHT_RANGE}
            format={formatPercent}
            onChange={(maxHeight) => setPalette({ maxHeight })}
          />
        </SettingRow>
        <SettingRow
          id="paletteTextSize"
          title="Text size"
          description="How large the results are; the search field is a little larger."
          {...resetPalette("textSize")}
        >
          <Slider
            label="Search palette text size"
            value={palette.textSize}
            {...PALETTE_TEXT_SIZE_RANGE}
            format={formatPx}
            onChange={(textSize) => setPalette({ textSize })}
          />
        </SettingRow>
        <SettingRow
          id="palettePosition"
          title="Position"
          description="Where in the window the palette opens."
          {...resetPalette("position")}
        >
          <Segmented
            label="Search palette position"
            value={palette.position}
            options={PALETTE_POSITION_OPTIONS}
            onChange={(position) => setPalette({ position })}
          />
        </SettingRow>
      </SettingsGroup>
    </div>
  );
}

const HEADING_WEIGHT_OPTIONS = [
  { value: 600, label: "Semibold" },
  { value: 700, label: "Bold" },
  { value: 800, label: "Heavy" },
];

const normalizeHeadingFont = (value) =>
  normalizeFontChoice(value, HEADING_FONT_PRESETS, DEFAULT_LOOK.fonts.headingFont);
const normalizeCodeFont = (value) =>
  normalizeFontChoice(value, CODE_FONT_PRESETS, DEFAULT_LOOK.fonts.codeFont);

// Settings > Editor: a preview, then the note's text, its headings and its code, then how the
// page is laid out and typing. Each Font row is the same searchable menu, its presets first and
// then the installed fonts.
export function EditorLookPage({
  look,
  onLookChange,
  editorPreferences,
  fontOptions,
  onEditorPreferencesChange,
}) {
  const normalizedEditorPreferences = normalizeEditorPreferences(editorPreferences);
  const [fonts, setFonts, resetFonts] = useLookSection(look, onLookChange, "fonts");
  const { keyboardShortcuts } = normalizedEditorPreferences;
  const installedFamilies = useMemo(
    () => fontOptions.filter((option) => option.source === "installed").map((option) => option.label),
    [fontOptions],
  );
  const headingFontOptions = useMemo(
    () => getLookFontOptions("heading", installedFamilies, fonts.headingFont),
    [fonts.headingFont, installedFamilies],
  );
  const codeFontOptions = useMemo(
    () => getLookFontOptions("code", installedFamilies, fonts.codeFont),
    [fonts.codeFont, installedFamilies],
  );

  const setEditorPreference = (key, value) =>
    onEditorPreferencesChange?.({ ...normalizedEditorPreferences, [key]: value });
  const resetEditorPreference = (key) => ({
    changed: normalizedEditorPreferences[key] !== DEFAULT_EDITOR_PREFERENCES[key],
    onReset: () => setEditorPreference(key, DEFAULT_EDITOR_PREFERENCES[key]),
  });

  return (
    <div className="look-page">
      <SettingsGroup label="Preview">
        {/* look.css types this sample from the same variables as the editor. */}
        <div className="look-font-preview" aria-label="Font preview">
          <h3>Launch checklist</h3>
          <p>
            The quick brown fox jumps over the lazy dog. 다람쥐 헌 쳇바퀴에 타고파. 0123456789
          </p>
          <pre>{'const pane = { mode: "sticky" } // => != ==='}</pre>
        </div>
      </SettingsGroup>
      <SettingsGroup
        label="Text"
        note={`Applies to every note. ${formatKeyboardShortcutLabel(
          keyboardShortcuts.zoomIn,
        )} and ${formatKeyboardShortcutLabel(keyboardShortcuts.zoomOut)} zoom the whole app.`}
      >
        <SettingRow
          id="editorFontFamily"
          title="Font"
          description="The font notes are written in."
          className="editor-font-family-setting"
        >
          <EditorFontFamilyControl
            className="preferences-font-family-control"
            fontFamily={normalizedEditorPreferences.editorFontFamily}
            fontOptions={fontOptions}
            onFontFamilyChange={(fontFamily) =>
              setEditorPreference("editorFontFamily", normalizeEditorFontFamily(fontFamily))}
          />
        </SettingRow>
        <SettingRow
          id="editorSize"
          title="Size"
          description="How large note text is."
          {...resetFonts("editorSize")}
        >
          <Slider
            label="Text size"
            value={fonts.editorSize}
            min={12}
            max={24}
            step={1}
            format={formatPx}
            onChange={(editorSize) => setFonts({ editorSize })}
          />
        </SettingRow>
        <SettingRow
          id="lineHeight"
          title="Line height"
          description="Space between the lines of a paragraph."
          {...resetFonts("lineHeight")}
        >
          <Slider
            label="Line height"
            value={fonts.lineHeight}
            min={1.2}
            max={2.2}
            step={0.05}
            format={formatLineHeight}
            onChange={(lineHeight) => setFonts({ lineHeight })}
          />
        </SettingRow>
        <SettingRow
          id="letterSpacing"
          title="Letter spacing"
          description="Space between letters."
          {...resetFonts("letterSpacing")}
        >
          <Slider
            label="Letter spacing"
            value={fonts.letterSpacing}
            min={-0.03}
            max={0.08}
            step={0.01}
            format={formatEm}
            onChange={(letterSpacing) => setFonts({ letterSpacing })}
          />
        </SettingRow>
        <SettingRow
          id="blockSpacing"
          title="Paragraph spacing"
          description="Extra space between paragraphs, headings and lists."
          {...resetFonts("blockSpacing")}
        >
          <Slider
            label="Paragraph spacing"
            value={fonts.blockSpacing}
            min={0}
            max={24}
            step={1}
            format={formatPx}
            onChange={(blockSpacing) => setFonts({ blockSpacing })}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup label="Headings">
        <SettingRow
          id="headingFont"
          title="Font"
          description="The font of headings."
          className="heading-font-setting"
          {...resetFonts("headingFont")}
        >
          <EditorFontFamilyControl
            className="preferences-font-family-control"
            fontFamily={fonts.headingFont}
            fontOptions={headingFontOptions}
            inputAriaLabel="Heading font family"
            menuButtonAriaLabel="Open heading font menu"
            optionsAriaLabel="Heading font family options"
            normalizeValue={normalizeHeadingFont}
            onFontFamilyChange={(headingFont) => setFonts({ headingFont })}
          />
        </SettingRow>
        <SettingRow
          id="headingWeight"
          title="Weight"
          description="How bold headings are."
          {...resetFonts("headingWeight")}
        >
          <Segmented
            label="Heading weight"
            value={fonts.headingWeight}
            options={HEADING_WEIGHT_OPTIONS}
            onChange={(headingWeight) => setFonts({ headingWeight })}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup label="Code">
        <SettingRow
          id="codeFont"
          title="Font"
          description="The font of code blocks and inline code."
          className="code-font-setting"
          {...resetFonts("codeFont")}
        >
          <EditorFontFamilyControl
            className="preferences-font-family-control"
            fontFamily={fonts.codeFont}
            fontOptions={codeFontOptions}
            inputAriaLabel="Code font family"
            menuButtonAriaLabel="Open code font menu"
            optionsAriaLabel="Code font family options"
            normalizeValue={normalizeCodeFont}
            onFontFamilyChange={(codeFont) => setFonts({ codeFont })}
          />
        </SettingRow>
        <SettingRow
          id="codeSize"
          title="Size"
          description="How large code is."
          {...resetFonts("codeSize")}
        >
          <Slider
            label="Code size"
            value={fonts.codeSize}
            min={11}
            max={20}
            step={1}
            format={formatPx}
            onChange={(codeSize) => setFonts({ codeSize })}
          />
        </SettingRow>
        <SettingRow
          id="codeLigatures"
          title="Ligatures"
          description="Shows => and != as single symbols when the font has them."
          {...resetFonts("codeLigatures")}
        >
          <Switch
            label="Code ligatures"
            checked={fonts.codeLigatures}
            onChange={(codeLigatures) => setFonts({ codeLigatures })}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup label="Layout">
        <SettingRow
          id="textWidth"
          title="Text width"
          description="How long a line of text gets in a wide window."
          {...resetFonts("textWidth")}
        >
          <Slider
            label="Text width"
            value={fonts.textWidth}
            min={560}
            max={1100}
            step={20}
            format={formatPx}
            onChange={(textWidth) => setFonts({ textWidth })}
          />
        </SettingRow>
        <SettingRow
          id="tableOfContents"
          title="Table of contents"
          description={`Lists the note's headings on the right in the tabs layout (${formatKeyboardShortcutLabel(
            keyboardShortcuts.toggleTableOfContents,
          )}).`}
          {...resetEditorPreference("showTableOfContents")}
        >
          <Switch
            label="Show table of contents"
            checked={normalizedEditorPreferences.showTableOfContents}
            onChange={(showTableOfContents) =>
              setEditorPreference("showTableOfContents", showTableOfContents)}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup label="Typing">
        <SettingRow
          id="smoothCaret"
          title="Smooth caret"
          description="The cursor glides as you type."
          {...resetEditorPreference("smoothCaret")}
        >
          <Switch
            label="Smooth caret"
            checked={normalizedEditorPreferences.smoothCaret}
            onChange={(smoothCaret) => setEditorPreference("smoothCaret", smoothCaret)}
          />
        </SettingRow>
      </SettingsGroup>
    </div>
  );
}

const BACKGROUND_TYPE_OPTIONS = [
  { value: "none", label: "None" },
  { value: "color", label: "Color" },
  { value: "gradient", label: "Gradient" },
  { value: "picture", label: "Picture" },
];

const BACKGROUND_FIT_OPTIONS = [
  { value: "cover", label: "Fill" },
  { value: "contain", label: "Fit" },
  { value: "tile", label: "Tile" },
];

const MATERIAL_LABELS = { solid: "Solid", frosted: "Frosted", clear: "Clear" };
const MATERIAL_OPTIONS = SURFACE_MATERIALS.map((value) => ({ value, label: MATERIAL_LABELS[value] }));

const BORDER_OPTIONS = [
  { value: "none", label: "None" },
  { value: "hairline", label: "Thin" },
  { value: "strong", label: "Strong" },
];

// Settings > Window, in steps: what sits behind the window (its kind, its picture or colors and
// how it is adjusted), then, once there is one, the glass the window lays over it and whether
// sticky notes show it too.
export function WindowLookPage({ look, onLookChange, onPickBackground }) {
  const [background, setBackground, resetBackground] = useLookSection(
    look,
    onLookChange,
    "background",
  );
  const [isPicking, setIsPicking] = useState(false);
  // The file dialog is open for as long as the user likes; the look it resolves into is the one
  // current then, not the one this render saw.
  const lookRef = useRef(look);
  lookRef.current = look;

  const addPicture = async () => {
    setIsPicking(true);
    try {
      const url = await onPickBackground();
      if (!url) {
        return;
      }
      const latest = lookRef.current;
      onLookChange({
        ...latest,
        background: {
          ...latest.background,
          type: "picture",
          picture: url,
          pictures: [url, ...latest.background.pictures.filter((entry) => entry !== url)].slice(
            0,
            MAX_USER_PICTURES,
          ),
        },
      });
    } finally {
      setIsPicking(false);
    }
  };

  const removePicture = (url) => {
    setBackground({
      picture: background.picture === url ? DEFAULT_PICTURE : background.picture,
      pictures: background.pictures.filter((entry) => entry !== url),
    });
  };

  // Every glass setting acts only while a background shows (src/hooks/useLookStyles.js); blur
  // has nothing to soften on a flat colour.
  const hasBackground = background.type !== "none";
  const canBlur = background.type === "picture" || background.type === "gradient";
  const surfaceStyle = getSurfaceStyle(look);
  const defaultSurfaceStyle = getSurfaceStyle(DEFAULT_LOOK);
  const isSolid = surfaceStyle.material === "solid";
  const setSurfaceStyle = (patch) => onLookChange(applySurfaceStyle(look, { ...surfaceStyle, ...patch }));
  const resetSurfaceStyle = (key) => ({
    changed: surfaceStyle[key] !== defaultSurfaceStyle[key],
    onReset: () => setSurfaceStyle({ [key]: defaultSurfaceStyle[key] }),
  });

  return (
    <div className="look-page">
      <SettingsGroup
        label="Background"
        note={hasBackground ? null : "With a background, glass and sticky note settings appear here."}
      >
        <SettingRow
          id="backgroundType"
          title="Type"
          description="What shows behind your notes and the sidebar."
          {...resetBackground("type")}
        >
          <Segmented
            label="Background"
            value={background.type}
            options={BACKGROUND_TYPE_OPTIONS}
            onChange={(type) => setBackground({ type })}
          />
        </SettingRow>
        {background.type === "color" && (
          <SettingRow
            id="backgroundColor"
            title="Color"
            description="The flat color behind the window."
            {...resetBackground("color")}
          >
            <ColorInput
              label="Background color"
              value={background.color}
              onChange={(color) => setBackground({ color })}
            />
          </SettingRow>
        )}
        {background.type === "gradient" && (
          <>
            <SettingRow
              id="backgroundGradient"
              title="Start color"
              description="The color the gradient starts from."
              {...resetBackground("from")}
            >
              <ColorInput
                label="Gradient start color"
                value={background.from}
                onChange={(from) => setBackground({ from })}
              />
            </SettingRow>
            <SettingRow
              id="backgroundGradientTo"
              title="End color"
              description="The color the gradient ends on."
              {...resetBackground("to")}
            >
              <ColorInput
                label="Gradient end color"
                value={background.to}
                onChange={(to) => setBackground({ to })}
              />
            </SettingRow>
            <SettingRow
              id="backgroundGradientAngle"
              title="Angle"
              description="Which way the gradient runs."
              {...resetBackground("angle")}
            >
              <Slider
                label="Gradient angle"
                value={background.angle}
                min={0}
                max={360}
                step={5}
                format={formatDegrees}
                onChange={(angle) => setBackground({ angle })}
              />
            </SettingRow>
          </>
        )}
        {background.type === "picture" && (
          <>
            <SettingRow
              id="backgroundPicture"
              title="Picture"
              description="A built-in picture or one of your own; yours stay on this computer."
              wide
              {...resetBackground("picture")}
            >
              <div className="settings-picture-tiles">
                <div className="settings-picture-choices" role="radiogroup" aria-label="Picture">
                  {BUILTIN_BACKGROUNDS.map((builtin) => (
                    <button
                      key={builtin.id}
                      type="button"
                      role="radio"
                      aria-checked={background.picture === builtin.id ? "true" : "false"}
                      aria-label={builtin.label}
                      className="settings-picture-tile"
                      style={{ backgroundImage: cssUrl(builtin.thumb) }}
                      onMouseDown={preventFocusLoss}
                      onClick={() => setBackground({ picture: builtin.id })}
                    >
                      <span className="settings-picture-caption" aria-hidden="true">
                        {builtin.label}
                      </span>
                    </button>
                  ))}
                  {background.pictures.map((url, index) => (
                    <div key={url} className="settings-picture-tile-wrap">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={background.picture === url ? "true" : "false"}
                        aria-label={`Picture ${index + 1}`}
                        className="settings-picture-tile"
                        style={{ backgroundImage: cssUrl(url) }}
                        onMouseDown={preventFocusLoss}
                        onClick={() => setBackground({ picture: url })}
                      />
                      <button
                        type="button"
                        className="settings-picture-remove"
                        aria-label={`Remove picture ${index + 1}`}
                        title="Remove picture"
                        onMouseDown={preventFocusLoss}
                        onClick={() => removePicture(url)}
                      >
                        <X aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  className="settings-picture-tile is-add"
                  aria-label="Add picture"
                  title="Add a picture (PNG, JPEG, WebP or GIF)"
                  disabled={!onPickBackground || isPicking}
                  onMouseDown={preventFocusLoss}
                  onClick={() => void addPicture()}
                >
                  <Plus aria-hidden="true" />
                </button>
              </div>
            </SettingRow>
            <SettingRow
              id="backgroundFit"
              title="Size"
              description="Fill covers the window, Fit shows the whole picture, Tile repeats it."
              {...resetBackground("fit")}
            >
              <Segmented
                label="Picture size"
                value={background.fit}
                options={BACKGROUND_FIT_OPTIONS}
                onChange={(fit) => setBackground({ fit })}
              />
            </SettingRow>
            <SettingRow
              id="backgroundPosition"
              title="Position"
              description="Which edge or corner the picture lines up with."
              {...resetBackground("position")}
            >
              <PositionGrid
                label="Picture position"
                value={background.position}
                onChange={(position) => setBackground({ position })}
              />
            </SettingRow>
          </>
        )}
        {canBlur && (
          <SettingRow
            id="backgroundBlur"
            title="Blur"
            description="Softens the picture or gradient."
            {...resetBackground("blur")}
          >
            <Slider
              label="Background blur"
              value={background.blur}
              min={0}
              max={64}
              step={1}
              format={formatPx}
              onChange={(blur) => setBackground({ blur })}
            />
          </SettingRow>
        )}
        {hasBackground && (
          <>
            <SettingRow
              id="backgroundBrightness"
              title="Brightness"
              description="Lightens or darkens the background."
              {...resetBackground("brightness")}
            >
              <Slider
                label="Background brightness"
                value={background.brightness}
                min={40}
                max={160}
                step={1}
                format={formatPercent}
                onChange={(brightness) => setBackground({ brightness })}
              />
            </SettingRow>
            <SettingRow
              id="backgroundSaturation"
              title="Saturation"
              description="How much color the background keeps."
              {...resetBackground("saturation")}
            >
              <Slider
                label="Background saturation"
                value={background.saturation}
                min={0}
                max={200}
                step={1}
                format={formatPercent}
                onChange={(saturation) => setBackground({ saturation })}
              />
            </SettingRow>
            <SettingRow
              id="backgroundTint"
              title="Tint"
              description="How strongly the tint color washes over the background."
              {...resetBackground("tintAmount")}
            >
              <Slider
                label="Tint amount"
                value={background.tintAmount}
                min={0}
                max={80}
                step={1}
                format={formatPercent}
                onChange={(tintAmount) => setBackground({ tintAmount })}
              />
            </SettingRow>
            {background.tintAmount > 0 && (
              <SettingRow
                id="backgroundTintColor"
                title="Tint color"
                description="The color washed over the background."
                {...resetBackground("tint")}
              >
                <ColorInput
                  label="Tint color"
                  value={background.tint}
                  onChange={(tint) => setBackground({ tint })}
                />
              </SettingRow>
            )}
            <SettingRow
              id="backgroundDimInDark"
              title="Dim in dark mode"
              description="Darkens the background by a third while the theme is dark."
              {...resetBackground("dimInDark")}
            >
              <Switch
                label="Dim in dark mode"
                checked={background.dimInDark}
                onChange={(dimInDark) => setBackground({ dimInDark })}
              />
            </SettingRow>
          </>
        )}
      </SettingsGroup>
      {hasBackground && (
        <SettingsGroup
          label="Glass"
          description="How much of the background shows through the window."
        >
          <SettingRow
            id="surfaceMaterial"
            title="Material"
            description="Solid hides the background, Frosted blurs it, Clear shows it sharp."
            {...resetSurfaceStyle("material")}
          >
            <Segmented
              label="Material"
              value={surfaceStyle.material}
              options={MATERIAL_OPTIONS}
              onChange={(material) => setSurfaceStyle({ material })}
            />
          </SettingRow>
          {!isSolid && (
            <SettingRow
              id="surfaceOpacity"
              title="Opacity"
              description="How much the window covers the background."
              {...resetSurfaceStyle("opacity")}
            >
              <Slider
                label="Window opacity"
                value={surfaceStyle.opacity}
                min={10}
                max={95}
                step={5}
                format={formatPercent}
                onChange={(opacity) => setSurfaceStyle({ opacity })}
              />
            </SettingRow>
          )}
          <SettingRow
            id="floatingBlur"
            title="Menu blur"
            description="How much menus and Settings blur what is behind them."
            {...resetSurfaceStyle("floatingBlur")}
          >
            <Slider
              label="Menu blur"
              value={surfaceStyle.floatingBlur}
              min={FLOATING_BLUR_RANGE.min}
              max={FLOATING_BLUR_RANGE.max}
              step={FLOATING_BLUR_RANGE.step}
              format={(blur) => (blur === 0 ? "None" : formatPx(blur))}
              onChange={(floatingBlur) => setSurfaceStyle({ floatingBlur })}
            />
          </SettingRow>
          <SettingRow
            id="surfaceBorder"
            title="Border"
            description="The line around the sidebar, the AI chat, the title bar and menus."
            {...resetSurfaceStyle("border")}
          >
            <Segmented
              label="Border"
              value={surfaceStyle.border}
              options={BORDER_OPTIONS}
              onChange={(border) => setSurfaceStyle({ border })}
            />
          </SettingRow>
          {!isSolid && (
            <SettingRow
              id="readableText"
              title="Text glow"
              description="A soft glow behind text keeps it clear of the background."
              changed={look.readableText !== DEFAULT_LOOK.readableText}
              onReset={() => onLookChange({ ...look, readableText: DEFAULT_LOOK.readableText })}
            >
              <Switch
                label="Text glow"
                checked={look.readableText}
                onChange={(readableText) => onLookChange({ ...look, readableText })}
              />
            </SettingRow>
          )}
        </SettingsGroup>
      )}
      {hasBackground && (
        <SettingsGroup label="Sticky notes">
          <SettingRow
            id="backgroundBehindStickies"
            title="Show background"
            description="Sticky note windows show the background too."
            {...resetBackground("behindStickies")}
          >
            <Switch
              label="Show background behind sticky notes"
              checked={background.behindStickies}
              onChange={(behindStickies) => setBackground({ behindStickies })}
            />
          </SettingRow>
        </SettingsGroup>
      )}
    </div>
  );
}

const TAB_STYLE_OPTIONS = [
  { value: "plain", label: "Plain" },
  { value: "outline", label: "Outline" },
  { value: "filled", label: "Filled" },
];

const TAB_HEIGHT_OPTIONS = [
  { value: "compact", label: "Compact" },
  { value: "regular", label: "Regular" },
  { value: "tall", label: "Tall" },
];

const NEW_TAB_COLOR_OPTIONS = [
  { value: "none", label: "None" },
  { value: "cycle", label: "In order" },
];

// Fills for tabs: the accent choices, as Tern offers its tab tints.
const TAB_FILL_OPTIONS = Object.entries(LOOK_ACCENTS).map(([name, color]) => ({
  value: color,
  label: name.charAt(0).toUpperCase() + name.slice(1),
  color,
}));

const TAB_TEXT_OPTIONS = [
  { value: WHITE, label: "White", color: WHITE },
  { value: BLACK, label: "Black", color: BLACK },
];

const TAB_BORDER_OPTIONS = [
  { value: "auto", label: "Auto" },
  { value: "none", label: "None" },
  { value: "subtle", label: "Subtle" },
  { value: "strong", label: "Strong" },
];

// One colour row of the Sidebar page: a swatch row whose first swatch keeps the theme's colour.
function TabColorRow({ id, title, description, noneLabel, options, value, onChange, reset }) {
  return (
    <SettingRow id={id} title={title} description={description} {...reset}>
      <SwatchPicker
        label={title}
        value={value}
        options={options}
        allowNone
        noneLabel={noneLabel}
        allowCustom
        customFallback={options[0]?.color}
        onChange={onChange}
      />
    </SettingRow>
  );
}

// The tab colours most people never touch, behind More colors: each look key and its row's id.
const MORE_TAB_COLOR_ROWS = {
  activeText: "tabActiveText",
  inactiveText: "tabInactiveText",
  fillOpacity: "tabFillOpacity",
  blur: "tabBlur",
};

// Settings > Sidebar: the shape of the tabs, their colours (the fills first, the text colours,
// opacity and blur behind More colors, open from the start once one of them is set or when a
// search result points at one), the colours of notes that have one, and what each tab shows.
export function SidebarLookPage({ look, onLookChange, revealSettingId }) {
  const [tabs, setTabs, resetTabs] = useLookSection(look, onLookChange, "tabs");
  const [showMoreColors, setShowMoreColors] = useState(() =>
    Object.entries(MORE_TAB_COLOR_ROWS).some(([key, id]) =>
      tabs[key] !== DEFAULT_LOOK.tabs[key] || id === revealSettingId),
  );

  return (
    <div className="look-page">
      <SettingsGroup label="Tabs">
        <SettingRow
          id="tabStyle"
          title="Style"
          description="How tabs without a color of their own are drawn."
          {...resetTabs("style")}
        >
          <Segmented
            label="Tab style"
            value={tabs.style}
            options={TAB_STYLE_OPTIONS}
            onChange={(style) => setTabs({ style })}
          />
        </SettingRow>
        <SettingRow
          id="tabHeight"
          title="Height"
          description="How tall each tab is."
          {...resetTabs("height")}
        >
          <Segmented
            label="Tab height"
            value={tabs.height}
            options={TAB_HEIGHT_OPTIONS}
            onChange={(height) => setTabs({ height })}
          />
        </SettingRow>
        <SettingRow
          id="tabRadius"
          title="Corners"
          description="How round each tab is."
          {...resetTabs("radius")}
        >
          <Slider
            label="Tab corner radius"
            value={tabs.radius}
            min={0}
            max={14}
            step={1}
            format={formatPx}
            onChange={(radius) => setTabs({ radius })}
          />
        </SettingRow>
        <SettingRow
          id="tabBorder"
          title="Border"
          description="The line around each tab; Auto follows the style."
          {...resetTabs("border")}
        >
          <Segmented
            label="Tab border"
            value={tabs.border}
            options={TAB_BORDER_OPTIONS}
            onChange={(border) => setTabs({ border })}
          />
        </SettingRow>
        {tabs.border !== "none" && (
          <TabColorRow
            id="tabBorderColor"
            title="Border color"
            description="The color of the line around each tab."
            noneLabel="Theme color"
            options={TAB_FILL_OPTIONS}
            value={tabs.borderColor}
            onChange={(borderColor) => setTabs({ borderColor })}
            reset={resetTabs("borderColor")}
          />
        )}
      </SettingsGroup>
      <SettingsGroup
        label="Colors"
        note="For tabs without a color of their own. Right-click a tab to give it one."
      >
        <TabColorRow
          id="tabBarColor"
          title="Tab bar"
          description="The sidebar behind the tabs."
          noneLabel="Theme color"
          options={TAB_FILL_OPTIONS}
          value={tabs.barColor}
          onChange={(barColor) => setTabs({ barColor })}
          reset={resetTabs("barColor")}
        />
        <TabColorRow
          id="tabActiveFill"
          title="Active tab"
          description="The tab of the note you are in."
          noneLabel="Theme color"
          options={TAB_FILL_OPTIONS}
          value={tabs.activeFill}
          onChange={(activeFill) => setTabs({ activeFill })}
          reset={resetTabs("activeFill")}
        />
        <TabColorRow
          id="tabInactiveFill"
          title="Inactive tabs"
          description="The tabs of your other notes."
          noneLabel="Theme color"
          options={TAB_FILL_OPTIONS}
          value={tabs.inactiveFill}
          onChange={(inactiveFill) => setTabs({ inactiveFill })}
          reset={resetTabs("inactiveFill")}
        />
        {showMoreColors && (
          <>
            <TabColorRow
              id="tabActiveText"
              title="Active tab text"
              description="The text color of the active tab; Automatic picks what reads best."
              noneLabel="Automatic"
              options={TAB_TEXT_OPTIONS}
              value={tabs.activeText}
              onChange={(activeText) => setTabs({ activeText })}
              reset={resetTabs("activeText")}
            />
            <TabColorRow
              id="tabInactiveText"
              title="Inactive tab text"
              description="The text color of the inactive tabs."
              noneLabel="Automatic"
              options={TAB_TEXT_OPTIONS}
              value={tabs.inactiveText}
              onChange={(inactiveText) => setTabs({ inactiveText })}
              reset={resetTabs("inactiveText")}
            />
            <SettingRow
              id="tabFillOpacity"
              title="Opacity"
              description="How solid the tab colors are."
              {...resetTabs("fillOpacity")}
            >
              <Slider
                label="Tab fill opacity"
                value={tabs.fillOpacity}
                min={10}
                max={100}
                step={5}
                format={formatPercent}
                onChange={(fillOpacity) => setTabs({ fillOpacity })}
              />
            </SettingRow>
            <SettingRow
              id="tabBlur"
              title="Blur"
              description="How much the tabs blur a background behind them."
              {...resetTabs("blur")}
            >
              <Slider
                label="Tab blur"
                value={tabs.blur}
                min={0}
                max={24}
                step={2}
                format={(blur) => (blur === 0 ? "None" : formatPx(blur))}
                onChange={(blur) => setTabs({ blur })}
              />
            </SettingRow>
          </>
        )}
        <button
          type="button"
          className="settings-disclosure"
          aria-expanded={showMoreColors}
          onMouseDown={preventFocusLoss}
          onClick={() => setShowMoreColors((shown) => !shown)}
        >
          More colors
          <ChevronDown className="settings-disclosure-icon" size={13} aria-hidden="true" />
        </button>
      </SettingsGroup>
      <SettingsGroup label="Note colors">
        <SettingRow
          id="tabNewColor"
          title="New tab color"
          description="In order gives each new tab the next color."
          {...resetTabs("newTabColor")}
        >
          <Segmented
            label="New tab color"
            value={tabs.newTabColor}
            options={NEW_TAB_COLOR_OPTIONS}
            onChange={(newTabColor) => setTabs({ newTabColor })}
          />
        </SettingRow>
        <SettingRow
          id="tabColorStrength"
          title="Note color intensity"
          description="How strongly a tab shows its note's color."
          {...resetTabs("colorStrength")}
        >
          <Slider
            label="Note color intensity"
            value={tabs.colorStrength}
            min={20}
            max={100}
            step={1}
            format={formatPercent}
            onChange={(colorStrength) => setTabs({ colorStrength })}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup label="Show">
        <SettingRow
          id="tabShowNumbers"
          title="Tab numbers"
          description="The number before each title; off gives the title more room."
          {...resetTabs("showNumbers")}
        >
          <Switch
            label="Show tab numbers"
            checked={tabs.showNumbers}
            onChange={(showNumbers) => setTabs({ showNumbers })}
          />
        </SettingRow>
        <SettingRow
          id="tabShowShortcuts"
          title="Tab shortcuts"
          description={`The ${formatKeyboardShortcutLabel("Mod+1")} to ${formatKeyboardShortcutLabel(
            "Mod+9",
          )} key beside each tab.`}
          {...resetTabs("showShortcuts")}
        >
          <Switch
            label="Show tab shortcuts"
            checked={tabs.showShortcuts}
            onChange={(showShortcuts) => setTabs({ showShortcuts })}
          />
        </SettingRow>
      </SettingsGroup>
    </div>
  );
}
