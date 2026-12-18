import { BUILTIN_TEMPLATE_IDS } from "./builtinTemplates";
import type { NoteTemplate } from "./types";

/**
 * Bibliographic metadata extracted from a parent Zotero library item
 * (REQ-10 AC1). All fields are optional strings; missing fields resolve
 * cleanly without leaking raw `{{...}}` tokens.
 */
export interface ItemMetadataContext {
  title?: string;
  shortTitle?: string;
  authors?: string;
  firstAuthor?: string;
  year?: string;
  datePublished?: string;
  publicationTitle?: string;
  conferenceName?: string;
  doi?: string;
  url?: string;
  abstractNote?: string;
  tags?: string;
  citekey?: string;
  itemKey?: string;
}

export type ItemMetadataField = keyof ItemMetadataContext;

export const ITEM_METADATA_FIELDS: readonly ItemMetadataField[] = [
  "title",
  "shortTitle",
  "authors",
  "firstAuthor",
  "year",
  "datePublished",
  "publicationTitle",
  "conferenceName",
  "doi",
  "url",
  "abstractNote",
  "tags",
  "citekey",
  "itemKey",
] as const;

export interface TemplateRenderOptions {
  /** Parent bibliographic item metadata; omit or pass `null` for standalone notes. */
  item?: ItemMetadataContext | null;
  /**
   * Optional fallback text applied to item-specific variables when instantiating
   * as a standalone note (no parent item). Accepts either a single string used
   * for all missing item fields or a per-field map (REQ-10 AC2).
   */
  standaloneFallback?: string | Partial<Record<ItemMetadataField, string>>;
  /**
   * Fallback heading text used when `# {{title}}` has no parent title.
   * Defaults to `template.name`.
   */
  fallbackHeadingTitle?: string;
  /** Reference timestamp for `{{today}}` and `{{now}}`. */
  now?: Date;
  /**
   * When `true` and no parent item is provided (e.g. gallery structure previews),
   * keeps labeled lines inside conditional blocks (`- **Venue:** `) while still
   * dropping punctuation-only wrappers (` ()`). Defaults to `false` (strict
   * REQ-10 AC3 conditional stripping).
   */
  keepEmptyConditionalLabels?: boolean;
}

export interface RenderedTemplateResult {
  markdown: string;
  cursorOffset?: number;
}

const CURSOR_SENTINEL = "\uE000PRISM_CURSOR\uE000";
const EAT_NEXT_NL_SENTINEL = "\uE001PRISM_EAT_NEXT_NL\uE001";
const MAX_CONDITIONAL_PASSES = 12;

