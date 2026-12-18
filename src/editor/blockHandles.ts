import type { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { t } from "../shared/i18n";
import { closeBlockEditEffect, openBlockEditEffect } from "./livePreview";
import {
  buildDeleteBlockChange,
  buildDuplicateBlockChange,
  buildInsertBlockBelowChange,
  buildMoveBlockChange,
  buildTurnBlockIntoChange,
  canTurnBlockInto,
  parseMarkdownBlocks,
  type BlockChangeSpec,
  type InsertBlockKind,
  type MarkdownBlock,
  type TurnIntoTarget,
} from "./markdown/blocks";

export interface BlockHandlesOptions {
  onCopyText: (text: string) => Promise<boolean>;
  onPickImageFile?: (afterBlock: MarkdownBlock | null) => void;
  onOverlayChange?: (open: boolean) => void;
}

interface BlockVisualRect {
  block: MarkdownBlock;
  /** Viewport Y coordinates */
  top: number;
  bottom: number;
  /** First line height for crisp handle vertical centering */
  firstLineHeight: number;
}

interface DragSession {
  pointerId: number;
  startX: number;
  startY: number;
  block: MarkdownBlock;
  blocks: MarkdownBlock[];
  isDragging: boolean;
  targetSlot: number;
  autoScrollRaf: number | null;
  lastClientY: number;
}

interface TurnIntoOption {
  target: TurnIntoTarget;
  label: string;
  badge: string;
}

interface InsertPaletteOption {
  kind: InsertBlockKind | "image-upload";
  label: string;
  description: string;
  badge: string;
  category: "Basic" | "Rich & Academic";
  keywords: string;
}

const TURN_INTO_OPTIONS: TurnIntoOption[] = [
  { target: "paragraph", label: "Text", badge: "T" },
  { target: "h1", label: "Heading 1", badge: "H1" },
  { target: "h2", label: "Heading 2", badge: "H2" },
  { target: "h3", label: "Heading 3", badge: "H3" },
  { target: "bullet", label: "Bulleted list", badge: "•" },
  { target: "numbered", label: "Numbered list", badge: "1." },
  { target: "todo", label: "To-do list", badge: "☐" },
  { target: "quote", label: "Quote", badge: "❝" },
  { target: "code", label: "Code block", badge: "</>" },
  { target: "math", label: "Math block", badge: "∑" },
  { target: "details", label: "Toggle block", badge: "▸" },
];

const INSERT_PALETTE_OPTIONS: InsertPaletteOption[] = [
  {
    kind: "paragraph",
    label: "Text",
    description: "Plain paragraph block",
    badge: "T",
    category: "Basic",
    keywords: "text paragraph plain p",
  },
  {
    kind: "h1",
    label: "Heading 1",
    description: "Large section heading",
    badge: "H1",
    category: "Basic",
    keywords: "heading h1 title section",
  },
  {
    kind: "h2",
    label: "Heading 2",
    description: "Medium section heading",
    badge: "H2",
    category: "Basic",
    keywords: "heading h2 subtitle",
  },
  {
    kind: "h3",
    label: "Heading 3",
    description: "Small subsection heading",
    badge: "H3",
    category: "Basic",
    keywords: "heading h3 subheading",
  },
  {
    kind: "bullet",
    label: "Bulleted list",
    description: "Simple unordered list",
    badge: "•",
    category: "Basic",
    keywords: "bullet unordered list ul",
  },
  {
    kind: "numbered",
    label: "Numbered list",
    description: "Ordered list with numbers",
    badge: "1.",
    category: "Basic",
    keywords: "numbered ordered list ol",
  },
  {
    kind: "todo",
    label: "To-do list",
    description: "Track tasks with checkboxes",
    badge: "☐",
    category: "Basic",
    keywords: "todo task checkbox checklist",
  },
  {
    kind: "quote",
    label: "Quote",
    description: "Capture a citation or callout",
    badge: "❝",
    category: "Basic",
    keywords: "quote blockquote callout",
  },
  {
    kind: "hr",
    label: "Divider",
    description: "Visual horizontal separator",
    badge: "—",
    category: "Basic",
    keywords: "divider hr line separator rule",
  },
  {
    kind: "image-upload",
    label: "Image",
    description: "Embed local PNG, JPG, WebP, or GIF",
    badge: "IMG",
    category: "Rich & Academic",
    keywords:
      "image photo picture screenshot upload figure plot png jpg gif webp",
  },
  {
    kind: "code",
    label: "Code block",
    description: "Syntax-highlighted fenced code",
    badge: "</>",
    category: "Rich & Academic",
    keywords: "code snippet fence program",
  },
  {
    kind: "table",
    label: "Table",
    description: "Structured GFM data table",
    badge: "⊞",
    category: "Rich & Academic",
    keywords: "table grid matrix columns rows",
  },
  {
    kind: "math",
    label: "Math equation",
    description: "Display LaTeX block (KaTeX)",
    badge: "∑",
    category: "Rich & Academic",
    keywords: "math latex katex equation formula tex",
  },
  {
    kind: "mermaid",
    label: "Mermaid diagram",
    description: "Flowchart, sequence, or state diagram",
    badge: "◇",
    category: "Rich & Academic",
    keywords: "mermaid diagram flowchart sequence graph",
  },
  {
    kind: "details",
    label: "Toggle list",
    description: "Collapsible <details> section",
    badge: "▸",
    category: "Rich & Academic",
    keywords: "toggle details collapsible fold summary",
  },
  {
    kind: "toc",
    label: "Table of Contents",
    description: "Live auto-updating outline",
    badge: "≡",
    category: "Rich & Academic",
    keywords: "toc outline table of contents",
  },
];

const DRAG_THRESHOLD_PX = 4;
const AUTO_SCROLL_EDGE_PX = 44;

function isMacPlatform(): boolean {
  return (
    typeof navigator !== "undefined" &&
    /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || "")
  );
}

function createSvgElement(
  doc: Document,
  viewBox: string,
  width: number,
  height: number,
  innerPaths: Array<{ tag: string; attrs: Record<string, string> }>,
): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = doc.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", viewBox);
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute("aria-hidden", "true");
  for (const spec of innerPaths) {
    const el = doc.createElementNS(ns, spec.tag);
    for (const [k, v] of Object.entries(spec.attrs)) {
      el.setAttribute(k, v);
    }
    svg.appendChild(el);
  }
  return svg;
}

/**
 * Notion-style block handle overlay, drag-and-drop reorderer, Block Action
 * Menu (`Edit source`, `Turn into`, `Duplicate`, `Copy Markdown`, `Move up/down`,
 * `Delete`), and Add-Block quick-insert palette for CodeMirror 6 Live Render Mode.
 *
 * Lives strictly outside `.cm-content` so CodeMirror's `heightMap`, cursor
 * geometry, and native text selection remain 100% undisturbed.
 */
export class NotionBlockHandlesController {
  private doc: Document;
  private win: Window;
  private paneEl: HTMLElement;
  private view: EditorView;
  private options: BlockHandlesOptions;

  private overlayEl: HTMLDivElement;
  private haloEl: HTMLDivElement;
  private dropLineEl: HTMLDivElement;
  private gutterEl: HTMLDivElement;
  private addBtnEl: HTMLButtonElement;
  private dragBtnEl: HTMLButtonElement;
  private tooltipEl: HTMLDivElement;
  private toastEl: HTMLDivElement;
  private ghostEl: HTMLDivElement | null = null;
  private menuEl: HTMLDivElement | null = null;
  private submenuEl: HTMLDivElement | null = null;
  private insertMenuEl: HTMLDivElement | null = null;

