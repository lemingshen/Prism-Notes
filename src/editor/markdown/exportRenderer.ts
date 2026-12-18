import { extractHighlightColorFromPdfUri } from "../../shared/pdfAnnotations";
import { renderFlowchartSvg, renderSequenceSvg } from "./diagrams";
import { renderMathToElement } from "./math";
import { renderMermaidSvg } from "./mermaid";
import { decodeNoteHtml } from "./notePayload";
import {
  renderMarkdownToSafeHtml,
  sanitizeDiagramSvg,
  sanitizeHtml,
} from "./sanitizer";

export interface ExportRenderOptions {
  preserveHighlightColor?: boolean;
  keepZoteroDeepLinks?: boolean;
  forPdf?: boolean;
  theme?: "light" | "dark";
  resolveNoteImage?: (attachmentKey: string) => Promise<string | null>;
}

export interface RenderedExportDocument {
  renderedHtml: string;
  hasMath: boolean;
}

export interface DecodedAndRenderedExport extends RenderedExportDocument {
  markdown: string;
  title?: string;
}

function appendSanitizedSvg(container: HTMLElement, rawSvg: string): boolean {
  const safeSvg = sanitizeDiagramSvg(rawSvg);
  if (!safeSvg) {
    return false;
  }
  const parser = new DOMParser();
  const svgDoc = parser.parseFromString(safeSvg, "image/svg+xml");
  const svgEl = svgDoc.documentElement;
  if (!svgEl || svgEl.tagName.toLowerCase() !== "svg") {
    return false;
  }
  container.replaceChildren(container.ownerDocument.importNode(svgEl, true));
  return true;
}

/**
 * Renders Markdown into fully hydrated, sanitized, self-contained HTML body
 * markup (KaTeX math, Mermaid/Flowchart/Sequence SVGs, highlight.js code
 * blocks, GFM tables, colored PDF annotation callouts, and resolved images)
 * for standalone HTML and PDF export (REQ-27).
 */
