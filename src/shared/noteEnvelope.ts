export interface PreservedPrismEnvelope {
  version: string;
  htmlHash: string;
  encoding: string;
  title?: string;
  dataRaw: string;
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function unescapeAttr(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function readTagAttr(openTag: string, attrName: string): string | null {
  const escapedName = attrName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const doubleQuoted = new RegExp(
    `\\b${escapedName}\\s*=\\s*"([^"]*)"`,
    "i",
  ).exec(openTag);
  if (doubleQuoted) {
    return unescapeAttr(doubleQuoted[1]);
  }
  const singleQuoted = new RegExp(
    `\\b${escapedName}\\s*=\\s*'([^']*)'`,
    "i",
  ).exec(openTag);
  if (singleQuoted) {
    return unescapeAttr(singleQuoted[1]);
  }
  return null;
}

/**
 * Extracts the `.zotero-mdnote-root` + `.zotero-mdnote-raw[data-raw]` lossless
 * Markdown envelope from saved Zotero note HTML without requiring DOM APIs.
 * Returns `null` for plain/legacy Zotero HTML notes.
 */
export function extractPrismNoteEnvelope(
  html: string,
): PreservedPrismEnvelope | null {
  if (!html || !html.includes("zotero-mdnote-root")) {
    return null;
  }

  const rootOpenMatch =
    /<div\b[^>]*\bclass\s*=\s*(?:"[^"]*\bzotero-mdnote-root\b[^"]*"|'[^']*\bzotero-mdnote-root\b[^']*')[^>]*>/i.exec(
      html,
    );
  if (!rootOpenMatch) {
    return null;
  }

  const rawOpenMatch =
    /<div\b[^>]*\bclass\s*=\s*(?:"[^"]*\bzotero-mdnote-raw\b[^"]*"|'[^']*\bzotero-mdnote-raw\b[^']*')[^>]*>/i.exec(
      html,
    );
  if (!rawOpenMatch) {
    return null;
  }

  const dataRaw = readTagAttr(rawOpenMatch[0], "data-raw");
  if (!dataRaw) {
    return null;
  }

  const rootTag = rootOpenMatch[0];
  const version = readTagAttr(rootTag, "data-mdnote-version") || "1.0";
  const htmlHash =
    readTagAttr(rootTag, "data-mdnote-html-hash") ||
    readTagAttr(rootTag, "data-html-hash") ||
    "";
  const encoding =
    readTagAttr(rootTag, "data-mdnote-encoding") || "gzip-base64";
  const rawTitle = readTagAttr(rootTag, "data-mdnote-title");
  const title = rawTitle && rawTitle.trim() ? rawTitle.trim() : undefined;

  return {
    version,
    htmlHash,
    encoding,
    title,
    dataRaw,
  };
}

/**
 * Wraps HTML edited inside Zotero's Native ProseMirror editor back inside the
 * preserved `.zotero-mdnote-root` envelope so `decodeNoteHtml` detects the
 * intentional external edit as a recoverable `conflict` (preserving `data-raw`
 * and Diff/Restore) instead of losing raw Markdown and degrading to `legacy`.
 */
export function wrapNativeHtmlWithPrismEnvelope(
  nativeHtml: string,
  envelope: PreservedPrismEnvelope,
): string {
  if (!nativeHtml || nativeHtml.includes("zotero-mdnote-root")) {
    return nativeHtml;
  }
  const attrs: string[] = [
    `class="zotero-mdnote-root"`,
    `data-mdnote-version="${escapeAttr(envelope.version)}"`,
  ];
  if (envelope.htmlHash) {
    attrs.push(`data-mdnote-html-hash="${escapeAttr(envelope.htmlHash)}"`);
  }
  attrs.push(`data-mdnote-encoding="${escapeAttr(envelope.encoding)}"`);
  if (envelope.title) {
    attrs.push(`data-mdnote-title="${escapeAttr(envelope.title)}"`);
  }
  return [
    `<div ${attrs.join(" ")}>`,
    `<div class="zotero-mdnote-body">${nativeHtml}</div>`,
    `<div class="zotero-mdnote-raw" style="display:none;" data-raw="${escapeAttr(envelope.dataRaw)}"></div>`,
    `</div>`,
  ].join("");
}
