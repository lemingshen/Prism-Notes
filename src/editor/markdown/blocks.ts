import type { Text } from "@codemirror/state";
import { parseStandalonePdfCaptionLine } from "../../shared/pdfAnnotations";
import { findHtmlBlocks } from "./htmlBlocks";

export type MarkdownBlockKind =
  | "heading"
  | "paragraph"
  | "list-item"
  | "blockquote"
  | "code"
  | "diagram"
  | "math"
  | "table"
  | "html"
  | "image"
  | "hr"
  | "toc"
  | "footnote";

export interface MarkdownBlock {
  id: string;
  index: number;
  kind: MarkdownBlockKind;
  /** Inclusive 1-based start line number */
  startLine: number;
  /** Inclusive 1-based end line number */
  endLine: number;
  /** Document offset at start of `startLine` */
  from: number;
  /** Document offset at end of `endLine` */
  to: number;
  /** Short human-readable type badge (e.g. "H2", "Table", "Code") */
  typeLabel: string;
  /** Short preview text for drag ghost pill */
  previewText: string;
  /** True when the block renders as a card widget with an expandable raw source view */
  hasSourceToggle: boolean;
  /** Heading level (1-6) when `kind === "heading"` */
  headingLevel?: number;
}

export type TurnIntoTarget =
  | "paragraph"
  | "h1"
  | "h2"
  | "h3"
  | "bullet"
  | "numbered"
  | "todo"
  | "quote"
  | "code"
  | "math"
  | "details";

export type InsertBlockKind =
  | "paragraph"
  | "h1"
  | "h2"
  | "h3"
  | "bullet"
  | "numbered"
  | "todo"
  | "quote"
  | "code"
  | "table"
  | "math"
  | "mermaid"
  | "details"
  | "hr"
  | "toc";

export interface BlockChangeSpec {
  from: number;
  to: number;
  insert: string;
  /** Caret anchor after applying the change */
  selectionAnchor: number;
  /** Optional range of the affected block after the change (for highlight / source edit) */
  resultingBlockFrom: number;
  resultingBlockTo: number;
  /** Whether to open explicit source editing on the resulting block */
  openSourceEdit?: boolean;
}

const ATX_HEADING_REGEX = /^\s*(#{1,6})(?:\s+(.*)|\s*)$/;
const SETEXT_UNDERLINE_REGEX = /^\s*(=+|-+)\s*$/;
const HR_REGEX = /^\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
const TOC_REGEX = /^\s*\[TOCM?\]\s*$/;
const FENCE_OPEN_REGEX = /^\s*(`{3,}|~{3,})\s*([^\s`~]*)/;
const STANDALONE_MATH_REGEX = /^\s*\$\$(.+?)\$\$\s*$/;
const MATH_FENCE_REGEX = /^\s*\$\$\s*$/;
const TABLE_SEP_REGEX = /^\s*\|?[\s:|-]+\|[\s:|-]*$/;
const LIST_ITEM_REGEX = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/;
const TASK_ITEM_REGEX = /^(\s*)(?:[-*+]|\d+[.)])\s+\[([ xX])\](?:\s+(.*)|$)/;
const BLOCKQUOTE_REGEX = /^\s*>/;
const FOOTNOTE_DEF_REGEX = /^\[\^([^\s\]]+)\]:/;
const STANDALONE_IMAGE_REGEX =
  /^\s*(?:!\[(?:\\.|[^\]\\])*\]\([^)]+\)|\[!\[(?:\\.|[^\]\\])*\]\([^)]+\)\]\([^)]+\))\s*$/;
const INDENTED_CODE_REGEX = /^(?: {4}|\t)\S/;

const DIAGRAM_LANGS = new Set([
  "mermaid",
  "flow",
  "flowchart",
  "seq",
  "sequence",
]);
const MATH_LANGS = new Set(["math", "katex", "latex", "tex"]);