export async function renderMarkdownForExport(
  markdown: string,
  options: ExportRenderOptions = {},
): Promise<RenderedExportDocument> {
  const safeHtml = renderMarkdownToSafeHtml(markdown);
  const parser = new DOMParser();
  const doc = parser.parseFromString(safeHtml, "text/html");
  const root = doc.body;

  let hasMath = false;

  // 1. Hydrate inline & display KaTeX math slots offline
  const mathSlots = Array.from(
    root.querySelectorAll<HTMLElement>(".prism-math-slot"),
  );
  for (const slot of mathSlots) {
    const tex = (slot.textContent ?? "").trim();
    const isDisplay =
      slot.getAttribute("data-math-mode") === "display" ||
      slot.classList.contains("prism-math-slot-display");
    if (!tex) {
      continue;
    }
    hasMath = true;
    renderMathToElement(tex, slot, isDisplay);
    slot.classList.add(
      isDisplay ? "prism-export-math-display" : "prism-export-math-inline",
    );
  }

  // 2. Hydrate Mermaid, Flowchart, and Sequence Diagram slots into sanitized SVGs
  const diagramSlots = Array.from(
    root.querySelectorAll<HTMLElement>(".prism-diagram-slot"),
  );
  for (const slot of diagramSlots) {
    const kind = (slot.getAttribute("data-diagram-kind") ?? "").toLowerCase();
    const src = (
      slot.querySelector("code")?.textContent ??
      slot.textContent ??
      ""
    ).trim();
    if (!src) {
      continue;
    }
    slot.classList.add("prism-export-diagram");
    try {
      let svgMarkup = "";
      if (kind === "mermaid") {
        svgMarkup = renderMermaidSvg(src);
      } else if (kind === "flow" || kind === "flowchart") {
        svgMarkup = renderFlowchartSvg(src);
      } else if (kind === "seq" || kind === "sequence") {
        svgMarkup = renderSequenceSvg(src);
      }
      if (svgMarkup) {
        appendSanitizedSvg(slot, svgMarkup);
      }
    } catch {
      // Leave readable code fallback inside slot when diagram syntax is incomplete
    }
  }

  // 3. Apply REQ-23 highlight color styling to annotation blockquotes & citation links
  const preserveColor = options.preserveHighlightColor !== false;
  if (preserveColor) {
    root.querySelectorAll<HTMLElement>("blockquote").forEach((bq) => {
      const pdfLink = bq.querySelector<HTMLAnchorElement>(
        'a[href^="zotero://open-pdf/"]',
      );
      const href = pdfLink?.getAttribute("href")?.trim() ?? "";
      const hlColor = href ? extractHighlightColorFromPdfUri(href) : null;
      if (hlColor) {
        bq.classList.add("prism-annotation-colored");
        bq.style.setProperty("--prism-hl-color", hlColor);
      }
    });
    root
      .querySelectorAll<HTMLAnchorElement>('a[href^="zotero://open-pdf/"]')
      .forEach((link) => {
        const href = link.getAttribute("href")?.trim() ?? "";
        const hlColor = extractHighlightColorFromPdfUri(href);
        if (hlColor) {
          link.classList.add("prism-annotation-citation-colored");
          link.style.setProperty("--prism-hl-color", hlColor);
        }
      });
  }

  // 3b. When keepZoteroDeepLinks is disabled, replace zotero://open-pdf/... anchors
  // with clean non-broken citation spans (preserving highlight pill colors when enabled).
  if (options.keepZoteroDeepLinks === false) {
    root
      .querySelectorAll<HTMLAnchorElement>('a[href^="zotero://open-pdf/"]')
      .forEach((link) => {
        // If link wraps a single image (linked area snapshot), unwrap cleanly to keep the <img>
        if (
          link.children.length === 1 &&
          link.firstElementChild?.tagName.toLowerCase() === "img" &&
          !(link.textContent ?? "").trim()
        ) {
          link.replaceWith(link.firstElementChild);
          return;
        }
        const span = doc.createElement("span");
        if (link.className) {
          span.className = link.className;
        }
        const hlColor = link.style.getPropertyValue("--prism-hl-color");
        if (hlColor) {
          span.style.setProperty("--prism-hl-color", hlColor);
        }
        span.textContent = (link.textContent ?? "").trim();
        link.replaceWith(span);
      });
  }

  // 3c. For PDF export, replace external <iframe> embeds with clean printable link cards
  if (options.forPdf) {
    root.querySelectorAll<HTMLIFrameElement>("iframe[src]").forEach((frame) => {
      const src = (frame.getAttribute("src") ?? "").trim();
      const title = (frame.getAttribute("title") ?? "").trim();
      const card = doc.createElement("div");
      card.className = "prism-export-embed-card";
      if (title) {
        const heading = doc.createElement("div");
        heading.className = "prism-export-embed-card-title";
        heading.textContent = title;
        card.appendChild(heading);
      }
      if (/^https?:\/\//i.test(src)) {
        const anchor = doc.createElement("a");
        anchor.setAttribute("href", src);
        anchor.textContent = src;
        card.appendChild(anchor);
      } else {
        card.textContent = title || "Embedded content";
      }
      frame.replaceWith(card);
    });
  }

  // 4. Resolve zotero://note-image/<KEY> & data-attachment-key="<KEY>" images into self-contained data URLs
  if (options.resolveNoteImage) {
    const imgs = Array.from(
      root.querySelectorAll<HTMLImageElement>(
        "img[src], img[data-attachment-key]",
      ),
    );
    for (const img of imgs) {
      const attrKey = (img.getAttribute("data-attachment-key") ?? "").trim();
      const src = (img.getAttribute("src") ?? "").trim();
      const keyMatch = /^zotero:\/\/note-image\/([A-Za-z0-9]{4,32})$/i.exec(
        src,
      );
      const attachmentKey = attrKey || keyMatch?.[1] || "";
      if (!attachmentKey) {
        continue;
      }
      try {
        const dataUrl = await options.resolveNoteImage(attachmentKey);
        if (dataUrl) {
          img.setAttribute("src", dataUrl);
          img.removeAttribute("data-attachment-key");
        }
      } catch {
        // Keep original attributes if unresolved
      }
    }
  }

  // 5. Clean up editor-only UI artifacts (copy buttons, source-line metadata, interactive checkboxes)
  root.querySelectorAll("button.prism-code-copy").forEach((btn) => {
    btn.remove();
  });
  root.querySelectorAll("[data-source-line]").forEach((el) => {
    el.removeAttribute("data-source-line");
  });
  root
    .querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    .forEach((cb) => {
      cb.setAttribute("disabled", "disabled");
      if (cb.checked) {
        cb.setAttribute("checked", "checked");
      }
    });

  return {
    renderedHtml: root.innerHTML,
    hasMath,
  };
}

/**
 * Decodes a stored Zotero note HTML string (Prism Notes lossless payload OR
 * legacy Zotero HTML) inside the sandboxed iframe and renders it for export.
 */
export async function decodeAndRenderRawNoteForExport(
  rawHtml: string,
  options: ExportRenderOptions = {},
): Promise<DecodedAndRenderedExport> {
  const decoded = decodeNoteHtml(rawHtml);
  if (decoded.status === "empty") {
    return {
      markdown: "",
      title: decoded.title,
      renderedHtml: "",
      hasMath: false,
    };
  }
  const rendered = await renderMarkdownForExport(decoded.markdown, options);
  // If decoded markdown was empty but rawHtml had legacy content, sanitize fallback
  const finalHtml =
    rendered.renderedHtml || (rawHtml.trim() ? sanitizeHtml(rawHtml) : "");
  return {
    markdown: decoded.markdown,
    title: decoded.title,
    renderedHtml: finalHtml,
    hasMath: rendered.hasMath,
  };
}
