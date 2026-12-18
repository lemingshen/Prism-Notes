import { extractHighlightColorFromPdfUri } from "../shared/pdfAnnotations";
import { enhanceRenderedHtmlTree } from "./markdown/htmlBlocks";
import { slugifyHeading } from "./markdown/renderer";
import { renderMarkdownToSafeHtml } from "./markdown/sanitizer";

export interface SplitPreviewCallbacks {
  readOnly: boolean;
  onToggleTask: (lineIndex: number) => void;
  onCopyCode: (code: string) => Promise<boolean>;
  onDeepLinkClick: (uri: string) => void;
  onExternalLinkClick: (url: string) => void;
  resolveNoteImage?: (attachmentKey: string) => Promise<string | null>;
  onImageClick?: (info: { src: string; alt: string; title?: string }) => void;
  preserveHighlightColor?: boolean;
}

function scrollPreviewToTarget(
  scrollContainer: HTMLElement,
  target: HTMLElement,
): void {
  const containerRect = scrollContainer.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const nextTop = Math.max(
    0,
    scrollContainer.scrollTop + (targetRect.top - containerRect.top) - 20,
  );
  if (typeof scrollContainer.scrollTo === "function") {
    scrollContainer.scrollTo({ top: nextTop, behavior: "smooth" });
  } else {
    scrollContainer.scrollTop = nextTop;
  }

  target.classList.remove("prism-preview-jump-highlight");
  // Force reflow so repeating the same jump re-triggers the highlight
  void target.offsetWidth;
  target.classList.add("prism-preview-jump-highlight");
  window.setTimeout(() => {
    target.classList.remove("prism-preview-jump-highlight");
  }, 1150);
}

function findAnchorElement(
  previewBody: HTMLElement,
  rawHref: string,
): HTMLElement | null {
  const raw = rawHref.replace(/^#/, "").trim();
  if (!raw) {
    return null;
  }
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // Keep raw fragment
  }
  const slugged = slugifyHeading(decoded);
  const candidates = Array.from(
    previewBody.querySelectorAll<HTMLElement>("[id]"),
  );
  return (
    candidates.find((el) => el.id === decoded) ??
    candidates.find((el) => el.id.toLowerCase() === decoded.toLowerCase()) ??
    candidates.find((el) => el.id === slugged) ??
    null
  );
}

/**
 * Renders sanitized Markdown HTML into the Split-Pane preview container and
 * safely hydrates offline KaTeX math slots, offline Mermaid/Flow/Seq SVG
 * diagrams, sandboxed iframe embeds, interactive task checkboxes, code Copy
 * buttons, and links.
 */
