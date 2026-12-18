import { gunzipSync, gzipSync } from "fflate";
import { sha256Hex } from "./crypto";
import { escapeHtml } from "./highlighter";
import { htmlToMarkdown } from "./htmlToMarkdown";

export type NoteDecodeStatus = "empty" | "clean" | "conflict" | "legacy";

export interface DecodedNotePayload {
  markdown: string;
  /** Optional explicit note title stored on `.zotero-mdnote-root[data-mdnote-title]`. */
  title?: string;
  isMarkdownNote: boolean;
  status: NoteDecodeStatus;
  /**
   * Preserved canonical Markdown from `data-raw` when an external HTML edit
   * conflict is detected, so the user can view a diff or restore it.
   */
  previousRawMarkdown?: string;
  storedHtmlHash?: string;
  computedHtmlHash?: string;
}

export interface EncodedNotePayload {
  html: string;
  rawHash: string;
  htmlHash: string;
}

const CANONICAL_ATTRS = [
  "align",
  "alt",
  "color",
  "colspan",
  "controls",
  "data-annotation",
  "data-attachment-key",
  "data-diagram-kind",
  "data-math-mode",
  "data-task-line",
  "height",
  "href",
  "id",
  "max",
  "min",
  "open",
  "rel",
  "rowspan",
  "src",
  "start",
  "title",
  "type",
  "value",
  "width",
] as const;

const BLOCK_CONTAINERS = new Set([
  "article",
  "aside",
  "blockquote",
  "body",
  "center",
  "details",
  "div",
  "dl",
  "figure",
  "nav",
  "ol",
  "section",
  "table",
  "tbody",
  "thead",
  "tr",
  "ul",
]);

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(
      offset,
      Math.min(offset + chunkSize, bytes.length),
    );
    let chunk = "";
    for (let i = 0; i < slice.length; i += 1) {
      chunk += String.fromCharCode(slice[i]);
    }
    binary += chunk;
  }
  return btoa(binary);
}

function base64ToBytes(encoded: string): Uint8Array {
  const binary = atob(encoded.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function gzipMarkdownToBase64(markdown: string): string {
  const utf8Bytes = new TextEncoder().encode(markdown);
  // Deterministic RFC-1952 gzip header (`mtime: 0`) so identical Markdown produces identical bytes
  const compressed = gzipSync(utf8Bytes, { level: 6, mtime: 0 });
  return bytesToBase64(compressed);
}

function decodeRawPayload(
  dataRaw: string,
  encoding: string | null,
): string | null {
  try {
    const rawBytes = base64ToBytes(dataRaw);
    const isGzipMagic =
      rawBytes.length >= 2 && rawBytes[0] === 0x1f && rawBytes[1] === 0x8b;

    if (encoding === "gzip-base64" || (!encoding && isGzipMagic)) {
      return new TextDecoder().decode(gunzipSync(rawBytes));
    }
    if (encoding === "utf8-base64" || !encoding) {
      return new TextDecoder().decode(rawBytes);
    }
    return null;
  } catch {
    return null;
  }
}

function serializeCanonicalNode(
  node: Node,
  inPreformatted: boolean,
  parentTag: string,
): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const raw = node.textContent ?? "";
    if (!raw) {
      return "";
    }
    if (inPreformatted) {
      return raw.replace(/\r\n?/g, "\n");
    }
    const collapsed = raw.replace(/[\t\n\r ]+/g, " ");
    if (collapsed === " " && BLOCK_CONTAINERS.has(parentTag)) {
      return "";
    }
    return collapsed;
  }

  if (node.nodeType !== Node.ELEMENT_NODE) {
    return "";
  }

  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (
    tag === "script" ||
    tag === "style" ||
    el.classList.contains("zotero-mdnote-raw")
  ) {
    return "";
  }

  const attrs: string[] = [];
  const cls = (el.getAttribute("class") ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(" ");
  if (cls) {
    attrs.push(`class=${JSON.stringify(cls)}`);
  }

  if (el.hasAttribute("checked")) {
    attrs.push('checked="1"');
  }

  const styleVal = (el.getAttribute("style") ?? "").replace(/\s+/g, "").trim();
  if (styleVal) {
    attrs.push(`style=${JSON.stringify(styleVal)}`);
  }

  for (const attrName of CANONICAL_ATTRS) {
    const val = el.getAttribute(attrName);
    if (val !== null && val !== "") {
      attrs.push(`${attrName}=${JSON.stringify(val)}`);
    }
  }

  attrs.sort();
  const openTag = attrs.length > 0 ? `<${tag} ${attrs.join(" ")}>` : `<${tag}>`;
  const nextPre = inPreformatted || tag === "pre" || tag === "code";

  let inner = "";
  for (const child of Array.from(el.childNodes)) {
    inner += serializeCanonicalNode(child, nextPre, tag);
  }
  return `${openTag}${inner}</${tag}>`;
}

/**
 * Computes a deterministic `sha256:<64-hex>` fingerprint of `.zotero-mdnote-body`.
 * Normalizes attribute ordering, boolean attribute syntax, and insignificant
 * inter-block whitespace so Zotero Sync / browser serialization never causes
 * false-positive conflicts, while catching any real text or formatting edit.
 */
export function computeCanonicalBodyHash(bodyOrHtml: string | Element): string {
  let container: Element;
  if (typeof bodyOrHtml === "string") {
    const parser = new DOMParser();
    const doc = parser.parseFromString(
      `<div class="zotero-mdnote-body">${bodyOrHtml}</div>`,
      "text/html",
    );
    container = doc.body.firstElementChild ?? doc.body;
  } else {
    container = bodyOrHtml;
  }

  let canonical = "";
  for (const child of Array.from(container.childNodes)) {
    canonical += serializeCanonicalNode(child, false, "div");
  }
  return `sha256:${sha256Hex(canonical)}`;
}

function normalizeStoredHash(rawAttr: string | null): string | null {
  if (!rawAttr) {
    return null;
  }
  const trimmed = rawAttr.trim().toLowerCase();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith("sha256:")) {
    return trimmed;
  }
  if (/^[0-9a-f]{64}$/.test(trimmed)) {
    return `sha256:${trimmed}`;
  }
  return trimmed;
}

