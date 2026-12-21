import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { offset } from "@floating-ui/react";
import { SideMenuExtension } from "@blocknote/core/extensions";
import {
  AddBlockButton,
  blockTypeSelectItems as getBlockTypeSelectItems,
  DragHandleButton,
  DragHandleMenu,
  SideMenu,
  SideMenuController,
  useBlockNoteEditor,
  useComponentsContext,
  useExtension,
  useExtensionState,
} from "@blocknote/react";
import {
  ArrowRightLeft,
  Captions,
  ClipboardCopy,
  Copy,
  CopyPlus,
  Crop,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  Lightbulb,
  Link,
  Palette,
  PencilLine,
  Replace,
  ScanEye,
  SmilePlus,
  Trash2,
} from "lucide-react";
import { hasMediaMenu } from "../hooks/useMediaContextMenu.js";
import { formatKeyboardShortcutLabel } from "../model/keyboardShortcuts.js";
import { duplicateBlocks } from "./blockActions.js";
import { resolveBlocksForMenuBlock } from "./blocks.js";
import { TurnIntoBookmarkItem } from "./bookmark.jsx";
import { editCalloutIcon, getNewCalloutProps, rememberCalloutStyle } from "./callout.jsx";
import { writeBlocksToClipboard } from "./clipboard.js";
import { getCodeBlockText } from "./codeFormatting.js";
import { EditorColorPickerSections } from "./colorFormatting.jsx";
import { TableBlockMenuItems } from "./tableHandles.jsx";
import { useFadeOutWhenDetached } from "./floatingMenus.js";

export function NotePaneSideMenuController({
  portalElement,
  recentColors,
  onColorUsed,
  getMediaActions,
  onEditMediaField,
}) {
  const editor = useBlockNoteEditor();
  const SideMenu = useCallback(
    () => (
      <NotePaneSideMenu
        recentColors={recentColors}
        onColorUsed={onColorUsed}
        getMediaActions={getMediaActions}
        onEditMediaField={onEditMediaField}
      />
    ),
    [getMediaActions, onColorUsed, onEditMediaField, recentColors],
  );
  const blockId = useExtensionState("sideMenu", {
    selector: (state) => state?.block?.id,
  });
  const blockIdRef = useRef(blockId);
  blockIdRef.current = blockId;
  const floatingUIOptions = useMemo(() => ({
    useFloatingOptions: {
      middleware: [offset(({ rects }) => (
        sideMenuOffsetInCallout(editor, blockIdRef.current, rects.floating.width)
      ))],
    },
  }), [editor]);

  useEffect(() => {
    const ownerDocument = editor.domElement?.ownerDocument;
    if (!ownerDocument) {
      return undefined;
    }
    const preserveDragPreviewWidth = (event) => {
      const button = event.target instanceof Element
        ? event.target.closest("button[draggable='true']")
        : null;
      if (!button?.querySelector("[data-test='dragHandle']")) {
        return;
      }
      const block = editor.domElement?.querySelector(
        `.bn-block-outer[data-id="${escapeCssAttribute(blockIdRef.current)}"]`,
      );
      if (block) {
        ownerDocument.documentElement.style.setProperty(
          "--notepane-drag-preview-width",
          `${block.getBoundingClientRect().width}px`,
        );
      }
    };
    const clearDragPreviewWidth = () => {
      ownerDocument.documentElement.style.removeProperty(
        "--notepane-drag-preview-width",
      );
    };
    // BlockNote blurs the editor when a six-dot drag ends, so Cmd+Z would do nothing until the
    // user clicked back in. The editor takes focus back with the selection the drop left on the
    // dropped block, as in Notion. This listens after BlockNote's own dragend handler, which React
    // runs on its root.
    const refocusAfterBlockDrag = (event) => {
      if (
        event.target instanceof Element &&
        event.target.closest(".bn-side-menu") &&
        editor.isEditable
      ) {
        editor.focus();
      }
    };
    const clearHandleSelectionHint = () => {
      editor.domElement?.removeAttribute("data-notepane-handle-block-id");
    };
    // The handle's block stands in for an empty selection only until the user
    // does something else. A plain key (Escape, Tab, arrows, typing) can move the
    // caret without a mousedown, so it ends the hint; Mod+C / Mod+X right after
    // the handle click carry a modifier and still act on the handle's block.
    const clearHandleSelectionHintOnKey = (event) => {
      if (
        event.metaKey ||
        event.ctrlKey ||
        ["Shift", "Alt", "Meta", "Control"].includes(event.key)
      ) {
        return;
      }
      clearHandleSelectionHint();
    };
    const rememberBlockFromDragHandle = (event) => {
      const handle = event.target instanceof Element
        ? event.target.closest(".bn-side-menu button[aria-expanded]")
        : null;
      if (!handle || !blockIdRef.current) {
        return;
      }
      editor.domElement?.setAttribute(
        "data-notepane-handle-block-id",
        blockIdRef.current,
      );
    };
    ownerDocument.addEventListener("dragstart", preserveDragPreviewWidth, true);
    ownerDocument.addEventListener("dragend", clearDragPreviewWidth, true);
    ownerDocument.addEventListener("dragend", refocusAfterBlockDrag);
    ownerDocument.addEventListener("mousedown", clearHandleSelectionHint, true);
    ownerDocument.addEventListener("keydown", clearHandleSelectionHintOnKey, true);
    ownerDocument.addEventListener("click", rememberBlockFromDragHandle, true);
    return () => {
      ownerDocument.removeEventListener("dragstart", preserveDragPreviewWidth, true);
      ownerDocument.removeEventListener("dragend", clearDragPreviewWidth, true);
      ownerDocument.removeEventListener("dragend", refocusAfterBlockDrag);
      ownerDocument.removeEventListener("mousedown", clearHandleSelectionHint, true);
      ownerDocument.removeEventListener("keydown", clearHandleSelectionHintOnKey, true);
      ownerDocument.removeEventListener("click", rememberBlockFromDragHandle, true);
      clearDragPreviewWidth();
      clearHandleSelectionHint();
    };
  }, [editor]);

  return (
    <SideMenuController
      portalElement={portalElement}
      sideMenu={SideMenu}
      floatingUIOptions={floatingUIOptions}
    />
  );
}

