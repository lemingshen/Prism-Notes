import { onI18nChange, t } from "../shared/i18n";
import type {
  MarkdownExportOptions,
  NoteExportFormat,
} from "../shared/noteExport";

const SVG_NS = "http://www.w3.org/2000/svg";

export interface ExportMenuCallbacks {
  onExport: (
    format: NoteExportFormat,
    options: MarkdownExportOptions,
  ) => Promise<void> | void;
  onOptionsChange?: (options: MarkdownExportOptions) => void;
  onOpenChange?: (open: boolean) => void;
}

function createSvgIcon(kind: NoteExportFormat): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("prism-export-item-icon");

  const addPath = (d: string, strokeWidth = "1.35"): void => {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    p.setAttribute("fill", "none");
    p.setAttribute("stroke", "currentColor");
    p.setAttribute("stroke-width", strokeWidth);
    p.setAttribute("stroke-linecap", "round");
    p.setAttribute("stroke-linejoin", "round");
    svg.appendChild(p);
  };

  if (kind === "markdown") {
    addPath(
      "M2.2 3.4h11.6a1.1 1.1 0 0 1 1.1 1.1v7a1.1 1.1 0 0 1-1.1 1.1H2.2a1.1 1.1 0 0 1-1.1-1.1v-7a1.1 1.1 0 0 1 1.1-1.1Z",
    );
    addPath(
      "M3.6 10.2V5.8l2 2.2 2-2.2v4.4M11.3 5.8v4.2m0 0-1.5-1.5m1.5 1.5 1.5-1.5",
      "1.25",
    );
  } else if (kind === "html") {
    addPath("M5.6 4.4 2.2 8l3.4 3.6M10.4 4.4 13.8 8l-3.4 3.6M8.9 3.2 7.1 12.8");
  } else {
    addPath(
      "M4 1.8h5.4L13 5.4v8.8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V2.8a1 1 0 0 1 1-1Z",
    );
    addPath("M9.2 1.8v3.8H13M5.4 9.5h5.2M5.4 12h3.4");
  }
  return svg;
}

/**
 * Floating Export Note popover attached to `#prism-export-btn` in both
 * embedded and standalone note editors (REQ-27 AC1 & AC2).
 */
export class ExportMenuController {
  private readonly triggerBtn: HTMLButtonElement;
  private readonly callbacks: ExportMenuCallbacks;
  private readonly popoverEl: HTMLDivElement;
  private readonly formatButtons = new Map<
    NoteExportFormat,
    HTMLButtonElement
  >();
  private readonly yamlCheckbox: HTMLInputElement;
  private readonly keepLinksCheckbox: HTMLInputElement;
  private readonly headerEl: HTMLDivElement;
  private readonly formatTitleEls = new Map<
    NoteExportFormat,
    HTMLSpanElement
  >();
  private readonly formatDescEls = new Map<NoteExportFormat, HTMLSpanElement>();
  private readonly yamlTitleEl: HTMLSpanElement;
  private readonly yamlHintEl: HTMLSpanElement;
  private readonly keepLinksTitleEl: HTMLSpanElement;
  private readonly keepLinksHintEl: HTMLSpanElement;
  private readonly unsubscribeI18n: () => void;
  private isOpen = false;
  private busyFormat: NoteExportFormat | null = null;
  private options: MarkdownExportOptions = {
    includeYamlFrontmatter: true,
    keepZoteroDeepLinks: true,
  };

  private readonly onTriggerClick: (event: MouseEvent) => void;
  private readonly onDocumentPointerDown: (event: MouseEvent) => void;
  private readonly onDocumentKeydown: (event: KeyboardEvent) => void;
  private readonly onWindowResize: () => void;

