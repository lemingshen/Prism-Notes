import { onI18nChange, t } from "../shared/i18n";
import {
  EMPTY_FORMAT_STATE,
  type EditorFormatState,
  type HeadingLevel,
  type MarkdownFormatAction,
} from "./markdown/formatCommands";

const SVG_NS = "http://www.w3.org/2000/svg";
const COLLAPSED_STORAGE_KEY = "prism-notes-format-bar-collapsed";

export interface FormatToolbarCallbacks {
  onAction: (action: MarkdownFormatAction) => void;
  onInsertTable: (rows: number, cols: number) => void;
  onOpenTemplatePicker?: () => void;
  onOpenFindReplace?: (withReplace: boolean) => void;
  onPopoverOpenChange?: (open: boolean) => void;
}

type OpenPopoverKind = "heading" | "table" | "hints" | null;

function createSvg(
  doc: Document,
  paths: readonly {
    tag: "path" | "line" | "rect" | "circle" | "polyline";
    attrs: Record<string, string>;
  }[],
  size = 13,
): SVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.45");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const item of paths) {
    const el = doc.createElementNS(SVG_NS, item.tag);
    for (const [k, v] of Object.entries(item.attrs)) {
      el.setAttribute(k, v);
    }
    svg.appendChild(el);
  }
  return svg;
}

