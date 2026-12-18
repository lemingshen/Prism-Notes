import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  EditorState,
  Facet,
  StateEffect,
  StateField,
  Transaction,
  type Range,
  type Text,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import { t } from "../shared/i18n";
import {
  extractZoteroNoteImageKey,
  isSafeExternalUrl,
  isSafeZoteroDeepLink,
  isSafeZoteroPdfUri,
} from "../shared/ipc";
import {
  extractFirstPdfDeepLinkFromText,
  extractHighlightColorFromPdfUri,
  extractHighlightColorFromText,
  parseStandalonePdfCaptionLine,
} from "../shared/pdfAnnotations";
import type { HeadingNode } from "../shared/types";
import { renderFlowchartSvg, renderSequenceSvg } from "./markdown/diagrams";
import { renderMermaidSvg } from "./markdown/mermaid";
import {
  EMOJI_SHORTCODE_REGEX,
  decodeHtmlEntity,
  resolveShortcode,
  type ResolvedShortcode,
} from "./markdown/emoji";
import { escapeHtml, highlightCode } from "./markdown/highlighter";
import {
  enhanceRenderedHtmlTree,
  findHtmlBlocks,
  findInlineHtmlMatches,
} from "./markdown/htmlBlocks";
import { canRenderLatexAsMath, renderMathToElement } from "./markdown/math";
import { extractHeadings } from "./markdown/renderer";
import {
  renderMarkdownToSafeHtml,
  sanitizeDiagramSvg,
  sanitizeHtml,
} from "./markdown/sanitizer";
import { toggleTaskListAtLine } from "./markdown/taskList";
import { findHeadingByAnchor, smoothScrollToPos } from "./smoothScroll";

export interface LivePreviewCallbacks {
  onDeepLinkClick: (uri: string) => void;
  onExternalLinkClick: (url: string) => void;
  onCopyCode: (code: string) => Promise<boolean>;
  resolveNoteImage?: (attachmentKey: string) => Promise<string | null>;
  onImageClick?: (info: { src: string; alt: string; title?: string }) => void;
}

export const preserveHighlightColorFacet = Facet.define<boolean, boolean>({
  combine(values) {
    return values.length > 0 ? values[values.length - 1] : true;
  },
});

export const livePreviewCallbacksFacet = Facet.define<
  LivePreviewCallbacks,
  LivePreviewCallbacks
>({
  combine(values) {
    return (
      values[values.length - 1] ?? {
        onDeepLinkClick: () => {},
        onExternalLinkClick: () => {},
        onCopyCode: async () => false,
      }
    );
  },
});

/**
 * Explicit block-editing state: a rendered block (code, table, math, diagram,
 * TOC, Setext heading) ONLY unfolds to raw source when the user explicitly
 * clicks its hover "Edit" button or is actively typing inside a new block.
 * Simply clicking or dragging to select text NEVER unfolds raw Markdown.
 */
export interface ActiveEditBlock {
  from: number;
  to: number;
  mode?: "block" | "inline";
  explicit?: boolean;
}

export const openBlockEditEffect = StateEffect.define<ActiveEditBlock>();
export const closeBlockEditEffect = StateEffect.define<void>();

export function isExplicitSourceEditActive(state: EditorState): boolean {
  return Boolean(state.field(activeEditBlockField, false)?.explicit);
}

export const activeEditBlockField = StateField.define<ActiveEditBlock | null>({
  create() {
    return null;
  },
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(openBlockEditEffect)) {
        return effect.value;
      }
      if (effect.is(closeBlockEditEffect)) {
        return null;
      }
    }
    if (tr.docChanged) {
      // Pasted/dropped Markdown (including PDF annotations) and remote multi-window
      // sync updates render immediately without creating a passive typing anchor.
      if (
        tr.isUserEvent("input.paste") ||
        tr.isUserEvent("input.drop") ||
        tr.annotation(Transaction.remote)
      ) {
        return null;
      }
      const head = tr.state.selection.main.head;
      if (value) {
        const mappedFrom = tr.changes.mapPos(value.from, -1);
        const mappedTo = tr.changes.mapPos(value.to, 1);
        if (head >= mappedFrom && head <= mappedTo) {
          if (mappedFrom === value.from && mappedTo === value.to) {
            return value;
          }
          return {
            from: mappedFrom,
            to: mappedTo,
            mode: value.mode,
            explicit: value.explicit,
          };
        }
      }
      // Only create a passive typing anchor if the edit actually occurred at the caret
      let editTouchedCaret = false;
      tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
        if (head >= fromB && head <= toB) {
          editTouchedCaret = true;
        }
      });
      if (!editTouchedCaret) {
        return null;
      }
      return { from: head, to: head, mode: "block", explicit: false };
    }
    if (value !== null) {
      const mappedFrom = tr.changes.mapPos(value.from, -1);
      const mappedTo = tr.changes.mapPos(value.to, 1);
      if (tr.selection) {
        const { from: selFrom, to: selTo } = tr.state.selection.main;
        if (selFrom > mappedTo || selTo < mappedFrom) {
          return null;
        }
      }
      if (mappedFrom === value.from && mappedTo === value.to) {
        return value;
      }
      return {
        from: mappedFrom,
        to: mappedTo,
        mode: value.mode,
        explicit: value.explicit,
      };
    }
    return value;
  },
});

const SAFE_IMG_SRC_REGEX =
  /^(?:https?:\/\/|blob:|zotero:|data:image\/(?:png|jpeg|jpg|gif|webp);base64,|#|\/|\.\.?\/|(?![a-z][a-z0-9+.-]*:))/i;

const TASK_LINE_FULL_REGEX =
  /^((?:\s*>\s*)*\s*)((?:[-*+]|\d+[.)])\s+\[([ xX])\])(\s+|$)/;
const BULLET_LINE_REGEX = /^((?:\s*>\s*)*)(\s*)([-*+])(\s+)/;
const ORDERED_LINE_REGEX = /^((?:\s*>\s*)*)(\s*)(\d+[.)])(\s+)/;
const BLOCKQUOTE_PREFIX_REGEX = /^(\s*(?:>\s?)+)/;
const FOOTNOTE_DEF_REGEX = /^(\[\^([^\]]+)\]:)(\s*)/;
const FOOTNOTE_REF_REGEX = /\[\^([^\s\]]+)\](?!:)/g;
const REF_LINK_DEF_REGEX =
  /^\s*\[([^\]]+)\]:\s*<?([^\s>]+)>?(?:\s+(?:"([^"]*)"|'([^']*)'))?\s*$/;
const TOC_LINE_REGEX = /^\s*\[TOCM?\]\s*$/;
const STANDALONE_DISPLAY_MATH_REGEX = /^\s*\$\$(.+?)\$\$\s*$/;
const INLINE_DOUBLE_MATH_REGEX = /\$\$([^\n$]+?)\$\$/g;
const INLINE_SINGLE_MATH_REGEX =
  /(?<!\\|\$)\$(?!\s|\$)([^$\n]+?)(?<!\s|\\)\$(?!\$|[0-9])/g;
const SAFE_INLINE_HTML_PAIR_REGEX =
  /<(s|del|sub|sup|kbd|mark|abbr|u|b|strong|i|em|code|small|ins|q|cite|var|samp|time)(?:\s+title=(?:"([^"]*)"|'([^']*)'))?>([^<]+)<\/\1>/gi;
