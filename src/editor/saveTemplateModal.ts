import { t } from "../shared/i18n";
import {
  deriveSuggestedTemplateFields,
  mergeTemplateCategories,
  stripPdfAnnotationBlocks,
} from "../shared/noteToTemplate";
import type { NoteTemplate } from "../shared/types";

const SVG_NS = "http://www.w3.org/2000/svg";
const QUICK_INSERT_VARIABLES = [
  "{{title}}",
  "{{authors}}",
  "{{year}}",
  "{{today}}",
  "{{cursor}}",
] as const;

export interface SaveTemplateSubmission {
  name: string;
  category: string;
  description: string;
  content: string;
  stripAnnotations: boolean;
}

export interface SaveTemplateModalOpenOptions {
  markdown: string;
  fallbackTitle?: string;
  categories?: readonly string[];
  mode?: "overlay" | "standalone";
}

export interface SaveTemplateModalCallbacks {
  onSubmit: (submission: SaveTemplateSubmission) => Promise<void> | void;
  onClose?: (
    reason: "cancel" | "escape" | "backdrop" | "saved" | "api",
  ) => void;
  /** Optional DOMPurify-sanitized Markdown renderer enabling the live Preview tab. */
  renderPreviewHtml?: (markdown: string) => string;
}

export interface SavedConfirmationActions {
  onDone: () => void;
  onOpenGallery: () => void;
}

function createBookmarkPlusSvg(doc: Document): SVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "15");
  svg.setAttribute("height", "15");
  svg.setAttribute("aria-hidden", "true");

  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute(
    "d",
    "M3.5 2.4A1.2 1.2 0 0 1 4.7 1.2h6.6a1.2 1.2 0 0 1 1.2 1.2v12.1L8 11.7l-4.5 2.8V2.4Z",
  );
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.35");
  path.setAttribute("stroke-linejoin", "round");

  const plusV = doc.createElementNS(SVG_NS, "line");
  plusV.setAttribute("x1", "8");
  plusV.setAttribute("y1", "4.3");
  plusV.setAttribute("x2", "8");
  plusV.setAttribute("y2", "8.7");
  plusV.setAttribute("stroke", "currentColor");
  plusV.setAttribute("stroke-width", "1.35");
  plusV.setAttribute("stroke-linecap", "round");

  const plusH = doc.createElementNS(SVG_NS, "line");
  plusH.setAttribute("x1", "5.8");
  plusH.setAttribute("y1", "6.5");
  plusH.setAttribute("x2", "10.2");
  plusH.setAttribute("y2", "6.5");
  plusH.setAttribute("stroke", "currentColor");
  plusH.setAttribute("stroke-width", "1.35");
  plusH.setAttribute("stroke-linecap", "round");

  svg.append(path, plusV, plusH);
  return svg;
}

function createCheckCircleSvg(doc: Document): SVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "26");
  svg.setAttribute("height", "26");
  svg.setAttribute("aria-hidden", "true");

  const circle = doc.createElementNS(SVG_NS, "circle");
  circle.setAttribute("cx", "12");
  circle.setAttribute("cy", "12");
  circle.setAttribute("r", "9.5");
  circle.setAttribute("fill", "none");
  circle.setAttribute("stroke", "currentColor");
  circle.setAttribute("stroke-width", "1.8");

  const check = doc.createElementNS(SVG_NS, "path");
  check.setAttribute("d", "M8.3 12.4 10.9 15l4.9-5.4");
  check.setAttribute("fill", "none");
  check.setAttribute("stroke", "currentColor");
  check.setAttribute("stroke-width", "2");
  check.setAttribute("stroke-linecap", "round");
  check.setAttribute("stroke-linejoin", "round");

  svg.append(circle, check);
  return svg;
}

function countNonEmptyLines(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) {
    return 0;
  }
  return trimmed.split("\n").length;
}

function populateSafePreviewNodes(
  doc: Document,
  target: HTMLElement,
  sanitizedHtml: string,
): void {
  target.textContent = "";
  const parsed = new DOMParser().parseFromString(sanitizedHtml, "text/html");
  for (const child of Array.from(parsed.body.childNodes)) {
    target.appendChild(doc.importNode(child, true));
  }
}

