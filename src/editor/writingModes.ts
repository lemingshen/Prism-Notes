import {
  StateEffect,
  Transaction,
  type Extension,
  type Text,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { parseMarkdownBlocks, type MarkdownBlock } from "./markdown/blocks";
import { isSmoothScrolling } from "./smoothScroll";

export interface ActiveFocusRange {
  /** Inclusive 1-based start line */
  startLine: number;
  /** Inclusive 1-based end line */
  endLine: number;
  /** Start document offset of `startLine` */
  from: number;
  /** End document offset of `endLine` */
  to: number;
}

const cachedBlocksByDoc = new WeakMap<Text, MarkdownBlock[]>();

function getCachedBlocks(doc: Text): MarkdownBlock[] {
  let blocks = cachedBlocksByDoc.get(doc);
  if (!blocks) {
    blocks = parseMarkdownBlocks(doc);
    cachedBlocksByDoc.set(doc, blocks);
  }
  return blocks;
}

/**
 * Resolves the active paragraph or Markdown block range enclosing the current
 * selection for Typora-style Focus Mode (REQ-18 AC1). Contiguous non-blank
 * paragraph lines are grouped into a single paragraph so soft-wrapped prose
 * stays uniformly illuminated at 100% contrast while all other blocks dim to 30%.
 */
export function findActiveFocusRange(
  doc: Text,
  selFrom: number,
  selTo: number,
): ActiveFocusRange {
  const docLen = doc.length;
  const clampedFrom = Math.max(0, Math.min(selFrom, docLen));
  const clampedTo = Math.max(clampedFrom, Math.min(selTo, docLen));
  const selStartLine = doc.lineAt(clampedFrom).number;
  const selEndLine = doc.lineAt(clampedTo).number;

  const blocks = getCachedBlocks(doc);
  let firstIdx = -1;
  let lastIdx = -1;

  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i];
    if (b.endLine < selStartLine) {
      continue;
    }
    if (b.startLine > selEndLine) {
      break;
    }
    if (firstIdx === -1) {
      firstIdx = i;
    }
    lastIdx = i;
  }

  if (firstIdx === -1) {
    const sLine = doc.line(selStartLine);
    const eLine = doc.line(selEndLine);
    return {
      startLine: selStartLine,
      endLine: selEndLine,
      from: sLine.from,
      to: eLine.to,
    };
  }

  // Merge contiguous paragraph lines (no blank line between them) into one Typora paragraph
  while (
    firstIdx > 0 &&
    blocks[firstIdx].kind === "paragraph" &&
    blocks[firstIdx - 1].kind === "paragraph" &&
    blocks[firstIdx - 1].endLine + 1 === blocks[firstIdx].startLine
  ) {
    firstIdx -= 1;
  }
  while (
    lastIdx + 1 < blocks.length &&
    blocks[lastIdx].kind === "paragraph" &&
    blocks[lastIdx + 1].kind === "paragraph" &&
    blocks[lastIdx].endLine + 1 === blocks[lastIdx + 1].startLine
  ) {
    lastIdx += 1;
  }

  const startLine = Math.min(selStartLine, blocks[firstIdx].startLine);
  const endLine = Math.max(selEndLine, blocks[lastIdx].endLine);
  const sLine = doc.line(startLine);
  const eLine = doc.line(endLine);

  return {
    startLine,
    endLine,
    from: sLine.from,
    to: eLine.to,
  };
}

const activeFocusLineDeco = Decoration.line({ class: "prism-focus-active" });

function buildFocusDecorations(
  view: EditorView,
  range: ActiveFocusRange,
): DecorationSet {
  const doc = view.state.doc;
  const decos = [];
  const seenLines = new Set<number>();

  for (const vis of view.visibleRanges) {
    const visStartLine = doc.lineAt(vis.from).number;
    const visEndLine = doc.lineAt(vis.to).number;
    const start = Math.max(range.startLine, visStartLine);
    const end = Math.min(range.endLine, visEndLine);
    for (let ln = start; ln <= end; ln += 1) {
      if (seenLines.has(ln)) {
        continue;
      }
      seenLines.add(ln);
      const line = doc.line(ln);
      decos.push(activeFocusLineDeco.range(line.from));
    }
  }

  return Decoration.set(decos, true);
}