function truncatePreview(text: string, maxLen = 42): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (!collapsed) {
    return "";
  }
  if (collapsed.length <= maxLen) {
    return collapsed;
  }
  return `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
}

function getIndentWidth(line: string): number {
  let width = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === " ") {
      width += 1;
    } else if (ch === "\t") {
      width += 4;
    } else {
      break;
    }
  }
  return width;
}

function isStructuralKind(kind: MarkdownBlockKind): boolean {
  return (
    kind === "heading" ||
    kind === "code" ||
    kind === "diagram" ||
    kind === "math" ||
    kind === "table" ||
    kind === "html" ||
    kind === "blockquote" ||
    kind === "hr" ||
    kind === "toc" ||
    kind === "footnote"
  );
}

/**
 * Parses a CodeMirror `Text` document into ordered, non-overlapping top-level
 * Notion-style Markdown blocks. Every non-blank component (heading, paragraph
 * line, list item + indented subtree, table, code fence, math block, diagram,
 * blockquote, HTML/embed/bookmark block, image, divider, TOC, footnote) maps
 * to one coherent block.
 */
export function parseMarkdownBlocks(doc: Text): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const totalLines = doc.lines;

  // Pre-index balanced HTML blocks (`<iframe>`, `<details>`, HTML `<table>`,
  // `<div class="prism-bookmark">`, `<figure>`, `<video>`, `<!-- comments -->`, etc.)
  const htmlBlocks = findHtmlBlocks(doc);
  const htmlByStartLine = new Map<
    number,
    { endLine: number; from: number; to: number; tagName: string; kind: string }
  >();
  for (const hb of htmlBlocks) {
    const sLine = doc.lineAt(hb.from);
    const eLine = doc.lineAt(hb.to);
    htmlByStartLine.set(sLine.number, {
      endLine: eLine.number,
      from: sLine.from,
      to: eLine.to,
      tagName: hb.tagName,
      kind: hb.kind,
    });
  }

  let ln = 1;
  while (ln <= totalLines) {
    const line = doc.line(ln);
    const text = line.text;

    // Skip blank lines between blocks
    if (!text.trim()) {
      ln += 1;
      continue;
    }

    // 1. Balanced HTML blocks / embeds / bookmark cards / disclosure `<details>`
    const htmlHit = htmlByStartLine.get(ln);
    if (htmlHit) {
      const tag = htmlHit.tagName.toLowerCase();
      const rawSlice = doc.sliceString(htmlHit.from, htmlHit.to);
      let typeLabel = `<${tag}>`;
      let previewText = rawSlice;
      if (rawSlice.includes("prism-bookmark")) {
        typeLabel = "Bookmark";
        const titleMatch = /class="prism-bookmark-title"[^>]*>([^<]+)</i.exec(
          rawSlice,
        );
        previewText = titleMatch?.[1] ?? "Web Bookmark";
      } else if (tag === "iframe") {
        typeLabel = "Embed";
        const srcMatch = /src="([^"]+)"/i.exec(rawSlice);
        previewText = srcMatch?.[1] ?? "Embedded page";
      } else if (tag === "details") {
        typeLabel = "Toggle";
        const sumMatch = /<summary[^>]*>([^<]+)<\/summary>/i.exec(rawSlice);
        previewText = sumMatch?.[1] ?? "Toggle details";
      } else if (tag === "table") {
        typeLabel = "HTML Table";
        previewText = `${htmlHit.endLine - ln + 1} lines`;
      } else if (
        tag === "script" ||
        tag === "style" ||
        tag === "object" ||
        tag === "embed" ||
        tag === "form" ||
        tag === "svg"
      ) {
        typeLabel = "Sanitized";
        previewText = `Blocked <${tag}> HTML`;
      } else if (htmlHit.kind === "comment") {
        typeLabel = "Comment";
        previewText = rawSlice.replace(/^<!--|-->$/g, "").trim();
      }
      blocks.push({
        id: `b-${ln}-${htmlHit.from}`,
        index: blocks.length,
        kind: "html",
        startLine: ln,
        endLine: htmlHit.endLine,
        from: htmlHit.from,
        to: htmlHit.to,
        typeLabel,
        previewText: truncatePreview(previewText),
        hasSourceToggle: true,
      });
      ln = htmlHit.endLine + 1;
      continue;
    }

    // 2. Fenced code / diagram / math blocks (``` or ~~~)
    const fenceMatch = FENCE_OPEN_REGEX.exec(text);
    if (fenceMatch) {
      const fenceChars = fenceMatch[1];
      const fenceChar = fenceChars[0];
      const fenceLen = fenceChars.length;
      const lang = (fenceMatch[2] ?? "").toLowerCase();
      let endLn = ln;
      for (let k = ln + 1; k <= totalLines; k += 1) {
        endLn = k;
        const closeLine = doc.line(k).text.trim();
        if (
          closeLine.length >= fenceLen &&
          closeLine[0] === fenceChar &&
          new RegExp(`^\\${fenceChar}{${fenceLen},}$`).test(closeLine)
        ) {
          break;
        }
      }
      const endLineObj = doc.line(endLn);
      const isDiagram = DIAGRAM_LANGS.has(lang);
      const isMath = MATH_LANGS.has(lang);
      const kind: MarkdownBlockKind = isDiagram
        ? "diagram"
        : isMath
          ? "math"
          : "code";
      const typeLabel = isDiagram
        ? lang === "mermaid"
          ? "Mermaid"
          : "Diagram"
        : isMath
          ? "Math"
          : lang
            ? `Code · ${lang}`
            : "Code";
      const firstBodyLine =
        endLn > ln + 1
          ? doc.line(ln + 1).text.trim()
          : `${endLn - ln + 1} lines`;
      blocks.push({
        id: `b-${ln}-${line.from}`,
        index: blocks.length,
        kind,
        startLine: ln,
        endLine: endLn,
        from: line.from,
        to: endLineObj.to,
        typeLabel,
        previewText: truncatePreview(firstBodyLine || typeLabel),
        hasSourceToggle: true,
      });
      ln = endLn + 1;
      continue;
    }

    // 3. Multi-line `$$` display math block
    if (MATH_FENCE_REGEX.test(text)) {
      let closeLn = -1;
      for (let k = ln + 1; k <= totalLines; k += 1) {
        if (MATH_FENCE_REGEX.test(doc.line(k).text)) {
          closeLn = k;
          break;
        }
      }
      const endLn = closeLn !== -1 ? closeLn : ln;
      const endLineObj = doc.line(endLn);
      const bodyPreview =
        endLn > ln + 1 ? doc.line(ln + 1).text.trim() : "Equation";
      blocks.push({
        id: `b-${ln}-${line.from}`,
        index: blocks.length,
        kind: "math",
        startLine: ln,
        endLine: endLn,
        from: line.from,
        to: endLineObj.to,
        typeLabel: "Math",
        previewText: truncatePreview(bodyPreview || "Equation"),
        hasSourceToggle: true,
      });
      ln = endLn + 1;
      continue;
    }

    // 4. Standalone single-line `$$...$$` display math
    const singleMath = STANDALONE_MATH_REGEX.exec(text);
    if (singleMath) {
      blocks.push({
        id: `b-${ln}-${line.from}`,
        index: blocks.length,
        kind: "math",
        startLine: ln,
        endLine: ln,
        from: line.from,
        to: line.to,
        typeLabel: "Math",
        previewText: truncatePreview(singleMath[1]),
        hasSourceToggle: true,
      });
      ln += 1;
      continue;
    }

    // 5. Table of Contents (`[TOC]` / `[TOCM]`)
    if (TOC_REGEX.test(text)) {
      blocks.push({
        id: `b-${ln}-${line.from}`,
        index: blocks.length,
        kind: "toc",
        startLine: ln,
        endLine: ln,
        from: line.from,
        to: line.to,
        typeLabel: "TOC",
        previewText: "Table of Contents",
        hasSourceToggle: true,
      });
      ln += 1;
      continue;
    }

    // 6. GFM Pipe Table (header + separator + contiguous body rows)
    if (
      text.includes("|") &&
      ln < totalLines &&
      TABLE_SEP_REGEX.test(doc.line(ln + 1).text)
    ) {
      let endLn = ln + 1;
      while (endLn + 1 <= totalLines) {
        const nextText = doc.line(endLn + 1).text;
        if (!nextText.trim() || !nextText.includes("|")) {
          break;
        }
        endLn += 1;
      }
      const endLineObj = doc.line(endLn);
      const rowCount = endLn - ln;
      blocks.push({
        id: `b-${ln}-${line.from}`,
        index: blocks.length,
        kind: "table",
        startLine: ln,
        endLine: endLn,
        from: line.from,
        to: endLineObj.to,
        typeLabel: "Table",
        previewText: `${rowCount} ${rowCount === 1 ? "row" : "rows"}`,
        hasSourceToggle: true,
      });
      ln = endLn + 1;
      continue;
    }

    // 7. ATX Heading (`#` .. `######`)
    const atx = ATX_HEADING_REGEX.exec(text);
    if (atx) {
      const level = atx[1].length;
      blocks.push({
        id: `b-${ln}-${line.from}`,
        index: blocks.length,
        kind: "heading",
        startLine: ln,
        endLine: ln,
        from: line.from,
        to: line.to,
        typeLabel: `H${level}`,
        previewText: truncatePreview(atx[2] ?? `Heading ${level}`),
        hasSourceToggle: false,
        headingLevel: level,
      });
      ln += 1;
      continue;
    }

    // 8. Setext Heading (`Heading\n===` or `Heading\n---`)
    if (
      ln < totalLines &&
      !BLOCKQUOTE_REGEX.test(text) &&
      !LIST_ITEM_REGEX.test(text) &&
      !HR_REGEX.test(text)
    ) {
      const nextLine = doc.line(ln + 1);
      const setext = SETEXT_UNDERLINE_REGEX.exec(nextLine.text);
      if (setext) {
        const level = setext[1].startsWith("=") ? 1 : 2;
        blocks.push({
          id: `b-${ln}-${line.from}`,
          index: blocks.length,
          kind: "heading",
          startLine: ln,
          endLine: ln + 1,
          from: line.from,
          to: nextLine.to,
          typeLabel: `H${level}`,
          previewText: truncatePreview(text),
          hasSourceToggle: true,
          headingLevel: level,
        });
        ln += 2;
        continue;
      }
    }

    // 9. Horizontal Rule (`---`, `***`, `___`)
    if (HR_REGEX.test(text)) {
      blocks.push({
        id: `b-${ln}-${line.from}`,
        index: blocks.length,
        kind: "hr",
        startLine: ln,
        endLine: ln,
        from: line.from,
        to: line.to,
        typeLabel: "Divider",
        previewText: "Horizontal divider",
        hasSourceToggle: false,
      });
      ln += 1;
      continue;
    }

    // 10. Blockquote (contiguous `>` lines)
    if (BLOCKQUOTE_REGEX.test(text)) {
      let endLn = ln;
      while (
        endLn + 1 <= totalLines &&
        BLOCKQUOTE_REGEX.test(doc.line(endLn + 1).text)
      ) {
        endLn += 1;
      }
      const endLineObj = doc.line(endLn);
      const cleanQuote = text.replace(/^\s*(?:>\s?)+/, "").trim();
      blocks.push({
        id: `b-${ln}-${line.from}`,
        index: blocks.length,
        kind: "blockquote",
        startLine: ln,
        endLine: endLn,
        from: line.from,
        to: endLineObj.to,
        typeLabel: "Quote",
        previewText: truncatePreview(cleanQuote || "Blockquote"),
        hasSourceToggle: false,
      });
      ln = endLn + 1;
      continue;
    }

    // 11. List Item (+ any strictly-more-indented nested child lines)
    const listMatch = LIST_ITEM_REGEX.exec(text);
    if (listMatch) {
      const baseIndent = getIndentWidth(listMatch[1]);
      let endLn = ln;
      while (endLn + 1 <= totalLines) {
        const nextText = doc.line(endLn + 1).text;
        if (!nextText.trim()) {
          break;
        }
        const nextIndent = getIndentWidth(nextText);
        if (nextIndent > baseIndent) {
          endLn += 1;
        } else {
          break;
        }
      }
      const endLineObj = doc.line(endLn);
      const taskMatch = TASK_ITEM_REGEX.exec(text);
      const typeLabel = taskMatch
        ? "To-do"
        : /^\s*\d+[.)]\s+/.test(text)
          ? "Numbered"
          : "List";
      const preview = taskMatch ? (taskMatch[3] ?? "") : listMatch[2];
      blocks.push({
        id: `b-${ln}-${line.from}`,
        index: blocks.length,
        kind: "list-item",
        startLine: ln,
        endLine: endLn,
        from: line.from,
        to: endLineObj.to,
        typeLabel,
        previewText: truncatePreview(preview || typeLabel),
        hasSourceToggle: false,
      });
      ln = endLn + 1;
      continue;
    }

    // 12. Footnote definition (`[^label]: ...`)
    const fnMatch = FOOTNOTE_DEF_REGEX.exec(text);
    if (fnMatch) {
      let endLn = ln;
      while (endLn + 1 <= totalLines) {
        const nextText = doc.line(endLn + 1).text;
        if (!nextText.trim() || getIndentWidth(nextText) < 2) {
          break;
        }
        endLn += 1;
      }
      const endLineObj = doc.line(endLn);
      blocks.push({
        id: `b-${ln}-${line.from}`,
        index: blocks.length,
        kind: "footnote",
        startLine: ln,
        endLine: endLn,
        from: line.from,
        to: endLineObj.to,
        typeLabel: `Footnote [^${fnMatch[1]}]`,
        previewText: truncatePreview(
          text.replace(FOOTNOTE_DEF_REGEX, "").trim(),
        ),
        hasSourceToggle: false,
      });
      ln = endLn + 1;
      continue;
    }

    // 13. Indented 4-space code block (only when preceded by blank line or doc start)
    const prevBlank = ln === 1 || !doc.line(ln - 1).text.trim();
    if (prevBlank && INDENTED_CODE_REGEX.test(text)) {
      let endLn = ln;
      while (endLn + 1 <= totalLines) {
        const nextText = doc.line(endLn + 1).text;
        if (!nextText.trim()) {
          // Include blank line only if another indented line follows
          if (
            endLn + 2 <= totalLines &&
            INDENTED_CODE_REGEX.test(doc.line(endLn + 2).text)
          ) {
            endLn += 1;
            continue;
          }
          break;
        }
        if (INDENTED_CODE_REGEX.test(nextText)) {
          endLn += 1;
        } else {
          break;
        }
      }
      const endLineObj = doc.line(endLn);
      blocks.push({
        id: `b-${ln}-${line.from}`,
        index: blocks.length,
        kind: "code",
        startLine: ln,
        endLine: endLn,
        from: line.from,
        to: endLineObj.to,
        typeLabel: "Code",
        previewText: truncatePreview(text.trim()),
        hasSourceToggle: true,
      });
      ln = endLn + 1;
      continue;
    }

    // 14. Standalone Image / PDF Figure + Caption block (REQ-22 atomic grouping)
    if (STANDALONE_IMAGE_REGEX.test(text)) {
      const altMatch = /!\[((?:\\.|[^\]\\])*)\]/.exec(text);
      const nextCaption =
        ln + 1 <= totalLines
          ? parseStandalonePdfCaptionLine(doc.line(ln + 1).text)
          : null;
      const endLn = nextCaption ? ln + 1 : ln;
      const endLineObj = doc.line(endLn);
      const rawAlt = (altMatch?.[1] ?? "").replace(/\\([[\]])/g, "$1").trim();
      blocks.push({
        id: `b-${ln}-${line.from}`,
        index: blocks.length,
        kind: "image",
        startLine: ln,
        endLine: endLn,
        from: line.from,
        to: endLineObj.to,
        typeLabel: nextCaption ? "Figure" : "Image",
        previewText: truncatePreview(
          nextCaption?.label || rawAlt || (nextCaption ? "Figure" : "Image"),
        ),
        hasSourceToggle: false,
      });
      ln = endLn + 1;
      continue;
    }

    // 15. Paragraph block (individual Notion-like text line for 1:1 drag/edit/turn-into)
    blocks.push({
      id: `b-${ln}-${line.from}`,
      index: blocks.length,
      kind: "paragraph",
      startLine: ln,
      endLine: ln,
      from: line.from,
      to: line.to,
      typeLabel: "Text",
      previewText: truncatePreview(text),
      hasSourceToggle: false,
    });
    ln += 1;
  }

  return blocks;
}

