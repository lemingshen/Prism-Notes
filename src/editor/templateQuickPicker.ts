import { t } from "../shared/i18n";
import { createTemplateIconElement } from "../shared/templateIcons";
import {
  searchTemplatesFuzzy,
  type FuzzyTemplateMatch,
} from "../shared/templateSearch";
import type { NoteTemplate } from "../shared/types";

const SVG_NS = "http://www.w3.org/2000/svg";

export interface TemplateQuickPickerAnchorRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface TemplateQuickPickerOpenOptions {
  anchorRect: TemplateQuickPickerAnchorRect;
  templates: readonly NoteTemplate[];
  defaultTemplateId?: string;
  initialQuery?: string;
  triggerSource: "toolbar" | "slash";
}

export interface TemplateQuickPickerCallbacks {
  onSelectTemplate: (template: NoteTemplate) => void;
  onOpenGallery: () => void;
  onClose?: (
    reason: "select" | "gallery" | "escape" | "outside" | "api",
  ) => void;
}

function createSearchSvg(doc: Document): SVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "prism-tpl-picker-search-icon");

  const circle = doc.createElementNS(SVG_NS, "circle");
  circle.setAttribute("cx", "7.1");
  circle.setAttribute("cy", "7.1");
  circle.setAttribute("r", "4.7");
  circle.setAttribute("fill", "none");
  circle.setAttribute("stroke", "currentColor");
  circle.setAttribute("stroke-width", "1.45");

  const line = doc.createElementNS(SVG_NS, "line");
  line.setAttribute("x1", "10.6");
  line.setAttribute("y1", "10.6");
  line.setAttribute("x2", "13.8");
  line.setAttribute("y2", "13.8");
  line.setAttribute("stroke", "currentColor");
  line.setAttribute("stroke-width", "1.45");
  line.setAttribute("stroke-linecap", "round");

  svg.append(circle, line);
  return svg;
}

function createGalleryGridSvg(doc: Document): SVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("aria-hidden", "true");

  const rects: Array<[string, string]> = [
    ["2.2", "2.2"],
    ["9.2", "2.2"],
    ["2.2", "9.2"],
    ["9.2", "9.2"],
  ];
  for (const [x, y] of rects) {
    const r = doc.createElementNS(SVG_NS, "rect");
    r.setAttribute("x", x);
    r.setAttribute("y", y);
    r.setAttribute("width", "4.6");
    r.setAttribute("height", "4.6");
    r.setAttribute("rx", "1.1");
    r.setAttribute("fill", "none");
    r.setAttribute("stroke", "currentColor");
    r.setAttribute("stroke-width", "1.3");
    svg.appendChild(r);
  }
  return svg;
}

function appendHighlightedName(
  doc: Document,
  target: HTMLElement,
  name: string,
  indices: readonly number[],
): void {
  if (indices.length === 0) {
    target.textContent = name;
    return;
  }
  const matchSet = new Set<number>(indices);
  target.textContent = "";
  let i = 0;
  while (i < name.length) {
    const isHit = matchSet.has(i);
    let j = i + 1;
    while (j < name.length && matchSet.has(j) === isHit) {
      j += 1;
    }
    const chunk = name.slice(i, j);
    if (isHit) {
      const mark = doc.createElement("mark");
      mark.className = "prism-tpl-match";
      mark.textContent = chunk;
      target.appendChild(mark);
    } else {
      target.appendChild(doc.createTextNode(chunk));
    }
    i = j;
  }
}

/**
 * Floating, fuzzy-searchable Template Quick Picker triggered either by typing
 * `/template` (or `/tpl`) inside the note editor or by clicking the toolbar
 * `Templates` icon (REQ-11 AC3).
 */
export class TemplateQuickPickerController {
  private doc: Document;
  private callbacks: TemplateQuickPickerCallbacks;
  private popoverEl: HTMLDivElement | null = null;
  private searchInputEl: HTMLInputElement | null = null;
  private clearBtnEl: HTMLButtonElement | null = null;
  private countBadgeEl: HTMLSpanElement | null = null;
  private listEl: HTMLDivElement | null = null;

  private templates: NoteTemplate[] = [];
  private defaultTemplateId = "";
  private query = "";
  private matches: FuzzyTemplateMatch[] = [];
  private activeIndex = 0;
  private anchorRect: TemplateQuickPickerAnchorRect | null = null;
  private triggerSource: "toolbar" | "slash" = "toolbar";

  constructor(doc: Document, callbacks: TemplateQuickPickerCallbacks) {
    this.doc = doc;
    this.callbacks = callbacks;
  }

  isOpen(): boolean {
    return this.popoverEl !== null;
  }