  constructor(triggerBtn: HTMLButtonElement, callbacks: ExportMenuCallbacks) {
    this.triggerBtn = triggerBtn;
    this.callbacks = callbacks;

    const popover = document.createElement("div");
    popover.id = "prism-export-popover";
    popover.className = "prism-export-popover";
    popover.setAttribute("role", "menu");
    popover.setAttribute("aria-label", "Export Note");
    popover.hidden = true;

    const heading = document.createElement("div");
    heading.className = "prism-export-popover-header";
    heading.textContent = t("mdnote-export-header", undefined, "Export Note");
    popover.appendChild(heading);
    this.headerEl = heading;

    const actionsGroup = document.createElement("div");
    actionsGroup.className = "prism-export-actions";

    const formats: Array<{
      format: NoteExportFormat;
      label: string;
      desc: string;
      badge: string;
    }> = [
      {
        format: "markdown",
        label: t("mdnote-export-md-label", undefined, "Markdown"),
        desc: t(
          "mdnote-export-md-desc",
          undefined,
          "Clean .md with adjacent assets/ images",
        ),
        badge: ".md",
      },
      {
        format: "html",
        label: t("mdnote-export-html-label", undefined, "HTML Document"),
        desc: t(
          "mdnote-export-html-desc",
          undefined,
          "Self-contained offline web page",
        ),
        badge: ".html",
      },
      {
        format: "pdf",
        label: t("mdnote-export-pdf-label", undefined, "PDF Document"),
        desc: t(
          "mdnote-export-pdf-desc",
          undefined,
          "Print-ready vector PDF with math & diagrams",
        ),
        badge: ".pdf",
      },
    ];

    for (const item of formats) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "prism-export-item-btn";
      btn.setAttribute("role", "menuitem");
      btn.dataset.exportFormat = item.format;

      btn.appendChild(createSvgIcon(item.format));

      const textWrap = document.createElement("span");
      textWrap.className = "prism-export-item-text";
      const titleEl = document.createElement("span");
      titleEl.className = "prism-export-item-title";
      titleEl.textContent = item.label;
      const descEl = document.createElement("span");
      descEl.className = "prism-export-item-desc";
      descEl.textContent = item.desc;
      this.formatTitleEls.set(item.format, titleEl);
      this.formatDescEls.set(item.format, descEl);
      textWrap.appendChild(titleEl);
      textWrap.appendChild(descEl);
      btn.appendChild(textWrap);

      const badgeEl = document.createElement("span");
      badgeEl.className = "prism-export-item-badge";
      badgeEl.textContent = item.badge;
      btn.appendChild(badgeEl);

      btn.addEventListener("click", () => {
        if (this.busyFormat) {
          return;
        }
        const currentOpts = this.getOptions();
        this.close();
        void this.callbacks.onExport(item.format, currentOpts);
      });

      this.formatButtons.set(item.format, btn);
      actionsGroup.appendChild(btn);
    }
    popover.appendChild(actionsGroup);

    const sep = document.createElement("div");
    sep.className = "prism-export-divider";
    sep.setAttribute("role", "separator");
    popover.appendChild(sep);

    const optionsGroup = document.createElement("div");
    optionsGroup.className = "prism-export-options";

    const optionsHeading = document.createElement("div");
    optionsHeading.className = "prism-export-options-heading";
    optionsHeading.textContent = "Export Options";
    optionsGroup.appendChild(optionsHeading);

    const createOptionRow = (
      id: string,
      title: string,
      hint: string,
      initialChecked: boolean,
      onChange: (checked: boolean) => void,
    ): {
      checkbox: HTMLInputElement;
      titleEl: HTMLSpanElement;
      hintEl: HTMLSpanElement;
    } => {
      const label = document.createElement("label");
      label.className = "prism-export-option-row";
      label.setAttribute("for", id);

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.id = id;
      checkbox.className = "prism-export-option-checkbox";
      checkbox.checked = initialChecked;
      checkbox.addEventListener("change", () => {
        onChange(checkbox.checked);
      });

      const body = document.createElement("span");
      body.className = "prism-export-option-text";
      const labelTitle = document.createElement("span");
      labelTitle.className = "prism-export-option-title";
      labelTitle.textContent = title;
      const labelHint = document.createElement("span");
      labelHint.className = "prism-export-option-hint";
      labelHint.textContent = hint;
      body.appendChild(labelTitle);
      body.appendChild(labelHint);

      label.appendChild(checkbox);
      label.appendChild(body);
      optionsGroup.appendChild(label);
      return { checkbox, titleEl: labelTitle, hintEl: labelHint };
    };

