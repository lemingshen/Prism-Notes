import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { isSafeExternalUrl } from "../../shared/ipc";
import type { LinkPreviewMetadata } from "../../shared/types";
import { activeEditBlockField } from "../livePreview";

const STANDALONE_URL_REGEX = /^https?:\/\/[^\s<>"'`]+$/i;

/**
 * Extracts a single standalone `http://` or `https://` URL from clipboard text.
 * Returns `null` if the clipboard contains multiple words, newlines, or non-http schemes.
 */
export function extractPastedStandaloneUrl(
  rawClipboardText: string,
): string | null {
  const trimmed = rawClipboardText.trim();
  if (!trimmed || trimmed.length > 2048 || /[\r\n\t ]/.test(trimmed)) {
    return null;
  }
  if (!STANDALONE_URL_REGEX.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

/**
 * Returns false if pasting at `pos` is inside a code block, inline code span,
 * explicit raw-source HTML block edit, or an existing link/attribute destination
 * like `[label](|)` or `src="|"`.
 */
export function shouldTriggerLinkPasteMenu(
  state: EditorState,
  pos: number,
): boolean {
  if (state.readOnly) {
    return false;
  }
  const activeBlock = state.field(activeEditBlockField, false);
  if (
    activeBlock &&
    activeBlock.explicit &&
    pos >= activeBlock.from &&
    pos <= activeBlock.to
  ) {
    return false;
  }

  const tree = syntaxTree(state);
  let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(
    pos,
    -1,
  );
  while (node) {
    const name = node.name;
    if (
      name === "FencedCode" ||
      name === "CodeBlock" ||
      name === "CodeText" ||
      name === "InlineCode" ||
      name === "HTMLBlock" ||
      name === "URL"
    ) {
      return false;
    }
    node = node.parent;
  }

  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  // Inside Markdown link destination `[text](|` or HTML attribute `href="|` / `src="|`
  if (/\]\([^)\s]*$/.test(before)) {
    return false;
  }
  if (/(?:href|src|poster)\s*=\s*["'][^"']*$/i.test(before)) {
    return false;
  }
  // Inside an unclosed inline backtick span on this line
  const backticks = before.match(/`/g);
  if (backticks && backticks.length % 2 === 1) {
    return false;
  }
  return true;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Builds a Notion-style inline Mention pill (`<a class="prism-link-mention">`).
 */
export function buildMentionSnippet(preview: LinkPreviewMetadata): string {
  const safeHref = escapeHtmlAttr(preview.url);
  const safeTitle = escapeHtmlText(
    preview.title || preview.siteName || preview.url,
  );
  const iconHtml =
    preview.favicon && isSafeExternalUrl(preview.favicon)
      ? `<img class="prism-mention-favicon" src="${escapeHtmlAttr(preview.favicon)}" alt="" width="14" height="14" />`
      : "";
  return `<a class="prism-link-mention" href="${safeHref}" title="${safeHref}">${iconHtml}<span class="prism-mention-title">${safeTitle}</span></a>`;
}

/**
 * Builds a Notion-style Bookmark card block (`<div class="prism-bookmark">`).
 * Formatted without interior blank lines so CommonMark, `markdown-it`, and
 * `findHtmlBlocks` all parse it as one balanced HTML block.
 */
export function buildBookmarkSnippet(preview: LinkPreviewMetadata): string {
  const safeHref = escapeHtmlAttr(preview.url);
  const safeTitle = escapeHtmlText(
    preview.title || preview.siteName || preview.url,
  );
  const safeSite = escapeHtmlText(preview.siteName || "");
  const safeDesc = preview.description
    ? escapeHtmlText(preview.description)
    : "";
  const safeUrlText = escapeHtmlText(preview.url);

  const lines: string[] = [
    '<div class="prism-bookmark">',
    `  <a class="prism-bookmark-link" href="${safeHref}">`,
  ];

  if (preview.image && isSafeExternalUrl(preview.image)) {
    lines.push(
      `    <div class="prism-bookmark-cover"><img src="${escapeHtmlAttr(preview.image)}" alt="${escapeHtmlAttr(preview.title || preview.siteName)}" /></div>`,
    );
  }

  lines.push('    <div class="prism-bookmark-body">');

  const faviconHtml =
    preview.favicon && isSafeExternalUrl(preview.favicon)
      ? `<img class="prism-bookmark-favicon" src="${escapeHtmlAttr(preview.favicon)}" alt="" width="16" height="16" />`
      : "";
  if (faviconHtml || safeSite) {
    lines.push(
      `      <div class="prism-bookmark-meta">${faviconHtml}<span class="prism-bookmark-site">${safeSite}</span></div>`,
    );
  }

  lines.push(`      <div class="prism-bookmark-title">${safeTitle}</div>`);
  if (safeDesc) {
    lines.push(`      <div class="prism-bookmark-desc">${safeDesc}</div>`);
  }
  lines.push(`      <div class="prism-bookmark-url">${safeUrlText}</div>`);
  lines.push("    </div>");
  lines.push("  </a>");
  lines.push("</div>");

  return lines.join("\n");
}

/**
 * Builds a clean embed `<iframe>` block using the normalized embed URL
 * (e.g. YouTube watch -> `/embed/`, Bilibili -> `player.bilibili.com`, etc.).
 */
export function buildEmbedSnippet(preview: LinkPreviewMetadata): string {
  const safeSrc = escapeHtmlAttr(preview.embedUrl || preview.url);
  const safeTitle = escapeHtmlAttr(
    preview.title || preview.siteName || "Embed",
  );
  const height = preview.embedKind === "video" ? "360" : "400";
  return `<iframe src="${safeSrc}" title="${safeTitle}" height="${height}" allowfullscreen></iframe>`;
}