function syncFocusActiveBlockWidgets(
  view: EditorView,
  range: ActiveFocusRange,
  clickedWidgetEl: HTMLElement | null = null,
): void {
  const children = view.contentDOM.children;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i] as HTMLElement;
    if (
      !child.classList.contains("prism-live-block-wrap") &&
      !child.classList.contains("prism-live-image")
    ) {
      continue;
    }
    let isActive = clickedWidgetEl !== null && child === clickedWidgetEl;
    if (!isActive) {
      try {
        const pos = view.posAtDOM(child, 0);
        if (pos >= range.from && pos <= range.to) {
          isActive = true;
        }
      } catch {
        // Ignore unmeasured DOM nodes during teardown or jsdom
      }
    }
    child.classList.toggle("prism-focus-active", isActive);
  }
}

function clearFocusActiveBlockWidgets(view: EditorView): void {
  const children = view.contentDOM.children;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i] as HTMLElement;
    child.classList.remove("prism-focus-active");
  }
}

const setClickedFocusRangeEffect = StateEffect.define<{
  range: ActiveFocusRange;
  widgetEl: HTMLElement;
} | null>();

/**
 * CodeMirror 6 Focus Mode extension (REQ-18 AC1):
 * Tags active paragraph/block lines and block widgets with `.prism-focus-active`
 * so CSS keeps them at 100% contrast while all non-active blocks dim to 30%.
 * Clicking a rendered block widget (table, code, math, diagram, image) also
 * illuminates that widget cleanly without unfolding raw Markdown.
 */
export function createFocusModeExtension(): Extension {
  return ViewPlugin.fromClass(
    class FocusModePlugin {
      decorations: DecorationSet;
      private activeRange: ActiveFocusRange;
      private clickedWidgetRange: ActiveFocusRange | null = null;
      private clickedWidgetEl: HTMLElement | null = null;
      private widgetRafId: number | null = null;
      private view: EditorView;

      private handleContentMouseDown = (event: MouseEvent): void => {
        const target = event.target as HTMLElement | null;
        const widgetEl = target?.closest<HTMLElement>(
          ".prism-live-block-wrap, .prism-live-image",
        );
        if (!widgetEl || !this.view.contentDOM.contains(widgetEl)) {
          return;
        }
        try {
          const pos = this.view.posAtDOM(widgetEl, 0);
          const range = findActiveFocusRange(this.view.state.doc, pos, pos);
          this.view.dispatch({
            effects: setClickedFocusRangeEffect.of({ range, widgetEl }),
          });
        } catch {
          // Ignore unmeasured DOM nodes
        }
      };

      constructor(view: EditorView) {
        this.view = view;
        const sel = view.state.selection.main;
        this.activeRange = findActiveFocusRange(
          view.state.doc,
          sel.from,
          sel.to,
        );
        this.decorations = buildFocusDecorations(view, this.activeRange);
        // Capture-phase listener fires even for block widgets whose ignoreEvent() returns true
        view.contentDOM.addEventListener(
          "mousedown",
          this.handleContentMouseDown,
          true,
        );
        this.scheduleWidgetSync();
      }

      private scheduleWidgetSync(): void {
        if (this.widgetRafId !== null) {
          window.cancelAnimationFrame(this.widgetRafId);
        }
        this.widgetRafId = window.requestAnimationFrame(() => {
          this.widgetRafId = null;
          if (this.view.dom.isConnected) {
            syncFocusActiveBlockWidgets(
              this.view,
              this.activeRange,
              this.clickedWidgetEl,
            );
          }
        });
      }

      update(update: ViewUpdate): void {
        let clickedEffectHandled = false;
        for (const tr of update.transactions) {
          for (const effect of tr.effects) {
            if (effect.is(setClickedFocusRangeEffect)) {
              this.clickedWidgetRange = effect.value?.range ?? null;
              this.clickedWidgetEl = effect.value?.widgetEl ?? null;
              clickedEffectHandled = true;
            }
          }
        }
        if (
          update.docChanged ||
          (update.selectionSet && !clickedEffectHandled)
        ) {
          this.clickedWidgetRange = null;
          this.clickedWidgetEl = null;
        }
        if (
          !clickedEffectHandled &&
          !update.docChanged &&
          !update.selectionSet &&
          !update.viewportChanged
        ) {
          return;
        }
        if (this.clickedWidgetRange) {
          this.activeRange = this.clickedWidgetRange;
        } else {
          const sel = update.state.selection.main;
          this.activeRange = findActiveFocusRange(
            update.state.doc,
            sel.from,
            sel.to,
          );
        }
        this.decorations = buildFocusDecorations(update.view, this.activeRange);
        this.scheduleWidgetSync();
      }

      destroy(): void {
        this.view.contentDOM.removeEventListener(
          "mousedown",
          this.handleContentMouseDown,
          true,
        );
        if (this.widgetRafId !== null) {
          window.cancelAnimationFrame(this.widgetRafId);
          this.widgetRafId = null;
        }
        clearFocusActiveBlockWidgets(this.view);
      }
    },
    {
      decorations: (plugin) => plugin.decorations,
    },
  );
}