function createIconForKind(
  doc: Document,
  kind: string,
): HTMLElement | SVGElement {
  switch (kind) {
    case "undo":
      return createSvg(doc, [
        { tag: "path", attrs: { d: "M4.5 6.5H10a3.2 3.2 0 1 1 0 6.4H7.2" } },
        { tag: "polyline", attrs: { points: "6.6 4.1 4.1 6.5 6.6 8.9" } },
      ]);
    case "redo":
      return createSvg(doc, [
        { tag: "path", attrs: { d: "M11.5 6.5H6a3.2 3.2 0 1 0 0 6.4h2.8" } },
        { tag: "polyline", attrs: { points: "9.4 4.1 11.9 6.5 9.4 8.9" } },
      ]);
    case "bold": {
      const span = doc.createElement("span");
      span.className = "prism-fmt-glyph is-bold";
      span.textContent = "B";
      return span;
    }
    case "italic": {
      const span = doc.createElement("span");
      span.className = "prism-fmt-glyph is-italic";
      span.textContent = "I";
      return span;
    }
    case "strikethrough": {
      const span = doc.createElement("span");
      span.className = "prism-fmt-glyph is-strike";
      span.textContent = "S";
      return span;
    }
    case "inlineCode":
      return createSvg(doc, [
        { tag: "polyline", attrs: { points: "5.5 4.8 2.4 8 5.5 11.2" } },
        { tag: "polyline", attrs: { points: "10.5 4.8 13.6 8 10.5 11.2" } },
        { tag: "line", attrs: { x1: "9.1", y1: "3.5", x2: "6.9", y2: "12.5" } },
      ]);
    case "highlight":
      return createSvg(doc, [
        {
          tag: "path",
          attrs: { d: "m9.8 2.8 3.4 3.4-5.9 5.9H3.9V8.7l5.9-5.9Z" },
        },
        {
          tag: "line",
          attrs: { x1: "2.8", y1: "13.8", x2: "13.2", y2: "13.8" },
        },
      ]);
    case "link":
      return createSvg(doc, [
        {
          tag: "path",
          attrs: {
            d: "M6.7 9.3a2.8 2.8 0 0 0 4 0l2.1-2.1a2.8 2.8 0 0 0-4-4L7.6 4.4",
          },
        },
        {
          tag: "path",
          attrs: {
            d: "M9.3 6.7a2.8 2.8 0 0 0-4 0L3.2 8.8a2.8 2.8 0 1 0 4 4l1.2-1.2",
          },
        },
      ]);
    case "bulletList":
      return createSvg(doc, [
        {
          tag: "circle",
          attrs: {
            cx: "3.1",
            cy: "4.2",
            r: "0.9",
            fill: "currentColor",
            stroke: "none",
          },
        },
        {
          tag: "circle",
          attrs: {
            cx: "3.1",
            cy: "8",
            r: "0.9",
            fill: "currentColor",
            stroke: "none",
          },
        },
        {
          tag: "circle",
          attrs: {
            cx: "3.1",
            cy: "11.8",
            r: "0.9",
            fill: "currentColor",
            stroke: "none",
          },
        },
        { tag: "line", attrs: { x1: "6", y1: "4.2", x2: "13.5", y2: "4.2" } },
        { tag: "line", attrs: { x1: "6", y1: "8", x2: "13.5", y2: "8" } },
        { tag: "line", attrs: { x1: "6", y1: "11.8", x2: "13.5", y2: "11.8" } },
      ]);
    case "orderedList":
      return createSvg(doc, [
        {
          tag: "path",
          attrs: { d: "M2.6 3.7h1.1v2.6M2.4 6.3h1.6", "stroke-width": "1.2" },
        },
        {
          tag: "path",
          attrs: {
            d: "M2.3 10.1c.2-.5.8-.7 1.3-.4.5.3.4 1-.2 1.4l-1.1.9h1.8",
            "stroke-width": "1.2",
          },
        },
        { tag: "line", attrs: { x1: "6.4", y1: "4.6", x2: "13.5", y2: "4.6" } },
        { tag: "line", attrs: { x1: "6.4", y1: "8.2", x2: "13.5", y2: "8.2" } },
        {
          tag: "line",
          attrs: { x1: "6.4", y1: "11.8", x2: "13.5", y2: "11.8" },
        },
      ]);
    case "taskList":
      return createSvg(doc, [
        {
          tag: "rect",
          attrs: { x: "2.2", y: "3", width: "4.2", height: "4.2", rx: "1" },
        },
        {
          tag: "polyline",
          attrs: { points: "3.2 5.1 4.1 6 5.5 4.2", "stroke-width": "1.25" },
        },
        {
          tag: "rect",
          attrs: { x: "2.2", y: "9.2", width: "4.2", height: "4.2", rx: "1" },
        },
        { tag: "line", attrs: { x1: "8.2", y1: "5.1", x2: "13.8", y2: "5.1" } },
        {
          tag: "line",
          attrs: { x1: "8.2", y1: "11.3", x2: "13.8", y2: "11.3" },
        },
      ]);
    case "blockquote":
      return createSvg(doc, [
        {
          tag: "line",
          attrs: {
            x1: "3.1",
            y1: "3.4",
            x2: "3.1",
            y2: "12.6",
            "stroke-width": "2.1",
          },
        },
        { tag: "line", attrs: { x1: "6.4", y1: "4.8", x2: "13.4", y2: "4.8" } },
        { tag: "line", attrs: { x1: "6.4", y1: "8", x2: "12.2", y2: "8" } },
        {
          tag: "line",
          attrs: { x1: "6.4", y1: "11.2", x2: "10.6", y2: "11.2" },
        },
      ]);
    case "codeBlock":
      return createSvg(doc, [
        {
          tag: "rect",
          attrs: { x: "2", y: "2.5", width: "12", height: "11", rx: "2" },
        },
        { tag: "polyline", attrs: { points: "6.1 6.2 4.3 8 6.1 9.8" } },
        { tag: "polyline", attrs: { points: "9.9 6.2 11.7 8 9.9 9.8" } },
      ]);
    case "smartMath": {
      const span = doc.createElement("span");
      span.className = "prism-fmt-glyph is-math";
      span.textContent = "∑";
      return span;
    }
    case "table":
      return createSvg(doc, [
        {
          tag: "rect",
          attrs: { x: "2", y: "2.6", width: "12", height: "10.8", rx: "1.6" },
        },
        { tag: "line", attrs: { x1: "2.4", y1: "6.2", x2: "13.6", y2: "6.2" } },
        { tag: "line", attrs: { x1: "2.4", y1: "9.8", x2: "13.6", y2: "9.8" } },
        { tag: "line", attrs: { x1: "6.2", y1: "2.8", x2: "6.2", y2: "13.2" } },
        { tag: "line", attrs: { x1: "10", y1: "2.8", x2: "10", y2: "13.2" } },
      ]);
    case "mermaid":
      return createSvg(doc, [
        {
          tag: "rect",
          attrs: { x: "2", y: "2.4", width: "4.4", height: "3.4", rx: "0.9" },
        },
        {
          tag: "rect",
          attrs: { x: "9.6", y: "2.4", width: "4.4", height: "3.4", rx: "0.9" },
        },
        {
          tag: "rect",
          attrs: {
            x: "5.8",
            y: "10.2",
            width: "4.4",
            height: "3.4",
            rx: "0.9",
          },
        },
        {
          tag: "path",
          attrs: {
            d: "M4.2 5.8v1.6c0 .5.4.9.9.9h5.8c.5 0 .9-.4.9-.9V5.8M8 8.3v1.9",
          },
        },
      ]);
    case "image":
      return createSvg(doc, [
        {
          tag: "rect",
          attrs: { x: "2", y: "2.6", width: "12", height: "10.8", rx: "1.8" },
        },
        {
          tag: "circle",
          attrs: {
            cx: "5.4",
            cy: "6",
            r: "1.1",
            fill: "currentColor",
            stroke: "none",
          },
        },
        {
          tag: "path",
          attrs: { d: "m2.6 11.8 3.2-3.2 2.4 2.3 2-1.9 3.2 2.8" },
        },
      ]);
    case "details":
      return createSvg(doc, [
        {
          tag: "rect",
          attrs: { x: "2", y: "2.6", width: "12", height: "10.8", rx: "1.8" },
        },
        { tag: "polyline", attrs: { points: "5.2 6.5 8 9.3 10.8 6.5" } },
      ]);
    case "hr":
      return createSvg(doc, [
        {
          tag: "line",
          attrs: {
            x1: "2.2",
            y1: "8",
            x2: "13.8",
            y2: "8",
            "stroke-width": "1.8",
          },
        },
        {
          tag: "line",
          attrs: {
            x1: "4.5",
            y1: "4.4",
            x2: "11.5",
            y2: "4.4",
            "stroke-opacity": "0.4",
          },
        },
        {
          tag: "line",
          attrs: {
            x1: "4.5",
            y1: "11.6",
            x2: "11.5",
            y2: "11.6",
            "stroke-opacity": "0.4",
          },
        },
      ]);
    case "find":
      return createSvg(doc, [
        { tag: "circle", attrs: { cx: "7", cy: "7", r: "4.6" } },
        {
          tag: "line",
          attrs: { x1: "10.6", y1: "10.6", x2: "13.8", y2: "13.8" },
        },
      ]);
    case "hints":
      return createSvg(doc, [
        { tag: "circle", attrs: { cx: "8", cy: "8", r: "6" } },
        {
          tag: "path",
          attrs: { d: "M6.4 6.2a1.7 1.7 0 0 1 3.3.6c0 1.1-1.7 1.4-1.7 2.4" },
        },
        {
          tag: "circle",
          attrs: {
            cx: "8",
            cy: "11.3",
            r: "0.65",
            fill: "currentColor",
            stroke: "none",
          },
        },
      ]);
    case "collapse":
      return createSvg(doc, [
        { tag: "polyline", attrs: { points: "4.4 9.8 8 6.2 11.6 9.8" } },
      ]);
    default:
      return createSvg(doc, []);
  }
}

interface HintEntry {
  labelKey: string;
  labelFallback: string;
  syntax: string;
  syntaxKey?: string;
  shortcut?: string;
  action?:
    | MarkdownFormatAction
    | "table3x3"
    | "templatePicker"
    | "find"
    | "findReplace";
}

