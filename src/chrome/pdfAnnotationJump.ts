import {
  parseZoteroPdfDeepLink,
  stripHighlightColorFromPdfUri,
  type ParsedZoteroPdfDeepLink,
} from "../shared/pdfAnnotations";

function resolveLocalizedPdfJumpToast(
  messageId: string,
  fallback: string,
  args?: Record<string, string | number | null>,
): string {
  try {
    const runtimeAddon = (
      globalThis as unknown as {
        addon?: {
          data?: {
            config?: { addonRef?: string };
            locale?: {
              resolveMessage?: (
                id: string,
                args?: Record<string, string | number | null>,
              ) => string | null;
              current?: {
                formatMessagesSync?: (
                  ids: Array<{
                    id: string;
                    args?: Record<string, string | number | null>;
                  }>,
                ) => Array<{ value?: string } | undefined>;
              };
            };
          };
        };
      }
    ).addon;
    const direct = runtimeAddon?.data?.locale?.resolveMessage?.(
      messageId,
      args,
    );
    if (direct) {
      return direct;
    }
    const prefix = runtimeAddon?.data?.config?.addonRef;
    const l10n = runtimeAddon?.data?.locale?.current;
    if (prefix && typeof l10n?.formatMessagesSync === "function") {
      const prefixedId = `${prefix}-${messageId}`;
      const formatted = l10n.formatMessagesSync([{ id: prefixedId, args }])[0]
        ?.value;
      if (formatted && formatted !== prefixedId) {
        return formatted;
      }
    }
  } catch {
    // Fall back gracefully when Localization is not initialized
  }
  return fallback;
}

function formatPdfNotFoundToast(): string {
  return resolveLocalizedPdfJumpToast(
    "mdnote-pdf-jump-not-found",
    "Source PDF attachment not found",
  );
}

function formatAnnotationDeletedToast(page: string): string {
  return resolveLocalizedPdfJumpToast(
    "mdnote-pdf-jump-ann-deleted",
    `Original annotation was deleted; jumped to page ${page}.`,
    { page },
  );
}

export type PdfJumpStatus =
  | "jumped"
  | "annotation-deleted"
  | "attachment-missing"
  | "external-reader"
  | "invalid-uri";

export interface PdfJumpToast {
  message: string;
  tone: "info" | "warning" | "error";
}

export interface PdfJumpOutcome {
  ok: boolean;
  status: PdfJumpStatus;
  page?: number;
  selectedParentItemId?: number;
  toast?: PdfJumpToast;
}

export interface PdfJumpContextNote {
  parentID?: number | false | null;
  libraryID?: number;
}

export interface PdfJumpOptions {
  contextNoteItem?: PdfJumpContextNote | null;
  /**
   * When true (e.g. triggered from a detached standalone window that may fall
   * behind Zotero's PDF window on focus), also show a subtle non-intrusive
   * toast overlay inside the PDF reader viewport for fallback notifications.
   */
  showReaderOverlayToast?: boolean;
}

export interface PdfViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SmoothScrollPlan {
  mode: "noop" | "direct" | "runway";
  runwayTop?: number;
  targetTop: number;
  durationMs: number;
}

interface PdfAnnotationPosition {
  pageIndex?: number;
  rects?: number[][];
  paths?: number[][];
}

interface ReaderAnnotationRecord {
  id?: string;
  type?: string;
  color?: string;
  position?: PdfAnnotationPosition;
  pageLabel?: string;
}

interface PdfPageLike {
  div?: HTMLElement | null;
  viewport?: {
    convertToViewportPoint?: (x: number, y: number) => [number, number];
  } | null;
}

interface PdfViewerApplicationLike {
  pdfViewer?: {
    _pages?: PdfPageLike[];
    scrollPageIntoView?: (opts: { pageNumber: number }) => void;
  };
}

interface PdfViewerIframeWindow extends Window {
  PDFViewerApplication?: PdfViewerApplicationLike;
  wrappedJSObject?: {
    PDFViewerApplication?: PdfViewerApplicationLike;
  };
}

function getPdfViewerApplication(
  pdfWin: PdfViewerIframeWindow | null | undefined,
): PdfViewerApplicationLike | undefined {
  if (!pdfWin) {
    return undefined;
  }
  return (
    pdfWin.wrappedJSObject?.PDFViewerApplication ?? pdfWin.PDFViewerApplication
  );
}

function cloneValueForWindow<T>(
  value: T,
  targetWin: Window | null | undefined,
): T {
  if (!targetWin) {
    return value;
  }
  try {
    const cu = (
      globalThis as unknown as {
        Components?: {
          utils?: {
            cloneInto?: (obj: unknown, scope: unknown) => unknown;
          };
        };
      }
    ).Components?.utils;
    if (typeof cu?.cloneInto === "function") {
      return cu.cloneInto(value, targetWin) as T;
    }
  } catch {
    // Fall back to direct value in non-Gecko / unit test environments
  }
  return value;
}

interface InternalPdfViewLike {
  _iframeWindow?: PdfViewerIframeWindow | null;
  _annotations?: ReaderAnnotationRecord[];
  getPositionBoundingViewRect?: (
    position: PdfAnnotationPosition,
  ) => [number, number, number, number];
  navigate?: (
    location: Record<string, unknown>,
    options?: Record<string, unknown>,
  ) => Promise<void> | void;
}

interface InternalReaderLike {
  _state?: {
    annotations?: ReaderAnnotationRecord[];
  };
  _primaryView?: InternalPdfViewLike | null;
  _lastView?: InternalPdfViewLike | null;
  setSelectedAnnotations?: (ids: string[], triggeredFromView?: boolean) => void;
  navigate?: (
    location: Record<string, unknown>,
    options?: Record<string, unknown>,
  ) => Promise<void> | void;
}

interface ZoteroReaderInstance {
  itemID?: number;
  tabID?: string;
  _isTabClosed?: boolean;
  _window?:
    | (Window & {
        Zotero_Tabs?: {
          select?: (tabID: string, skipHistory?: boolean) => void;
          getTabIDByItemID?: (itemID: number) => string | undefined;
        };
      })
    | null;
  _iframeWindow?: Window | null;
  _internalReader?: InternalReaderLike | null;
  _initPromise?: Promise<unknown>;
  navigate?: (location: Record<string, unknown>) => Promise<void> | void;
}

interface ZoteroReaderGlobal {
  _readers?: ZoteroReaderInstance[];
  open?: (
    itemID: number,
    location?: Record<string, unknown> | null,
    options?: Record<string, unknown>,
  ) => Promise<unknown>;
}

const PDF_BLINK_STYLE_ID = "prism-pdf-blink-style";
const SIDEBAR_BLINK_STYLE_ID = "prism-pdf-sidebar-blink-style";
const PDF_TOAST_STYLE_ID = "prism-pdf-toast-style";
const PDF_BLINK_LAYER_CLASS = "prism-pdf-blink-layer";
const SIDEBAR_BLINK_CLASS = "prism-sidebar-annotation-blink";
const PDF_TOAST_CLASS = "prism-pdf-viewport-toast";
const BLINK_DURATION_MS = 2150;
const BLINK_CLEANUP_MS = 2450;
const READER_TOAST_DURATION_MS = 3800;

const activeScrollCancels = new WeakMap<Element, () => void>();
const activeBlinkCleanups = new WeakMap<Document, () => void>();
const activeSidebarBlinkCleanups = new WeakMap<Document, () => void>();
const activeReaderToastCleanups = new WeakMap<Document, () => void>();

/**
 * Parses a hex highlight color (e.g., `#ffd400`) into an RGB triplet for
 * luminous blinking highlight overlays, defaulting to Zotero sky blue.
 */