// A line nested in a callout sits one step in from the box's padding, so its + would be outside
// the box and its six dots on the padding. Its handles move out to the box's edge instead, where
// the callout's own are. A line nested deeper, whose handles fit inside the box, keeps them beside it.
function sideMenuOffsetInCallout(editor, blockId, menuWidth) {
  const block = blockId
    ? editor.domElement?.querySelector(`.bn-block-outer[data-id="${escapeCssAttribute(blockId)}"] > .bn-block`)
    : null;
  let box = block?.parentElement?.closest(".bn-block");
  while (box && !box.querySelector(':scope > .react-renderer > [data-content-type="callout"]')) {
    box = box.parentElement?.closest(".bn-block");
  }
  if (!box) {
    return 0;
  }
  const blockLeft = block.getBoundingClientRect().left;
  const boxLeft = box.getBoundingClientRect().left;
  return blockLeft - menuWidth < boxLeft + 4 ? blockLeft - boxLeft : 0;
}

function NotePaneSideMenu({ recentColors, onColorUsed, getMediaActions, onEditMediaField }) {
  const DragHandleMenu = useCallback(
    () => (
      <NotePaneDragHandleMenu
        recentColors={recentColors}
        onColorUsed={onColorUsed}
        getMediaActions={getMediaActions}
        onEditMediaField={onEditMediaField}
      />
    ),
    [getMediaActions, onColorUsed, onEditMediaField, recentColors],
  );

  return (
    <SideMenu>
      <AddBlockButton />
      <DragHandleButton dragHandleMenu={DragHandleMenu} />
    </SideMenu>
  );
}