const HINT_SECTIONS: readonly {
  titleKey: string;
  titleFallback: string;
  items: readonly HintEntry[];
}[] = [
  {
    titleKey: "mdnote-hints-sec-inline",
    titleFallback: "Text & Inline",
    items: [
      {
        labelKey: "mdnote-fmt-bold",
        labelFallback: "Bold",
        syntax: "**bold**",
        shortcut: "⌘B",
        action: "bold",
      },
      {
        labelKey: "mdnote-fmt-italic",
        labelFallback: "Italic",
        syntax: "*italic*",
        shortcut: "⌘I",
        action: "italic",
      },
      {
        labelKey: "mdnote-fmt-strikethrough",
        labelFallback: "Strikethrough",
        syntax: "~~strike~~",
        shortcut: "⇧⌘X",
        action: "strikethrough",
      },
      {
        labelKey: "mdnote-fmt-inline-code",
        labelFallback: "Inline Code",
        syntax: "`code`",
        shortcut: "⌘E",
        action: "inlineCode",
      },
      {
        labelKey: "mdnote-fmt-highlight",
        labelFallback: "Highlight",
        syntax: "<mark>text</mark>",
        action: "highlight",
      },
      {
        labelKey: "mdnote-fmt-link",
        labelFallback: "Link",
        syntax: "[label](url)",
        shortcut: "⌘K",
        action: "link",
      },
    ],
  },
  {
    titleKey: "mdnote-hints-sec-structure",
    titleFallback: "Headings & Structure",
    items: [
      {
        labelKey: "mdnote-hints-heading-1-6",
        labelFallback: "Heading 1–6",
        syntax: "# … ######",
        shortcut: "⌘1–6",
        action: "h2",
      },
      {
        labelKey: "mdnote-fmt-bullet-list",
        labelFallback: "Bullet List",
        syntax: "- item",
        action: "bulletList",
      },
      {
        labelKey: "mdnote-fmt-ordered-list",
        labelFallback: "Numbered List",
        syntax: "1. item",
        action: "orderedList",
      },
      {
        labelKey: "mdnote-fmt-task-list",
        labelFallback: "Task Checklist",
        syntax: "- [ ] task",
        action: "taskList",
      },
      {
        labelKey: "mdnote-fmt-blockquote",
        labelFallback: "Blockquote",
        syntax: "> quote",
        action: "blockquote",
      },
      {
        labelKey: "mdnote-fmt-details",
        labelFallback: "Collapsible",
        syntax: "<details>",
        action: "details",
      },
      {
        labelKey: "mdnote-fmt-hr",
        labelFallback: "Divider",
        syntax: "---",
        action: "hr",
      },
    ],
  },
  {
    titleKey: "mdnote-hints-sec-rich",
    titleFallback: "Academic & Rich Blocks",
    items: [
      {
        labelKey: "mdnote-hints-inline-math",
        labelFallback: "Inline Math",
        syntax: "$E=mc^2$",
        shortcut: "⇧⌘M",
        action: "inlineMath",
      },
      {
        labelKey: "mdnote-hints-display-math",
        labelFallback: "Display Math",
        syntax: "$$ … $$",
        action: "mathBlock",
      },
      {
        labelKey: "mdnote-fmt-code-block",
        labelFallback: "Code Block",
        syntax: "```lang",
        action: "codeBlock",
      },
      {
        labelKey: "mdnote-fmt-table",
        labelFallback: "Table",
        syntax: "| Col | Col |",
        action: "table3x3",
      },
      {
        labelKey: "mdnote-fmt-mermaid",
        labelFallback: "Mermaid Diagram",
        syntax: "```mermaid",
        action: "mermaid",
      },
      {
        labelKey: "mdnote-hints-toc",
        labelFallback: "Table of Contents",
        syntax: "[TOC]",
        action: "toc",
      },
      {
        labelKey: "mdnote-hints-local-image",
        labelFallback: "Local Image",
        syntax: "Paste / Drop",
        syntaxKey: "mdnote-hints-paste-drop",
        action: "image",
      },
    ],
  },
  {
    titleKey: "mdnote-hints-sec-shortcuts",
    titleFallback: "Quick Shortcuts",
    items: [
      {
        labelKey: "mdnote-hints-find",
        labelFallback: "Find in Note",
        syntax: "Regex / Case",
        shortcut: "⌘F",
        action: "find",
      },
      {
        labelKey: "mdnote-hints-replace",
        labelFallback: "Find & Replace",
        syntax: "Replace / All",
        shortcut: "⌘H",
        action: "findReplace",
      },
      {
        labelKey: "mdnote-hints-insert-template",
        labelFallback: "Insert Template",
        syntax: "/template",
        action: "templatePicker",
      },
      {
        labelKey: "mdnote-hints-switch-mode",
        labelFallback: "Switch View Mode",
        syntax: "Live / Split / Source",
        shortcut: "⌘/",
      },
      {
        labelKey: "mdnote-hints-move-block",
        labelFallback: "Move Block Up/Down",
        syntax: "Reorder block",
        syntaxKey: "mdnote-hints-move-block-sub",
        shortcut: "Alt+↑↓",
      },
      {
        labelKey: "mdnote-hints-dup-block",
        labelFallback: "Duplicate Block",
        syntax: "Clone active block",
        syntaxKey: "mdnote-hints-dup-block-sub",
        shortcut: "⇧⌘D",
      },
      {
        labelKey: "mdnote-hints-edit-source",
        labelFallback: "Edit / Finish Source",
        syntax: "Raw Markdown",
        syntaxKey: "mdnote-hints-edit-source-sub",
        shortcut: "F2 · Esc",
      },
    ],
  },
];

const HEADING_OPTIONS: readonly {
  level: HeadingLevel;
  action: MarkdownFormatAction;
  label: string;
  syntax: string;
  className: string;
}[] = [
  {
    level: 1,
    action: "h1",
    label: "Heading 1",
    syntax: "#",
    className: "is-h1",
  },
  {
    level: 2,
    action: "h2",
    label: "Heading 2",
    syntax: "##",
    className: "is-h2",
  },
  {
    level: 3,
    action: "h3",
    label: "Heading 3",
    syntax: "###",
    className: "is-h3",
  },
  {
    level: 4,
    action: "h4",
    label: "Heading 4",
    syntax: "####",
    className: "is-h4",
  },
  {
    level: 5,
    action: "h5",
    label: "Heading 5",
    syntax: "#####",
    className: "is-h5",
  },
  {
    level: 6,
    action: "h6",
    label: "Heading 6",
    syntax: "######",
    className: "is-h6",
  },
  {
    level: 0,
    action: "paragraph",
    label: "Body Text",
    syntax: "Text",
    className: "is-body",
  },
];