export function findBlockAtLine(
  blocks: MarkdownBlock[],
  lineNumber: number,
): MarkdownBlock | null {
  for (const b of blocks) {
    if (lineNumber >= b.startLine && lineNumber <= b.endLine) {
      return b;
    }
  }
  return null;
}

export function findBlockAtPos(
  blocks: MarkdownBlock[],
  pos: number,
): MarkdownBlock | null {
  for (const b of blocks) {
    if (pos >= b.from && pos <= b.to) {
      return b;
    }
  }
  return null;
}

export function canTurnBlockInto(block: MarkdownBlock): boolean {
  return (
    block.kind === "paragraph" ||
    block.kind === "heading" ||
    block.kind === "list-item" ||
    block.kind === "blockquote" ||
    block.kind === "code" ||
    block.kind === "math"
  );
}

function chooseJoinSeparator(
  prevKind: MarkdownBlockKind,
  nextKind: MarkdownBlockKind,
  originalSep?: string,
): string {
  // Keep tight lists tight when two list items sit directly adjacent
  if (prevKind === "list-item" && nextKind === "list-item") {
    return originalSep && originalSep.includes("\n\n") ? "\n\n" : "\n";
  }
  // Keep single-line paragraphs tight if the author wrote them without blank lines
  if (
    prevKind === "paragraph" &&
    nextKind === "paragraph" &&
    originalSep === "\n"
  ) {
    return "\n";
  }
  if (isStructuralKind(prevKind) || isStructuralKind(nextKind)) {
    return "\n\n";
  }
  return originalSep && originalSep.length > 0 ? originalSep : "\n\n";
}

