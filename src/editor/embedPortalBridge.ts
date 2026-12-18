import {
  MAX_EMBED_PORTALS,
  isSafeExternalUrl,
  type EmbedPortalSlot,
} from "../shared/ipc";
import { sha256Hex } from "./markdown/crypto";

export interface EmbedStatusUpdate {
  id: string;
  state: "loading" | "loaded" | "error";
  message?: string;
}

const FLOATING_OVERLAY_SELECTOR = [
  ".prism-paste-menu",
  ".prism-block-menu",
  ".prism-block-submenu",
  ".prism-fmt-popover",
  ".prism-tpl-picker",
  ".prism-save-tpl-root.is-overlay",
  ".prism-lightbox",
  ".prism-floating-toc.is-open .prism-toc-popover",
].join(", ");

function roundHalfPx(value: number): number {
  return Math.round(value * 2) / 2;
}

function rectsOverlapWithMargin(
  aLeft: number,
  aTop: number,
  aRight: number,
  aBottom: number,
  b: DOMRect,
  margin = 6,
): boolean {
  if (b.width <= 0 || b.height <= 0) {
    return false;
  }
  return !(
    aRight <= b.left - margin ||
    aLeft >= b.right + margin ||
    aBottom <= b.top - margin ||
    aTop >= b.bottom + margin
  );
}

function buildEmbedId(src: string, occurrenceIndex: number): string {
  if (src.length <= 460) {
    return `embed:${occurrenceIndex}:${src}`;
  }
  return `embed:${occurrenceIndex}:${sha256Hex(src)}:${src.slice(0, 200)}`;
}

/**
 * Tracks live `.prism-html-iframe-viewport[data-embed-portal="true"]` containers
 * inside the sandboxed editor iframe, computes scroll-clipped viewport rectangles
 * in iframe coordinates, and pushes deduplicated `EMBED_SYNC` updates to the
 * Chrome host so remote `<browser type="content" remote="true">` portals track
 * scrolling, resizing, `<details>` toggles, and mode switches seamlessly.
 */
export class EmbedPortalBridge {
  private doc: Document;
  private win: Window;
  private onSync: (embeds: EmbedPortalSlot[]) => void;
  private enabled = false;
  private suspended = false;
  private lastSerialized = "[]";
  private statusById = new Map<string, EmbedStatusUpdate>();
  private rafId: number | null = null;
  private mutationObserver: MutationObserver | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private observedResizeTargets = new Set<Element>();
  private destroyed = false;

