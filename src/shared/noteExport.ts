import {
  DEFAULT_TYPOGRAPHY,
  clampEditorFontSize,
  clampEditorLineHeight,
  clampEditorMaxWidth,
  resolveEditorFontFamilyCss,
} from "./typography";

export type NoteExportFormat = "markdown" | "html" | "pdf";

export interface MarkdownExportOptions {
  includeYamlFrontmatter: boolean;
  keepZoteroDeepLinks: boolean;
}

export interface ExportFrontmatterMetadata {
  title?: string;
  authors?: string[];
  year?: string;
  doi?: string;
  tags?: string[];
}

export interface ResolvedNoteImageBinary {
  mimeType: string;
  bytes: Uint8Array;
}

export interface ExportEmbeddedImage {
  originalSrc: string;
  attachmentKey?: string;
  assetFileName: string;
  relativePath: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface PreparedMarkdownExport {
  markdown: string;
  assets: ExportEmbeddedImage[];
}

export interface ExportTypographyOptions {
  fontFamily?: string;
  fontSize?: number;
  lineHeight?: number;
  maxWidth?: number;
}

export const DEFAULT_MARKDOWN_EXPORT_OPTIONS: Readonly<MarkdownExportOptions> =
  Object.freeze({
    includeYamlFrontmatter: true,
    keepZoteroDeepLinks: true,
  });

const WINDOWS_RESERVED_NAMES = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Produces a cross-platform safe filename stem (without extension) for
 * exported `.md`, `.html`, and `.pdf` files.
 */
export function sanitizeExportFileName(
  rawTitle?: string | null,
  fallback = "Untitled-Note",
): string {
  const withoutControls = Array.from(String(rawTitle ?? ""))
    .map((ch) => {
      const code = ch.charCodeAt(0);
      return code <= 0x1f || code === 0x7f ? "-" : ch;
    })
    .join("");
  const cleaned = withoutControls
    .replace(/[<>:"/\\|?*]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "")
    .slice(0, 100);
  if (!cleaned || WINDOWS_RESERVED_NAMES.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

function formatYamlScalar(raw: string): string {
  const normalized = raw.replace(/\r?\n/g, " ").trim();
  const needsQuotes =
    normalized.length === 0 ||
    /^[-?:,[\]{}#&*!|>'"%@`]|[:#]|^\s|\s$/.test(normalized) ||
    /^(?:true|false|yes|no|on|off|null|~)$/i.test(normalized) ||
    /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(normalized);
  if (!needsQuotes) {
    return normalized;
  }
  return `"${normalized.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Builds clean YAML 1.2 frontmatter containing REQ-27 AC2 parent item metadata
 * (`title`, `authors`, `year`, `doi`, `tags`). Returns `""` when all fields
 * are empty.
 */
export function buildYamlFrontmatter(
  metadata?: ExportFrontmatterMetadata | null,
  fallbackNoteTitle?: string,
): string {
  const title = (metadata?.title || fallbackNoteTitle || "").trim();
  const authors = (metadata?.authors ?? [])
    .map((a) => a.trim())
    .filter(Boolean);
  const year = (metadata?.year ?? "").trim();
  const doi = (metadata?.doi ?? "").trim();
  const tags = Array.from(
    new Set(
      (metadata?.tags ?? [])
        .map((t) => t.trim())
        .filter((t) => Boolean(t) && !t.startsWith("_prism-notes-")),
    ),
  );

  const lines: string[] = [];
  if (title) {
    lines.push(`title: ${formatYamlScalar(title)}`);
  }
  if (authors.length > 0) {
    lines.push("authors:");
    for (const author of authors) {
      lines.push(`  - ${formatYamlScalar(author)}`);
    }
  }
  if (year) {
    if (/^\d{4}$/.test(year)) {
      lines.push(`year: ${year}`);
    } else {
      lines.push(`year: ${formatYamlScalar(year)}`);
    }
  }
  if (doi) {
    lines.push(`doi: ${formatYamlScalar(doi)}`);
  }
  if (tags.length > 0) {
    lines.push("tags:");
    for (const tag of tags) {
      lines.push(`  - ${formatYamlScalar(tag)}`);
    }
  }

  if (lines.length === 0) {
    return "";
  }
  return `---\n${lines.join("\n")}\n---\n\n`;
}

export function hasLeadingYamlFrontmatter(markdown: string): boolean {
  return /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.test(markdown);
}

/**
 * Splits Markdown into segments marking fenced code blocks (` ``` ` / `~~~`)
 * and inline code spans (`` `...` ``) as protected so link & image rewriters
 * never corrupt code samples.
 */
function mapOutsideMarkdownCode(
  markdown: string,
  transform: (plainSegment: string) => string,
): string {
  const lines = markdown.split("\n");
  const outLines: string[] = [];
  let activeFenceChar: "`" | "~" | null = null;
  let activeFenceLen = 0;

  for (const line of lines) {
    const trimmedStart = line.replace(/^\s{0,3}/, "");
    if (!activeFenceChar) {
      const openMatch = /^(`{3,}|~{3,})/.exec(trimmedStart);
      if (openMatch) {
        activeFenceChar = openMatch[1][0] as "`" | "~";
        activeFenceLen = openMatch[1].length;
        outLines.push(line);
        continue;
      }
      // Split single line around inline code spans
      let result = "";
      let cursor = 0;
      const inlineCodeRe = /(`+)([^`]*?)\1/g;
      let match: RegExpExecArray | null;
      while ((match = inlineCodeRe.exec(line)) !== null) {
        if (match.index > cursor) {
          result += transform(line.slice(cursor, match.index));
        }
        result += match[0];
        cursor = match.index + match[0].length;
      }
      if (cursor < line.length) {
        result += transform(line.slice(cursor));
      }
      outLines.push(result);
    } else {
      outLines.push(line);
      const closeRe = new RegExp(
        `^${activeFenceChar}{${activeFenceLen},}\\s*$`,
      );
      if (closeRe.test(trimmedStart)) {
        activeFenceChar = null;
        activeFenceLen = 0;
      }
    }
  }

  return outLines.join("\n");
}

function extractPageLabelFromZoteroPdfUri(uri: string): string {
  const match = /[?&]page=([^&#\s]+)/i.exec(uri);
  if (!match) {
    return "";
  }
  try {
    return decodeURIComponent(match[1]).trim();
  } catch {
    return match[1].trim();
  }
}

function normalizeStrippedCitationLabel(rawLabel: string, uri: string): string {
  const trimmed = rawLabel.trim();
  if (!trimmed || /^zotero:\/\//i.test(trimmed)) {
    const page = extractPageLabelFromZoteroPdfUri(uri);
    return page ? `(p. ${page})` : "";
  }
  if (trimmed.startsWith("(") && trimmed.endsWith(")")) {
    return trimmed;
  }
  // If label already contains a parenthesized citation (e.g. "Figure (Wu et al., 2026, p. 3)"), keep as-is
  if (/\([^)]+\)/.test(trimmed)) {
    return trimmed;
  }
  // If label looks like a bare citation ("Author, 2026, p. 4" or "p. 12"), wrap in parentheses
  if (/(?:\bp\.?\s*\d+|\bpage\s*\d+|,\s*(?:19|20)\d{2}\b)/i.test(trimmed)) {
    return `(${trimmed})`;
  }
  return trimmed;
}

/**
 * Strips or preserves `zotero://open-pdf/...` deep links according to REQ-27 AC2.
 *
 * When `keepZoteroDeepLinks` is `false`:
 * - `[(Author, 2026, p. 3)](zotero://open-pdf/...)` -> `(Author, 2026, p. 3)`
 * - `[Author, 2026, p. 3](zotero://open-pdf/...)` -> `(Author, 2026, p. 3)`
 * - `[![Figure](assets/img.png)](zotero://open-pdf/...)` -> `![Figure](assets/img.png)`
 * - `<a href="zotero://open-pdf/...">label</a>` -> normalized plain citation
 * - `<zotero://open-pdf/...?page=5>` -> `(p. 5)`
 * - Code blocks and inline code spans remain completely untouched.
 */
export function transformZoteroDeepLinks(
  markdown: string,
  keepZoteroDeepLinks: boolean,
): string {
  if (keepZoteroDeepLinks || !markdown.includes("zotero://open-pdf/")) {
    return markdown;
  }

  return mapOutsideMarkdownCode(markdown, (segment) => {
    let out = segment;

    // 1. Linked images wrapping a zotero://open-pdf/... URI -> preserve inner Markdown image
    out = out.replace(
      /\[(!\[[^\]]*\]\([^)\s]+(?:\s+"[^"]*")?\))\]\((zotero:\/\/open-pdf\/[^)\s]+)(?:\s+"[^"]*")?\)/gi,
      (_full, innerImg: string) => innerImg,
    );

    // 2. Standard Markdown citation links [label](zotero://open-pdf/...)
    out = out.replace(
      /\[([^\]]*)\]\((zotero:\/\/open-pdf\/[^)\s]+)(?:\s+"[^"]*")?\)/gi,
      (_full, label: string, uri: string) =>
        normalizeStrippedCitationLabel(label, uri),
    );

    // 3. HTML anchor tags pointing to zotero://open-pdf/...
    out = out.replace(
      /<a\b[^>]*\bhref\s*=\s*(?:"(zotero:\/\/open-pdf\/[^"]+)"|'(zotero:\/\/open-pdf\/[^']+)')[^>]*>([\s\S]*?)<\/a>/gi,
      (_full, dqUri: string | undefined, sqUri: string | undefined, inner) => {
        const uri = dqUri ?? sqUri ?? "";
        const plainInner = String(inner ?? "").replace(/<[^>]+>/g, "");
        return normalizeStrippedCitationLabel(plainInner, uri);
      },
    );

    // 4. Bare angle-bracket autolinks <zotero://open-pdf/...>
    out = out.replace(
      /<(zotero:\/\/open-pdf\/[^>\s]+)>/gi,
      (_full, uri: string) => {
        const page = extractPageLabelFromZoteroPdfUri(uri);
        return page ? `(p. ${page})` : "";
      },
    );

    return out;
  });
}

function decodeBase64Bytes(base64: string): Uint8Array | null {
  try {
    const clean = base64.replace(/\s+/g, "");
    if (!clean) {
      return null;
    }
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export function parseImageDataUrl(
  dataUrl: string,
): ResolvedNoteImageBinary | null {
  const match =
    /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(
      dataUrl.trim(),
    );
  if (!match) {
    return null;
  }
  const rawMime = match[1].toLowerCase();
  const mimeType = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
  const bytes = decodeBase64Bytes(match[2]);
  if (!bytes || bytes.byteLength === 0) {
    return null;
  }
  return { mimeType, bytes };
}

function slugifyAssetStem(rawAlt?: string): string {
  const stem = String(rawAlt ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return stem && stem !== "image" ? stem : "image";
}

/**
 * Extracts all referenced `zotero://note-image/<KEY>` attachments from Markdown.
 */
export function extractMarkdownNoteImageKeys(markdown: string): string[] {
  const keys = new Set<string>();
  const re = /zotero:\/\/note-image\/([A-Za-z0-9]{4,32})/gi;
  mapOutsideMarkdownCode(markdown, (seg) => {
    let match: RegExpExecArray | null;
    while ((match = re.exec(seg)) !== null) {
      keys.add(match[1]);
    }
    return seg;
  });
  return Array.from(keys);
}

/**
 * Prepares a clean, portable Markdown export payload:
 * 1. Keeps or strips `zotero://open-pdf/...` deep links cleanly.
 * 2. Extracts embedded `zotero://note-image/<KEY>` attachments and inline
 *    `data:image/...` URIs into deterministic `assets/<filename>` entries and
 *    rewrites Markdown & HTML `<img>` paths to relative `assets/...` links.
 * 3. Optionally prepends parent item YAML frontmatter (`title`, `authors`,
 *    `year`, `doi`, `tags`).
 */
export function prepareMarkdownExport(params: {
  markdown: string;
  noteTitle?: string;
  metadata?: ExportFrontmatterMetadata | null;
  options: MarkdownExportOptions;
  resolvedImages?: ReadonlyMap<string, ResolvedNoteImageBinary>;
}): PreparedMarkdownExport {
  const { markdown, noteTitle, metadata, options, resolvedImages } = params;

  const normalizedMd = markdown.replace(/\r\n/g, "\n");
  const afterLinks = transformZoteroDeepLinks(
    normalizedMd,
    options.keepZoteroDeepLinks,
  );

  const assets: ExportEmbeddedImage[] = [];
  const assetBySourceKey = new Map<string, ExportEmbeddedImage>();
  const usedFileNames = new Set<string>();

  const registerAsset = (
    dedupKey: string,
    originalSrc: string,
    binary: ResolvedNoteImageBinary,
    altText?: string,
    attachmentKey?: string,
  ): ExportEmbeddedImage => {
    const existing = assetBySourceKey.get(dedupKey);
    if (existing) {
      return existing;
    }
    const ext = MIME_TO_EXT[binary.mimeType.toLowerCase()] ?? "png";
    const indexStr = String(assets.length + 1).padStart(2, "0");
    const stem = slugifyAssetStem(altText);
    const keySuffix = attachmentKey ? `-${attachmentKey}` : "";
    let candidate = `${stem}-${indexStr}${keySuffix}.${ext}`;
    let counter = 2;
    while (usedFileNames.has(candidate.toLowerCase())) {
      candidate = `${stem}-${indexStr}${keySuffix}-${counter}.${ext}`;
      counter += 1;
    }
    usedFileNames.add(candidate.toLowerCase());
    const entry: ExportEmbeddedImage = {
      originalSrc,
      attachmentKey,
      assetFileName: candidate,
      relativePath: `assets/${candidate}`,
      mimeType: binary.mimeType,
      bytes: binary.bytes,
    };
    assetBySourceKey.set(dedupKey, entry);
    assets.push(entry);
    return entry;
  };

  const resolveSrcToAsset = (
    src: string,
    altText?: string,
  ): ExportEmbeddedImage | null => {
    const trimmed = src.trim();
    const noteImgMatch = /^zotero:\/\/note-image\/([A-Za-z0-9]{4,32})$/i.exec(
      trimmed,
    );
    if (noteImgMatch) {
      const key = noteImgMatch[1];
      const binary = resolvedImages?.get(key);
      if (!binary) {
        return null;
      }
      return registerAsset(`key:${key}`, trimmed, binary, altText, key);
    }
    if (/^data:image\//i.test(trimmed)) {
      const parsed = parseImageDataUrl(trimmed);
      if (!parsed) {
        return null;
      }
      return registerAsset(`data:${trimmed}`, trimmed, parsed, altText);
    }
    return null;
  };

  const rewrittenBody = mapOutsideMarkdownCode(afterLinks, (segment) => {
    let out = segment;

    // Markdown image syntax: ![alt](src "optional title")
    out = out.replace(
      /!\[([^\]]*)\]\(((?:zotero:\/\/note-image\/[A-Za-z0-9]{4,32}|data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+))(\s+"[^"]*")?\)/gi,
      (full, alt: string, src: string, optTitle: string | undefined) => {
        const asset = resolveSrcToAsset(src, alt);
        if (!asset) {
          return full;
        }
        return `![${alt}](${asset.relativePath}${optTitle ?? ""})`;
      },
    );

    // Raw HTML <img ... src="..." ...>
    out = out.replace(
      /<img\b([^>]*?)\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')([^>]*)>/gi,
      (
        full,
        before: string,
        dqSrc: string | undefined,
        sqSrc: string | undefined,
        after: string,
      ) => {
        const src = dqSrc ?? sqSrc ?? "";
        const altMatch = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(
          `${before} ${after}`,
        );
        const alt = altMatch?.[1] ?? altMatch?.[2] ?? "";
        const asset = resolveSrcToAsset(src, alt);
        if (!asset) {
          return full;
        }
        return `<img${before}src="${asset.relativePath}"${after}>`;
      },
    );

    return out;
  });

  let finalMarkdown = rewrittenBody;
  if (
    options.includeYamlFrontmatter &&
    !hasLeadingYamlFrontmatter(finalMarkdown.trimStart())
  ) {
    const frontmatter = buildYamlFrontmatter(metadata, noteTitle);
    if (frontmatter) {
      finalMarkdown = `${frontmatter}${finalMarkdown.replace(/^\n+/, "")}`;
    }
  }

  if (finalMarkdown.length > 0 && !finalMarkdown.endsWith("\n")) {
    finalMarkdown += "\n";
  }

  return {
    markdown: finalMarkdown,
    assets,
  };
}

function buildMetadataHeaderHtml(
  metadata?: ExportFrontmatterMetadata | null,
): string {
  if (!metadata) {
    return "";
  }
  const rows: string[] = [];
  const authors = (metadata.authors ?? []).map((a) => a.trim()).filter(Boolean);
  if (authors.length > 0) {
    rows.push(
      `<span class="prism-export-meta-item"><strong>Authors:</strong> ${escapeHtmlText(authors.join(", "))}</span>`,
    );
  }
  const year = (metadata.year ?? "").trim();
  if (year) {
    rows.push(
      `<span class="prism-export-meta-item"><strong>Year:</strong> ${escapeHtmlText(year)}</span>`,
    );
  }
  const doi = (metadata.doi ?? "").trim();
  if (doi) {
    rows.push(
      `<span class="prism-export-meta-item"><strong>DOI:</strong> ${escapeHtmlText(doi)}</span>`,
    );
  }
  const tags = Array.from(
    new Set(
      (metadata.tags ?? [])
        .map((t) => t.trim())
        .filter((t) => Boolean(t) && !t.startsWith("_prism-notes-")),
    ),
  );
  const tagsHtml =
    tags.length > 0
      ? `<div class="prism-export-tags">${tags.map((t) => `<span class="prism-export-tag">#${escapeHtmlText(t)}</span>`).join("")}</div>`
      : "";

  if (rows.length === 0 && !tagsHtml) {
    return "";
  }
  const metaRowHtml =
    rows.length > 0
      ? `<div class="prism-export-meta-row">${rows.join("")}</div>`
      : "";
  return `<header class="prism-export-meta">${metaRowHtml}${tagsHtml}</header>`;
}

/**
 * Builds a complete, 100% offline, self-contained HTML5 document for either
 * standalone `.html` viewing or high-fidelity Gecko vector `.pdf` printing.
 */
export function buildStandaloneExportHtml(params: {
  title: string;
  renderedBodyHtml: string;
  metadata?: ExportFrontmatterMetadata | null;
  includeMetadataHeader?: boolean;
  mode: "html" | "pdf";
  katexCss?: string;
  typography?: ExportTypographyOptions;
}): string {
  const {
    title,
    renderedBodyHtml,
    metadata,
    includeMetadataHeader = true,
    mode,
    katexCss = "",
    typography,
  } = params;

  const safeTitle = escapeHtmlText((title || "Untitled Note").trim());
  const fontFamilyCss = resolveEditorFontFamilyCss(
    typography?.fontFamily ?? DEFAULT_TYPOGRAPHY.editorFontFamily,
  );
  const fontSizePx = clampEditorFontSize(
    typography?.fontSize ?? DEFAULT_TYPOGRAPHY.editorFontSize,
  );
  const lineHeight = clampEditorLineHeight(
    typography?.lineHeight ?? DEFAULT_TYPOGRAPHY.editorLineHeight,
  );
  const maxWidthPx = clampEditorMaxWidth(
    typography?.maxWidth ?? DEFAULT_TYPOGRAPHY.editorMaxWidth,
  );

  const hasExplicitTitleHeading =
    /<h1\b[^>]*class="[^"]*\bprism-note-title\b[^"]*"/i.test(renderedBodyHtml);
  const leadingH1Match = /^\s*<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(
    renderedBodyHtml,
  );
  const leadingH1PlainText = leadingH1Match
    ? leadingH1Match[1].replace(/<[^>]+>/g, "").trim()
    : "";
  const bodyStartsWithSameTitle =
    Boolean(leadingH1PlainText) &&
    leadingH1PlainText.toLowerCase() === title.trim().toLowerCase();
  const titleBlockHtml =
    !hasExplicitTitleHeading && !bodyStartsWithSameTitle && title.trim()
      ? `<h1 class="prism-note-title">${safeTitle}</h1>`
      : "";
  const metadataBlockHtml = includeMetadataHeader
    ? buildMetadataHeaderHtml(metadata)
    : "";

  const darkModeCss =
    mode === "html"
      ? `
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #1c1d20;
    --surface: #25272b;
    --border: rgba(255, 255, 255, 0.12);
    --text: #e6e7ea;
    --muted: #9aa0aa;
    --accent: #6c9eff;
    --accent-soft: rgba(108, 158, 255, 0.14);
    --code-bg: rgba(255, 255, 255, 0.06);
    --quote-bg: rgba(255, 255, 255, 0.04);
    --table-stripe: rgba(255, 255, 255, 0.03);
    --hljs-kw: #c792ea;
    --hljs-str: #c3e88d;
    --hljs-num: #f78c6c;
    --hljs-fn: #82aaff;
    --hljs-cmt: #7c8596;
  }
}`
      : "";

  const pdfRulesCss =
    mode === "pdf"
      ? `
@page {
  size: auto;
  margin: 15mm 16mm;
}
body {
  background: #ffffff;
  padding: 0;
}
.prism-export-page {
  max-width: none;
  margin: 0;
  padding: 0;
}`
      : `
@media print {
  @page {
    size: auto;
    margin: 15mm 16mm;
  }
  body {
    background: #ffffff !important;
    color: #181a1f !important;
    padding: 0 !important;
  }
  .prism-export-page {
    max-width: none !important;
    padding: 0 !important;
  }
}`;

  const baseCss = `
:root {
  --bg: #ffffff;
  --surface: #f6f7f9;
  --border: rgba(15, 23, 42, 0.12);
  --text: #181a1f;
  --muted: #5c6473;
  --accent: #2f62d6;
  --accent-soft: rgba(47, 98, 214, 0.1);
  --code-bg: rgba(15, 23, 42, 0.05);
  --quote-bg: rgba(15, 23, 42, 0.03);
  --table-stripe: rgba(15, 23, 42, 0.025);
  --hljs-kw: #7c3aed;
  --hljs-str: #15803d;
  --hljs-num: #c2410c;
  --hljs-fn: #1d4ed8;
  --hljs-cmt: #64748b;
}
${darkModeCss}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--bg);
  color: var(--text);
  font-family: ${fontFamilyCss};
  font-size: ${fontSizePx}px;
  line-height: ${lineHeight};
  -webkit-font-smoothing: antialiased;
  print-color-adjust: exact;
  -webkit-print-color-adjust: exact;
}
body {
  padding: 36px 24px 64px;
}
.prism-export-page {
  max-width: ${maxWidthPx}px;
  margin: 0 auto;
}
.prism-note-title {
  margin: 0 0 0.55em;
  padding-bottom: 0.35em;
  border-bottom: 1px solid var(--border);
  font-size: 2em;
  font-weight: 700;
  line-height: 1.25;
  letter-spacing: -0.015em;
}
.prism-export-meta {
  margin: 0 0 1.6em;
  padding: 10px 14px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface);
  font-size: 0.86em;
  color: var(--muted);
}
.prism-export-meta-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 18px;
}
.prism-export-meta-item strong {
  color: var(--text);
  font-weight: 600;
}
.prism-export-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 7px;
}
.prism-export-tag {
  display: inline-block;
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 0.9em;
  font-weight: 500;
}
h1, h2, h3, h4, h5, h6 {
  color: var(--text);
  font-weight: 650;
  line-height: 1.3;
  margin: 1.35em 0 0.5em;
  break-after: avoid;
  page-break-after: avoid;
}
h1 { font-size: 1.75em; }
h2 { font-size: 1.42em; padding-bottom: 0.25em; border-bottom: 1px solid var(--border); }
h3 { font-size: 1.2em; }
h4 { font-size: 1.06em; }
p { margin: 0.65em 0; }
a {
  color: var(--accent);
  text-decoration: underline;
  text-underline-offset: 2px;
}
hr {
  border: none;
  border-top: 1px solid var(--border);
  margin: 1.6em 0;
}
ul, ol {
  margin: 0.65em 0;
  padding-left: 1.6em;
}
li { margin: 0.22em 0; }
li.task-list-item {
  list-style: none;
  margin-left: -1.35em;
}
li.task-list-item input[type="checkbox"] {
  margin-right: 0.45em;
  vertical-align: middle;
}
blockquote {
  margin: 0.9em 0;
  padding: 0.55em 1em;
  border-left: 3.5px solid var(--accent);
  border-radius: 0 6px 6px 0;
  background: var(--quote-bg);
  break-inside: avoid;
}
blockquote.prism-annotation-colored {
  border-left-color: var(--prism-hl-color, var(--accent));
  background: color-mix(in srgb, var(--prism-hl-color, var(--accent)) 11%, transparent);
}
blockquote > :first-child { margin-top: 0; }
blockquote > :last-child { margin-bottom: 0; }
a.prism-annotation-citation-colored {
  display: inline-block;
  padding: 0 6px;
  border-radius: 4px;
  border: 1px solid color-mix(in srgb, var(--prism-hl-color, var(--accent)) 55%, transparent);
  background: color-mix(in srgb, var(--prism-hl-color, var(--accent)) 16%, transparent);
  color: var(--text);
  text-decoration: none;
  font-size: 0.9em;
}
code {
  font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
  font-size: 0.88em;
  padding: 0.14em 0.36em;
  border-radius: 4px;
  background: var(--code-bg);
}
.prism-code-block {
  margin: 1em 0;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface);
  overflow: hidden;
  break-inside: avoid;
}
.prism-code-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 5px 12px;
  border-bottom: 1px solid var(--border);
  font-size: 0.78em;
  font-weight: 600;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.prism-code-copy { display: none; }
pre {
  margin: 0;
  padding: 12px 14px;
  overflow-x: auto;
  background: var(--surface);
  border-radius: 6px;
  font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
  font-size: 0.86em;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}
pre code {
  padding: 0;
  background: transparent;
  font-size: inherit;
}
.hljs-keyword, .hljs-selector-tag, .hljs-built_in { color: var(--hljs-kw); font-weight: 500; }
.hljs-string, .hljs-attr, .hljs-template-variable { color: var(--hljs-str); }
.hljs-number, .hljs-literal { color: var(--hljs-num); }
.hljs-title, .hljs-function, .hljs-section { color: var(--hljs-fn); }
.hljs-comment, .hljs-quote { color: var(--hljs-cmt); font-style: italic; }
table {
  width: 100%;
  border-collapse: collapse;
  margin: 1em 0;
  font-size: 0.94em;
  break-inside: avoid;
}
th, td {
  padding: 7px 11px;
  border: 1px solid var(--border);
  text-align: left;
  vertical-align: top;
}
thead th {
  background: var(--surface);
  font-weight: 600;
}
tbody tr:nth-child(even) {
  background: var(--table-stripe);
}
.prism-align-left { text-align: left; }
.prism-align-center { text-align: center; }
.prism-align-right { text-align: right; }
img {
  max-width: 100%;
  height: auto;
  border-radius: 6px;
  break-inside: avoid;
}
.prism-figure-block {
  margin: 1em 0;
  text-align: center;
  break-inside: avoid;
}
.prism-figure-caption-link {
  display: inline-block;
  margin-top: 6px;
  font-size: 0.86em;
  color: var(--muted);
}
.prism-math-slot-display, .prism-export-math-display {
  margin: 0.9em 0;
  text-align: center;
  overflow-x: auto;
  break-inside: avoid;
}
.prism-diagram-slot, .prism-export-diagram {
  margin: 1em 0;
  padding: 12px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface);
  text-align: center;
  overflow-x: auto;
  break-inside: avoid;
}
.prism-diagram-slot svg, .prism-export-diagram svg {
  max-width: 100%;
  height: auto;
}
.prism-diag-node { fill: var(--bg); stroke: var(--muted); stroke-width: 1.5; }
.prism-diag-terminal { fill: var(--accent-soft); stroke: var(--accent); stroke-width: 1.5; }
.prism-diag-condition { fill: var(--surface); stroke: var(--accent); stroke-width: 1.5; }
.prism-diag-note { fill: var(--surface); stroke: var(--accent); stroke-width: 1.25; }
.prism-diag-edge { fill: none; stroke: var(--muted); stroke-width: 1.5; }
.prism-diag-edge-dashed { stroke-dasharray: 5 4; }
.prism-diag-edge-thick { stroke-width: 2.6; }
.prism-diag-subgraph { fill: color-mix(in srgb, var(--accent) 5%, transparent); stroke: var(--muted); stroke-width: 1.2; stroke-dasharray: 5 3; }
.prism-diag-subgraph-title { fill: var(--muted); font-size: 11px; font-weight: 600; }
.prism-diag-state-start { fill: var(--accent); }
.prism-diag-state-end-outer { fill: var(--bg); stroke: var(--accent); stroke-width: 2; }
.prism-diag-lifeline { stroke: var(--muted); stroke-width: 1.25; stroke-dasharray: 4 4; }
.prism-diag-arrow-head { fill: var(--muted); }
.prism-diag-arrow-open { fill: none; stroke: var(--muted); stroke-width: 1.6; }
.prism-diag-text { fill: var(--text); font-size: 13px; font-weight: 500; }
.prism-diag-text-sm { fill: var(--text); font-size: 12px; }
.prism-diag-edge-label { fill: var(--accent); font-size: 11.5px; font-weight: 600; }
.prism-diag-title { fill: var(--text); font-size: 14px; font-weight: 700; }
.prism-toc {
  margin: 1em 0;
  padding: 10px 14px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface);
  font-size: 0.92em;
}
.prism-toc-title {
  font-weight: 650;
  margin-bottom: 6px;
}
.prism-toc-list {
  margin: 0;
  padding-left: 1.2em;
}
.prism-toc-l2 { margin-left: 0.8em; }
.prism-toc-l3 { margin-left: 1.6em; }
.prism-toc-l4, .prism-toc-l5, .prism-toc-l6 { margin-left: 2.4em; }
details {
  margin: 0.9em 0;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface);
}
summary {
  cursor: pointer;
  font-weight: 600;
}
mark {
  padding: 0.05em 0.25em;
  border-radius: 3px;
  background: rgba(250, 204, 21, 0.38);
  color: inherit;
}
.prism-export-body img {
  display: inline-block;
}
.prism-export-embed-card {
  margin: 0.9em 0;
  padding: 10px 14px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface);
  font-size: 0.9em;
  break-inside: avoid;
}
.prism-export-embed-card-title {
  font-weight: 600;
  color: var(--text);
  margin-bottom: 3px;
}
.prism-export-embed-card a {
  word-break: break-all;
}
${pdfRulesCss}
`.trim();

  const katexStyleBlock = katexCss.trim()
    ? `\n    <style id="prism-katex-css">${katexCss}</style>`
    : "";

  return [
    "<!doctype html>",
    '<html lang="en">',
    "  <head>",
    '    <meta charset="utf-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `    <title>${safeTitle}</title>${katexStyleBlock}`,
    `    <style>${baseCss}</style>`,
    "  </head>",
    "  <body>",
    '    <article class="prism-export-page">',
    titleBlockHtml ? `      ${titleBlockHtml}` : "",
    metadataBlockHtml ? `      ${metadataBlockHtml}` : "",
    `      <main class="prism-export-body">${renderedBodyHtml}</main>`,
    "    </article>",
    "  </body>",
    "</html>",
    "",
  ]
    .filter(Boolean)
    .join("\n");
}