/**
 * Reorders `blocks[sourceIndex]` so it is placed before `targetSlotIndex`
 * (where `targetSlotIndex` is in `[0, blocks.length]`, measured against the
 * original `blocks` array). Returns `null` if the drop is a no-op.
 */
export function buildMoveBlockChange(
  doc: Text,
  blocks: MarkdownBlock[],
  sourceIndex: number,
  targetSlotIndex: number,
): BlockChangeSpec | null {
  if (
    sourceIndex < 0 ||
    sourceIndex >= blocks.length ||
    targetSlotIndex < 0 ||
    targetSlotIndex > blocks.length
  ) {
    return null;
  }
  // Dropping directly before or after the block's own position is a no-op
  if (targetSlotIndex === sourceIndex || targetSlotIndex === sourceIndex + 1) {
    return null;
  }

  const slices = blocks.map((b) => ({
    block: b,
    text: doc.sliceString(b.from, b.to),
  }));

  // Capture existing inter-block separators between untouched neighbors
  const originalSeps: string[] = [];
  for (let i = 0; i < blocks.length - 1; i += 1) {
    originalSeps.push(doc.sliceString(blocks[i].to, blocks[i + 1].from));
  }

  const reordered = slices.slice();
  const [moved] = reordered.splice(sourceIndex, 1);
  const adjustedInsert =
    targetSlotIndex > sourceIndex ? targetSlotIndex - 1 : targetSlotIndex;
  reordered.splice(adjustedInsert, 0, moved);

  const leadingText = doc.sliceString(0, blocks[0].from);
  const trailingText = doc.sliceString(
    blocks[blocks.length - 1].to,
    doc.length,
  );

  let built = leadingText;
  let movedFrom = 0;
  let movedTo = 0;

  for (let i = 0; i < reordered.length; i += 1) {
    if (i > 0) {
      const prevEntry = reordered[i - 1];
      const currEntry = reordered[i];
      // Preserve the exact original separator when two blocks were originally adjacent
      const wereAdjacent = prevEntry.block.index + 1 === currEntry.block.index;
      const sep = wereAdjacent
        ? originalSeps[prevEntry.block.index]
        : chooseJoinSeparator(
            prevEntry.block.kind,
            currEntry.block.kind,
            currEntry.block.kind === "paragraph" &&
              prevEntry.block.kind === "paragraph" &&
              originalSeps[Math.max(0, currEntry.block.index - 1)] === "\n"
              ? "\n"
              : undefined,
          );
      built += sep;
    }
    const startOffset = built.length;
    built += reordered[i].text;
    const endOffset = built.length;
    if (i === adjustedInsert) {
      movedFrom = startOffset;
      movedTo = endOffset;
    }
  }
  built += trailingText;

  return {
    from: 0,
    to: doc.length,
    insert: built,
    selectionAnchor: movedFrom,
    resultingBlockFrom: movedFrom,
    resultingBlockTo: movedTo,
  };
}

