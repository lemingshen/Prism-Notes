import type { Text } from "@codemirror/state";
import {
  extractZoteroNoteImageKey,
  isSafeExternalUrl,
  isSafeZoteroDeepLink,
} from "../../shared/ipc";
import { renderFlowchartSvg, renderSequenceSvg } from "./diagrams";
import { renderMathToElement } from "./math";
import { renderMermaidSvg } from "./mermaid";
import { sanitizeDiagramSvg } from "./sanitizer";

export interface HtmlBlockSpan {
  from: number;
  to: number;
  startLine: number;
  endLine: number;
  tagName: string;
  kind: "block" | "embed" | "comment";
}

export interface InlineHtmlMatch {
  from: number;
  to: number;
  raw: string;
  kind: "comment" | "rich";
}

const BLOCK_CONTAINER_TAGS = new Set([
  "article",
  "aside",
  "audio",
  "blockquote",
  "center",
  "details",
  "div",
  "dl",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "iframe",
  "main",
  "object",
  "ol",
  "p",
  "picture",
  "script",
  "section",
  "style",
  "svg",
  "table",
  "ul",
  "video",
]);

const STANDALONE_VOID_BLOCK_REGEX =
  /^\s*<(img|hr|embed)(?:\s+[^<>]*)?\/?>\s*$/i;

const OPEN_BLOCK_TAG_REGEX = /^\s*<([a-z][a-z0-9]*)(?=[\s/>]|$)(?:[^<>]*?)>/i;

const INLINE_RICH_TAG_NAMES = new Set([
  "a",
  "abbr",
  "audio",
  "b",
  "bdi",
  "bdo",
  "cite",
  "code",
  "del",
  "em",
  "font",
  "i",
  "iframe",
  "img",
  "ins",
  "kbd",
  "mark",
  "meter",
  "progress",
  "q",
  "ruby",
  "s",
  "samp",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "time",
  "u",
  "var",
  "video",
]);

const INLINE_VOID_TAGS = new Set(["img", "wbr"]);

let embedPortalModeEnabled = false;

/**
 * Enables or disables Zotero Chrome-hosted remote `<browser>` embed portals.
 * When enabled, `decorateIframeEmbed()` renders the responsive embed card and
 * viewport placeholder without assigning `src` on a parent-process HTML `<iframe>`
 * (which Gecko's `CanLoadInParentProcess` blocks with `NS_ERROR_CONTENT_BLOCKED`).
 */
export function setEmbedPortalMode(enabled: boolean): void {
  embedPortalModeEnabled = enabled;
}

export function isEmbedPortalMode(): boolean {
  return embedPortalModeEnabled;
}