  private cachedDoc: Text | null = null;
  private cachedBlocks: MarkdownBlock[] = [];
  private enabled = true;
  private hoveredBlock: MarkdownBlock | null = null;
  private menuBlock: MarkdownBlock | null = null;
  private openMenuKind: "action" | "insert" | null = null;
  private hoveringGutter = false;
  private dragSession: DragSession | null = null;
  private hoverRafId: number | null = null;
  private pendingMousePos: { x: number; y: number } | null = null;
  private toastTimerId: number | null = null;
  private flashTimerId: number | null = null;
  private lastPointerUpTs = 0;
  private actionMenuFocusIdx = -1;
  private lastOverlayOpen = false;
  private destroyed = false;

  constructor(
    paneEl: HTMLElement,
    view: EditorView,
    options: BlockHandlesOptions,
  ) {
    this.paneEl = paneEl;
    this.view = view;
    this.doc = paneEl.ownerDocument;
    this.win = this.doc.defaultView ?? window;
    this.options = options;

    this.paneEl.classList.add("prism-has-block-handles");

    // Overlay container (pointer-events: none; sits above .cm-scroller)
    this.overlayEl = this.doc.createElement("div");
    this.overlayEl.className = "prism-block-overlay";
    this.overlayEl.setAttribute("aria-hidden", "true");

    // Translucent Notion block highlight halo
    this.haloEl = this.doc.createElement("div");
    this.haloEl.className = "prism-block-halo";
    this.haloEl.hidden = true;

    // Animated drag drop indicator line
    this.dropLineEl = this.doc.createElement("div");
    this.dropLineEl.className = "prism-block-drop-line";
    this.dropLineEl.hidden = true;

    // Left-gutter controls (`+` and `⋮⋮`)
    this.gutterEl = this.doc.createElement("div");
    this.gutterEl.className = "prism-block-gutter";
    this.gutterEl.hidden = true;

    this.addBtnEl = this.doc.createElement("button");
    this.addBtnEl.type = "button";
    this.addBtnEl.className = "prism-block-handle-btn prism-block-add-btn";
    this.addBtnEl.setAttribute("aria-label", "Add block below");
    this.addBtnEl.appendChild(
      createSvgElement(this.doc, "0 0 16 16", 13, 13, [
        {
          tag: "path",
          attrs: {
            d: "M8 3.2v9.6M3.2 8h9.6",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.6",
            "stroke-linecap": "round",
          },
        },
      ]),
    );

    this.dragBtnEl = this.doc.createElement("button");
    this.dragBtnEl.type = "button";
    this.dragBtnEl.className = "prism-block-handle-btn prism-block-drag-btn";
    this.dragBtnEl.setAttribute(
      "aria-label",
      "Drag to move or click to open block menu",
    );
    this.dragBtnEl.appendChild(
      createSvgElement(this.doc, "0 0 16 16", 13, 13, [
        {
          tag: "circle",
          attrs: { cx: "5.5", cy: "3.5", r: "1.2", fill: "currentColor" },
        },
        {
          tag: "circle",
          attrs: { cx: "10.5", cy: "3.5", r: "1.2", fill: "currentColor" },
        },
        {
          tag: "circle",
          attrs: { cx: "5.5", cy: "8", r: "1.2", fill: "currentColor" },
        },
        {
          tag: "circle",
          attrs: { cx: "10.5", cy: "8", r: "1.2", fill: "currentColor" },
        },
        {
          tag: "circle",
          attrs: { cx: "5.5", cy: "12.5", r: "1.2", fill: "currentColor" },
        },
        {
          tag: "circle",
          attrs: { cx: "10.5", cy: "12.5", r: "1.2", fill: "currentColor" },
        },
      ]),
    );

    // Floating Notion-style tooltip right beneath the gutter buttons
    this.tooltipEl = this.doc.createElement("div");
    this.tooltipEl.className = "prism-block-tooltip";
    this.tooltipEl.hidden = true;

    // Micro-toast for "Copied Markdown" feedback
    this.toastEl = this.doc.createElement("div");
    this.toastEl.className = "prism-block-toast";
    this.toastEl.hidden = true;

    this.gutterEl.append(this.addBtnEl, this.dragBtnEl);
    this.overlayEl.append(
      this.haloEl,
      this.dropLineEl,
      this.gutterEl,
      this.tooltipEl,
      this.toastEl,
    );
    this.paneEl.appendChild(this.overlayEl);

    this.bindEvents();
  }

  private bindEvents(): void {
    this.paneEl.addEventListener("mousemove", this.handlePaneMouseMove);
    this.paneEl.addEventListener("mouseleave", this.handlePaneMouseLeave);
    this.view.scrollDOM.addEventListener("scroll", this.handleScroll, {
      passive: true,
    });

    this.gutterEl.addEventListener("mouseenter", this.handleGutterMouseEnter);
    this.gutterEl.addEventListener("mouseleave", this.handleGutterMouseLeave);

    this.addBtnEl.addEventListener("mouseenter", this.handleAddBtnEnter);
    this.addBtnEl.addEventListener("mouseleave", this.handleHandleBtnLeave);
    this.addBtnEl.addEventListener("mousedown", this.stopMouseDown);
    this.addBtnEl.addEventListener("click", this.handleAddBtnClick);

    this.dragBtnEl.addEventListener("mouseenter", this.handleDragBtnEnter);
    this.dragBtnEl.addEventListener("mouseleave", this.handleHandleBtnLeave);
    this.dragBtnEl.addEventListener("pointerdown", this.handleDragPointerDown);
    this.dragBtnEl.addEventListener("click", this.handleDragBtnClick);

    this.doc.addEventListener("mousedown", this.handleDocumentMouseDown, true);
    this.doc.addEventListener("keydown", this.handleDocumentKeyDown, true);
    this.win.addEventListener("resize", this.handleWindowResize);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.paneEl.classList.toggle("prism-has-block-handles", enabled);
    if (!enabled) {
      this.closeMenus();
      this.cancelDrag();
      this.hideGutter();
    }
  }

  isMenuOpen(): boolean {
    return this.openMenuKind !== null;
  }

  isDraggingBlock(): boolean {
    return Boolean(this.dragSession?.isDragging);
  }

  hasOpenOverlay(): boolean {
    return Boolean(
      this.openMenuKind ||
      this.menuEl ||
      this.submenuEl ||
      this.insertMenuEl ||
      this.dragSession?.isDragging,
    );
  }

  private emitOverlayChange(): void {
    const nextOpen = this.hasOpenOverlay();
    if (nextOpen === this.lastOverlayOpen) {
      return;
    }
    this.lastOverlayOpen = nextOpen;
    this.options.onOverlayChange?.(nextOpen);
  }

  /**
   * Called by the adapter on user typing or document resets so hover handles
   * gently step out of the way while writing (just like Notion).
   */
  notifyDocumentChanged(fromUserTyping = false): void {
    this.cachedDoc = null;
    if (this.dragSession?.isDragging) {
      return;
    }
    if (fromUserTyping && !this.openMenuKind) {
      this.hideGutter();
    } else if (this.openMenuKind) {
      this.closeMenus();
    }
  }

  /**
   * Opens the Block Action Menu for the block currently containing the caret
   * (useful for keyboard shortcuts and accessibility).
   */
  openMenuForActiveBlock(): boolean {
    if (!this.isInteractive()) {
      return false;
    }
    const blocks = this.getBlocks();
    const caret = this.view.state.selection.main.head;
    const caretLine = this.view.state.doc.lineAt(caret).number;
    const target =
      blocks.find((b) => caretLine >= b.startLine && caretLine <= b.endLine) ??
      blocks[0];
    if (!target) {
      return false;
    }
    this.hoveredBlock = target;
    this.positionGutterForBlock(target, true);
    this.openActionMenu(target);
    return true;
  }

