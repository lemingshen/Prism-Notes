import { t } from "../shared/i18n";

export interface LightboxImageInfo {
  src: string;
  alt?: string;
  title?: string;
}

export interface ImageLightboxOptions {
  onOpenChange?: (open: boolean) => void;
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.25;

/**
 * Offline click-to-zoom image lightbox for REQ-07 AC2.
 * Supports button zoom, mouse-wheel zoom, double-click 1x/2x toggle,
 * pointer drag-to-pan when zoomed in, natural dimension readout, and Escape / backdrop close.
 */
export class ImageLightboxController {
  private doc: Document;
  private win: Window;
  private options: ImageLightboxOptions;
  private overlayEl: HTMLDivElement | null = null;
  private stageEl: HTMLDivElement | null = null;
  private imgEl: HTMLImageElement | null = null;
  private zoomResetBtn: HTMLButtonElement | null = null;
  private dimsEl: HTMLSpanElement | null = null;
  private previousActiveEl: HTMLElement | null = null;

  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private panState: {
    pointerId: number;
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
  } | null = null;
  private destroyed = false;

  constructor(doc: Document, win: Window, options: ImageLightboxOptions = {}) {
    this.doc = doc;
    this.win = win;
    this.options = options;
    this.doc.addEventListener("keydown", this.handleKeyDown, true);
  }

  isOpen(): boolean {
    return this.overlayEl !== null;
  }

  open(info: LightboxImageInfo): void {
    if (this.destroyed || !info.src) {
      return;
    }
    this.close();

    this.previousActiveEl =
      this.doc.activeElement instanceof HTMLElement
        ? this.doc.activeElement
        : null;
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;

    const overlay = this.doc.createElement("div");
    overlay.className = "prism-lightbox-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute(
      "aria-label",
      info.title || info.alt || "Image preview",
    );

    const toolbar = this.doc.createElement("div");
    toolbar.className = "prism-lightbox-toolbar";

    const meta = this.doc.createElement("div");
    meta.className = "prism-lightbox-meta";
    const caption = this.doc.createElement("span");
    caption.className = "prism-lightbox-caption";
    caption.textContent = info.title || info.alt || "Image";
    const dims = this.doc.createElement("span");
    dims.className = "prism-lightbox-dims";
    meta.append(caption, dims);

    const controls = this.doc.createElement("div");
    controls.className = "prism-lightbox-controls";

    const zoomOutBtn = this.createControlBtn(
      "−",
      t("mdnote-lightbox-zoom-out", undefined, "Zoom out (-)"),
      () => {
        this.setZoom(this.zoom - ZOOM_STEP);
      },
    );
    zoomOutBtn.dataset.lightboxAction = "zoom-out";

    const zoomResetBtn = this.createControlBtn(
      "100%",
      t("mdnote-lightbox-reset", undefined, "Reset zoom (0)"),
      () => {
        this.resetTransform();
      },
    );
    zoomResetBtn.classList.add("prism-lightbox-zoom-readout");
    zoomResetBtn.dataset.lightboxAction = "zoom-reset";

    const zoomInBtn = this.createControlBtn(
      "+",
      t("mdnote-lightbox-zoom-in", undefined, "Zoom in (+)"),
      () => {
        this.setZoom(this.zoom + ZOOM_STEP);
      },
    );
    zoomInBtn.dataset.lightboxAction = "zoom-in";

    const closeBtn = this.createControlBtn(
      "×",
      t("mdnote-lightbox-close", undefined, "Close (Esc)"),
      () => {
        this.close();
      },
    );
    closeBtn.classList.add("prism-lightbox-close");
    closeBtn.dataset.lightboxAction = "close";

    controls.append(zoomOutBtn, zoomResetBtn, zoomInBtn, closeBtn);
    toolbar.append(meta, controls);

    const stage = this.doc.createElement("div");
    stage.className = "prism-lightbox-stage";

    const img = this.doc.createElement("img");
    img.className = "prism-lightbox-img";
    img.src = info.src;
    img.alt = info.alt || "";
    img.draggable = false;

