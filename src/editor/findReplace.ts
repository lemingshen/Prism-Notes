import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import {
  computeReplacementText,
  findMatchIndexFromCursor,
  findMatchesInText,
  stepMatchIndex,
  type FindReplaceOptions,
  type TextMatchRange,
} from "../shared/findReplaceEngine";
import { onI18nChange, t } from "../shared/i18n";
import { findEnclosingBlock } from "./blockKeymap";
import { openBlockEditEffect } from "./livePreview";
import { smoothScrollToPos } from "./smoothScroll";

const SVG_NS = "http://www.w3.org/2000/svg";

export interface FindHighlightPayload {
  matches: readonly TextMatchRange[];
  activeIndex: number;
}

export const setFindHighlightsEffect =
  StateEffect.define<FindHighlightPayload>();

const matchMark = Decoration.mark({ class: "prism-find-match" });
const activeMatchMark = Decoration.mark({
  class: "prism-find-match prism-find-match-active",
});

/**
 * CodeMirror 6 decoration field rendering subtle match highlights and a crisp
 * high-contrast active match highlight across Live, Split, and Source modes.
 */
export const findHighlightField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(value, tr) {
    let next = tr.docChanged ? value.map(tr.changes) : value;
    for (const effect of tr.effects) {
      if (effect.is(setFindHighlightsEffect)) {
        const { matches, activeIndex } = effect.value;
        const docLen = tr.state.doc.length;
        const ranges = [];
        for (let i = 0; i < matches.length; i += 1) {
          const m = matches[i];
          const from = Math.max(0, Math.min(docLen, m.from));
          const to = Math.max(from, Math.min(docLen, m.to));
          if (to > from) {
            ranges.push(
              (i === activeIndex ? activeMatchMark : matchMark).range(from, to),
            );
          }
        }
        next = Decoration.set(ranges, true);
      }
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export interface FindReplaceCallbacks {
  getView: () => EditorView | null;
  isLiveMode: () => boolean;
  isReadOnly: () => boolean;
  onOpenChange?: (open: boolean) => void;
  onToast?: (message: string, tone?: "info" | "warning" | "error") => void;
}

function createIconSvg(
  doc: Document,
  paths: readonly {
    tag: "path" | "line" | "polyline";
    attrs: Record<string, string>;
  }[],
  size = 12,
): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const item of paths) {
    const el = doc.createElementNS(SVG_NS, item.tag);
    for (const [k, v] of Object.entries(item.attrs)) {
      el.setAttribute(k, v);
    }
    svg.appendChild(el);
  }
  return svg;
}

/**
 * Floating in-note Find & Replace bar (`Ctrl/Cmd + F` and `Ctrl/Cmd + H`) with
 * case-sensitivity, whole-word, and regular-expression toggles, Live Render
 * Mode block unfolding, and atomic single-undo Replace All (REQ-28 AC1).
 */
export class FindReplaceController {
  private readonly doc: Document;
  private readonly hostContainer: HTMLElement;
  private readonly callbacks: FindReplaceCallbacks;

  private readonly panelEl: HTMLDivElement;
  private readonly toggleReplaceBtn: HTMLButtonElement;
  private readonly inputWrapEl: HTMLDivElement;
  private readonly findInput: HTMLInputElement;
  private readonly countEl: HTMLSpanElement;
  private readonly caseBtn: HTMLButtonElement;
  private readonly wordBtn: HTMLButtonElement;
  private readonly regexBtn: HTMLButtonElement;
  private readonly prevBtn: HTMLButtonElement;
  private readonly nextBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;

  private readonly replaceRowEl: HTMLDivElement;
  private readonly replaceInput: HTMLInputElement;
  private readonly replaceBtn: HTMLButtonElement;
  private readonly replaceAllBtn: HTMLButtonElement;

  private isOpen = false;
  private replaceExpanded = false;
  private options: FindReplaceOptions = {
    caseSensitive: false,
    useRegex: false,
    wholeWord: false,
  };
  private matches: TextMatchRange[] = [];
  private activeIndex = -1;
  private regexError: string | null = null;
  private truncated = false;
  private unsubscribeI18n: (() => void) | null = null;

