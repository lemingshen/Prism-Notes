import { t } from "../shared/i18n";
import {
  buildOutlineTree,
  collectOutlineBranchIds,
  filterOutlineTree,
  findFirstMatchedOutlineNode,
  resolveVisibleActiveOutlineNode,
  type FilteredOutlineTreeNode,
  type OutlineTreeNode,
} from "../shared/outlineTree";
import {
  STANDALONE_WINDOW_DEFAULTS,
  clampSidebarWidth,
} from "../shared/standaloneWindowRegistry";
import type { HeadingNode } from "../shared/types";

export interface StandaloneOutlineOptions {
  appEl: HTMLElement;
  sidebarEl: HTMLElement;
  resizerEl: HTMLElement;
  toggleButtons: HTMLButtonElement[];
  onSelectHeading: (headingId: string) => void;
  onRequestEditorFocus?: () => void;
  onLayoutChange?: (state: {
    width: number;
    collapsed: boolean;
    committed?: boolean;
  }) => void;
  initialWidth?: number;
  initialCollapsed?: boolean;
}

const OUTLINE_DEBOUNCE_MS = 150;
const SVG_NS = "http://www.w3.org/2000/svg";

function areOutlineHeadingsEqual(
  a: readonly HeadingNode[],
  b: readonly HeadingNode[],
): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].id !== b[i].id ||
      a[i].level !== b[i].level ||
      a[i].text !== b[i].text
    ) {
      return false;
    }
  }
  return true;
}

function createChevronSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("width", "10");
  svg.setAttribute("height", "10");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "prism-outline-chevron-icon");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M3.2 4.4 6 7.3l2.8-2.9");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.45");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.appendChild(path);
  return svg;
}

function createExpandAllSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("aria-hidden", "true");
  const p1 = document.createElementNS(SVG_NS, "path");
  p1.setAttribute("d", "M4.5 6.4 8 3l3.5 3.4");
  p1.setAttribute("fill", "none");
  p1.setAttribute("stroke", "currentColor");
  p1.setAttribute("stroke-width", "1.35");
  p1.setAttribute("stroke-linecap", "round");
  p1.setAttribute("stroke-linejoin", "round");
  const p2 = document.createElementNS(SVG_NS, "path");
  p2.setAttribute("d", "M4.5 9.6 8 13l3.5-3.4");
  p2.setAttribute("fill", "none");
  p2.setAttribute("stroke", "currentColor");
  p2.setAttribute("stroke-width", "1.35");
  p2.setAttribute("stroke-linecap", "round");
  p2.setAttribute("stroke-linejoin", "round");
  svg.append(p1, p2);
  return svg;
}

function createCollapseAllSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("aria-hidden", "true");
  const p1 = document.createElementNS(SVG_NS, "path");
  p1.setAttribute("d", "M4.5 3.2 8 6.6l3.5-3.4");
  p1.setAttribute("fill", "none");
  p1.setAttribute("stroke", "currentColor");
  p1.setAttribute("stroke-width", "1.35");
  p1.setAttribute("stroke-linecap", "round");
  p1.setAttribute("stroke-linejoin", "round");
  const p2 = document.createElementNS(SVG_NS, "path");
  p2.setAttribute("d", "M4.5 12.8 8 9.4l3.5 3.4");
  p2.setAttribute("fill", "none");
  p2.setAttribute("stroke", "currentColor");
  p2.setAttribute("stroke-width", "1.35");
  p2.setAttribute("stroke-linecap", "round");
  p2.setAttribute("stroke-linejoin", "round");
  svg.append(p1, p2);
  return svg;
}

function createSearchSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "prism-outline-filter-icon");
  const circle = document.createElementNS(SVG_NS, "circle");
  circle.setAttribute("cx", "7");
  circle.setAttribute("cy", "7");
  circle.setAttribute("r", "4.4");
  circle.setAttribute("fill", "none");
  circle.setAttribute("stroke", "currentColor");
  circle.setAttribute("stroke-width", "1.35");
  const handle = document.createElementNS(SVG_NS, "line");
  handle.setAttribute("x1", "10.3");
  handle.setAttribute("y1", "10.3");
  handle.setAttribute("x2", "13.4");
  handle.setAttribute("y2", "13.4");
  handle.setAttribute("stroke", "currentColor");
  handle.setAttribute("stroke-width", "1.4");
  handle.setAttribute("stroke-linecap", "round");
  svg.append(circle, handle);
  return svg;
}

function createClearSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("width", "10");
  svg.setAttribute("height", "10");
  svg.setAttribute("aria-hidden", "true");
  const l1 = document.createElementNS(SVG_NS, "line");
  l1.setAttribute("x1", "3");
  l1.setAttribute("y1", "3");
  l1.setAttribute("x2", "9");
  l1.setAttribute("y2", "9");
  l1.setAttribute("stroke", "currentColor");
  l1.setAttribute("stroke-width", "1.4");
  l1.setAttribute("stroke-linecap", "round");
  const l2 = document.createElementNS(SVG_NS, "line");
  l2.setAttribute("x1", "9");
  l2.setAttribute("y1", "3");
  l2.setAttribute("x2", "3");
  l2.setAttribute("y2", "9");
  l2.setAttribute("stroke", "currentColor");
  l2.setAttribute("stroke-width", "1.4");
  l2.setAttribute("stroke-linecap", "round");
  svg.append(l1, l2);
  return svg;
}

function createEmptyOutlineIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "22");
  svg.setAttribute("height", "22");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "prism-outline-empty-icon");

  const lines: Array<[number, number, number, number]> = [
    [4, 6, 16, 6],
    [7, 11, 19, 11],
    [10, 16, 18, 16],
    [7, 20, 14, 20],
  ];
  for (const [x1, y1, x2, y2] of lines) {
    const line = document.createElementNS(SVG_NS, "line");
    line.setAttribute("x1", String(x1));
    line.setAttribute("y1", String(y1));
    line.setAttribute("x2", String(x2));
    line.setAttribute("y2", String(y2));
    line.setAttribute("stroke", "currentColor");
    line.setAttribute("stroke-width", "1.6");
    line.setAttribute("stroke-linecap", "round");
    svg.appendChild(line);
  }
  return svg;
}

function createCollapseSidebarSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("aria-hidden", "true");

  const rect = document.createElementNS(SVG_NS, "rect");
  rect.setAttribute("x", "1.8");
  rect.setAttribute("y", "2.4");
  rect.setAttribute("width", "12.4");
  rect.setAttribute("height", "11.2");
  rect.setAttribute("rx", "1.8");
  rect.setAttribute("fill", "none");
  rect.setAttribute("stroke", "currentColor");
  rect.setAttribute("stroke-width", "1.3");

  const sep = document.createElementNS(SVG_NS, "line");
  sep.setAttribute("x1", "5.8");
  sep.setAttribute("y1", "2.8");
  sep.setAttribute("x2", "5.8");
  sep.setAttribute("y2", "13.2");
  sep.setAttribute("stroke", "currentColor");
  sep.setAttribute("stroke-width", "1.25");

  const arrow = document.createElementNS(SVG_NS, "path");
  arrow.setAttribute("d", "M10.4 6.1 8.4 8l2 1.9");
  arrow.setAttribute("fill", "none");
  arrow.setAttribute("stroke", "currentColor");
  arrow.setAttribute("stroke-width", "1.3");
  arrow.setAttribute("stroke-linecap", "round");
  arrow.setAttribute("stroke-linejoin", "round");

  svg.append(rect, sep, arrow);
  return svg;
}

function appendHighlightedText(
  container: HTMLElement,
  text: string,
  ranges: ReadonlyArray<[number, number]>,
): void {
  if (ranges.length === 0) {
    container.textContent = text;
    return;
  }
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) {
      container.appendChild(document.createTextNode(text.slice(cursor, start)));
    }
    const mark = document.createElement("mark");
    mark.className = "prism-outline-match";
    mark.textContent = text.slice(start, end);
    container.appendChild(mark);
    cursor = end;
  }
  if (cursor < text.length) {
    container.appendChild(document.createTextNode(text.slice(cursor)));
  }
}

/**
 * Typora-inspired collapsible, drag-resizable Left Outline Sidebar controller
 * with a live-synced nested collapsible H1–H6 heading tree, real-time
 * hierarchy-preserving filtering, one-click Expand/Collapse All controls,
 * click-to-scroll navigation, keyboard navigation, and scroll-spy sync
 * (REQ-14 AC2, REQ-15, REQ-16).
 */
export class StandaloneOutlineController {
  private appEl: HTMLElement;
  private sidebarEl: HTMLElement;
  private resizerEl: HTMLElement;
  private toggleButtons: HTMLButtonElement[];
  private onSelectHeading: (headingId: string) => void;
  private onRequestEditorFocus?: () => void;
  private onLayoutChange?: (state: {
    width: number;
    collapsed: boolean;
    committed?: boolean;
  }) => void;

  private headerCountEl: HTMLElement | null = null;
  private expandAllBtn: HTMLButtonElement | null = null;
  private collapseAllBtn: HTMLButtonElement | null = null;
  private collapseHeaderBtn: HTMLButtonElement | null = null;
  private filterWrapEl: HTMLElement | null = null;
  private filterInputEl: HTMLInputElement | null = null;
  private filterClearBtn: HTMLButtonElement | null = null;
  private listEl: HTMLElement | null = null;

  private active = false;
  private collapsed: boolean;
  private width: number;
  private headings: HeadingNode[] = [];
  private treeRoots: OutlineTreeNode[] = [];
  private visibleRoots: FilteredOutlineTreeNode[] = [];
  private collapsedBranchIds = new Set<string>();
  private filterCollapsedBranchIds = new Set<string>();
  private filterQuery = "";
  private activeHeadingId: string | null = null;
  private updateTimer: number | null = null;

  private isDragging = false;
  private dragStartX = 0;
  private dragStartWidth: number = STANDALONE_WINDOW_DEFAULTS.sidebarWidth;

  constructor(options: StandaloneOutlineOptions) {
    this.appEl = options.appEl;
    this.sidebarEl = options.sidebarEl;
    this.resizerEl = options.resizerEl;
    this.toggleButtons = options.toggleButtons;
    this.onSelectHeading = options.onSelectHeading;
    this.onRequestEditorFocus = options.onRequestEditorFocus;
    this.onLayoutChange = options.onLayoutChange;
    this.width = clampSidebarWidth(
      options.initialWidth ?? STANDALONE_WINDOW_DEFAULTS.sidebarWidth,
    );
    this.collapsed = Boolean(options.initialCollapsed);

    this.buildShell();
    this.bindEvents();
    this.applySidebarStyles();
  }

