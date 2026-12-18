import MarkdownItCtor, { type MarkdownIt, type Token } from "markdown-it";
import footnote from "markdown-it-footnote";
import type { HeadingNode } from "../../shared/types";
import { EMOJI_SHORTCODE_REGEX, resolveShortcode } from "./emoji";
import { escapeHtml, highlightCode } from "./highlighter";
import { canRenderLatexAsMath } from "./math";
import { mathPlugin } from "./mathPlugin";
import { taskListPlugin } from "./taskList";

function extractInlinePlainText(inline?: Token): string {
  if (!inline || inline.type !== "inline") {
    return "";
  }
  const parts: string[] = [];
  for (const child of inline.children ?? []) {
    if (
      child.type === "text" ||
      child.type === "code_inline" ||
      child.type === "prism_math_inline"
    ) {
      parts.push(child.content);
    } else if (child.type === "softbreak" || child.type === "hardbreak") {
      parts.push(" ");
    }
  }
  return parts.join("").trim() || inline.content.trim();
}

export function slugifyHeading(text: string): string {
  const slug = text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
  return slug || "section";
}

function addTokenClass(token: Token, className: string): void {
  const existing = token.attrGet("class");
  if (existing === null || existing === "") {
    token.attrSet("class", className);
    return;
  }
  const existingStr = String(existing);
  if (!existingStr.split(/\s+/).includes(className)) {
    token.attrSet("class", `${existingStr} ${className}`);
  }
}