/**
 * Normalizes an explicit note title into a single clean line (max 240 chars).
 */
export function normalizeNoteTitle(raw?: string | null): string {
  if (!raw || typeof raw !== "string") {
    return "";
  }
  return raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, 240);
}

/**
 * Synchronous SHA-256 hex digest of raw Markdown source used for save deduplication
 * and revision tracking.
 */
export function computeTextFingerprint(input: string): string {
  return sha256Hex(input);
}

/**
 * Computes a combined SHA-256 revision fingerprint covering both the optional
 * explicit note title and the Markdown body (identical to `computeTextFingerprint`
 * when no explicit title is set).
 */
export function computeNoteFingerprint(
  markdown: string,
  noteTitle?: string,
): string {
  const cleanTitle = normalizeNoteTitle(noteTitle);
  return sha256Hex(cleanTitle ? `${cleanTitle}\u0000${markdown}` : markdown);
}

/**
 * Wraps sanitized semantic HTML alongside gzip+base64 canonical Markdown source
 * and a canonical SHA-256 HTML body hash following SRS Section 5.4.
 * When `noteTitle` is set, stores `data-mdnote-title` and prepends
 * `<h1 class="prism-note-title">` inside `.zotero-mdnote-body` so Zotero's
 * native `noteToTitle()` immediately reflects the explicit title.
 */
export function encodeNoteHtml(
  markdown: string,
  renderedSafeHtml: string,
  noteTitle?: string,
): EncodedNotePayload {
  const cleanTitle = normalizeNoteTitle(noteTitle);
  const encodedRaw = gzipMarkdownToBase64(markdown);
  const rawHash = computeNoteFingerprint(markdown, cleanTitle);
  const titleHtml = cleanTitle
    ? `<h1 class="prism-note-title">${escapeHtml(cleanTitle)}</h1>`
    : "";
  const bodyHtml = `${titleHtml}${renderedSafeHtml}`;
  const htmlHash = computeCanonicalBodyHash(bodyHtml);
  const titleAttr = cleanTitle
    ? ` data-mdnote-title="${escapeHtml(cleanTitle)}"`
    : "";

  const html = [
    `<div class="zotero-mdnote-root" data-mdnote-version="1.0" data-mdnote-html-hash="${htmlHash}" data-mdnote-encoding="gzip-base64"${titleAttr}>`,
    `<div class="zotero-mdnote-body">${bodyHtml}</div>`,
    `<div class="zotero-mdnote-raw" style="display:none;" data-raw="${escapeHtml(encodedRaw)}"></div>`,
    `</div>`,
  ].join("");

  return { html, rawHash, htmlHash };
}