interface ActiveTypewriterJob {
  cancel: () => void;
}

const activeTypewriterJobs = new WeakMap<EditorView, ActiveTypewriterJob>();

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function prefersReducedMotion(): boolean {
  try {
    return Boolean(
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches,
    );
  } catch {
    return false;
  }
}

export function cancelTypewriterScroll(view: EditorView): void {
  activeTypewriterJobs.get(view)?.cancel();
  activeTypewriterJobs.delete(view);
}

/**
 * Computes the ideal `scrollTop` to vertically center the caret's active line
 * in the editor viewport for Typewriter Mode (REQ-18 AC2).
 */
export function computeTypewriterTargetScrollTop(
  view: EditorView,
  pos: number,
): number | null {
  const scroller = view.scrollDOM;
  const viewportHeight = scroller.clientHeight;
  if (viewportHeight <= 0) {
    return null;
  }
  const maxScroll = Math.max(0, scroller.scrollHeight - viewportHeight);
  const clamped = Math.max(0, Math.min(pos, view.state.doc.length));

  const canMeasureRanges =
    typeof Range !== "undefined" &&
    typeof Range.prototype.getClientRects === "function";

  if (canMeasureRanges) {
    try {
      const coords = view.coordsAtPos(clamped);
      const scrollerRect = scroller.getBoundingClientRect();
      if (coords && scrollerRect.height > 0) {
        const caretMid = (coords.top + coords.bottom) / 2;
        const viewportMid = scrollerRect.top + scrollerRect.height / 2;
        const rawTarget = scroller.scrollTop + (caretMid - viewportMid);
        return Math.max(0, Math.min(Math.round(rawTarget), maxScroll));
      }
    } catch {
      // Fall back to lineBlockAt below
    }
  }

  try {
    const block = view.lineBlockAt(clamped);
    const paddingTop =
      Number.parseFloat(window.getComputedStyle(view.contentDOM).paddingTop) ||
      0;
    const lineMid = paddingTop + block.top + block.height / 2;
    const rawTarget = lineMid - viewportHeight / 2;
    return Math.max(0, Math.min(Math.round(rawTarget), maxScroll));
  } catch {
    return null;
  }
}

/**
 * Vertically centers the active editing line in the viewport with a subtle,
 * user-interruptible glide (or instant alignment for rapid typing / reduced motion).
 */