function NotePaneDragHandleMenu({
  recentColors,
  onColorUsed,
  getMediaActions,
  onEditMediaField,
}) {
  const Components = useComponentsContext();
  const editor = useBlockNoteEditor();
  const block = useExtensionState("sideMenu", {
    selector: (state) => state?.block,
  });
  const [activePanel, setActivePanel] = useState(null);

  if (!Components) {
    return null;
  }
  const closePanel = () => setActivePanel(null);
  const liveBlock = block ? editor.getBlock(block.id) ?? block : null;
  const mediaActions = getMediaActions && hasMediaMenu(liveBlock) ? getMediaActions(liveBlock) : null;

  return (
    <DragHandleMenu>
      {mediaActions && (
        <MediaBlockMenuItems
          blockId={block.id}
          actions={mediaActions}
          onEditField={onEditMediaField}
          onPointerEnter={closePanel}
        />
      )}
      {block && canTurnIntoText(editor, block) && (
        <Components.Generic.Menu.Item
          className="bn-menu-item"
          closeMenuOnClick={false}
          onClick={() => setActivePanel("turn-into")}
          onPointerEnter={() => setActivePanel("turn-into")}
        >
          <span className="notepane-block-menu-item-content">
            <ArrowRightLeft className="notepane-block-menu-icon is-turn-into" aria-hidden="true" />
            Turn into
          </span>
        </Components.Generic.Menu.Item>
      )}
      <TurnIntoBookmarkItem />
      <TableBlockMenuItems onPointerEnter={() => setActivePanel(null)} />
      <Components.Generic.Menu.Item
        className="bn-menu-item"
        closeMenuOnClick={false}
        onClick={() => setActivePanel("colors")}
        onPointerEnter={() => setActivePanel("colors")}
      >
        <span className="notepane-block-menu-item-content">
          <Palette className="notepane-block-menu-icon is-colors" aria-hidden="true" />
          Colors
        </span>
      </Components.Generic.Menu.Item>
      <EditCalloutIconItem />
      <CopyAndDuplicateItems onPointerEnter={closePanel} />
      <RemoveSelectedBlocksItem onPointerEnter={closePanel}>
        <span className="notepane-block-menu-item-content">
          <Trash2 className="notepane-block-menu-icon is-delete" aria-hidden="true" />
          Delete
        </span>
      </RemoveSelectedBlocksItem>
      <BlockMenuSubpanel
        activePanel={activePanel}
        recentColors={recentColors}
        onColorUsed={onColorUsed}
      />
      <FadeOutWhenDetached />
    </DragHandleMenu>
  );
}

function BlockMenuItem({ icon: Icon, label, shortcut, onClick, onPointerEnter }) {
  const Components = useComponentsContext();
  return (
    <Components.Generic.Menu.Item className="bn-menu-item" onClick={onClick} onPointerEnter={onPointerEnter}>
      <span className="notepane-block-menu-item-content">
        <Icon className="notepane-block-menu-icon" aria-hidden="true" />
        {label}
        {shortcut && <kbd className="notepane-block-menu-shortcut">{shortcut}</kbd>}
      </span>
    </Components.Generic.Menu.Item>
  );
}

// The handle of the block's six dots, under which the media menu's Caption and Rename... fields open.
function dragHandleRect() {
  return document.querySelector(".bn-side-menu [data-test='dragHandle']")
    ?.closest("button")
    ?.getBoundingClientRect();
}

// An image, video, audio or file block's own actions, the same as its ⋯ menu's (see
// src/hooks/useMediaContextMenu.js), above the actions every block has.
function MediaBlockMenuItems({ blockId, actions, onEditField, onPointerEnter }) {
  const Components = useComponentsContext();
  const editField = (field) => () => {
    const rect = dragHandleRect();
    if (rect) {
      onEditField?.(blockId, field, rect);
    }
  };
  const items = [
    [
      ["Open", ExternalLink, actions.onOpen],
      ["Preview", ScanEye, actions.onPreview],
      ["Show in Finder", FolderOpen, actions.onReveal],
    ],
    [
      ["Caption", Captions, actions.onSetCaption && onEditField && editField("caption")],
      ["Rename...", PencilLine, actions.onRename && onEditField && editField("name")],
      ["Replace...", Replace, actions.onReplace],
      ["Crop...", Crop, actions.onCrop],
      [actions.isPreviewShown ? "Hide preview" : "Show preview", actions.isPreviewShown ? EyeOff : Eye, actions.onTogglePreview],
    ],
    [
      ["Save As...", Download, actions.onSave],
      ["Copy Image", ClipboardCopy, actions.onCopyImage],
      [actions.copyLinkLabel, Link, actions.onCopyLink],
    ],
  ];
  return items
    .map((group) => group.filter(([, , onClick]) => onClick))
    .filter((group) => group.length)
    .map((group) => (
      <Fragment key={group[0][0]}>
        {group.map(([label, icon, onClick]) => (
          <BlockMenuItem key={label} icon={icon} label={label} onClick={onClick} onPointerEnter={onPointerEnter} />
        ))}
        <Components.Generic.Menu.Divider />
      </Fragment>
    ));
}