    const yamlRow = createOptionRow(
      "prism-export-opt-yaml",
      t("mdnote-export-opt-yaml", undefined, "Include YAML frontmatter"),
      t(
        "mdnote-export-opt-yaml-title",
        undefined,
        "Title, authors, year, doi, tags (.md YAML / .html & .pdf header)",
      ),
      this.options.includeYamlFrontmatter,
      (checked) => {
        this.options = {
          ...this.options,
          includeYamlFrontmatter: checked,
        };
        this.callbacks.onOptionsChange?.(this.getOptions());
      },
    );
    this.yamlCheckbox = yamlRow.checkbox;
    this.yamlTitleEl = yamlRow.titleEl;
    this.yamlHintEl = yamlRow.hintEl;

    const linksRow = createOptionRow(
      "prism-export-opt-zotero-links",
      t("mdnote-export-opt-links", undefined, "Keep zotero:// PDF deep links"),
      t(
        "mdnote-export-opt-links-title",
        undefined,
        "Uncheck to strip to plain (Author, Year, p. X) citations",
      ),
      this.options.keepZoteroDeepLinks,
      (checked) => {
        this.options = {
          ...this.options,
          keepZoteroDeepLinks: checked,
        };
        this.callbacks.onOptionsChange?.(this.getOptions());
      },
    );
    this.keepLinksCheckbox = linksRow.checkbox;
    this.keepLinksTitleEl = linksRow.titleEl;
    this.keepLinksHintEl = linksRow.hintEl;

    popover.appendChild(optionsGroup);
    document.body.appendChild(popover);
    this.popoverEl = popover;

    this.unsubscribeI18n = onI18nChange(() => {
      this.refreshLocale();
    });

    this.onTriggerClick = (event: MouseEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      if (this.isOpen) {
        this.close();
      } else {
        this.open();
      }
    };

    this.onDocumentPointerDown = (event: MouseEvent): void => {
      if (!this.isOpen) {
        return;
      }
      const target = event.target as Node | null;
      if (
        target &&
        (this.popoverEl.contains(target) || this.triggerBtn.contains(target))
      ) {
        return;
      }
      this.close();
    };