export function centerActiveLineInViewport(
  view: EditorView,
  options: { instant?: boolean } = {},
): boolean {
  if (isSmoothScrolling(view)) {
    return false;
  }
  const head = view.state.selection.main.head;
  const target = computeTypewriterTargetScrollTop(view, head);
  if (target === null) {
    return false;
  }

  const scroller = view.scrollDOM;
  const startTop = scroller.scrollTop;
  const distance = target - startTop;
  if (Math.abs(distance) < 2) {
    return false;
  }

  cancelTypewriterScroll(view);

  if (options.instant || prefersReducedMotion() || Math.abs(distance) <= 6) {
    scroller.scrollTop = target;
    return true;
  }

  const durationMs = Math.min(
    180,
    Math.max(90, Math.abs(distance) * 0.25 + 80),
  );
  const startTime = performance.now();
  let rafId: number | null = null;
  let cancelled = false;

  const cleanup = (): void => {
    scroller.removeEventListener("wheel", onUserInterrupt);
    scroller.removeEventListener("touchstart", onUserInterrupt);
    scroller.removeEventListener("pointerdown", onUserInterrupt);
  };

  const cancel = (): void => {
    if (cancelled) {
      return;
    }
    cancelled = true;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    cleanup();
    if (activeTypewriterJobs.get(view)?.cancel === cancel) {
      activeTypewriterJobs.delete(view);
    }
  };

  const onUserInterrupt = (): void => {
    cancel();
  };

  scroller.addEventListener("wheel", onUserInterrupt, { passive: true });
  scroller.addEventListener("touchstart", onUserInterrupt, { passive: true });
  scroller.addEventListener("pointerdown", onUserInterrupt, { passive: true });
  activeTypewriterJobs.set(view, { cancel });

  const step = (now: number): void => {
    if (cancelled || !view.dom.isConnected) {
      cancel();
      return;
    }
    const progress = Math.min(1, (now - startTime) / durationMs);
    const eased = easeOutCubic(progress);
    scroller.scrollTop = startTop + distance * eased;
    if (progress < 1) {
      rafId = window.requestAnimationFrame(step);
    } else {
      scroller.scrollTop = target;
      cancel();
    }
  };

  rafId = window.requestAnimationFrame(step);
  return true;
}

/**
 * CodeMirror 6 Typewriter Mode extension (REQ-18 AC2):
 * Keeps the active editing line vertically centered in the viewport during typing
 * and caret navigation while respecting remote sync updates (REQ-17 AC2) and
 * free mouse-wheel scrolling.
 */
export function createTypewriterModeExtension(): Extension {
  return ViewPlugin.fromClass(
    class TypewriterModePlugin {
      private pendingRafId: number | null = null;
      private lastKeystrokeAt = 0;
      private view: EditorView;

      constructor(view: EditorView) {
        this.view = view;
      }

      update(update: ViewUpdate): void {
        if (!update.docChanged && !update.selectionSet) {
          return;
        }
        // Never hijack scroll on remote multi-window sync transactions (REQ-17 AC2)
        if (
          update.transactions.some((tr) => tr.annotation(Transaction.remote))
        ) {
          return;
        }
        // Only recenter when editing or during focused keyboard caret navigation;
        // never scroll out from under the mouse during pointer drag-selections.
        if (!update.docChanged) {
          if (!update.view.hasFocus) {
            return;
          }
          const isPointerSelect = update.transactions.some((tr) =>
            tr.isUserEvent("select.pointer"),
          );
          if (isPointerSelect || !update.state.selection.main.empty) {
            return;
          }
        }

        const now = performance.now();
        const isRapidTyping =
          update.docChanged && now - this.lastKeystrokeAt < 180;
        if (update.docChanged) {
          this.lastKeystrokeAt = now;
        }

        if (this.pendingRafId !== null) {
          window.cancelAnimationFrame(this.pendingRafId);
        }
        this.pendingRafId = window.requestAnimationFrame(() => {
          this.pendingRafId = null;
          if (!this.view.dom.isConnected) {
            return;
          }
          centerActiveLineInViewport(this.view, { instant: isRapidTyping });
        });
      }

      destroy(): void {
        if (this.pendingRafId !== null) {
          window.cancelAnimationFrame(this.pendingRafId);
          this.pendingRafId = null;
        }
        cancelTypewriterScroll(this.view);
      }
    },
  );
}