  /**
   * Moves the block at the current caret up (`-1`) or down (`+1`) via keyboard
   * shortcut (`Alt + ArrowUp` / `Alt + ArrowDown`).
   */
  moveActiveBlock(delta: -1 | 1): boolean {
    if (this.view.state.readOnly) {
      return false;
    }
    const blocks = this.getBlocks();
    if (blocks.length < 2) {
      return false;
    }
    const caret = this.view.state.selection.main.head;
    const caretLine = this.view.state.doc.lineAt(caret).number;
    const idx = blocks.findIndex(
      (b) => caretLine >= b.startLine && caretLine <= b.endLine,
    );
    if (idx === -1) {
      return false;
    }
    const targetSlot = delta < 0 ? idx - 1 : idx + 2;
    const change = buildMoveBlockChange(
      this.view.state.doc,
      blocks,
      idx,
      targetSlot,
    );
    if (!change) {
      return false;
    }
    this.applyChange(change, true);
    return true;
  }

  /**
   * Duplicates the block at the current caret (`Mod + Shift + D`).
   */
  duplicateActiveBlock(): boolean {
    if (this.view.state.readOnly) {
      return false;
    }
    const blocks = this.getBlocks();
    const caret = this.view.state.selection.main.head;
    const caretLine = this.view.state.doc.lineAt(caret).number;
    const block = blocks.find(
      (b) => caretLine >= b.startLine && caretLine <= b.endLine,
    );
    if (!block) {
      return false;
    }
    const change = buildDuplicateBlockChange(this.view.state.doc, block);
    this.applyChange(change, true);
    return true;
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.cancelDrag();
    this.closeMenus();

    if (this.hoverRafId !== null) {
      this.win.cancelAnimationFrame(this.hoverRafId);
      this.hoverRafId = null;
    }
    if (this.toastTimerId !== null) {
      this.win.clearTimeout(this.toastTimerId);
      this.toastTimerId = null;
    }
    if (this.flashTimerId !== null) {
      this.win.clearTimeout(this.flashTimerId);
      this.flashTimerId = null;
    }

    this.paneEl.removeEventListener("mousemove", this.handlePaneMouseMove);
    this.paneEl.removeEventListener("mouseleave", this.handlePaneMouseLeave);
    this.view.scrollDOM.removeEventListener("scroll", this.handleScroll);
    this.gutterEl.removeEventListener(
      "mouseenter",
      this.handleGutterMouseEnter,
    );
    this.gutterEl.removeEventListener(
      "mouseleave",
      this.handleGutterMouseLeave,
    );
    this.addBtnEl.removeEventListener("mouseenter", this.handleAddBtnEnter);
    this.addBtnEl.removeEventListener("mouseleave", this.handleHandleBtnLeave);
    this.addBtnEl.removeEventListener("mousedown", this.stopMouseDown);
    this.addBtnEl.removeEventListener("click", this.handleAddBtnClick);
    this.dragBtnEl.removeEventListener("mouseenter", this.handleDragBtnEnter);
    this.dragBtnEl.removeEventListener("mouseleave", this.handleHandleBtnLeave);
    this.dragBtnEl.removeEventListener(
      "pointerdown",
      this.handleDragPointerDown,
    );
    this.dragBtnEl.removeEventListener("click", this.handleDragBtnClick);
    this.doc.removeEventListener(
      "mousedown",
      this.handleDocumentMouseDown,
      true,
    );
    this.doc.removeEventListener("keydown", this.handleDocumentKeyDown, true);
    this.win.removeEventListener("resize", this.handleWindowResize);

    this.paneEl.classList.remove(
      "prism-has-block-handles",
      "is-dragging-block",
    );
    this.overlayEl.remove();
  }

  private isInteractive(): boolean {
    return !this.destroyed && this.enabled && !this.view.state.readOnly;
  }

  private getBlocks(): MarkdownBlock[] {
    const doc = this.view.state.doc;
    if (this.cachedDoc !== doc) {
      this.cachedDoc = doc;
      this.cachedBlocks = parseMarkdownBlocks(doc);
    }
    return this.cachedBlocks;
  }

  private measureBlockRect(block: MarkdownBlock): BlockVisualRect | null {
    try {
      const startLb = this.view.lineBlockAt(block.from);
      const endLb =
        block.endLine === block.startLine
          ? startLb
          : this.view.lineBlockAt(block.to);
      const docTop = this.view.documentTop;
      const top = docTop + startLb.top;
      const bottom = docTop + endLb.bottom;
      return {
        block,
        top,
        bottom: Math.max(bottom, top + 20),
        firstLineHeight: Math.max(startLb.height, 20),
      };
    } catch {
      return null;
    }
  }

  private findBlockAtClientY(clientY: number): BlockVisualRect | null {
    const blocks = this.getBlocks();
    let closest: BlockVisualRect | null = null;
    let closestDist = Infinity;

    for (const b of blocks) {
      const rect = this.measureBlockRect(b);
      if (!rect) {
        continue;
      }
      if (clientY >= rect.top - 4 && clientY <= rect.bottom + 4) {
        return rect;
      }
      const dist =
        clientY < rect.top ? rect.top - clientY : clientY - rect.bottom;
      if (dist < closestDist) {
        closestDist = dist;
        closest = rect;
      }
    }
    return closestDist <= 14 ? closest : null;
  }

  private positionGutterForBlock(
    block: MarkdownBlock,
    showHalo: boolean,
  ): BlockVisualRect | null {
    const rect = this.measureBlockRect(block);
    if (!rect) {
      this.hideGutter();
      return null;
    }

    const paneRect = this.paneEl.getBoundingClientRect();
    const contentRect = this.view.contentDOM.getBoundingClientRect();
    const topInPane = rect.top - paneRect.top;
    const bottomInPane = rect.bottom - paneRect.top;
    const blockHeight = Math.max(22, bottomInPane - topInPane);

    // Hide if completely scrolled outside visible pane bounds
    if (bottomInPane < 0 || topInPane > paneRect.height) {
      this.gutterEl.hidden = true;
      if (!this.dragSession?.isDragging) {
        this.haloEl.hidden = true;
      }
      return rect;
    }

    const gutterWidth = 40;
    const contentLeft = contentRect.left - paneRect.left;
    const gutterLeft = Math.max(3, Math.round(contentLeft - gutterWidth - 6));

    // Align vertically with first line (or near top of tall block cards)
    const handleHeight = 22;
    let handleTop: number;
    if (block.hasSourceToggle && blockHeight > 46) {
      handleTop = Math.round(topInPane + 9);
    } else {
      const headingTopBias =
        block.kind === "heading" && (block.headingLevel ?? 3) <= 2 ? 4 : 0;
      const anchorH = Math.min(rect.firstLineHeight, 44);
      handleTop = Math.round(
        topInPane + anchorH / 2 - handleHeight / 2 + headingTopBias,
      );
    }
    handleTop = Math.max(
      4,
      Math.min(paneRect.height - handleHeight - 4, handleTop),
    );

    this.gutterEl.style.left = `${gutterLeft}px`;
    this.gutterEl.style.top = `${handleTop}px`;
    this.gutterEl.hidden = false;

    if (showHalo) {
      const haloLeft = Math.max(gutterLeft + gutterWidth + 2, contentLeft - 6);
      const haloWidth = Math.max(
        40,
        Math.min(paneRect.width - haloLeft - 6, contentRect.width + 12),
      );
      this.haloEl.style.left = `${Math.round(haloLeft)}px`;
      this.haloEl.style.top = `${Math.round(topInPane - 2)}px`;
      this.haloEl.style.width = `${Math.round(haloWidth)}px`;
      this.haloEl.style.height = `${Math.round(blockHeight + 4)}px`;
      this.haloEl.hidden = false;
    } else if (!this.openMenuKind && !this.dragSession?.isDragging) {
      this.haloEl.hidden = true;
    }

    return rect;
  }