  getTriggerSource(): "toolbar" | "slash" | null {
    return this.popoverEl ? this.triggerSource : null;
  }

  open(options: TemplateQuickPickerOpenOptions): void {
    this.templates = options.templates.slice();
    this.defaultTemplateId = options.defaultTemplateId ?? "";
    this.query = options.initialQuery ?? "";
    this.anchorRect = options.anchorRect;
    this.triggerSource = options.triggerSource;
    this.activeIndex = 0;

    if (!this.popoverEl) {
      this.buildPopoverDom();
      this.doc.addEventListener("mousedown", this.handleOutsideMouseDown, true);
      window.addEventListener("resize", this.handleWindowResize);
    }

    if (this.searchInputEl) {
      this.searchInputEl.value = this.query;
    }
    this.syncClearButtonVisibility();

    this.renderMatches();
    this.positionPopover();

    // Focus search input so the user can immediately type fuzzy keywords
    this.searchInputEl?.focus();
    if (this.searchInputEl && this.query.length > 0) {
      const len = this.query.length;
      this.searchInputEl.setSelectionRange?.(len, len);
    }
  }

  updateTemplates(
    templates: readonly NoteTemplate[],
    defaultTemplateId?: string,
  ): void {
    this.templates = templates.slice();
    if (defaultTemplateId !== undefined) {
      this.defaultTemplateId = defaultTemplateId;
    }
    if (!this.popoverEl) {
      return;
    }
    const prevSelectedId = this.matches[this.activeIndex]?.template.id;
    this.renderMatches(prevSelectedId);
    this.positionPopover();
  }

  close(
    reason: "select" | "gallery" | "escape" | "outside" | "api" = "api",
  ): void {
    if (!this.popoverEl) {
      return;
    }
    this.doc.removeEventListener(
      "mousedown",
      this.handleOutsideMouseDown,
      true,
    );
    window.removeEventListener("resize", this.handleWindowResize);
    this.popoverEl.remove();
    this.popoverEl = null;
    this.searchInputEl = null;
    this.clearBtnEl = null;
    this.countBadgeEl = null;
    this.listEl = null;
    this.matches = [];
    this.anchorRect = null;
    this.callbacks.onClose?.(reason);
  }

  destroy(): void {
    this.close("api");
  }

  private buildPopoverDom(): void {
    const doc = this.doc;
    const popover = doc.createElement("div");
    popover.className = "prism-tpl-picker";
    popover.setAttribute("role", "dialog");
    popover.setAttribute("aria-label", "Insert Template");

    // Header: fuzzy search box + live count badge
    const header = doc.createElement("div");
    header.className = "prism-tpl-picker-header";

    const searchWrap = doc.createElement("div");
    searchWrap.className = "prism-tpl-picker-search-wrap";
    searchWrap.appendChild(createSearchSvg(doc));

    const input = doc.createElement("input");
    input.type = "text";
    input.id = "prism-tpl-picker-search";
    input.className = "prism-tpl-picker-search";
    input.placeholder = t(
      "mdnote-picker-search-placeholder",
      undefined,
      "Search templates (e.g. paper, rfc, cornell)…",
    );
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "true");
    input.setAttribute("aria-controls", "prism-tpl-picker-list");
    input.setAttribute("aria-label", "Search templates");
    input.setAttribute("autocomplete", "off");
    input.setAttribute("spellcheck", "false");
    input.addEventListener("input", () => {
      this.query = input.value;
      this.activeIndex = 0;
      this.syncClearButtonVisibility();
      this.renderMatches();
      this.positionPopover();
    });

    const clearBtn = doc.createElement("button");
    clearBtn.type = "button";
    clearBtn.id = "prism-tpl-picker-clear";
    clearBtn.className = "prism-tpl-picker-clear";
    clearBtn.setAttribute("aria-label", "Clear search");
    clearBtn.title = "Clear search";
    clearBtn.textContent = "×";
    clearBtn.hidden = true;
    clearBtn.addEventListener("mousedown", (event) => {
      event.preventDefault();
    });
    clearBtn.addEventListener("click", () => {
      this.query = "";
      if (this.searchInputEl) {
        this.searchInputEl.value = "";
        this.searchInputEl.focus();
      }
      this.activeIndex = 0;
      this.syncClearButtonVisibility();
      this.renderMatches();
      this.positionPopover();
    });

    const countBadge = doc.createElement("span");
    countBadge.className = "prism-tpl-picker-count";
    countBadge.textContent = "0";

    searchWrap.append(input, clearBtn, countBadge);
    header.appendChild(searchWrap);

    // Body: ranked fuzzy listbox
    const list = doc.createElement("div");
    list.id = "prism-tpl-picker-list";
    list.className = "prism-tpl-picker-list";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Matching templates");