/**
 * Duplicates `block` immediately below itself with clean Markdown spacing.
 */
export function buildDuplicateBlockChange(
  doc: Text,
  block: MarkdownBlock,
): BlockChangeSpec {
  const raw = doc.sliceString(block.from, block.to);
  const sep = block.kind === "list-item" ? "\n" : "\n\n";
  const insert = `${sep}${raw}`;
  const newFrom = block.to + sep.length;
  const newTo = newFrom + raw.length;
  return {
    from: block.to,
    to: block.to,
    insert,
    selectionAnchor: newFrom,
    resultingBlockFrom: newFrom,
    resultingBlockTo: newTo,
  };
}

/**
 * Deletes `block` cleanly and collapses redundant surrounding blank lines.
 */
export function buildDeleteBlockChange(
  doc: Text,
  blocks: MarkdownBlock[],
  blockIndex: number,
): BlockChangeSpec | null {
  const block = blocks[blockIndex];
  if (!block) {
    return null;
  }

  if (blocks.length === 1) {
    return {
      from: 0,
      to: doc.length,
      insert: "",
      selectionAnchor: 0,
      resultingBlockFrom: 0,
      resultingBlockTo: 0,
    };
  }

  const prev = blockIndex > 0 ? blocks[blockIndex - 1] : null;
  const next = blockIndex < blocks.length - 1 ? blocks[blockIndex + 1] : null;

  if (!prev && next) {
    // Deleting the first block: also remove gap up to next block
    return {
      from: block.from,
      to: next.from,
      insert: "",
      selectionAnchor: block.from,
      resultingBlockFrom: block.from,
      resultingBlockTo: block.from,
    };
  }

  if (prev && !next) {
    // Deleting the last block: remove gap after previous block
    return {
      from: prev.to,
      to: block.to,
      insert: "",
      selectionAnchor: prev.to,
      resultingBlockFrom: prev.from,
      resultingBlockTo: prev.to,
    };
  }

  // Middle block: bridge `prev` and `next` cleanly
  const bridgeSep = chooseJoinSeparator(prev!.kind, next!.kind);
  return {
    from: prev!.to,
    to: next!.from,
    insert: bridgeSep,
    selectionAnchor: prev!.to + bridgeSep.length,
    resultingBlockFrom: prev!.to + bridgeSep.length,
    resultingBlockTo: prev!.to + bridgeSep.length,
  };
}