/**
 * Reusable compact "Save Note as Template" modal (REQ-12).
 * Renders either as a centered overlay inside an active note editor iframe
 * (`mode: "overlay"`) or full-surface inside the compact `saveTemplate.xhtml`
 * standalone dialog window (`mode: "standalone"`).
 */
export class SaveTemplateModalController {
  private doc: Document;
  private callbacks: SaveTemplateModalCallbacks;
  private hostContainer: HTMLElement;

  private rootEl: HTMLDivElement | null = null;
  private dialogEl: HTMLDivElement | null = null;
  private nameInputEl: HTMLInputElement | null = null;
  private categoryInputEl: HTMLInputElement | null = null;
  private categoryChipsEl: HTMLDivElement | null = null;
  private descInputEl: HTMLInputElement | null = null;
  private stripCheckboxEl: HTMLInputElement | null = null;
  private stripBadgeEl: HTMLSpanElement | null = null;
  private contentTextareaEl: HTMLTextAreaElement | null = null;
  private previewPaneEl: HTMLDivElement | null = null;
  private varBarEl: HTMLDivElement | null = null;
  private markdownTabBtnEl: HTMLButtonElement | null = null;
  private previewTabBtnEl: HTMLButtonElement | null = null;
  private contentStatsEl: HTMLSpanElement | null = null;
  private errorEl: HTMLDivElement | null = null;
  private submitBtnEl: HTMLButtonElement | null = null;
  private cancelBtnEl: HTMLButtonElement | null = null;

  private mode: "overlay" | "standalone" = "overlay";
  private contentTab: "markdown" | "preview" = "markdown";
  private submitting = false;
  private inConfirmationState = false;
  private confirmationDoneHandler: (() => void) | null = null;
  private beforeStripDraft = "";
  private lastAppliedStripped = "";
  private detectedAnnotationCount = 0;

  constructor(
    doc: Document,
    callbacks: SaveTemplateModalCallbacks,
    hostContainer?: HTMLElement,
  ) {
    this.doc = doc;
    this.callbacks = callbacks;
    this.hostContainer = hostContainer ?? doc.body;
  }

  isOpen(): boolean {
    return this.rootEl !== null;
  }

  open(options: SaveTemplateModalOpenOptions): void {
    this.close("api");

    this.mode = options.mode ?? "overlay";
    this.contentTab = "markdown";
    this.submitting = false;
    this.inConfirmationState = false;
    this.confirmationDoneHandler = null;

    const rawMarkdown = options.markdown ?? "";
    const suggested = deriveSuggestedTemplateFields(
      rawMarkdown,
      options.fallbackTitle,
    );
    const categories = mergeTemplateCategories(options.categories);
    this.detectedAnnotationCount = suggested.annotationCount;
    this.beforeStripDraft = rawMarkdown;
    this.lastAppliedStripped = "";

    const doc = this.doc;
    const root = doc.createElement("div");
    root.id = "prism-save-tpl-backdrop";
    root.className =
      this.mode === "standalone"
        ? "prism-save-tpl-root is-standalone"
        : "prism-save-tpl-root is-overlay";
    if (this.mode === "overlay") {
      root.addEventListener("mousedown", (event) => {
        if (event.target === root && !this.submitting) {
          this.close("backdrop");
        }
      });
    }

    const dialog = doc.createElement("div");
    dialog.className = "prism-save-tpl-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "prism-save-tpl-title");

    // Header
    const header = doc.createElement("div");
    header.className = "prism-save-tpl-header";

    const headerLead = doc.createElement("div");
    headerLead.className = "prism-save-tpl-header-lead";

    const iconBadge = doc.createElement("span");
    iconBadge.className = "prism-save-tpl-icon";
    iconBadge.appendChild(createBookmarkPlusSvg(doc));

    const headerCopy = doc.createElement("div");
    headerCopy.className = "prism-save-tpl-header-copy";

    const title = doc.createElement("h2");
    title.id = "prism-save-tpl-title";
    title.className = "prism-save-tpl-title";
    title.textContent = t(
      "mdnote-save-tpl-title",
      undefined,
      "Save Note as Template",
    );

    const subtitle = doc.createElement("p");
    subtitle.className = "prism-save-tpl-subtitle";
    subtitle.textContent = t(
      "mdnote-save-tpl-subtitle",
      undefined,
      "Reuse this note layout across papers via menus, Gallery, or /template.",
    );

    headerCopy.append(title, subtitle);
    headerLead.append(iconBadge, headerCopy);

    const closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.id = "prism-save-tpl-close";
    closeBtn.className = "prism-save-tpl-close";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.title = "Close (Esc)";
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => {
      if (!this.submitting) {
        this.close("cancel");
      }
    });