// Copy puts the blocks on the clipboard as a block copy does; Duplicate adds a copy below them.
function CopyAndDuplicateItems({ onPointerEnter }) {
  const editor = useBlockNoteEditor();
  const block = useExtensionState("sideMenu", {
    selector: (state) => state?.block,
  });
  if (!block) {
    return null;
  }
  const targetBlocks = () => resolveBlocksForMenuBlock(editor, block.id);
  return (
    <>
      <BlockMenuItem
        icon={Copy}
        label="Copy"
        shortcut={formatKeyboardShortcutLabel("Mod+C")}
        onClick={() => writeBlocksToClipboard(editor, targetBlocks())}
        onPointerEnter={onPointerEnter}
      />
      <BlockMenuItem
        icon={CopyPlus}
        label="Duplicate"
        shortcut={formatKeyboardShortcutLabel("Mod+D")}
        onClick={() => {
          duplicateBlocks(editor, targetBlocks());
          editor.focus();
        }}
        onPointerEnter={onPointerEnter}
      />
    </>
  );
}

// Inside the open menu: see useFadeOutWhenDetached.
function FadeOutWhenDetached() {
  useFadeOutWhenDetached(".bn-drag-handle-menu");
  return null;
}

// A callout's icon, added, changed or removed in the callout's own icon picker.
function EditCalloutIconItem() {
  const Components = useComponentsContext();
  const block = useExtensionState("sideMenu", {
    selector: (state) => state?.block,
  });

  if (!Components || block?.type !== "callout") {
    return null;
  }

  return (
    <Components.Generic.Menu.Item
      className="bn-menu-item"
      onClick={() => editCalloutIcon(block.id)}
    >
      <span className="notepane-block-menu-item-content">
        <SmilePlus className="notepane-block-menu-icon" aria-hidden="true" />
        Edit icon
      </span>
    </Components.Generic.Menu.Item>
  );
}

// BlockNote's RemoveBlockItem reads `editor.getSelection()`, which does not
// give the blocks of a block set.
function RemoveSelectedBlocksItem({ children, onPointerEnter }) {
  const Components = useComponentsContext();
  const editor = useBlockNoteEditor();
  const block = useExtensionState("sideMenu", {
    selector: (state) => state?.block,
  });

  if (!Components || !block) {
    return null;
  }

  return (
    <Components.Generic.Menu.Item
      className="bn-menu-item"
      onClick={() => editor.removeBlocks(resolveBlocksForMenuBlock(editor, block.id))}
      onPointerEnter={onPointerEnter}
    >
      {children}
    </Components.Generic.Menu.Item>
  );
}

function BlockMenuSubpanel({ activePanel, recentColors, onColorUsed }) {
  const Components = useComponentsContext();
  const editor = useBlockNoteEditor();
  const sideMenu = useExtension(SideMenuExtension);
  const block = useExtensionState("sideMenu", {
    selector: (state) => state?.block,
  });

  if (!Components || !block || !activePanel) {
    return null;
  }

  const blockTypeItems = getBlockTypeSelectItems(editor.dictionary).filter(
    (item) => item.type !== "heading" || Number(item.props?.level ?? 1) <= 4,
  );
  // Callout after Quote, as in the slash menu.
  blockTypeItems.splice(blockTypeItems.findIndex((item) => item.type === "quote") + 1, 0, {
    name: "Callout",
    type: "callout",
    icon: Lightbulb,
  });
  const targetBlocks = resolveBlocksForMenuBlock(editor, block.id);

  // `update` gives null for a block it leaves as it is.
  const updateSelectedBlocks = (update) => {
    editor.focus();
    editor.transact(() => {
      for (const targetBlock of targetBlocks) {
        const blockUpdate = update(targetBlock);
        if (blockUpdate) {
          editor.updateBlock(targetBlock, blockUpdate);
        }
      }
    });
  };

  return (
    <div
      className="notepane-block-menu-subpanel"
      data-panel={activePanel}
      role="menu"
      aria-label={activePanel === "turn-into" ? "Turn into" : "Colors"}
    >
      {activePanel === "turn-into" ? blockTypeItems.map((item) => {
          const Icon = item.icon;
          const isCurrentType = item.type === block.type && Object.entries(item.props || {})
            .every(([key, value]) => block.props[key] === value);
          return (
            <Components.Generic.Menu.Item
              className="bn-menu-item notepane-block-type-menu-item"
              checked={isCurrentType}
              key={`${item.type}-${JSON.stringify(item.props || {})}`}
              onClick={() => {
                updateSelectedBlocks((targetBlock) => getTurnIntoUpdate(editor, targetBlock, item));
                sideMenu.unfreezeMenu();
              }}
            >
              <span className="notepane-block-menu-item-content">
                <Icon className="notepane-block-menu-icon is-block-type" size={16} aria-hidden="true" />
                {item.name}
              </span>
            </Components.Generic.Menu.Item>
          );
        }) : (
          <>
            <EditorColorPickerSections
              recentColors={recentColors}
              state={{
                textColor: block.props.textColor || "default",
                backgroundColor: block.props.backgroundColor || "default",
              }}
              onSelect={({ kind, color }) => {
                updateSelectedBlocks(() => ({
                  props: { [kind === "text" ? "textColor" : "backgroundColor"]: color },
                }));
                onColorUsed?.({ kind, color });
                if (kind === "background" && targetBlocks.some((target) => target.type === "callout")) {
                  rememberCalloutStyle(editor, { backgroundColor: color });
                }
              }}
            />
          </>
        )}
    </div>
  );
}