  private hideGutter(): void {
    this.hoveredBlock = null;
    this.hoveringGutter = false;
    this.gutterEl.hidden = true;
    this.tooltipEl.hidden = true;
    if (!this.openMenuKind && !this.dragSession?.isDragging) {
      this.haloEl.hidden = true;
    }
  }

  private showTooltip(target: "add" | "drag"): void {
    if (this.openMenuKind || this.dragSession?.isDragging) {
      this.tooltipEl.hidden = true;
      return;
    }
    this.tooltipEl.replaceChildren();
    const makeRow = (strongText: string, mutedText: string): HTMLDivElement => {
      const row = this.doc.createElement("div");
      row.className = "prism-block-tooltip-row";
      const strong = this.doc.createElement("strong");
      strong.textContent = strongText;
      const muted = this.doc.createElement("span");
      muted.textContent = ` ${mutedText}`;
      row.append(strong, muted);
      return row;
    };

    if (target === "drag") {
      this.tooltipEl.append(
        makeRow("Drag", "to move"),
        makeRow("Click", "to open menu"),
      );
    } else {
      this.tooltipEl.append(
        makeRow("Click", "to add below"),
        makeRow("Shift+Click", "for blank line"),
      );
    }

    this.tooltipEl.hidden = false;
    const paneRect = this.paneEl.getBoundingClientRect();
    const gutterRect = this.gutterEl.getBoundingClientRect();
    const tipWidth = this.tooltipEl.offsetWidth || 156;
    const tipHeight = this.tooltipEl.offsetHeight || 44;

    let left = gutterRect.left - paneRect.left;
    if (left + tipWidth > paneRect.width - 8) {
      left = Math.max(6, paneRect.width - tipWidth - 8);
    }
    let top = gutterRect.bottom - paneRect.top + 6;
    if (top + tipHeight > paneRect.height - 8) {
      top = Math.max(6, gutterRect.top - paneRect.top - tipHeight - 6);
    }
    this.tooltipEl.style.left = `${Math.round(left)}px`;
    this.tooltipEl.style.top = `${Math.round(top)}px`;
  }

  private hideTooltip(): void {
    this.tooltipEl.hidden = true;
  }

  private showToast(message: string): void {
    if (this.toastTimerId !== null) {
      this.win.clearTimeout(this.toastTimerId);
    }
    this.toastEl.textContent = message;
    this.toastEl.hidden = false;
    this.toastTimerId = this.win.setTimeout(() => {
      this.toastTimerId = null;
      this.toastEl.hidden = true;
    }, 1350);
  }

  private flashResultingBlock(from: number, to: number): void {
    if (this.flashTimerId !== null) {
      this.win.clearTimeout(this.flashTimerId);
      this.flashTimerId = null;
    }
    const blocks = this.getBlocks();
    const target = blocks.find(
      (b) => b.from <= from && b.to >= Math.min(to, b.to),
    );
    if (!target) {
      return;
    }
    this.hoveredBlock = target;
    this.positionGutterForBlock(target, true);
    this.haloEl.classList.add("is-drop-flash");
    this.flashTimerId = this.win.setTimeout(() => {
      this.flashTimerId = null;
      this.haloEl.classList.remove("is-drop-flash");
      if (!this.hoveringGutter && !this.openMenuKind) {
        this.haloEl.hidden = true;
      }
    }, 680);
  }