    // Footer: Gallery & Manager launcher + keyboard hints
    const footer = doc.createElement("div");
    footer.className = "prism-tpl-picker-footer";

    const galleryBtn = doc.createElement("button");
    galleryBtn.type = "button";
    galleryBtn.id = "prism-tpl-picker-open-gallery";
    galleryBtn.className = "prism-tpl-picker-gallery-btn";
    galleryBtn.appendChild(createGalleryGridSvg(doc));
    const galleryLabel = doc.createElement("span");
    galleryLabel.textContent = t(
      "mdnote-picker-manage",
      undefined,
      "Browse Gallery & Manage…",
    );
    galleryBtn.appendChild(galleryLabel);
    galleryBtn.addEventListener("click", () => {
      this.close("gallery");
      this.callbacks.onOpenGallery();
    });

    const hints = doc.createElement("span");
    hints.className = "prism-tpl-picker-hints";
    for (const keyText of ["↑↓", "↵", "Esc"]) {
      const kbd = doc.createElement("kbd");
      kbd.className = "prism-tpl-picker-kbd";
      kbd.textContent = keyText;
      hints.appendChild(kbd);
    }

    footer.append(galleryBtn, hints);

    popover.append(header, list, footer);
    popover.addEventListener("keydown", this.handleKeyDown);
    doc.body.appendChild(popover);