/**
 * Inserts a new Notion-style block directly below `block` (or at document end
 * when `block` is null).
 */
export function buildInsertBlockBelowChange(
  doc: Text,
  block: MarkdownBlock | null,
  kind: InsertBlockKind,
): BlockChangeSpec {
  let snippet = "";
  let caretOffset = 0;
  let openSourceEdit = false;

  switch (kind) {
    case "paragraph":
      snippet = "";
      caretOffset = 0;
      break;
    case "h1":
      snippet = "# ";
      caretOffset = snippet.length;
      break;
    case "h2":
      snippet = "## ";
      caretOffset = snippet.length;
      break;
    case "h3":
      snippet = "### ";
      caretOffset = snippet.length;
      break;
    case "bullet":
      snippet = "- ";
      caretOffset = snippet.length;
      break;
    case "numbered":
      snippet = "1. ";
      caretOffset = snippet.length;
      break;
    case "todo":
      snippet = "- [ ] ";
      caretOffset = snippet.length;
      break;
    case "quote":
      snippet = "> ";
      caretOffset = snippet.length;
      break;
    case "code":
      snippet = "```\n\n```";
      caretOffset = 4;
      openSourceEdit = true;
      break;
    case "table":
      snippet = "| Column 1 | Column 2 |\n| --- | --- |\n| Cell 1 | Cell 2 |";
      caretOffset = 2;
      openSourceEdit = true;
      break;
    case "math":
      snippet = "$$\n\n$$";
      caretOffset = 3;
      openSourceEdit = true;
      break;
    case "mermaid":
      snippet = "```mermaid\ngraph LR\n  A[Start] --> B[End]\n```";
      caretOffset = 11;
      openSourceEdit = true;
      break;
    case "details":
      snippet =
        "<details>\n<summary>Toggle title</summary>\n\nDetails content...\n\n</details>";
      caretOffset = 19;
      openSourceEdit = true;
      break;
    case "hr":
      snippet = "---";
      caretOffset = snippet.length;
      break;
    case "toc":
      snippet = "[TOC]";
      caretOffset = snippet.length;
      break;
  }

  if (!block) {
    const prefix =
      doc.length > 0 && !doc.sliceString(doc.length - 1).endsWith("\n")
        ? "\n\n"
        : "";
    const from = doc.length;
    const blockStart = from + prefix.length;
    return {
      from,
      to: from,
      insert: `${prefix}${snippet}`,
      selectionAnchor: blockStart + caretOffset,
      resultingBlockFrom: blockStart,
      resultingBlockTo: blockStart + snippet.length,
      openSourceEdit,
    };
  }

  const tightListInsert =
    block.kind === "list-item" &&
    (kind === "bullet" || kind === "numbered" || kind === "todo");
  const sep = tightListInsert ? "\n" : "\n\n";
  const blockStart = block.to + sep.length;
  return {
    from: block.to,
    to: block.to,
    insert: `${sep}${snippet}`,
    selectionAnchor: blockStart + caretOffset,
    resultingBlockFrom: blockStart,
    resultingBlockTo: blockStart + snippet.length,
    openSourceEdit,
  };
}