    this.onDocumentKeydown = (event: KeyboardEvent): void => {
      if (!this.isOpen) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.close();
        this.triggerBtn.focus();
        return;
      }
      if (
        event.key === "ArrowDown" ||
        event.key === "ArrowUp" ||
        event.key === "Home" ||
        event.key === "End"
      ) {
        const items = Array.from(this.formatButtons.values());
        const activeIdx = items.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        if (activeIdx !== -1) {
          event.preventDefault();
          const nextIdx =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? items.length - 1
                : event.key === "ArrowDown"
                  ? (activeIdx + 1) % items.length
                  : (activeIdx - 1 + items.length) % items.length;
          items[nextIdx]?.focus();
        }
      }
    };

    this.onWindowResize = (): void => {
      if (this.isOpen) {
        this.reposition();
      }
    };

    this.triggerBtn.addEventListener("click", this.onTriggerClick);
    document.addEventListener("mousedown", this.onDocumentPointerDown, true);
    document.addEventListener("keydown", this.onDocumentKeydown, true);
    window.addEventListener("resize", this.onWindowResize);
  }

  public getOptions(): MarkdownExportOptions {
    return { ...this.options };
  }

  public setOptions(next: Partial<MarkdownExportOptions>): void {
    if (typeof next.includeYamlFrontmatter === "boolean") {
      this.options.includeYamlFrontmatter = next.includeYamlFrontmatter;
      this.yamlCheckbox.checked = next.includeYamlFrontmatter;
    }
    if (typeof next.keepZoteroDeepLinks === "boolean") {
      this.options.keepZoteroDeepLinks = next.keepZoteroDeepLinks;
      this.keepLinksCheckbox.checked = next.keepZoteroDeepLinks;
    }
  }

  public setBusy(format: NoteExportFormat | null): void {
    this.busyFormat = format;
    this.triggerBtn.classList.toggle("is-busy", format !== null);
    this.triggerBtn.disabled = format !== null;
    const labelEl = this.triggerBtn.querySelector(".prism-export-label");
    if (labelEl) {
      labelEl.textContent = format ? "Exporting…" : "Export";
    }
    for (const [key, btn] of this.formatButtons.entries()) {
      btn.disabled = format !== null;
      btn.classList.toggle("is-busy", key === format);
    }
  }

  public isPopoverOpen(): boolean {
    return this.isOpen;
  }

  public open(): void {
    if (this.isOpen) {
      return;
    }
    this.isOpen = true;
    this.popoverEl.hidden = false;
    this.triggerBtn.setAttribute("aria-expanded", "true");
    this.reposition();
    this.callbacks.onOpenChange?.(true);
    const firstBtn = this.formatButtons.get("markdown");
    firstBtn?.focus();
  }

  public close(): void {
    if (!this.isOpen) {
      return;
    }
    this.isOpen = false;
    this.popoverEl.hidden = true;
    this.triggerBtn.setAttribute("aria-expanded", "false");
    this.callbacks.onOpenChange?.(false);
  }

  private reposition(): void {
    const triggerRect = this.triggerBtn.getBoundingClientRect();
    const popWidth = this.popoverEl.offsetWidth || 272;
    const popHeight = this.popoverEl.offsetHeight || 260;
    const viewportWidth = window.innerWidth || 600;
    const viewportHeight = window.innerHeight || 500;
    const pad = 8;

    let left = triggerRect.right - popWidth;
    if (left < pad) {
      left = pad;
    }
    if (left + popWidth > viewportWidth - pad) {
      left = Math.max(pad, viewportWidth - popWidth - pad);
    }

    let top = triggerRect.bottom + 6;
    if (top + popHeight > viewportHeight - pad) {
      top = Math.max(pad, triggerRect.top - popHeight - 6);
    }

    this.popoverEl.style.left = `${Math.round(left)}px`;
    this.popoverEl.style.top = `${Math.round(top)}px`;
  }

  public refreshLocale(): void {
    const header = t("mdnote-export-header", undefined, "Export Note");
    this.headerEl.textContent = header;
    this.popoverEl.setAttribute("aria-label", header);
    const mdTitle = this.formatTitleEls.get("markdown");
    const mdDesc = this.formatDescEls.get("markdown");
    if (mdTitle) {
      mdTitle.textContent = t("mdnote-export-md-label", undefined, "Markdown");
    }
    if (mdDesc) {
      mdDesc.textContent = t(
        "mdnote-export-md-desc",
        undefined,
        "Clean .md with adjacent assets/ images",
      );
    }
    const htmlTitle = this.formatTitleEls.get("html");
    const htmlDesc = this.formatDescEls.get("html");
    if (htmlTitle) {
      htmlTitle.textContent = t(
        "mdnote-export-html-label",
        undefined,
        "HTML Document",
      );
    }
    if (htmlDesc) {
      htmlDesc.textContent = t(
        "mdnote-export-html-desc",
        undefined,
        "Self-contained offline web page",
      );
    }
    const pdfTitle = this.formatTitleEls.get("pdf");
    const pdfDesc = this.formatDescEls.get("pdf");
    if (pdfTitle) {
      pdfTitle.textContent = t(
        "mdnote-export-pdf-label",
        undefined,
        "PDF Document",
      );
    }
    if (pdfDesc) {
      pdfDesc.textContent = t(
        "mdnote-export-pdf-desc",
        undefined,
        "Print-ready vector PDF with math & diagrams",
      );
    }
    this.yamlTitleEl.textContent = t(
      "mdnote-export-opt-yaml",
      undefined,
      "Include YAML frontmatter",
    );
    this.yamlHintEl.textContent = t(
      "mdnote-export-opt-yaml-title",
      undefined,
      "Title, authors, year, doi, tags (.md YAML / .html & .pdf header)",
    );
    this.keepLinksTitleEl.textContent = t(
      "mdnote-export-opt-links",
      undefined,
      "Keep zotero:// PDF deep links",
    );
    this.keepLinksHintEl.textContent = t(
      "mdnote-export-opt-links-title",
      undefined,
      "Uncheck to strip to plain (Author, Year, p. X) citations",
    );
  }

  public destroy(): void {
    this.unsubscribeI18n();
    this.close();
    this.triggerBtn.removeEventListener("click", this.onTriggerClick);
    document.removeEventListener("mousedown", this.onDocumentPointerDown, true);
    document.removeEventListener("keydown", this.onDocumentKeydown, true);
    window.removeEventListener("resize", this.onWindowResize);
    this.popoverEl.remove();
  }
}