    header.append(headerLead, closeBtn);

    // Body form
    const body = doc.createElement("div");
    body.className = "prism-save-tpl-body";

    const errorBanner = doc.createElement("div");
    errorBanner.id = "prism-save-tpl-error";
    errorBanner.className = "prism-save-tpl-error";
    errorBanner.setAttribute("role", "alert");
    errorBanner.hidden = true;

    // Name + Category two-column compact row
    const topGrid = doc.createElement("div");
    topGrid.className = "prism-save-tpl-grid";

    const nameField = doc.createElement("label");
    nameField.className = "prism-save-tpl-field";
    const nameLabel = doc.createElement("span");
    nameLabel.className = "prism-save-tpl-label";
    nameLabel.textContent = t(
      "mdnote-save-tpl-name",
      undefined,
      "Template Name",
    );
    const nameInput = doc.createElement("input");
    nameInput.type = "text";
    nameInput.id = "prism-save-tpl-name";
    nameInput.className = "prism-save-tpl-input";
    nameInput.value = suggested.name;
    nameInput.placeholder = "e.g. Paper Reading Note";
    nameInput.maxLength = 100;
    nameInput.addEventListener("input", () => {
      this.setError(null);
    });
    nameField.append(nameLabel, nameInput);

    const catField = doc.createElement("label");
    catField.className = "prism-save-tpl-field";
    const catLabel = doc.createElement("span");
    catLabel.className = "prism-save-tpl-label";
    catLabel.textContent = t("mdnote-save-tpl-category", undefined, "Category");
    const catInput = doc.createElement("input");
    catInput.type = "text";
    catInput.id = "prism-save-tpl-category";
    catInput.className = "prism-save-tpl-input";
    catInput.value = suggested.category;
    catInput.placeholder = "Academic, Study, Custom…";
    catInput.maxLength = 40;
    catInput.addEventListener("input", () => {
      this.syncCategoryChips();
    });
    catField.append(catLabel, catInput);

    topGrid.append(nameField, catField);

    // Quick-pick Category chips
    const chipsWrap = doc.createElement("div");
    chipsWrap.className = "prism-save-tpl-chips";
    chipsWrap.setAttribute("role", "group");
    chipsWrap.setAttribute("aria-label", "Category presets");

    // Description field
    const descField = doc.createElement("label");
    descField.className = "prism-save-tpl-field";
    const descLabel = doc.createElement("span");
    descLabel.className = "prism-save-tpl-label";
    descLabel.textContent = t("mdnote-save-tpl-desc", undefined, "Description");
    const descInput = doc.createElement("input");
    descInput.type = "text";
    descInput.id = "prism-save-tpl-desc";
    descInput.className = "prism-save-tpl-input";
    descInput.value = suggested.description;
    descInput.placeholder =
      "Optional summary shown in Quick Picker & Template Gallery…";
    descInput.maxLength = 200;
    descField.append(descLabel, descInput);

    // REQ-12 AC2: "Keep headings & structure only" option card
    const stripCard = doc.createElement("label");
    stripCard.className = "prism-save-tpl-toggle-card";
    stripCard.htmlFor = "prism-save-tpl-strip-annotations";

    const stripCheckbox = doc.createElement("input");
    stripCheckbox.type = "checkbox";
    stripCheckbox.id = "prism-save-tpl-strip-annotations";
    stripCheckbox.className = "prism-save-tpl-checkbox";
    stripCheckbox.checked = false;
    stripCheckbox.addEventListener("change", () => {
      this.handleStripToggle();
    });