  private applyChange(change: BlockChangeSpec, flash = false): void {
    const prevScrollTop = this.view.scrollDOM.scrollTop;
    const effects = change.openSourceEdit
      ? [
          openBlockEditEffect.of({
            from: change.resultingBlockFrom,
            to: change.resultingBlockTo,
            mode: "block",
            explicit: true,
          }),
        ]
      : [closeBlockEditEffect.of(undefined)];

    this.view.dispatch({
      changes: {
        from: change.from,
        to: change.to,
        insert: change.insert,
      },
      selection: { anchor: change.selectionAnchor },
      effects,
      userEvent: change.openSourceEdit ? "input" : "input.paste",
    });

    this.cachedDoc = null;
    this.view.scrollDOM.scrollTop = prevScrollTop;
    if (change.openSourceEdit) {
      this.view.focus();
    }
    if (flash) {
      this.win.requestAnimationFrame(() => {
        if (!this.destroyed) {
          this.flashResultingBlock(
            change.resultingBlockFrom,
            change.resultingBlockTo,
          );
        }
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Hover & Scroll Handlers
  // ---------------------------------------------------------------------------

  private handlePaneMouseMove = (event: MouseEvent): void => {
    if (!this.isInteractive() || this.dragSession || this.openMenuKind) {
      return;
    }
    // Don't distract with gutter movement while user is actively dragging a text selection
    if (event.buttons !== 0) {
      return;
    }
    this.pendingMousePos = { x: event.clientX, y: event.clientY };
    if (this.hoverRafId !== null) {
      return;
    }
    this.hoverRafId = this.win.requestAnimationFrame(() => {
      this.hoverRafId = null;
      if (
        this.destroyed ||
        !this.pendingMousePos ||
        !this.isInteractive() ||
        this.dragSession ||
        this.openMenuKind
      ) {
        return;
      }
      const { y } = this.pendingMousePos;
      if (this.hoveringGutter && this.hoveredBlock) {
        return;
      }
      const hit = this.findBlockAtClientY(y);
      if (!hit) {
        if (!this.hoveringGutter) {
          this.hideGutter();
        }
        return;
      }
      this.hoveredBlock = hit.block;
      this.positionGutterForBlock(hit.block, this.hoveringGutter);
    });
  };

  private handlePaneMouseLeave = (): void => {
    if (this.openMenuKind || this.dragSession) {
      return;
    }
    this.hideGutter();
  };

  private handleScroll = (): void => {
    if (this.openMenuKind) {
      this.closeMenus();
    }
    if (this.dragSession?.isDragging) {
      this.updateDragDropTarget(this.dragSession.lastClientY);
      return;
    }
    if (this.hoveredBlock && !this.gutterEl.hidden) {
      this.positionGutterForBlock(this.hoveredBlock, this.hoveringGutter);
    }
  };

  private handleWindowResize = (): void => {
    if (this.openMenuKind) {
      this.closeMenus();
    }
    if (this.hoveredBlock && !this.gutterEl.hidden) {
      this.positionGutterForBlock(this.hoveredBlock, this.hoveringGutter);
    }
  };

  private handleGutterMouseEnter = (): void => {
    if (!this.isInteractive() || this.dragSession) {
      return;
    }
    this.hoveringGutter = true;
    if (this.hoveredBlock) {
      this.positionGutterForBlock(this.hoveredBlock, true);
    }
  };

  private handleGutterMouseLeave = (): void => {
    this.hoveringGutter = false;
    this.hideTooltip();
    if (!this.openMenuKind && !this.dragSession?.isDragging) {
      this.haloEl.hidden = true;
    }
  };

  private handleAddBtnEnter = (): void => {
    this.showTooltip("add");
  };

  private handleDragBtnEnter = (): void => {
    this.showTooltip("drag");
  };

  private handleHandleBtnLeave = (): void => {
    this.hideTooltip();
  };

  private stopMouseDown = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
  };

  private handleAddBtnClick = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    if (!this.isInteractive()) {
      return;
    }
    this.hideTooltip();
    const block = this.hoveredBlock;

    if (event.shiftKey) {
      const change = buildInsertBlockBelowChange(
        this.view.state.doc,
        block,
        "paragraph",
      );
      this.closeMenus();
      this.applyChange(change, false);
      this.view.focus();
      return;
    }

    if (this.openMenuKind === "insert" && this.menuBlock?.id === block?.id) {
      this.closeMenus();
      return;
    }
    this.openInsertPalette(block);
  };

  // ---------------------------------------------------------------------------
  // Pointer Drag-and-Drop & Click Detection on `⋮⋮`
  // ---------------------------------------------------------------------------

  private handleDragPointerDown = (event: PointerEvent): void => {
    if (!this.isInteractive() || event.button !== 0 || !this.hoveredBlock) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.hideTooltip();

    const blocks = this.getBlocks();
    const liveBlock =
      blocks.find((b) => b.startLine === this.hoveredBlock?.startLine) ??
      this.hoveredBlock;

    try {
      this.dragBtnEl.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore in jsdom or synthetic events
    }

    this.dragSession = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      block: liveBlock,
      blocks,
      isDragging: false,
      targetSlot: liveBlock.index,
      autoScrollRaf: null,
      lastClientY: event.clientY,
    };

    this.win.addEventListener("pointermove", this.handleDragPointerMove);
    this.win.addEventListener("pointerup", this.handleDragPointerUp);
    this.win.addEventListener("pointercancel", this.handleDragPointerCancel);
  };

  private handleDragPointerMove = (event: PointerEvent): void => {
    const session = this.dragSession;
    if (!session || event.pointerId !== session.pointerId) {
      return;
    }
    event.preventDefault();
    session.lastClientY = event.clientY;

    if (!session.isDragging) {
      const dist = Math.hypot(
        event.clientX - session.startX,
        event.clientY - session.startY,
      );
      if (dist < DRAG_THRESHOLD_PX) {
        return;
      }
      session.isDragging = true;
      this.closeMenus();
      this.paneEl.classList.add("is-dragging-block");
      this.positionGutterForBlock(session.block, true);
      this.haloEl.classList.add("is-drag-source");
      this.createDragGhost(session.block);
      this.emitOverlayChange();
    }

    this.positionDragGhost(event.clientX, event.clientY);
    this.updateDragDropTarget(event.clientY);
    this.updateAutoScroll(event.clientY);
  };

  private handleDragPointerUp = (event: PointerEvent): void => {
    const session = this.dragSession;
    if (!session || event.pointerId !== session.pointerId) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    try {
      this.dragBtnEl.releasePointerCapture?.(event.pointerId);
    } catch {
      // Ignore in jsdom
    }

    const wasDragging = session.isDragging;
    const sourceBlock = session.block;
    const blocks = session.blocks;
    const targetSlot = session.targetSlot;

    this.lastPointerUpTs = Date.now();
    this.cleanupDragVisuals();
    this.dragSession = null;
    this.emitOverlayChange();

    if (wasDragging) {
      const change = buildMoveBlockChange(
        this.view.state.doc,
        blocks,
        sourceBlock.index,
        targetSlot,
      );
      if (change) {
        this.applyChange(change, true);
      }
    } else {
      // Short click on `⋮⋮` -> toggle Block Action Menu
      if (
        this.openMenuKind === "action" &&
        this.menuBlock?.id === sourceBlock.id
      ) {
        this.closeMenus();
      } else {
        this.openActionMenu(sourceBlock);
      }
    }
  };

  private handleDragBtnClick = (event: MouseEvent): void => {
    // Keyboard activation (Enter/Space) or synthetic .click() without pointer events
    if (Date.now() - this.lastPointerUpTs < 80) {
      return;
    }
    if (!this.isInteractive() || !this.hoveredBlock) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (
      this.openMenuKind === "action" &&
      this.menuBlock?.id === this.hoveredBlock.id
    ) {
      this.closeMenus();
    } else {
      this.openActionMenu(this.hoveredBlock);
    }
  };

  private handleDragPointerCancel = (): void => {
    this.cancelDrag();
  };

  private cancelDrag(): void {
    if (!this.dragSession) {
      return;
    }
    try {
      this.dragBtnEl.releasePointerCapture?.(this.dragSession.pointerId);
    } catch {
      // Ignore
    }
    this.cleanupDragVisuals();
    this.dragSession = null;
    this.emitOverlayChange();
  }

  private cleanupDragVisuals(): void {
    this.win.removeEventListener("pointermove", this.handleDragPointerMove);
    this.win.removeEventListener("pointerup", this.handleDragPointerUp);
    this.win.removeEventListener("pointercancel", this.handleDragPointerCancel);
    if (this.dragSession?.autoScrollRaf !== null && this.dragSession) {
      this.win.cancelAnimationFrame(this.dragSession.autoScrollRaf);
      this.dragSession.autoScrollRaf = null;
    }
    this.paneEl.classList.remove("is-dragging-block");
    this.haloEl.classList.remove("is-drag-source");
    this.dropLineEl.hidden = true;
    if (this.ghostEl) {
      this.ghostEl.remove();
      this.ghostEl = null;
    }
  }

  private createDragGhost(block: MarkdownBlock): void {
    if (this.ghostEl) {
      this.ghostEl.remove();
    }
    const ghost = this.doc.createElement("div");
    ghost.className = "prism-block-drag-ghost";

    const badge = this.doc.createElement("span");
    badge.className = "prism-block-drag-ghost-badge";
    badge.textContent = block.typeLabel;

    const text = this.doc.createElement("span");
    text.className = "prism-block-drag-ghost-text";
    text.textContent = block.previewText || block.typeLabel;

    ghost.append(badge, text);
    this.doc.body.appendChild(ghost);
    this.ghostEl = ghost;
  }

  private positionDragGhost(clientX: number, clientY: number): void {
    if (!this.ghostEl) {
      return;
    }
    const maxLeft = Math.max(8, this.win.innerWidth - 220);
    const left = Math.min(maxLeft, Math.max(8, clientX + 14));
    const top = Math.min(this.win.innerHeight - 36, Math.max(8, clientY - 14));
    this.ghostEl.style.left = `${Math.round(left)}px`;
    this.ghostEl.style.top = `${Math.round(top)}px`;
  }

  private updateDragDropTarget(clientY: number): void {
    const session = this.dragSession;
    if (!session || !session.isDragging) {
      return;
    }

    const measured: BlockVisualRect[] = [];
    for (const b of session.blocks) {
      const r = this.measureBlockRect(b);
      if (r) {
        measured.push(r);
      }
    }
    if (measured.length === 0) {
      this.dropLineEl.hidden = true;
      return;
    }

    let targetSlot = session.blocks.length;
    for (const item of measured) {
      const midY = (item.top + item.bottom) / 2;
      if (clientY < midY) {
        targetSlot = item.block.index;
        break;
      }
    }
    session.targetSlot = targetSlot;

    // Keep source halo synchronized while scrolling
    this.positionGutterForBlock(session.block, true);

    // Hide indicator on no-op drop slots (immediately before/after the dragged block itself)
    if (
      targetSlot === session.block.index ||
      targetSlot === session.block.index + 1
    ) {
      this.dropLineEl.hidden = true;
      return;
    }

    const paneRect = this.paneEl.getBoundingClientRect();
    const contentRect = this.view.contentDOM.getBoundingClientRect();
    let lineViewportY: number;

    if (targetSlot === 0) {
      lineViewportY = measured[0].top - 3;
    } else if (targetSlot >= session.blocks.length) {
      lineViewportY = measured[measured.length - 1].bottom + 3;
    } else {
      const prevRect = measured.find((m) => m.block.index === targetSlot - 1);
      const nextRect = measured.find((m) => m.block.index === targetSlot);
      if (prevRect && nextRect) {
        lineViewportY = (prevRect.bottom + nextRect.top) / 2;
      } else if (nextRect) {
        lineViewportY = nextRect.top - 3;
      } else if (prevRect) {
        lineViewportY = prevRect.bottom + 3;
      } else {
        this.dropLineEl.hidden = true;
        return;
      }
    }

    const lineTopInPane = lineViewportY - paneRect.top;
    if (lineTopInPane < -4 || lineTopInPane > paneRect.height + 4) {
      this.dropLineEl.hidden = true;
      return;
    }

    const left = Math.max(8, contentRect.left - paneRect.left - 4);
    const width = Math.max(
      40,
      Math.min(paneRect.width - left - 8, contentRect.width + 8),
    );
    this.dropLineEl.style.left = `${Math.round(left)}px`;
    this.dropLineEl.style.top = `${Math.round(lineTopInPane)}px`;
    this.dropLineEl.style.width = `${Math.round(width)}px`;
    this.dropLineEl.hidden = false;
  }

  private updateAutoScroll(clientY: number): void {
    const session = this.dragSession;
    if (!session || !session.isDragging) {
      return;
    }
    const scroller = this.view.scrollDOM;
    const rect = scroller.getBoundingClientRect();
    let speed = 0;
    if (clientY < rect.top + AUTO_SCROLL_EDGE_PX) {
      speed = -Math.max(
        3,
        Math.round((rect.top + AUTO_SCROLL_EDGE_PX - clientY) / 4),
      );
    } else if (clientY > rect.bottom - AUTO_SCROLL_EDGE_PX) {
      speed = Math.max(
        3,
        Math.round((clientY - (rect.bottom - AUTO_SCROLL_EDGE_PX)) / 4),
      );
    }

    if (speed === 0) {
      if (session.autoScrollRaf !== null) {
        this.win.cancelAnimationFrame(session.autoScrollRaf);
        session.autoScrollRaf = null;
      }
      return;
    }

    if (session.autoScrollRaf === null) {
      const step = () => {
        if (!this.dragSession?.isDragging) {
          return;
        }
        scroller.scrollTop += speed;
        this.updateDragDropTarget(this.dragSession.lastClientY);
        this.dragSession.autoScrollRaf = this.win.requestAnimationFrame(step);
      };
      session.autoScrollRaf = this.win.requestAnimationFrame(step);
    }
  }

  // ---------------------------------------------------------------------------
  // Notion Block Action Menu (`⋮⋮` Click)
  // ---------------------------------------------------------------------------

  private openActionMenu(block: MarkdownBlock): void {
    this.closeMenus();
    this.hideTooltip();
    this.menuBlock = block;
    this.openMenuKind = "action";
    this.positionGutterForBlock(block, true);

    const blocks = this.getBlocks();
    const menu = this.doc.createElement("div");
    menu.className = "prism-block-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Block actions");

    const header = this.doc.createElement("div");
    header.className = "prism-block-menu-header";
    const badge = this.doc.createElement("span");
    badge.className = "prism-block-menu-type";
    badge.textContent = block.typeLabel;
    header.appendChild(badge);
    if (block.previewText && block.previewText !== block.typeLabel) {
      const preview = this.doc.createElement("span");
      preview.className = "prism-block-menu-preview";
      preview.textContent = block.previewText;
      header.appendChild(preview);
    }
    menu.appendChild(header);

    const mac = isMacPlatform();
    const makeActionItem = (opts: {
      id: string;
      label: string;
      icon: SVGSVGElement;
      shortcut?: string;
      disabled?: boolean;
      danger?: boolean;
      hasSubmenu?: boolean;
      onClick: () => void;
      onMouseEnter?: (btn: HTMLButtonElement) => void;
    }): HTMLButtonElement => {
      const btn = this.doc.createElement("button");
      btn.type = "button";
      btn.className = opts.danger
        ? "prism-block-menu-item is-danger"
        : "prism-block-menu-item";
      btn.setAttribute("role", "menuitem");
      btn.dataset.action = opts.id;
      if (opts.disabled) {
        btn.disabled = true;
      }

      const iconWrap = this.doc.createElement("span");
      iconWrap.className = "prism-block-menu-icon";
      iconWrap.appendChild(opts.icon);

      const labelEl = this.doc.createElement("span");
      labelEl.className = "prism-block-menu-label";
      labelEl.textContent = opts.label;

      btn.append(iconWrap, labelEl);

      if (opts.hasSubmenu) {
        const chev = this.doc.createElement("span");
        chev.className = "prism-block-menu-chevron";
        chev.textContent = "▸";
        btn.appendChild(chev);
      } else if (opts.shortcut) {
        const kbd = this.doc.createElement("span");
        kbd.className = "prism-block-menu-shortcut";
        kbd.textContent = opts.shortcut;
        btn.appendChild(kbd);
      }

      btn.addEventListener("mousedown", this.stopMouseDown);
      btn.addEventListener("mouseenter", () => {
        if (opts.onMouseEnter) {
          opts.onMouseEnter(btn);
        } else {
          this.closeSubmenu();
        }
      });
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!btn.disabled) {
          opts.onClick();
        }
      });
      return btn;
    };

    const addDivider = () => {
      const div = this.doc.createElement("div");
      div.className = "prism-block-menu-divider";
      div.setAttribute("role", "separator");
      menu.appendChild(div);
    };

    // 1. Edit source / Focus block
    const canEditSource = block.hasSourceToggle || block.kind === "image";
    menu.appendChild(
      makeActionItem({
        id: "edit",
        label: canEditSource
          ? t("mdnote-block-edit", undefined, "Edit Markdown source")
          : t("mdnote-block-edit", undefined, "Edit block"),
        shortcut: canEditSource ? "F2" : undefined,
        icon: createSvgElement(this.doc, "0 0 16 16", 13, 13, [
          {
            tag: "path",
            attrs: {
              d: "M11.3 2.7a1.5 1.5 0 0 1 2.1 2.1L5.8 12.4l-3 .9.9-3 7.6-7.6Z",
              fill: "none",
              stroke: "currentColor",
              "stroke-width": "1.3",
              "stroke-linejoin": "round",
            },
          },
        ]),
        onClick: () => {
          this.closeMenus();
          if (canEditSource) {
            const prevScrollTop = this.view.scrollDOM.scrollTop;
            this.view.dispatch({
              effects: openBlockEditEffect.of({
                from: block.from,
                to: block.to,
                mode: block.hasSourceToggle ? "block" : "inline",
                explicit: true,
              }),
              selection: { anchor: block.from },
            });
            this.view.focus();
            this.view.scrollDOM.scrollTop = prevScrollTop;
          } else {
            this.view.dispatch({ selection: { anchor: block.to } });
            this.view.focus();
          }
        },
      }),
    );

    // 2. Turn into ▸ submenu
    if (canTurnBlockInto(block)) {
      const turnBtn = makeActionItem({
        id: "turn-into",
        label: "Turn into",
        hasSubmenu: true,
        icon: createSvgElement(this.doc, "0 0 16 16", 13, 13, [
          {
            tag: "path",
            attrs: {
              d: "M2.5 5.2h9.2M9.2 2.7l2.5 2.5-2.5 2.5M13.5 10.8H4.3M6.8 8.3 4.3 10.8l2.5 2.5",
              fill: "none",
              stroke: "currentColor",
              "stroke-width": "1.3",
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
            },
          },
        ]),
        onMouseEnter: (btn) => {
          this.openTurnIntoSubmenu(block, btn);
        },
        onClick: () => {
          this.openTurnIntoSubmenu(block, turnBtn);
        },
      });
      menu.appendChild(turnBtn);
    }

    // 3. Duplicate
    menu.appendChild(
      makeActionItem({
        id: "duplicate",
        label: t("mdnote-block-duplicate", undefined, "Duplicate"),
        shortcut: mac ? "⌘⇧D" : "Ctrl+Shift+D",
        icon: createSvgElement(this.doc, "0 0 16 16", 13, 13, [
          {
            tag: "rect",
            attrs: {
              x: "5.2",
              y: "5.2",
              width: "8.2",
              height: "8.2",
              rx: "1.5",
              fill: "none",
              stroke: "currentColor",
              "stroke-width": "1.3",
            },
          },
          {
            tag: "path",
            attrs: {
              d: "M10.5 5.2V3.8A1.3 1.3 0 0 0 9.2 2.5H3.8A1.3 1.3 0 0 0 2.5 3.8v5.4a1.3 1.3 0 0 0 1.3 1.3h1.4",
              fill: "none",
              stroke: "currentColor",
              "stroke-width": "1.3",
            },
          },
        ]),
        onClick: () => {
          const change = buildDuplicateBlockChange(this.view.state.doc, block);
          this.closeMenus();
          this.applyChange(change, true);
        },
      }),
    );

    // 4. Copy Markdown
    menu.appendChild(
      makeActionItem({
        id: "copy",
        label: t("mdnote-block-copy", undefined, "Copy Markdown"),
        icon: createSvgElement(this.doc, "0 0 16 16", 13, 13, [
          {
            tag: "rect",
            attrs: {
              x: "3.2",
              y: "2.5",
              width: "9.6",
              height: "11.2",
              rx: "1.6",
              fill: "none",
              stroke: "currentColor",
              "stroke-width": "1.3",
            },
          },
          {
            tag: "path",
            attrs: {
              d: "M5.8 6.2h4.4M5.8 8.8h4.4M5.8 11.2h2.8",
              fill: "none",
              stroke: "currentColor",
              "stroke-width": "1.25",
              "stroke-linecap": "round",
            },
          },
        ]),
        onClick: () => {
          const raw = this.view.state.doc.sliceString(block.from, block.to);
          this.closeMenus();
          void this.options.onCopyText(raw).then((ok) => {
            if (ok && !this.destroyed) {
              this.showToast("Copied Markdown");
            }
          });
        },
      }),
    );

    addDivider();

    // 5. Move up / Move down
    menu.appendChild(
      makeActionItem({
        id: "move-up",
        label: t("mdnote-block-move-up", undefined, "Move up"),
        shortcut: mac ? "⌥↑" : "Alt+↑",
        disabled: block.index === 0,
        icon: createSvgElement(this.doc, "0 0 16 16", 13, 13, [
          {
            tag: "path",
            attrs: {
              d: "M8 12.8V3.5M4.4 7 8 3.4 11.6 7",
              fill: "none",
              stroke: "currentColor",
              "stroke-width": "1.4",
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
            },
          },
        ]),
        onClick: () => {
          const change = buildMoveBlockChange(
            this.view.state.doc,
            blocks,
            block.index,
            block.index - 1,
          );
          this.closeMenus();
          if (change) {
            this.applyChange(change, true);
          }
        },
      }),
    );

    menu.appendChild(
      makeActionItem({
        id: "move-down",
        label: t("mdnote-block-move-down", undefined, "Move down"),
        shortcut: mac ? "⌥↓" : "Alt+↓",
        disabled: block.index >= blocks.length - 1,
        icon: createSvgElement(this.doc, "0 0 16 16", 13, 13, [
          {
            tag: "path",
            attrs: {
              d: "M8 3.2v9.3M4.4 9 8 12.6 11.6 9",
              fill: "none",
              stroke: "currentColor",
              "stroke-width": "1.4",
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
            },
          },
        ]),
        onClick: () => {
          const change = buildMoveBlockChange(
            this.view.state.doc,
            blocks,
            block.index,
            block.index + 2,
          );
          this.closeMenus();
          if (change) {
            this.applyChange(change, true);
          }
        },
      }),
    );

    addDivider();

    // 6. Delete
    menu.appendChild(
      makeActionItem({
        id: "delete",
        label: t("mdnote-block-delete", undefined, "Delete"),
        danger: true,
        icon: createSvgElement(this.doc, "0 0 16 16", 13, 13, [
          {
            tag: "path",
            attrs: {
              d: "M3 4.5h10M6 4.5V3.1c0-.4.3-.6.7-.6h2.6c.4 0 .7.2.7.6v1.4M4.6 4.5l.6 8.3c0 .4.4.7.8.7h4c.4 0 .8-.3.8-.7l.6-8.3",
              fill: "none",
              stroke: "currentColor",
              "stroke-width": "1.3",
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
            },
          },
        ]),
        onClick: () => {
          const change = buildDeleteBlockChange(
            this.view.state.doc,
            blocks,
            block.index,
          );
          this.closeMenus();
          if (change) {
            this.applyChange(change, false);
          }
        },
      }),
    );

    this.doc.body.appendChild(menu);
    this.menuEl = menu;
    this.positionFloatingPopover(menu, this.dragBtnEl.getBoundingClientRect());
    this.emitOverlayChange();
  }

  private openTurnIntoSubmenu(
    block: MarkdownBlock,
    anchorBtn: HTMLButtonElement,
  ): void {
    this.closeSubmenu();
    const sub = this.doc.createElement("div");
    sub.className = "prism-block-menu prism-block-submenu";
    sub.setAttribute("role", "menu");
    sub.setAttribute("aria-label", "Turn block into");

    for (const opt of TURN_INTO_OPTIONS) {
      const btn = this.doc.createElement("button");
      btn.type = "button";
      btn.className = "prism-block-menu-item";
      btn.setAttribute("role", "menuitem");
      btn.dataset.turnInto = opt.target;

      const badge = this.doc.createElement("span");
      badge.className = "prism-block-turn-badge";
      badge.textContent = opt.badge;

      const label = this.doc.createElement("span");
      label.className = "prism-block-menu-label";
      label.textContent = opt.label;

      btn.append(badge, label);
      btn.addEventListener("mousedown", this.stopMouseDown);
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const change = buildTurnBlockIntoChange(
          this.view.state.doc,
          block,
          opt.target,
        );
        this.closeMenus();
        if (change) {
          this.applyChange(change, !change.openSourceEdit);
        }
      });
      sub.appendChild(btn);
    }

    this.doc.body.appendChild(sub);
    this.submenuEl = sub;

    const anchorRect = anchorBtn.getBoundingClientRect();
    const subWidth = sub.offsetWidth || 184;
    const subHeight = sub.offsetHeight || 280;
    const margin = 8;

    let left = anchorRect.right + 4;
    if (left + subWidth > this.win.innerWidth - margin) {
      left = Math.max(margin, anchorRect.left - subWidth - 4);
    }
    let top = anchorRect.top - 4;
    if (top + subHeight > this.win.innerHeight - margin) {
      top = Math.max(margin, this.win.innerHeight - subHeight - margin);
    }
    sub.style.left = `${Math.round(left)}px`;
    sub.style.top = `${Math.round(top)}px`;
  }

  private closeSubmenu(): void {
    if (this.submenuEl) {
      this.submenuEl.remove();
      this.submenuEl = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Notion Quick-Insert Block Palette (`+` Click)
  // ---------------------------------------------------------------------------

  private openInsertPalette(block: MarkdownBlock | null): void {
    this.closeMenus();
    this.hideTooltip();
    this.menuBlock = block;
    this.openMenuKind = "insert";
    if (block) {
      this.positionGutterForBlock(block, true);
    }

    const palette = this.doc.createElement("div");
    palette.className = "prism-block-menu prism-block-insert-menu";
    palette.setAttribute("role", "dialog");
    palette.setAttribute("aria-label", "Add block");

    const searchWrap = this.doc.createElement("div");
    searchWrap.className = "prism-block-insert-search-wrap";
    const searchInput = this.doc.createElement("input");
    searchInput.type = "text";
    searchInput.className = "prism-block-insert-search";
    searchInput.placeholder = "Filter blocks…";
    searchInput.setAttribute("aria-label", "Filter blocks");
    searchWrap.appendChild(searchInput);

    const listEl = this.doc.createElement("div");
    listEl.className = "prism-block-insert-list";
    listEl.setAttribute("role", "listbox");

    palette.append(searchWrap, listEl);

    let filtered: InsertPaletteOption[] = INSERT_PALETTE_OPTIONS.slice();
    let activeIdx = 0;

    const commitSelection = (opt: InsertPaletteOption) => {
      if (opt.kind === "image-upload") {
        this.closeMenus();
        this.options.onPickImageFile?.(block);
        return;
      }
      const change = buildInsertBlockBelowChange(
        this.view.state.doc,
        block,
        opt.kind,
      );
      this.closeMenus();
      this.applyChange(change, false);
      this.view.focus();
    };

    const renderList = () => {
      listEl.replaceChildren();
      if (filtered.length === 0) {
        const empty = this.doc.createElement("div");
        empty.className = "prism-block-insert-empty";
        empty.textContent = "No matching blocks";
        listEl.appendChild(empty);
        return;
      }

      let lastCategory = "";
      filtered.forEach((opt, idx) => {
        if (opt.category !== lastCategory) {
          lastCategory = opt.category;
          const catEl = this.doc.createElement("div");
          catEl.className = "prism-block-insert-category";
          catEl.textContent = opt.category;
          listEl.appendChild(catEl);
        }

        const btn = this.doc.createElement("button");
        btn.type = "button";
        btn.className =
          idx === activeIdx
            ? "prism-block-insert-item is-active"
            : "prism-block-insert-item";
        btn.setAttribute("role", "option");
        btn.setAttribute("aria-selected", idx === activeIdx ? "true" : "false");
        btn.dataset.insertKind = opt.kind;

        const badge = this.doc.createElement("span");
        badge.className = "prism-block-insert-badge";
        badge.textContent = opt.badge;

        const body = this.doc.createElement("span");
        body.className = "prism-block-insert-body";
        const title = this.doc.createElement("span");
        title.className = "prism-block-insert-title";
        title.textContent = opt.label;
        const desc = this.doc.createElement("span");
        desc.className = "prism-block-insert-desc";
        desc.textContent = opt.description;
        body.append(title, desc);

        btn.append(badge, body);
        btn.addEventListener("mousedown", this.stopMouseDown);
        btn.addEventListener("mouseenter", () => {
          activeIdx = idx;
          listEl
            .querySelectorAll(".prism-block-insert-item")
            .forEach((el, elIdx) => {
              el.classList.toggle("is-active", elIdx === activeIdx);
              el.setAttribute(
                "aria-selected",
                elIdx === activeIdx ? "true" : "false",
              );
            });
        });
        btn.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          commitSelection(opt);
        });
        listEl.appendChild(btn);
      });
    };

    searchInput.addEventListener("input", () => {
      const q = searchInput.value.trim().toLowerCase();
      filtered = q
        ? INSERT_PALETTE_OPTIONS.filter(
            (o) =>
              o.label.toLowerCase().includes(q) ||
              o.description.toLowerCase().includes(q) ||
              o.keywords.includes(q),
          )
        : INSERT_PALETTE_OPTIONS.slice();
      activeIdx = 0;
      renderList();
    });

    searchInput.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (filtered.length > 0) {
          activeIdx = (activeIdx + 1) % filtered.length;
          renderList();
          listEl
            .querySelector<HTMLElement>(".prism-block-insert-item.is-active")
            ?.scrollIntoView?.({ block: "nearest" });
        }
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        if (filtered.length > 0) {
          activeIdx = (activeIdx - 1 + filtered.length) % filtered.length;
          renderList();
          listEl
            .querySelector<HTMLElement>(".prism-block-insert-item.is-active")
            ?.scrollIntoView?.({ block: "nearest" });
        }
      } else if (event.key === "Enter") {
        event.preventDefault();
        const chosen = filtered[activeIdx];
        if (chosen) {
          commitSelection(chosen);
        }
      } else if (event.key === "Escape") {
        event.preventDefault();
        this.closeMenus();
        this.view.focus();
      }
    });

    renderList();
    this.doc.body.appendChild(palette);
    this.insertMenuEl = palette;
    this.positionFloatingPopover(
      palette,
      this.addBtnEl.getBoundingClientRect(),
    );
    this.emitOverlayChange();
    searchInput.focus();
  }

  private positionFloatingPopover(el: HTMLElement, anchorRect: DOMRect): void {
    const margin = 8;
    const width = el.offsetWidth || 228;
    const height = el.offsetHeight || 260;

    let left = anchorRect.right + 6;
    if (left + width > this.win.innerWidth - margin) {
      left = Math.max(margin, this.win.innerWidth - width - margin);
    }
    let top = anchorRect.top;
    if (top + height > this.win.innerHeight - margin) {
      top = Math.max(margin, this.win.innerHeight - height - margin);
    }
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  }

  closeMenus(): void {
    this.closeSubmenu();
    if (this.menuEl) {
      this.menuEl.remove();
      this.menuEl = null;
    }
    if (this.insertMenuEl) {
      this.insertMenuEl.remove();
      this.insertMenuEl = null;
    }
    this.menuBlock = null;
    this.openMenuKind = null;
    this.actionMenuFocusIdx = -1;
    if (!this.hoveringGutter && !this.dragSession?.isDragging) {
      this.haloEl.hidden = true;
    }
    this.emitOverlayChange();
  }

  private handleDocumentMouseDown = (event: MouseEvent): void => {
    if (!this.openMenuKind) {
      return;
    }
    const target = event.target as Node | null;
    if (
      target &&
      (this.menuEl?.contains(target) ||
        this.submenuEl?.contains(target) ||
        this.insertMenuEl?.contains(target) ||
        this.gutterEl.contains(target))
    ) {
      return;
    }
    this.closeMenus();
  };

  private handleDocumentKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      if (this.dragSession?.isDragging) {
        event.preventDefault();
        event.stopPropagation();
        this.cancelDrag();
        return;
      }
      if (this.openMenuKind) {
        event.preventDefault();
        event.stopPropagation();
        this.closeMenus();
        this.view.focus();
      }
      return;
    }

    // Keyboard navigation inside the `⋮⋮` Block Action Menu
    if (this.openMenuKind === "action" && this.menuEl) {
      const activeContainer = this.submenuEl ?? this.menuEl;
      const items = Array.from(
        activeContainer.querySelectorAll<HTMLButtonElement>(
          ".prism-block-menu-item:not(:disabled)",
        ),
      );
      if (items.length === 0) {
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        this.actionMenuFocusIdx =
          this.actionMenuFocusIdx < 0
            ? 0
            : (this.actionMenuFocusIdx + 1) % items.length;
        items.forEach((btn, idx) =>
          btn.classList.toggle("is-focused", idx === this.actionMenuFocusIdx),
        );
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        this.actionMenuFocusIdx =
          this.actionMenuFocusIdx <= 0
            ? items.length - 1
            : this.actionMenuFocusIdx - 1;
        items.forEach((btn, idx) =>
          btn.classList.toggle("is-focused", idx === this.actionMenuFocusIdx),
        );
      } else if (event.key === "ArrowLeft" && this.submenuEl) {
        event.preventDefault();
        event.stopPropagation();
        this.closeSubmenu();
        this.actionMenuFocusIdx = -1;
      } else if (event.key === "Enter" && this.actionMenuFocusIdx >= 0) {
        event.preventDefault();
        event.stopPropagation();
        items[this.actionMenuFocusIdx]?.click();
      }
    }
  };
}
