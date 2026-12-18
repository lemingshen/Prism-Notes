import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import type { HeadingNode } from "../shared/types";
import { slugifyHeading } from "./markdown/renderer";

export interface SmoothScrollOptions {
  /** Pixels of breathing room above the target line. Defaults to 28. */
  topOffset?: number;
  /** Whether to pulse a subtle highlight on the destination line. Defaults to true. */
  highlight?: boolean;
  /** Whether to move the editor caret to the destination line. Defaults to false. */
  select?: boolean;
  /** Whether to place keyboard focus on the editor without aborting smooth scroll. Defaults to false. */
  focus?: boolean;
}

interface FlashState {
  pos: number;
  seq: number;
}

export const flashLineEffect = StateEffect.define<FlashState | null>();

export const jumpHighlightField = StateField.define<{
  flash: FlashState | null;
  decorations: DecorationSet;
}>({
  create() {
    return { flash: null, decorations: Decoration.none };
  },
  update(value, tr) {
    let nextFlash = value.flash;
    let changed = false;

    for (const effect of tr.effects) {
      if (effect.is(flashLineEffect)) {
        nextFlash = effect.value;
        changed = true;
      }
    }

    if (!changed && nextFlash && tr.docChanged) {
      nextFlash = {
        pos: tr.changes.mapPos(nextFlash.pos),
        seq: nextFlash.seq,
      };
      changed = true;
    }

    if (!changed) {
      return value;
    }

    if (!nextFlash || tr.state.doc.length === 0) {
      return { flash: null, decorations: Decoration.none };
    }

    const clamped = Math.max(0, Math.min(nextFlash.pos, tr.state.doc.length));
    const line = tr.state.doc.lineAt(clamped);
    const variant =
      nextFlash.seq % 2 === 0
        ? "cm-md-jump-highlight cm-md-jump-highlight-a"
        : "cm-md-jump-highlight cm-md-jump-highlight-b";
    return {
      flash: nextFlash,
      decorations: Decoration.set([
        Decoration.line({ class: variant }).range(line.from),
      ]),
    };
  },
  provide(field) {
    return EditorView.decorations.from(field, (v) => v.decorations);
  },
});

interface ActiveScrollJob {
  cancel: () => void;
}

const activeScrollJobs = new WeakMap<EditorView, ActiveScrollJob>();
const scrollSettleUntil = new WeakMap<EditorView, number>();
const activeFlashTimers = new WeakMap<EditorView, number>();
let globalFlashSeq = 0;