  constructor(
    doc: Document,
    win: Window,
    onSync: (embeds: EmbedPortalSlot[]) => void,
  ) {
    this.doc = doc;
    this.win = win;
    this.onSync = onSync;

    this.doc.addEventListener("scroll", this.handleScroll, true);
    this.win.addEventListener("resize", this.handleWindowResize);

    if (typeof MutationObserver !== "undefined") {
      this.mutationObserver = new MutationObserver(() => {
        this.scheduleSync();
      });
      const root = this.doc.body ?? this.doc.getElementById("prism-notes-app");
      if (root) {
        this.mutationObserver.observe(root, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["open", "hidden", "data-mode", "style", "class"],
        });
      }
    }

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        this.scheduleSync();
      });
      this.refreshResizeObservers();
    }
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) {
      return;
    }
    this.enabled = enabled;
    if (!enabled) {
      this.statusById.clear();
      this.emitSlots([]);
      return;
    }
    this.scheduleSync();
  }

  /**
   * Temporarily hides all remote `<browser>` portals (`visible: false`) without
   * tearing them down while a full-pane overlay (such as the Image Lightbox) is open.
   */
  setSuspended(suspended: boolean): void {
    if (this.suspended === suspended) {
      return;
    }
    this.suspended = suspended;
    if (this.enabled && !this.destroyed) {
      this.syncNow();
    }
  }

  resetForNewNote(): void {
    this.statusById.clear();
    this.lastSerialized = "";
    if (this.enabled) {
      this.emitSlots([]);
      this.scheduleSync();
    }
  }

  applyStatusUpdate(update: EmbedStatusUpdate): void {
    this.statusById.set(update.id, update);
    this.doc
      .querySelectorAll<HTMLElement>(
        '.prism-html-iframe-viewport[data-embed-portal="true"]',
      )
      .forEach((viewport) => {
        if (viewport.dataset.embedId === update.id) {
          this.renderStatusOnViewport(viewport, update);
        }
      });
  }

  scheduleSync(): void {
    if (this.destroyed || !this.enabled) {
      return;
    }
    if (this.rafId !== null) {
      return;
    }
    this.rafId = this.win.requestAnimationFrame(() => {
      this.rafId = null;
      this.syncNow();
    });
  }

  syncNow(): void {
    if (this.destroyed || !this.enabled) {
      return;
    }

    this.refreshResizeObservers();

    const viewports = Array.from(
      this.doc.querySelectorAll<HTMLElement>(
        '.prism-html-iframe-viewport[data-embed-portal="true"]',
      ),
    );

    if (viewports.length === 0) {
      this.emitSlots([]);
      return;
    }

    const winWidth = this.win.innerWidth || 0;
    const winHeight = this.win.innerHeight || 0;
    const floatingOverlayRects: DOMRect[] = [];
    if (!this.suspended) {
      const overlayNodes = this.doc.querySelectorAll<HTMLElement>(
        FLOATING_OVERLAY_SELECTOR,
      );
      for (const el of Array.from(overlayNodes)) {
        if (el.hidden) {
          continue;
        }
        const oRect = el.getBoundingClientRect();
        if (oRect.width > 0 && oRect.height > 0) {
          floatingOverlayRects.push(oRect);
        }
      }
    }
    const occurrenceBySrc = new Map<string, number>();
    const slots: EmbedPortalSlot[] = [];

    for (const viewport of viewports) {
      if (slots.length >= MAX_EMBED_PORTALS) {
        break;
      }
      const src = (viewport.dataset.embedSrc ?? "").trim();
      if (!isSafeExternalUrl(src)) {
        continue;
      }

      const rect = viewport.getBoundingClientRect();
      // Skip collapsed or hidden containers (closed <details>, Source mode, inactive Split preview)
      if (rect.width < 2 || rect.height < 2) {
        continue;
      }

      const occurrence = occurrenceBySrc.get(src) ?? 0;
      occurrenceBySrc.set(src, occurrence + 1);
      const id = buildEmbedId(src, occurrence);
      viewport.dataset.embedId = id;

      const knownStatus = this.statusById.get(id);
      if (knownStatus) {
        this.renderStatusOnViewport(viewport, knownStatus);
      }

      const scroller = viewport.closest<HTMLElement>(
        ".cm-scroller, .prism-split-preview, .prism-canvas",
      );
      const scrollerRect = scroller?.getBoundingClientRect();

      const boundLeft = Math.max(0, scrollerRect ? scrollerRect.left : 0);
      const boundTop = Math.max(0, scrollerRect ? scrollerRect.top : 0);
      const boundRight = Math.min(
        winWidth,
        scrollerRect ? scrollerRect.right : winWidth,
      );
      const boundBottom = Math.min(
        winHeight,
        scrollerRect ? scrollerRect.bottom : winHeight,
      );

      const visLeft = Math.max(rect.left, boundLeft);
      const visTop = Math.max(rect.top, boundTop);
      const visRight = Math.min(rect.right, boundRight);
      const visBottom = Math.min(rect.bottom, boundBottom);

      const clipWidth = Math.max(0, visRight - visLeft);
      const clipHeight = Math.max(0, visBottom - visTop);
      const occludedByOverlay =
        floatingOverlayRects.length > 0 &&
        floatingOverlayRects.some((oRect) =>
          rectsOverlapWithMargin(visLeft, visTop, visRight, visBottom, oRect),
        );
      const visible =
        !this.suspended &&
        !occludedByOverlay &&
        clipWidth >= 2 &&
        clipHeight >= 2;
      const bottomClipped = rect.bottom > boundBottom + 0.5;

      slots.push({
        id,
        src,
        visible,
        clipLeft: roundHalfPx(visLeft),
        clipTop: roundHalfPx(visTop),
        clipWidth: roundHalfPx(clipWidth),
        clipHeight: roundHalfPx(clipHeight),
        innerOffsetLeft: roundHalfPx(rect.left - visLeft),
        innerOffsetTop: roundHalfPx(rect.top - visTop),
        fullWidth: roundHalfPx(rect.width),
        fullHeight: roundHalfPx(rect.height),
        bottomClipped,
      });
    }

    this.emitSlots(slots);
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.doc.removeEventListener("scroll", this.handleScroll, true);
    this.win.removeEventListener("resize", this.handleWindowResize);
    if (this.rafId !== null) {
      this.win.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.observedResizeTargets.clear();
    this.statusById.clear();
  }

  private handleScroll = (): void => {
    if (this.destroyed || !this.enabled) {
      return;
    }
    // Sync immediately on scroll for tight portal tracking, plus a trailing rAF
    this.syncNow();
    this.scheduleSync();
  };

  private handleWindowResize = (): void => {
    this.scheduleSync();
  };

  private refreshResizeObservers(): void {
    if (!this.resizeObserver) {
      return;
    }
    const candidates = [
      this.doc.querySelector(".prism-workspace"),
      this.doc.getElementById("prism-note-title-header"),
      this.doc.getElementById("prism-editor-mount"),
      this.doc.querySelector(".cm-content"),
      this.doc.querySelector(".prism-preview-body"),
      this.doc.getElementById("prism-conflict-banner"),
      this.doc.getElementById("prism-diff-drawer"),
    ];
    for (const el of candidates) {
      if (el && !this.observedResizeTargets.has(el)) {
        this.observedResizeTargets.add(el);
        this.resizeObserver.observe(el);
      }
    }
    // Prune detached nodes from tracking set
    for (const el of Array.from(this.observedResizeTargets)) {
      if (!el.isConnected) {
        this.resizeObserver.unobserve(el);
        this.observedResizeTargets.delete(el);
      }
    }
  }

  private renderStatusOnViewport(
    viewport: HTMLElement,
    update: EmbedStatusUpdate,
  ): void {
    let statusEl = viewport.querySelector<HTMLElement>(
      ".prism-html-embed-status",
    );
    const hostLabel = viewport.dataset.embedHost || "embed";
    if (update.state === "loaded") {
      viewport.classList.add("is-portal-loaded");
      if (statusEl) {
        statusEl.hidden = true;
      }
      return;
    }
    viewport.classList.remove("is-portal-loaded");
    if (!statusEl) {
      statusEl = this.doc.createElement("div");
      statusEl.className = "prism-html-embed-status";
      viewport.appendChild(statusEl);
    }
    statusEl.hidden = false;
    if (update.state === "error") {
      statusEl.textContent =
        update.message ||
        `Could not load ${hostLabel} inside note — click Open above.`;
    } else {
      statusEl.textContent = update.message || `Loading ${hostLabel}…`;
    }
  }

  private emitSlots(slots: EmbedPortalSlot[]): void {
    const serialized = JSON.stringify(slots);
    if (serialized === this.lastSerialized) {
      return;
    }
    this.lastSerialized = serialized;
    this.onSync(slots);
  }
}