function insideAnyRange(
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

/**
 * Counts net balance of `<tagName ...>` vs `</tagName>` occurrences on a line.
 */
function countTagDelta(
  lineText: string,
  tagName: string,
): {
  opens: number;
  closes: number;
} {
  const openRe = new RegExp(`<${tagName}(?=[\\s/>]|$)(?:[^<>]*?)(/?)>`, "gi");
  const closeRe = new RegExp(`<\\/${tagName}\\s*>`, "gi");
  let opens = 0;
  let m: RegExpExecArray | null;
  while ((m = openRe.exec(lineText)) !== null) {
    if (m[1] !== "/") {
      opens += 1;
    }
  }
  let closes = 0;
  while (closeRe.exec(lineText) !== null) {
    closes += 1;
  }
  return { opens, closes };
}

/**
 * Scans the document for balanced block-level HTML regions (including multi-line
 * `<details>` with blank lines & nested Markdown/code/tables, `<iframe>`, `<video>`,
 * `<audio>`, `<table>`, `<figure>`, `<div align="...">`, `<center>`, `<dl>`,
 * standalone `<img>`, and `<!-- comments -->`).
 *
 * Tracks fenced code blocks (` ``` ` / ` ~~~ `) natively so HTML snippets inside
 * top-level code fences are never rendered, while code fences inside `<details>`
 * or `<div>` remain part of the outer HTML block.
 *
 * Returns immediately in O(1) when a line contains no `<`, keeping typing well
 * under the 16 ms budget on 5,000+ word notes.
 */
export function findHtmlBlocks(
  doc: Text,
  excludedRanges: Array<{ from: number; to: number }> = [],
): HtmlBlockSpan[] {
  const results: HtmlBlockSpan[] = [];
  let inTopFenceChar = "";
  let inTopFenceLen = 0;

  for (let ln = 1; ln <= doc.lines; ln += 1) {
    const line = doc.line(ln);
    const text = line.text;

    // Track top-level fenced code blocks so HTML inside ```html ... ``` is skipped
    if (text.includes("`") || text.includes("~")) {
      const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(text);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        if (!inTopFenceChar) {
          inTopFenceChar = marker[0];
          inTopFenceLen = marker.length;
          continue;
        }
        if (
          marker[0] === inTopFenceChar &&
          marker.length >= inTopFenceLen &&
          /^\s*(?:`{3,}|~{3,})\s*$/.test(text)
        ) {
          inTopFenceChar = "";
          inTopFenceLen = 0;
          continue;
        }
      }
    }
    if (inTopFenceChar) {
      continue;
    }

    if (!text.includes("<")) {
      continue;
    }
    if (insideAnyRange(line.from, line.to, excludedRanges)) {
      continue;
    }

    // Skip indented 4-space code lines
    if (/^(?: {4}|\t)/.test(text)) {
      continue;
    }

    const trimmed = text.trim();

    // 1. Standalone HTML comments (`<!-- ... -->`, single-line or multi-line)
    if (trimmed.startsWith("<!--")) {
      let endLn = ln;
      let closed = trimmed.includes("-->");
      while (!closed && endLn < doc.lines) {
        endLn += 1;
        const nextLine = doc.line(endLn);
        if (insideAnyRange(nextLine.from, nextLine.to, excludedRanges)) {
          break;
        }
        if (nextLine.text.includes("-->")) {
          closed = true;
          break;
        }
      }
      if (closed) {
        const endLineObj = doc.line(endLn);
        results.push({
          from: line.from,
          to: endLineObj.to,
          startLine: ln,
          endLine: endLn,
          tagName: "comment",
          kind: "comment",
        });
        ln = endLn;
        continue;
      }
    }

    // 2. Standalone void HTML block (`<img src="..." width="300" />`, `<hr ... />`)
    const voidMatch = STANDALONE_VOID_BLOCK_REGEX.exec(text);
    if (voidMatch) {
      results.push({
        from: line.from,
        to: line.to,
        startLine: ln,
        endLine: ln,
        tagName: voidMatch[1].toLowerCase(),
        kind: "block",
      });
      continue;
    }

    // 3. Balanced container HTML block (`<iframe>`, `<details>`, `<table>`, `<div>`, `<figure>`, `<video>`, `<audio>`, ...)
    const openMatch = OPEN_BLOCK_TAG_REGEX.exec(text);
    if (!openMatch) {
      continue;
    }
    const tagName = openMatch[1].toLowerCase();
    if (!BLOCK_CONTAINER_TAGS.has(tagName)) {
      continue;
    }
    // Skip self-closing opening tags unless it's a valid container
    if (/\/\s*>$/.test(openMatch[0])) {
      continue;
    }

    const firstDelta = countTagDelta(text, tagName);
    let depth = firstDelta.opens - firstDelta.closes;

    if (depth <= 0) {
      // Closed on the same line: make sure the whole line is primarily this HTML block
      const closeRe = new RegExp(`<\\/${tagName}\\s*>\\s*$`, "i");
      if (closeRe.test(trimmed)) {
        results.push({
          from: line.from,
          to: line.to,
          startLine: ln,
          endLine: ln,
          tagName,
          kind: tagName === "iframe" ? "embed" : "block",
        });
      }
      continue;
    }

    // Scan forward until the matching closing tag brings depth back to 0,
    // ignoring closing tags that appear inside nested fenced code blocks.
    let endLn = ln;
    let foundClose = false;
    let nestedFenceChar = "";
    let nestedFenceLen = 0;
    const maxScanLine = Math.min(doc.lines, ln + 250);
    while (endLn < maxScanLine) {
      endLn += 1;
      const nextLine = doc.line(endLn);
      const nextText = nextLine.text;

      const innerFence = /^\s*(`{3,}|~{3,})/.exec(nextText);
      if (innerFence) {
        const m = innerFence[1];
        if (!nestedFenceChar) {
          nestedFenceChar = m[0];
          nestedFenceLen = m.length;
          continue;
        }
        if (
          m[0] === nestedFenceChar &&
          m.length >= nestedFenceLen &&
          /^\s*(?:`{3,}|~{3,})\s*$/.test(nextText)
        ) {
          nestedFenceChar = "";
          nestedFenceLen = 0;
          continue;
        }
      }
      if (nestedFenceChar) {
        continue;
      }

      if (insideAnyRange(nextLine.from, nextLine.to, excludedRanges)) {
        continue;
      }
      if (!nextText.includes("<")) {
        continue;
      }
      const delta = countTagDelta(nextText, tagName);
      depth += delta.opens - delta.closes;
      if (depth <= 0) {
        foundClose = true;
        break;
      }
    }

    if (foundClose) {
      const endLineObj = doc.line(endLn);
      results.push({
        from: line.from,
        to: endLineObj.to,
        startLine: ln,
        endLine: endLn,
        tagName,
        kind: tagName === "iframe" ? "embed" : "block",
      });
      ln = endLn;
    }
  }

  return results;
}

/**
 * Finds rich inline HTML spans on a single line (e.g. `<a ...>...</a>`,
 * `<img ...>`, `<span style="...">...</span>`, `<font color="...">...</font>`,
 * `<ruby>...</ruby>`, `<progress ...>`, `<meter ...>`, nested inline tags, and
 * inline `<!-- comments -->`).
 */
export function findInlineHtmlMatches(lineText: string): InlineHtmlMatch[] {
  if (!lineText.includes("<")) {
    return [];
  }
  const matches: InlineHtmlMatch[] = [];
  let cursor = 0;

  while (cursor < lineText.length) {
    const lt = lineText.indexOf("<", cursor);
    if (lt === -1) {
      break;
    }

    // Inline HTML comment `<!-- ... -->`
    if (lineText.startsWith("<!--", lt)) {
      const endComment = lineText.indexOf("-->", lt + 4);
      if (endComment !== -1) {
        const to = endComment + 3;
        matches.push({
          from: lt,
          to,
          raw: lineText.slice(lt, to),
          kind: "comment",
        });
        cursor = to;
        continue;
      }
    }

    const tagOpenMatch = /^<([a-z][a-z0-9]*)(?=[\s/>]|$)([^<>]*?)(\/?)>/i.exec(
      lineText.slice(lt),
    );
    if (!tagOpenMatch) {
      cursor = lt + 1;
      continue;
    }

    const tagName = tagOpenMatch[1].toLowerCase();
    const selfClosing = tagOpenMatch[3] === "/";
    const openEnd = lt + tagOpenMatch[0].length;

    if (!INLINE_RICH_TAG_NAMES.has(tagName)) {
      cursor = lt + 1;
      continue;
    }

    if (INLINE_VOID_TAGS.has(tagName) || selfClosing) {
      matches.push({
        from: lt,
        to: openEnd,
        raw: lineText.slice(lt, openEnd),
        kind: "rich",
      });
      cursor = openEnd;
      continue;
    }

    // Scan forward on this line to match nested tags of the same tagName
    const tokenRe = new RegExp(
      `<(\\/?)${tagName}(?=[\\s/>]|$)(?:[^<>]*?)(\\/?)>`,
      "gi",
    );
    tokenRe.lastIndex = openEnd;
    let depth = 1;
    let closeEnd = -1;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(lineText)) !== null) {
      if (m[1] === "/") {
        depth -= 1;
        if (depth === 0) {
          closeEnd = m.index + m[0].length;
          break;
        }
      } else if (m[2] !== "/") {
        depth += 1;
      }
    }

    if (closeEnd !== -1) {
      matches.push({
        from: lt,
        to: closeEnd,
        raw: lineText.slice(lt, closeEnd),
        kind: "rich",
      });
      cursor = closeEnd;
      continue;
    }

    cursor = lt + 1;
  }

  return matches;
}

export interface HtmlEnhancementOptions {
  onExternalLinkClick: (url: string) => void;
  onDeepLinkClick: (uri: string) => void;
  onCopyCode?: (code: string) => Promise<boolean>;
  onAnchorClick?: (href: string) => void;
  onMediaResize?: () => void;
  resolveNoteImage?: (attachmentKey: string) => Promise<string | null>;
  onImageClick?: (info: { src: string; alt: string; title?: string }) => void;
  createEmbedExtraAction?: () => HTMLElement | null;
  requireModifierForExternalLinks?: boolean;
}

function parsePixelHeight(raw: string | null | undefined): number | null {
  if (!raw) {
    return null;
  }
  const m = /^(\d{2,4})(?:\.\d+)?(?:px)?$/i.exec(raw.trim());
  if (!m) {
    return null;
  }
  const value = Number(m[1]);
  if (!Number.isFinite(value)) {
    return null;
  }
  return Math.max(120, Math.min(900, value));
}

function extractEmbedHostLabel(src: string): string {
  try {
    const parsed = new URL(src);
    return parsed.hostname.replace(/^www\./i, "");
  } catch {
    return "embed";
  }
}

function decorateIframeEmbed(
  iframe: HTMLIFrameElement,
  options: HtmlEnhancementOptions,
): void {
  if (iframe.closest(".prism-html-embed-card")) {
    return;
  }
  const src = (iframe.getAttribute("src") ?? "").trim();
  const hostLabel = extractEmbedHostLabel(src);
  const titleText = (iframe.getAttribute("title") ?? "").trim();

  const card = document.createElement("div");
  card.className = "prism-html-embed-card";

  const header = document.createElement("div");
  header.className = "prism-html-embed-header";

  const meta = document.createElement("div");
  meta.className = "prism-html-embed-meta";

  const badge = document.createElement("span");
  badge.className = "prism-html-embed-host";
  badge.textContent = hostLabel;
  meta.appendChild(badge);

  if (titleText) {
    const sep = document.createElement("span");
    sep.className = "prism-html-embed-sep";
    sep.textContent = "·";
    const titleEl = document.createElement("span");
    titleEl.className = "prism-html-embed-title";
    titleEl.textContent = titleText;
    meta.append(sep, titleEl);
  }

  const actions = document.createElement("div");
  actions.className = "prism-html-embed-actions";

  const extraAction = options.createEmbedExtraAction?.();
  if (extraAction) {
    actions.appendChild(extraAction);
  }

  if (isSafeExternalUrl(src)) {
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "prism-html-embed-open";
    openBtn.textContent = "Open";
    openBtn.title = `Open in browser: ${src}`;
    openBtn.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    openBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      options.onExternalLinkClick(src);
    });
    actions.appendChild(openBtn);
  }

  header.append(meta, actions);

  const viewport = document.createElement("div");
  viewport.className = "prism-html-iframe-viewport";

  const attrHeight = parsePixelHeight(iframe.getAttribute("height"));
  const styleHeightMatch = /(?:^|;)\s*height\s*:\s*([^;]+)/i.exec(
    iframe.getAttribute("style") ?? "",
  );
  const styleHeight = parsePixelHeight(styleHeightMatch?.[1]);
  const resolvedHeight = attrHeight ?? styleHeight;

  if (resolvedHeight !== null) {
    viewport.style.height = `${resolvedHeight}px`;
  } else {
    viewport.classList.add("prism-html-iframe-aspect");
  }

  // Show a crisp loading status overlay until the embedded frame loads
  const statusEl = document.createElement("div");
  statusEl.className = "prism-html-embed-status";
  statusEl.textContent = `Loading ${hostLabel}…`;

  const parent = iframe.parentNode;
  if (!parent) {
    return;
  }

  if (embedPortalModeEnabled && isSafeExternalUrl(src)) {
    viewport.dataset.embedPortal = "true";
    viewport.dataset.embedSrc = src;
    viewport.dataset.embedHost = hostLabel;
    viewport.append(statusEl);
    card.append(header, viewport);
    parent.replaceChild(card, iframe);
    return;
  }

  // Non-portal fallback (standalone web preview / jsdom unit tests): create a
  // fresh live <iframe> in the active document with strict sandbox attributes.
  const liveIframe = document.createElement("iframe");
  liveIframe.className = "prism-html-iframe";
  const sandboxAttr = iframe.getAttribute("sandbox");
  if (sandboxAttr) {
    liveIframe.setAttribute("sandbox", sandboxAttr);
  }
  const allowAttr = iframe.getAttribute("allow");
  if (allowAttr) {
    liveIframe.setAttribute("allow", allowAttr);
  }
  if (iframe.hasAttribute("allowfullscreen")) {
    liveIframe.allowFullscreen = true;
  }
  const refPolicy = iframe.getAttribute("referrerpolicy");
  if (refPolicy) {
    liveIframe.setAttribute("referrerpolicy", refPolicy);
  }
  if (titleText) {
    liveIframe.title = titleText;
  }

  let settled = false;
  const slowTimer = window.setTimeout(() => {
    if (!settled && statusEl.isConnected) {
      statusEl.textContent = `${hostLabel} did not load inside the note (site may block embedding or require network) — click Open above.`;
    }
  }, 8000);
  const markLoaded = (): void => {
    if (settled) {
      return;
    }
    settled = true;
    window.clearTimeout(slowTimer);
    statusEl.remove();
    liveIframe.classList.add("is-loaded");
    options.onMediaResize?.();
  };
  liveIframe.addEventListener("load", markLoaded, { once: true });
  liveIframe.addEventListener(
    "error",
    () => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(slowTimer);
      statusEl.textContent = `Could not load ${hostLabel} inside note — click Open above.`;
    },
    { once: true },
  );

  // Set `src` AFTER `sandbox` and listeners so Gecko initializes the frame cleanly
  if (src) {
    liveIframe.src = src;
  }

  viewport.append(statusEl, liveIframe);
  card.append(header, viewport);
  parent.replaceChild(card, iframe);
}

/**
 * Enhances sanitized HTML inside either Live Render Mode (`HtmlBlockWidget`)
 * or Split Preview (`renderSplitPreview`):
 * - Wraps `<iframe>` embeds in responsive, theme-matched cards (with Open/Edit)
 * - Hydrates KaTeX math slots & Mermaid/Flow/Seq SVG diagrams nested inside HTML
 * - Wraps raw HTML `<table>` elements in `.prism-table-wrap`
 * - Wires links and media resize notifications cleanly
 */
export function enhanceRenderedHtmlTree(
  container: HTMLElement,
  options: HtmlEnhancementOptions,
): void {
  // 1. Hydrate nested KaTeX math slots (e.g. inside `<details>` or `<div>`)
  container
    .querySelectorAll<HTMLElement>(".prism-math-slot[data-math-mode]")
    .forEach((slot) => {
      const tex = slot.textContent ?? "";
      const displayMode = slot.getAttribute("data-math-mode") === "display";
      renderMathToElement(tex, slot, displayMode);
    });

  // 2. Hydrate nested Mermaid / Flow / Seq diagram slots
  container
    .querySelectorAll<HTMLElement>(".prism-diagram-slot[data-diagram-kind]")
    .forEach((slot) => {
      const kind = slot.getAttribute("data-diagram-kind") ?? "mermaid";
      const src = (
        slot.querySelector("code")?.textContent ??
        slot.textContent ??
        ""
      ).trim();

      const wrapper = document.createElement("div");
      wrapper.className = `prism-live-diagram prism-diagram-${kind}`;

      const header = document.createElement("div");
      header.className = "prism-diagram-header";
      const title = document.createElement("span");
      title.textContent =
        kind === "mermaid"
          ? "Mermaid Diagram"
          : kind === "flow"
            ? "Flowchart"
            : "Sequence Diagram";
      header.appendChild(title);

      const body = document.createElement("div");
      body.className = "prism-diagram-body";
      const rawSvg =
        kind === "mermaid"
          ? renderMermaidSvg(src)
          : kind === "flow"
            ? renderFlowchartSvg(src)
            : renderSequenceSvg(src);
      const safeSvg = sanitizeDiagramSvg(rawSvg);
      const svgDoc = new DOMParser().parseFromString(safeSvg, "text/html");
      body.replaceChildren(...Array.from(svgDoc.body.childNodes));

      wrapper.append(header, body);
      slot.replaceChildren(wrapper);
    });

  // 3. Wrap raw HTML `<table>` elements in `.prism-table-wrap` for uniform borders & scroll
  container.querySelectorAll<HTMLTableElement>("table").forEach((table) => {
    if (table.closest(".prism-table-wrap")) {
      return;
    }
    const wrap = document.createElement("div");
    wrap.className = "prism-table-wrap";
    table.parentNode?.insertBefore(wrap, table);
    wrap.appendChild(table);
  });

  // 4. Decorate sandboxed `<iframe>` embeds into sleek responsive cards
  container.querySelectorAll<HTMLIFrameElement>("iframe").forEach((iframe) => {
    decorateIframeEmbed(iframe, options);
  });

  // 5. Notify CodeMirror heightMap on media/image loads & <details> toggles,
  // and gracefully hide broken bookmark/mention icons or thumbnails when offline
  container
    .querySelectorAll<HTMLImageElement>(
      ".prism-bookmark-favicon, .prism-mention-favicon",
    )
    .forEach((iconImg) => {
      iconImg.addEventListener(
        "error",
        () => {
          iconImg.remove();
        },
        { once: true },
      );
    });
  container
    .querySelectorAll<HTMLImageElement>(".prism-bookmark-cover img")
    .forEach((coverImg) => {
      coverImg.addEventListener(
        "error",
        () => {
          coverImg.closest(".prism-bookmark-cover")?.remove();
          options.onMediaResize?.();
        },
        { once: true },
      );
    });

  // 5b. Hydrate Zotero legacy embedded note images (`zotero://note-image/{KEY}` or `img[data-attachment-key]`)
  if (options.resolveNoteImage) {
    const resolveImage = options.resolveNoteImage;
    container.querySelectorAll<HTMLImageElement>("img").forEach((img) => {
      const rawSrc = (img.getAttribute("src") ?? "").trim();
      const key =
        extractZoteroNoteImageKey(rawSrc) ||
        (!rawSrc ? (img.getAttribute("data-attachment-key") ?? "").trim() : "");
      if (key && /^[A-Za-z0-9]{4,32}$/.test(key)) {
        img.dataset.prismImageState = "loading";
        void resolveImage(key).then((dataUrl) => {
          if (!img.isConnected) {
            return;
          }
          if (dataUrl) {
            img.src = dataUrl;
            delete img.dataset.prismImageState;
          } else {
            img.dataset.prismImageState = "missing";
          }
          options.onMediaResize?.();
        });
      }
    });
  }

  // 5c. Wire click-to-zoom lightbox on content images (excluding favicons & bookmark covers)
  if (options.onImageClick) {
    const onImageClick = options.onImageClick;
    container.querySelectorAll<HTMLImageElement>("img").forEach((img) => {
      if (
        img.classList.contains("prism-link-mention-icon") ||
        img.classList.contains("prism-bookmark-favicon") ||
        img.closest(".prism-bookmark-cover")
      ) {
        return;
      }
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
        // Let Cmd/Ctrl+Click on linked images navigate to the link
        if (img.closest("a[href]") && (event.metaKey || event.ctrlKey)) {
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
    });
  }

  if (options.onMediaResize) {
    const onResize = options.onMediaResize;
    container.querySelectorAll("img").forEach((img) => {
      img.addEventListener("load", onResize, { once: true });
      img.addEventListener("error", onResize, { once: true });
    });
    container.querySelectorAll("video, audio").forEach((media) => {
      media.addEventListener("loadedmetadata", onResize, { once: true });
    });
    container.querySelectorAll("details").forEach((details) => {
      details.addEventListener("toggle", onResize);
    });
  }

  // 6. Wire code block Copy buttons nested inside HTML blocks (e.g. `<details>`)
  if (options.onCopyCode) {
    const onCopyCode = options.onCopyCode;
    container
      .querySelectorAll<HTMLButtonElement>(".prism-code-copy")
      .forEach((btn) => {
        btn.addEventListener("mousedown", (event) => {
          event.preventDefault();
          event.stopPropagation();
        });
        btn.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          const codeText =
            btn.closest(".prism-code-block")?.querySelector("pre code")
              ?.textContent ?? "";
          void onCopyCode(codeText).then((ok) => {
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

  // 7. Wire links inside rendered HTML
  container.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((anchor) => {
    anchor.addEventListener("click", (event) => {
      const href = (anchor.getAttribute("href") ?? "").trim();
      if (!href) {
        return;
      }
      if (href.startsWith("#")) {
        event.preventDefault();
        event.stopPropagation();
        options.onAnchorClick?.(href);
        return;
      }
      if (isSafeZoteroDeepLink(href)) {
        event.preventDefault();
        event.stopPropagation();
        options.onDeepLinkClick(href);
        return;
      }
      if (isSafeExternalUrl(href)) {
        const isDirectCardLink =
          anchor.classList.contains("prism-bookmark-link") ||
          anchor.classList.contains("prism-link-mention");
        if (isDirectCardLink) {
          // Allow drag-to-copy inside Bookmark/Mention text; navigate on clean click
          const selectedText = window.getSelection?.()?.toString().trim() ?? "";
          if (selectedText.length > 0) {
            event.preventDefault();
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          options.onExternalLinkClick(href);
          return;
        }
        if (
          !options.requireModifierForExternalLinks ||
          event.metaKey ||
          event.ctrlKey
        ) {
          event.preventDefault();
          event.stopPropagation();
          options.onExternalLinkClick(href);
        }
      }
    });
  });
}