export function parseHexColorToRgb(hex?: string): {
  r: number;
  g: number;
  b: number;
} {
  const fallback = { r: 46, g: 168, b: 229 };
  if (!hex || typeof hex !== "string") {
    return fallback;
  }
  const clean = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return {
      r: Number.parseInt(clean[0] + clean[0], 16),
      g: Number.parseInt(clean[1] + clean[1], 16),
      b: Number.parseInt(clean[2] + clean[2], 16),
    };
  }
  if (/^[0-9a-fA-F]{6,8}$/.test(clean)) {
    return {
      r: Number.parseInt(clean.slice(0, 2), 16),
      g: Number.parseInt(clean.slice(2, 4), 16),
      b: Number.parseInt(clean.slice(4, 6), 16),
    };
  }
  return fallback;
}

/**
 * Extracts normalized PDF-space bounding rects `[x1, y1, x2, y2]` from any
 * Zotero annotation position (highlights, underlines, sticky notes, images, ink).
 */
export function extractAnnotationPdfRects(
  position?: PdfAnnotationPosition | null,
): Array<[number, number, number, number]> {
  if (!position) {
    return [];
  }
  const out: Array<[number, number, number, number]> = [];
  if (Array.isArray(position.rects)) {
    for (const r of position.rects) {
      if (
        Array.isArray(r) &&
        r.length >= 4 &&
        r.slice(0, 4).every((n) => typeof n === "number" && Number.isFinite(n))
      ) {
        out.push([r[0], r[1], r[2], r[3]]);
      }
    }
  }
  if (out.length === 0 && Array.isArray(position.paths)) {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const path of position.paths) {
      if (!Array.isArray(path)) {
        continue;
      }
      for (let i = 0; i + 1 < path.length; i += 2) {
        const px = path[i];
        const py = path[i + 1];
        if (Number.isFinite(px) && Number.isFinite(py)) {
          minX = Math.min(minX, px);
          minY = Math.min(minY, py);
          maxX = Math.max(maxX, px);
          maxY = Math.max(maxY, py);
        }
      }
    }
    if (
      Number.isFinite(minX) &&
      Number.isFinite(minY) &&
      Number.isFinite(maxX) &&
      Number.isFinite(maxY)
    ) {
      out.push([minX, minY, maxX, maxY]);
    }
  }
  return out;
}

/**
 * Converts PDF-space annotation rects to CSS pixel boxes relative to `page.div`
 * via PDF.js's `viewport.convertToViewportPoint`, adding ergonomic visual padding.
 */
export function computeViewportRectsOnPage(
  pdfRects: ReadonlyArray<[number, number, number, number]>,
  convertPoint: (x: number, y: number) => [number, number],
  mode: boolean | "highlight" | "note" | "image" = false,
): PdfViewportRect[] {
  const kind = typeof mode === "boolean" ? (mode ? "note" : "highlight") : mode;
  const padX = kind === "note" ? 6 : kind === "image" ? 2 : 4;
  const padY = kind === "note" ? 6 : kind === "image" ? 2 : 3;
  const minDim = kind === "note" ? 28 : kind === "image" ? 18 : 10;

  const rects: PdfViewportRect[] = [];
  for (const [x1, y1, x2, y2] of pdfRects) {
    const [vx1, vy1] = convertPoint(x1, y1);
    const [vx2, vy2] = convertPoint(x2, y2);
    if (
      !Number.isFinite(vx1) ||
      !Number.isFinite(vy1) ||
      !Number.isFinite(vx2) ||
      !Number.isFinite(vy2)
    ) {
      continue;
    }
    const rawLeft = Math.min(vx1, vx2);
    const rawTop = Math.min(vy1, vy2);
    const rawWidth = Math.abs(vx2 - vx1);
    const rawHeight = Math.abs(vy2 - vy1);

    let width = Math.max(minDim, rawWidth + padX * 2);
    let height = Math.max(minDim, rawHeight + padY * 2);
    let left = rawLeft - (width - rawWidth) / 2;
    let top = rawTop - (height - rawHeight) / 2;

    if (left < 0) {
      width = Math.max(minDim, width + left);
      left = 0;
    }
    if (top < 0) {
      height = Math.max(minDim, height + top);
      top = 0;
    }

    rects.push({
      left: Math.round(left * 10) / 10,
      top: Math.round(top * 10) / 10,
      width: Math.round(width * 10) / 10,
      height: Math.round(height * 10) / 10,
    });
  }
  return rects;
}

/**
 * Computes a silky smooth-scroll animation plan for the PDF `viewerContainer`.
 * Nearby jumps glide directly; far multi-page jumps reposition cleanly onto a
 * nearby approach runway before gliding smoothly to rest centered on target.
 */