    const stripCopy = doc.createElement("div");
    stripCopy.className = "prism-save-tpl-toggle-copy";

    const stripTitleRow = doc.createElement("div");
    stripTitleRow.className = "prism-save-tpl-toggle-top";

    const stripTitle = doc.createElement("span");
    stripTitle.className = "prism-save-tpl-toggle-title";
    stripTitle.textContent = t(
      "mdnote-save-tpl-strip",
      undefined,
      "Keep headings & structure only",
    );

    const stripBadge = doc.createElement("span");
    stripBadge.id = "prism-save-tpl-strip-badge";
    stripBadge.className = "prism-save-tpl-badge";

    stripTitleRow.append(stripTitle, stripBadge);

    const stripHint = doc.createElement("span");
    stripHint.className = "prism-save-tpl-toggle-hint";
    stripHint.textContent = t(
      "mdnote-save-tpl-strip-help",
      undefined,
      "Strips concrete PDF annotation blockquotes while preserving headings, checklists, tables, and prompt callouts.",
    );

    stripCopy.append(stripTitleRow, stripHint);
    stripCard.append(stripCheckbox, stripCopy);

    // Live editable Markdown + optional Rendered Preview field
    const contentField = doc.createElement("div");
    contentField.className =
      "prism-save-tpl-field prism-save-tpl-content-field";

    const contentHead = doc.createElement("div");
    contentHead.className = "prism-save-tpl-content-head";

    const contentLabel = doc.createElement("label");
    contentLabel.htmlFor = "prism-save-tpl-content";
    contentLabel.className = "prism-save-tpl-label";
    contentLabel.textContent = "Template Markdown";

    const contentMetaRight = doc.createElement("div");
    contentMetaRight.className = "prism-save-tpl-content-meta";

    const contentStats = doc.createElement("span");
    contentStats.id = "prism-save-tpl-stats";
    contentStats.className = "prism-save-tpl-stats";
    contentMetaRight.appendChild(contentStats);

    let mdTabBtn: HTMLButtonElement | null = null;
    let previewTabBtn: HTMLButtonElement | null = null;
    let previewPane: HTMLDivElement | null = null;
    if (this.callbacks.renderPreviewHtml) {
      const tabGroup = doc.createElement("div");
      tabGroup.className = "prism-save-tpl-tabs";
      tabGroup.setAttribute("role", "tablist");
      tabGroup.setAttribute("aria-label", "Template content view");

      mdTabBtn = doc.createElement("button");
      mdTabBtn.type = "button";
      mdTabBtn.id = "prism-save-tpl-tab-markdown";
      mdTabBtn.className = "prism-save-tpl-tab is-active";
      mdTabBtn.setAttribute("role", "tab");
      mdTabBtn.setAttribute("aria-selected", "true");
      mdTabBtn.textContent = "Markdown";
      mdTabBtn.addEventListener("click", () => {
        this.setContentTab("markdown");
      });

      previewTabBtn = doc.createElement("button");
      previewTabBtn.type = "button";
      previewTabBtn.id = "prism-save-tpl-tab-preview";
      previewTabBtn.className = "prism-save-tpl-tab";
      previewTabBtn.setAttribute("role", "tab");
      previewTabBtn.setAttribute("aria-selected", "false");
      previewTabBtn.textContent = "Preview";
      previewTabBtn.addEventListener("click", () => {
        this.setContentTab("preview");
      });

      tabGroup.append(mdTabBtn, previewTabBtn);
      contentMetaRight.appendChild(tabGroup);

      previewPane = doc.createElement("div");
      previewPane.id = "prism-save-tpl-preview";
      previewPane.className = "prism-save-tpl-preview prism-preview-body";
      previewPane.hidden = true;
    }

    contentHead.append(contentLabel, contentMetaRight);

    // Compact quick-insert variable bar
    const varBar = doc.createElement("div");
    varBar.className = "prism-save-tpl-varbar";
    varBar.setAttribute("aria-label", "Insert template variable");

