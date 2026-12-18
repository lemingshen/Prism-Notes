import { onI18nChange, t } from "../shared/i18n";
import type { HeadingNode } from "../shared/types";

export interface FloatingTocOptions {
  rootEl: HTMLElement;
  onSelectHeading: (headingId: string) => void;
  onOpenChange?: (open: boolean) => void;
}

const TOC_UPDATE_DEBOUNCE_MS = 150;
const HOVER_CLOSE_DELAY_MS = 180;

function areTocHeadingsEqual(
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

/**
 * Notion-style right-edge collapsed heading bars with a hover-triggered
 * floating Table of Contents card for the main embedded note pane.
 * Hidden automatically in standalone windows (which have the left Typora
 * outline sidebar) and on notes without headings.
 */
export class FloatingTocController {
  private rootEl: HTMLElement;
  private onSelectHeading: (headingId: string) => void;
  private onOpenChange?: (open: boolean) => void;

  private railEl: HTMLButtonElement;
  private barsWrapEl: HTMLSpanElement;
  private popoverEl: HTMLDivElement;
  private listEl: HTMLUListElement;

  private enabled = false;
  private open = false;
  private headings: HeadingNode[] = [];
  private activeHeadingId: string | null = null;
  private updateTimer: number | null = null;
  private closeTimer: number | null = null;
  private unsubscribeI18n: (() => void) | null = null;

  constructor(options: FloatingTocOptions) {
    this.rootEl = options.rootEl;
    this.onSelectHeading = options.onSelectHeading;
    this.onOpenChange = options.onOpenChange;

    this.rootEl.textContent = "";

    // Collapsed right-edge mini-bars rail (Notion image 1)
    const rail = document.createElement("button");
    rail.type = "button";
    rail.className = "prism-toc-rail";
    rail.setAttribute("aria-label", "Table of Contents");
    rail.setAttribute("aria-haspopup", "true");
    rail.setAttribute("aria-expanded", "false");

    const barsWrap = document.createElement("span");
    barsWrap.className = "prism-toc-bars";
    barsWrap.setAttribute("aria-hidden", "true");
    rail.appendChild(barsWrap);

    // Floating Table of Contents card (Notion image 2)
    const popover = document.createElement("div");
    popover.className = "prism-toc-popover";
    popover.setAttribute("role", "navigation");
    popover.setAttribute("aria-label", "Table of Contents");
    popover.setAttribute("aria-hidden", "true");

    const list = document.createElement("ul");
    list.className = "prism-toc-list";
    popover.appendChild(list);

    this.rootEl.append(rail, popover);

    this.railEl = rail;
    this.barsWrapEl = barsWrap;
    this.popoverEl = popover;
    this.listEl = list;

    this.bindEvents();
    this.syncVisibility();
    this.unsubscribeI18n = onI18nChange(() => {
      const tocAria = t("mdnote-toc-aria", undefined, "Table of Contents");
      this.railEl.setAttribute("aria-label", tocAria);
      this.popoverEl.setAttribute("aria-label", tocAria);
    });
  }

  private cancelCloseTimer(): void {
    if (this.closeTimer !== null) {
      window.clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
  }

  private scheduleClose(): void {
    this.cancelCloseTimer();
    this.closeTimer = window.setTimeout(() => {
      this.closeTimer = null;
      this.setOpen(false);
    }, HOVER_CLOSE_DELAY_MS);
  }

  private handleHoverEnter = (): void => {
    if (!this.enabled || this.headings.length === 0) {
      return;
    }
    this.cancelCloseTimer();
    this.setOpen(true);
  };

  private handleHoverLeave = (): void => {
    if (!this.open) {
      return;
    }
    this.scheduleClose();
  };

  private handleRailClick = (): void => {
    if (!this.enabled || this.headings.length === 0) {
      return;
    }
    this.cancelCloseTimer();
    this.setOpen(!this.open);
  };

  private handleRootFocusIn = (): void => {
    if (!this.enabled || this.headings.length === 0) {
      return;
    }
    this.cancelCloseTimer();
    this.setOpen(true);
  };

  private handleRootFocusOut = (event: FocusEvent): void => {
    const nextTarget = event.relatedTarget as Node | null;
    if (nextTarget && this.rootEl.contains(nextTarget)) {
      return;
    }
    this.scheduleClose();
  };

  private handleWindowKeyDown = (event: KeyboardEvent): void => {
    if (this.open && event.key === "Escape") {
      event.preventDefault();
      this.close();
    }
  };

  private handleDocumentPointerDown = (event: PointerEvent): void => {
    if (!this.open) {
      return;
    }
    const target = event.target as Node | null;
    if (target && this.rootEl.contains(target)) {
      return;
    }
    this.close();
  };

  private bindEvents(): void {
    this.railEl.addEventListener("mouseenter", this.handleHoverEnter);
    this.railEl.addEventListener("mouseleave", this.handleHoverLeave);
    this.railEl.addEventListener("click", this.handleRailClick);

    this.popoverEl.addEventListener("mouseenter", this.handleHoverEnter);
    this.popoverEl.addEventListener("mouseleave", this.handleHoverLeave);

    this.rootEl.addEventListener("focusin", this.handleRootFocusIn);
    this.rootEl.addEventListener("focusout", this.handleRootFocusOut);
    window.addEventListener("keydown", this.handleWindowKeyDown);
    document.addEventListener("pointerdown", this.handleDocumentPointerDown);
  }

  private syncVisibility(): void {
    const visible = this.enabled && this.headings.length > 0;
    this.rootEl.hidden = !visible;
    if (!visible && this.open) {
      this.setOpen(false);
    }
  }

  private setOpen(nextOpen: boolean): void {
    const clampedOpen = nextOpen && this.enabled && this.headings.length > 0;
    if (this.open === clampedOpen) {
      return;
    }
    this.open = clampedOpen;
    this.rootEl.classList.toggle("is-open", clampedOpen);
    this.railEl.setAttribute("aria-expanded", String(clampedOpen));
    this.popoverEl.setAttribute("aria-hidden", String(!clampedOpen));
    if (clampedOpen) {
      this.scrollActiveItemIntoView();
    }
    this.onOpenChange?.(clampedOpen);
  }

  private scrollActiveItemIntoView(): void {
    const activeItem = this.listEl.querySelector<HTMLButtonElement>(
      ".prism-toc-item.is-active",
    );
    if (activeItem) {
      activeItem.scrollIntoView?.({ block: "nearest" });
    }
  }

  isOpen(): boolean {
    return this.open;
  }

  close(): void {
    this.cancelCloseTimer();
    this.setOpen(false);
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) {
      return;
    }
    this.enabled = enabled;
    if (!enabled) {
      this.close();
    }
    this.syncVisibility();
  }

  scheduleHeadingsUpdate(getHeadings: () => HeadingNode[]): void {
    if (this.updateTimer !== null) {
      window.clearTimeout(this.updateTimer);
    }
    this.updateTimer = window.setTimeout(() => {
      this.updateTimer = null;
      this.setHeadings(getHeadings());
    }, TOC_UPDATE_DEBOUNCE_MS);
  }

  setHeadings(headings: HeadingNode[]): void {
    if (this.updateTimer !== null) {
      window.clearTimeout(this.updateTimer);
      this.updateTimer = null;
    }
    const unchanged =
      this.listEl.childElementCount > 0 &&
      areTocHeadingsEqual(this.headings, headings);
    this.headings = headings;
    if (unchanged) {
      this.syncVisibility();
      return;
    }
    if (
      this.activeHeadingId &&
      !headings.some((h) => h.id === this.activeHeadingId)
    ) {
      this.activeHeadingId = headings[0]?.id ?? null;
    } else if (!this.activeHeadingId && headings.length > 0) {
      this.activeHeadingId = headings[0].id;
    }
    const prevScrollTop = this.popoverEl.scrollTop;
    this.render();
    this.popoverEl.scrollTop = prevScrollTop;
    this.syncVisibility();
  }

  setActiveHeading(headingId: string | null): void {
    const resolved = headingId ?? this.headings[0]?.id ?? null;
    if (this.activeHeadingId === resolved) {
      return;
    }
    this.activeHeadingId = resolved;

    const bars =
      this.barsWrapEl.querySelectorAll<HTMLElement>(".prism-toc-bar");
    for (const bar of bars) {
      const isMatch = resolved !== null && bar.dataset.headingId === resolved;
      bar.classList.toggle("is-active", isMatch);
    }

    const items =
      this.listEl.querySelectorAll<HTMLButtonElement>(".prism-toc-item");
    let activeEl: HTMLButtonElement | null = null;
    for (const item of items) {
      const isMatch = resolved !== null && item.dataset.headingId === resolved;
      item.classList.toggle("is-active", isMatch);
      if (isMatch) {
        item.setAttribute("aria-current", "location");
        activeEl = item;
      } else {
        item.removeAttribute("aria-current");
      }
    }

    if (activeEl && this.open) {
      activeEl.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    }
  }

  private render(): void {
    this.barsWrapEl.textContent = "";
    this.listEl.textContent = "";

    this.barsWrapEl.classList.toggle("is-compact", this.headings.length > 24);
    this.barsWrapEl.classList.toggle("is-dense", this.headings.length > 42);

    if (this.headings.length === 0) {
      return;
    }

    const minLevel = this.headings.reduce(
      (min, h) => Math.min(min, h.level),
      6,
    );

    const barsFrag = document.createDocumentFragment();
    const listFrag = document.createDocumentFragment();

    for (const heading of this.headings) {
      const depth = Math.min(3, Math.max(0, heading.level - minLevel));
      const isActive = this.activeHeadingId === heading.id;

      // 1. Collapsed mini-bar tick
      const bar = document.createElement("span");
      bar.className = `prism-toc-bar prism-toc-bar-d${depth}`;
      if (isActive) {
        bar.classList.add("is-active");
      }
      bar.dataset.headingId = heading.id;
      bar.dataset.depth = String(depth);
      barsFrag.appendChild(bar);

      // 2. Floating TOC entry
      const li = document.createElement("li");
      li.className = "prism-toc-li";

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `prism-toc-item prism-toc-lvl-${heading.level}`;
      if (isActive) {
        btn.classList.add("is-active");
        btn.setAttribute("aria-current", "location");
      }
      btn.dataset.headingId = heading.id;
      btn.dataset.depth = String(depth);
      btn.style.setProperty("--prism-toc-depth", String(depth));
      btn.title = heading.text;

      const label = document.createElement("span");
      label.className = "prism-toc-item-text";
      label.textContent = heading.text;
      btn.appendChild(label);

      btn.addEventListener("click", () => {
        this.setActiveHeading(heading.id);
        this.onSelectHeading(heading.id);
      });

      li.appendChild(btn);
      listFrag.appendChild(li);
    }

    this.barsWrapEl.appendChild(barsFrag);
    this.listEl.appendChild(listFrag);
  }

  destroy(): void {
    this.unsubscribeI18n?.();
    this.unsubscribeI18n = null;
    if (this.updateTimer !== null) {
      window.clearTimeout(this.updateTimer);
      this.updateTimer = null;
    }
    this.cancelCloseTimer();
    this.railEl.removeEventListener("mouseenter", this.handleHoverEnter);
    this.railEl.removeEventListener("mouseleave", this.handleHoverLeave);
    this.railEl.removeEventListener("click", this.handleRailClick);
    this.popoverEl.removeEventListener("mouseenter", this.handleHoverEnter);
    this.popoverEl.removeEventListener("mouseleave", this.handleHoverLeave);
    this.rootEl.removeEventListener("focusin", this.handleRootFocusIn);
    this.rootEl.removeEventListener("focusout", this.handleRootFocusOut);
    window.removeEventListener("keydown", this.handleWindowKeyDown);
    document.removeEventListener("pointerdown", this.handleDocumentPointerDown);
  }
}