/**
 * Decodes a Zotero note HTML payload using the 4-state Conflict Resolution
 * State Machine from SRS Section 5.4:
 *
 * 1. Empty HTML -> `status: "empty"`
 * 2. No `.zotero-mdnote-root` -> `status: "legacy"` (Turndown in-memory conversion)
 * 3. `.zotero-mdnote-root` + matching SHA-256 hash (or v0.1 note without hash)
 *    -> `status: "clean"` (100% lossless restoration from `data-raw`)
 * 4. `.zotero-mdnote-root` + mismatched SHA-256 hash -> `status: "conflict"`
 *    (converts updated `.zotero-mdnote-body` via Turndown & preserves `previousRawMarkdown`)
 */
export function decodeNoteHtml(html: string): DecodedNotePayload {
  if (!html || !html.trim()) {
    return { markdown: "", isMarkdownNote: false, status: "empty" };
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  const root = doc.querySelector(".zotero-mdnote-root");

  if (!root) {
    return {
      markdown: htmlToMarkdown(doc.body),
      isMarkdownNote: false,
      status: "legacy",
    };
  }

  const bodyEl = root.querySelector(".zotero-mdnote-body");
  const rawEl = root.querySelector(".zotero-mdnote-raw[data-raw]");
  const encoding = root.getAttribute("data-mdnote-encoding");
  const dataRaw = rawEl?.getAttribute("data-raw") ?? null;
  const storedHtmlHash = normalizeStoredHash(
    root.getAttribute("data-mdnote-html-hash") ??
      root.getAttribute("data-html-hash"),
  );
  const titleFromAttr = normalizeNoteTitle(
    root.getAttribute("data-mdnote-title"),
  );
  const titleFromHeading = normalizeNoteTitle(
    root.querySelector(".prism-note-title")?.textContent,
  );
  const resolvedTitle = titleFromAttr || titleFromHeading || undefined;

  const decodedRaw =
    dataRaw !== null ? decodeRawPayload(dataRaw, encoding) : null;
  const contentContainer = bodyEl ?? root;
  const computedHtmlHash = computeCanonicalBodyHash(contentContainer);

  const convertBodyWithoutTitle = (): string => {
    if (!contentContainer.querySelector(".prism-note-title")) {
      return htmlToMarkdown(contentContainer);
    }
    const clone = contentContainer.cloneNode(true) as Element;
    clone.querySelectorAll(".prism-note-title").forEach((el) => el.remove());
    return htmlToMarkdown(clone);
  };

  if (decodedRaw !== null) {
    if (!storedHtmlHash || storedHtmlHash === computedHtmlHash) {
      return {
        markdown: decodedRaw,
        ...(resolvedTitle ? { title: resolvedTitle } : {}),
        isMarkdownNote: true,
        status: "clean",
        storedHtmlHash: storedHtmlHash ?? undefined,
        computedHtmlHash,
      };
    }

    const syncedMarkdown = convertBodyWithoutTitle();
    return {
      markdown: syncedMarkdown,
      ...(resolvedTitle ? { title: resolvedTitle } : {}),
      isMarkdownNote: true,
      status: "conflict",
      previousRawMarkdown: decodedRaw,
      storedHtmlHash,
      computedHtmlHash,
    };
  }

  // Fallback if `data-raw` was missing or corrupted by an external client
  return {
    markdown: convertBodyWithoutTitle(),
    ...(resolvedTitle ? { title: resolvedTitle } : {}),
    isMarkdownNote: false,
    status: "legacy",
    storedHtmlHash: storedHtmlHash ?? undefined,
    computedHtmlHash,
  };
}