export function computeSmoothScrollPlan(
  startTop: number,
  targetTop: number,
  maxScrollTop: number,
): SmoothScrollPlan {
  const safeMax = Math.max(0, maxScrollTop);
  const clampedTarget = Math.max(0, Math.min(safeMax, Math.round(targetTop)));
  const delta = clampedTarget - startTop;
  const dist = Math.abs(delta);
  if (dist <= 2) {
    return { mode: "noop", targetTop: clampedTarget, durationMs: 0 };
  }
  if (dist > 3600) {
    const runwayOffset = 850;
    const runwayTop = Math.max(
      0,
      Math.min(
        safeMax,
        Math.round(clampedTarget - Math.sign(delta) * runwayOffset),
      ),
    );
    return {
      mode: "runway",
      runwayTop,
      targetTop: clampedTarget,
      durationMs: 460,
    };
  }
  const durationMs = Math.round(
    Math.max(260, Math.min(560, 220 + dist * 0.14)),
  );
  return {
    mode: "direct",
    targetTop: clampedTarget,
    durationMs,
  };
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function prefersReducedMotion(win: Window): boolean {
  try {
    return Boolean(
      win.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches,
    );
  } catch {
    return false;
  }
}

/**
 * Smoothly animates a PDF `viewerContainer` to `(targetTop, targetLeft)` using
 * `easeOutCubic` rAF scrolling (canceled cleanly on user wheel/pointer/key input).
 */
export function smoothScrollPdfViewport(
  animWin: Window,
  viewerContainer: HTMLElement,
  targetTop: number,
  targetLeft?: number,
): Promise<boolean> {
  const prevCancel = activeScrollCancels.get(viewerContainer);
  if (prevCancel) {
    prevCancel();
    activeScrollCancels.delete(viewerContainer);
  }

  const maxTop = Math.max(
    0,
    viewerContainer.scrollHeight - viewerContainer.clientHeight,
  );
  const maxLeft = Math.max(
    0,
    viewerContainer.scrollWidth - viewerContainer.clientWidth,
  );
  const clampedTargetLeft =
    targetLeft !== undefined
      ? Math.max(0, Math.min(maxLeft, Math.round(targetLeft)))
      : viewerContainer.scrollLeft;

  const plan = computeSmoothScrollPlan(
    viewerContainer.scrollTop,
    targetTop,
    maxTop,
  );

  if (plan.mode === "noop") {
    if (Math.abs(clampedTargetLeft - viewerContainer.scrollLeft) > 2) {
      viewerContainer.scrollLeft = clampedTargetLeft;
    }
    return Promise.resolve(true);
  }

  if (
    prefersReducedMotion(animWin) ||
    typeof animWin.requestAnimationFrame !== "function"
  ) {
    viewerContainer.scrollTop = plan.targetTop;
    viewerContainer.scrollLeft = clampedTargetLeft;
    return Promise.resolve(true);
  }

  return new Promise<boolean>((resolve) => {
    let rafId: number | null = null;
    let settled = false;

    const pdfDoc = viewerContainer.ownerDocument;
    const cleanupListeners = (): void => {
      viewerContainer.removeEventListener("wheel", cancelByUser);
      viewerContainer.removeEventListener("pointerdown", cancelByUser);
      pdfDoc?.removeEventListener("keydown", cancelByUser);
      animWin.removeEventListener("keydown", cancelByUser);
    };

    const finish = (completed: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (rafId !== null) {
        animWin.cancelAnimationFrame(rafId);
        rafId = null;
      }
      cleanupListeners();
      if (activeScrollCancels.get(viewerContainer) === cancel) {
        activeScrollCancels.delete(viewerContainer);
      }
      resolve(completed);
    };

    const cancel = (): void => {
      finish(false);
    };
    const cancelByUser = (): void => {
      finish(false);
    };

    activeScrollCancels.set(viewerContainer, cancel);
    viewerContainer.addEventListener("wheel", cancelByUser, { passive: true });
    viewerContainer.addEventListener("pointerdown", cancelByUser, {
      passive: true,
    });
    pdfDoc?.addEventListener("keydown", cancelByUser, { passive: true });
    animWin.addEventListener("keydown", cancelByUser, { passive: true });

    const startGlide = (): void => {
      if (settled) {
        return;
      }
      const startTop = viewerContainer.scrollTop;
      const startLeft = viewerContainer.scrollLeft;
      const deltaTop = plan.targetTop - startTop;
      const deltaLeft = clampedTargetLeft - startLeft;
      const startTime = animWin.performance?.now?.() ?? Date.now();

      const step = (nowTs: number): void => {
        if (settled) {
          return;
        }
        const now = Number.isFinite(nowTs) ? nowTs : Date.now();
        const elapsed = Math.max(0, now - startTime);
        const progress = Math.min(1, elapsed / Math.max(1, plan.durationMs));
        const eased = easeOutCubic(progress);
        viewerContainer.scrollTop = startTop + deltaTop * eased;
        if (Math.abs(deltaLeft) > 2) {
          viewerContainer.scrollLeft = startLeft + deltaLeft * eased;
        }
        if (progress < 1) {
          rafId = animWin.requestAnimationFrame(step);
        } else {
          viewerContainer.scrollTop = plan.targetTop;
          viewerContainer.scrollLeft = clampedTargetLeft;
          finish(true);
        }
      };

      rafId = animWin.requestAnimationFrame(step);
    };

    if (plan.mode === "runway" && plan.runwayTop !== undefined) {
      viewerContainer.scrollTop = plan.runwayTop;
      rafId = animWin.requestAnimationFrame(() => {
        startGlide();
      });
    } else {
      startGlide();
    }
  });
}

function ensurePdfBlinkStyles(pdfDoc: Document): void {
  if (pdfDoc.getElementById(PDF_BLINK_STYLE_ID)) {
    return;
  }
  const style = pdfDoc.createElement("style");
  style.id = PDF_BLINK_STYLE_ID;
  style.textContent = `
.${PDF_BLINK_LAYER_CLASS} {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 999;
  overflow: visible;
}
.prism-pdf-blink-rect {
  position: absolute;
  box-sizing: border-box;
  border-radius: 4px;
  background: rgba(var(--prism-blink-rgb, 46, 168, 229), 0.34);
  border: 2px solid rgba(var(--prism-blink-rgb, 46, 168, 229), 0.96);
  transform-origin: center center;
  will-change: opacity, transform, box-shadow;
  animation: prism-pdf-annotation-blink ${BLINK_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
}
.prism-pdf-blink-rect.is-note {
  border-radius: 50%;
}
.prism-pdf-blink-rect.is-area {
  border-radius: 6px;
  background: rgba(var(--prism-blink-rgb, 46, 168, 229), 0.1);
  border: 2.5px solid rgba(var(--prism-blink-rgb, 46, 168, 229), 0.98);
  animation-name: prism-pdf-area-blink;
}
.prism-pdf-blink-page-flash {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 5px;
  background: rgba(var(--prism-blink-rgb, 46, 168, 229), 0.92);
  box-shadow: 0 2px 16px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.6);
  animation: prism-pdf-annotation-blink ${BLINK_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
}
@keyframes prism-pdf-area-blink {
  0% {
    opacity: 0;
    transform: scale(0.992);
    box-shadow:
      inset 0 0 0 0 rgba(var(--prism-blink-rgb, 46, 168, 229), 0),
      0 0 0 0 rgba(var(--prism-blink-rgb, 46, 168, 229), 0);
  }
  12% {
    opacity: 1;
    transform: scale(1.004);
    box-shadow:
      inset 0 0 18px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.22),
      0 0 0 6px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.44),
      0 0 24px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.56);
  }
  26% {
    opacity: 0.22;
    transform: scale(1);
    box-shadow: 0 0 0 1px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.14);
  }
  42% {
    opacity: 1;
    transform: scale(1.003);
    box-shadow:
      inset 0 0 16px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.2),
      0 0 0 6px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.42),
      0 0 22px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.5);
  }
  58% {
    opacity: 0.22;
    transform: scale(1);
    box-shadow: 0 0 0 1px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.14);
  }
  74% {
    opacity: 0.96;
    transform: scale(1.002);
    box-shadow:
      inset 0 0 12px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.16),
      0 0 0 5px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.34),
      0 0 18px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.4);
  }
  100% {
    opacity: 0;
    transform: scale(1);
    box-shadow: 0 0 0 10px rgba(var(--prism-blink-rgb, 46, 168, 229), 0);
  }
}
@keyframes prism-pdf-annotation-blink {
  0% {
    opacity: 0;
    transform: scale(0.97);
    box-shadow: 0 0 0 0 rgba(var(--prism-blink-rgb, 46, 168, 229), 0);
  }
  12% {
    opacity: 1;
    transform: scale(1.015);
    box-shadow:
      0 0 0 5px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.42),
      0 0 18px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.55);
  }
  26% {
    opacity: 0.18;
    transform: scale(1);
    box-shadow: 0 0 0 1px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.12);
  }
  42% {
    opacity: 1;
    transform: scale(1.012);
    box-shadow:
      0 0 0 5px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.42),
      0 0 16px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.48);
  }
  58% {
    opacity: 0.18;
    transform: scale(1);
    box-shadow: 0 0 0 1px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.12);
  }
  74% {
    opacity: 0.95;
    transform: scale(1.008);
    box-shadow:
      0 0 0 4px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.34),
      0 0 14px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.38);
  }
  100% {
    opacity: 0;
    transform: scale(1);
    box-shadow: 0 0 0 8px rgba(var(--prism-blink-rgb, 46, 168, 229), 0);
  }
}
@media (prefers-reduced-motion: reduce) {
  .prism-pdf-blink-rect,
  .prism-pdf-blink-page-flash {
    animation: prism-pdf-annotation-fade 1600ms ease-out forwards;
  }
  @keyframes prism-pdf-annotation-fade {
    0% { opacity: 0.9; }
    75% { opacity: 0.7; }
    100% { opacity: 0; }
  }
}
`;
  (pdfDoc.head ?? pdfDoc.documentElement)?.appendChild(style);
}

function ensureSidebarBlinkStyles(readerDoc: Document): void {
  if (readerDoc.getElementById(SIDEBAR_BLINK_STYLE_ID)) {
    return;
  }
  const style = readerDoc.createElement("style");
  style.id = SIDEBAR_BLINK_STYLE_ID;
  style.textContent = `
.${SIDEBAR_BLINK_CLASS} {
  animation: prism-sidebar-blink ${BLINK_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1) forwards !important;
}
@keyframes prism-sidebar-blink {
  0%, 100% {
    box-shadow: inset 0 0 0 0 rgba(var(--prism-blink-rgb, 46, 168, 229), 0);
  }
  14%, 44%, 74% {
    box-shadow:
      inset 0 0 0 2px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.92),
      0 0 12px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.32);
  }
  28%, 58% {
    box-shadow: inset 0 0 0 1px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.2);
  }
}
@media (prefers-reduced-motion: reduce) {
  .${SIDEBAR_BLINK_CLASS} {
    animation: none !important;
    box-shadow: inset 0 0 0 2px rgba(var(--prism-blink-rgb, 46, 168, 229), 0.85) !important;
  }
}
`;
  (readerDoc.head ?? readerDoc.documentElement)?.appendChild(style);
}

/**
 * Renders a luminous 3-blink highlight overlay directly over the annotation's
 * exact rectangles on `page.div` (or a subtle page-top banner for page-only
 * jumps), automatically removing all overlay DOM nodes when finished.
 */
export function triggerPdfAnnotationBlink(options: {
  pdfWin: Window;
  hostEl: HTMLElement;
  rects: readonly PdfViewportRect[];
  colorHex?: string;
  isStickyNote?: boolean;
  annotationType?: string;
}): void {
  const { pdfWin, hostEl, rects, colorHex, isStickyNote, annotationType } =
    options;
  const pdfDoc = hostEl.ownerDocument;
  if (!pdfDoc) {
    return;
  }

  activeBlinkCleanups.get(pdfDoc)?.();
  ensurePdfBlinkStyles(pdfDoc);

  const { r, g, b } = parseHexColorToRgb(colorHex);
  const layer = pdfDoc.createElement("div");
  layer.className = PDF_BLINK_LAYER_CLASS;
  layer.style.setProperty("--prism-blink-rgb", `${r}, ${g}, ${b}`);

  const isNote = Boolean(isStickyNote || annotationType === "note");
  const isArea = !isNote && annotationType === "image";

  if (rects.length > 0) {
    for (const box of rects) {
      const rectEl = pdfDoc.createElement("div");
      rectEl.className = isNote
        ? "prism-pdf-blink-rect is-note"
        : isArea
          ? "prism-pdf-blink-rect is-area"
          : "prism-pdf-blink-rect";
      rectEl.style.left = `${box.left}px`;
      rectEl.style.top = `${box.top}px`;
      rectEl.style.width = `${box.width}px`;
      rectEl.style.height = `${box.height}px`;
      layer.appendChild(rectEl);
    }
  } else {
    const flashBar = pdfDoc.createElement("div");
    flashBar.className = "prism-pdf-blink-page-flash";
    layer.appendChild(flashBar);
  }

  hostEl.appendChild(layer);

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    pdfWin.clearTimeout(timerId);
    layer.remove();
    if (activeBlinkCleanups.get(pdfDoc) === cleanup) {
      activeBlinkCleanups.delete(pdfDoc);
    }
  };

  layer.addEventListener("animationend", cleanup, { once: true });
  const timerId = pdfWin.setTimeout(cleanup, BLINK_CLEANUP_MS);
  activeBlinkCleanups.set(pdfDoc, cleanup);
}