    const varBarLabel = doc.createElement("span");
    varBarLabel.className = "prism-save-tpl-varbar-label";
    varBarLabel.textContent = "Insert:";
    varBar.appendChild(varBarLabel);

    for (const token of QUICK_INSERT_VARIABLES) {
      const vBtn = doc.createElement("button");
      vBtn.type = "button";
      vBtn.className = "prism-save-tpl-var-chip";
      vBtn.dataset.varToken = token;
      vBtn.textContent = token;
      vBtn.title = `Insert ${token} at cursor`;
      vBtn.addEventListener("mousedown", (event) => {
        event.preventDefault();
      });
      vBtn.addEventListener("click", () => {
        this.insertVariableToken(token);
      });
      varBar.appendChild(vBtn);
    }

    const textarea = doc.createElement("textarea");
    textarea.id = "prism-save-tpl-content";
    textarea.className = "prism-save-tpl-textarea";
    textarea.rows = this.mode === "standalone" ? 10 : 7;
    textarea.value = rawMarkdown;
    textarea.placeholder = "# {{title}}\n\n## Key Notes\n- {{cursor}}";
    textarea.spellcheck = false;
    textarea.addEventListener("input", () => {
      this.setError(null);
      if (!this.stripCheckboxEl?.checked) {
        this.beforeStripDraft = textarea.value;
      }
      this.updateContentStats();
    });

    contentField.append(contentHead, varBar, textarea);
    if (previewPane) {
      contentField.appendChild(previewPane);
    }

    body.append(
      errorBanner,
      topGrid,
      chipsWrap,
      descField,
      stripCard,
      contentField,
    );

    // Footer
    const footer = doc.createElement("div");
    footer.className = "prism-save-tpl-footer";

    const hintEl = doc.createElement("span");
    hintEl.className = "prism-save-tpl-shortcut";
    const kbdSave = doc.createElement("kbd");
    kbdSave.className = "prism-tpl-picker-kbd";
    kbdSave.textContent = "⌘/Ctrl+↵";
    const sepText = doc.createTextNode(" save · ");
    const kbdEsc = doc.createElement("kbd");
    kbdEsc.className = "prism-tpl-picker-kbd";
    kbdEsc.textContent = "Esc";
    const endText = doc.createTextNode(" cancel");
    hintEl.append(kbdSave, sepText, kbdEsc, endText);

    const actions = doc.createElement("div");
    actions.className = "prism-save-tpl-actions";

    const cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.id = "prism-save-tpl-cancel";
    cancelBtn.className = "prism-save-tpl-btn";
    cancelBtn.textContent = t("mdnote-save-tpl-cancel", undefined, "Cancel");
    cancelBtn.addEventListener("click", () => {
      if (!this.submitting) {
        this.close("cancel");
      }
    });

    const submitBtn = doc.createElement("button");
    submitBtn.type = "button";
    submitBtn.id = "prism-save-tpl-submit";
    submitBtn.className = "prism-save-tpl-btn is-primary";
    submitBtn.textContent = t(
      "mdnote-save-tpl-submit",
      undefined,
      "Save Template",
    );
    submitBtn.addEventListener("click", () => {
      this.triggerSubmit();
    });

    actions.append(cancelBtn, submitBtn);
    footer.append(hintEl, actions);

    dialog.append(header, body, footer);
    root.appendChild(dialog);
    doc.addEventListener("keydown", this.handleKeyDown, true);
    this.hostContainer.appendChild(root);

    this.rootEl = root;
    this.dialogEl = dialog;
    this.nameInputEl = nameInput;
    this.categoryInputEl = catInput;
    this.categoryChipsEl = chipsWrap;
    this.descInputEl = descInput;
    this.stripCheckboxEl = stripCheckbox;
    this.stripBadgeEl = stripBadge;
    this.contentTextareaEl = textarea;
    this.previewPaneEl = previewPane;
    this.varBarEl = varBar;
    this.markdownTabBtnEl = mdTabBtn;
    this.previewTabBtnEl = previewTabBtn;
    this.contentStatsEl = contentStats;
    this.errorEl = errorBanner;
    this.submitBtnEl = submitBtn;
    this.cancelBtnEl = cancelBtn;