    const updateDims = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        dims.textContent = `${img.naturalWidth} × ${img.naturalHeight}`;
      }
    };
    img.addEventListener("load", updateDims, { once: true });
    if (img.complete) {
      updateDims();
    }

    img.addEventListener("dblclick", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (this.zoom > 1.05) {
        this.resetTransform();
      } else {
        this.setZoom(2);
      }
    });

    img.addEventListener("pointerdown", this.handleImgPointerDown);

    stage.addEventListener("wheel", this.handleWheel, { passive: false });
    stage.addEventListener("click", (event) => {
      if (event.target === stage) {
        this.close();
      }
    });

    stage.appendChild(img);
    overlay.append(toolbar, stage);
    this.doc.body.appendChild(overlay);

    this.overlayEl = overlay;
    this.stageEl = stage;
    this.imgEl = img;
    this.zoomResetBtn = zoomResetBtn;
    this.dimsEl = dims;
    this.applyTransform();
    this.options.onOpenChange?.(true);
    closeBtn.focus();
  }

  close(): void {
    const wasOpen = this.overlayEl !== null;
    this.stopPan();
    if (this.overlayEl) {
      this.overlayEl.remove();
      this.overlayEl = null;
    }
    this.stageEl = null;
    this.imgEl = null;
    this.zoomResetBtn = null;
    this.dimsEl = null;
    if (wasOpen) {
      this.options.onOpenChange?.(false);
    }
    if (this.previousActiveEl && this.previousActiveEl.isConnected) {
      try {
        this.previousActiveEl.focus();
      } catch {
        // Ignore focus errors if element is no longer focusable
      }
    }
    this.previousActiveEl = null;
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.close();
    this.doc.removeEventListener("keydown", this.handleKeyDown, true);
  }

  private createControlBtn(
    label: string,
    title: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const btn = this.doc.createElement("button");
    btn.type = "button";
    btn.className = "prism-lightbox-btn";
    btn.textContent = label;
    btn.title = title;
    btn.setAttribute("aria-label", title);
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return btn;
  }

  private setZoom(nextZoom: number): void {
    const clamped = Math.max(
      MIN_ZOOM,
      Math.min(MAX_ZOOM, Math.round(nextZoom * 100) / 100),
    );
    this.zoom = clamped;
    if (clamped <= 1) {
      this.panX = 0;
      this.panY = 0;
    }
    this.applyTransform();
  }

  private resetTransform(): void {
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.applyTransform();
  }

  private applyTransform(): void {
    if (this.imgEl) {
      this.imgEl.style.transform = `translate(${Math.round(this.panX)}px, ${Math.round(this.panY)}px) scale(${this.zoom})`;
      this.imgEl.classList.toggle("is-zoomed", this.zoom > 1.01);
    }
    if (this.zoomResetBtn) {
      this.zoomResetBtn.textContent = `${Math.round(this.zoom * 100)}%`;
    }
  }

  private handleWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const delta = event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP;
    this.setZoom(this.zoom + delta);
  };

  private handleImgPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || this.zoom <= 1.01 || !this.imgEl) {
      return;
    }
    event.preventDefault();
    this.panState = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origPanX: this.panX,
      origPanY: this.panY,
    };
    this.imgEl.classList.add("is-panning");
    try {
      this.imgEl.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore in jsdom
    }
    this.win.addEventListener("pointermove", this.handleImgPointerMove);
    this.win.addEventListener("pointerup", this.handleImgPointerUp);
    this.win.addEventListener("pointercancel", this.handleImgPointerUp);
  };

  private handleImgPointerMove = (event: PointerEvent): void => {
    if (!this.panState || event.pointerId !== this.panState.pointerId) {
      return;
    }
    this.panX = this.panState.origPanX + (event.clientX - this.panState.startX);
    this.panY = this.panState.origPanY + (event.clientY - this.panState.startY);
    this.applyTransform();
  };

  private handleImgPointerUp = (event: PointerEvent): void => {
    if (!this.panState || event.pointerId !== this.panState.pointerId) {
      return;
    }
    this.stopPan();
  };

  private stopPan(): void {
    this.win.removeEventListener("pointermove", this.handleImgPointerMove);
    this.win.removeEventListener("pointerup", this.handleImgPointerUp);
    this.win.removeEventListener("pointercancel", this.handleImgPointerUp);
    if (this.imgEl) {
      this.imgEl.classList.remove("is-panning");
      if (this.panState) {
        try {
          this.imgEl.releasePointerCapture?.(this.panState.pointerId);
        } catch {
          // Ignore
        }
      }
    }
    this.panState = null;
  }

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.overlayEl) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      return;
    }
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      this.setZoom(this.zoom + ZOOM_STEP);
      return;
    }
    if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      this.setZoom(this.zoom - ZOOM_STEP);
      return;
    }
    if (event.key === "0") {
      event.preventDefault();
      this.resetTransform();
    }
  };
}