const INLINE_BR_REGEX = /<br\s*\/?>/gi;
const HTML_ENTITY_REGEX =
  /&(?:#[0-9]{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});/gi;
const GFM_MENTION_REGEX =
  /(^|[\s(>])(@[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\b/g;
const BARE_URL_REGEX = /(^|[\s(>[])(https?:\/\/[^\s<>"'`)\]]+)/gi;

function selectionOverlaps(
  state: EditorState,
  from: number,
  to: number,
): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) {
      return true;
    }
  }
  return false;
}

function isBlockActivelyEdited(
  state: EditorState,
  from: number,
  to: number,
): boolean {
  const editBlock = state.field(activeEditBlockField, false);
  if (!editBlock) {
    return false;
  }
  return (
    editBlock.from <= to &&
    editBlock.to >= from &&
    selectionOverlaps(state, from, to)
  );
}

function insideRanges(
  from: number,
  to: number,
  blocks: Array<{ from: number; to: number }>,
): boolean {
  for (const b of blocks) {
    if (from >= b.from && to <= b.to) {
      return true;
    }
  }
  return false;
}

function overlapsAny(
  from: number,
  to: number,
  ranges: Array<{ from: number; to: number }>,
): boolean {
  for (const r of ranges) {
    if (from < r.to && to > r.from) {
      return true;
    }
  }
  return false;
}

function parseFencedCode(rawBlock: string): {
  lang: string;
  code: string;
  closed: boolean;
} {
  const lines = rawBlock.split(/\r?\n/);
  const firstLine = lines[0] ?? "";
  const fenceMatch = /^\s*(`{3,}|~{3,})\s*([^\s`~]*)/.exec(firstLine);
  const lang = fenceMatch?.[2]?.toLowerCase() ?? "";
  const lastLine = lines[lines.length - 1] ?? "";
  const closed = lines.length > 1 && /^\s*(`{3,}|~{3,})\s*$/.test(lastLine);
  const bodyLines = lines.slice(1, closed ? -1 : undefined);
  return { lang, code: bodyLines.join("\n"), closed };
}

function dedentIndentedCode(rawBlock: string): { lang: string; code: string } {
  const code = rawBlock
    .split(/\r?\n/)
    .map((line) => line.replace(/^(?: {4}|\t)/, ""))
    .join("\n");
  const trimmed = code.trimStart();
  const lang = trimmed.startsWith("<?php") ? "php" : "";
  return { lang, code };
}

function parseInlineLink(
  raw: string,
): { label: string; url: string; title?: string } | null {
  if (!raw.startsWith("[") || !raw.endsWith(")")) {
    return null;
  }
  let bracketDepth = 0;
  let closeBracket = -1;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === "\\" && i + 1 < raw.length) {
      i += 1;
      continue;
    }
    if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]") {
      bracketDepth -= 1;
      if (bracketDepth === 0) {
        closeBracket = i;
        break;
      }
    }
  }
  if (closeBracket < 1 || raw[closeBracket + 1] !== "(") {
    return null;
  }

  const label = raw.slice(1, closeBracket);
  const destPart = raw.slice(closeBracket + 2, -1).trim();
  if (!destPart) {
    return { label, url: "" };
  }

  let urlPart = destPart;
  let title: string | undefined;
  const titleMatch = /^(.*?)\s+(?:"([^"]*)"|'([^']*)')$/.exec(destPart);
  if (titleMatch) {
    urlPart = titleMatch[1].trim();
    title = titleMatch[2] ?? titleMatch[3];
  }
  if (urlPart.startsWith("<") && urlPart.endsWith(">")) {
    urlPart = urlPart.slice(1, -1).trim();
  }
  if (/\s/.test(urlPart)) {
    return null;
  }
  return { label, url: urlPart, title };
}

function parseImage(
  raw: string,
): { alt: string; url: string; title?: string } | null {
  const match =
    /^!\[((?:\\.|[^\]])*)\]\(\s*<?([^>\s)]+)>?(?:\s+(?:"([^"]*)"|'([^']*)'))?\s*\)$/.exec(
      raw,
    );
  if (!match) {
    return null;
  }
  return {
    alt: match[1].replace(/\\([[\]\\])/g, "$1"),
    url: match[2],
    title: match[3] ?? match[4],
  };
}

function parseLinkedImage(raw: string): {
  alt: string;
  imgUrl: string;
  linkUrl: string;
  title?: string;
} | null {
  const match =
    /^\[!\[([^\]]*)\]\(\s*<?([^>\s)]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)\]\(\s*<?([^>\s)]+)>?(?:\s+(?:"([^"]*)"|'([^']*)'))?\s*\)$/.exec(
      raw,
    );
  if (!match) {
    return null;
  }
  return {
    alt: match[1],
    imgUrl: match[2],
    linkUrl: match[3],
    title: match[4] ?? match[5],
  };
}

function parseReferenceLink(
  raw: string,
): { label: string; refKey: string } | null {
  const match = /^\[([^\]]+)\]\[([^\]]*)\]$/.exec(raw);
  if (!match) {
    return null;
  }
  return {
    label: match[1],
    refKey: (match[2] || match[1]).trim().toLowerCase(),
  };
}

function createEditSourceButton(
  view: EditorView,
  blockFrom: number,
  blockTo: number,
  editPos: number,
  label = t("mdnote-widget-edit", undefined, "Edit"),
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "prism-block-edit-btn";
  btn.textContent = label;
  btn.setAttribute("data-i18n", "mdnote-widget-edit");
  btn.setAttribute("data-i18n-title", "mdnote-widget-edit-title");
  btn.title = t(
    "mdnote-widget-edit-title",
    undefined,
    "Edit Markdown source (Esc to finish)",
  );
  btn.setAttribute(
    "aria-label",
    t("mdnote-widget-edit-title", undefined, "Edit Markdown source"),
  );
  btn.addEventListener("mousedown", (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  btn.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const prevScrollTop = view.scrollDOM.scrollTop;
    const docLen = view.state.doc.length;
    const targetPos = Math.min(editPos, docLen);
    view.dispatch({
      effects: openBlockEditEffect.of({
        from: Math.min(blockFrom, docLen),
        to: Math.min(blockTo, docLen),
        mode: "block",
        explicit: true,
      }),
      selection: { anchor: targetPos },
    });
    view.focus();
    view.scrollDOM.scrollTop = prevScrollTop;
  });
  return btn;
}

function wrapBlockCard(card: HTMLElement, extraClass?: string): HTMLDivElement {
  const outer = document.createElement("div");
  outer.className = extraClass
    ? `prism-live-block-wrap ${extraClass}`
    : "prism-live-block-wrap";
  outer.appendChild(card);
  return outer;
}

class BulletWidget extends WidgetType {
  constructor(private depth: number) {
    super();
  }

  eq(other: BulletWidget): boolean {
    return other.depth === this.depth;
  }

  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "prism-live-bullet";
    span.setAttribute("aria-hidden", "true");
    const markers = ["•", "◦", "▪"];
    span.textContent = markers[this.depth % markers.length];
    return span;
  }
}

class InlineTextWidget extends WidgetType {
  constructor(
    private text: string,
    private className: string,
  ) {
    super();
  }

  eq(other: InlineTextWidget): boolean {
    return other.text === this.text && other.className === this.className;
  }

  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = this.className;
    span.textContent = this.text;
    return span;
  }
}

class ShortcodeWidget extends WidgetType {
  constructor(private resolved: ResolvedShortcode) {
    super();
  }

  eq(other: ShortcodeWidget): boolean {
    return (
      other.resolved.kind === this.resolved.kind &&
      other.resolved.text === this.resolved.text &&
      other.resolved.scale === this.resolved.scale
    );
  }

  toDOM(): HTMLElement {
    const span = document.createElement("span");
    if (this.resolved.kind === "emoji") {
      span.className = "prism-live-emoji";
      span.textContent = this.resolved.text;
    } else if (this.resolved.kind === "fa") {
      span.className = "prism-live-fa";
      span.textContent = this.resolved.text;
    } else {
      const scale = this.resolved.scale ?? 1;
      span.className = `prism-live-logo prism-live-logo-${scale}x`;
      span.textContent = this.resolved.text;
    }
    return span;
  }
}

class TaskCheckboxWidget extends WidgetType {
  constructor(
    private checked: boolean,
    private lineIndex: number,
    private readOnly: boolean,
  ) {
    super();
  }

  eq(other: TaskCheckboxWidget): boolean {
    return (
      other.checked === this.checked &&
      other.lineIndex === this.lineIndex &&
      other.readOnly === this.readOnly
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "prism-live-checkbox-wrap";

    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "prism-task-checkbox";
    input.checked = this.checked;
    input.disabled = this.readOnly;
    input.dataset.taskLine = String(this.lineIndex);
    input.setAttribute("aria-label", "Toggle task");

    input.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });

    input.addEventListener("click", (event) => {
      event.stopPropagation();
      if (this.readOnly) {
        event.preventDefault();
        return;
      }
      const toggled = toggleTaskListAtLine(
        view.state.doc.toString(),
        this.lineIndex,
      );
      if (!toggled.changed) {
        return;
      }
      view.dispatch({
        changes: {
          from: toggled.from,
          to: toggled.to,
          insert: toggled.replacement,
        },
      });
    });

    wrap.appendChild(input);
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class HorizontalRuleWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const div = document.createElement("div");
    div.className = "prism-live-hr";
    div.appendChild(document.createElement("hr"));
    return div;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

interface FigurePdfInfo {
  href: string;
  pageLabel?: string;
}

class ImageWidget extends WidgetType {
  constructor(
    private src: string,
    private alt: string,
    private linkHref?: string,
    private title?: string,
    private figurePdf?: FigurePdfInfo,
  ) {
    super();
  }

  eq(other: ImageWidget): boolean {
    return (
      other.src === this.src &&
      other.alt === this.alt &&
      other.linkHref === this.linkHref &&
      other.title === this.title &&
      other.figurePdf?.href === this.figurePdf?.href &&
      other.figurePdf?.pageLabel === this.figurePdf?.pageLabel
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement("span");
    const classes = ["prism-live-image"];
    if (this.linkHref) {
      classes.push("prism-live-image-linked");
    }
    if (this.figurePdf) {
      classes.push("prism-live-image-figure");
    }
    span.className = classes.join(" ");
    const callbacks = view.state.facet(livePreviewCallbacksFacet);
    const linkIsZotero = this.linkHref
      ? isSafeZoteroDeepLink(this.linkHref)
      : false;
    if (this.title) {
      span.title = this.title;
    } else if (this.linkHref) {
      span.title = linkIsZotero
        ? isSafeZoteroPdfUri(this.linkHref)
          ? "Click to open in Zotero PDF Reader"
          : "Click to select item in Zotero"
        : `Cmd/Ctrl+Click to open: ${this.linkHref}`;
    }

    const frame = document.createElement("span");
    frame.className = "prism-live-image-frame";

    const img = document.createElement("img");
    img.alt = this.alt;
    img.decoding = "async";
    let zoomBtn: HTMLButtonElement | null = null;

    const showFallback = (): void => {
      img.dataset.prismImageState = "missing";
      img.hidden = true;
      if (zoomBtn) {
        zoomBtn.hidden = true;
      }
      if (!frame.querySelector(".prism-live-image-fallback")) {
        const fallback = document.createElement("span");
        fallback.className = "prism-live-image-fallback";
        const svgNs = "http://www.w3.org/2000/svg";
        const icon = document.createElementNS(svgNs, "svg");
        icon.setAttribute("viewBox", "0 0 16 16");
        icon.setAttribute("width", "14");
        icon.setAttribute("height", "14");
        icon.setAttribute("aria-hidden", "true");
        const rect = document.createElementNS(svgNs, "rect");
        rect.setAttribute("x", "2");
        rect.setAttribute("y", "2.5");
        rect.setAttribute("width", "12");
        rect.setAttribute("height", "11");
        rect.setAttribute("rx", "1.8");
        rect.setAttribute("fill", "none");
        rect.setAttribute("stroke", "currentColor");
        rect.setAttribute("stroke-width", "1.3");
        const slash = document.createElementNS(svgNs, "path");
        slash.setAttribute("d", "M2.5 13 13.5 3");
        slash.setAttribute("stroke", "currentColor");
        slash.setAttribute("stroke-width", "1.3");
        slash.setAttribute("stroke-linecap", "round");
        icon.append(rect, slash);
        const label = document.createElement("span");
        label.textContent = this.alt
          ? `Image unavailable (${this.alt})`
          : "Image unavailable";
        fallback.append(icon, label);
        frame.appendChild(fallback);
      }
      view.requestMeasure();
    };

    const notifyResize = (): void => {
      if (zoomBtn && img.dataset.prismImageState !== "missing") {
        zoomBtn.hidden = false;
      }
      view.requestMeasure();
    };
    img.addEventListener("load", notifyResize, { once: true });
    img.addEventListener(
      "error",
      () => {
        // Only show fallback if a real src failed (not an initial empty placeholder)
        if (img.getAttribute("src")) {
          showFallback();
        } else {
          view.requestMeasure();
        }
      },
      { once: true },
    );

    const openLightbox = (): void => {
      const resolvedSrc = img.currentSrc || img.src;
      if (
        !resolvedSrc ||
        img.dataset.prismImageState === "loading" ||
        img.dataset.prismImageState === "missing"
      ) {
        return;
      }
      callbacks.onImageClick?.({
        src: resolvedSrc,
        alt: this.alt,
        title: this.title,
      });
    };

    const attachmentKey = extractZoteroNoteImageKey(this.src);
    if (attachmentKey) {
      img.setAttribute("data-attachment-key", attachmentKey);
      img.dataset.prismImageState = "loading";
      if (callbacks.resolveNoteImage) {
        void callbacks.resolveNoteImage(attachmentKey).then((dataUrl) => {
          if (!img.isConnected) {
            return;
          }
          if (dataUrl) {
            img.src = dataUrl;
            delete img.dataset.prismImageState;
            if (zoomBtn) {
              zoomBtn.hidden = false;
            }
          } else {
            showFallback();
          }
        });
      }
    } else {
      img.src = this.src;
    }

    frame.appendChild(img);

    const actions = document.createElement("span");
    actions.className = "prism-image-actions";
    const svgNs = "http://www.w3.org/2000/svg";

    if (this.figurePdf) {
      const pdfHref = this.figurePdf.href;
      const pdfBtn = document.createElement("button");
      pdfBtn.type = "button";
      pdfBtn.className = "prism-image-pdf-btn";
      pdfBtn.dataset.pdfHref = pdfHref;
      pdfBtn.title = "Jump to bounded area in Zotero PDF Reader";
      pdfBtn.setAttribute("aria-label", "Jump to figure in PDF");
      const pdfSvg = document.createElementNS(svgNs, "svg");
      pdfSvg.setAttribute("viewBox", "0 0 16 16");
      pdfSvg.setAttribute("width", "12");
      pdfSvg.setAttribute("height", "12");
      pdfSvg.setAttribute("aria-hidden", "true");
      const box = document.createElementNS(svgNs, "rect");
      box.setAttribute("x", "2");
      box.setAttribute("y", "2");
      box.setAttribute("width", "12");
      box.setAttribute("height", "12");
      box.setAttribute("rx", "2");
      box.setAttribute("fill", "none");
      box.setAttribute("stroke", "currentColor");
      box.setAttribute("stroke-width", "1.4");
      box.setAttribute("stroke-dasharray", "2.2 1.4");
      const arrow = document.createElementNS(svgNs, "path");
      arrow.setAttribute("d", "M6 10 10.5 5.5M7 5.5h3.5V9");
      arrow.setAttribute("fill", "none");
      arrow.setAttribute("stroke", "currentColor");
      arrow.setAttribute("stroke-width", "1.45");
      arrow.setAttribute("stroke-linecap", "round");
      arrow.setAttribute("stroke-linejoin", "round");
      pdfSvg.append(box, arrow);
      const pdfText = document.createElement("span");
      pdfText.textContent = this.figurePdf.pageLabel
        ? `PDF p. ${this.figurePdf.pageLabel}`
        : "Open PDF";
      pdfBtn.append(pdfSvg, pdfText);
      pdfBtn.addEventListener("mousedown", (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
      pdfBtn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        pdfBtn.classList.remove("is-jumping");
        void pdfBtn.offsetWidth;
        pdfBtn.classList.add("is-jumping");
        window.setTimeout(() => pdfBtn.classList.remove("is-jumping"), 460);
        callbacks.onDeepLinkClick(pdfHref);
      });
      actions.appendChild(pdfBtn);
    }

    if (callbacks.onImageClick) {
      img.classList.add("is-zoomable");
      zoomBtn = document.createElement("button");
      zoomBtn.type = "button";
      zoomBtn.className = "prism-image-zoom-btn";
      zoomBtn.hidden = Boolean(attachmentKey);
      zoomBtn.title = "Click to zoom image";
      zoomBtn.setAttribute("aria-label", "Zoom image");
      const zoomSvg = document.createElementNS(svgNs, "svg");
      zoomSvg.setAttribute("viewBox", "0 0 16 16");
      zoomSvg.setAttribute("width", "12");
      zoomSvg.setAttribute("height", "12");
      zoomSvg.setAttribute("aria-hidden", "true");
      const circle = document.createElementNS(svgNs, "circle");
      circle.setAttribute("cx", "7");
      circle.setAttribute("cy", "7");
      circle.setAttribute("r", "4.5");
      circle.setAttribute("fill", "none");
      circle.setAttribute("stroke", "currentColor");
      circle.setAttribute("stroke-width", "1.5");
      const handle = document.createElementNS(svgNs, "path");
      handle.setAttribute("d", "M10.4 10.4 13.8 13.8M5.2 7h3.6M7 5.2v3.6");
      handle.setAttribute("stroke", "currentColor");
      handle.setAttribute("stroke-width", "1.4");
      handle.setAttribute("stroke-linecap", "round");
      zoomSvg.append(circle, handle);
      const zoomText = document.createElement("span");
      zoomText.setAttribute("data-i18n", "mdnote-widget-zoom");
      zoomText.textContent = t("mdnote-widget-zoom", undefined, "Zoom");
      zoomBtn.append(zoomSvg, zoomText);
      zoomBtn.addEventListener("mousedown", (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
      zoomBtn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        openLightbox();
      });
      actions.appendChild(zoomBtn);
    }

    if (actions.childElementCount > 0) {
      frame.appendChild(actions);
    }

    span.appendChild(frame);

    // Suppress redundant plain-text caption when a clickable PDF backlink caption
    // renders directly beneath this figure (REQ-22 AC2).
    if (this.alt && !this.figurePdf) {
      const cap = document.createElement("span");
      cap.className = "prism-live-image-caption";
      cap.textContent = this.alt;
      span.appendChild(cap);
    }

    if (this.linkHref) {
      const href = this.linkHref;
      span.addEventListener("click", (event) => {
        if (isSafeZoteroDeepLink(href)) {
          event.preventDefault();
          event.stopPropagation();
          callbacks.onDeepLinkClick(href);
          return;
        }
        if ((event.metaKey || event.ctrlKey) && isSafeExternalUrl(href)) {
          event.preventDefault();
          event.stopPropagation();
          callbacks.onExternalLinkClick(href);
          return;
        }
        if (callbacks.onImageClick && !event.metaKey && !event.ctrlKey) {
          event.preventDefault();
          event.stopPropagation();
          openLightbox();
        }
      });
    } else if (callbacks.onImageClick) {
      img.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        openLightbox();
      });
    }
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class MathWidget extends WidgetType {
  constructor(
    private tex: string,
    private displayMode: boolean,
    private blockFrom: number,
    private blockTo: number,
    private editPos: number,
    private readOnly: boolean,
  ) {
    super();
  }

  eq(other: MathWidget): boolean {
    return (
      other.tex === this.tex &&
      other.displayMode === this.displayMode &&
      other.blockFrom === this.blockFrom &&
      other.blockTo === this.blockTo &&
      other.editPos === this.editPos &&
      other.readOnly === this.readOnly
    );
  }

  toDOM(view: EditorView): HTMLElement {
    if (!this.displayMode) {
      const span = document.createElement("span");
      span.className = "prism-live-math-inline";
      if (!this.readOnly) {
        span.title = "Double-click or press F2 to edit formula";
        span.addEventListener("dblclick", (event) => {
          event.preventDefault();
          event.stopPropagation();
          const prevScrollTop = view.scrollDOM.scrollTop;
          const docLen = view.state.doc.length;
          const pos = Math.min(this.blockFrom, docLen);
          const line = view.state.doc.lineAt(pos);
          view.dispatch({
            effects: openBlockEditEffect.of({
              from: line.from,
              to: line.to,
              mode: "inline",
              explicit: true,
            }),
            selection: { anchor: Math.min(this.editPos + 1, docLen) },
          });
          view.focus();
          view.scrollDOM.scrollTop = prevScrollTop;
        });
      }
      renderMathToElement(this.tex, span, false);
      return span;
    }

    const wrapper = document.createElement("div");
    wrapper.className = "prism-live-math-block prism-live-block";

    const mathContent = document.createElement("div");
    mathContent.className = "prism-live-math-content";
    renderMathToElement(this.tex, mathContent, true);
    wrapper.appendChild(mathContent);

    if (!this.readOnly) {
      const actions = document.createElement("div");
      actions.className = "prism-block-hover-actions";
      actions.appendChild(
        createEditSourceButton(
          view,
          this.blockFrom,
          this.blockTo,
          this.editPos,
        ),
      );
      wrapper.appendChild(actions);
    }

    return wrapBlockCard(wrapper, "prism-live-math-wrap");
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class DiagramBlockWidget extends WidgetType {
  constructor(
    private kind: "mermaid" | "flow" | "seq",
    private source: string,
    private blockFrom: number,
    private blockTo: number,
    private editPos: number,
    private readOnly: boolean,
  ) {
    super();
  }

  eq(other: DiagramBlockWidget): boolean {
    return (
      other.kind === this.kind &&
      other.source === this.source &&
      other.blockFrom === this.blockFrom &&
      other.blockTo === this.blockTo &&
      other.editPos === this.editPos &&
      other.readOnly === this.readOnly
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement("div");
    wrapper.className = `prism-live-diagram prism-live-block prism-diagram-${this.kind}`;

    const header = document.createElement("div");
    header.className = "prism-diagram-header";
    const title = document.createElement("span");
    title.textContent =
      this.kind === "mermaid"
        ? "Mermaid Diagram"
        : this.kind === "flow"
          ? "Flowchart"
          : "Sequence Diagram";
    header.appendChild(title);
    if (!this.readOnly) {
      header.appendChild(
        createEditSourceButton(
          view,
          this.blockFrom,
          this.blockTo,
          this.editPos,
        ),
      );
    }

    const body = document.createElement("div");
    body.className = "prism-diagram-body";

    const rawSvg =
      this.kind === "mermaid"
        ? renderMermaidSvg(this.source)
        : this.kind === "flow"
          ? renderFlowchartSvg(this.source)
          : renderSequenceSvg(this.source);
    const safeSvg = sanitizeDiagramSvg(rawSvg);
    const parsed = new DOMParser().parseFromString(safeSvg, "text/html");
    body.replaceChildren(...Array.from(parsed.body.childNodes));

    wrapper.append(header, body);
    return wrapBlockCard(wrapper);
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class TocBlockWidget extends WidgetType {
  constructor(
    private headings: HeadingNode[],
    private blockFrom: number,
    private blockTo: number,
    private readOnly: boolean,
  ) {
    super();
  }

  eq(other: TocBlockWidget): boolean {
    if (
      other.blockFrom !== this.blockFrom ||
      other.blockTo !== this.blockTo ||
      other.readOnly !== this.readOnly ||
      other.headings.length !== this.headings.length
    ) {
      return false;
    }
    for (let i = 0; i < this.headings.length; i += 1) {
      const a = this.headings[i];
      const b = other.headings[i];
      if (a.id !== b.id || a.level !== b.level || a.text !== b.text) {
        return false;
      }
    }
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    const nav = document.createElement("nav");
    nav.className = "prism-live-toc prism-live-block";
    nav.setAttribute("aria-label", "Table of Contents");

    const header = document.createElement("div");
    header.className = "prism-toc-header";
    const title = document.createElement("span");
    title.className = "prism-toc-title";
    title.setAttribute("data-i18n", "mdnote-toc-title");
    title.textContent = t("mdnote-toc-title", undefined, "Table of Contents");
    header.appendChild(title);
    if (!this.readOnly) {
      header.appendChild(
        createEditSourceButton(
          view,
          this.blockFrom,
          this.blockTo,
          this.blockFrom,
        ),
      );
    }
    nav.appendChild(header);

    if (this.headings.length === 0) {
      const empty = document.createElement("div");
      empty.className = "prism-toc-empty";
      empty.setAttribute("data-i18n", "mdnote-outline-empty");
      empty.textContent = t(
        "mdnote-outline-empty",
        undefined,
        "No headings yet",
      );
      nav.appendChild(empty);
      return wrapBlockCard(nav);
    }

    const list = document.createElement("ul");
    list.className = "prism-toc-list";
    const minLevel = Math.min(...this.headings.map((h) => h.level));

    for (const h of this.headings) {
      const li = document.createElement("li");
      li.className = `prism-toc-item prism-toc-depth-${Math.min(5, h.level - minLevel)}`;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "prism-toc-link";
      btn.textContent = h.text;
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const lineNum = Math.min(h.line + 1, view.state.doc.lines);
        const line = view.state.doc.line(lineNum);
        smoothScrollToPos(view, line.from, {
          topOffset: 28,
          highlight: true,
          select: false,
        });
      });
      li.appendChild(btn);
      list.appendChild(li);
    }

    nav.appendChild(list);
    return wrapBlockCard(nav);
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class FootnoteRefWidget extends WidgetType {
  constructor(
    private label: string,
    private pos: number,
  ) {
    super();
  }

  eq(other: FootnoteRefWidget): boolean {
    return other.label === this.label && other.pos === this.pos;
  }

  toDOM(view: EditorView): HTMLElement {
    const sup = document.createElement("sup");
    sup.className = "prism-live-fn-ref";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "prism-live-fn-btn";
    btn.textContent = this.label;
    btn.title = `Jump to footnote [^${this.label}]`;
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const docText = view.state.doc.toString();
      const targetRegex = new RegExp(
        `^\\[\\^${this.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]:`,
        "m",
      );
      const match = targetRegex.exec(docText);
      const destPos = match ? match.index + match[0].length : this.pos;
      smoothScrollToPos(view, destPos, {
        topOffset: 36,
        highlight: true,
        select: false,
      });
    });
    sup.appendChild(btn);
    return sup;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class FootnoteDefBadgeWidget extends WidgetType {
  constructor(private label: string) {
    super();
  }

  eq(other: FootnoteDefBadgeWidget): boolean {
    return other.label === this.label;
  }

  toDOM(view: EditorView): HTMLElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "prism-live-fn-def-badge";
    btn.textContent = `${this.label}.`;
    btn.title = `Jump back to reference [^${this.label}]`;
    btn.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const docText = view.state.doc.toString();
      const refRegex = new RegExp(
        `\\[\\^${this.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\](?!:)`,
      );
      const match = refRegex.exec(docText);
      if (match) {
        smoothScrollToPos(view, match.index, {
          topOffset: 36,
          highlight: true,
          select: false,
        });
      }
    });
    return btn;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class CodeBlockWidget extends WidgetType {
  constructor(
    private code: string,
    private lang: string,
    private blockFrom: number,
    private blockTo: number,
    private editPos: number,
    private readOnly: boolean,
  ) {
    super();
  }

  eq(other: CodeBlockWidget): boolean {
    return (
      other.code === this.code &&
      other.lang === this.lang &&
      other.blockFrom === this.blockFrom &&
      other.blockTo === this.blockTo &&
      other.editPos === this.editPos &&
      other.readOnly === this.readOnly
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const { html, language } = highlightCode(this.code, this.lang);
    const displayLang = language ?? (this.lang || "text");

    const wrapper = document.createElement("div");
    wrapper.className = "prism-code-block prism-live-block";

    const header = document.createElement("div");
    header.className = "prism-code-header";

    const langBadge = document.createElement("span");
    langBadge.className = "prism-code-lang";
    langBadge.textContent = displayLang;

    const actions = document.createElement("div");
    actions.className = "prism-code-actions";

    if (!this.readOnly) {
      actions.appendChild(
        createEditSourceButton(
          view,
          this.blockFrom,
          this.blockTo,
          this.editPos,
        ),
      );
    }

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "prism-code-copy";
    copyBtn.setAttribute("data-i18n", "mdnote-widget-copy");
    copyBtn.setAttribute("data-i18n-aria", "mdnote-widget-copy-aria");
    copyBtn.textContent = t("mdnote-widget-copy", undefined, "Copy");
    copyBtn.setAttribute(
      "aria-label",
      t("mdnote-widget-copy-aria", undefined, "Copy code"),
    );

    copyBtn.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    copyBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const callbacks = view.state.facet(livePreviewCallbacksFacet);
      void callbacks.onCopyCode(this.code).then((ok) => {
        if (!ok) {
          return;
        }
        copyBtn.textContent = t("mdnote-widget-copied", undefined, "Copied");
        copyBtn.classList.add("is-copied");
        window.setTimeout(() => {
          if (copyBtn.isConnected) {
            copyBtn.textContent = t("mdnote-widget-copy", undefined, "Copy");
            copyBtn.classList.remove("is-copied");
          }
        }, 1600);
      });
    });

    actions.appendChild(copyBtn);
    header.append(langBadge, actions);

    const pre = document.createElement("pre");
    const codeEl = document.createElement("code");
    codeEl.className = language
      ? `hljs language-${escapeHtml(language)}`
      : "hljs";

    const safeInner = sanitizeHtml(html);
    const parsed = new DOMParser().parseFromString(safeInner, "text/html");
    codeEl.replaceChildren(...Array.from(parsed.body.childNodes));
    pre.appendChild(codeEl);

    wrapper.append(header, pre);
    return wrapBlockCard(wrapper);
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class LineBreakWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    return document.createElement("br");
  }
}

class InlineHtmlWidget extends WidgetType {
  constructor(private safeHtml: string) {
    super();
  }

  eq(other: InlineHtmlWidget): boolean {
    return other.safeHtml === this.safeHtml;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement("span");
    span.className = "prism-live-inline-html";
    const parsed = new DOMParser().parseFromString(this.safeHtml, "text/html");
    span.replaceChildren(...Array.from(parsed.body.childNodes));

    const callbacks = view.state.facet(livePreviewCallbacksFacet);
    enhanceRenderedHtmlTree(span, {
      onExternalLinkClick: callbacks.onExternalLinkClick,
      onDeepLinkClick: callbacks.onDeepLinkClick,
      onAnchorClick: (href) => {
        navigateToAnchor(view, href);
      },
      onMediaResize: () => {
        view.requestMeasure();
      },
      resolveNoteImage: callbacks.resolveNoteImage,
      onImageClick: callbacks.onImageClick,
      requireModifierForExternalLinks: true,
    });
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class HtmlBlockWidget extends WidgetType {
  constructor(
    private rawHtml: string,
    private tagName: string,
    private readOnly: boolean,
  ) {
    super();
  }

  eq(other: HtmlBlockWidget): boolean {
    return (
      other.rawHtml === this.rawHtml &&
      other.tagName === this.tagName &&
      other.readOnly === this.readOnly
    );
  }

  private resolveBlockBounds(
    view: EditorView,
    outerEl: HTMLElement,
  ): { from: number; to: number } {
    const docLen = view.state.doc.length;
    try {
      const pos = view.posAtDOM(outerEl);
      const from = Math.max(0, Math.min(pos, docLen));
      const to = Math.min(docLen, from + this.rawHtml.length);
      return { from, to };
    } catch {
      const idx = view.state.doc.toString().indexOf(this.rawHtml);
      if (idx >= 0) {
        return { from: idx, to: Math.min(docLen, idx + this.rawHtml.length) };
      }
      return { from: 0, to: 0 };
    }
  }

  private createDynamicEditButton(
    view: EditorView,
    outerEl: HTMLElement,
  ): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "prism-block-edit-btn";
    btn.setAttribute("data-i18n", "mdnote-widget-edit");
    btn.setAttribute("data-i18n-title", "mdnote-widget-edit-title");
    btn.textContent = t("mdnote-widget-edit", undefined, "Edit");
    btn.title = t(
      "mdnote-widget-edit-title",
      undefined,
      "Edit HTML/Markdown source (Esc to finish)",
    );
    btn.setAttribute(
      "aria-label",
      t("mdnote-widget-edit-title", undefined, "Edit HTML source"),
    );
    btn.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const prevScrollTop = view.scrollDOM.scrollTop;
      const { from, to } = this.resolveBlockBounds(view, outerEl);
      view.dispatch({
        effects: openBlockEditEffect.of({
          from,
          to,
          mode: "block",
          explicit: true,
        }),
        selection: { anchor: from },
      });
      view.focus();
      view.scrollDOM.scrollTop = prevScrollTop;
    });
    return btn;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement("div");
    wrapper.className = `prism-live-html prism-live-block prism-live-html-${this.tagName}`;
    const outer = wrapBlockCard(wrapper);

    const safeHtml = renderMarkdownToSafeHtml(this.rawHtml);
    const parsed = new DOMParser().parseFromString(safeHtml, "text/html");
    const hasIframe = parsed.body.querySelector("iframe") !== null;

    if (parsed.body.childNodes.length === 0) {
      const blocked = document.createElement("div");
      blocked.className = "prism-html-blocked";
      blocked.setAttribute("role", "status");

      const svgNs = "http://www.w3.org/2000/svg";
      const icon = document.createElementNS(svgNs, "svg");
      icon.setAttribute("class", "prism-html-blocked-icon");
      icon.setAttribute("viewBox", "0 0 16 16");
      icon.setAttribute("width", "14");
      icon.setAttribute("height", "14");
      icon.setAttribute("aria-hidden", "true");
      const shield = document.createElementNS(svgNs, "path");
      shield.setAttribute(
        "d",
        "M8 1.6 13.4 3.8v4c0 3.3-2.3 5.9-5.4 6.8-3.1-.9-5.4-3.5-5.4-6.8v-4L8 1.6Z",
      );
      shield.setAttribute("fill", "none");
      shield.setAttribute("stroke", "currentColor");
      shield.setAttribute("stroke-width", "1.35");
      shield.setAttribute("stroke-linejoin", "round");
      const slash = document.createElementNS(svgNs, "path");
      slash.setAttribute("d", "M6 8l1.4 1.4L10.3 6.5");
      slash.setAttribute("fill", "none");
      slash.setAttribute("stroke", "currentColor");
      slash.setAttribute("stroke-width", "1.35");
      slash.setAttribute("stroke-linecap", "round");
      slash.setAttribute("stroke-linejoin", "round");
      icon.append(shield, slash);

      const badge = document.createElement("span");
      badge.className = "prism-html-blocked-badge";
      badge.setAttribute("data-i18n", "mdnote-widget-sanitized");
      badge.textContent = t("mdnote-widget-sanitized", undefined, "Sanitized");

      const msg = document.createElement("span");
      msg.className = "prism-html-blocked-msg";
      msg.textContent =
        this.tagName === "iframe"
          ? "Blocked unsafe iframe embed — only https:// or http:// URLs are allowed"
          : `Blocked unsafe <${this.tagName}> HTML for security`;

      blocked.append(icon, badge, msg);
      wrapper.appendChild(blocked);
    } else {
      wrapper.replaceChildren(...Array.from(parsed.body.childNodes));
    }

    const callbacks = view.state.facet(livePreviewCallbacksFacet);
    let editPlacedInEmbedHeader = false;

    enhanceRenderedHtmlTree(wrapper, {
      onExternalLinkClick: callbacks.onExternalLinkClick,
      onDeepLinkClick: callbacks.onDeepLinkClick,
      onCopyCode: callbacks.onCopyCode,
      onAnchorClick: (href) => {
        navigateToAnchor(view, href);
      },
      onMediaResize: () => {
        view.requestMeasure();
      },
      resolveNoteImage: callbacks.resolveNoteImage,
      onImageClick: callbacks.onImageClick,
      createEmbedExtraAction:
        hasIframe && !this.readOnly && !editPlacedInEmbedHeader
          ? () => {
              if (editPlacedInEmbedHeader) {
                return null;
              }
              editPlacedInEmbedHeader = true;
              return this.createDynamicEditButton(view, outer);
            }
          : undefined,
      requireModifierForExternalLinks: true,
    });

    if (!this.readOnly && !editPlacedInEmbedHeader) {
      const actions = document.createElement("div");
      actions.className = "prism-block-hover-actions";
      actions.appendChild(this.createDynamicEditButton(view, outer));
      wrapper.appendChild(actions);
    }

    return outer;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class TableBlockWidget extends WidgetType {
  constructor(
    private tableMarkdown: string,
    private blockFrom: number,
    private blockTo: number,
    private readOnly: boolean,
  ) {
    super();
  }

  eq(other: TableBlockWidget): boolean {
    return (
      other.tableMarkdown === this.tableMarkdown &&
      other.blockFrom === this.blockFrom &&
      other.blockTo === this.blockTo &&
      other.readOnly === this.readOnly
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement("div");
    wrapper.className = "prism-live-table prism-live-block";

    const safeHtml = renderMarkdownToSafeHtml(this.tableMarkdown);
    const parsed = new DOMParser().parseFromString(safeHtml, "text/html");
    wrapper.replaceChildren(...Array.from(parsed.body.childNodes));

    const tableCallbacks = view.state.facet(livePreviewCallbacksFacet);
    for (const img of Array.from(wrapper.querySelectorAll("img"))) {
      const key =
        img.getAttribute("data-attachment-key")?.trim() ||
        extractZoteroNoteImageKey(img.getAttribute("src") ?? "");
      if (key && tableCallbacks.resolveNoteImage) {
        img.setAttribute("data-attachment-key", key);
        img.removeAttribute("src");
        img.dataset.prismImageState = "loading";
        img.addEventListener("load", () => view.requestMeasure(), {
          once: true,
        });
        void tableCallbacks.resolveNoteImage(key).then((dataUrl) => {
          if (!img.isConnected) {
            return;
          }
          if (dataUrl) {
            img.src = dataUrl;
            delete img.dataset.prismImageState;
          } else {
            img.dataset.prismImageState = "missing";
          }
          view.requestMeasure();
        });
      }
      if (tableCallbacks.onImageClick) {
        const onImageClick = tableCallbacks.onImageClick;
        img.classList.add("is-zoomable");
        img.addEventListener("click", (event) => {
          const src = img.currentSrc || img.src;
          if (
            !src ||
            img.dataset.prismImageState === "loading" ||
            img.dataset.prismImageState === "missing"
          ) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          onImageClick({
            src,
            alt: img.alt || "",
            title: img.title || undefined,
          });
        });
      }
    }

    if (!this.readOnly) {
      const actions = document.createElement("div");
      actions.className = "prism-block-hover-actions";
      actions.appendChild(
        createEditSourceButton(
          view,
          this.blockFrom,
          this.blockTo,
          this.blockFrom,
        ),
      );
      wrapper.appendChild(actions);
    }

    // Allow free click & drag text selection inside table cells; only handle link clicks
    wrapper.addEventListener("click", (event) => {
      const target = event.target as Element | null;
      const anchor = target?.closest("a[href]");
      if (!anchor) {
        return;
      }
      const href = (anchor.getAttribute("href") ?? "").trim();
      const callbacks = view.state.facet(livePreviewCallbacksFacet);
      if (href.startsWith("#")) {
        event.preventDefault();
        event.stopPropagation();
        navigateToAnchor(view, href);
        return;
      }
      if (isSafeZoteroDeepLink(href)) {
        event.preventDefault();
        event.stopPropagation();
        callbacks.onDeepLinkClick(href);
        return;
      }
      if ((event.metaKey || event.ctrlKey) && isSafeExternalUrl(href)) {
        event.preventDefault();
        event.stopPropagation();
        callbacks.onExternalLinkClick(href);
      }
    });

    return wrapBlockCard(wrapper);
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/**
 * Determines how many newlines must be appended at EOF so the document ends on
 * a fresh empty blank line separated from any preceding block (preventing
 * accidental edits to a trailing blockquote, code block, table, figure, or list).
 * Returns `""` when the document is empty, whitespace-only, or already ends with
 * a blank separator line + empty paragraph (`\n\n`).
 */
export function getTrailingBlankLineInsertion(doc: Text): "" | "\n" | "\n\n" {
  if (doc.length === 0) {
    return "";
  }
  const lastLine = doc.line(doc.lines);
  if (lastLine.text.trim().length > 0) {
    return "\n\n";
  }
  if (doc.lines >= 2 && doc.line(doc.lines - 1).text.trim().length > 0) {
    return "\n";
  }
  return "";
}

/**
 * Ensures the document has an independent empty blank line at EOF and moves
 * editor focus cleanly onto that trailing line without disturbing the previous block.
 */
export function ensureTrailingBlankLineAndFocus(view: EditorView): boolean {
  if (view.state.readOnly) {
    return false;
  }
  const doc = view.state.doc;
  const docLen = doc.length;
  const insertion = getTrailingBlankLineInsertion(doc);
  if (insertion) {
    view.dispatch({
      changes: { from: docLen, to: docLen, insert: insertion },
      effects: closeBlockEditEffect.of(undefined),
      selection: { anchor: docLen + insertion.length },
    });
  } else {
    view.dispatch({
      effects: closeBlockEditEffect.of(undefined),
      selection: { anchor: docLen },
    });
  }
  view.focus();
  return true;
}

class TrailingBlankLineWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement("div");
    el.className = "prism-trailing-blank-line";
    el.setAttribute("aria-label", "Add new line at end of note");
    const hint = document.createElement("span");
    hint.className = "prism-trailing-blank-hint";
    hint.setAttribute("data-i18n", "mdnote-widget-continue-writing");
    hint.textContent = t(
      "mdnote-widget-continue-writing",
      undefined,
      "Click to continue writing…",
    );
    el.appendChild(hint);

    el.addEventListener("mousedown", (event) => {
      if (event.button !== 0 || view.state.readOnly) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      ensureTrailingBlankLineAndFocus(view);
    });
    return el;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

// ---------------------------------------------------------------------------
// Decoration Builder (Rendered syntax stays rendered on click & selection!)
// ---------------------------------------------------------------------------

interface LivePreviewData {
  decorations: DecorationSet;
  atomic: DecorationSet;
}

let lastHeadingsSource = "";
let lastHeadingsList: HeadingNode[] = [];

function getCachedHeadings(docText: string): HeadingNode[] {
  if (docText === lastHeadingsSource) {
    return lastHeadingsList;
  }
  lastHeadingsSource = docText;
  lastHeadingsList = extractHeadings(docText);
  return lastHeadingsList;
}

function buildLiveDecorations(state: EditorState): LivePreviewData {
  const ranges: Range<Decoration>[] = [];
  const atomicRanges: Range<Decoration>[] = [];
  const doc = state.doc;
  const readOnly = state.readOnly;
  const preserveHighlightColor = state.facet(preserveHighlightColorFacet);
  const parseTarget = Math.min(doc.length, 65536);
  const rawTree = syntaxTree(state);
  const tree =
    rawTree.length < parseTarget
      ? (ensureSyntaxTree(state, parseTarget, 150) ?? rawTree)
      : rawTree;
  const activeEdit = state.field(activeEditBlockField, false);
  const inlineEditRange =
    activeEdit && activeEdit.mode === "inline"
      ? { from: activeEdit.from, to: activeEdit.to }
      : null;

  const isInlineEditing = (from: number, to: number): boolean =>
    inlineEditRange !== null &&
    from <= inlineEditRange.to &&
    to >= inlineEditRange.from;

  const replacedBlocks: Array<{ from: number; to: number }> = [];
  const codeBlockRanges: Array<{ from: number; to: number }> = [];
  const inlineCodeRanges: Array<{ from: number; to: number }> = [];
  const linkRanges: Array<{ from: number; to: number }> = [];
  const replacedInlineSpans: Array<{ from: number; to: number }> = [];
  const refLinks = new Map<string, { url: string; title?: string }>();
  const doubleDollarLines: number[] = [];
  let cachedHeadings: HeadingNode[] | null = null;

  const getHeadings = (): HeadingNode[] => {
    if (!cachedHeadings) {
      cachedHeadings = getCachedHeadings(doc.toString());
    }
    return cachedHeadings;
  };

  const tryReplaceBlock = (
    from: number,
    to: number,
    deco: Decoration,
  ): boolean => {
    if (from > to || overlapsAny(from, to, replacedBlocks)) {
      return false;
    }
    replacedBlocks.push({ from, to });
    const range = deco.range(from, to);
    ranges.push(range);
    if (to > from) {
      atomicRanges.push(range);
    }
    return true;
  };

  const tryReplaceInline = (
    from: number,
    to: number,
    deco: Decoration,
  ): boolean => {
    if (from >= to || overlapsAny(from, to, replacedInlineSpans)) {
      return false;
    }
    replacedInlineSpans.push({ from, to });
    const range = deco.range(from, to);
    ranges.push(range);
    atomicRanges.push(range);
    return true;
  };

  // Pass 0: Single lightweight scan for reference link definitions & `$$` math fences
  for (let ln = 1; ln <= doc.lines; ln += 1) {
    const line = doc.line(ln);
    const lineText = line.text;
    if (lineText.includes("]:")) {
      const refMatch = REF_LINK_DEF_REGEX.exec(lineText);
      if (refMatch && !refMatch[1].startsWith("^")) {
        refLinks.set(refMatch[1].trim().toLowerCase(), {
          url: refMatch[2],
          title: refMatch[3] ?? refMatch[4],
        });
      }
    }
    if (lineText.includes("$$") && /^\s*\$\$\s*$/.test(lineText)) {
      doubleDollarLines.push(ln);
    }
  }

  // Pass 0b: Balanced multi-line & standalone HTML blocks (`<iframe>`, `<details>`,
  // HTML `<table>`, `<figure>`, `<video>`, `<audio>`, `<div align="...">`, `<center>`,
  // standalone `<img>`, `<!-- comments -->`)
  const htmlBlocks = findHtmlBlocks(doc);
  for (const hb of htmlBlocks) {
    if (hb.kind === "comment") {
      if (!isBlockActivelyEdited(state, hb.from, hb.to)) {
        tryReplaceBlock(hb.from, hb.to, Decoration.replace({}));
      } else {
        codeBlockRanges.push({ from: hb.from, to: hb.to });
        for (let ln = hb.startLine; ln <= hb.endLine; ln += 1) {
          ranges.push(
            Decoration.line({ class: "cm-md-codeblock-line" }).range(
              doc.line(ln).from,
            ),
          );
        }
      }
      continue;
    }

    if (!isBlockActivelyEdited(state, hb.from, hb.to)) {
      const raw = doc.sliceString(hb.from, hb.to);
      tryReplaceBlock(
        hb.from,
        hb.to,
        Decoration.replace({
          widget: new HtmlBlockWidget(raw, hb.tagName, readOnly),
          block: true,
        }),
      );
    } else {
      // Prevent inner fenced code blocks, math, or inline HTML from rendering
      // widgets in the middle of an actively edited raw HTML block.
      codeBlockRanges.push({ from: hb.from, to: hb.to });
      for (let ln = hb.startLine; ln <= hb.endLine; ln += 1) {
        const l = doc.line(ln);
        const classes = ["cm-md-codeblock-line"];
        if (ln === hb.startLine) {
          classes.push("cm-md-raw-first");
        }
        if (ln === hb.endLine) {
          classes.push("cm-md-raw-last");
        }
        ranges.push(
          Decoration.line({ class: classes.join(" ") }).range(l.from),
        );
      }
    }
  }

  // Pass 1: Multi-line block widgets (FencedCode, Indented CodeBlock, Table, SetextHeading)
  tree.iterate({
    enter(node) {
      if (
        insideRanges(node.from, node.to, replacedBlocks) ||
        insideRanges(node.from, node.to, codeBlockRanges)
      ) {
        return false;
      }
      if (node.name === "FencedCode") {
        const startLine = doc.lineAt(node.from);
        const endLine = doc.lineAt(node.to);
        const blockFrom = startLine.from;
        const blockTo = endLine.to;
        codeBlockRanges.push({ from: blockFrom, to: blockTo });

        const raw = doc.sliceString(blockFrom, blockTo);
        const { lang, code, closed } = parseFencedCode(raw);
        const editing =
          !closed || isBlockActivelyEdited(state, blockFrom, blockTo);

        if (!editing) {
          const firstBodyPos =
            startLine.number < endLine.number
              ? doc.line(startLine.number + 1).from
              : blockFrom;

          if (
            lang === "math" ||
            lang === "katex" ||
            (lang === "latex" && canRenderLatexAsMath(code))
          ) {
            tryReplaceBlock(
              blockFrom,
              blockTo,
              Decoration.replace({
                widget: new MathWidget(
                  code,
                  true,
                  blockFrom,
                  blockTo,
                  firstBodyPos,
                  readOnly,
                ),
                block: true,
              }),
            );
          } else if (lang === "mermaid") {
            tryReplaceBlock(
              blockFrom,
              blockTo,
              Decoration.replace({
                widget: new DiagramBlockWidget(
                  "mermaid",
                  code,
                  blockFrom,
                  blockTo,
                  firstBodyPos,
                  readOnly,
                ),
                block: true,
              }),
            );
          } else if (lang === "flow" || lang === "flowchart") {
            tryReplaceBlock(
              blockFrom,
              blockTo,
              Decoration.replace({
                widget: new DiagramBlockWidget(
                  "flow",
                  code,
                  blockFrom,
                  blockTo,
                  firstBodyPos,
                  readOnly,
                ),
                block: true,
              }),
            );
          } else if (lang === "seq" || lang === "sequence") {
            tryReplaceBlock(
              blockFrom,
              blockTo,
              Decoration.replace({
                widget: new DiagramBlockWidget(
                  "seq",
                  code,
                  blockFrom,
                  blockTo,
                  firstBodyPos,
                  readOnly,
                ),
                block: true,
              }),
            );
          } else {
            tryReplaceBlock(
              blockFrom,
              blockTo,
              Decoration.replace({
                widget: new CodeBlockWidget(
                  code,
                  lang,
                  blockFrom,
                  blockTo,
                  firstBodyPos,
                  readOnly,
                ),
                block: true,
              }),
            );
          }
        } else {
          for (let ln = startLine.number; ln <= endLine.number; ln += 1) {
            const line = doc.line(ln);
            const isFirst = ln === startLine.number;
            const isLast = ln === endLine.number;
            const classes = ["cm-md-codeblock-line"];
            if (isFirst || isLast) {
              classes.push("cm-md-codeblock-fence");
            }
            if (isFirst) {
              classes.push("cm-md-raw-first");
            }
            if (isLast) {
              classes.push("cm-md-raw-last");
            }
            ranges.push(
              Decoration.line({ class: classes.join(" ") }).range(line.from),
            );
          }
        }
        return false;
      }

      if (node.name === "CodeBlock") {
        const startLine = doc.lineAt(node.from);
        const endLine = doc.lineAt(node.to);
        const blockFrom = startLine.from;
        const blockTo = endLine.to;
        codeBlockRanges.push({ from: blockFrom, to: blockTo });

        if (!isBlockActivelyEdited(state, blockFrom, blockTo)) {
          const raw = doc.sliceString(blockFrom, blockTo);
          const { lang, code } = dedentIndentedCode(raw);
          tryReplaceBlock(
            blockFrom,
            blockTo,
            Decoration.replace({
              widget: new CodeBlockWidget(
                code,
                lang,
                blockFrom,
                blockTo,
                blockFrom,
                readOnly,
              ),
              block: true,
            }),
          );
        } else {
          for (let ln = startLine.number; ln <= endLine.number; ln += 1) {
            const classes = ["cm-md-codeblock-line"];
            if (ln === startLine.number) {
              classes.push("cm-md-raw-first");
            }
            if (ln === endLine.number) {
              classes.push("cm-md-raw-last");
            }
            ranges.push(
              Decoration.line({ class: classes.join(" ") }).range(
                doc.line(ln).from,
              ),
            );
          }
        }
        return false;
      }

      if (node.name === "Table") {
        const startLine = doc.lineAt(node.from);
        const endLine = doc.lineAt(node.to);
        const blockFrom = startLine.from;
        const blockTo = endLine.to;

        if (!isBlockActivelyEdited(state, blockFrom, blockTo)) {
          const raw = doc.sliceString(blockFrom, blockTo);
          tryReplaceBlock(
            blockFrom,
            blockTo,
            Decoration.replace({
              widget: new TableBlockWidget(raw, blockFrom, blockTo, readOnly),
              block: true,
            }),
          );
        } else {
          for (let ln = startLine.number; ln <= endLine.number; ln += 1) {
            const line = doc.line(ln);
            const classes = ["cm-md-table-line"];
            if (ln === startLine.number) {
              classes.push("cm-md-raw-first");
            }
            if (ln === endLine.number) {
              classes.push("cm-md-raw-last");
            }
            ranges.push(
              Decoration.line({ class: classes.join(" ") }).range(line.from),
            );
          }
        }
        return false;
      }

      // Setext / Underline Headings (`===` -> H1, `---` -> H2): stay rendered on click
      if (node.name === "SetextHeading1" || node.name === "SetextHeading2") {
        const level = node.name === "SetextHeading1" ? "1" : "2";
        const startLine = doc.lineAt(node.from);
        const endLine = doc.lineAt(node.to);

        for (let ln = startLine.number; ln < endLine.number; ln += 1) {
          ranges.push(
            Decoration.line({
              class: `cm-md-heading cm-md-h${level}`,
            }).range(doc.line(ln).from),
          );
        }

        if (endLine.number > startLine.number) {
          tryReplaceBlock(endLine.from - 1, endLine.to, Decoration.replace({}));
        }
        return undefined;
      }

      return undefined;
    },
  });

  // Pass 1b: Multi-line `$$\n...\n$$` display math blocks outside fenced/indented code
  for (let i = 0; i < doubleDollarLines.length; i += 1) {
    const ln = doubleDollarLines[i];
    const startLine = doc.line(ln);
    if (
      insideRanges(startLine.from, startLine.to, codeBlockRanges) ||
      insideRanges(startLine.from, startLine.to, replacedBlocks)
    ) {
      continue;
    }
    let closeIdx = -1;
    for (let j = i + 1; j < doubleDollarLines.length; j += 1) {
      const candidate = doc.line(doubleDollarLines[j]);
      if (insideRanges(candidate.from, candidate.to, codeBlockRanges)) {
        continue;
      }
      closeIdx = j;
      break;
    }
    if (closeIdx === -1) {
      continue;
    }
    const closeLn = doubleDollarLines[closeIdx];
    const endLine = doc.line(closeLn);
    const blockFrom = startLine.from;
    const blockTo = endLine.to;
    codeBlockRanges.push({ from: blockFrom, to: blockTo });

    if (!isBlockActivelyEdited(state, blockFrom, blockTo)) {
      const bodyLines: string[] = [];
      for (let b = ln + 1; b < closeLn; b += 1) {
        bodyLines.push(doc.line(b).text);
      }
      const texBody = bodyLines.join("\n").trim();
      if (texBody) {
        const firstBodyPos =
          ln + 1 < closeLn ? doc.line(ln + 1).from : blockFrom;
        tryReplaceBlock(
          blockFrom,
          blockTo,
          Decoration.replace({
            widget: new MathWidget(
              texBody,
              true,
              blockFrom,
              blockTo,
              firstBodyPos,
              readOnly,
            ),
            block: true,
          }),
        );
      }
    } else {
      for (let b = ln; b <= closeLn; b += 1) {
        const l = doc.line(b);
        const isFirst = b === ln;
        const isLast = b === closeLn;
        const classes = ["cm-md-codeblock-line"];
        if (isFirst || isLast) {
          classes.push("cm-md-codeblock-fence");
        }
        if (isFirst) {
          classes.push("cm-md-raw-first");
        }
        if (isLast) {
          classes.push("cm-md-raw-last");
        }
        ranges.push(
          Decoration.line({ class: classes.join(" ") }).range(l.from),
        );
      }
    }
    i = closeIdx;
  }

  // Pass 2: Tree-driven headings, horizontal rules, emphasis, inline code, escapes, links, images
  // Markers remain hidden on click so rendered text never flashes raw syntax while reading or selecting.
  const figureCaptionLineNumbers = new Set<number>();
  tree.iterate({
    enter(node) {
      if (
        insideRanges(node.from, node.to, replacedBlocks) ||
        insideRanges(node.from, node.to, codeBlockRanges) ||
        isInlineEditing(node.from, node.to)
      ) {
        return false;
      }

      // ATX Headings H1 - H6
      const headingMatch = /^ATXHeading([1-6])$/.exec(node.name);
      if (headingMatch) {
        const level = headingMatch[1];
        const line = doc.lineAt(node.from);
        const marks = node.node.getChildren("HeaderMark");
        const openMark = marks[0];
        const closeMark = marks.length > 1 ? marks[marks.length - 1] : null;

        // Keep bare `#`, `##`, `###`, or `## ` (without heading text yet) visible
        // as typed text instead of immediately hiding `#` into an empty heading.
        if (openMark) {
          const contentEnd = closeMark ? closeMark.from : line.to;
          const headingBody = doc.sliceString(openMark.to, contentEnd);
          if (!/^\s+\S/.test(headingBody)) {
            return false;
          }
        }

        ranges.push(
          Decoration.line({
            class: `cm-md-heading cm-md-h${level}`,
          }).range(line.from),
        );

        if (openMark) {
          let hideEnd = openMark.to;
          if (doc.sliceString(hideEnd, hideEnd + 1) === " ") {
            hideEnd += 1;
          }
          tryReplaceInline(openMark.from, hideEnd, Decoration.replace({}));
        }
        if (closeMark) {
          let hideStart = closeMark.from;
          if (doc.sliceString(hideStart - 1, hideStart) === " ") {
            hideStart -= 1;
          }
          tryReplaceInline(hideStart, closeMark.to, Decoration.replace({}));
        }
        return undefined;
      }

      // Horizontal rules (`---`, `----`, `***`, `___`)
      // Do not replace `****` while cursor sits inside it (e.g. Mod-b empty bold wrapper)
      if (node.name === "HorizontalRule") {
        const line = doc.lineAt(node.from);
        if (
          line.text === "****" &&
          selectionOverlaps(state, line.from + 1, line.to - 1)
        ) {
          return false;
        }
        tryReplaceInline(
          line.from,
          line.to,
          Decoration.replace({
            widget: new HorizontalRuleWidget(),
          }),
        );
        return false;
      }

      // Backslash escapes (`\*literal\*`)
      if (node.name === "Escape") {
        tryReplaceInline(node.from, node.from + 1, Decoration.replace({}));
        return false;
      }

      // Bold, Italic, Strikethrough, InlineCode
      if (
        node.name === "StrongEmphasis" ||
        node.name === "Emphasis" ||
        node.name === "Strikethrough" ||
        node.name === "InlineCode"
      ) {
        if (node.name === "InlineCode") {
          inlineCodeRanges.push({ from: node.from, to: node.to });
        }

        const markName =
          node.name === "Strikethrough"
            ? "StrikethroughMark"
            : node.name === "InlineCode"
              ? "CodeMark"
              : "EmphasisMark";
        const contentClass =
          node.name === "StrongEmphasis"
            ? "cm-md-strong"
            : node.name === "Emphasis"
              ? "cm-md-em"
              : node.name === "Strikethrough"
                ? "cm-md-strike"
                : "cm-md-inline-code";

        const marks = node.node.getChildren(markName);
        if (marks.length >= 2) {
          const open = marks[0];
          const close = marks[marks.length - 1];

          if (open.to < close.from) {
            ranges.push(
              Decoration.mark({ class: contentClass }).range(
                open.to,
                close.from,
              ),
            );
          }

          tryReplaceInline(open.from, open.to, Decoration.replace({}));
          tryReplaceInline(close.from, close.to, Decoration.replace({}));
        }
        return node.name === "InlineCode" ? false : undefined;
      }

      // Autolinks `<https://github.com>`
      if (node.name === "Autolink") {
        linkRanges.push({ from: node.from, to: node.to });
        const raw = doc.sliceString(node.from, node.to);
        const innerUrl = raw.slice(1, -1).trim();
        if (innerUrl.length > 0 && isSafeExternalUrl(innerUrl)) {
          tryReplaceInline(node.from, node.from + 1, Decoration.replace({}));
          ranges.push(
            Decoration.mark({
              class: "cm-md-link",
              attributes: {
                "data-href": innerUrl,
                title: `Cmd/Ctrl+Click to open: ${innerUrl}`,
              },
            }).range(node.from + 1, node.to - 1),
          );
          tryReplaceInline(node.to - 1, node.to, Decoration.replace({}));
          return false;
        }
        return undefined;
      }

      // Links: linked image, inline link, or reference link
      if (node.name === "Link") {
        linkRanges.push({ from: node.from, to: node.to });
        const raw = doc.sliceString(node.from, node.to);

        const linkedImg = parseLinkedImage(raw);
        if (linkedImg && SAFE_IMG_SRC_REGEX.test(linkedImg.imgUrl.trim())) {
          if (
            tryReplaceInline(
              node.from,
              node.to,
              Decoration.replace({
                widget: new ImageWidget(
                  linkedImg.imgUrl.trim(),
                  linkedImg.alt,
                  linkedImg.linkUrl.trim(),
                  linkedImg.title,
                ),
              }),
            )
          ) {
            return false;
          }
        }

        const inlineLink = parseInlineLink(raw);
        if (inlineLink && inlineLink.label.length > 0) {
          const labelStart = node.from + 1;
          const labelEnd = labelStart + inlineLink.label.length;
          const isDeepLink = isSafeZoteroDeepLink(inlineLink.url);
          const isPdf = isSafeZoteroPdfUri(inlineLink.url);
          const isExt = isSafeExternalUrl(inlineLink.url);
          const isAnchor = inlineLink.url.startsWith("#");
          const tooltip =
            inlineLink.title ||
            (isPdf
              ? "Click to open in Zotero PDF Reader"
              : isDeepLink
                ? "Click to select item in Zotero"
                : isAnchor
                  ? inlineLink.url === "#"
                    ? "Click to jump to top"
                    : `Click to jump to ${inlineLink.url}`
                  : isExt
                    ? `Cmd/Ctrl+Click to open: ${inlineLink.url}`
                    : inlineLink.url || "Link");
          const linkColor =
            isPdf && preserveHighlightColor
              ? extractHighlightColorFromPdfUri(inlineLink.url)
              : null;
          const linkClass = isDeepLink
            ? linkColor
              ? "cm-md-link cm-md-pdf-link cm-md-pdf-link-colored"
              : "cm-md-link cm-md-pdf-link"
            : isAnchor
              ? "cm-md-link cm-md-anchor-link"
              : "cm-md-link";

          if (
            !overlapsAny(node.from, labelStart, replacedInlineSpans) &&
            !overlapsAny(labelEnd, node.to, replacedInlineSpans)
          ) {
            tryReplaceInline(node.from, labelStart, Decoration.replace({}));
            const linkAttrs: Record<string, string> = {
              "data-href":
                isDeepLink || isExt || isAnchor ? inlineLink.url : "",
              title: tooltip,
            };
            if (linkColor) {
              linkAttrs["data-hl-color"] = linkColor;
              linkAttrs.style = `--prism-hl-color: ${linkColor};`;
            }
            ranges.push(
              Decoration.mark({
                class: linkClass,
                attributes: linkAttrs,
              }).range(labelStart, labelEnd),
            );
            tryReplaceInline(labelEnd, node.to, Decoration.replace({}));
            return undefined;
          }
        }

        const refLink = parseReferenceLink(raw);
        if (refLink) {
          const def = refLinks.get(refLink.refKey);
          if (def) {
            const labelStart = node.from + 1;
            const labelEnd = labelStart + refLink.label.length;
            const isDeepLink = isSafeZoteroDeepLink(def.url);
            const isPdf = isSafeZoteroPdfUri(def.url);
            const isExt = isSafeExternalUrl(def.url);
            const isAnchor = def.url.startsWith("#");
            const linkColor =
              isPdf && preserveHighlightColor
                ? extractHighlightColorFromPdfUri(def.url)
                : null;
            const linkClass = isDeepLink
              ? linkColor
                ? "cm-md-link cm-md-pdf-link cm-md-pdf-link-colored"
                : "cm-md-link cm-md-pdf-link"
              : isAnchor
                ? "cm-md-link cm-md-anchor-link"
                : "cm-md-link";
            if (
              !overlapsAny(node.from, labelStart, replacedInlineSpans) &&
              !overlapsAny(labelEnd, node.to, replacedInlineSpans)
            ) {
              tryReplaceInline(node.from, labelStart, Decoration.replace({}));
              const refLinkAttrs: Record<string, string> = {
                "data-href": isDeepLink || isExt || isAnchor ? def.url : "",
                title:
                  def.title ||
                  (isPdf
                    ? "Click to open in Zotero PDF Reader"
                    : isDeepLink
                      ? "Click to select item in Zotero"
                      : isAnchor
                        ? `Click to jump to ${def.url}`
                        : `Cmd/Ctrl+Click to open: ${def.url}`),
              };
              if (linkColor) {
                refLinkAttrs["data-hl-color"] = linkColor;
                refLinkAttrs.style = `--prism-hl-color: ${linkColor};`;
              }
              ranges.push(
                Decoration.mark({
                  class: linkClass,
                  attributes: refLinkAttrs,
                }).range(labelStart, labelEnd),
              );
              tryReplaceInline(labelEnd, node.to, Decoration.replace({}));
              return undefined;
            }
          }
        }
        return undefined;
      }

      // Standalone Inline Images `![alt](url)`
      if (node.name === "Image") {
        const raw = doc.sliceString(node.from, node.to);
        const parsed = parseImage(raw);
        if (parsed && SAFE_IMG_SRC_REGEX.test(parsed.url.trim())) {
          let figurePdf: FigurePdfInfo | undefined;
          const imgLine = doc.lineAt(node.from);
          if (imgLine.text.trim() === raw.trim()) {
            const nextNo = imgLine.number + 1;
            if (nextNo <= doc.lines) {
              const directCaption = parseStandalonePdfCaptionLine(
                doc.line(nextNo).text,
              );
              if (directCaption) {
                figurePdf = {
                  href: directCaption.href,
                  pageLabel: directCaption.pageLabel,
                };
                figureCaptionLineNumbers.add(nextNo);
              } else if (
                !doc.line(nextNo).text.trim() &&
                nextNo + 1 <= doc.lines
              ) {
                const spacedCaption = parseStandalonePdfCaptionLine(
                  doc.line(nextNo + 1).text,
                );
                if (spacedCaption) {
                  figurePdf = {
                    href: spacedCaption.href,
                    pageLabel: spacedCaption.pageLabel,
                  };
                  figureCaptionLineNumbers.add(nextNo + 1);
                }
              }
            }
          }
          if (
            tryReplaceInline(
              node.from,
              node.to,
              Decoration.replace({
                widget: new ImageWidget(
                  parsed.url.trim(),
                  parsed.alt,
                  undefined,
                  parsed.title,
                  figurePdf,
                ),
              }),
            )
          ) {
            return false;
          }
        }
        return undefined;
      }

      return undefined;
    },
  });

  let cachedBqEndLine = -1;
  let cachedBqPdfInfo: {
    href: string | null;
    highlightColor: string | null;
  } = { href: null, highlightColor: null };

  const resolveBlockquotePdfInfo = (
    startLineNo: number,
  ): { href: string | null; highlightColor: string | null } => {
    if (startLineNo <= cachedBqEndLine) {
      return cachedBqPdfInfo;
    }
    let end = startLineNo;
    const firstText = doc.line(startLineNo).text;
    let foundHref = extractFirstPdfDeepLinkFromText(firstText);
    let foundColor = extractHighlightColorFromText(firstText);
    while (end < doc.lines) {
      const nextText = doc.line(end + 1).text;
      if (!BLOCKQUOTE_PREFIX_REGEX.test(nextText)) {
        break;
      }
      end += 1;
      if (!foundHref) {
        foundHref = extractFirstPdfDeepLinkFromText(nextText);
      }
      if (!foundColor) {
        foundColor = extractHighlightColorFromText(nextText);
      }
    }
    cachedBqEndLine = end;
    cachedBqPdfInfo = { href: foundHref, highlightColor: foundColor };
    return cachedBqPdfInfo;
  };

  // Pass 3: Line-level TOC, display math, blockquotes, lists, ref defs, footnotes,
  // inline math, safe HTML tags, HTML entities, emoji shortcodes, and @mentions
  // Guarded by fast character-presence checks to stay well under 16 ms on 5,000+ word notes.
  for (let ln = 1; ln <= doc.lines; ln += 1) {
    const line = doc.line(ln);
    if (
      insideRanges(line.from, line.to, replacedBlocks) ||
      insideRanges(line.from, line.to, codeBlockRanges)
    ) {
      continue;
    }

    if (isInlineEditing(line.from, line.to)) {
      ranges.push(
        Decoration.line({ class: "cm-md-inline-editing" }).range(line.from),
      );
      continue;
    }

    const text = line.text;
    if (!text) {
      continue;
    }

    if (figureCaptionLineNumbers.has(ln)) {
      ranges.push(
        Decoration.line({ class: "cm-md-figure-caption" }).range(line.from),
      );
    }

    // [TOC] and [TOCM]
    if (text.includes("[TOC") && TOC_LINE_REGEX.test(text)) {
      if (!isBlockActivelyEdited(state, line.from, line.to)) {
        tryReplaceBlock(
          line.from,
          line.to,
          Decoration.replace({
            widget: new TocBlockWidget(
              getHeadings(),
              line.from,
              line.to,
              readOnly,
            ),
            block: true,
          }),
        );
      } else {
        ranges.push(
          Decoration.line({ class: "cm-md-syntax" }).range(line.from),
        );
      }
      continue;
    }

    // Standalone display math line `$$E=mc^2$$`
    if (text.includes("$$")) {
      const displayMathMatch = STANDALONE_DISPLAY_MATH_REGEX.exec(text);
      if (displayMathMatch) {
        if (!isBlockActivelyEdited(state, line.from, line.to)) {
          tryReplaceBlock(
            line.from,
            line.to,
            Decoration.replace({
              widget: new MathWidget(
                displayMathMatch[1],
                true,
                line.from,
                line.to,
                line.from,
                readOnly,
              ),
              block: true,
            }),
          );
        } else {
          ranges.push(
            Decoration.line({ class: "cm-md-codeblock-line" }).range(line.from),
          );
        }
        continue;
      }
    }

    // Reference link definition line `[anchor-id]: http://...`
    if (text.includes("]:")) {
      const refDefMatch = REF_LINK_DEF_REGEX.exec(text);
      if (refDefMatch && !refDefMatch[1].startsWith("^")) {
        ranges.push(
          Decoration.line({ class: "cm-md-ref-def" }).range(line.from),
        );
        continue;
      }
    }

    // Blockquotes (including nested `>> `): keep `> ` hidden on click.
    // Blockquotes referencing a Zotero PDF annotation become interactive callouts (REQ-21 AC2)
    // and reflect preserved Zotero highlight colors when enabled (REQ-23 AC2).
    if (text.includes(">")) {
      const bqMatch = BLOCKQUOTE_PREFIX_REGEX.exec(text);
      if (bqMatch) {
        const depth = Math.min(3, (bqMatch[1].match(/>/g) ?? []).length);
        const { href: pdfHref, highlightColor } = resolveBlockquotePdfInfo(ln);
        const appliedColor = preserveHighlightColor ? highlightColor : null;
        const bqClasses = [`cm-md-blockquote`, `cm-md-blockquote-${depth}`];
        if (pdfHref) {
          bqClasses.push("cm-md-annotation-callout");
        }
        if (appliedColor) {
          bqClasses.push("cm-md-annotation-colored");
        }
        let bqAttrs: Record<string, string> | undefined;
        if (pdfHref || appliedColor) {
          bqAttrs = {};
          if (pdfHref) {
            bqAttrs["data-pdf-href"] = pdfHref;
            bqAttrs.title = "Click to jump to annotation in Zotero PDF Reader";
          }
          if (appliedColor) {
            bqAttrs["data-hl-color"] = appliedColor;
            bqAttrs.style = `--prism-hl-color: ${appliedColor};`;
          }
        }
        ranges.push(
          Decoration.line({
            class: bqClasses.join(" "),
            attributes: bqAttrs,
          }).range(line.from),
        );
        tryReplaceInline(
          line.from,
          line.from + bqMatch[1].length,
          Decoration.replace({}),
        );
      }
    }

    // GFM Task list items (`- [ ] `, `- [x] `, `* [ ] `, `1. [ ] `)
    const taskMatch = text.includes("[")
      ? TASK_LINE_FULL_REGEX.exec(text)
      : null;
    if (taskMatch) {
      const leading = taskMatch[1];
      const markerFull = taskMatch[2];
      const checked = taskMatch[3] === "x" || taskMatch[3] === "X";
      const markerStart = line.from + leading.length;
      const markerEnd = markerStart + markerFull.length;
      const textStart = markerEnd + taskMatch[4].length;

      ranges.push(
        Decoration.line({
          class: checked
            ? "cm-md-task-line cm-md-task-line-checked"
            : "cm-md-task-line",
        }).range(line.from),
      );

      tryReplaceInline(
        markerStart,
        markerEnd,
        Decoration.replace({
          widget: new TaskCheckboxWidget(checked, ln - 1, readOnly),
        }),
      );

      if (checked && textStart < line.to) {
        ranges.push(
          Decoration.mark({ class: "cm-md-task-done" }).range(
            textStart,
            line.to,
          ),
        );
      }
    } else {
      // Unordered bullets (`- `, `* `, `+ `)
      const bulletMatch = BULLET_LINE_REGEX.exec(text);
      if (bulletMatch) {
        const prefixLen = bulletMatch[1].length + bulletMatch[2].length;
        const markerStart = line.from + prefixLen;
        const markerEnd = markerStart + bulletMatch[3].length;
        const depth = Math.floor(bulletMatch[2].length / 2);

        tryReplaceInline(
          markerStart,
          markerEnd,
          Decoration.replace({
            widget: new BulletWidget(depth),
          }),
        );
      } else {
        // Ordered lists (`1. `, `2) `)
        const ordMatch = ORDERED_LINE_REGEX.exec(text);
        if (ordMatch) {
          const prefixLen = ordMatch[1].length + ordMatch[2].length;
          const markerStart = line.from + prefixLen;
          const markerEnd = markerStart + ordMatch[3].length;
          ranges.push(
            Decoration.mark({ class: "cm-md-list-num" }).range(
              markerStart,
              markerEnd,
            ),
          );
        }
      }
    }

    // Footnote definitions (`[^1]: ...`) vs inline footnote references (`[^1]`)
    if (text.includes("[^")) {
      const fnDefMatch = FOOTNOTE_DEF_REGEX.exec(text);
      if (fnDefMatch) {
        const defStart = line.from;
        const defEnd = line.from + fnDefMatch[1].length;
        const label = fnDefMatch[2];
        ranges.push(
          Decoration.line({ class: "cm-md-footnote-def" }).range(line.from),
        );
        tryReplaceInline(
          defStart,
          defEnd,
          Decoration.replace({
            widget: new FootnoteDefBadgeWidget(label),
          }),
        );
      } else {
        FOOTNOTE_REF_REGEX.lastIndex = 0;
        let fnMatch: RegExpExecArray | null;
        while ((fnMatch = FOOTNOTE_REF_REGEX.exec(text)) !== null) {
          const refStart = line.from + fnMatch.index;
          const refEnd = refStart + fnMatch[0].length;
          const label = fnMatch[1];
          if (!overlapsAny(refStart, refEnd, inlineCodeRanges)) {
            tryReplaceInline(
              refStart,
              refEnd,
              Decoration.replace({
                widget: new FootnoteRefWidget(label, refStart),
              }),
            );
          }
        }
      }
    }

    // Inline math: editor.md `$$...$$` inline AND standard `$...$` inline
    if (text.includes("$")) {
      for (const mathRegex of [
        INLINE_DOUBLE_MATH_REGEX,
        INLINE_SINGLE_MATH_REGEX,
      ]) {
        mathRegex.lastIndex = 0;
        let mathMatch: RegExpExecArray | null;
        while ((mathMatch = mathRegex.exec(text)) !== null) {
          const mStart = line.from + mathMatch.index;
          const mEnd = mStart + mathMatch[0].length;
          if (!overlapsAny(mStart, mEnd, inlineCodeRanges)) {
            tryReplaceInline(
              mStart,
              mEnd,
              Decoration.replace({
                widget: new MathWidget(
                  mathMatch[1],
                  false,
                  mStart,
                  mEnd,
                  mStart,
                  readOnly,
                ),
              }),
            );
          }
        }
      }
    }

    // Safe inline HTML pairs & `<br />` outside code
    if (text.includes("<")) {
      SAFE_INLINE_HTML_PAIR_REGEX.lastIndex = 0;
      let htmlMatch: RegExpExecArray | null;
      while ((htmlMatch = SAFE_INLINE_HTML_PAIR_REGEX.exec(text)) !== null) {
        const fullStart = line.from + htmlMatch.index;
        const fullEnd = fullStart + htmlMatch[0].length;
        if (overlapsAny(fullStart, fullEnd, inlineCodeRanges)) {
          continue;
        }
        const tag = htmlMatch[1].toLowerCase();
        const titleAttr = htmlMatch[2] ?? htmlMatch[3];
        const openEnd = fullStart + htmlMatch[0].indexOf(">") + 1;
        const closeStart = fullEnd - (tag.length + 3);
        if (
          openEnd < closeStart &&
          !overlapsAny(fullStart, openEnd, replacedInlineSpans) &&
          !overlapsAny(closeStart, fullEnd, replacedInlineSpans)
        ) {
          const cls =
            tag === "s" || tag === "del"
              ? "cm-md-strike"
              : tag === "sub"
                ? "cm-md-sub"
                : tag === "sup"
                  ? "cm-md-sup"
                  : tag === "abbr"
                    ? "cm-md-abbr"
                    : tag === "kbd"
                      ? "cm-md-kbd"
                      : tag === "u" || tag === "ins"
                        ? "cm-md-underline"
                        : tag === "b" || tag === "strong"
                          ? "cm-md-strong"
                          : tag === "i" ||
                              tag === "em" ||
                              tag === "cite" ||
                              tag === "var"
                            ? "cm-md-em"
                            : tag === "code" || tag === "samp"
                              ? "cm-md-inline-code"
                              : tag === "small"
                                ? "cm-md-small"
                                : tag === "q"
                                  ? "cm-md-quote-inline"
                                  : tag === "time"
                                    ? "cm-md-time"
                                    : "cm-md-mark";
          tryReplaceInline(fullStart, openEnd, Decoration.replace({}));
          ranges.push(
            Decoration.mark({
              class: cls,
              attributes: titleAttr ? { title: titleAttr } : undefined,
            }).range(openEnd, closeStart),
          );
          tryReplaceInline(closeStart, fullEnd, Decoration.replace({}));
        }
      }

      INLINE_BR_REGEX.lastIndex = 0;
      let brMatch: RegExpExecArray | null;
      while ((brMatch = INLINE_BR_REGEX.exec(text)) !== null) {
        const bStart = line.from + brMatch.index;
        const bEnd = bStart + brMatch[0].length;
        if (!overlapsAny(bStart, bEnd, inlineCodeRanges)) {
          tryReplaceInline(
            bStart,
            bEnd,
            Decoration.replace({
              widget: new LineBreakWidget(),
            }),
          );
        }
      }

      // Rich inline HTML (`<a href>`, `<img width>`, `<span style>`, `<font>`, `<ruby>`, `<progress>`, `<meter>`, `<!-- comment -->`)
      const richInlineMatches = findInlineHtmlMatches(text);
      for (const rm of richInlineMatches) {
        const rStart = line.from + rm.from;
        const rEnd = line.from + rm.to;
        if (
          overlapsAny(rStart, rEnd, inlineCodeRanges) ||
          overlapsAny(rStart, rEnd, replacedInlineSpans)
        ) {
          continue;
        }
        if (rm.kind === "comment") {
          tryReplaceInline(rStart, rEnd, Decoration.replace({}));
          continue;
        }
        const safeInline = sanitizeHtml(rm.raw).trim();
        if (safeInline) {
          tryReplaceInline(
            rStart,
            rEnd,
            Decoration.replace({
              widget: new InlineHtmlWidget(safeInline),
            }),
          );
        }
      }
    }

    // HTML Entities (`&copy;`, `&euro;`, `&sup2;`, `&frac34;`, etc.)
    if (text.includes("&")) {
      HTML_ENTITY_REGEX.lastIndex = 0;
      let entMatch: RegExpExecArray | null;
      while ((entMatch = HTML_ENTITY_REGEX.exec(text)) !== null) {
        const eStart = line.from + entMatch.index;
        const eEnd = eStart + entMatch[0].length;
        if (
          overlapsAny(eStart, eEnd, inlineCodeRanges) ||
          overlapsAny(eStart, eEnd, linkRanges)
        ) {
          continue;
        }
        const decoded = decodeHtmlEntity(entMatch[0]);
        if (decoded) {
          tryReplaceInline(
            eStart,
            eEnd,
            Decoration.replace({
              widget: new InlineTextWidget(decoded, "prism-live-entity"),
            }),
          );
        }
      }
    }

    // Emoji, FontAwesome `:fa-*:` & `:editormd-logo:` shortcodes
    if (text.includes(":")) {
      EMOJI_SHORTCODE_REGEX.lastIndex = 0;
      let emojiMatch: RegExpExecArray | null;
      while ((emojiMatch = EMOJI_SHORTCODE_REGEX.exec(text)) !== null) {
        const sStart = line.from + emojiMatch.index;
        const sEnd = sStart + emojiMatch[0].length;
        if (
          overlapsAny(sStart, sEnd, inlineCodeRanges) ||
          overlapsAny(sStart, sEnd, linkRanges)
        ) {
          continue;
        }
        const resolved = resolveShortcode(emojiMatch[1]);
        if (resolved) {
          tryReplaceInline(
            sStart,
            sEnd,
            Decoration.replace({
              widget: new ShortcodeWidget(resolved),
            }),
          );
        }
      }
    }

    // GFM `@mentions` (`@pandao`)
    if (text.includes("@")) {
      GFM_MENTION_REGEX.lastIndex = 0;
      let mentionMatch: RegExpExecArray | null;
      while ((mentionMatch = GFM_MENTION_REGEX.exec(text)) !== null) {
        const prefixLen = mentionMatch[1].length;
        const handle = mentionMatch[2];
        const mStart = line.from + mentionMatch.index + prefixLen;
        const mEnd = mStart + handle.length;
        if (
          overlapsAny(mStart, mEnd, inlineCodeRanges) ||
          overlapsAny(mStart, mEnd, linkRanges) ||
          overlapsAny(mStart, mEnd, replacedInlineSpans)
        ) {
          continue;
        }
        const profileUrl = `https://github.com/${encodeURIComponent(handle.slice(1))}`;
        ranges.push(
          Decoration.mark({
            class: "cm-md-link cm-md-mention",
            attributes: {
              "data-href": profileUrl,
              title: `Cmd/Ctrl+Click to open ${profileUrl}`,
            },
          }).range(mStart, mEnd),
        );
      }
    }

    // Bare GFM autolink URLs (`https://pandao.github.io/editor.md`)
    if (text.includes("http://") || text.includes("https://")) {
      BARE_URL_REGEX.lastIndex = 0;
      let urlMatch: RegExpExecArray | null;
      while ((urlMatch = BARE_URL_REGEX.exec(text)) !== null) {
        const prefixLen = urlMatch[1].length;
        const rawUrl = urlMatch[2].replace(/[.,;:!?]+$/, "");
        if (!rawUrl || !isSafeExternalUrl(rawUrl)) {
          continue;
        }
        const uStart = line.from + urlMatch.index + prefixLen;
        const uEnd = uStart + rawUrl.length;
        if (
          overlapsAny(uStart, uEnd, inlineCodeRanges) ||
          overlapsAny(uStart, uEnd, linkRanges) ||
          overlapsAny(uStart, uEnd, replacedInlineSpans)
        ) {
          continue;
        }
        ranges.push(
          Decoration.mark({
            class: "cm-md-link cm-md-bare-url",
            attributes: {
              "data-href": rawUrl,
              title: `Cmd/Ctrl+Click to open: ${rawUrl}`,
            },
          }).range(uStart, uEnd),
        );
      }
    }
  }

  // Always leave an interactive empty blank line zone at the end of non-empty notes
  // so users clicking below the last block never accidentally edit the previous block.
  if (!readOnly && getTrailingBlankLineInsertion(doc) !== "") {
    ranges.push(
      Decoration.widget({
        widget: new TrailingBlankLineWidget(),
        side: 1,
        block: true,
      }).range(doc.length),
    );
  }

  return {
    decorations: Decoration.set(ranges, true),
    atomic: Decoration.set(atomicRanges, true),
  };
}

export const livePreviewField = StateField.define<LivePreviewData>({
  create(state) {
    return buildLiveDecorations(state);
  },
  update(data, tr) {
    const activeEdit = tr.state.field(activeEditBlockField, false);
    const prevEdit = tr.startState.field(activeEditBlockField, false);
    const editAnchorChanged = activeEdit !== prevEdit;
    if (
      tr.docChanged ||
      tr.reconfigured ||
      editAnchorChanged ||
      (tr.selection && activeEdit !== null) ||
      syntaxTree(tr.state) !== syntaxTree(tr.startState)
    ) {
      return buildLiveDecorations(tr.state);
    }
    return data;
  },
  provide(field) {
    return [
      EditorView.decorations.from(field, (v) => v.decorations),
      EditorView.atomicRanges.of((view) => view.state.field(field).atomic),
    ];
  },
});

/**
 * Converts a selected Markdown prose slice into clean visible rendered text
 * for clipboard copy when copying outside raw-source block editing.
 */
export function extractRenderedCopyText(markdownSlice: string): string {
  const safeHtml = renderMarkdownToSafeHtml(markdownSlice);
  const parsed = new DOMParser().parseFromString(safeHtml, "text/html");
  // Remove non-content UI controls like code-block Copy buttons
  parsed.body.querySelectorAll("button.prism-code-copy").forEach((el) => {
    el.remove();
  });

  const blockTags = new Set([
    "P",
    "DIV",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "LI",
    "TR",
    "BLOCKQUOTE",
    "PRE",
  ]);
  const chunks: string[] = [];

  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      chunks.push(node.textContent ?? "");
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return;
    }
    const el = node as Element;
    if (el.tagName === "BR") {
      chunks.push("\n");
      return;
    }
    if (el.tagName === "TD" || el.tagName === "TH") {
      el.childNodes.forEach(walk);
      chunks.push("\t");
      return;
    }
    const before = chunks.length;
    el.childNodes.forEach(walk);
    if (blockTags.has(el.tagName) && chunks.length > before) {
      const last = chunks[chunks.length - 1];
      if (!last.endsWith("\n")) {
        chunks.push("\n");
      }
    }
  };

  parsed.body.childNodes.forEach(walk);
  return chunks.join("").replace(/\t\n/g, "\n").replace(/\n+$/, "");
}

function navigateToAnchor(view: EditorView, href: string): boolean {
  const fragment = href.slice(1).trim();
  if (!fragment) {
    smoothScrollToPos(view, 0, {
      topOffset: 28,
      highlight: false,
      select: false,
    });
    return true;
  }
  const headings = extractHeadings(view.state.doc.toString());
  const heading = findHeadingByAnchor(headings, fragment);
  if (!heading) {
    return false;
  }
  const lineNum = Math.min(heading.line + 1, view.state.doc.lines);
  const line = view.state.doc.line(lineNum);
  smoothScrollToPos(view, line.from, {
    topOffset: 28,
    highlight: true,
    select: false,
  });
  return true;
}

const pointerDownOriginByView = new WeakMap<
  EditorView,
  { x: number; y: number }
>();

function pulseJumpFeedback(el: HTMLElement): void {
  el.classList.remove("is-jumping");
  void el.offsetWidth;
  el.classList.add("is-jumping");
  window.setTimeout(() => {
    el.classList.remove("is-jumping");
  }, 460);
}

export const livePreviewEventHandlers = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button === 0) {
      pointerDownOriginByView.set(view, {
        x: event.clientX,
        y: event.clientY,
      });
    }
    return false;
  },
  click(event, view) {
    const target = event.target as Element | null;
    const callbacks = view.state.facet(livePreviewCallbacksFacet);

    const linkEl = target?.closest<HTMLElement>(".cm-md-link[data-href]");
    if (linkEl) {
      const href = (linkEl.dataset.href ?? "").trim();
      if (!href) {
        return false;
      }

      if (href.startsWith("#")) {
        event.preventDefault();
        return navigateToAnchor(view, href);
      }

      if (isSafeZoteroDeepLink(href)) {
        event.preventDefault();
        pulseJumpFeedback(linkEl);
        callbacks.onDeepLinkClick(href);
        return true;
      }

      if ((event.metaKey || event.ctrlKey) && isSafeExternalUrl(href)) {
        event.preventDefault();
        callbacks.onExternalLinkClick(href);
        return true;
      }

      return false;
    }

    // REQ-21 AC2: Clicking anywhere on an interactive PDF annotation callout
    // triggers the jump handler without blocking text selection or editing.
    const calloutEl = target?.closest<HTMLElement>(
      ".cm-md-annotation-callout[data-pdf-href]",
    );
    if (
      calloutEl &&
      event.button === 0 &&
      event.detail <= 1 &&
      !event.shiftKey &&
      !event.altKey &&
      !target?.closest("a, button, input")
    ) {
      const origin = pointerDownOriginByView.get(view);
      const moved =
        origin !== undefined &&
        Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 5;
      const domSel = window.getSelection();
      const hasDomSelection =
        domSel !== null && !domSel.isCollapsed && domSel.toString().length > 0;
      const hasCmSelection = !view.state.selection.main.empty;

      if (!moved && !hasDomSelection && !hasCmSelection) {
        const pdfHref = (calloutEl.dataset.pdfHref ?? "").trim();
        if (isSafeZoteroDeepLink(pdfHref)) {
          pulseJumpFeedback(calloutEl);
          callbacks.onDeepLinkClick(pdfHref);
          return false;
        }
      }
    }

    return false;
  },
  copy(event, view) {
    // If the user is selecting text inside a rendered block widget (code, table,
    // math, diagram), let the browser copy the native DOM selection untouched.
    const target = event.target as Element | null;
    if (target?.closest(".prism-live-block")) {
      return false;
    }

    const sel = view.state.selection.main;
    if (sel.empty || !event.clipboardData) {
      return false;
    }

    // If copying inside an explicitly unfolded raw block, keep raw source copy
    const editBlock = view.state.field(activeEditBlockField, false);
    if (editBlock && sel.from <= editBlock.to && sel.to >= editBlock.from) {
      return false;
    }

    const rawSlice = view.state.doc.sliceString(sel.from, sel.to);
    const renderedText = extractRenderedCopyText(rawSlice);
    const safeHtml = renderMarkdownToSafeHtml(rawSlice);

    event.clipboardData.setData("text/plain", renderedText || rawSlice);
    event.clipboardData.setData("text/html", safeHtml);
    event.preventDefault();
    return true;
  },
});
