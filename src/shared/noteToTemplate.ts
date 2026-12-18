export const DEFAULT_TEMPLATE_CATEGORIES = [
  "Academic",
  "Synthesis",
  "Study",
  "Engineering",
  "Writing",
  "Planning",
  "General",
] as const;

export interface StripPdfAnnotationsResult {
  markdown: string;
  strippedCount: number;
}

export interface SuggestedTemplateFields {
  name: string;
  category: string;
  description: string;
  headingCount: number;
  annotationCount: number;
}

const FENCE_OPEN_RE = /^\s{0,3}(`{3,}|~{3,})/;
const ATX_HEADING_RE = /^\s{0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const SETEXT_UNDERLINE_RE = /^\s{0,3}(?:={2,}|-{2,})\s*$/;
const BLOCKQUOTE_LINE_RE = /^\s{0,3}>/;
const ZOTERO_OPEN_PDF_RE =
  /zotero:\/\/open-pdf\/(?:library|groups\/\d+)\/items\/[A-Za-z0-9]+/i;
const DATA_ANNOTATION_RE = /\bdata-annotation\s*=/i;
const QUOTED_CITATION_RE =
  /(?:[“"「][^”"」]{4,}[”"」])[\s\S]*?\((?:[^()\n]{0,80},?\s*)?pp?\.\s*\d+(?:[–-]\d+)?\)/;

function isFenceClose(
  line: string,
  fenceChar: string,
  fenceLen: number,
): boolean {
  const trimmed = line.trim();
  if (trimmed.length < fenceLen) {
    return false;
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== fenceChar) {
      return false;
    }
  }
  return true;
}

function isConcretePdfAnnotationBlockquote(
  blockLines: readonly string[],
): boolean {
  const joined = blockLines.join("\n");
  if (ZOTERO_OPEN_PDF_RE.test(joined) || DATA_ANNOTATION_RE.test(joined)) {
    return true;
  }
  // Strip leading `>` markers to inspect the quoted prose for concrete page-cited excerpts
  const unwrapped = blockLines
    .map((line) => line.replace(/^\s{0,3}(?:>\s?)+/, ""))
    .join(" ")
    .trim();
  return QUOTED_CITATION_RE.test(unwrapped);
}

function isConcretePdfAnnotationLine(line: string): boolean {
  if (!ZOTERO_OPEN_PDF_RE.test(line) && !DATA_ANNOTATION_RE.test(line)) {
    return false;
  }
  // Never strip headings or markdown table rows that merely link to a PDF
  if (ATX_HEADING_RE.test(line) || /^\s*\|.*\|\s*$/.test(line)) {
    return false;
  }
  return true;
}

/**
 * Strips concrete Zotero PDF annotation blockquotes (and converted legacy
 * `zotero://open-pdf/...` annotation excerpts) while preserving headings,
 * structural callout prompts, checklists, tables, math, and fenced code blocks
 * (REQ-12 AC2).
 */
export function stripPdfAnnotationBlocks(
  rawMarkdown: string,
): StripPdfAnnotationsResult {
  const normalized = (rawMarkdown ?? "").replace(/\r\n?/g, "\n");
  if (!normalized.trim()) {
    return { markdown: "", strippedCount: 0 };
  }

  const lines = normalized.split("\n");
  const output: string[] = [];
  let strippedCount = 0;
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (inFence) {
      output.push(line);
      if (isFenceClose(line, fenceChar, fenceLen)) {
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
      }
      i += 1;
      continue;
    }

    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      inFence = true;
      fenceChar = fenceMatch[1][0];
      fenceLen = fenceMatch[1].length;
      output.push(line);
      i += 1;
      continue;
    }

    if (BLOCKQUOTE_LINE_RE.test(line)) {
      const blockLines: string[] = [];
      while (i < lines.length && BLOCKQUOTE_LINE_RE.test(lines[i])) {
        blockLines.push(lines[i]);
        i += 1;
      }
      if (isConcretePdfAnnotationBlockquote(blockLines)) {
        strippedCount += 1;
        // Drop redundant trailing blank line if we already have one directly before
        if (
          output.length > 0 &&
          output[output.length - 1].trim() === "" &&
          i < lines.length &&
          lines[i].trim() === ""
        ) {
          i += 1;
        }
      } else {
        output.push(...blockLines);
      }
      continue;
    }

    if (isConcretePdfAnnotationLine(line)) {
      strippedCount += 1;
      i += 1;
      if (
        output.length > 0 &&
        output[output.length - 1].trim() === "" &&
        i < lines.length &&
        lines[i].trim() === ""
      ) {
        i += 1;
      }
      continue;
    }

    output.push(line);
    i += 1;
  }

  const cleaned = output
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return {
    markdown: cleaned,
    strippedCount,
  };
}