    this.renderCategoryChips(categories);
    this.updateStripBadge(false, this.detectedAnnotationCount);
    this.updateContentStats();

    nameInput.focus();
    nameInput.select?.();
  }

  /**
   * Refreshes category preset chips dynamically (e.g. when `TEMPLATE_LIST_RESPONSE`
   * arrives with custom user categories after the modal has already opened).
   */
  updateCategories(categories: readonly string[]): void {
    if (!this.categoryChipsEl || this.inConfirmationState) {
      return;
    }
    this.renderCategoryChips(mergeTemplateCategories(categories));
  }

  /**
   * Transitions a standalone Save-as-Template dialog into a crisp confirmation
   * screen after saving so the user gets immediate feedback and 1-click access
   * to the Template Manager (or Enter/Esc to close).
   */
  showSavedConfirmation(
    template: NoteTemplate,
    actions: SavedConfirmationActions,
  ): void {
    if (!this.dialogEl) {
      actions.onDone();
      return;
    }
    this.submitting = false;
    this.inConfirmationState = true;
    this.confirmationDoneHandler = actions.onDone;

    const doc = this.doc;
    this.dialogEl.textContent = "";

    const wrap = doc.createElement("div");
    wrap.id = "prism-save-tpl-confirmation";
    wrap.className = "prism-save-tpl-confirm";

    const badge = doc.createElement("div");
    badge.className = "prism-save-tpl-confirm-icon";
    badge.appendChild(createCheckCircleSvg(doc));

    const heading = doc.createElement("h2");
    heading.id = "prism-save-tpl-title";
    heading.className = "prism-save-tpl-confirm-title";
    heading.textContent = "Template Saved";

    const summary = doc.createElement("p");
    summary.className = "prism-save-tpl-confirm-desc";
    summary.textContent = `"${template.name}" (${template.category}) is now available in your Template Pool, /template Quick Picker, and Zotero menus.`;

    const btnRow = doc.createElement("div");
    btnRow.className = "prism-save-tpl-confirm-actions";

    const openGalleryBtn = doc.createElement("button");
    openGalleryBtn.type = "button";
    openGalleryBtn.id = "prism-save-tpl-open-manager";
    openGalleryBtn.className = "prism-save-tpl-btn";
    openGalleryBtn.textContent = "Open in Template Manager";
    openGalleryBtn.addEventListener("click", () => {
      actions.onOpenGallery();
    });

    const doneBtn = doc.createElement("button");
    doneBtn.type = "button";
    doneBtn.id = "prism-save-tpl-done";
    doneBtn.className = "prism-save-tpl-btn is-primary";
    doneBtn.textContent = "Done";
    doneBtn.addEventListener("click", () => {
      actions.onDone();
    });

    btnRow.append(openGalleryBtn, doneBtn);
    wrap.append(badge, heading, summary, btnRow);
    this.dialogEl.appendChild(wrap);

    doneBtn.focus();
  }

  setSubmitting(busy: boolean): void {
    this.submitting = busy;
    if (this.submitBtnEl) {
      this.submitBtnEl.disabled = busy;
      this.submitBtnEl.textContent = busy
        ? t("mdnote-save-tpl-saving", undefined, "Saving…")
        : t("mdnote-save-tpl-submit", undefined, "Save Template");
    }
    if (this.cancelBtnEl) {
      this.cancelBtnEl.disabled = busy;
    }
  }

  setError(message: string | null): void {
    if (!this.errorEl) {
      return;
    }
    if (!message) {
      this.errorEl.textContent = "";
      this.errorEl.hidden = true;
      return;
    }
    this.errorEl.textContent = message;
    this.errorEl.hidden = false;
  }

  close(
    reason: "cancel" | "escape" | "backdrop" | "saved" | "api" = "api",
  ): void {
    if (!this.rootEl) {
      return;
    }
    this.doc.removeEventListener("keydown", this.handleKeyDown, true);
    this.rootEl.remove();
    this.rootEl = null;
    this.dialogEl = null;
    this.nameInputEl = null;
    this.categoryInputEl = null;
    this.categoryChipsEl = null;
    this.descInputEl = null;
    this.stripCheckboxEl = null;
    this.stripBadgeEl = null;
    this.contentTextareaEl = null;
    this.previewPaneEl = null;
    this.varBarEl = null;
    this.markdownTabBtnEl = null;
    this.previewTabBtnEl = null;
    this.contentStatsEl = null;
    this.errorEl = null;
    this.submitBtnEl = null;
    this.cancelBtnEl = null;
    this.submitting = false;
    this.inConfirmationState = false;
    this.confirmationDoneHandler = null;
    this.callbacks.onClose?.(reason);
  }

  destroy(): void {
    this.close("api");
  }

  private renderCategoryChips(categories: readonly string[]): void {
    const chipsWrap = this.categoryChipsEl;
    if (!chipsWrap) {
      return;
    }
    const doc = this.doc;
    chipsWrap.textContent = "";
    for (const cat of categories) {
      const chip = doc.createElement("button");
      chip.type = "button";
      chip.className = "prism-save-tpl-chip";
      chip.dataset.category = cat;
      chip.textContent = cat;
      chip.addEventListener("click", () => {
        if (this.categoryInputEl) {
          this.categoryInputEl.value = cat;
          this.syncCategoryChips();
        }
      });
      chipsWrap.appendChild(chip);
    }
    this.syncCategoryChips();
  }

  private syncCategoryChips(): void {
    if (!this.categoryChipsEl || !this.categoryInputEl) {
      return;
    }
    const active = this.categoryInputEl.value.trim().toLowerCase();
    const chips = this.categoryChipsEl.querySelectorAll<HTMLButtonElement>(
      ".prism-save-tpl-chip",
    );
    chips.forEach((chip) => {
      const cat = (chip.dataset.category ?? "").toLowerCase();
      const isMatch = Boolean(active) && cat === active;
      chip.classList.toggle("is-active", isMatch);
      chip.setAttribute("aria-pressed", isMatch ? "true" : "false");
    });
  }

  private setContentTab(tab: "markdown" | "preview"): void {
    if (!this.previewPaneEl || !this.contentTextareaEl) {
      return;
    }
    this.contentTab = tab;
    const isPreview = tab === "preview";
    this.contentTextareaEl.hidden = isPreview;
    if (this.varBarEl) {
      this.varBarEl.hidden = isPreview;
    }
    this.previewPaneEl.hidden = !isPreview;
    this.markdownTabBtnEl?.classList.toggle("is-active", !isPreview);
    this.markdownTabBtnEl?.setAttribute(
      "aria-selected",
      !isPreview ? "true" : "false",
    );
    this.previewTabBtnEl?.classList.toggle("is-active", isPreview);
    this.previewTabBtnEl?.setAttribute(
      "aria-selected",
      isPreview ? "true" : "false",
    );
    if (isPreview) {
      this.refreshPreviewPane();
    } else {
      this.contentTextareaEl.focus();
    }
  }

  private refreshPreviewPane(): void {
    if (
      !this.previewPaneEl ||
      !this.contentTextareaEl ||
      !this.callbacks.renderPreviewHtml
    ) {
      return;
    }
    const md = this.contentTextareaEl.value;
    if (!md.trim()) {
      this.previewPaneEl.textContent = "";
      const empty = this.doc.createElement("p");
      empty.className = "prism-save-tpl-preview-empty";
      empty.textContent = "Empty template — switch to Markdown to add content.";
      this.previewPaneEl.appendChild(empty);
      return;
    }
    const safeHtml = this.callbacks.renderPreviewHtml(md);
    populateSafePreviewNodes(this.doc, this.previewPaneEl, safeHtml);
  }

  private insertVariableToken(token: string): void {
    const textarea = this.contentTextareaEl;
    if (!textarea) {
      return;
    }
    if (this.contentTab === "preview") {
      this.setContentTab("markdown");
    }
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? start;
    const before = textarea.value.slice(0, start);
    const after = textarea.value.slice(end);
    textarea.value = `${before}${token}${after}`;
    const nextPos = start + token.length;
    textarea.focus();
    textarea.setSelectionRange?.(nextPos, nextPos);
    if (!this.stripCheckboxEl?.checked) {
      this.beforeStripDraft = textarea.value;
    }
    this.updateContentStats();
  }

  private handleStripToggle(): void {
    if (!this.stripCheckboxEl || !this.contentTextareaEl) {
      return;
    }
    const checked = this.stripCheckboxEl.checked;
    if (checked) {
      this.beforeStripDraft = this.contentTextareaEl.value;
      const result = stripPdfAnnotationBlocks(this.beforeStripDraft);
      this.lastAppliedStripped = result.markdown;
      this.contentTextareaEl.value = result.markdown;
      this.updateStripBadge(true, result.strippedCount);
    } else {
      if (this.contentTextareaEl.value === this.lastAppliedStripped) {
        this.contentTextareaEl.value = this.beforeStripDraft;
      }
      const { strippedCount } = stripPdfAnnotationBlocks(
        this.contentTextareaEl.value,
      );
      this.detectedAnnotationCount = strippedCount;
      this.updateStripBadge(false, strippedCount);
    }
    this.updateContentStats();
    if (this.contentTab === "preview") {
      this.refreshPreviewPane();
    }
  }

  private updateStripBadge(checked: boolean, count: number): void {
    if (!this.stripBadgeEl) {
      return;
    }
    this.stripBadgeEl.classList.toggle("is-stripped", checked && count > 0);
    this.stripBadgeEl.classList.toggle("is-detected", !checked && count > 0);
    if (count === 0) {
      this.stripBadgeEl.textContent = "No PDF quotes found";
      return;
    }
    const noun = count === 1 ? "PDF quote" : "PDF quotes";
    this.stripBadgeEl.textContent = checked
      ? `${count} ${noun} stripped`
      : `${count} ${noun} detected`;
  }

  private updateContentStats(): void {
    if (!this.contentStatsEl || !this.contentTextareaEl) {
      return;
    }
    const value = this.contentTextareaEl.value;
    const derived = deriveSuggestedTemplateFields(value);
    const lines = countNonEmptyLines(value);
    const hLabel = derived.headingCount === 1 ? "heading" : "headings";
    const lLabel = lines === 1 ? "line" : "lines";
    this.contentStatsEl.textContent = `${derived.headingCount} ${hLabel} · ${lines} ${lLabel}`;
    if (!this.stripCheckboxEl?.checked) {
      this.detectedAnnotationCount = derived.annotationCount;
      this.updateStripBadge(false, derived.annotationCount);
    }
  }

  private triggerSubmit(): void {
    if (
      this.submitting ||
      this.inConfirmationState ||
      !this.nameInputEl ||
      !this.contentTextareaEl
    ) {
      return;
    }
    const name = this.nameInputEl.value.trim();
    if (!name) {
      this.setError("Please enter a template name.");
      this.nameInputEl.focus();
      return;
    }
    const category = this.categoryInputEl?.value.trim() || "General";
    const description = this.descInputEl?.value.trim() || "";
    const content = this.contentTextareaEl.value;
    const stripAnnotations = Boolean(this.stripCheckboxEl?.checked);

    this.setError(null);
    this.setSubmitting(true);
    void Promise.resolve(
      this.callbacks.onSubmit({
        name,
        category,
        description,
        content,
        stripAnnotations,
      }),
    ).catch((err) => {
      this.setSubmitting(false);
      this.setError(
        err instanceof Error ? err.message : "Failed to save template.",
      );
    });
  }

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.rootEl) {
      return;
    }
    if (this.inConfirmationState) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.confirmationDoneHandler?.();
      }
      return;
    }
    if (event.key === "Escape") {
      if (!this.submitting) {
        event.preventDefault();
        event.stopPropagation();
        this.close("escape");
      }
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      this.triggerSubmit();
      return;
    }
    if (
      event.key === "Enter" &&
      event.target instanceof HTMLInputElement &&
      event.target.type === "text"
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.triggerSubmit();
      return;
    }
    if (event.key === "Tab" && this.mode === "overlay") {
      const focusable = Array.from(
        this.rootEl.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => !el.hidden);
      if (focusable.length > 0) {
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && this.doc.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && this.doc.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }
  };
}