export function formatLocalDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatLocalDateTime(date: Date): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${formatLocalDate(date)} ${hh}:${mm}`;
}

function normalizeDoiValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "";
  }
  return trimmed
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .trim();
}

function escapeVariableForLineContext(
  value: string,
  linePrefixBeforeToken: string,
): string {
  if (!value) {
    return "";
  }
  const trimmedPrefix = linePrefixBeforeToken.trimStart();
  // Inside a Markdown table row: escape literal pipes and collapse newlines so columns stay intact
  if (trimmedPrefix.startsWith("|")) {
    return value.replace(/\r?\n+/g, " ").replace(/\|/g, "\\|");
  }
  // Inside a Markdown blockquote line: prefix continuation lines with the same `> ` prefix
  const quoteMatch = /^([ \t]*(?:>[ \t]*)+)/.exec(linePrefixBeforeToken);
  if (quoteMatch && value.includes("\n")) {
    const quotePrefix = quoteMatch[1];
    return value.replace(/\r?\n/g, (nl) => `${nl}${quotePrefix}`);
  }
  return value;
}

function normalizeFieldValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function buildRawVariableValues(
  item: ItemMetadataContext | null | undefined,
  now: Date,
): Record<string, string> {
  const values: Record<string, string> = {
    today: formatLocalDate(now),
    now: formatLocalDateTime(now),
  };
  for (const field of ITEM_METADATA_FIELDS) {
    values[field] = normalizeFieldValue(item?.[field]);
  }
  return values;
}

function getStandaloneFallbackValue(
  field: ItemMetadataField,
  fallback: TemplateRenderOptions["standaloneFallback"],
): string {
  if (!fallback) {
    return "";
  }
  if (typeof fallback === "string") {
    return fallback.trim();
  }
  return normalizeFieldValue(fallback[field]);
}

function buildDisplayVariableValues(
  rawValues: Record<string, string>,
  hasParentItem: boolean,
  standaloneFallback: TemplateRenderOptions["standaloneFallback"],
): Record<string, string> {
  if (hasParentItem || !standaloneFallback) {
    return rawValues;
  }
  const display: Record<string, string> = { ...rawValues };
  for (const field of ITEM_METADATA_FIELDS) {
    if (!display[field]) {
      display[field] = getStandaloneFallbackValue(field, standaloneFallback);
    }
  }
  return display;
}

function evaluateConditionalBlock(
  kind: "#" | "^",
  key: string,
  body: string,
  rawValues: Record<string, string>,
  keepEmptyLabels: boolean,
): { keep: boolean; content: string } {
  const value = rawValues[key] ?? "";
  const isTruthy = value.length > 0;
  const conditionMet = kind === "#" ? isTruthy : !isTruthy;

  if (conditionMet) {
    return { keep: true, content: body };
  }

  // Optional structure-preview mode: preserve labeled lines (e.g. `- **Venue:** `)
  // while still omitting pure punctuation wrappers (e.g. ` ()`).
  if (keepEmptyLabels && kind === "#") {
    const strippedBody = body
      .replace(/\{\{[a-zA-Z0-9_]+\}\}/g, "")
      .replace(CURSOR_SENTINEL, "");
    if (/[A-Za-z0-9\u4e00-\u9fff]/.test(strippedBody)) {
      return { keep: true, content: body };
    }
  }

  // Preserve cursor sentinel even if it was placed inside a falsy conditional block
  if (body.includes(CURSOR_SENTINEL)) {
    return { keep: true, content: CURSOR_SENTINEL };
  }
  return { keep: false, content: "" };
}

/**
 * Evaluates innermost `{{#field}}...{{/field}}` and `{{^field}}...{{/field}}`
 * blocks iteratively so nested conditionals (e.g. `{{#authors}}...{{#year}}...{{/year}}{{/authors}}`)
 * resolve cleanly without leaving blank lines behind omitted whole-line blocks.
 */
function evaluateConditionals(
  input: string,
  rawValues: Record<string, string>,
  keepEmptyLabels: boolean,
): string {
  // Matches whole-line standalone conditional blocks (consuming their trailing newline when falsy)
  const standaloneLineBlockRegex =
    /(^|\r?\n)[ \t]*\{\{([#^])([a-zA-Z0-9_]+)\}\}((?:(?!\{\{[#^]).)*?)\{\{\/\3\}\}[ \t]*(?=\r?\n|$)/s;
  // Matches inline or multi-line conditional blocks
  const inlineBlockRegex =
    /\{\{([#^])([a-zA-Z0-9_]+)\}\}((?:(?!\{\{[#^]).)*?)\{\{\/\2\}\}/s;

  let text = input;
  for (let pass = 0; pass < MAX_CONDITIONAL_PASSES; pass += 1) {
    let changed = false;

    // 1. Evaluate whole-line standalone conditionals first so falsy lines vanish cleanly
    const afterWholeLine = text.replace(
      new RegExp(standaloneLineBlockRegex.source, "gs"),
      (
        fullMatch,
        leadingNl: string,
        kind: "#" | "^",
        key: string,
        body: string,
        offset: number,
        whole: string,
      ) => {
        // Only treat as standalone line block when body doesn't span across a non-empty leading prefix
        const result = evaluateConditionalBlock(
          kind,
          key,
          body,
          rawValues,
          keepEmptyLabels,
        );
        changed = true;
        if (result.keep) {
          // For multi-line standalone blocks (`{{#key}}\n...\n{{/key}}`), strip
          // the wrapper-tag line breaks so rendered headings/lists align cleanly.
          let content = result.content;
          if (content.includes("\n")) {
            content = content.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
          }
          return `${leadingNl}${content}`;
        }
        // If at the very start of the document and followed by a newline, drop that trailing newline
        if (leadingNl === "" && offset === 0) {
          const afterEnd = whole.slice(offset + fullMatch.length);
          if (afterEnd.startsWith("\r\n") || afterEnd.startsWith("\n")) {
            return EAT_NEXT_NL_SENTINEL;
          }
        }
        // Otherwise omit `leadingNl` + entire block so no extra blank line remains
        return "";
      },
    );
    text = afterWholeLine.replace(
      new RegExp(`${EAT_NEXT_NL_SENTINEL}\\r?\\n?`, "g"),
      "",
    );

    // 2. Evaluate remaining inline / multi-line conditionals
    const afterInline = text.replace(
      new RegExp(inlineBlockRegex.source, "gs"),
      (_fullMatch, kind: "#" | "^", key: string, body: string) => {
        const result = evaluateConditionalBlock(
          kind,
          key,
          body,
          rawValues,
          keepEmptyLabels,
        );
        changed = true;
        return result.keep ? result.content : "";
      },
    );
    text = afterInline;

    if (!changed) {
      break;
    }
  }

  return text;
}

export interface RawCreatorEntry {
  firstName?: string;
  lastName?: string;
  name?: string;
  fieldMode?: number;
  creatorType?: string;
}

export interface RawItemMetadataSnapshot {
  key?: string;
  title?: string;
  shortTitle?: string;
  creators?: readonly RawCreatorEntry[];
  date?: string;
  year?: string;
  publicationTitle?: string;
  proceedingsTitle?: string;
  bookTitle?: string;
  websiteTitle?: string;
  blogTitle?: string;
  encyclopediaTitle?: string;
  dictionaryTitle?: string;
  seriesTitle?: string;
  conferenceName?: string;
  meetingName?: string;
  university?: string;
  repository?: string;
  doi?: string;
  url?: string;
  abstractNote?: string;
  extra?: string;
  tags?: readonly string[];
  /** Explicit citation key from Zotero 8 native field or Better BibTeX KeyManager. */
  citationKey?: string;
}

function formatCreatorName(creator: RawCreatorEntry): string {
  const first = normalizeFieldValue(creator.firstName);
  const last = normalizeFieldValue(creator.lastName);
  const single = normalizeFieldValue(creator.name);
  if (creator.fieldMode === 1) {
    return single || last || first;
  }
  const combined = [first, last].filter(Boolean).join(" ").trim();
  return combined || single;
}

function extractYearFromDateString(dateStr: string): string {
  const match = /\b(1[5-9]\d{2}|20\d{2}|21\d{2})\b/.exec(dateStr);
  return match ? match[1] : "";
}

function extractExtraLine(extra: string, label: string): string {
  if (!extra) {
    return "";
  }
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(
    `^[ \\t]*${escaped}[ \\t]*:[ \\t]*(.+?)[ \\t]*$`,
    "im",
  );
  const match = regex.exec(extra);
  return match ? match[1].trim() : "";
}

/**
 * Pure metadata normalizer turning a raw Zotero item field snapshot into a
 * normalized `ItemMetadataContext` covering all REQ-10 AC1 fields.
 */
export function extractItemMetadataFromSnapshot(
  snapshot: RawItemMetadataSnapshot,
): ItemMetadataContext {
  const allCreators = snapshot.creators ?? [];
  const primaryAuthors = allCreators.filter(
    (c) => (c.creatorType ?? "").toLowerCase() === "author",
  );
  const chosenCreators =
    primaryAuthors.length > 0 ? primaryAuthors : allCreators;
  const formattedCreators = chosenCreators
    .map(formatCreatorName)
    .filter((name) => name.length > 0);

  const datePublished = normalizeFieldValue(snapshot.date);
  const explicitYear = normalizeFieldValue(snapshot.year);
  const year =
    (/^\d{4}$/.test(explicitYear) ? explicitYear : "") ||
    extractYearFromDateString(explicitYear) ||
    extractYearFromDateString(datePublished);

  const extra = normalizeFieldValue(snapshot.extra);
  const doi = normalizeDoiValue(
    normalizeFieldValue(snapshot.doi) || extractExtraLine(extra, "DOI"),
  );

  const citekey =
    normalizeFieldValue(snapshot.citationKey) ||
    extractExtraLine(extra, "Citation Key");

  const publicationTitle =
    [
      snapshot.publicationTitle,
      snapshot.proceedingsTitle,
      snapshot.bookTitle,
      snapshot.websiteTitle,
      snapshot.blogTitle,
      snapshot.encyclopediaTitle,
      snapshot.dictionaryTitle,
      snapshot.seriesTitle,
      snapshot.conferenceName,
      snapshot.university,
      snapshot.repository,
    ]
      .map(normalizeFieldValue)
      .find((v) => v.length > 0) ?? "";

  const conferenceName =
    [snapshot.conferenceName, snapshot.proceedingsTitle, snapshot.meetingName]
      .map(normalizeFieldValue)
      .find((v) => v.length > 0) ?? "";

  const seenTags = new Set<string>();
  const uniqueTags: string[] = [];
  for (const rawTag of snapshot.tags ?? []) {
    const clean = normalizeFieldValue(rawTag);
    if (clean && !seenTags.has(clean)) {
      seenTags.add(clean);
      uniqueTags.push(clean);
    }
  }

  return {
    title: normalizeFieldValue(snapshot.title),
    shortTitle: normalizeFieldValue(snapshot.shortTitle),
    authors: formattedCreators.join(", "),
    firstAuthor: formattedCreators[0] ?? "",
    year,
    datePublished,
    publicationTitle,
    conferenceName,
    doi,
    url: normalizeFieldValue(snapshot.url),
    abstractNote: normalizeFieldValue(snapshot.abstractNote),
    tags: uniqueTags.join(", "),
    citekey,
    itemKey: normalizeFieldValue(snapshot.key),
  };
}

/**
 * Renders a Prism Notes template with dynamic bibliographic item metadata
 * interpolation, conditional Mustache blocks, standalone note fallbacks,
 * and exact `{{cursor}}` extraction (REQ-10 AC1–AC3).
 */
export function renderTemplate(
  template: Pick<NoteTemplate, "id" | "name" | "content">,
  options: TemplateRenderOptions = {},
): RenderedTemplateResult {
  const now = options.now ?? new Date();
  const hasParentItem = Boolean(
    options.item &&
    ITEM_METADATA_FIELDS.some(
      (field) => normalizeFieldValue(options.item?.[field]).length > 0,
    ),
  );
  const raw = template.content;

  // Blank Markdown Note without parent item title always leaves `# ` ready to type
  if (
    template.id === BUILTIN_TEMPLATE_IDS.BLANK_NOTE &&
    raw.trim() === "# {{title}}\n\n{{cursor}}" &&
    !normalizeFieldValue(options.item?.title)
  ) {
    return {
      markdown: "# ",
      cursorOffset: 2,
    };
  }

  const rawValues = buildRawVariableValues(options.item, now);
  const displayValues = buildDisplayVariableValues(
    rawValues,
    hasParentItem,
    options.standaloneFallback,
  );
  const keepEmptyLabels = Boolean(
    options.keepEmptyConditionalLabels && !hasParentItem,
  );

  // Protect `{{cursor}}` before any conditional/variable passes
  let text = raw.replace(/\{\{cursor\}\}/g, CURSOR_SENTINEL);

  // Evaluate conditional blocks against true (non-fallback) values so empty fields
  // never leave awkward blank labels (`{{#doi}}DOI: {{doi}}{{/doi}}` -> omitted)
  text = evaluateConditionals(text, rawValues, keepEmptyLabels);

  // Strip any dangling malformed/unmatched conditional tags BEFORE substituting
  // item metadata so literal `{{#...}}` inside a paper title/abstract stays intact
  text = text.replace(/\{\{[#^/][a-zA-Z0-9_]+\}\}/g, "");

  // When title is absent on a standalone note (and no explicit fallback for `title`),
  // resolve `# {{title}}` and `# Prefix: {{title}}` gracefully
  if (!displayValues.title) {
    const fallbackHeading =
      options.fallbackHeadingTitle?.trim() ||
      template.name.trim() ||
      "Untitled Note";
    text = text.replace(
      /^(#{1,6}[ \t]+)\{\{title\}\}([ \t]*)$/gm,
      (_m, hashes: string) => `${hashes}${fallbackHeading}`,
    );
    text = text.replace(
      /^(#{1,6}[ \t]+[^\n]+?):[ \t]*\{\{title\}\}([ \t]*)$/gm,
      "$1",
    );
  }

  // Substitute all known variables (context-aware for Markdown tables & blockquotes)
  // and gracefully strip any unknown `{{...}}` tokens
  text = text.replace(
    /\{\{([a-zA-Z0-9_]+)\}\}/g,
    (_match, key: string, offset: number, whole: string) => {
      const value = displayValues[key] ?? "";
      if (!value) {
        return "";
      }
      const lineStart = whole.lastIndexOf("\n", offset - 1) + 1;
      const linePrefix = whole.slice(lineStart, offset);
      return escapeVariableForLineContext(value, linePrefix);
    },
  );

  // Collapse runs of 3+ consecutive newlines caused by omitted multi-line blocks
  text = text.replace(/\n{3,}/g, "\n\n");

  const cursorIdx = text.indexOf(CURSOR_SENTINEL);
  if (cursorIdx === -1) {
    return { markdown: text };
  }
  return {
    markdown: text.split(CURSOR_SENTINEL).join(""),
    cursorOffset: cursorIdx,
  };
}