function readPersistedCollapsed(): boolean {
  try {
    return window.localStorage?.getItem(COLLAPSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writePersistedCollapsed(collapsed: boolean): void {
  try {
    if (collapsed) {
      window.localStorage?.setItem(COLLAPSED_STORAGE_KEY, "1");
    } else {
      window.localStorage?.removeItem(COLLAPSED_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota or sandbox errors
  }
}

/**
 * Compact, theme-native Markdown Formatting Ribbon + Interactive Syntax Hints
 * Popover designed for Zotero's embedded note pane and standalone note windows.
 */
export class FormatToolbarController {
  private doc: Document;
  private barEl: HTMLElement;
  private toggleBtnEl: HTMLButtonElement | null;
  private callbacks: FormatToolbarCallbacks;

  private actionButtons = new Map<MarkdownFormatAction, HTMLButtonElement>();
  private headingBtnEl: HTMLButtonElement | null = null;
  private headingLabelEl: HTMLSpanElement | null = null;
  private tableBtnEl: HTMLButtonElement | null = null;
  private findBtnEl: HTMLButtonElement | null = null;
  private hintsBtnEl: HTMLButtonElement | null = null;
  private scrollAreaEl: HTMLDivElement | null = null;
  private scrollResizeObserver: ResizeObserver | null = null;

  private popoverEl: HTMLDivElement | null = null;
  private openPopover: OpenPopoverKind = null;
  private readOnly = false;
  private findOpen = false;
  private collapsed = false;
  private formatState: EditorFormatState = EMPTY_FORMAT_STATE;
  private unsubscribeI18n: (() => void) | null = null;

  constructor(
    doc: Document,
    barEl: HTMLElement,
    callbacks: FormatToolbarCallbacks,
    toggleBtnEl?: HTMLButtonElement | null,
  ) {
    this.doc = doc;
    this.barEl = barEl;
    this.callbacks = callbacks;
    this.toggleBtnEl = toggleBtnEl ?? null;
    this.collapsed = readPersistedCollapsed();

    this.buildBarDom();
    this.applyCollapsedState(false);

    if (this.toggleBtnEl) {
      this.toggleBtnEl.addEventListener("click", this.handleExternalToggle);
    }

    this.unsubscribeI18n = onI18nChange(() => {
      this.closePopover();
      this.actionButtons.clear();
      this.buildBarDom();
      this.applyCollapsedState(false);
    });
  }

  isPopoverOpen(): boolean {
    return this.openPopover !== null;
  }

  setFindOpen(open: boolean): void {
    this.findOpen = open;
    if (this.findBtnEl) {
      this.findBtnEl.classList.toggle("is-active", open);
      this.findBtnEl.setAttribute("aria-pressed", open ? "true" : "false");
    }
  }

  setReadOnly(readOnly: boolean): void {
    this.readOnly = readOnly;
    this.syncButtonStates();
    if (
      readOnly &&
      (this.openPopover === "heading" || this.openPopover === "table")
    ) {
      this.closePopover();
    }
  }

  updateFormatState(state: EditorFormatState): void {
    this.formatState = state;
    this.syncButtonStates();
  }

  setCollapsed(collapsed: boolean): void {
    this.collapsed = collapsed;
    this.applyCollapsedState(true);
  }

  closePopover(): void {
    if (!this.popoverEl) {
      return;
    }
    this.doc.removeEventListener(
      "mousedown",
      this.handleOutsideMouseDown,
      true,
    );
    this.doc.removeEventListener("keydown", this.handlePopoverKeyDown, true);
    window.removeEventListener("resize", this.handleWindowResize);
    this.popoverEl.remove();
    this.popoverEl = null;
    this.openPopover = null;
    this.headingBtnEl?.setAttribute("aria-expanded", "false");
    this.tableBtnEl?.setAttribute("aria-expanded", "false");
    this.hintsBtnEl?.setAttribute("aria-expanded", "false");
    this.callbacks.onPopoverOpenChange?.(false);
  }

  destroy(): void {
    this.unsubscribeI18n?.();
    this.unsubscribeI18n = null;
    this.closePopover();
    if (this.toggleBtnEl) {
      this.toggleBtnEl.removeEventListener("click", this.handleExternalToggle);
    }
    this.detachScrollOverflowObservers();
    this.barEl.textContent = "";
    this.actionButtons.clear();
  }

  private detachScrollOverflowObservers(): void {
    if (this.scrollResizeObserver) {
      this.scrollResizeObserver.disconnect();
      this.scrollResizeObserver = null;
    }
    if (this.scrollAreaEl) {
      this.scrollAreaEl.removeEventListener("scroll", this.syncScrollFade);
      this.scrollAreaEl.removeEventListener(
        "wheel",
        this.handleFormatScrollWheel,
      );
      this.scrollAreaEl = null;
    }
    window.removeEventListener("resize", this.syncScrollFade);
  }

  private syncScrollFade = (): void => {
    const el = this.scrollAreaEl;
    if (!el) {
      return;
    }
    const maxScroll = el.scrollWidth - el.clientWidth;
    if (maxScroll <= 2) {
      el.dataset.scrollFade = "none";
      return;
    }
    const hasLeft = el.scrollLeft > 2;
    const hasRight = el.scrollLeft < maxScroll - 2;
    if (hasLeft && hasRight) {
      el.dataset.scrollFade = "both";
    } else if (hasLeft) {
      el.dataset.scrollFade = "left";
    } else if (hasRight) {
      el.dataset.scrollFade = "right";
    } else {
      el.dataset.scrollFade = "none";
    }
  };

  private handleFormatScrollWheel = (event: WheelEvent): void => {
    const el = this.scrollAreaEl;
    if (!el || el.scrollWidth <= el.clientWidth + 2) {
      return;
    }
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
      event.preventDefault();
      el.scrollLeft += event.deltaY;
    }
  };

  private handleExternalToggle = (): void => {
    this.setCollapsed(!this.collapsed);
  };

  private applyCollapsedState(persist: boolean): void {
    if (this.collapsed) {
      this.closePopover();
    }
    this.barEl.hidden = this.collapsed;
    if (this.toggleBtnEl) {
      this.toggleBtnEl.setAttribute(
        "aria-pressed",
        this.collapsed ? "false" : "true",
      );
      this.toggleBtnEl.title = this.collapsed
        ? t("mdnote-format-bar-show", undefined, "Show Markdown Formatting Bar")
        : t(
            "mdnote-format-bar-hide",
            undefined,
            "Hide Markdown Formatting Bar",
          );
    }
    if (persist) {
      writePersistedCollapsed(this.collapsed);
    }
    if (!this.collapsed) {
      this.syncScrollFade();
    }
  }

  private buildBarDom(): void {
    const doc = this.doc;
    this.barEl.textContent = "";

    const scrollArea = doc.createElement("div");
    scrollArea.className = "prism-format-scroll";

    const addSeparator = (): void => {
      const sep = doc.createElement("span");
      sep.className = "prism-fmt-sep";
      sep.setAttribute("aria-hidden", "true");
      scrollArea.appendChild(sep);
    };

    const addActionBtn = (
      action: MarkdownFormatAction,
      iconKind: string,
      title: string,
      ariaLabel: string,
    ): HTMLButtonElement => {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "prism-fmt-btn";
      btn.dataset.formatAction = action;
      btn.title = title;
      btn.setAttribute("aria-label", ariaLabel);
      btn.appendChild(createIconForKind(doc, iconKind));
      btn.addEventListener("mousedown", (event) => {
        event.preventDefault();
      });
      btn.addEventListener("click", () => {
        if (this.readOnly) {
          return;
        }
        this.closePopover();
        this.callbacks.onAction(action);
      });
      this.actionButtons.set(action, btn);
      scrollArea.appendChild(btn);
      return btn;
    };

    // Group 1: Undo / Redo
    addActionBtn(
      "undo",
      "undo",
      t("mdnote-fmt-undo-title", undefined, "Undo · Cmd/Ctrl+Z"),
      t("mdnote-fmt-undo", undefined, "Undo"),
    );
    addActionBtn(
      "redo",
      "redo",
      t("mdnote-fmt-redo-title", undefined, "Redo · Cmd/Ctrl+Shift+Z"),
      t("mdnote-fmt-redo", undefined, "Redo"),
    );
    addSeparator();

    // Group 2: Heading Dropdown
    const headingBtn = doc.createElement("button");
    headingBtn.type = "button";
    headingBtn.id = "prism-fmt-heading-btn";
    headingBtn.className = "prism-fmt-btn prism-fmt-heading-btn";
    headingBtn.setAttribute("aria-haspopup", "menu");
    headingBtn.setAttribute("aria-expanded", "false");
    headingBtn.title = t(
      "mdnote-fmt-headings-title",
      undefined,
      "Headings (# H1 – ###### H6 · Cmd/Ctrl+1–6)",
    );
    headingBtn.setAttribute(
      "aria-label",
      t("mdnote-fmt-headings", undefined, "Headings"),
    );

    const headingLabel = doc.createElement("span");
    headingLabel.className = "prism-fmt-heading-label";
    headingLabel.textContent = "H";

    const headingCaret = doc.createElement("span");
    headingCaret.className = "prism-fmt-caret";
    headingCaret.setAttribute("aria-hidden", "true");
    headingCaret.textContent = "▾";

    headingBtn.append(headingLabel, headingCaret);
    headingBtn.addEventListener("mousedown", (event) => {
      event.preventDefault();
    });
    headingBtn.addEventListener("click", () => {
      if (this.readOnly) {
        return;
      }
      if (this.openPopover === "heading") {
        this.closePopover();
      } else {
        this.openHeadingPopover(headingBtn);
      }
    });
    this.headingBtnEl = headingBtn;
    this.headingLabelEl = headingLabel;
    scrollArea.appendChild(headingBtn);
    addSeparator();

    // Group 3: Inline Emphasis & Links
    addActionBtn(
      "bold",
      "bold",
      t("mdnote-fmt-bold-title", undefined, "Bold (**text**) · Cmd/Ctrl+B"),
      t("mdnote-fmt-bold", undefined, "Bold"),
    );
    addActionBtn(
      "italic",
      "italic",
      t("mdnote-fmt-italic-title", undefined, "Italic (*text*) · Cmd/Ctrl+I"),
      t("mdnote-fmt-italic", undefined, "Italic"),
    );
    addActionBtn(
      "strikethrough",
      "strikethrough",
      t(
        "mdnote-fmt-strikethrough-title",
        undefined,
        "Strikethrough (~~text~~) · Cmd/Ctrl+Shift+X",
      ),
      t("mdnote-fmt-strikethrough", undefined, "Strikethrough"),
    );
    addActionBtn(
      "inlineCode",
      "inlineCode",
      t(
        "mdnote-fmt-inline-code-title",
        undefined,
        "Inline Code (`code`) · Cmd/Ctrl+E",
      ),
      t("mdnote-fmt-inline-code", undefined, "Inline Code"),
    );
    addActionBtn(
      "highlight",
      "highlight",
      t(
        "mdnote-fmt-highlight-title",
        undefined,
        "Highlight (<mark>text</mark>)",
      ),
      t("mdnote-fmt-highlight", undefined, "Highlight"),
    );
    addActionBtn(
      "link",
      "link",
      t("mdnote-fmt-link-title", undefined, "Link ([text](url)) · Cmd/Ctrl+K"),
      t("mdnote-fmt-link", undefined, "Insert Link"),
    );
    addSeparator();

    // Group 4: Lists & Blockquote
    addActionBtn(
      "bulletList",
      "bulletList",
      t("mdnote-fmt-bullet-list-title", undefined, "Bullet List (- item)"),
      t("mdnote-fmt-bullet-list", undefined, "Bullet List"),
    );
    addActionBtn(
      "orderedList",
      "orderedList",
      t("mdnote-fmt-ordered-list-title", undefined, "Numbered List (1. item)"),
      t("mdnote-fmt-ordered-list", undefined, "Numbered List"),
    );
    addActionBtn(
      "taskList",
      "taskList",
      t("mdnote-fmt-task-list-title", undefined, "Task Checklist (- [ ] item)"),
      t("mdnote-fmt-task-list", undefined, "Task Checklist"),
    );
    addActionBtn(
      "blockquote",
      "blockquote",
      t("mdnote-fmt-blockquote-title", undefined, "Blockquote (> quote)"),
      t("mdnote-fmt-blockquote", undefined, "Blockquote"),
    );
    addSeparator();

    // Group 5: Academic & Rich Blocks
    addActionBtn(
      "codeBlock",
      "codeBlock",
      t("mdnote-fmt-code-block-title", undefined, "Code Block (```lang)"),
      t("mdnote-fmt-code-block", undefined, "Insert Code Block"),
    );
    addActionBtn(
      "smartMath",
      "smartMath",
      t(
        "mdnote-fmt-math-title",
        undefined,
        "Math Formula ($…$ inline or $$…$$ block) · Cmd/Ctrl+Shift+M",
      ),
      t("mdnote-fmt-math", undefined, "Insert Math Formula"),
    );

    const tableBtn = doc.createElement("button");
    tableBtn.type = "button";
    tableBtn.id = "prism-fmt-table-btn";
    tableBtn.className = "prism-fmt-btn";
    tableBtn.setAttribute("aria-haspopup", "dialog");
    tableBtn.setAttribute("aria-expanded", "false");
    tableBtn.title = t(
      "mdnote-fmt-table-title",
      undefined,
      "Insert Table (| Col | Col |)",
    );
    tableBtn.setAttribute(
      "aria-label",
      t("mdnote-fmt-table", undefined, "Insert Table"),
    );
    tableBtn.appendChild(createIconForKind(doc, "table"));
    tableBtn.addEventListener("mousedown", (event) => {
      event.preventDefault();
    });
    tableBtn.addEventListener("click", () => {
      if (this.readOnly) {
        return;
      }
      if (this.openPopover === "table") {
        this.closePopover();
      } else {
        this.openTablePopover(tableBtn);
      }
    });
    this.tableBtnEl = tableBtn;
    scrollArea.appendChild(tableBtn);

    addActionBtn(
      "mermaid",
      "mermaid",
      t("mdnote-fmt-mermaid-title", undefined, "Mermaid Diagram (```mermaid)"),
      t("mdnote-fmt-mermaid", undefined, "Insert Mermaid Diagram"),
    );
    addActionBtn(
      "image",
      "image",
      t(
        "mdnote-fmt-image-title",
        undefined,
        "Embed Local Image (PNG, JPG, WebP, GIF)",
      ),
      t("mdnote-fmt-image", undefined, "Embed Image"),
    );
    addActionBtn(
      "details",
      "details",
      t(
        "mdnote-fmt-details-title",
        undefined,
        "Collapsible Section (<details>)",
      ),
      t("mdnote-fmt-details", undefined, "Insert Collapsible Section"),
    );
    addActionBtn(
      "hr",
      "hr",
      t("mdnote-fmt-hr-title", undefined, "Horizontal Divider (---)"),
      t("mdnote-fmt-hr", undefined, "Insert Divider"),
    );

    // Pinned Right Utility Area: Find & Replace + Markdown Hints (?) + Collapse
    const endCluster = doc.createElement("div");
    endCluster.className = "prism-format-end";

    const findBtn = doc.createElement("button");
    findBtn.type = "button";
    findBtn.id = "prism-fmt-find-btn";
    findBtn.className = this.findOpen
      ? "prism-fmt-btn is-active"
      : "prism-fmt-btn";
    findBtn.setAttribute("aria-pressed", this.findOpen ? "true" : "false");
    findBtn.title = t(
      "mdnote-fmt-find-title",
      undefined,
      "Find & Replace · Cmd/Ctrl+F / Cmd/Ctrl+H",
    );
    findBtn.setAttribute(
      "aria-label",
      t("mdnote-fmt-find", undefined, "Find & Replace"),
    );
    findBtn.appendChild(createIconForKind(doc, "find"));
    findBtn.addEventListener("mousedown", (event) => {
      event.preventDefault();
    });
    findBtn.addEventListener("click", () => {
      this.closePopover();
      this.callbacks.onOpenFindReplace?.(false);
    });
    this.findBtnEl = findBtn;

    const hintsBtn = doc.createElement("button");
    hintsBtn.type = "button";
    hintsBtn.id = "prism-md-hints-btn";
    hintsBtn.className = "prism-fmt-hints-btn";
    hintsBtn.setAttribute("aria-haspopup", "dialog");
    hintsBtn.setAttribute("aria-expanded", "false");
    hintsBtn.title = t(
      "mdnote-fmt-hints-title",
      undefined,
      "Markdown Syntax & Shortcuts Hints",
    );
    hintsBtn.setAttribute(
      "aria-label",
      t("mdnote-fmt-hints-aria", undefined, "Markdown Syntax Hints"),
    );
    hintsBtn.appendChild(createIconForKind(doc, "hints"));
    const hintsLabel = doc.createElement("span");
    hintsLabel.className = "prism-fmt-hints-label";
    hintsLabel.textContent = t("mdnote-fmt-hints", undefined, "Hints");
    hintsBtn.appendChild(hintsLabel);
    hintsBtn.addEventListener("mousedown", (event) => {
      event.preventDefault();
    });
    hintsBtn.addEventListener("click", () => {
      if (this.openPopover === "hints") {
        this.closePopover();
      } else {
        this.openHintsPopover(hintsBtn);
      }
    });
    this.hintsBtnEl = hintsBtn;

    const collapseBtn = doc.createElement("button");
    collapseBtn.type = "button";
    collapseBtn.id = "prism-fmt-collapse-btn";
    collapseBtn.className = "prism-fmt-btn prism-fmt-collapse-btn";
    collapseBtn.title = t(
      "mdnote-fmt-collapse-title",
      undefined,
      "Hide Formatting Bar",
    );
    collapseBtn.setAttribute(
      "aria-label",
      t("mdnote-fmt-collapse-aria", undefined, "Hide Formatting Bar"),
    );
    collapseBtn.appendChild(createIconForKind(doc, "collapse"));
    collapseBtn.addEventListener("mousedown", (event) => {
      event.preventDefault();
    });
    collapseBtn.addEventListener("click", () => {
      this.setCollapsed(true);
    });

    endCluster.append(findBtn, hintsBtn, collapseBtn);
    this.detachScrollOverflowObservers();
    this.barEl.append(scrollArea, endCluster);
    this.scrollAreaEl = scrollArea;
    scrollArea.addEventListener("scroll", this.syncScrollFade, {
      passive: true,
    });
    scrollArea.addEventListener("wheel", this.handleFormatScrollWheel, {
      passive: false,
    });
    window.addEventListener("resize", this.syncScrollFade, { passive: true });
    if (typeof ResizeObserver === "function") {
      this.scrollResizeObserver = new ResizeObserver(() => {
        this.syncScrollFade();
      });
      this.scrollResizeObserver.observe(scrollArea);
    }
    this.syncScrollFade();
    this.syncButtonStates();
  }

  private syncButtonStates(): void {
    const s = this.formatState;

    const setActive = (action: MarkdownFormatAction, active: boolean): void => {
      const btn = this.actionButtons.get(action);
      if (!btn) {
        return;
      }
      btn.classList.toggle("is-active", active && !this.readOnly);
      btn.setAttribute(
        "aria-pressed",
        active && !this.readOnly ? "true" : "false",
      );
    };

    for (const [action, btn] of this.actionButtons.entries()) {
      if (action === "undo") {
        btn.disabled = this.readOnly || !s.canUndo;
      } else if (action === "redo") {
        btn.disabled = this.readOnly || !s.canRedo;
      } else {
        btn.disabled = this.readOnly;
      }
    }

    if (this.headingBtnEl && this.headingLabelEl) {
      this.headingBtnEl.disabled = this.readOnly;
      this.headingLabelEl.textContent =
        s.headingLevel > 0 ? `H${s.headingLevel}` : "H";
      this.headingBtnEl.classList.toggle(
        "is-active",
        s.headingLevel > 0 && !this.readOnly,
      );
    }

    if (this.tableBtnEl) {
      this.tableBtnEl.disabled = this.readOnly;
    }

    setActive("bold", s.bold);
    setActive("italic", s.italic);
    setActive("strikethrough", s.strikethrough);
    setActive("inlineCode", s.inlineCode);
    setActive("highlight", s.highlight);
    setActive("bulletList", s.bulletList);
    setActive("orderedList", s.orderedList);
    setActive("taskList", s.taskList);
    setActive("blockquote", s.blockquote);
  }

  private mountPopover(
    kind: Exclude<OpenPopoverKind, null>,
    anchorBtn: HTMLElement,
    popover: HTMLDivElement,
    alignRight = false,
  ): void {
    this.closePopover();
    this.openPopover = kind;
    this.popoverEl = popover;
    this.doc.body.appendChild(popover);
    this.positionPopover(anchorBtn, popover, alignRight);

    if (kind === "heading") {
      this.headingBtnEl?.setAttribute("aria-expanded", "true");
    } else if (kind === "table") {
      this.tableBtnEl?.setAttribute("aria-expanded", "true");
    } else if (kind === "hints") {
      this.hintsBtnEl?.setAttribute("aria-expanded", "true");
    }

    this.doc.addEventListener("mousedown", this.handleOutsideMouseDown, true);
    this.doc.addEventListener("keydown", this.handlePopoverKeyDown, true);
    window.addEventListener("resize", this.handleWindowResize);
    this.callbacks.onPopoverOpenChange?.(true);
  }

  private positionPopover(
    anchorBtn: HTMLElement,
    popover: HTMLDivElement,
    alignRight: boolean,
  ): void {
    const pad = 8;
    const winW = window.innerWidth || 640;
    const winH = window.innerHeight || 480;
    const anchor = anchorBtn.getBoundingClientRect();
    const measured = popover.getBoundingClientRect();
    const width = Math.min(
      measured.width || 240,
      Math.max(200, winW - pad * 2),
    );
    const height = measured.height || 260;

    let left = alignRight ? anchor.right - width : anchor.left;
    if (left + width + pad > winW) {
      left = winW - width - pad;
    }
    if (left < pad) {
      left = pad;
    }

    let top = anchor.bottom + 5;
    if (top + height + pad > winH && anchor.top - height - 5 >= pad) {
      top = anchor.top - height - 5;
    } else if (top + height + pad > winH) {
      top = Math.max(pad, winH - height - pad);
    }

    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  }

  private openHeadingPopover(anchorBtn: HTMLButtonElement): void {
    const doc = this.doc;
    const popover = doc.createElement("div");
    popover.id = "prism-fmt-heading-popover";
    popover.className = "prism-fmt-popover prism-fmt-heading-menu";
    popover.setAttribute("role", "menu");
    popover.setAttribute("aria-label", "Heading level");

    for (const opt of HEADING_OPTIONS) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className =
        this.formatState.headingLevel === opt.level
          ? "prism-fmt-heading-opt is-active"
          : "prism-fmt-heading-opt";
      btn.setAttribute("role", "menuitem");
      btn.dataset.headingLevel = String(opt.level);

      const label = doc.createElement("span");
      label.className = `prism-fmt-heading-sample ${opt.className}`;
      label.textContent =
        opt.level === 0
          ? t("mdnote-fmt-body-text", undefined, opt.label)
          : t("mdnote-fmt-heading-level", { level: opt.level }, opt.label);

      const syntax = doc.createElement("code");
      syntax.className = "prism-fmt-syntax-pill";
      syntax.textContent = opt.syntax;

      btn.append(label, syntax);
      btn.addEventListener("mousedown", (event) => {
        event.preventDefault();
      });
      btn.addEventListener("click", () => {
        this.closePopover();
        this.callbacks.onAction(opt.action);
      });
      popover.appendChild(btn);
    }

    this.mountPopover("heading", anchorBtn, popover, false);
  }

  private openTablePopover(anchorBtn: HTMLButtonElement): void {
    const doc = this.doc;
    const popover = doc.createElement("div");
    popover.id = "prism-fmt-table-popover";
    popover.className = "prism-fmt-popover prism-fmt-table-picker";
    popover.setAttribute("role", "dialog");
    popover.setAttribute("aria-label", "Insert Markdown Table");

    const maxRows = 6;
    const maxCols = 6;
    let hoverRow = 2;
    let hoverCol = 3;

    const header = doc.createElement("div");
    header.className = "prism-fmt-table-head";

    const title = doc.createElement("span");
    title.className = "prism-fmt-table-title";
    title.textContent = t(
      "mdnote-fmt-table-heading",
      undefined,
      "Insert Table",
    );

    const readout = doc.createElement("span");
    readout.id = "prism-fmt-table-readout";
    readout.className = "prism-fmt-table-readout";
    readout.textContent = "3 × 2";

    header.append(title, readout);

    const grid = doc.createElement("div");
    grid.className = "prism-fmt-table-grid";

    const cells: HTMLButtonElement[] = [];
    const paintSelection = (rows: number, cols: number): void => {
      hoverRow = rows;
      hoverCol = Math.max(2, cols);
      readout.textContent = `${hoverCol} cols × ${hoverRow} ${hoverRow === 1 ? "row" : "rows"}`;
      for (const cell of cells) {
        const r = Number(cell.dataset.row);
        const c = Number(cell.dataset.col);
        cell.classList.toggle("is-selected", r <= hoverRow && c <= hoverCol);
      }
    };

    for (let r = 1; r <= maxRows; r += 1) {
      for (let c = 1; c <= maxCols; c += 1) {
        const cell = doc.createElement("button");
        cell.type = "button";
        cell.className = "prism-fmt-table-cell";
        cell.dataset.row = String(r);
        cell.dataset.col = String(c);
        cell.setAttribute(
          "aria-label",
          `Insert ${Math.max(2, c)} column by ${r} row table`,
        );
        cell.addEventListener("mouseenter", () => {
          paintSelection(r, c);
        });
        cell.addEventListener("focus", () => {
          paintSelection(r, c);
        });
        cell.addEventListener("mousedown", (event) => {
          event.preventDefault();
        });
        cell.addEventListener("click", () => {
          const finalRows = r;
          const finalCols = Math.max(2, c);
          this.closePopover();
          this.callbacks.onInsertTable(finalRows, finalCols);
        });
        cells.push(cell);
        grid.appendChild(cell);
      }
    }

    const foot = doc.createElement("div");
    foot.className = "prism-fmt-table-foot";
    foot.textContent = t(
      "mdnote-fmt-table-foot",
      undefined,
      "Includes header row · Esc to cancel",
    );

    popover.append(header, grid, foot);
    paintSelection(hoverRow, hoverCol);
    this.mountPopover("table", anchorBtn, popover, false);
  }

  private openHintsPopover(anchorBtn: HTMLButtonElement): void {
    const doc = this.doc;
    const popover = doc.createElement("div");
    popover.id = "prism-md-hints-popover";
    popover.className = "prism-fmt-popover prism-md-hints-popover";
    popover.setAttribute("role", "dialog");
    popover.setAttribute("aria-label", "Markdown Syntax Hints");

    const head = doc.createElement("div");
    head.className = "prism-md-hints-head";

    const headCopy = doc.createElement("div");
    const title = doc.createElement("div");
    title.className = "prism-md-hints-title";
    title.textContent = t(
      "mdnote-fmt-hints-header",
      undefined,
      "Markdown Hints & Shortcuts",
    );
    const sub = doc.createElement("div");
    sub.className = "prism-md-hints-sub";
    sub.textContent = this.readOnly
      ? t(
          "mdnote-status-readonly",
          undefined,
          "Quick syntax reference (note is read-only).",
        )
      : t(
          "mdnote-fmt-hints-sub",
          undefined,
          "Click any syntax row to insert or apply at cursor.",
        );
    headCopy.append(title, sub);

    const closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "prism-md-hints-close";
    closeBtn.setAttribute("aria-label", "Close Markdown Hints");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => {
      this.closePopover();
    });

    head.append(headCopy, closeBtn);

    const body = doc.createElement("div");
    body.className = "prism-md-hints-body";

    for (const section of HINT_SECTIONS) {
      const group = doc.createElement("section");
      group.className = "prism-md-hints-section";

      const secTitle = doc.createElement("div");
      secTitle.className = "prism-md-hints-sec-title";
      secTitle.textContent = t(
        section.titleKey,
        undefined,
        section.titleFallback,
      );
      group.appendChild(secTitle);

      const list = doc.createElement("div");
      list.className = "prism-md-hints-list";

      for (const item of section.items) {
        const actionable = Boolean(item.action) && !this.readOnly;
        const row = doc.createElement(actionable ? "button" : "div");
        if (row instanceof HTMLButtonElement) {
          row.type = "button";
          row.dataset.hintAction = String(item.action);
          row.addEventListener("mousedown", (event) => {
            event.preventDefault();
          });
          row.addEventListener("click", () => {
            this.closePopover();
            if (item.action === "table3x3") {
              this.callbacks.onInsertTable(2, 3);
            } else if (item.action === "templatePicker") {
              this.callbacks.onOpenTemplatePicker?.();
            } else if (item.action === "find") {
              this.callbacks.onOpenFindReplace?.(false);
            } else if (item.action === "findReplace") {
              this.callbacks.onOpenFindReplace?.(true);
            } else if (item.action) {
              this.callbacks.onAction(item.action);
            }
          });
        }
        row.className = actionable
          ? "prism-md-hints-row is-clickable"
          : "prism-md-hints-row";

        const labelEl = doc.createElement("span");
        labelEl.className = "prism-md-hints-name";
        labelEl.textContent = t(item.labelKey, undefined, item.labelFallback);

        const right = doc.createElement("span");
        right.className = "prism-md-hints-meta";

        const syntaxEl = doc.createElement("code");
        syntaxEl.className = "prism-fmt-syntax-pill";
        syntaxEl.textContent = item.syntaxKey
          ? t(item.syntaxKey, undefined, item.syntax)
          : item.syntax;
        right.appendChild(syntaxEl);

        if (item.shortcut) {
          const kbd = doc.createElement("kbd");
          kbd.className = "prism-tpl-picker-kbd";
          kbd.textContent = item.shortcut;
          right.appendChild(kbd);
        }

        row.append(labelEl, right);
        list.appendChild(row);
      }

      group.appendChild(list);
      body.appendChild(group);
    }

    popover.append(head, body);
    this.mountPopover("hints", anchorBtn, popover, true);
  }

  private handleOutsideMouseDown = (event: MouseEvent): void => {
    if (!this.popoverEl) {
      return;
    }
    const target = event.target as Node | null;
    if (!target || this.popoverEl.contains(target)) {
      return;
    }
    if (
      this.headingBtnEl?.contains(target) ||
      this.tableBtnEl?.contains(target) ||
      this.hintsBtnEl?.contains(target)
    ) {
      return;
    }
    this.closePopover();
  };

  private handlePopoverKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && this.popoverEl) {
      event.preventDefault();
      event.stopPropagation();
      this.closePopover();
    }
  };

  private handleWindowResize = (): void => {
    if (!this.popoverEl || !this.openPopover) {
      return;
    }
    if (this.openPopover === "heading" && this.headingBtnEl) {
      this.positionPopover(this.headingBtnEl, this.popoverEl, false);
    } else if (this.openPopover === "table" && this.tableBtnEl) {
      this.positionPopover(this.tableBtnEl, this.popoverEl, false);
    } else if (this.openPopover === "hints" && this.hintsBtnEl) {
      this.positionPopover(this.hintsBtnEl, this.popoverEl, true);
    }
  };
}