    this.popoverEl = popover;
    this.searchInputEl = input;
    this.clearBtnEl = clearBtn;
    this.countBadgeEl = countBadge;
    this.listEl = list;
  }

  private syncClearButtonVisibility(): void {
    if (this.clearBtnEl) {
      this.clearBtnEl.hidden = this.query.length === 0;
    }
  }

  private renderMatches(preserveTemplateId?: string): void {
    const list = this.listEl;
    if (!list) {
      return;
    }
    this.matches = searchTemplatesFuzzy(this.templates, this.query);
    if (this.countBadgeEl) {
      this.countBadgeEl.textContent = String(this.matches.length);
    }

    if (preserveTemplateId) {
      const idx = this.matches.findIndex(
        (m) => m.template.id === preserveTemplateId,
      );
      this.activeIndex = idx >= 0 ? idx : 0;
    } else if (this.activeIndex >= this.matches.length) {
      this.activeIndex = Math.max(0, this.matches.length - 1);
    }

    const doc = this.doc;
    list.textContent = "";

    if (this.matches.length === 0) {
      const empty = doc.createElement("div");
      empty.className = "prism-tpl-picker-empty";
      empty.textContent = this.query.trim()
        ? `${t("mdnote-picker-empty", undefined, "No templates matching")} "${this.query.trim()}"`
        : t("mdnote-picker-empty", undefined, "No templates available");
      list.appendChild(empty);
      this.searchInputEl?.removeAttribute("aria-activedescendant");
      return;
    }

    this.matches.forEach((match, idx) => {
      const tpl = match.template;
      const isActive = idx === this.activeIndex;
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.id = `prism-tpl-picker-opt-${idx}`;
      btn.className = isActive
        ? "prism-tpl-picker-item is-active"
        : "prism-tpl-picker-item";
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", isActive ? "true" : "false");
      btn.dataset.templateId = tpl.id;
      btn.dataset.index = String(idx);

      const iconWrap = doc.createElement("span");
      iconWrap.className = "prism-tpl-picker-item-icon";
      iconWrap.appendChild(createTemplateIconElement(doc, tpl.id, 13));

      const copy = doc.createElement("div");
      copy.className = "prism-tpl-picker-item-copy";

      const topRow = doc.createElement("div");
      topRow.className = "prism-tpl-picker-item-top";

      const title = doc.createElement("span");
      title.className = "prism-tpl-picker-item-title";
      appendHighlightedName(doc, title, tpl.name, match.nameIndices);
      topRow.appendChild(title);

      const badges = doc.createElement("span");
      badges.className = "prism-tpl-picker-item-badges";

      if (tpl.id === this.defaultTemplateId) {
        const defPill = doc.createElement("span");
        defPill.className = "prism-tpl-picker-pill is-default";
        defPill.textContent = t(
          "mdnote-picker-default-badge",
          undefined,
          "Default",
        );
        badges.appendChild(defPill);
      }
      if (tpl.category) {
        const catPill = doc.createElement("span");
        catPill.className = "prism-tpl-picker-pill";
        catPill.textContent = tpl.category;
        badges.appendChild(catPill);
      }

      topRow.appendChild(badges);
      copy.appendChild(topRow);

      if (tpl.description) {
        const desc = doc.createElement("div");
        desc.className = "prism-tpl-picker-item-desc";
        desc.textContent = tpl.description;
        copy.appendChild(desc);
      }

      const enterHint = doc.createElement("span");
      enterHint.className = "prism-tpl-picker-item-enter";
      enterHint.setAttribute("aria-hidden", "true");
      enterHint.textContent = "↵";

      btn.append(iconWrap, copy, enterHint);

      btn.addEventListener("mouseenter", () => {
        if (this.activeIndex !== idx) {
          this.setActiveIndex(idx, false);
        }
      });
      btn.addEventListener("mousedown", (event) => {
        event.preventDefault();
      });
      btn.addEventListener("click", () => {
        this.selectMatch(tpl);
      });

      list.appendChild(btn);
    });

    this.searchInputEl?.setAttribute(
      "aria-activedescendant",
      `prism-tpl-picker-opt-${this.activeIndex}`,
    );
  }

  private setActiveIndex(nextIndex: number, scrollIntoView: boolean): void {
    if (this.matches.length === 0 || !this.listEl) {
      return;
    }
    const wrapped =
      ((nextIndex % this.matches.length) + this.matches.length) %
      this.matches.length;
    this.activeIndex = wrapped;

    const buttons = this.listEl.querySelectorAll<HTMLButtonElement>(
      ".prism-tpl-picker-item",
    );
    buttons.forEach((btn, idx) => {
      const active = idx === this.activeIndex;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
      if (active && scrollIntoView) {
        btn.scrollIntoView?.({ block: "nearest" });
      }
    });
    this.searchInputEl?.setAttribute(
      "aria-activedescendant",
      `prism-tpl-picker-opt-${this.activeIndex}`,
    );
  }

  private selectMatch(tpl: NoteTemplate): void {
    this.close("select");
    this.callbacks.onSelectTemplate(tpl);
  }

  private positionPopover(): void {
    if (!this.popoverEl || !this.anchorRect) {
      return;
    }
    const pad = 8;
    const winW = window.innerWidth || 640;
    const winH = window.innerHeight || 480;
    const measured = this.popoverEl.getBoundingClientRect();
    const width = Math.min(
      measured.width || 336,
      Math.max(220, winW - pad * 2),
    );
    const height = measured.height || 310;

    let left =
      this.triggerSource === "toolbar"
        ? this.anchorRect.right - width
        : this.anchorRect.left;
    if (left + width + pad > winW) {
      left = winW - width - pad;
    }
    if (left < pad) {
      left = pad;
    }

    let top = this.anchorRect.bottom + 6;
    if (top + height + pad > winH && this.anchorRect.top - height - 6 >= pad) {
      top = this.anchorRect.top - height - 6;
    } else if (top + height + pad > winH) {
      top = Math.max(pad, winH - height - pad);
    }

    this.popoverEl.style.left = `${Math.round(left)}px`;
    this.popoverEl.style.top = `${Math.round(top)}px`;
  }

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.popoverEl) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.close("escape");
      return;
    }
    if (
      event.key === "Backspace" &&
      this.triggerSource === "slash" &&
      this.searchInputEl !== null &&
      event.target === this.searchInputEl &&
      this.searchInputEl.value === ""
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.close("escape");
      return;
    }
    if (
      event.key === "ArrowDown" ||
      (event.ctrlKey && !event.metaKey && !event.altKey && event.key === "n")
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.setActiveIndex(this.activeIndex + 1, true);
      return;
    }
    if (
      event.key === "ArrowUp" ||
      (event.ctrlKey && !event.metaKey && !event.altKey && event.key === "p")
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.setActiveIndex(this.activeIndex - 1, true);
      return;
    }
    if (
      (event.key === "Home" || event.key === "End") &&
      this.query === "" &&
      this.matches.length > 0
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.setActiveIndex(
        event.key === "Home" ? 0 : this.matches.length - 1,
        true,
      );
      return;
    }
    if (event.key === "Enter") {
      const targetEl = event.target as HTMLElement | null;
      if (targetEl?.closest("#prism-tpl-picker-open-gallery")) {
        return;
      }
      const target = this.matches[this.activeIndex]?.template;
      if (target) {
        event.preventDefault();
        event.stopPropagation();
        this.selectMatch(target);
      }
    }
  };

  private handleOutsideMouseDown = (event: MouseEvent): void => {
    if (!this.popoverEl) {
      return;
    }
    const target = event.target as Node | null;
    if (!target || this.popoverEl.contains(target)) {
      return;
    }
    // Let the toolbar button's own click handler handle toggling when clicked
    const templatesBtn = this.doc.getElementById("prism-templates-btn");
    if (templatesBtn && templatesBtn.contains(target)) {
      return;
    }
    this.close("outside");
  };

  private handleWindowResize = (): void => {
    this.positionPopover();
  };
}