  private getActiveCollapsedSet(): Set<string> {
    return this.filterQuery.trim().length > 0
      ? this.filterCollapsedBranchIds
      : this.collapsedBranchIds;
  }

  private buildShell(): void {
    this.sidebarEl.textContent = "";

    const header = document.createElement("div");
    header.className = "prism-outline-header";

    const titleGroup = document.createElement("div");
    titleGroup.className = "prism-outline-title-group";

    const title = document.createElement("span");
    title.className = "prism-outline-title";
    title.setAttribute("data-i18n", "mdnote-outline-header");
    title.textContent = t("mdnote-outline-header", undefined, "Outline");

    const count = document.createElement("span");
    count.className = "prism-outline-count";
    count.textContent = "0";
    this.headerCountEl = count;

    titleGroup.append(title, count);

    const actions = document.createElement("div");
    actions.className = "prism-outline-header-actions";

    const expandAllBtn = document.createElement("button");
    expandAllBtn.type = "button";
    expandAllBtn.id = "prism-outline-expand-all";
    expandAllBtn.className = "prism-outline-action-btn";
    expandAllBtn.title = "Expand All";
    expandAllBtn.setAttribute("aria-label", "Expand All");
    expandAllBtn.appendChild(createExpandAllSvg());
    this.expandAllBtn = expandAllBtn;

    const collapseAllBtn = document.createElement("button");
    collapseAllBtn.type = "button";
    collapseAllBtn.id = "prism-outline-collapse-all";
    collapseAllBtn.className = "prism-outline-action-btn";
    collapseAllBtn.title = "Collapse All";
    collapseAllBtn.setAttribute("aria-label", "Collapse All");
    collapseAllBtn.appendChild(createCollapseAllSvg());
    this.collapseAllBtn = collapseAllBtn;

    const collapseSep = document.createElement("span");
    collapseSep.className = "prism-outline-header-sep";
    collapseSep.setAttribute("aria-hidden", "true");

    const collapseBtn = document.createElement("button");
    collapseBtn.type = "button";
    collapseBtn.className = "prism-outline-collapse-btn";
    collapseBtn.title = "Hide Outline Sidebar (Cmd/Ctrl+Shift+L)";
    collapseBtn.setAttribute("aria-label", "Hide Outline Sidebar");
    collapseBtn.appendChild(createCollapseSidebarSvg());
    this.collapseHeaderBtn = collapseBtn;

    actions.append(expandAllBtn, collapseAllBtn, collapseSep, collapseBtn);
    header.append(titleGroup, actions);

    // Compact real-time filter bar (REQ-16 AC2)
    const filterWrap = document.createElement("div");
    filterWrap.className = "prism-outline-filter";
    filterWrap.hidden = true;

    const filterBox = document.createElement("div");
    filterBox.className = "prism-outline-filter-box";
    filterBox.appendChild(createSearchSvg());

    const filterInput = document.createElement("input");
    filterInput.type = "search";
    filterInput.id = "prism-outline-filter-input";
    filterInput.className = "prism-outline-filter-input";
    filterInput.setAttribute(
      "data-i18n-placeholder",
      "mdnote-outline-search-placeholder",
    );
    filterInput.setAttribute("data-i18n-aria", "mdnote-outline-search-aria");
    filterInput.placeholder = t(
      "mdnote-outline-search-placeholder",
      undefined,
      "Filter headings…",
    );
    filterInput.setAttribute(
      "aria-label",
      t("mdnote-outline-search-aria", undefined, "Filter outline headings"),
    );
    filterInput.spellcheck = false;
    filterInput.autocomplete = "off";
    this.filterInputEl = filterInput;

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "prism-outline-filter-clear";
    clearBtn.title = "Clear filter (Esc)";
    clearBtn.setAttribute("aria-label", "Clear filter");
    clearBtn.hidden = true;
    clearBtn.appendChild(createClearSvg());
    this.filterClearBtn = clearBtn;

    filterBox.append(filterInput, clearBtn);
    filterWrap.appendChild(filterBox);
    this.filterWrapEl = filterWrap;

    const nav = document.createElement("nav");
    nav.className = "prism-outline-nav";
    nav.setAttribute("aria-label", "Document Headings");
    this.listEl = nav;

    this.sidebarEl.append(header, filterWrap, nav);
    this.renderHeadings();
  }

  private handleToggleClick = (): void => {
    this.toggleCollapsed();
  };

  private handleExpandAllClick = (): void => {
    this.expandAllBranches();
  };

  private handleCollapseAllClick = (): void => {
    this.collapseAllBranches();
  };

  private handleFilterInput = (): void => {
    this.setFilterQuery(this.filterInputEl?.value ?? "");
  };

  private handleFilterClearClick = (): void => {
    this.setFilterQuery("");
    this.filterInputEl?.focus();
  };