  constructor(hostContainer: HTMLElement, callbacks: FindReplaceCallbacks) {
    this.doc = hostContainer.ownerDocument;
    this.hostContainer = hostContainer;
    this.callbacks = callbacks;

    const panel = this.doc.createElement("div");
    panel.id = "prism-find-replace-bar";
    panel.className = "prism-find-bar";
    panel.setAttribute("role", "search");
    panel.hidden = true;

    // ── Row 1: Find ──────────────────────────────────────────────────────
    const findRow = this.doc.createElement("div");
    findRow.className = "prism-find-row";

    const toggleReplaceBtn = this.doc.createElement("button");
    toggleReplaceBtn.type = "button";
    toggleReplaceBtn.id = "prism-find-toggle-replace";
    toggleReplaceBtn.className = "prism-find-icon-btn prism-find-chevron-btn";
    toggleReplaceBtn.setAttribute("aria-expanded", "false");
    toggleReplaceBtn.appendChild(
      createIconSvg(this.doc, [
        { tag: "polyline", attrs: { points: "6 4 10 8 6 12" } },
      ]),
    );
    toggleReplaceBtn.addEventListener("click", () => {
      this.setReplaceExpanded(!this.replaceExpanded);
      if (this.replaceExpanded && !this.callbacks.isReadOnly()) {
        this.replaceInput.focus();
        this.replaceInput.select();
      } else {
        this.findInput.focus();
      }
    });

    const inputWrap = this.doc.createElement("div");
    inputWrap.className = "prism-find-input-wrap";

    const findInput = this.doc.createElement("input");
    findInput.type = "text";
    findInput.id = "prism-find-input";
    findInput.className = "prism-find-input";
    findInput.autocomplete = "off";
    findInput.spellcheck = false;

    const countEl = this.doc.createElement("span");
    countEl.id = "prism-find-count";
    countEl.className = "prism-find-count";
    countEl.setAttribute("aria-live", "polite");

    inputWrap.append(findInput, countEl);

    const togglesWrap = this.doc.createElement("div");
    togglesWrap.className = "prism-find-toggles";

    const caseBtn = this.createToggleBtn("prism-find-case-btn", "Aa", () => {
      this.options = {
        ...this.options,
        caseSensitive: !this.options.caseSensitive,
      };
      this.syncToggleButtons();
      this.recomputeMatches(true);
    });

    const wordBtn = this.createToggleBtn("prism-find-word-btn", "\\b", () => {
      this.options = {
        ...this.options,
        wholeWord: !this.options.wholeWord,
      };
      this.syncToggleButtons();
      this.recomputeMatches(true);
    });

    const regexBtn = this.createToggleBtn("prism-find-regex-btn", ".*", () => {
      this.options = {
        ...this.options,
        useRegex: !this.options.useRegex,
      };
      this.syncToggleButtons();
      this.recomputeMatches(true);
    });

    togglesWrap.append(caseBtn, wordBtn, regexBtn);

    const navWrap = this.doc.createElement("div");
    navWrap.className = "prism-find-nav";

    const prevBtn = this.doc.createElement("button");
    prevBtn.type = "button";
    prevBtn.id = "prism-find-prev-btn";
    prevBtn.className = "prism-find-icon-btn";
    prevBtn.appendChild(
      createIconSvg(this.doc, [
        { tag: "polyline", attrs: { points: "4 10 8 6 12 10" } },
      ]),
    );
    prevBtn.addEventListener("click", () => {
      this.stepMatch(-1);
    });

    const nextBtn = this.doc.createElement("button");
    nextBtn.type = "button";
    nextBtn.id = "prism-find-next-btn";
    nextBtn.className = "prism-find-icon-btn";
    nextBtn.appendChild(
      createIconSvg(this.doc, [
        { tag: "polyline", attrs: { points: "4 6 8 10 12 6" } },
      ]),
    );
    nextBtn.addEventListener("click", () => {
      this.stepMatch(1);
    });

    const closeBtn = this.doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.id = "prism-find-close-btn";
    closeBtn.className = "prism-find-icon-btn prism-find-close-btn";
    closeBtn.appendChild(
      createIconSvg(this.doc, [
        { tag: "line", attrs: { x1: "4", y1: "4", x2: "12", y2: "12" } },
        { tag: "line", attrs: { x1: "12", y1: "4", x2: "4", y2: "12" } },
      ]),
    );
    closeBtn.addEventListener("click", () => {
      this.close(true);
    });

    const sep = this.doc.createElement("span");
    sep.className = "prism-find-sep";
    sep.setAttribute("aria-hidden", "true");

    navWrap.append(prevBtn, nextBtn, closeBtn);
    findRow.append(toggleReplaceBtn, inputWrap, togglesWrap, sep, navWrap);

    // ── Row 2: Replace ───────────────────────────────────────────────────
    const replaceRow = this.doc.createElement("div");
    replaceRow.id = "prism-replace-row";
    replaceRow.className = "prism-find-row prism-replace-row";
    replaceRow.hidden = true;

    const spacer = this.doc.createElement("span");
    spacer.className = "prism-find-row-spacer";
    spacer.setAttribute("aria-hidden", "true");

    const replaceInput = this.doc.createElement("input");
    replaceInput.type = "text";
    replaceInput.id = "prism-replace-input";
    replaceInput.className = "prism-find-input prism-replace-input";
    replaceInput.autocomplete = "off";
    replaceInput.spellcheck = false;

    const replaceActions = this.doc.createElement("div");
    replaceActions.className = "prism-replace-actions";

    const replaceBtn = this.doc.createElement("button");
    replaceBtn.type = "button";
    replaceBtn.id = "prism-find-replace-btn";
    replaceBtn.className = "prism-find-action-btn";
    replaceBtn.addEventListener("click", () => {
      this.replaceCurrent();
    });

    const replaceAllBtn = this.doc.createElement("button");
    replaceAllBtn.type = "button";
    replaceAllBtn.id = "prism-find-replace-all-btn";
    replaceAllBtn.className = "prism-find-action-btn prism-find-action-primary";
    replaceAllBtn.addEventListener("click", () => {
      this.replaceAll();
    });

    replaceActions.append(replaceBtn, replaceAllBtn);
    replaceRow.append(spacer, replaceInput, replaceActions);

    panel.append(findRow, replaceRow);
    this.hostContainer.appendChild(panel);

    this.panelEl = panel;
    this.toggleReplaceBtn = toggleReplaceBtn;
    this.inputWrapEl = inputWrap;
    this.findInput = findInput;
    this.countEl = countEl;
    this.caseBtn = caseBtn;
    this.wordBtn = wordBtn;
    this.regexBtn = regexBtn;
    this.prevBtn = prevBtn;
    this.nextBtn = nextBtn;
    this.closeBtn = closeBtn;
    this.replaceRowEl = replaceRow;
    this.replaceInput = replaceInput;
    this.replaceBtn = replaceBtn;
    this.replaceAllBtn = replaceAllBtn;

    // Input listeners
    findInput.addEventListener("input", () => {
      this.recomputeMatches(true);
    });
    findInput.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.close(true);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        this.stepMatch(event.shiftKey ? -1 : 1);
        return;
      }
      if (event.key === "F3") {
        event.preventDefault();
        event.stopPropagation();
        this.stepMatch(event.shiftKey ? -1 : 1);
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "g"
      ) {
        event.preventDefault();
        event.stopPropagation();
        this.stepMatch(event.shiftKey ? -1 : 1);
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        ((!event.altKey && event.key.toLowerCase() === "h") ||
          (event.altKey &&
            (event.key.toLowerCase() === "f" || event.code === "KeyF")))
      ) {
        event.preventDefault();
        event.stopPropagation();
        this.setReplaceExpanded(true);
        if (!this.callbacks.isReadOnly()) {
          this.replaceInput.focus();
          this.replaceInput.select();
        }
      }
    });

    replaceInput.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.close(true);
        return;
      }
      if (event.key === "F3") {
        event.preventDefault();
        event.stopPropagation();
        this.stepMatch(event.shiftKey ? -1 : 1);
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "g"
      ) {
        event.preventDefault();
        event.stopPropagation();
        this.stepMatch(event.shiftKey ? -1 : 1);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        if (event.metaKey || event.ctrlKey) {
          this.replaceAll();
        } else {
          this.replaceCurrent();
        }
      }
    });

    this.refreshLocale();
    this.syncToggleButtons();
    this.unsubscribeI18n = onI18nChange(() => {
      this.refreshLocale();
    });
  }

  private createToggleBtn(
    id: string,
    glyph: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const btn = this.doc.createElement("button");
    btn.type = "button";
    btn.id = id;
    btn.className = "prism-find-toggle-btn";
    btn.setAttribute("aria-pressed", "false");
    btn.textContent = glyph;
    btn.addEventListener("click", onClick);
    return btn;
  }

  refreshLocale(): void {
    this.panelEl.setAttribute(
      "aria-label",
      t("mdnote-find-region-aria", undefined, "Find and Replace"),
    );
    this.toggleReplaceBtn.title = t(
      "mdnote-find-toggle-replace-title",
      undefined,
      "Toggle Replace (Cmd/Ctrl+H)",
    );
    this.toggleReplaceBtn.setAttribute(
      "aria-label",
      t("mdnote-find-toggle-replace-aria", undefined, "Toggle Replace"),
    );
    this.findInput.placeholder = t(
      "mdnote-find-input-placeholder",
      undefined,
      "Find in note…",
    );
    this.findInput.setAttribute(
      "aria-label",
      t("mdnote-find-input-aria", undefined, "Find text"),
    );
    this.replaceInput.placeholder = t(
      "mdnote-replace-input-placeholder",
      undefined,
      "Replace with…",
    );
    this.replaceInput.setAttribute(
      "aria-label",
      t("mdnote-replace-input-aria", undefined, "Replacement text"),
    );
    this.caseBtn.title = t("mdnote-find-case-title", undefined, "Match Case");
    this.caseBtn.setAttribute(
      "aria-label",
      t("mdnote-find-case-aria", undefined, "Match Case"),
    );
    this.wordBtn.title = t(
      "mdnote-find-word-title",
      undefined,
      "Match Whole Word",
    );
    this.wordBtn.setAttribute(
      "aria-label",
      t("mdnote-find-word-aria", undefined, "Match Whole Word"),
    );
    this.regexBtn.title = t(
      "mdnote-find-regex-title",
      undefined,
      "Use Regular Expression",
    );
    this.regexBtn.setAttribute(
      "aria-label",
      t("mdnote-find-regex-aria", undefined, "Use Regular Expression"),
    );
    this.prevBtn.title = t(
      "mdnote-find-prev-title",
      undefined,
      "Previous Match (Shift+Enter)",
    );
    this.prevBtn.setAttribute(
      "aria-label",
      t("mdnote-find-prev-aria", undefined, "Previous Match"),
    );
    this.nextBtn.title = t(
      "mdnote-find-next-title",
      undefined,
      "Next Match (Enter)",
    );
    this.nextBtn.setAttribute(
      "aria-label",
      t("mdnote-find-next-aria", undefined, "Next Match"),
    );
    this.closeBtn.title = t(
      "mdnote-find-close-title",
      undefined,
      "Close Find Bar (Esc)",
    );
    this.closeBtn.setAttribute(
      "aria-label",
      t("mdnote-find-close-aria", undefined, "Close Find Bar"),
    );
    this.replaceBtn.textContent = t(
      "mdnote-find-replace-btn",
      undefined,
      "Replace",
    );
    this.replaceBtn.title = t(
      "mdnote-find-replace-title",
      undefined,
      "Replace current match (Enter)",
    );
    this.replaceAllBtn.textContent = t(
      "mdnote-find-replace-all-btn",
      undefined,
      "All",
    );
    this.replaceAllBtn.title = t(
      "mdnote-find-replace-all-title",
      undefined,
      "Replace all matches (Cmd/Ctrl+Enter)",
    );
    this.syncCountAndActionStates();
  }

  isBarOpen(): boolean {
    return this.isOpen;
  }

  isReplaceOpen(): boolean {
    return this.isOpen && this.replaceExpanded;
  }

  getMatchCount(): number {
    return this.matches.length;
  }

  getActiveMatchIndex(): number {
    return this.activeIndex;
  }

  open(withReplace = false): void {
    const view = this.callbacks.getView();
    const wasOpen = this.isOpen;

    // Seed Find input from current single-line editor selection if present,
    // unless that selection is simply the currently highlighted Find match
    // (which would otherwise overwrite a user's regex/query on Ctrl+F -> Ctrl+H).
    if (view) {
      const sel = view.state.selection.main;
      const activeMatch =
        wasOpen &&
        this.activeIndex >= 0 &&
        this.activeIndex < this.matches.length
          ? this.matches[this.activeIndex]
          : null;
      const isActiveMatchSelection =
        activeMatch !== null &&
        sel.from === activeMatch.from &&
        sel.to === activeMatch.to;
      if (!isActiveMatchSelection && !sel.empty && sel.to - sel.from <= 200) {
        const selected = view.state.doc.sliceString(sel.from, sel.to);
        if (selected && !selected.includes("\n")) {
          this.findInput.value = selected;
        }
      }
    }

    this.isOpen = true;
    this.panelEl.hidden = false;
    this.setReplaceExpanded(withReplace || (wasOpen && this.replaceExpanded));
    this.syncReadOnlyState();
    this.recomputeMatches(true);

    if (!wasOpen) {
      this.callbacks.onOpenChange?.(true);
    }

    if (
      withReplace &&
      this.findInput.value.length > 0 &&
      !this.callbacks.isReadOnly()
    ) {
      this.replaceInput.focus();
      this.replaceInput.select();
    } else {
      this.findInput.focus();
      this.findInput.select();
    }
  }

  close(focusEditor = false): void {
    if (!this.isOpen) {
      return;
    }
    this.isOpen = false;
    this.panelEl.hidden = true;
    this.matches = [];
    this.activeIndex = -1;
    this.regexError = null;
    this.truncated = false;
    this.clearHighlights();
    this.callbacks.onOpenChange?.(false);

    if (focusEditor) {
      this.callbacks.getView()?.focus();
    }
  }

  setQuery(query: string): void {
    this.findInput.value = query;
    this.recomputeMatches(true);
  }

  setReplacement(replacement: string): void {
    this.replaceInput.value = replacement;
  }

  setOptions(partial: Partial<FindReplaceOptions>): void {
    this.options = { ...this.options, ...partial };
    this.syncToggleButtons();
    if (this.isOpen) {
      this.recomputeMatches(true);
    }
  }

  setReadOnly(): void {
    this.syncReadOnlyState();
  }

  /**
   * Re-scans matches cleanly when the underlying note text changes while the
   * Find bar is open (without stealing focus from the editor).
   */
  handleDocumentChanged(): void {
    if (!this.isOpen) {
      return;
    }
    this.recomputeMatches(false);
  }

  stepMatch(direction: 1 | -1): boolean {
    if (!this.isOpen) {
      this.open(false);
    }
    if (this.matches.length === 0) {
      return false;
    }
    this.activeIndex = stepMatchIndex(
      this.matches,
      this.activeIndex,
      direction,
    );
    this.syncHighlightsAndReveal(true);
    this.syncCountAndActionStates();
    return true;
  }

  replaceCurrent(): boolean {
    if (this.callbacks.isReadOnly()) {
      this.callbacks.onToast?.(
        t(
          "mdnote-find-readonly-replace",
          undefined,
          "Cannot replace while note is read-only.",
        ),
        "warning",
      );
      return false;
    }
    const view = this.callbacks.getView();
    const query = this.findInput.value;
    if (!view || !query || this.regexError || this.matches.length === 0) {
      return false;
    }

    if (this.activeIndex < 0 || this.activeIndex >= this.matches.length) {
      this.activeIndex = 0;
    }
    const target = this.matches[this.activeIndex];
    const matchedText = view.state.doc.sliceString(target.from, target.to);
    const replacement = computeReplacementText(
      matchedText,
      this.replaceInput.value,
      query,
      this.options,
    );

    const nextCaretPos = target.from + replacement.length;
    view.dispatch({
      changes: { from: target.from, to: target.to, insert: replacement },
      selection: { anchor: nextCaretPos },
      scrollIntoView: true,
    });

    // Recompute matches starting at the end of the just-replaced span
    this.recomputeMatches(true, nextCaretPos);
    return true;
  }

  replaceAll(): number {
    if (this.callbacks.isReadOnly()) {
      this.callbacks.onToast?.(
        t(
          "mdnote-find-readonly-replace",
          undefined,
          "Cannot replace while note is read-only.",
        ),
        "warning",
      );
      return 0;
    }
    const view = this.callbacks.getView();
    const query = this.findInput.value;
    if (!view || !query || this.regexError || this.matches.length === 0) {
      return 0;
    }

    const doc = view.state.doc;
    const replacementInput = this.replaceInput.value;
    const changes = this.matches.map((m) => {
      const slice = doc.sliceString(m.from, m.to);
      return {
        from: m.from,
        to: m.to,
        insert: computeReplacementText(
          slice,
          replacementInput,
          query,
          this.options,
        ),
      };
    });

    const count = changes.length;
    // Dispatch as a single atomic transaction so one Cmd/Ctrl+Z undoes Replace All
    view.dispatch({
      changes,
      scrollIntoView: true,
    });

    this.recomputeMatches(false);
    this.callbacks.onToast?.(
      count === 1
        ? t("mdnote-find-replaced-one", undefined, "Replaced 1 occurrence")
        : t(
            "mdnote-find-replaced-many",
            { count },
            `Replaced ${count} occurrences`,
          ),
      "info",
    );
    return count;
  }

  destroy(): void {
    this.unsubscribeI18n?.();
    this.unsubscribeI18n = null;
    this.clearHighlights();
    this.panelEl.remove();
  }

  private setReplaceExpanded(expanded: boolean): void {
    this.replaceExpanded = expanded;
    this.replaceRowEl.hidden = !expanded;
    this.toggleReplaceBtn.setAttribute(
      "aria-expanded",
      expanded ? "true" : "false",
    );
    this.toggleReplaceBtn.classList.toggle("is-expanded", expanded);
  }

  private syncToggleButtons(): void {
    this.caseBtn.setAttribute(
      "aria-pressed",
      this.options.caseSensitive ? "true" : "false",
    );
    this.caseBtn.classList.toggle("is-active", this.options.caseSensitive);

    const wholeWord = Boolean(this.options.wholeWord);
    this.wordBtn.setAttribute("aria-pressed", wholeWord ? "true" : "false");
    this.wordBtn.classList.toggle("is-active", wholeWord);

    this.regexBtn.setAttribute(
      "aria-pressed",
      this.options.useRegex ? "true" : "false",
    );
    this.regexBtn.classList.toggle("is-active", this.options.useRegex);
  }

  private syncReadOnlyState(): void {
    const readOnly = this.callbacks.isReadOnly();
    this.replaceInput.disabled = readOnly;
    this.replaceBtn.disabled = readOnly || this.matches.length === 0;
    this.replaceAllBtn.disabled = readOnly || this.matches.length === 0;
  }

  private recomputeMatches(revealActive: boolean, anchorPos?: number): void {
    const view = this.callbacks.getView();
    const query = this.findInput.value;
    if (!view || !query) {
      this.matches = [];
      this.activeIndex = -1;
      this.regexError = null;
      this.truncated = false;
      this.clearHighlights();
      this.syncCountAndActionStates();
      return;
    }

    const docText = view.state.doc.toString();
    const result = findMatchesInText(docText, query, this.options);
    this.matches = result.matches;
    this.regexError = result.error;
    this.truncated = result.truncated;

    if (this.regexError || this.matches.length === 0) {
      this.activeIndex = -1;
      this.clearHighlights();
      this.syncCountAndActionStates();
      return;
    }

    const cursor = anchorPos ?? view.state.selection.main.from;
    this.activeIndex = findMatchIndexFromCursor(this.matches, cursor, 1);
    this.syncHighlightsAndReveal(revealActive);
    this.syncCountAndActionStates();
  }

  private syncHighlightsAndReveal(reveal: boolean): void {
    const view = this.callbacks.getView();
    if (!view) {
      return;
    }

    const effects: StateEffect<unknown>[] = [
      setFindHighlightsEffect.of({
        matches: this.matches,
        activeIndex: this.activeIndex,
      }),
    ];

    const active =
      this.activeIndex >= 0 && this.activeIndex < this.matches.length
        ? this.matches[this.activeIndex]
        : null;

    if (reveal && active) {
      // In Live Render Mode, unfold enclosing block widgets (code/math/table/TOC)
      // so the highlighted match is directly visible (even on read-only notes).
      if (this.callbacks.isLiveMode()) {
        const block = findEnclosingBlock(view.state, active.from);
        if (block) {
          effects.push(
            openBlockEditEffect.of({
              from: block.from,
              to: block.to,
              mode: "block",
              explicit: true,
            }),
          );
        }
      }

      view.dispatch({
        effects,
        selection: { anchor: active.from, head: active.to },
        scrollIntoView: true,
      });

      try {
        smoothScrollToPos(view, active.from);
      } catch {
        // Ignore smooth scroll errors in jsdom
      }
      return;
    }

    view.dispatch({ effects });
  }

  private clearHighlights(): void {
    const view = this.callbacks.getView();
    if (!view) {
      return;
    }
    view.dispatch({
      effects: setFindHighlightsEffect.of({ matches: [], activeIndex: -1 }),
    });
  }

  private syncCountAndActionStates(): void {
    const query = this.findInput.value;
    const hasError = Boolean(this.regexError);
    this.findInput.classList.toggle("has-error", hasError);
    this.inputWrapEl.classList.toggle("has-error", hasError);
    this.countEl.classList.remove("is-empty", "is-error", "is-active-count");

    if (this.regexError) {
      this.countEl.classList.add("is-error");
      this.countEl.textContent = t(
        "mdnote-find-regex-error",
        undefined,
        "Invalid regex",
      );
      this.countEl.title = this.regexError;
    } else if (!query) {
      this.countEl.textContent = "";
      this.countEl.title = "";
    } else if (this.matches.length === 0) {
      this.countEl.classList.add("is-empty");
      this.countEl.textContent = t(
        "mdnote-find-no-results",
        undefined,
        "No results",
      );
      this.countEl.title = "";
    } else {
      const current = this.activeIndex >= 0 ? this.activeIndex + 1 : 1;
      const total = this.matches.length;
      this.countEl.classList.add("is-active-count");
      this.countEl.textContent = this.truncated
        ? t(
            "mdnote-find-count-capped",
            { current, total },
            `${current} / ${total}+`,
          )
        : t("mdnote-find-count", { current, total }, `${current} / ${total}`);
      this.countEl.title = "";
    }

    const hasMatches = this.matches.length > 0 && !this.regexError;
    this.prevBtn.disabled = !hasMatches;
    this.nextBtn.disabled = !hasMatches;
    const readOnly = this.callbacks.isReadOnly();
    this.replaceInput.disabled = readOnly;
    this.replaceBtn.disabled = readOnly || !hasMatches;
    this.replaceAllBtn.disabled = readOnly || !hasMatches;
  }
}