function extractPlainContentFromBlock(
  raw: string,
  kind: MarkdownBlockKind,
): string {
  const lines = raw.split("\n");
  if (kind === "heading") {
    if (lines.length === 2 && SETEXT_UNDERLINE_REGEX.test(lines[1])) {
      return lines[0].trim();
    }
    return raw.replace(/^\s*#{1,6}\s+/, "").trim();
  }
  if (kind === "blockquote") {
    return lines
      .map((l) => l.replace(/^\s*(?:>\s?)+/, ""))
      .join("\n")
      .trim();
  }
  if (kind === "list-item") {
    return lines
      .map((l, idx) =>
        idx === 0
          ? l
              .replace(/^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s*/, "")
              .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")
          : l.trimStart(),
      )
      .join("\n")
      .trim();
  }
  if (kind === "code") {
    if (FENCE_OPEN_REGEX.test(lines[0] ?? "")) {
      const inner = lines.slice(1, lines.length > 1 ? -1 : undefined);
      return inner.join("\n").trim();
    }
    return lines
      .map((l) => l.replace(/^(?: {4}|\t)/, ""))
      .join("\n")
      .trim();
  }
  if (kind === "math") {
    const single = STANDALONE_MATH_REGEX.exec(raw.trim());
    if (single) {
      return single[1].trim();
    }
    if (lines.length >= 2 && MATH_FENCE_REGEX.test(lines[0])) {
      const lastIsFence = MATH_FENCE_REGEX.test(lines[lines.length - 1]);
      return lines
        .slice(1, lastIsFence ? -1 : undefined)
        .join("\n")
        .trim();
    }
  }
  return raw.trim();
}

/**
 * Converts `block` into `target` Markdown type while preserving its text content.
 */
export function buildTurnBlockIntoChange(
  doc: Text,
  block: MarkdownBlock,
  target: TurnIntoTarget,
): BlockChangeSpec | null {
  if (!canTurnBlockInto(block)) {
    return null;
  }
  const raw = doc.sliceString(block.from, block.to);
  const plain = extractPlainContentFromBlock(raw, block.kind);
  const singleLine = plain.replace(/\s*\n\s*/g, " ").trim();
  const contentLines = plain ? plain.split("\n") : [""];

  let next = "";
  let openSourceEdit = false;

  switch (target) {
    case "paragraph":
      next = plain;
      break;
    case "h1":
      next = `# ${singleLine}`;
      break;
    case "h2":
      next = `## ${singleLine}`;
      break;
    case "h3":
      next = `### ${singleLine}`;
      break;
    case "bullet":
      next = contentLines.map((l) => `- ${l}`).join("\n");
      break;
    case "numbered":
      next = contentLines.map((l, idx) => `${idx + 1}. ${l}`).join("\n");
      break;
    case "todo":
      next = contentLines.map((l) => `- [ ] ${l}`).join("\n");
      break;
    case "quote":
      next = contentLines.map((l) => `> ${l}`).join("\n");
      break;
    case "code":
      next = `\`\`\`\n${plain}\n\`\`\``;
      openSourceEdit = !plain;
      break;
    case "math":
      next = `$$\n${plain}\n$$`;
      openSourceEdit = !plain;
      break;
    case "details": {
      const title = singleLine || "Toggle details";
      const body =
        contentLines.length > 1
          ? contentLines.slice(1).join("\n")
          : "Details...";
      next = `<details>\n<summary>${title}</summary>\n\n${body}\n\n</details>`;
      break;
    }
  }

  if (next === raw) {
    return null;
  }

  return {
    from: block.from,
    to: block.to,
    insert: next,
    selectionAnchor: block.from + next.length,
    resultingBlockFrom: block.from,
    resultingBlockTo: block.from + next.length,
    openSourceEdit,
  };
}