export function renderSplitPreview(
  scrollContainer: HTMLElement,
  previewBody: HTMLElement,
  markdownText: string,
  callbacks: SplitPreviewCallbacks,
): void {
  const safeHtml = renderMarkdownToSafeHtml(markdownText);
  const parsed = new DOMParser().parseFromString(safeHtml, "text/html");
  previewBody.replaceChildren(...Array.from(parsed.body.childNodes));

  // Hydrate KaTeX math, Mermaid/Flow/Seq diagrams, iframe embed cards, HTML tables, and links
  enhanceRenderedHtmlTree(previewBody, {
    onExternalLinkClick: callbacks.onExternalLinkClick,
    onDeepLinkClick: callbacks.onDeepLinkClick,
    resolveNoteImage: callbacks.resolveNoteImage,
    onImageClick: callbacks.onImageClick,
    onAnchorClick: (href) => {
      if (href === "#") {
        scrollContainer.scrollTop = 0;
        return;
      }
      const targetEl = findAnchorElement(previewBody, href);
      if (targetEl) {
        scrollPreviewToTarget(scrollContainer, targetEl);
      }
    },
    requireModifierForExternalLinks: false,
  });

  // REQ-21 AC2 & REQ-23 AC2: Interactive annotation callout click + preserved highlight color in Split Preview
  const preserveColor = callbacks.preserveHighlightColor !== false;

  previewBody.querySelectorAll<HTMLElement>("blockquote").forEach((bq) => {
    const pdfLink = bq.querySelector<HTMLAnchorElement>(
      'a[href^="zotero://open-pdf/"]',
    );
    if (!pdfLink) {
      return;
    }
    const href = pdfLink.getAttribute("href")?.trim() ?? "";
    if (!href) {
      return;
    }
    bq.classList.add("prism-annotation-callout");
    bq.title = "Click to jump to annotation in Zotero PDF Reader";
    if (preserveColor) {
      const hlColor = extractHighlightColorFromPdfUri(href);
      if (hlColor) {
        bq.classList.add("prism-annotation-colored");
        bq.dataset.hlColor = hlColor;
        bq.style.setProperty("--prism-hl-color", hlColor);
      }
    }
    bq.addEventListener("click", (event) => {
      const target = event.target as Element | null;
      if (
        event.button !== 0 ||
        event.detail > 1 ||
        event.shiftKey ||
        event.altKey ||
        target?.closest("a, button, input")
      ) {
        return;
      }
      const domSel = window.getSelection();
      if (domSel && !domSel.isCollapsed && domSel.toString().length > 0) {
        return;
      }
      bq.classList.remove("is-jumping");
      void bq.offsetWidth;
      bq.classList.add("is-jumping");
      window.setTimeout(() => bq.classList.remove("is-jumping"), 460);
      callbacks.onDeepLinkClick(href);
    });
  });

  // REQ-23 AC2: Color-coded PDF citation pills/badges in Split Preview (blockquotes, bullets, figures)
  if (preserveColor) {
    previewBody
      .querySelectorAll<HTMLAnchorElement>('a[href^="zotero://open-pdf/"]')
      .forEach((link) => {
        const href = link.getAttribute("href")?.trim() ?? "";
        const hlColor = extractHighlightColorFromPdfUri(href);
        if (hlColor) {
          link.classList.add("prism-pdf-link-colored");
          link.dataset.hlColor = hlColor;
          link.style.setProperty("--prism-hl-color", hlColor);
        }
      });
  }

  // REQ-22 AC2 & AC3: Interactive pulse feedback & tooltip on Split Preview figure caption PDF links
  previewBody
    .querySelectorAll<HTMLAnchorElement>("a.prism-figure-caption-link")
    .forEach((link) => {
      if (!link.title) {
        link.title = "Click to jump to bounded area in Zotero PDF Reader";
      }
      link.addEventListener("click", () => {
        link.classList.remove("is-jumping");
        void link.offsetWidth;
        link.classList.add("is-jumping");
        window.setTimeout(() => link.classList.remove("is-jumping"), 460);
      });
    });

  // Wire interactive task-list checkboxes back to the live Markdown source
  previewBody
    .querySelectorAll<HTMLInputElement>("input.prism-task-checkbox")
    .forEach((checkbox) => {
      checkbox.disabled = callbacks.readOnly;
      const lineAttr = checkbox.getAttribute("data-task-line");
      const lineIdx = lineAttr !== null ? Number(lineAttr) : Number.NaN;
      checkbox.addEventListener("change", (event) => {
        if (callbacks.readOnly || !Number.isInteger(lineIdx)) {
          event.preventDefault();
          return;
        }
        callbacks.onToggleTask(lineIdx);
      });
    });

  // Wire fenced code block Copy buttons
  previewBody
    .querySelectorAll<HTMLButtonElement>(".prism-code-copy")
    .forEach((btn) => {
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        const codeText =
          btn.closest(".prism-code-block")?.querySelector("pre code")
            ?.textContent ?? "";
        void callbacks.onCopyCode(codeText).then((ok) => {
          if (!ok) {
            return;
          }
          btn.textContent = "Copied";
          btn.classList.add("is-copied");
          window.setTimeout(() => {
            if (btn.isConnected) {
              btn.textContent = "Copy";
              btn.classList.remove("is-copied");
            }
          }, 1600);
        });
      });
    });
}