function easeOutQuart(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv * inv;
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

export function triggerLineHighlight(view: EditorView, pos: number): void {
  const prevTimer = activeFlashTimers.get(view);
  if (prevTimer !== undefined) {
    window.clearTimeout(prevTimer);
    activeFlashTimers.delete(view);
  }

  const clamped = Math.max(0, Math.min(pos, view.state.doc.length));
  globalFlashSeq += 1;
  const seq = globalFlashSeq;
  view.dispatch({
    effects: flashLineEffect.of({ pos: clamped, seq }),
  });

  const timerId = window.setTimeout(() => {
    activeFlashTimers.delete(view);
    if (!view.dom.isConnected) {
      return;
    }
    const current = view.state.field(jumpHighlightField, false)?.flash;
    if (current?.seq === seq) {
      view.dispatch({ effects: flashLineEffect.of(null) });
    }
  }, 1150);
  activeFlashTimers.set(view, timerId);
}

export function isSmoothScrolling(view: EditorView): boolean {
  if (activeScrollJobs.has(view)) {
    return true;
  }
  const until = scrollSettleUntil.get(view);
  return until !== undefined && performance.now() < until;
}

export function clearSmoothScrollSettle(view: EditorView): void {
  scrollSettleUntil.delete(view);
}

export function cancelSmoothScroll(view: EditorView): void {
  activeScrollJobs.get(view)?.cancel();
  activeScrollJobs.delete(view);
  scrollSettleUntil.delete(view);
  const timerId = activeFlashTimers.get(view);
  if (timerId !== undefined) {
    window.clearTimeout(timerId);
    activeFlashTimers.delete(view);
  }
}

/**
 * Smoothly glides the CodeMirror scroller to a document offset using
 * ease-out quartic interpolation, canceling immediately on user scroll
 * interaction and optionally pulsing a subtle highlight on arrival.
 */
export function smoothScrollToPos(
  view: EditorView,
  pos: number,
  options: SmoothScrollOptions = {},
): void {
  const {
    topOffset = 28,
    highlight = true,
    select = false,
    focus = false,
  } = options;
  const clamped = Math.max(0, Math.min(pos, view.state.doc.length));
  const scroller = view.scrollDOM;

  // Cancel any in-flight scroll animation on this view
  activeScrollJobs.get(view)?.cancel();
  activeScrollJobs.delete(view);

  if (select) {
    view.dispatch({
      selection: { anchor: clamped },
    });
  }

  if (focus) {
    try {
      view.contentDOM.focus({ preventScroll: true });
    } catch {
      view.focus();
    }
  }

  const computeTargetTop = (): number => {
    try {
      const block = view.lineBlockAt(clamped);
      const maxScroll = Math.max(
        0,
        scroller.scrollHeight - scroller.clientHeight,
      );
      const paddingTop =
        Number.parseFloat(
          window.getComputedStyle(view.contentDOM).paddingTop,
        ) || 0;
      const rawTarget = block.top + paddingTop - topOffset;
      return Math.max(0, Math.min(rawTarget, maxScroll));
    } catch {
      return scroller.scrollTop;
    }
  };

  const startTop = scroller.scrollTop;
  const initialTarget = computeTargetTop();
  const distance = initialTarget - startTop;

  if (prefersReducedMotion() || Math.abs(distance) < 2) {
    scrollSettleUntil.set(view, performance.now() + 140);
    scroller.scrollTop = initialTarget;
    if (highlight) {
      triggerLineHighlight(view, clamped);
    }
    return;
  }

  const durationMs = Math.min(
    520,
    Math.max(240, Math.abs(distance) * 0.28 + 190),
  );
  const startTime = performance.now();
  let rafId: number | null = null;
  let cancelled = false;
  let highlighted = false;

  const cleanupListeners = (): void => {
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
    cleanupListeners();
    if (activeScrollJobs.get(view)?.cancel === cancel) {
      activeScrollJobs.delete(view);
    }
  };

  const onUserInterrupt = (): void => {
    scrollSettleUntil.delete(view);
    cancel();
  };

  scroller.addEventListener("wheel", onUserInterrupt, { passive: true });
  scroller.addEventListener("touchstart", onUserInterrupt, { passive: true });
  scroller.addEventListener("pointerdown", onUserInterrupt, { passive: true });
  activeScrollJobs.set(view, { cancel });

  const step = (now: number): void => {
    if (cancelled || !view.dom.isConnected) {
      cancel();
      return;
    }

    const elapsed = now - startTime;
    const progress = Math.min(1, elapsed / durationMs);
    const eased = easeOutQuart(progress);
    const liveTarget = computeTargetTop();
    scroller.scrollTop = startTop + (liveTarget - startTop) * eased;

    if (highlight && !highlighted && progress >= 0.72) {
      highlighted = true;
      triggerLineHighlight(view, clamped);
    }

    if (progress < 1) {
      rafId = window.requestAnimationFrame(step);
    } else {
      scrollSettleUntil.set(view, performance.now() + 140);
      scroller.scrollTop = computeTargetTop();
      if (highlight && !highlighted) {
        highlighted = true;
        triggerLineHighlight(view, clamped);
      }
      cancel();
    }
  };

  rafId = window.requestAnimationFrame(step);
}

/**
 * Resolves a Markdown `#anchor` fragment against extracted document headings,
 * supporting exact slugs, case-insensitive matches, URL-encoded CJK fragments,
 * and raw heading text slugs.
 */
export function findHeadingByAnchor(
  headings: HeadingNode[],
  rawAnchor: string,
): HeadingNode | null {
  const fragment = rawAnchor.replace(/^#/, "").trim();
  if (!fragment) {
    return null;
  }

  let decoded = fragment;
  try {
    decoded = decodeURIComponent(fragment);
  } catch {
    // Keep raw fragment if malformed percent-encoding
  }

  const lower = decoded.toLowerCase();
  const slugged = slugifyHeading(decoded);

  return (
    headings.find((h) => h.id === decoded) ??
    headings.find((h) => h.id.toLowerCase() === lower) ??
    headings.find((h) => h.id === slugged) ??
    headings.find((h) => slugifyHeading(h.text) === slugged) ??
    null
  );
}