  private handleFilterKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (this.filterQuery.length > 0) {
        this.setFilterQuery("");
      } else {
        this.filterInputEl?.blur();
        this.onRequestEditorFocus?.();
      }
      return;
    }
    if (event.key === "Enter") {
      const firstMatch = findFirstMatchedOutlineNode(this.visibleRoots);
      if (firstMatch) {
        event.preventDefault();
        this.setActiveHeading(firstMatch.id);
        this.onSelectHeading(firstMatch.id);
      }
      return;
    }
    if (event.key === "ArrowDown") {
      const firstItem = this.getVisibleItemButtons()[0];
      if (firstItem) {
        event.preventDefault();
        firstItem.focus();
      }
    }
  };

  private handleResizerPointerDown = (event: PointerEvent): void => {
    if (!this.active || this.collapsed || event.button !== 0) {
      return;
    }
    event.preventDefault();
    this.isDragging = true;
    this.dragStartX = event.clientX;
    this.dragStartWidth = this.width;
    this.appEl.classList.add("is-resizing-outline");
    this.resizerEl.classList.add("is-active");
    try {
      this.resizerEl.setPointerCapture(event.pointerId);
    } catch {
      // Ignore pointer capture errors in synthetic test environments
    }
    window.addEventListener("pointermove", this.handlePointerMove);
    window.addEventListener("pointerup", this.handlePointerUp);
    window.addEventListener("pointercancel", this.handlePointerUp);
  };

  private handlePointerMove = (event: PointerEvent): void => {
    if (!this.isDragging) {
      return;
    }
    const delta = event.clientX - this.dragStartX;
    const nextWidth = clampSidebarWidth(this.dragStartWidth + delta);
    if (nextWidth !== this.width) {
      this.width = nextWidth;
      this.applySidebarStyles();
      this.onLayoutChange?.({
        width: this.width,
        collapsed: this.collapsed,
        committed: false,
      });
    }
  };

  private handlePointerUp = (): void => {
    if (!this.isDragging) {
      return;
    }
    this.isDragging = false;
    this.appEl.classList.remove("is-resizing-outline");
    this.resizerEl.classList.remove("is-active");
    window.removeEventListener("pointermove", this.handlePointerMove);
    window.removeEventListener("pointerup", this.handlePointerUp);
    window.removeEventListener("pointercancel", this.handlePointerUp);
    this.onLayoutChange?.({
      width: this.width,
      collapsed: this.collapsed,
      committed: true,
    });
  };

  private handleResizerDoubleClick = (): void => {
    if (!this.active) {
      return;
    }
    this.setWidth(STANDALONE_WINDOW_DEFAULTS.sidebarWidth);
  };

  private handleResizerKeyDown = (event: KeyboardEvent): void => {
    if (!this.active || this.collapsed) {
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      this.setWidth(this.width - 16);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      this.setWidth(this.width + 16);
    } else if (event.key === "Home") {
      event.preventDefault();
      this.setWidth(STANDALONE_WINDOW_DEFAULTS.sidebarMinWidth);
    } else if (event.key === "End") {
      event.preventDefault();
      this.setWidth(STANDALONE_WINDOW_DEFAULTS.sidebarMaxWidth);
    }
  };

  private handleWindowKeyDown = (event: KeyboardEvent): void => {
    if (!this.active) {
      return;
    }
    if (
      (event.metaKey || event.ctrlKey) &&
      event.shiftKey &&
      !event.altKey &&
      (event.key.toLowerCase() === "l" || event.code === "KeyL")
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.toggleCollapsed();
    }
  };

  private bindEvents(): void {
    this.expandAllBtn?.addEventListener("click", this.handleExpandAllClick);
    this.collapseAllBtn?.addEventListener("click", this.handleCollapseAllClick);
    this.collapseHeaderBtn?.addEventListener("click", this.handleToggleClick);
    this.filterInputEl?.addEventListener("input", this.handleFilterInput);
    this.filterInputEl?.addEventListener("keydown", this.handleFilterKeyDown);
    this.filterClearBtn?.addEventListener("click", this.handleFilterClearClick);
    for (const btn of this.toggleButtons) {
      btn.addEventListener("click", this.handleToggleClick);
    }
    this.resizerEl.addEventListener(
      "pointerdown",
      this.handleResizerPointerDown,
    );
    this.resizerEl.addEventListener("dblclick", this.handleResizerDoubleClick);
    this.resizerEl.addEventListener("keydown", this.handleResizerKeyDown);
    // Capture phase guarantees Ctrl/Cmd+Shift+L toggles the outline even when CodeMirror has focus
    window.addEventListener("keydown", this.handleWindowKeyDown, true);
  }

  private applySidebarStyles(): void {
    this.appEl.style.setProperty("--prism-outline-width", `${this.width}px`);
    this.resizerEl.setAttribute(
      "aria-valuemin",
      String(STANDALONE_WINDOW_DEFAULTS.sidebarMinWidth),
    );
    this.resizerEl.setAttribute(
      "aria-valuemax",
      String(STANDALONE_WINDOW_DEFAULTS.sidebarMaxWidth),
    );
    this.resizerEl.setAttribute("aria-valuenow", String(this.width));

    if (!this.active) {
      this.sidebarEl.hidden = true;
      this.resizerEl.hidden = true;
      this.sidebarEl.classList.remove("is-collapsed");
      delete this.appEl.dataset.outlineCollapsed;
      return;
    }

    this.sidebarEl.hidden = false;
    this.sidebarEl.classList.toggle("is-collapsed", this.collapsed);
    this.sidebarEl.setAttribute("aria-hidden", String(this.collapsed));
    this.appEl.dataset.outlineCollapsed = String(this.collapsed);
    this.resizerEl.hidden = this.collapsed;

    for (const btn of this.toggleButtons) {
      btn.setAttribute("aria-pressed", String(!this.collapsed));
      btn.classList.toggle("is-active", !this.collapsed);
      btn.title = this.collapsed
        ? "Show Outline Sidebar (Cmd/Ctrl+Shift+L)"
        : "Hide Outline Sidebar (Cmd/Ctrl+Shift+L)";
    }
  }

  private syncHeaderActionStates(): void {
    const branchIds = collectOutlineBranchIds(this.visibleRoots);
    const collapsedSet = this.getActiveCollapsedSet();
    let collapsedVisibleCount = 0;
    for (const id of branchIds) {
      if (collapsedSet.has(id)) {
        collapsedVisibleCount += 1;
      }
    }

    const hasBranches = branchIds.size > 0;
    if (this.expandAllBtn) {
      this.expandAllBtn.disabled = !hasBranches || collapsedVisibleCount === 0;
    }
    if (this.collapseAllBtn) {
      this.collapseAllBtn.disabled =
        !hasBranches || collapsedVisibleCount >= branchIds.size;
    }
  }

  setEnabled(enabled: boolean): void {
    if (this.active === enabled) {
      return;
    }
    this.active = enabled;
    this.applySidebarStyles();
  }

  isCollapsed(): boolean {
    return this.collapsed;
  }

  getWidth(): number {
    return this.width;
  }

  getLayoutState(): { width: number; collapsed: boolean } {
    return {
      width: this.width,
      collapsed: this.collapsed,
    };
  }

  /**
   * Restores persisted sidebar width and collapsed state silently without
   * triggering `onLayoutChange` or initial open/close transition flicker
   * (REQ-19 AC1).
   */
  applyPersistedLayout(layout: { width?: number; collapsed?: boolean }): void {
    const nextWidth =
      layout.width !== undefined ? clampSidebarWidth(layout.width) : this.width;
    const nextCollapsed =
      layout.collapsed !== undefined
        ? Boolean(layout.collapsed)
        : this.collapsed;
    if (nextWidth === this.width && nextCollapsed === this.collapsed) {
      return;
    }
    this.width = nextWidth;
    this.collapsed = nextCollapsed;
    const prevTransition = this.sidebarEl.style.transition;
    this.sidebarEl.style.transition = "none";
    this.applySidebarStyles();
    // Force layout flush so the instant state commits before restoring transitions
    void this.sidebarEl.offsetWidth;
    this.sidebarEl.style.transition = prevTransition;
  }

  getTreeRoots(): OutlineTreeNode[] {
    return this.treeRoots;
  }

  getFilterQuery(): string {
    return this.filterQuery;
  }

  setFilterQuery(query: string): void {
    if (this.filterQuery === query) {
      return;
    }
    this.filterQuery = query;
    this.filterCollapsedBranchIds.clear();
    if (this.filterInputEl && this.filterInputEl.value !== query) {
      this.filterInputEl.value = query;
    }
    if (this.filterClearBtn) {
      this.filterClearBtn.hidden = query.length === 0;
    }
    this.renderHeadings();
  }

  focusFilterInput(): void {
    if (!this.active) {
      return;
    }
    if (this.collapsed) {
      this.setCollapsed(false);
    }
    if (this.filterInputEl && !this.filterWrapEl?.hidden) {
      this.filterInputEl.focus();
      this.filterInputEl.select();
    }
  }

  resetForNewNote(): void {
    this.collapsedBranchIds.clear();
    this.filterCollapsedBranchIds.clear();
    this.filterQuery = "";
    if (this.filterInputEl) {
      this.filterInputEl.value = "";
    }
    if (this.filterClearBtn) {
      this.filterClearBtn.hidden = true;
    }
  }

  isBranchCollapsed(headingId: string): boolean {
    return this.getActiveCollapsedSet().has(headingId);
  }

  setBranchCollapsed(headingId: string, collapsed: boolean): void {
    const collapsedSet = this.getActiveCollapsedSet();
    const hasChanged = collapsed
      ? !collapsedSet.has(headingId)
      : collapsedSet.has(headingId);
    if (!hasChanged) {
      return;
    }
    if (collapsed) {
      collapsedSet.add(headingId);
    } else {
      collapsedSet.delete(headingId);
    }
    this.syncBranchDomState(headingId, collapsed);
    this.syncHeaderActionStates();
    this.syncActiveHighlights(false);
  }

  toggleBranch(headingId: string): void {
    const collapsedSet = this.getActiveCollapsedSet();
    this.setBranchCollapsed(headingId, !collapsedSet.has(headingId));
  }

  expandAllBranches(): void {
    const collapsedSet = this.getActiveCollapsedSet();
    if (collapsedSet.size === 0) {
      return;
    }
    const previous = Array.from(collapsedSet);
    collapsedSet.clear();
    for (const id of previous) {
      this.syncBranchDomState(id, false);
    }
    this.syncHeaderActionStates();
    this.syncActiveHighlights(false);
  }

  collapseAllBranches(): void {
    const collapsedSet = this.getActiveCollapsedSet();
    const branchIds = collectOutlineBranchIds(this.visibleRoots);
    for (const id of branchIds) {
      collapsedSet.add(id);
      this.syncBranchDomState(id, true);
    }
    this.syncHeaderActionStates();
    this.syncActiveHighlights(false);
  }

  setWidth(nextWidth: number): void {
    const clamped = clampSidebarWidth(nextWidth);
    if (clamped === this.width) {
      return;
    }
    this.width = clamped;
    this.applySidebarStyles();
    this.onLayoutChange?.({
      width: this.width,
      collapsed: this.collapsed,
      committed: true,
    });
  }

  setCollapsed(collapsed: boolean): void {
    if (this.collapsed === collapsed) {
      return;
    }
    const focusWasInsideSidebar =
      collapsed &&
      document.activeElement instanceof Node &&
      this.sidebarEl.contains(document.activeElement);
    this.collapsed = collapsed;
    this.applySidebarStyles();
    if (focusWasInsideSidebar) {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      this.onRequestEditorFocus?.();
    }
    this.onLayoutChange?.({
      width: this.width,
      collapsed: this.collapsed,
      committed: true,
    });
  }

  toggleCollapsed(): void {
    this.setCollapsed(!this.collapsed);
  }

  scheduleHeadingsUpdate(getHeadings: () => HeadingNode[]): void {
    if (!this.active) {
      return;
    }
    if (this.updateTimer !== null) {
      window.clearTimeout(this.updateTimer);
    }
    this.updateTimer = window.setTimeout(() => {
      this.updateTimer = null;
      this.setHeadings(getHeadings());
    }, OUTLINE_DEBOUNCE_MS);
  }

  setHeadings(headings: HeadingNode[]): void {
    if (this.updateTimer !== null) {
      window.clearTimeout(this.updateTimer);
      this.updateTimer = null;
    }
    const unchanged =
      this.listEl !== null &&
      this.listEl.childElementCount > 0 &&
      areOutlineHeadingsEqual(this.headings, headings);
    this.headings = headings;
    if (unchanged) {
      return;
    }
    this.treeRoots = buildOutlineTree(headings);

    // Prune collapsed IDs that are no longer branches in the updated tree
    const validBranchIds = collectOutlineBranchIds(this.treeRoots);
    for (const id of Array.from(this.collapsedBranchIds)) {
      if (!validBranchIds.has(id)) {
        this.collapsedBranchIds.delete(id);
      }
    }
    for (const id of Array.from(this.filterCollapsedBranchIds)) {
      if (!validBranchIds.has(id)) {
        this.filterCollapsedBranchIds.delete(id);
      }
    }

    if (
      this.activeHeadingId &&
      !headings.some((h) => h.id === this.activeHeadingId)
    ) {
      this.activeHeadingId = headings[0]?.id ?? null;
    } else if (!this.activeHeadingId && headings.length > 0) {
      this.activeHeadingId = headings[0].id;
    }

    this.renderHeadings();
  }

  setActiveHeading(headingId: string | null): void {
    if (this.activeHeadingId === headingId) {
      return;
    }
    this.activeHeadingId = headingId;
    this.syncActiveHighlights(true);
  }

  private syncBranchDomState(headingId: string, isCollapsed: boolean): void {
    if (!this.listEl) {
      return;
    }
    const li = Array.from(
      this.listEl.querySelectorAll<HTMLLIElement>(".prism-outline-li"),
    ).find((el) => el.dataset.headingId === headingId);
    if (!li) {
      return;
    }
    li.classList.toggle("is-branch-collapsed", isCollapsed);
    li.setAttribute("aria-expanded", String(!isCollapsed));
    const chevron = li.querySelector<HTMLButtonElement>(
      ":scope > .prism-outline-row > .prism-outline-chevron",
    );
    if (chevron) {
      chevron.setAttribute("aria-expanded", String(!isCollapsed));
      chevron.setAttribute(
        "aria-label",
        isCollapsed ? "Expand section" : "Collapse section",
      );
      chevron.title = isCollapsed ? "Expand section" : "Collapse section";
    }
    const childrenWrap = li.querySelector<HTMLElement>(
      ":scope > .prism-outline-children",
    );
    if (childrenWrap) {
      childrenWrap.setAttribute("aria-hidden", String(isCollapsed));
    }
  }

  private syncActiveHighlights(shouldScrollIntoView: boolean): void {
    if (!this.listEl) {
      return;
    }
    const { visibleTargetId, isCollapsedAncestor } =
      resolveVisibleActiveOutlineNode(
        this.visibleRoots,
        this.activeHeadingId,
        this.getActiveCollapsedSet(),
      );

    const items = this.listEl.querySelectorAll<HTMLButtonElement>(
      ".prism-outline-item",
    );
    let scrollTargetEl: HTMLButtonElement | null = null;
    for (const item of items) {
      const id = item.dataset.headingId ?? "";
      const isDirectActive =
        this.activeHeadingId !== null && id === this.activeHeadingId;
      const isAncestorActive =
        isCollapsedAncestor &&
        visibleTargetId !== null &&
        id === visibleTargetId;

      item.classList.toggle("is-active", isDirectActive);
      item.classList.toggle("is-active-ancestor", isAncestorActive);
      if (isDirectActive) {
        item.setAttribute("aria-current", "location");
      } else {
        item.removeAttribute("aria-current");
      }

      if (visibleTargetId !== null && id === visibleTargetId) {
        scrollTargetEl = item;
      }
    }

    if (shouldScrollIntoView && scrollTargetEl && !this.collapsed) {
      this.scrollItemIntoSidebarView(scrollTargetEl);
    }
  }

  private scrollItemIntoSidebarView(itemEl: HTMLElement): void {
    const nav = this.listEl;
    if (!nav) {
      return;
    }
    const navRect = nav.getBoundingClientRect();
    const itemRect = itemEl.getBoundingClientRect();
    // In headless/jsdom tests rects may be all zeros; still invoke scrollIntoView cleanly
    const hasLayout = navRect.height > 0 && itemRect.height > 0;
    if (
      !hasLayout ||
      itemRect.top < navRect.top + 8 ||
      itemRect.bottom > navRect.bottom - 8
    ) {
      itemEl.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    }
  }

  private getVisibleItemButtons(): HTMLButtonElement[] {
    if (!this.listEl) {
      return [];
    }
    const all = Array.from(
      this.listEl.querySelectorAll<HTMLButtonElement>(".prism-outline-item"),
    );
    return all.filter((btn) => {
      const ownerLi = btn.closest(".prism-outline-li");
      let ancestor = ownerLi?.parentElement?.closest(".prism-outline-li");
      while (ancestor) {
        if (ancestor.classList.contains("is-branch-collapsed")) {
          return false;
        }
        ancestor = ancestor.parentElement?.closest(".prism-outline-li");
      }
      return true;
    });
  }

  private handleTreeItemKeyDown(
    event: KeyboardEvent,
    node: FilteredOutlineTreeNode,
    btn: HTMLButtonElement,
  ): void {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const visible = this.getVisibleItemButtons();
      const idx = visible.indexOf(btn);
      if (idx === -1) {
        return;
      }
      if (
        event.key === "ArrowUp" &&
        idx === 0 &&
        this.filterInputEl &&
        !this.filterWrapEl?.hidden
      ) {
        this.filterInputEl.focus();
        return;
      }
      const nextIdx =
        event.key === "ArrowDown"
          ? Math.min(visible.length - 1, idx + 1)
          : Math.max(0, idx - 1);
      visible[nextIdx]?.focus();
      return;
    }

    const collapsedSet = this.getActiveCollapsedSet();
    if (event.key === "ArrowRight") {
      if (node.children.length > 0) {
        event.preventDefault();
        if (collapsedSet.has(node.id)) {
          this.setBranchCollapsed(node.id, false);
        } else {
          const firstChildId = node.children[0].id;
          const firstChildBtn = this.getVisibleItemButtons().find(
            (el) => el.dataset.headingId === firstChildId,
          );
          firstChildBtn?.focus();
        }
      }
      return;
    }

    if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (node.children.length > 0 && !collapsedSet.has(node.id)) {
        this.setBranchCollapsed(node.id, true);
      } else if (node.parentId) {
        const parentBtn = this.getVisibleItemButtons().find(
          (el) => el.dataset.headingId === node.parentId,
        );
        parentBtn?.focus();
      }
    }
  }

  private buildTreeList(
    nodes: readonly FilteredOutlineTreeNode[],
    isRoot: boolean,
    parentDepth = 0,
  ): HTMLUListElement {
    const collapsedSet = this.getActiveCollapsedSet();
    const ul = document.createElement("ul");
    ul.className = isRoot
      ? "prism-outline-list prism-outline-tree"
      : "prism-outline-list prism-outline-group";
    ul.setAttribute("role", isRoot ? "tree" : "group");
    if (isRoot) {
      ul.setAttribute("aria-label", "Document Outline");
    } else {
      ul.style.setProperty("--prism-outline-parent-depth", String(parentDepth));
    }

    for (const node of nodes) {
      const hasChildren = node.children.length > 0;
      const isBranchCollapsed = hasChildren && collapsedSet.has(node.id);

      const li = document.createElement("li");
      li.className = "prism-outline-li";
      li.dataset.headingId = node.id;
      li.dataset.depth = String(node.depth);
      li.setAttribute("role", "treeitem");
      li.setAttribute("aria-level", String(node.level));
      if (hasChildren) {
        li.classList.add("has-children");
        li.classList.toggle("is-branch-collapsed", isBranchCollapsed);
        li.setAttribute("aria-expanded", String(!isBranchCollapsed));
      }

      const row = document.createElement("div");
      row.className = "prism-outline-row";
      row.style.setProperty("--prism-outline-depth", String(node.depth));

      if (hasChildren) {
        const chevron = document.createElement("button");
        chevron.type = "button";
        chevron.className = "prism-outline-chevron";
        chevron.setAttribute("aria-expanded", String(!isBranchCollapsed));
        chevron.setAttribute(
          "aria-label",
          isBranchCollapsed ? "Expand section" : "Collapse section",
        );
        chevron.title = isBranchCollapsed
          ? "Expand section"
          : "Collapse section";
        chevron.tabIndex = -1;
        chevron.appendChild(createChevronSvg());
        chevron.addEventListener("click", (event) => {
          event.stopPropagation();
          this.toggleBranch(node.id);
        });
        row.appendChild(chevron);
      } else {
        const spacer = document.createElement("span");
        spacer.className = "prism-outline-leaf-spacer";
        spacer.setAttribute("aria-hidden", "true");
        row.appendChild(spacer);
      }

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `prism-outline-item prism-outline-lvl-${node.level}`;
      if (node.isContextAncestor) {
        btn.classList.add("is-context-ancestor");
      }
      btn.dataset.headingId = node.id;
      btn.dataset.level = String(node.level);
      btn.dataset.depth = String(node.depth);
      btn.title = node.text;

      const textSpan = document.createElement("span");
      textSpan.className = "prism-outline-item-text";
      appendHighlightedText(textSpan, node.text, node.matchRanges);
      btn.appendChild(textSpan);

      btn.addEventListener("click", () => {
        this.setActiveHeading(node.id);
        this.onSelectHeading(node.id);
      });
      btn.addEventListener("keydown", (event) => {
        this.handleTreeItemKeyDown(event, node, btn);
      });

      row.appendChild(btn);
      li.appendChild(row);

      if (hasChildren) {
        const childrenWrap = document.createElement("div");
        childrenWrap.className = "prism-outline-children";
        childrenWrap.setAttribute("aria-hidden", String(isBranchCollapsed));

        const childrenInner = document.createElement("div");
        childrenInner.className = "prism-outline-children-inner";
        childrenInner.appendChild(
          this.buildTreeList(node.children, false, node.depth),
        );

        childrenWrap.appendChild(childrenInner);
        li.appendChild(childrenWrap);
      }

      ul.appendChild(li);
    }

    return ul;
  }

  private renderHeadings(): void {
    const filtered = filterOutlineTree(this.treeRoots, this.filterQuery);
    this.visibleRoots = filtered.nodes;

    const hasHeadings = this.headings.length > 0;
    const isFiltering = filtered.query.length > 0;

    if (this.filterWrapEl) {
      this.filterWrapEl.hidden = !hasHeadings;
    }
    if (this.filterClearBtn) {
      this.filterClearBtn.hidden = this.filterQuery.length === 0;
    }
    if (this.headerCountEl) {
      this.headerCountEl.textContent = isFiltering
        ? `${filtered.matchCount}/${this.headings.length}`
        : String(this.headings.length);
      this.headerCountEl.classList.toggle("is-filtering", isFiltering);
      this.headerCountEl.title = isFiltering
        ? `Showing ${filtered.matchCount} of ${this.headings.length} headings`
        : `${this.headings.length} ${this.headings.length === 1 ? "heading" : "headings"}`;
    }

    this.syncHeaderActionStates();

    if (!this.listEl) {
      return;
    }
    const prevScrollTop = this.listEl.scrollTop;
    this.listEl.textContent = "";

    if (!hasHeadings) {
      const empty = document.createElement("div");
      empty.className = "prism-outline-empty";
      empty.appendChild(createEmptyOutlineIcon());

      const msg = document.createElement("p");
      msg.className = "prism-outline-empty-message";
      msg.append(document.createTextNode("No headings yet — add "));
      const code = document.createElement("code");
      code.textContent = "# Heading";
      msg.append(code, document.createTextNode(" to build an outline"));

      empty.appendChild(msg);
      this.listEl.appendChild(empty);
      return;
    }

    if (this.visibleRoots.length === 0) {
      const noMatch = document.createElement("div");
      noMatch.className = "prism-outline-empty prism-outline-no-match";

      const msg = document.createElement("p");
      msg.className = "prism-outline-empty-message";
      msg.textContent = `No headings match “${filtered.query}”`;

      const clearAction = document.createElement("button");
      clearAction.type = "button";
      clearAction.className = "prism-outline-clear-filter-btn";
      clearAction.textContent = "Clear filter";
      clearAction.addEventListener("click", () => {
        this.setFilterQuery("");
        this.filterInputEl?.focus();
      });

      noMatch.append(msg, clearAction);
      this.listEl.appendChild(noMatch);
      return;
    }

    this.listEl.appendChild(this.buildTreeList(this.visibleRoots, true));
    this.listEl.scrollTop = isFiltering ? 0 : prevScrollTop;
    this.syncActiveHighlights(false);
  }

  destroy(): void {
    if (this.updateTimer !== null) {
      window.clearTimeout(this.updateTimer);
      this.updateTimer = null;
    }
    this.handlePointerUp();
    this.expandAllBtn?.removeEventListener("click", this.handleExpandAllClick);
    this.collapseAllBtn?.removeEventListener(
      "click",
      this.handleCollapseAllClick,
    );
    this.collapseHeaderBtn?.removeEventListener(
      "click",
      this.handleToggleClick,
    );
    this.filterInputEl?.removeEventListener("input", this.handleFilterInput);
    this.filterInputEl?.removeEventListener(
      "keydown",
      this.handleFilterKeyDown,
    );
    this.filterClearBtn?.removeEventListener(
      "click",
      this.handleFilterClearClick,
    );
    for (const btn of this.toggleButtons) {
      btn.removeEventListener("click", this.handleToggleClick);
    }
    this.resizerEl.removeEventListener(
      "pointerdown",
      this.handleResizerPointerDown,
    );
    this.resizerEl.removeEventListener(
      "dblclick",
      this.handleResizerDoubleClick,
    );
    this.resizerEl.removeEventListener("keydown", this.handleResizerKeyDown);
    window.removeEventListener("keydown", this.handleWindowKeyDown, true);
  }
}