/**
 * Smoothly scrolls and blinks the matching annotation card in Zotero's left
 * Annotations sidebar (`[data-sidebar-annotation-id="..."]`) if mounted.
 */
export function triggerSidebarAnnotationBlink(
  readerWin: Window | null | undefined,
  annotationKey: string,
  colorHex?: string,
  timerWin?: Window | null,
): void {
  if (!readerWin || !annotationKey) {
    return;
  }
  const clockWin = timerWin ?? readerWin;
  try {
    const readerDoc = readerWin.document;
    if (!readerDoc) {
      return;
    }
    const escapedKey = annotationKey.replace(/["\\]/g, "\\$&");
    const cardEl = readerDoc.querySelector<HTMLElement>(
      `[data-sidebar-annotation-id="${escapedKey}"]`,
    );
    if (!cardEl) {
      return;
    }

    activeSidebarBlinkCleanups.get(readerDoc)?.();
    ensureSidebarBlinkStyles(readerDoc);

    const { r, g, b } = parseHexColorToRgb(colorHex);
    cardEl.style.setProperty("--prism-blink-rgb", `${r}, ${g}, ${b}`);
    cardEl.scrollIntoView?.({
      behavior: prefersReducedMotion(clockWin) ? "auto" : "smooth",
      block: "center",
    });
    cardEl.classList.remove(SIDEBAR_BLINK_CLASS);
    void cardEl.offsetWidth;
    cardEl.classList.add(SIDEBAR_BLINK_CLASS);

    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      clockWin.clearTimeout(timerId);
      cardEl.classList.remove(SIDEBAR_BLINK_CLASS);
      if (activeSidebarBlinkCleanups.get(readerDoc) === cleanup) {
        activeSidebarBlinkCleanups.delete(readerDoc);
      }
    };

    cardEl.addEventListener("animationend", cleanup, { once: true });
    const timerId = clockWin.setTimeout(cleanup, BLINK_CLEANUP_MS);
    activeSidebarBlinkCleanups.set(readerDoc, cleanup);
  } catch {
    // Ignore sidebar DOM lookup failures when sidebar is closed or unmounted
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ZoteroItemLike {
  id: number;
  key?: string;
  deleted?: boolean;
  parentID?: number | false | null;
  libraryID?: number;
  attachmentReaderType?: string | null;
  isAttachment?: () => boolean;
  isAnnotation?: () => boolean;
  getFilePathAsync?: () => Promise<string | false | null>;
}

interface ZoteroMainWindowLike extends Window {
  ZoteroPane?: {
    selectItems?: (ids: number[]) => Promise<unknown> | unknown;
  };
  Zotero_Tabs?: {
    select?: (tabID: string, skipHistory?: boolean) => void;
  };
}

interface ZoteroJumpRuntime {
  Reader?: ZoteroReaderGlobal;
  Libraries?: {
    userLibraryID?: number;
  };
  Groups?: {
    getLibraryIDFromGroupID?: (gid: number) => number;
  };
  Prefs?: {
    get?: (pref: string, global?: boolean) => unknown;
  };
  Items?: {
    get?: (id: number) => ZoteroItemLike | false | null;
    getAsync?: (id: number) => Promise<ZoteroItemLike | false | null>;
    getByLibraryAndKeyAsync?: (
      libId: number,
      key: string,
    ) => Promise<ZoteroItemLike | false | null>;
    getByLibraryAndKey?: (
      libId: number,
      key: string,
    ) => ZoteroItemLike | false | null;
  };
  FileHandlers?: {
    open?: (
      target: ZoteroItemLike,
      options?: Record<string, unknown>,
    ) => Promise<boolean | void>;
  };
  getMainWindow?: () => ZoteroMainWindowLike | null | undefined;
  getActiveZoteroPane?: () =>
    | {
        selectItems?: (ids: number[]) => Promise<unknown> | unknown;
      }
    | null
    | undefined;
}

interface ServicesIoRuntime {
  io?: {
    newURI?: (spec: string) => unknown;
    getProtocolHandler?: (scheme: string) => {
      wrappedJSObject?: {
        getExtension?: (u: unknown) => {
          doAction?: (u: unknown) => Promise<unknown>;
        } | null;
      };
    };
  };
}

function getServicesRuntime(): ServicesIoRuntime | undefined {
  return (globalThis as unknown as { Services?: ServicesIoRuntime }).Services;
}

function ensureReaderToastStyles(doc: Document): void {
  if (doc.getElementById(PDF_TOAST_STYLE_ID)) {
    return;
  }
  const style = doc.createElement("style");
  style.id = PDF_TOAST_STYLE_ID;
  style.textContent = `
.${PDF_TOAST_CLASS} {
  position: fixed;
  left: 50%;
  bottom: 22px;
  transform: translateX(-50%);
  z-index: 2147483000;
  pointer-events: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: min(460px, calc(100vw - 36px));
  padding: 8px 15px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(24, 26, 31, 0.92);
  color: #f4f6fa;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.4;
  text-align: left;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.32);
  backdrop-filter: blur(8px);
  animation: prism-pdf-toast-in 160ms cubic-bezier(0.22, 1, 0.36, 1);
}
.${PDF_TOAST_CLASS}::before {
  content: "";
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  background: #3b82f6;
}
.${PDF_TOAST_CLASS}.is-warning {
  border-color: rgba(245, 158, 11, 0.55);
}
.${PDF_TOAST_CLASS}.is-warning::before {
  background: #f59e0b;
}
.${PDF_TOAST_CLASS}.is-error {
  border-color: rgba(239, 68, 68, 0.6);
}
.${PDF_TOAST_CLASS}.is-error::before {
  background: #ef4444;
}
@keyframes prism-pdf-toast-in {
  from {
    opacity: 0;
    transform: translate(-50%, 6px);
  }
  to {
    opacity: 1;
    transform: translate(-50%, 0);
  }
}
`;
  (doc.head ?? doc.documentElement)?.appendChild(style);
}

/**
 * Displays a non-intrusive auto-dismissing toast inside a PDF reader document
 * (used when a detached standalone window triggers a fallback jump so the toast
 * stays visible even if Zotero's main PDF window rises above the note window).
 */
export function showPdfViewportToast(
  targetWin: Window | null | undefined,
  message: string,
  tone: "info" | "warning" | "error" = "warning",
  timerWin?: Window | null,
): void {
  if (!targetWin || !message.trim()) {
    return;
  }
  const clockWin = timerWin ?? targetWin;
  try {
    const doc = targetWin.document;
    const host = doc?.body ?? doc?.documentElement;
    if (!doc || !host) {
      return;
    }
    activeReaderToastCleanups.get(doc)?.();
    ensureReaderToastStyles(doc);

    const toast = doc.createElement("div");
    toast.className = `${PDF_TOAST_CLASS} is-${tone}`;
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");
    toast.textContent = message;
    host.appendChild(toast);

    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      clockWin.clearTimeout(timerId);
      toast.remove();
      if (activeReaderToastCleanups.get(doc) === cleanup) {
        activeReaderToastCleanups.delete(doc);
      }
    };
    const timerId = clockWin.setTimeout(cleanup, READER_TOAST_DURATION_MS);
    activeReaderToastCleanups.set(doc, cleanup);
  } catch {
    // Ignore viewport toast DOM failures
  }
}

function getZoteroRuntime(): ZoteroJumpRuntime | undefined {
  return (globalThis as unknown as { Zotero?: ZoteroJumpRuntime }).Zotero;
}

function getZoteroReaderGlobal(): ZoteroReaderGlobal | undefined {
  return getZoteroRuntime()?.Reader;
}

function findOpenReaderForItem(itemID: number): ZoteroReaderInstance | null {
  const readers = getZoteroReaderGlobal()?._readers;
  if (!Array.isArray(readers)) {
    return null;
  }
  return (
    readers.find((r) => r && r.itemID === itemID && !r._isTabClosed) ?? null
  );
}

function focusReaderHostWindow(reader?: ZoteroReaderInstance | null): void {
  try {
    if (reader?._window && !reader._window.closed) {
      reader._window.focus();
      return;
    }
  } catch {
    // Fall through to main window focus
  }
  try {
    const mainWin = getZoteroRuntime()?.getMainWindow?.();
    if (mainWin && !mainWin.closed) {
      mainWin.focus();
    }
  } catch {
    // Ignore OS focus restrictions
  }
}

async function waitForPdfReaderReady(
  itemID: number,
  timeoutMs = 3500,
  expectAnnotationKey?: string,
): Promise<ZoteroReaderInstance | null> {
  const deadline = Date.now() + timeoutMs;
  let reader = findOpenReaderForItem(itemID);

  while (!reader && Date.now() < deadline) {
    await sleep(50);
    reader = findOpenReaderForItem(itemID);
  }
  if (!reader) {
    return null;
  }

  if (reader._initPromise) {
    try {
      await Promise.race([
        reader._initPromise,
        sleep(Math.max(100, deadline - Date.now())),
      ]);
    } catch {
      // Continue inspecting whatever state became ready
    }
  }

  let pagesReadyAt = 0;
  while (Date.now() < deadline) {
    const view =
      reader._internalReader?._primaryView ?? reader._internalReader?._lastView;
    const pdfWin = view?._iframeWindow;
    const viewerContainer = pdfWin?.document?.getElementById("viewerContainer");
    const pages = getPdfViewerApplication(pdfWin)?.pdfViewer?._pages;
    if (viewerContainer && Array.isArray(pages) && pages.length > 0) {
      if (!expectAnnotationKey) {
        return reader;
      }
      const annotations =
        reader._internalReader?._state?.annotations ?? view?._annotations ?? [];
      if (annotations.some((a) => a.id === expectAnnotationKey)) {
        return reader;
      }
      // Give annotations up to 350ms after pages mount before falling back gracefully
      if (pagesReadyAt === 0) {
        pagesReadyAt = Date.now();
      } else if (Date.now() - pagesReadyAt >= 350) {
        return reader;
      }
    }
    await sleep(50);
  }

  return reader;
}

/**
 * Checks whether the user configured an external PDF reader in Zotero settings
 * (`extensions.zotero.fileHandler.<readerType>` / `fileHandler.pdf`).
 */
export function isExternalPdfReaderConfigured(
  item?: Pick<ZoteroItemLike, "attachmentReaderType"> | null,
): boolean {
  try {
    const prefs = getZoteroRuntime()?.Prefs;
    if (!prefs?.get) {
      return false;
    }
    const readerType = item?.attachmentReaderType?.trim() || "pdf";
    const zoteroHandler = prefs.get(`fileHandler.${readerType}`);
    if (typeof zoteroHandler === "string" && zoteroHandler.trim().length > 0) {
      return true;
    }
    if (readerType !== "pdf") {
      const pdfHandler = prefs.get("fileHandler.pdf");
      if (typeof pdfHandler === "string" && pdfHandler.trim().length > 0) {
        return true;
      }
    }
    const legacyGlobal = prefs.get("fileHandler.pdf", true);
    return typeof legacyGlobal === "string" && legacyGlobal.trim().length > 0;
  } catch {
    return false;
  }
}

function buildZoteroLocationArg(
  parsed: ParsedZoteroPdfDeepLink,
  options: { includeAnnotation?: boolean } = {},
): Record<string, unknown> | null {
  const includeAnnotation = options.includeAnnotation !== false;
  const location: Record<string, unknown> = {};
  if (typeof parsed.page === "number" && parsed.page >= 1) {
    location.pageIndex = parsed.page - 1;
  }
  if (includeAnnotation && parsed.annotationKey) {
    location.annotationID = parsed.annotationKey;
  }
  if (parsed.cfi) {
    location.position = {
      type: "FragmentSelector",
      conformsTo: "http://www.idpf.org/epub/linking/cfi/epub-cfi.html",
      value: parsed.cfi,
    };
  } else if (parsed.sel) {
    location.position = {
      type: "CssSelector",
      value: parsed.sel,
    };
  }
  return Object.keys(location).length > 0 ? location : null;
}

function buildPageOnlyPdfUri(parsed: ParsedZoteroPdfDeepLink): string {
  const page = Math.max(1, parsed.page ?? 1);
  const scope =
    parsed.libraryType === "group" && parsed.groupId
      ? `groups/${parsed.groupId}`
      : "library";
  return `zotero://open-pdf/${scope}/items/${encodeURIComponent(parsed.attachmentKey)}?page=${page}`;
}

async function delegateToNativeZoteroProtocolHandler(
  uri: string,
): Promise<boolean> {
  try {
    const io = getServicesRuntime()?.io;
    if (!io?.newURI || !io.getProtocolHandler) {
      return false;
    }
    const cleanUri = stripHighlightColorFromPdfUri(uri);
    const nsUri = io.newURI(cleanUri);
    const ext = io
      .getProtocolHandler("zotero")
      ?.wrappedJSObject?.getExtension?.(nsUri);
    if (nsUri && typeof ext?.doAction === "function") {
      await ext.doAction(nsUri);
      return true;
    }
  } catch {
    // Ignore native protocol fallback errors
  }
  return false;
}

type DbAnnotationStatus = "exists" | "deleted" | "not-in-db" | "unknown";

async function checkAnnotationStatusInDb(
  libraryID: number,
  attachmentId: number,
  annotationKey: string,
): Promise<DbAnnotationStatus> {
  try {
    const itemsApi = getZoteroRuntime()?.Items;
    if (!itemsApi) {
      return "unknown";
    }
    const annItem =
      typeof itemsApi.getByLibraryAndKeyAsync === "function"
        ? await itemsApi.getByLibraryAndKeyAsync(libraryID, annotationKey)
        : itemsApi.getByLibraryAndKey?.(libraryID, annotationKey);
    if (!annItem) {
      return "not-in-db";
    }
    // Simplified mocks may return the PDF item regardless of key
    if (annItem.key && annItem.key !== annotationKey) {
      return "unknown";
    }
    if (annItem.deleted) {
      return "deleted";
    }
    if (
      typeof annItem.parentID === "number" &&
      annItem.parentID > 0 &&
      annItem.parentID !== attachmentId
    ) {
      return "deleted";
    }
    return "exists";
  } catch {
    return "unknown";
  }
}

async function fetchItemById(itemId: number): Promise<ZoteroItemLike | null> {
  try {
    const itemsApi = getZoteroRuntime()?.Items;
    if (!itemsApi || !Number.isFinite(itemId) || itemId <= 0) {
      return null;
    }
    const item =
      (typeof itemsApi.get === "function" ? itemsApi.get(itemId) : null) ||
      (typeof itemsApi.getAsync === "function"
        ? await itemsApi.getAsync(itemId)
        : null);
    return item || null;
  } catch {
    return null;
  }
}

/**
 * Selects the parent bibliographic item in Zotero's library pane when a PDF
 * attachment is missing or in Trash (REQ-24 AC2), returning its item ID if found.
 */
async function selectParentBibliographicItem(
  deletedAttachment?: ZoteroItemLike | null,
  contextNoteItem?: PdfJumpContextNote | null,
): Promise<number | undefined> {
  const candidateParentIds: number[] = [];
  if (
    typeof deletedAttachment?.parentID === "number" &&
    deletedAttachment.parentID > 0
  ) {
    candidateParentIds.push(deletedAttachment.parentID);
  }
  if (
    typeof contextNoteItem?.parentID === "number" &&
    contextNoteItem.parentID > 0 &&
    !candidateParentIds.includes(contextNoteItem.parentID)
  ) {
    candidateParentIds.push(contextNoteItem.parentID);
  }

  for (const parentId of candidateParentIds) {
    const parentItem = await fetchItemById(parentId);
    if (!parentItem || parentItem.deleted) {
      continue;
    }
    try {
      const zotero = getZoteroRuntime();
      const mainWin = zotero?.getMainWindow?.();
      const zp = zotero?.getActiveZoteroPane?.() ?? mainWin?.ZoteroPane;
      if (zp && typeof zp.selectItems === "function") {
        try {
          mainWin?.Zotero_Tabs?.select?.("zotero-pane", true);
        } catch {
          // Ignore if library tab is already active
        }
        await zp.selectItems([parentItem.id]);
        if (mainWin && !mainWin.closed) {
          mainWin.focus();
        }
        return parentItem.id;
      }
    } catch {
      // Ignore pane selection errors
    }
  }
  return undefined;
}

function resolveLibraryIdForPdfLink(
  parsed: ParsedZoteroPdfDeepLink,
): number | null {
  try {
    const zotero = getZoteroRuntime();
    if (parsed.libraryType === "group" && parsed.groupId) {
      const libId = zotero?.Groups?.getLibraryIDFromGroupID?.(parsed.groupId);
      return typeof libId === "number" && libId > 0 ? libId : null;
    }
    const userLib = zotero?.Libraries?.userLibraryID;
    return typeof userLib === "number" && userLib > 0 ? userLib : 1;
  } catch {
    return null;
  }
}

async function fetchAttachmentItem(
  libraryID: number,
  attachmentKey: string,
): Promise<ZoteroItemLike | null> {
  try {
    const itemsApi = getZoteroRuntime()?.Items;
    if (!itemsApi) {
      return null;
    }
    const item =
      typeof itemsApi.getByLibraryAndKeyAsync === "function"
        ? await itemsApi.getByLibraryAndKeyAsync(libraryID, attachmentKey)
        : itemsApi.getByLibraryAndKey?.(libraryID, attachmentKey);
    return item || null;
  } catch {
    return null;
  }
}

/**
 * Navigates cleanly inside a hydrated Zotero built-in PDF Reader instance:
 * 1. Smoothly scrolls `viewerContainer` straight to the annotation's centered bounding rect
 *    (or to the target page if the original annotation was deleted — REQ-24 AC1).
 * 2. Selects the specific annotation in the viewport & left Annotations sidebar.
 * 3. Renders a luminous 3-blink highlight animation over every exact annotation rect
 *    on the PDF page (or subtle page-top flash for page-only jumps) + synchronized
 *    blink on the left sidebar annotation card.
 */
export async function animateJumpInsidePdfReader(
  reader: ZoteroReaderInstance,
  parsed: ParsedZoteroPdfDeepLink,
  options: {
    dbAnnotationStatus?: DbAnnotationStatus;
    showReaderOverlayToast?: boolean;
  } = {},
): Promise<PdfJumpOutcome> {
  const internalReader = reader._internalReader;
  const pdfView = internalReader?._primaryView ?? internalReader?._lastView;
  const pdfWin = pdfView?._iframeWindow;
  const pdfDoc = pdfWin?.document;
  const viewerContainer = (pdfDoc?.getElementById("viewerContainer") ??
    null) as HTMLElement | null;
  const pdfApp = getPdfViewerApplication(pdfWin);
  const pages = pdfApp?.pdfViewer?._pages ?? [];
  const fallbackPage = Math.max(1, parsed.page ?? 1);
  const displayPage = parsed.pageLabel || String(fallbackPage);

  if (!internalReader || !pdfView || !pdfWin || !pdfDoc || !viewerContainer) {
    // Fallback to Zotero's built-in navigate if internals aren't exposed
    const isDeleted =
      options.dbAnnotationStatus === "deleted" ||
      options.dbAnnotationStatus === "not-in-db";
    const loc = buildZoteroLocationArg(parsed, {
      includeAnnotation: !isDeleted,
    });
    if (loc && typeof reader.navigate === "function") {
      await reader.navigate(loc);
      if (isDeleted && parsed.annotationKey) {
        return {
          ok: true,
          status: "annotation-deleted",
          page: fallbackPage,
          toast: {
            message: formatAnnotationDeletedToast(displayPage),
            tone: "warning",
          },
        };
      }
      return { ok: true, status: "jumped", page: fallbackPage };
    }
    return { ok: false, status: "invalid-uri" };
  }

  const animWin: Window =
    reader._window &&
    !reader._window.closed &&
    typeof reader._window.requestAnimationFrame === "function"
      ? reader._window
      : pdfWin;

  const allAnnotations =
    internalReader._state?.annotations ?? pdfView._annotations ?? [];
  const targetAnnotation = parsed.annotationKey
    ? allAnnotations.find((a) => a.id === parsed.annotationKey)
    : undefined;
  const annotationDeleted = Boolean(
    parsed.annotationKey &&
    !targetAnnotation &&
    (options.dbAnnotationStatus === "deleted" ||
      options.dbAnnotationStatus === "not-in-db" ||
      Array.isArray(internalReader._state?.annotations) ||
      Array.isArray(pdfView._annotations)),
  );

  const rawTargetPageIndex =
    typeof targetAnnotation?.position?.pageIndex === "number"
      ? targetAnnotation.position.pageIndex
      : typeof parsed.page === "number" && parsed.page >= 1
        ? parsed.page - 1
        : 0;
  const targetPageIndex =
    pages.length > 0
      ? Math.max(0, Math.min(pages.length - 1, rawTargetPageIndex))
      : Math.max(0, rawTargetPageIndex);

  // 1. Compute exact centered scroll coordinates inside `viewerContainer`
  let scrollTargetTop: number | null = null;
  let scrollTargetLeft: number | undefined;

  if (
    targetAnnotation?.position &&
    typeof pdfView.getPositionBoundingViewRect === "function"
  ) {
    try {
      const bounds = pdfView.getPositionBoundingViewRect(
        targetAnnotation.position,
      );
      if (
        Array.isArray(bounds) &&
        bounds.length >= 4 &&
        bounds.every((n) => Number.isFinite(n))
      ) {
        const boxTop = Math.min(bounds[1], bounds[3]);
        const boxHeight = Math.abs(bounds[3] - bounds[1]);
        if (
          targetAnnotation.type === "image" &&
          viewerContainer.clientHeight > 0 &&
          boxHeight > viewerContainer.clientHeight - 48
        ) {
          // For tall figure/table area selections exceeding the viewport, align
          // the top edge cleanly into view instead of clipping the figure header.
          scrollTargetTop = Math.max(0, boxTop - 24);
        } else {
          const centerY = (bounds[1] + bounds[3]) / 2;
          scrollTargetTop = centerY - viewerContainer.clientHeight / 2;
        }

        // Only scroll horizontally if the annotation lies outside the current horizontal viewport
        const boxLeft = Math.min(bounds[0], bounds[2]);
        const boxRight = Math.max(bounds[0], bounds[2]);
        const boxWidth = boxRight - boxLeft;
        const viewLeft = viewerContainer.scrollLeft;
        const viewRight = viewLeft + viewerContainer.clientWidth;
        if (boxLeft < viewLeft + 16 || boxRight > viewRight - 16) {
          if (
            targetAnnotation.type === "image" &&
            viewerContainer.clientWidth > 0 &&
            boxWidth > viewerContainer.clientWidth - 32
          ) {
            scrollTargetLeft = Math.max(0, boxLeft - 16);
          } else {
            const centerX = (boxLeft + boxRight) / 2;
            scrollTargetLeft = centerX - viewerContainer.clientWidth / 2;
          }
        }
      }
    } catch {
      // Fall back to page div calculation below
    }
  }

  const targetPage = pages[targetPageIndex];
  const targetPageEl =
    (pdfDoc.querySelector(
      `.page[data-page-number="${targetPageIndex + 1}"]`,
    ) as HTMLElement | null) ??
    targetPage?.div ??
    null;

  if (scrollTargetTop === null && targetPageEl) {
    const pageRect = targetPageEl.getBoundingClientRect();
    const containerRect = viewerContainer.getBoundingClientRect();
    if (pageRect.height > 0 && containerRect.height > 0) {
      scrollTargetTop =
        pageRect.top - containerRect.top + viewerContainer.scrollTop - 20;
    } else if (typeof targetPageEl.offsetTop === "number") {
      scrollTargetTop = Math.max(0, targetPageEl.offsetTop - 20);
    }
  }

  // 2. Smooth animated scroll to the exact annotation / page
  if (scrollTargetTop !== null) {
    await smoothScrollPdfViewport(
      animWin,
      viewerContainer,
      scrollTargetTop,
      scrollTargetLeft,
    );
  } else if (typeof pdfApp?.pdfViewer?.scrollPageIntoView === "function") {
    pdfApp.pdfViewer.scrollPageIntoView(
      cloneValueForWindow({ pageNumber: targetPageIndex + 1 }, pdfWin),
    );
  }

  // 3. Select the annotation in Zotero's built-in reader & sidebar AFTER scroll settles
  //    Clone the ID array into reader._iframeWindow to satisfy Gecko Xray boundaries!
  if (targetAnnotation?.id) {
    try {
      const clonedIds = cloneValueForWindow(
        [targetAnnotation.id],
        reader._iframeWindow,
      );
      internalReader.setSelectedAnnotations?.(clonedIds, false);
    } catch {
      // Ignore selection errors if reader state changed
    }
  }

  // 4. Trigger luminous 3-blink highlight animation on the PDF page & left sidebar card
  const latestPages =
    getPdfViewerApplication(pdfWin)?.pdfViewer?._pages ?? pages;
  const hostPage = latestPages[targetPageIndex] ?? targetPage;
  const hostPageEl =
    (pdfDoc.querySelector(
      `.page[data-page-number="${targetPageIndex + 1}"]`,
    ) as HTMLElement | null) ??
    hostPage?.div ??
    targetPageEl;

  if (hostPageEl) {
    let overlayRects: PdfViewportRect[] = [];
    if (
      targetAnnotation?.position &&
      typeof hostPage?.viewport?.convertToViewportPoint === "function"
    ) {
      const pdfRects = extractAnnotationPdfRects(targetAnnotation.position);
      const viewportMode =
        targetAnnotation.type === "note"
          ? "note"
          : targetAnnotation.type === "image"
            ? "image"
            : "highlight";
      overlayRects = computeViewportRectsOnPage(
        pdfRects,
        (x, y) => hostPage.viewport!.convertToViewportPoint!(x, y),
        viewportMode,
      );
    }
    triggerPdfAnnotationBlink({
      pdfWin: animWin,
      hostEl: hostPageEl,
      rects: overlayRects,
      colorHex: targetAnnotation?.color,
      isStickyNote: targetAnnotation?.type === "note",
      annotationType: targetAnnotation?.type,
    });
  }

  if (targetAnnotation?.id) {
    triggerSidebarAnnotationBlink(
      reader._iframeWindow,
      targetAnnotation.id,
      targetAnnotation.color,
      animWin,
    );
  }

  const resolvedPage = targetPageIndex + 1;
  if (annotationDeleted) {
    const toast: PdfJumpToast = {
      message: formatAnnotationDeletedToast(
        parsed.pageLabel || String(resolvedPage),
      ),
      tone: "warning",
    };
    if (options.showReaderOverlayToast) {
      showPdfViewportToast(
        reader._iframeWindow ?? pdfWin,
        toast.message,
        toast.tone,
        animWin,
      );
    }
    return {
      ok: true,
      status: "annotation-deleted",
      page: resolvedPage,
      toast,
    };
  }

  return {
    ok: true,
    status: "jumped",
    page: resolvedPage,
  };
}

/**
 * Handles clicking a `zotero://open-pdf/...` deep link from either the embedded
 * note pane or a detached standalone window (REQ-21, REQ-22, and REQ-24):
 * - Detects deleted/trashed PDF attachments -> shows toast & selects parent item (REQ-24 AC2)
 * - Detects deleted annotations -> opens PDF to `?page={page}` with subtle toast (REQ-24 AC1)
 * - Delegates cleanly to Zotero's external PDF reader / URI handler when configured (REQ-24 AC3)
 * - Smoothly scrolls & blinks the target annotation inside Zotero's built-in PDF reader
 */
export async function jumpToPdfAnnotationDetailed(
  uri: string,
  options: PdfJumpOptions = {},
): Promise<PdfJumpOutcome> {
  const parsed = parseZoteroPdfDeepLink(uri);
  if (!parsed) {
    return { ok: false, status: "invalid-uri" };
  }

  const libraryID = resolveLibraryIdForPdfLink(parsed);
  const item = libraryID
    ? await fetchAttachmentItem(libraryID, parsed.attachmentKey)
    : null;

  // REQ-24 AC2: Deleted or trashed PDF attachment -> toast + select parent item in library
  const isAttachmentMissing =
    !libraryID ||
    !item ||
    Boolean(item.deleted) ||
    (typeof item.isAttachment === "function" && !item.isAttachment());

  if (isAttachmentMissing) {
    const selectedParentItemId = await selectParentBibliographicItem(
      item,
      options.contextNoteItem,
    );
    return {
      ok: false,
      status: "attachment-missing",
      selectedParentItemId,
      toast: {
        message: formatPdfNotFoundToast(),
        tone: "error",
      },
    };
  }

  const targetPage = Math.max(1, parsed.page ?? 1);
  const displayPage = parsed.pageLabel || String(targetPage);

  // REQ-24 AC1: Pre-check annotation presence in Zotero's DB when an annotationKey is present
  const dbAnnotationStatus: DbAnnotationStatus = parsed.annotationKey
    ? await checkAnnotationStatusInDb(libraryID, item.id, parsed.annotationKey)
    : "unknown";
  const definitelyDeletedInDb = dbAnnotationStatus === "deleted";

  const location = buildZoteroLocationArg(parsed, {
    includeAnnotation: !definitelyDeletedInDb,
  });
  const zotero = getZoteroRuntime();
  const openInWindow = Boolean(zotero?.Prefs?.get?.("openReaderInNewWindow"));

  // REQ-24 AC3: Respect user-configured external PDF reader cleanly
  if (isExternalPdfReaderConfigured(item)) {
    const externalAnnDeleted = Boolean(
      parsed.annotationKey &&
      (dbAnnotationStatus === "deleted" || dbAnnotationStatus === "not-in-db"),
    );
    const externalLocation = buildZoteroLocationArg(parsed, {
      includeAnnotation: !externalAnnDeleted,
    });
    const fileHandlers = zotero?.FileHandlers;

    let delegated: boolean;
    if (typeof fileHandlers?.open === "function") {
      let openResult: boolean | void;
      try {
        openResult = await fileHandlers.open(item, {
          location: externalLocation,
          openInWindow,
          fromLink: true,
        });
      } catch {
        openResult = false;
      }
      if (openResult === false) {
        // Local PDF file missing on disk -> fall back cleanly to AC2 missing-PDF feedback
        const selectedParentItemId = await selectParentBibliographicItem(
          item,
          options.contextNoteItem,
        );
        return {
          ok: false,
          status: "attachment-missing",
          selectedParentItemId,
          toast: {
            message: "Source PDF attachment not found",
            tone: "error",
          },
        };
      }
      delegated = true;
    } else {
      const targetUri = externalAnnDeleted
        ? buildPageOnlyPdfUri(parsed)
        : stripHighlightColorFromPdfUri(uri);
      delegated = await delegateToNativeZoteroProtocolHandler(targetUri);
    }

    if (delegated) {
      if (externalAnnDeleted) {
        return {
          ok: true,
          status: "annotation-deleted",
          page: targetPage,
          toast: {
            message: formatAnnotationDeletedToast(displayPage),
            tone: "warning",
          },
        };
      }
      return {
        ok: true,
        status: "external-reader",
        page: targetPage,
      };
    }
  }

  // Case A: Built-in Zotero PDF Reader is ALREADY open for this attachment
  const existingReader = findOpenReaderForItem(item.id);
  if (existingReader) {
    try {
      if (
        existingReader.tabID &&
        typeof existingReader._window?.Zotero_Tabs?.select === "function"
      ) {
        existingReader._window.Zotero_Tabs.select(existingReader.tabID, true);
      }
    } catch {
      // Ignore tab select issues
    }
    focusReaderHostWindow(existingReader);
    const hydrated =
      (await waitForPdfReaderReady(
        item.id,
        2500,
        definitelyDeletedInDb ? undefined : parsed.annotationKey,
      )) ?? existingReader;
    return animateJumpInsidePdfReader(hydrated, parsed, {
      dbAnnotationStatus,
      showReaderOverlayToast: options.showReaderOverlayToast,
    });
  }

  // Case B: PDF is closed (or in an unloaded tab) -> open in Zotero's built-in reader
  const readerApi = getZoteroReaderGlobal();
  const fileHandlers = zotero?.FileHandlers;

  if (typeof readerApi?.open === "function") {
    let openFailed = false;
    try {
      await readerApi.open(item.id, location, { openInWindow });
    } catch {
      openFailed = true;
    }
    if (openFailed) {
      const selectedParentItemId = await selectParentBibliographicItem(
        item,
        options.contextNoteItem,
      );
      return {
        ok: false,
        status: "attachment-missing",
        selectedParentItemId,
        toast: {
          message: "Source PDF attachment not found",
          tone: "error",
        },
      };
    }
  } else if (typeof fileHandlers?.open === "function") {
    let openResult: boolean | void;
    try {
      openResult = await fileHandlers.open(item, {
        location,
        openInWindow,
        fromLink: true,
      });
    } catch {
      openResult = false;
    }
    if (openResult === false) {
      const selectedParentItemId = await selectParentBibliographicItem(
        item,
        options.contextNoteItem,
      );
      return {
        ok: false,
        status: "attachment-missing",
        selectedParentItemId,
        toast: {
          message: "Source PDF attachment not found",
          tone: "error",
        },
      };
    }
  } else {
    const delegated = await delegateToNativeZoteroProtocolHandler(
      definitelyDeletedInDb
        ? buildPageOnlyPdfUri(parsed)
        : stripHighlightColorFromPdfUri(uri),
    );
    if (!delegated) {
      return { ok: false, status: "invalid-uri" };
    }
    return {
      ok: true,
      status: definitelyDeletedInDb ? "annotation-deleted" : "jumped",
      page: targetPage,
      ...(definitelyDeletedInDb
        ? {
            toast: {
              message: formatAnnotationDeletedToast(displayPage),
              tone: "warning" as const,
            },
          }
        : {}),
    };
  }

  const openedReader = await waitForPdfReaderReady(
    item.id,
    3500,
    definitelyDeletedInDb ? undefined : parsed.annotationKey,
  );
  focusReaderHostWindow(openedReader);

  if (openedReader) {
    return animateJumpInsidePdfReader(openedReader, parsed, {
      dbAnnotationStatus,
      showReaderOverlayToast: options.showReaderOverlayToast,
    });
  }

  if (definitelyDeletedInDb && parsed.annotationKey) {
    return {
      ok: true,
      status: "annotation-deleted",
      page: targetPage,
      toast: {
        message: formatAnnotationDeletedToast(displayPage),
        tone: "warning",
      },
    };
  }

  return { ok: true, status: "jumped", page: targetPage };
}

/**
 * Boolean-returning convenience wrapper around `jumpToPdfAnnotationDetailed`.
 */
export async function jumpToPdfAnnotation(
  uri: string,
  options: PdfJumpOptions = {},
): Promise<boolean> {
  const outcome = await jumpToPdfAnnotationDetailed(uri, options);
  return outcome.ok;
}

function cleanupInjectedElementsInDoc(doc: Document | null | undefined): void {
  if (!doc) {
    return;
  }
  try {
    activeBlinkCleanups.get(doc)?.();
    activeSidebarBlinkCleanups.get(doc)?.();
    activeReaderToastCleanups.get(doc)?.();

    doc.getElementById(PDF_BLINK_STYLE_ID)?.remove();
    doc.getElementById(SIDEBAR_BLINK_STYLE_ID)?.remove();
    doc.getElementById(PDF_TOAST_STYLE_ID)?.remove();
    const overlayNodes = Array.from(
      doc.querySelectorAll(`.${PDF_BLINK_LAYER_CLASS}, .${PDF_TOAST_CLASS}`),
    ) as Element[];
    for (const el of overlayNodes) {
      el.remove();
    }
    const sidebarBlinkNodes = Array.from(
      doc.querySelectorAll(`.${SIDEBAR_BLINK_CLASS}`),
    ) as Element[];
    for (const el of sidebarBlinkNodes) {
      el.classList.remove(SIDEBAR_BLINK_CLASS);
    }
    const viewerContainer = doc.getElementById("viewerContainer");
    if (viewerContainer) {
      activeScrollCancels.get(viewerContainer)?.();
    }
  } catch {
    // Ignore dead or closing reader documents during shutdown
  }
}

/**
 * Removes all injected `<style>` tags, blink overlays, viewport toasts, and
 * cancels active scroll animations across every open Zotero PDF reader tab
 * on plugin hot disable / uninstall (REQ-25 AC1).
 */
export function cleanupPdfReaderInjections(): void {
  const readers = getZoteroReaderGlobal()?._readers;
  if (!Array.isArray(readers)) {
    return;
  }
  for (const reader of readers) {
    if (!reader) {
      continue;
    }
    try {
      const readerDoc = reader._iframeWindow?.document;
      cleanupInjectedElementsInDoc(readerDoc);
      const pdfDoc =
        reader._internalReader?._primaryView?._iframeWindow?.document;
      if (pdfDoc && pdfDoc !== readerDoc) {
        cleanupInjectedElementsInDoc(pdfDoc);
      }
    } catch {
      // Ignore dead reader wrappers
    }
  }
}