function cleanInlineMarkdownForTitle(raw: string): string {
  return raw
    .replace(/\{\{[#/!^]?[^{}]*\}\}/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/[*_~`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function clampTitle(raw: string, maxLen = 64): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Counts headings and suggests initial Template Name, Category, and annotation
 * strip statistics from a note's Markdown content.
 */
export function deriveSuggestedTemplateFields(
  rawMarkdown: string,
  fallbackTitle?: string,
): SuggestedTemplateFields {
  const normalized = (rawMarkdown ?? "").replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let hasCodeFence = false;
  let headingCount = 0;
  let firstHeading = "";
  let firstPlainLine = "";
  const headingTexts: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (inFence) {
      if (isFenceClose(line, fenceChar, fenceLen)) {
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
      }
      continue;
    }

    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      inFence = true;
      fenceChar = fenceMatch[1][0];
      fenceLen = fenceMatch[1].length;
      hasCodeFence = true;
      continue;
    }

    const atxMatch = ATX_HEADING_RE.exec(line);
    if (atxMatch) {
      headingCount += 1;
      const cleaned = cleanInlineMarkdownForTitle(atxMatch[1]);
      if (cleaned) {
        headingTexts.push(cleaned);
        if (!firstHeading) {
          firstHeading = cleaned;
        }
      }
      continue;
    }

    if (
      line.trim().length > 0 &&
      i + 1 < lines.length &&
      SETEXT_UNDERLINE_RE.test(lines[i + 1]) &&
      !BLOCKQUOTE_LINE_RE.test(line)
    ) {
      headingCount += 1;
      const cleaned = cleanInlineMarkdownForTitle(line);
      if (cleaned) {
        headingTexts.push(cleaned);
        if (!firstHeading) {
          firstHeading = cleaned;
        }
      }
      i += 1;
      continue;
    }

    if (
      !firstPlainLine &&
      line.trim().length > 0 &&
      !BLOCKQUOTE_LINE_RE.test(line) &&
      !/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(line)
    ) {
      const cleaned = cleanInlineMarkdownForTitle(
        line.replace(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/, ""),
      );
      if (cleaned) {
        firstPlainLine = cleaned;
      }
    }
  }

  const { strippedCount } = stripPdfAnnotationBlocks(normalized);

  const cleanedFallback = fallbackTitle
    ? cleanInlineMarkdownForTitle(fallbackTitle)
    : "";
  const rawName =
    firstHeading ||
    cleanedFallback ||
    firstPlainLine ||
    "Untitled Note Template";
  const name = clampTitle(rawName, 64);

  const signalText = `${headingTexts.join(" ")} ${name}`.toLowerCase();
  let category = "General";
  if (
    strippedCount > 0 ||
    /\b(abstract|paper|literature|method|methodology|experiment|findings|hypothesis|review|citation|references|ablation|dataset|benchmark)\b/.test(
      signalText,
    )
  ) {
    category = "Academic";
  } else if (
    hasCodeFence ||
    /\b(rfc|architecture|api|debug|postmortem|codebase|algorithm|system|engineering|adr)\b/.test(
      signalText,
    )
  ) {
    category = "Engineering";
  } else if (
    /\b(cornell|lecture|seminar|cues|theorem|proof|study|flashcard|exam|feynman)\b/.test(
      signalText,
    )
  ) {
    category = "Study";
  } else if (
    /\b(meeting|agenda|sprint|weekly|journal|roadmap|action items|plan)\b/.test(
      signalText,
    )
  ) {
    category = "Planning";
  } else if (
    /\b(synthesis|matrix|compare|comparison|zettel|moc|concept map)\b/.test(
      signalText,
    )
  ) {
    category = "Synthesis";
  } else if (
    /\b(outline|thesis|proposal|manuscript|rebuttal|draft|section)\b/.test(
      signalText,
    )
  ) {
    category = "Writing";
  }

  return {
    name,
    category,
    description: "",
    headingCount,
    annotationCount: strippedCount,
  };
}

/**
 * Merges standard built-in categories with any custom categories already in the
 * user's template pool, deduplicated case-insensitively.
 */
export function mergeTemplateCategories(
  existingCategories: readonly string[] = [],
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const add = (cat: string): void => {
    const trimmed = cat.trim();
    if (!trimmed) {
      return;
    }
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(trimmed);
    }
  };
  for (const cat of DEFAULT_TEMPLATE_CATEGORIES) {
    add(cat);
  }
  for (const cat of existingCategories) {
    add(cat);
  }
  return result;
}