function createMarkdownIt(): MarkdownIt {
  const md = new MarkdownItCtor({
    html: true,
    linkify: true,
    typographer: false,
    breaks: false,
  });

  md.use(footnote);
  md.use(mathPlugin);
  md.use(taskListPlugin);

  // Inject deterministic heading IDs, source-line metadata, TOC expansion, and safe alignment classes
  md.core.ruler.after("prism-task-lists", "prism-metadata", (state) => {
    const slugCounts = new Map<string, number>();
    const tocHeadings: Array<{ id: string; level: number; text: string }> = [];

    for (let i = 0; i < state.tokens.length; i += 1) {
      const token = state.tokens[i];
      if (token.map && token.nesting >= 0 && token.level === 0) {
        token.attrSet("data-source-line", String(token.map[0]));
      }
      if (token.type === "heading_open") {
        const inline = state.tokens[i + 1];
        const headingText = extractInlinePlainText(inline);
        const baseSlug = slugifyHeading(headingText);
        const count = slugCounts.get(baseSlug) ?? 0;
        slugCounts.set(baseSlug, count + 1);
        const headingId = count === 0 ? baseSlug : `${baseSlug}-${count}`;
        token.attrSet("id", headingId);
        const levelNum = Number(token.tag.slice(1));
        if (levelNum >= 1 && levelNum <= 6 && headingText) {
          tocHeadings.push({
            id: headingId,
            level: levelNum,
            text: headingText,
          });
        }
      }
      // Translate GFM table cell text-align inline style into safe CSS classes
      // so strict DOMPurify FORBID_ATTR:["style"] preserves column alignment.
      if (token.type === "th_open" || token.type === "td_open") {
        const styleVal = String(token.attrGet("style") ?? "");
        const alignMatch = /text-align\s*:\s*(left|center|right)/i.exec(
          styleVal,
        );
        if (alignMatch) {
          addTokenClass(token, `prism-align-${alignMatch[1].toLowerCase()}`);
          if (token.attrs) {
            token.attrs = token.attrs.filter(([name]) => name !== "style");
          }
        }
      }
      // Expand :emoji:, :fa-*:, :editormd-logo: shortcodes inside inline text tokens
      if (token.type === "inline" && token.children) {
        for (const child of token.children) {
          if (child.type === "text" && child.content.includes(":")) {
            child.content = child.content.replace(
              EMOJI_SHORTCODE_REGEX,
              (full, code: string) => {
                const resolved = resolveShortcode(code);
                return resolved ? resolved.text : full;
              },
            );
          }
        }
      }
    }

    // Replace standalone [TOC] / [TOCM] paragraphs with a semantic <nav class="prism-toc">
    // and upgrade `![Figure ...](...)\n[Figure ...](zotero://open-pdf/...)` paragraphs into
    // stacked figure + clickable PDF caption blocks (`<br>` + semantic classes) so both
    // Zotero Native Editor/Sync and Split Preview display the caption cleanly beneath the image.
    for (let i = 0; i < state.tokens.length - 2; i += 1) {
      if (
        state.tokens[i].type === "paragraph_open" &&
        state.tokens[i + 1].type === "inline" &&
        state.tokens[i + 2].type === "paragraph_close"
      ) {
        const inlineTok = state.tokens[i + 1];
        const trimmed = inlineTok.content.trim();
        if (trimmed === "[TOC]" || trimmed === "[TOCM]") {
          const tocToken = new state.Token("prism_toc", "", 0);
          tocToken.meta = { headings: tocHeadings };
          state.tokens.splice(i, 3, tocToken);
          continue;
        }

        const children = inlineTok.children;
        if (children && children.length >= 4) {
          const significant = children.filter(
            (c) => !(c.type === "text" && !c.content.trim()),
          );
          if (
            significant.length >= 4 &&
            significant[0].type === "image" &&
            significant[1].type === "softbreak"
          ) {
            let linkIdx = 2;
            let closeIdx = significant.length - 1;
            if (
              significant[linkIdx]?.type === "em_open" &&
              significant[closeIdx]?.type === "em_close"
            ) {
              linkIdx += 1;
              closeIdx -= 1;
            }
            const linkOpen = significant[linkIdx];
            const linkClose = significant[closeIdx];
            const href = String(linkOpen?.attrGet("href") ?? "").trim();
            if (
              linkOpen?.type === "link_open" &&
              linkClose?.type === "link_close" &&
              /^zotero:\/\/open-pdf\//i.test(href)
            ) {
              // Convert softbreak to hardbreak (`<br>`) so image and caption stack cleanly
              significant[1].type = "hardbreak";
              significant[1].tag = "br";
              significant[1].nesting = 0;
              addTokenClass(state.tokens[i], "prism-figure-block");
              addTokenClass(linkOpen, "prism-figure-caption-link");
            }
          }
        }
      }
    }
  });

  md.renderer.rules.prism_toc = (tokens: Token[], idx: number) => {
    const items =
      (tokens[idx].meta?.headings as
        | Array<{
            id: string;
            level: number;
            text: string;
          }>
        | undefined) ?? [];
    if (items.length === 0) {
      return `<nav class="prism-toc" aria-label="Table of Contents"><div class="prism-toc-empty">No headings yet</div></nav>\n`;
    }
    const listHtml = items
      .map(
        (h) =>
          `<li class="prism-toc-item prism-toc-l${h.level}"><a href="#${escapeHtml(h.id)}">${escapeHtml(h.text)}</a></li>`,
      )
      .join("");
    return `<nav class="prism-toc" aria-label="Table of Contents"><div class="prism-toc-title">Table of Contents</div><ul class="prism-toc-list">${listHtml}</ul></nav>\n`;
  };

  // Render fenced code blocks, math fences, and diagram slots (`mermaid`, `flow`, `seq`)
  md.renderer.rules.fence = (tokens: Token[], idx: number) => {
    const token = tokens[idx];
    const rawInfo = token.info ? md.utils.unescapeAll(token.info).trim() : "";
    const langLabel = (rawInfo.split(/\s+/)[0] || "").toLowerCase();
    const sourceLineAttr = token.map
      ? ` data-source-line="${token.map[0]}"`
      : "";

    // Math fences (`math`, `katex`, math-only `latex`) -> inert KaTeX display slot
    if (
      langLabel === "math" ||
      langLabel === "katex" ||
      (langLabel === "latex" && canRenderLatexAsMath(token.content))
    ) {
      const tex = token.content.trim();
      return `<div class="prism-math-slot prism-math-slot-display" data-math-mode="display"${sourceLineAttr}>${escapeHtml(tex)}</div>\n`;
    }

    // Offline SVG diagram slots (`mermaid`, `flow`/`flowchart`, `seq`/`sequence`)
    if (
      langLabel === "mermaid" ||
      langLabel === "flow" ||
      langLabel === "flowchart" ||
      langLabel === "seq" ||
      langLabel === "sequence"
    ) {
      const diagKind =
        langLabel === "mermaid"
          ? "mermaid"
          : langLabel === "flow" || langLabel === "flowchart"
            ? "flow"
            : "seq";
      const src = token.content.trim();
      return `<div class="prism-diagram-slot" data-diagram-kind="${diagKind}"${sourceLineAttr}><pre><code>${escapeHtml(src)}</code></pre></div>\n`;
    }

    const { html, language } = highlightCode(token.content, langLabel);
    const langClass = language ? ` language-${escapeHtml(language)}` : "";
    const displayLang = escapeHtml(language ?? (langLabel || "text"));

    return [
      `<div class="prism-code-block"${sourceLineAttr}>`,
      `<div class="prism-code-header">`,
      `<span class="prism-code-lang">${displayLang}</span>`,
      `<button type="button" class="prism-code-copy" aria-label="Copy code">Copy</button>`,
      `</div>`,
      `<pre><code class="hljs${langClass}">${html}</code></pre>`,
      `</div>\n`,
    ].join("");
  };

  // Wrap tables in a responsive container for horizontal scrolling
  const defaultTableOpen =
    md.renderer.rules.table_open ||
    ((tokens, idx, options, _env, self) =>
      self.renderToken(tokens, idx, options));
  const defaultTableClose =
    md.renderer.rules.table_close ||
    ((tokens, idx, options, _env, self) =>
      self.renderToken(tokens, idx, options));

  md.renderer.rules.table_open = (tokens, idx, options, env, self) =>
    `<div class="prism-table-wrap">${defaultTableOpen(tokens, idx, options, env, self).trimEnd()}`;
  md.renderer.rules.table_close = (tokens, idx, options, env, self) =>
    `${defaultTableClose(tokens, idx, options, env, self).trimEnd()}</div>\n`;

  // Ensure external links carry safe rel attributes while keeping Zotero deep links intact
  const defaultLinkOpen =
    md.renderer.rules.link_open ||
    ((tokens, idx, options, _env, self) =>
      self.renderToken(tokens, idx, options));

  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const href = String(token.attrGet("href") ?? "");
    if (/^https?:\/\//i.test(href)) {
      token.attrSet("rel", "noopener noreferrer");
    }
    return defaultLinkOpen(tokens, idx, options, env, self);
  };

  return md;
}

const markdownEngine = createMarkdownIt();

export function renderMarkdownRawHtml(markdown: string): string {
  return markdownEngine.render(markdown);
}

export function extractHeadings(markdown: string): HeadingNode[] {
  const tokens = markdownEngine.parse(markdown, {});
  const headings: HeadingNode[] = [];
  const slugCounts = new Map<string, number>();

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.type !== "heading_open") {
      continue;
    }
    const levelNum = Number(token.tag.slice(1));
    if (levelNum < 1 || levelNum > 6) {
      continue;
    }
    const inline = tokens[i + 1];
    const text = extractInlinePlainText(inline);
    if (!text) {
      continue;
    }

    const baseSlug = slugifyHeading(text);
    const count = slugCounts.get(baseSlug) ?? 0;
    slugCounts.set(baseSlug, count + 1);
    const id = count === 0 ? baseSlug : `${baseSlug}-${count}`;
    const line = token.map?.[0] ?? 0;

    headings.push({
      id,
      level: levelNum as HeadingNode["level"],
      text,
      line,
    });
  }

  return headings;
}