export function BlockMenuHighlightController() {
  const editor = useBlockNoteEditor();
  const sideMenu = useExtension(SideMenuExtension);
  const blockId = useExtensionState("sideMenu", {
    selector: (state) => state?.block?.id,
  });
  const [openBlockId, setOpenBlockId] = useState(null);

  useLayoutEffect(() => {
    const ownerDocument = editor.domElement?.ownerDocument;
    if (!ownerDocument) {
      return undefined;
    }

    const syncHighlight = () => {
      const openHandle = ownerDocument.querySelector(
        ".bn-side-menu [data-test='dragHandle']",
      )?.closest("button[aria-expanded='true']");
      setOpenBlockId(openHandle && blockId ? String(blockId) : null);
    };

    const observer = new MutationObserver(syncHighlight);
    observer.observe(ownerDocument.body, {
      attributes: true,
      attributeFilter: ["aria-expanded"],
      childList: true,
      subtree: true,
    });
    syncHighlight();

    return () => {
      observer.disconnect();
    };
  }, [blockId, editor]);

  useEffect(() => {
    if (!openBlockId) {
      return undefined;
    }

    const ownerDocument = editor.domElement?.ownerDocument;
    if (!ownerDocument) {
      return undefined;
    }
    const deleteOpenBlock = (event) => {
      if (
        (event.key !== "Delete" && event.key !== "Backspace") ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        (event.target instanceof Element &&
          event.target.closest("input, textarea, select"))
      ) {
        return;
      }

      const blocks = resolveBlocksForMenuBlock(editor, openBlockId);
      if (!blocks.length) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      editor.removeBlocks(blocks);
      sideMenu.unfreezeMenu();
    };
    ownerDocument.addEventListener("keydown", deleteOpenBlock, true);
    return () => {
      ownerDocument.removeEventListener("keydown", deleteOpenBlock, true);
    };
  }, [editor, openBlockId, sideMenu]);

  if (!openBlockId) {
    return null;
  }

  const blockSelector = `.bn-editor .bn-block-outer[data-id="${escapeCssAttribute(
    openBlockId,
  )}"] > .bn-block`;
  return (
    <style data-block-menu-highlight={openBlockId}>
      {`${blockSelector} {
        background-color: color-mix(in srgb, var(--sticky-text-color) 7%, transparent);
        box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--sticky-text-color) 9%, transparent);
        animation: blockMenuSelectionIn 180ms ease-out both;
      }
      @media (prefers-reduced-motion: reduce) {
        ${blockSelector} { animation: none; }
      }`}
    </style>
  );
}

// Turn into keeps a block's text, so it is offered only for a block with text: inline content,
// or the plain text of a code block. A table, image or divider has none to keep.
function canTurnIntoText(editor, block) {
  const content = editor.schema.blockSchema[block.type]?.content;
  return content === "inline" || content === "plain";
}

// Inline content carries over by itself. A code block's text is given as text, so its lines
// become line breaks in the one block, as in Notion; otherwise the new type would drop it. A
// block without text in a block set is left as it is.
function getTurnIntoUpdate(editor, block, item) {
  if (!canTurnIntoText(editor, block)) {
    return null;
  }
  const update = { type: item.type, props: item.props };
  // A new callout starts in the remembered style; a callout keeps its own.
  if (item.type === "callout") {
    if (block.type === "callout") {
      return null;
    }
    update.props = getNewCalloutProps(editor);
  }
  if (editor.schema.blockSchema[block.type].content === "plain") {
    update.content = getCodeBlockText(block);
  }
  return update;
}

function escapeCssAttribute(value) {
  return String(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}
