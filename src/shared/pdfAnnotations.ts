import type { AnnotationPayload } from "./types";

export const ZOTERO_ANNOTATION_MIME = "zotero/annotation" as const;
export const X_ZOTERO_ANNOTATIONS_MIME = "text/x-zotero-annotations" as const;
export const DEFAULT_ANNOTATION_TEMPLATE =
  "> {{quote}} [({{citation}}, p. {{page}})]({{pdfLink}})";

export type PdfAnnotationType = AnnotationPayload["type"];

export interface ChromeBridgedDragMeta {
  hasAnnotationPayload: boolean;
  hasTextPayload: boolean;
  types: string[];
  timestamp: number;
}

export interface ChromeBridgedDropData {
  "zotero/annotation"?: string;
  "text/x-zotero-annotations"?: string;
  "text/html"?: string;
  "text/plain"?: string;
  "application/json"?: string;
  timestamp?: number;
}

export interface RawDropPayloadBundle {
  zoteroAnnotation?: string;
  xZoteroAnnotations?: string;
  html?: string;
  plainText?: string;
  jsonText?: string;
}

export type ParsedPdfDropResult =
  | {
      kind: "annotations";
      source:
        | "zotero/annotation"
        | "text/x-zotero-annotations"
        | "text/html"
        | "fallback-json";
      annotations: AnnotationPayload[];
    }
  | {
      kind: "raw-text";
      text: string;
    }
  | {
      kind: "none";
    };

export interface FormatPdfAnnotationOptions {
  annotationTemplate?: string;
  preserveHighlightColor?: boolean;
}

export const ZOTERO_ANNOTATION_COLORS: ReadonlyArray<{
  hex: string;
  name: string;
}> = [
  { hex: "#ffd400", name: "Yellow" },
  { hex: "#ff6666", name: "Red" },
  { hex: "#5fb236", name: "Green" },
  { hex: "#2ea8e5", name: "Blue" },
  { hex: "#a28ae5", name: "Purple" },
  { hex: "#e56eee", name: "Magenta" },
  { hex: "#f19837", name: "Orange" },
  { hex: "#aaaaaa", name: "Gray" },
];

export interface AnnotationTemplateVariableDescriptor {
  token: string;
  key:
    | "quote"
    | "comment"
    | "citation"
    | "page"
    | "color"
    | "colorName"
    | "tags"
    | "pdfLink";
  description: string;
}

export const ANNOTATION_TEMPLATE_VARIABLES: ReadonlyArray<AnnotationTemplateVariableDescriptor> =
  [
    {
      token: "{{quote}}",
      key: "quote",
      description: "Highlighted or underlined passage text",
    },
    {
      token: "{{comment}}",
      key: "comment",
      description: "Attached annotation comment (empty if none)",
    },
    {
      token: "{{citation}}",
      key: "citation",
      description: "Formatted bibliographic citation (e.g. Smith et al., 2025)",
    },
    {
      token: "{{page}}",
      key: "page",
      description: "Source PDF page number / label",
    },
    {
      token: "{{color}}",
      key: "color",
      description: "Zotero annotation hex color (e.g. #ffd400)",
    },
    {
      token: "{{colorName}}",
      key: "colorName",
      description: "Human-readable color name (e.g. Yellow, Red, Blue)",
    },
    {
      token: "{{tags}}",
      key: "tags",
      description: "Annotation hashtags (e.g. #key-finding #method)",
    },
    {
      token: "{{pdfLink}}",
      key: "pdfLink",
      description: "Clickable Zotero PDF deep link back to the annotation",
    },
  ];

export interface AnnotationTemplatePreset {
  id: string;
  label: string;
  template: string;
}

export const ANNOTATION_TEMPLATE_PRESETS: ReadonlyArray<AnnotationTemplatePreset> =
  [
    {
      id: "default",
      label: "Academic Quote",
      template: DEFAULT_ANNOTATION_TEMPLATE,
    },
    {
      id: "quote-comment",
      label: "Quote + Comment",
      template:
        "> {{quote}} [({{citation}}, p. {{page}})]({{pdfLink}})\n\n{{comment}}",
    },
    {
      id: "color-callout",
      label: "Color Callout",
      template:
        "> **[{{colorName}}]** {{quote}} [({{citation}}, p. {{page}})]({{pdfLink}})\n> {{comment}}\n> {{tags}}",
    },
    {
      id: "compact-bullet",
      label: "Compact Bullet",
      template:
        "- {{quote}} — [{{citation}}, p. {{page}}]({{pdfLink}}) {{tags}}",
    },
  ];

const DRAG_META_MAX_AGE_MS = 15000;

/**
 * Safely reads `DataTransfer.types` across Firefox 128+ / Zotero 8 (`readonly string[]`)
 * and legacy DOMStringList implementations without relying on removed `.contains()`.
 */
export function getDataTransferTypes(
  dataTransfer: DataTransfer | null | undefined,
): string[] {
  const rawTypes = dataTransfer?.types;
  if (!rawTypes) {
    return [];
  }
  const result: string[] = [];
  for (let i = 0; i < rawTypes.length; i += 1) {
    const t = rawTypes[i];
    if (typeof t === "string" && t.length > 0) {
      result.push(t);
    }
  }
  return result;
}

function isFreshDragMeta(
  dragMeta: ChromeBridgedDragMeta | null | undefined,
): dragMeta is ChromeBridgedDragMeta {
  if (!dragMeta || typeof dragMeta.timestamp !== "number") {
    return false;
  }
  return Math.abs(Date.now() - dragMeta.timestamp) <= DRAG_META_MAX_AGE_MS;
}

/**
 * Detects whether a drag event carries Zotero PDF annotation payloads, handling
 * Firefox 128+ / Zotero 8 `DataTransfer.types.includes(...)` semantics as well as
 * Chrome-bridged drag metadata for sandboxed `<iframe type="content">` hosts.
 */
export function hasPdfAnnotationDragTypes(
  dataTransfer: DataTransfer | null | undefined,
  dragMeta?: ChromeBridgedDragMeta | null,
): boolean {
  const types = getDataTransferTypes(dataTransfer);
  if (
    types.includes(ZOTERO_ANNOTATION_MIME) ||
    types.includes(X_ZOTERO_ANNOTATIONS_MIME)
  ) {
    return true;
  }
  if (isFreshDragMeta(dragMeta)) {
    if (
      dragMeta.hasAnnotationPayload ||
      dragMeta.types.includes(ZOTERO_ANNOTATION_MIME) ||
      dragMeta.types.includes(X_ZOTERO_ANNOTATIONS_MIME)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Classifies an external drag event for the editor drop cursor indicator.
 */
export function classifyExternalEditorDrag(
  dataTransfer: DataTransfer | null | undefined,
  dragMeta?: ChromeBridgedDragMeta | null,
): "annotation" | "text" | null {
  if (hasPdfAnnotationDragTypes(dataTransfer, dragMeta)) {
    return "annotation";
  }
  const types = getDataTransferTypes(dataTransfer);
  if (
    types.includes("text/plain") ||
    types.includes("text/html") ||
    types.includes("application/json") ||
    types.includes("text/unicode")
  ) {
    return "text";
  }
  if (isFreshDragMeta(dragMeta) && dragMeta.hasTextPayload) {
    return "text";
  }
  return null;
}

/**
 * Normalizes a CSS hex color (`#rgb`, `#rrggbb`, or bare `rrggbb`) into a
 * canonical lowercase `#rrggbb` string, returning `null` for invalid values.
 */
export function normalizeHighlightColorHex(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") {
    return null;
  }
  const clean = raw.trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{3}$/.test(clean)) {
    return `#${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`;
  }
  if (/^[0-9a-f]{6}$/.test(clean)) {
    return `#${clean}`;
  }
  return null;
}

function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = hex.slice(1);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

export function getAnnotationColorName(hex?: string): string {
  if (!hex) {
    return "";
  }
  const normalized = normalizeHighlightColorHex(hex);
  if (!normalized) {
    return hex.trim().toLowerCase();
  }
  const exact = ZOTERO_ANNOTATION_COLORS.find((c) => c.hex === normalized);
  if (exact) {
    return exact.name;
  }
  // Match near-standard highlight hues (e.g. external PDF readers) cleanly
  const [r, g, b] = hexToRgbTuple(normalized);
  let bestName = "";
  let bestDist = 92;
  for (const preset of ZOTERO_ANNOTATION_COLORS) {
    const [pr, pg, pb] = hexToRgbTuple(preset.hex);
    const dist = Math.hypot(r - pr, g - pg, b - pb);
    if (dist < bestDist) {
      bestDist = dist;
      bestName = preset.name;
    }
  }
  return bestName || normalized;
}

export function parseZoteroAttachmentUri(uri?: string): {
  libraryType: "library" | "group";
  groupId?: number;
  attachmentKey: string;
  pageLabel?: string;
  annotationKey?: string;
} | null {
  if (!uri || typeof uri !== "string") {
    return null;
  }
  const trimmed = uri.trim();
  if (!trimmed) {
    return null;
  }

  // Standard Zotero item URIs:
  //   http://zotero.org/users/12345/items/ABCD1234
  //   http://zotero.org/users/local/xyz/items/ABCD1234
  //   http://zotero.org/groups/98765/items/ABCD1234
  const groupItemMatch = /\/groups\/(\d+)\/items\/([A-Za-z0-9]{6,16})\b/i.exec(
    trimmed,
  );
  if (groupItemMatch) {
    const groupId = Number.parseInt(groupItemMatch[1], 10);
    return {
      libraryType: "group",
      groupId: Number.isFinite(groupId) ? groupId : undefined,
      attachmentKey: groupItemMatch[2].toUpperCase(),
      ...extractDeepLinkQueryParams(trimmed),
    };
  }

  const userItemMatch =
    /\/(?:users\/[^/]+|library)\/items\/([A-Za-z0-9]{6,16})\b/i.exec(trimmed);
  if (userItemMatch) {
    return {
      libraryType: "library",
      attachmentKey: userItemMatch[1].toUpperCase(),
      ...extractDeepLinkQueryParams(trimmed),
    };
  }

  return null;
}

function extractDeepLinkQueryParams(uri: string): {
  pageLabel?: string;
  annotationKey?: string;
} {
  const qIndex = uri.indexOf("?");
  if (qIndex === -1) {
    return {};
  }
  try {
    const params = new URLSearchParams(uri.slice(qIndex + 1));
    const pageLabel = params.get("page")?.trim() || undefined;
    const annotationKey = params.get("annotation")?.trim() || undefined;
    return { pageLabel, annotationKey };
  } catch {
    return {};
  }
}

function normalizeAnnotationType(
  rawType: unknown,
  hints: { hasImage: boolean; hasQuote: boolean; hasComment: boolean },
): PdfAnnotationType {
  const lowered =
    typeof rawType === "string" ? rawType.trim().toLowerCase() : "";
  if (lowered === "highlight") {
    return "highlight";
  }
  if (lowered === "underline") {
    return "underline";
  }
  if (
    lowered === "note" ||
    lowered === "text" ||
    lowered === "sticky" ||
    lowered === "comment"
  ) {
    return "note";
  }
  if (
    lowered === "image" ||
    lowered === "ink" ||
    lowered === "area" ||
    lowered === "snapshot"
  ) {
    return "image";
  }
  if (hints.hasImage) {
    return "image";
  }
  if (hints.hasComment && !hints.hasQuote) {
    return "note";
  }
  return "highlight";
}

function normalizeColor(raw: unknown): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return undefined;
}

function normalizeTags(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) {
    return undefined;
  }
  const tags: string[] = [];
  for (const entry of raw) {
    if (typeof entry === "string") {
      const t = entry.trim();
      if (t) {
        tags.push(t);
      }
    } else if (
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as { name?: unknown }).name === "string"
    ) {
      const t = ((entry as { name: string }).name ?? "").trim();
      if (t) {
        tags.push(t);
      }
    }
  }
  return tags.length > 0 ? tags : undefined;
}

function sanitizeImageDataUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim();
  if (
    /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(
      trimmed,
    )
  ) {
    return trimmed;
  }
  return undefined;
}

function extractCitationLabelFromItemData(
  rawItemData: unknown,
): string | undefined {
  if (typeof rawItemData !== "object" || rawItemData === null) {
    return undefined;
  }
  const data = rawItemData as Record<string, unknown>;
  const authors = Array.isArray(data.author) ? data.author : [];
  let authorPart = "";
  const familyNames: string[] = [];
  for (const a of authors) {
    if (typeof a === "object" && a !== null) {
      const rec = a as Record<string, unknown>;
      const family =
        typeof rec.family === "string" && rec.family.trim()
          ? rec.family.trim()
          : typeof rec.literal === "string" && rec.literal.trim()
            ? rec.literal.trim()
            : "";
      if (family) {
        familyNames.push(family);
      }
    }
  }
  if (familyNames.length === 1) {
    authorPart = familyNames[0];
  } else if (familyNames.length === 2) {
    authorPart = `${familyNames[0]} & ${familyNames[1]}`;
  } else if (familyNames.length >= 3) {
    authorPart = `${familyNames[0]} et al.`;
  }

  let yearPart = "";
  const issued = data.issued as
    | { "date-parts"?: unknown[][]; raw?: unknown; literal?: unknown }
    | undefined;
  if (issued) {
    const dp = issued["date-parts"];
    if (Array.isArray(dp) && Array.isArray(dp[0]) && dp[0][0] !== undefined) {
      yearPart = String(dp[0][0]).trim();
    } else if (typeof issued.raw === "string") {
      const m = /\b(1[5-9]\d{2}|20\d{2}|21\d{2})\b/.exec(issued.raw);
      if (m) yearPart = m[1];
    } else if (typeof issued.literal === "string") {
      const m = /\b(1[5-9]\d{2}|20\d{2}|21\d{2})\b/.exec(issued.literal);
      if (m) yearPart = m[1];
    }
  }

  if (authorPart && yearPart) {
    return `${authorPart}, ${yearPart}`;
  }
  if (authorPart) {
    return authorPart;
  }
  if (typeof data.title === "string" && data.title.trim()) {
    const title = data.title.trim();
    return title.length > 48 ? `${title.slice(0, 47).trimEnd()}…` : title;
  }
  return undefined;
}

function stripOuterQuotes(text: string): string {
  const trimmed = text.trim();
  if (
    (trimmed.startsWith("“") && trimmed.endsWith("”")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("«") && trimmed.endsWith("»"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function stripOuterParens(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith("(") && trimmed.endsWith(")")) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Strips trailing `, p. 12` / `, pp. 12-13` locator suffixes from a formatted
 * Zotero citation label so our template's `, p. {{page}}` never duplicates page numbers.
 */
export function cleanCitationBaseLabel(raw: string): string {
  const stripped = stripOuterParens(raw).trim();
  return stripped.replace(/,\s*pp?\.\s*[^,)]+$/i, "").trim();
}

function isAnnotationLikeObject(obj: unknown): obj is Record<string, unknown> {
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
    return false;
  }
  const rec = obj as Record<string, unknown>;
  const hasOriginMeta =
    typeof rec.attachmentItemID === "number" ||
    typeof rec.attachmentItemId === "number" ||
    typeof rec.attachmentKey === "string" ||
    typeof rec.attachmentURI === "string" ||
    typeof rec.attachmentUri === "string" ||
    typeof rec.annotationKey === "string" ||
    typeof rec.pdfLink === "string" ||
    (typeof rec.position === "object" && rec.position !== null);
  const hasAnnotationShape =
    typeof rec.type === "string" ||
    typeof rec.annotationType === "string" ||
    typeof rec.text === "string" ||
    typeof rec.quote === "string" ||
    typeof rec.comment === "string" ||
    typeof rec.image === "string" ||
    typeof rec.imageDataUrl === "string" ||
    typeof rec.pageLabel === "string" ||
    typeof rec.pageIndex === "number";
  return hasOriginMeta && hasAnnotationShape;
}

export function normalizeRawAnnotationRecord(
  raw: Record<string, unknown>,
  fallback?: {
    quote?: string;
    comment?: string;
    citationLabel?: string;
    typeHint?: string;
    imageDataUrl?: string;
    imageSrc?: string;
  },
): AnnotationPayload | null {
  const attachmentUri =
    typeof raw.attachmentURI === "string"
      ? raw.attachmentURI.trim()
      : typeof raw.attachmentUri === "string"
        ? raw.attachmentUri.trim()
        : typeof raw.uri === "string"
          ? raw.uri.trim()
          : typeof raw.pdfLink === "string"
            ? raw.pdfLink.trim()
            : undefined;

  const parsedUri = parseZoteroAttachmentUri(attachmentUri);

  const rawAttachmentItemId =
    typeof raw.attachmentItemID === "number" &&
    Number.isFinite(raw.attachmentItemID)
      ? raw.attachmentItemID
      : typeof raw.attachmentItemId === "number" &&
          Number.isFinite(raw.attachmentItemId)
        ? raw.attachmentItemId
        : undefined;

  const rawGroupId =
    typeof raw.groupId === "number" && Number.isFinite(raw.groupId)
      ? raw.groupId
      : typeof raw.groupID === "number" && Number.isFinite(raw.groupID)
        ? raw.groupID
        : parsedUri?.groupId;

  const libraryType: "library" | "group" =
    raw.libraryType === "group" ||
    (rawGroupId !== undefined && rawGroupId > 0) ||
    parsedUri?.libraryType === "group"
      ? "group"
      : "library";

  const attachmentKey =
    typeof raw.attachmentKey === "string" && raw.attachmentKey.trim()
      ? raw.attachmentKey.trim()
      : (parsedUri?.attachmentKey ?? "");

  const annotationKey =
    typeof raw.annotationKey === "string" && raw.annotationKey.trim()
      ? raw.annotationKey.trim()
      : typeof raw.id === "string" && raw.id.trim()
        ? raw.id.trim()
        : typeof raw.key === "string" && raw.key.trim()
          ? raw.key.trim()
          : (parsedUri?.annotationKey ?? "");

  const position =
    typeof raw.position === "object" && raw.position !== null
      ? (raw.position as Record<string, unknown>)
      : null;

  const rawPageIndex =
    typeof raw.pageIndex === "number" && Number.isFinite(raw.pageIndex)
      ? raw.pageIndex
      : typeof position?.pageIndex === "number" &&
          Number.isFinite(position.pageIndex)
        ? position.pageIndex
        : undefined;

  const citationItem =
    typeof raw.citationItem === "object" && raw.citationItem !== null
      ? (raw.citationItem as Record<string, unknown>)
      : null;

  const rawPageLabel =
    typeof raw.pageLabel === "string" && raw.pageLabel.trim()
      ? raw.pageLabel.trim()
      : typeof raw.page === "string" && raw.page.trim()
        ? raw.page.trim()
        : typeof raw.page === "number" && Number.isFinite(raw.page)
          ? String(Math.max(1, Math.round(raw.page)))
          : typeof citationItem?.locator === "string" &&
              citationItem.locator.trim()
            ? citationItem.locator.trim()
            : parsedUri?.pageLabel ||
              (rawPageIndex !== undefined ? String(rawPageIndex + 1) : "1");

  let pageIndex =
    rawPageIndex !== undefined ? Math.max(0, Math.round(rawPageIndex)) : 0;
  if (rawPageIndex === undefined) {
    const parsedNum = Number.parseInt(rawPageLabel, 10);
    if (Number.isFinite(parsedNum) && parsedNum > 0) {
      pageIndex = parsedNum - 1;
    }
  }

  const rawQuote =
    typeof raw.quote === "string"
      ? raw.quote.trim()
      : typeof raw.text === "string"
        ? raw.text.trim()
        : (fallback?.quote?.trim() ?? "");

  const rawComment =
    typeof raw.comment === "string"
      ? raw.comment.trim()
      : typeof raw.note === "string"
        ? raw.note.trim()
        : (fallback?.comment?.trim() ?? "");

  const imageDataUrl =
    sanitizeImageDataUrl(raw.imageDataUrl) ??
    sanitizeImageDataUrl(raw.image) ??
    sanitizeImageDataUrl(fallback?.imageDataUrl);

  const imageAttachmentKey =
    typeof raw.imageAttachmentKey === "string" && raw.imageAttachmentKey.trim()
      ? raw.imageAttachmentKey.trim()
      : undefined;

  const imageSrc =
    typeof raw.imageSrc === "string" && raw.imageSrc.trim()
      ? raw.imageSrc.trim()
      : imageAttachmentKey
        ? `zotero://note-image/${imageAttachmentKey}`
        : fallback?.imageSrc;

  const type = normalizeAnnotationType(
    raw.type ?? raw.annotationType ?? fallback?.typeHint,
    {
      hasImage: Boolean(imageDataUrl || imageSrc || imageAttachmentKey),
      hasQuote: rawQuote.length > 0,
      hasComment: rawComment.length > 0,
    },
  );

  // For sticky note / free-text annotations, Zotero may put text in `comment` or `text`
  const effectiveQuote = type === "note" ? undefined : rawQuote || undefined;
  const effectiveComment =
    type === "note"
      ? rawComment || rawQuote || undefined
      : rawComment || undefined;

  if (
    type !== "image" &&
    !effectiveQuote &&
    !effectiveComment &&
    !attachmentKey &&
    !rawAttachmentItemId
  ) {
    return null;
  }

  const rawCitationLabel =
    typeof raw.citationLabel === "string" && raw.citationLabel.trim()
      ? cleanCitationBaseLabel(raw.citationLabel)
      : typeof raw.citation === "string" && raw.citation.trim()
        ? cleanCitationBaseLabel(raw.citation)
        : fallback?.citationLabel
          ? cleanCitationBaseLabel(fallback.citationLabel)
          : extractCitationLabelFromItemData(citationItem?.itemData);

  return {
    type,
    libraryType,
    groupId: libraryType === "group" ? rawGroupId : undefined,
    attachmentItemId: rawAttachmentItemId,
    attachmentUri,
    attachmentKey,
    annotationKey,
    pageIndex,
    pageLabel: rawPageLabel,
    quote: effectiveQuote,
    comment: effectiveComment,
    color: normalizeColor(raw.color),
    tags: normalizeTags(raw.tags),
    citationLabel: rawCitationLabel || undefined,
    imageDataUrl,
    imageSrc,
  };
}

function decodeJsonAttribute(rawAttr: string): Record<string, unknown> | null {
  const candidates = [rawAttr];
  try {
    const decoded = decodeURIComponent(rawAttr);
    if (decoded !== rawAttr) {
      candidates.unshift(decoded);
    }
  } catch {
    // Not percent-encoded; try raw directly
  }
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        !Array.isArray(parsed)
      ) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Continue trying fallback candidates
    }
  }
  return null;
}

function parseJsonAnnotationList(rawJson: string): AnnotationPayload[] {
  const trimmed = rawJson.trim();
  if (!trimmed || (trimmed[0] !== "[" && trimmed[0] !== "{")) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const items: unknown[] = Array.isArray(parsed)
      ? parsed
      : typeof parsed === "object" &&
          parsed !== null &&
          Array.isArray((parsed as { annotations?: unknown }).annotations)
        ? (parsed as { annotations: unknown[] }).annotations
        : [parsed];

    const normalized: AnnotationPayload[] = [];
    for (const entry of items) {
      if (isAnnotationLikeObject(entry)) {
        const item = normalizeRawAnnotationRecord(entry);
        if (item) {
          normalized.push(item);
        }
      }
    }
    return normalized;
  } catch {
    return [];
  }
}

function extractTrailingCommentFromContainer(
  container: Element,
  annotationEl: Element,
): string {
  // Clone container and remove known annotation/citation/image nodes to inspect leftover comment text
  const clone = container.cloneNode(true) as Element;
  const removables = clone.querySelectorAll(
    "[data-annotation], .citation, [data-citation], img",
  );
  for (let i = 0; i < removables.length; i += 1) {
    const removable = removables[i] as Element | null;
    removable?.remove();
  }
  const leftover = (clone.textContent ?? "").replace(/\s+/g, " ").trim();
  // Guard against echoing the same quote text
  const annText = (annotationEl.textContent ?? "").trim();
  if (!leftover || leftover === annText) {
    return "";
  }
  return leftover;
}

function parseHtmlDataAnnotations(html: string): AnnotationPayload[] {
  if (!html || !html.includes("data-annotation")) {
    return [];
  }
  if (typeof DOMParser === "undefined") {
    return [];
  }

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, "text/html");
    const body = doc.body;
    if (!body) {
      return [];
    }
    const rawNodes = body.querySelectorAll("[data-annotation]");
    if (rawNodes.length === 0) {
      return [];
    }

    const results: AnnotationPayload[] = [];
    for (let i = 0; i < rawNodes.length; i += 1) {
      const el = rawNodes[i] as Element | null;
      if (!el) {
        continue;
      }
      const attr = el.getAttribute("data-annotation");
      if (!attr) {
        continue;
      }
      const rawObj = decodeJsonAttribute(attr);
      if (!rawObj) {
        continue;
      }

      const tag = el.tagName.toLowerCase();
      const classList = (el.getAttribute("class") ?? "").toLowerCase();
      let typeHint: string | undefined;
      if (tag === "img") {
        typeHint = "image";
      } else if (classList.includes("underline")) {
        typeHint = "underline";
      } else if (classList.includes("note")) {
        typeHint = "note";
      } else if (classList.includes("highlight")) {
        typeHint = "highlight";
      }

      const parentBlock = el.closest("p, blockquote, div, li") ?? body;
      const citationEl = parentBlock.querySelector(
        ".citation, [data-citation]",
      );
      let citationLabel = citationEl?.textContent?.trim() || undefined;
      if (!citationLabel && citationEl?.hasAttribute("data-citation")) {
        const citJson = decodeJsonAttribute(
          citationEl.getAttribute("data-citation") ?? "",
        );
        const firstItem = Array.isArray(citJson?.citationItems)
          ? (citJson.citationItems[0] as Record<string, unknown> | undefined)
          : undefined;
        citationLabel = extractCitationLabelFromItemData(firstItem?.itemData);
      }

      const quote =
        tag === "img" ? undefined : stripOuterQuotes(el.textContent ?? "");
      const comment =
        parentBlock !== body
          ? extractTrailingCommentFromContainer(parentBlock, el)
          : undefined;

      const imgSrcAttr =
        tag === "img" ? (el.getAttribute("src") ?? undefined) : undefined;
      const imgAttachKey =
        tag === "img"
          ? el.getAttribute("data-attachment-key")?.trim() || undefined
          : undefined;

      const normalized = normalizeRawAnnotationRecord(rawObj, {
        quote,
        comment,
        citationLabel,
        typeHint,
        imageDataUrl: sanitizeImageDataUrl(imgSrcAttr),
        imageSrc: imgAttachKey
          ? `zotero://note-image/${imgAttachKey}`
          : undefined,
      });
      if (normalized) {
        results.push(normalized);
      }
    }
    return results;
  } catch {
    return [];
  }
}

/**
 * Parses a dropped payload bundle from Zotero's PDF canvas, Annotations sidebar,
 * or raw PDF text drag (REQ-20 AC1–AC3).
 */
export function parsePdfAnnotationDropPayload(
  bundle: RawDropPayloadBundle,
): ParsedPdfDropResult {
  if (bundle.zoteroAnnotation) {
    const annotations = parseJsonAnnotationList(bundle.zoteroAnnotation);
    if (annotations.length > 0) {
      return {
        kind: "annotations",
        source: "zotero/annotation",
        annotations,
      };
    }
  }

  if (bundle.xZoteroAnnotations) {
    const annotations = parseJsonAnnotationList(bundle.xZoteroAnnotations);
    if (annotations.length > 0) {
      return {
        kind: "annotations",
        source: "text/x-zotero-annotations",
        annotations,
      };
    }
  }

  if (bundle.html) {
    const annotations = parseHtmlDataAnnotations(bundle.html);
    if (annotations.length > 0) {
      return {
        kind: "annotations",
        source: "text/html",
        annotations,
      };
    }
  }

  if (bundle.jsonText) {
    const annotations = parseJsonAnnotationList(bundle.jsonText);
    if (annotations.length > 0) {
      return {
        kind: "annotations",
        source: "fallback-json",
        annotations,
      };
    }
  }

  if (bundle.plainText) {
    const jsonFallback = parseJsonAnnotationList(bundle.plainText);
    if (jsonFallback.length > 0) {
      return {
        kind: "annotations",
        source: "fallback-json",
        annotations: jsonFallback,
      };
    }
    const normalizedText = bundle.plainText.replace(/\r\n?/g, "\n");
    if (normalizedText.trim().length > 0) {
      return {
        kind: "raw-text",
        text: normalizedText,
      };
    }
  }

  return { kind: "none" };
}

/**
 * Extracts raw drop payload strings from a `DragEvent.dataTransfer` and optional
 * Chrome-bridged `__prismDroppedData` snapshot (required in Gecko `<iframe type="content">`).
 */
export function extractDropPayloadBundle(
  dataTransfer: DataTransfer | null | undefined,
  bridgedData?: ChromeBridgedDropData | null,
): RawDropPayloadBundle {
  const safeGet = (mime: string): string => {
    try {
      return dataTransfer?.getData(mime) ?? "";
    } catch {
      return "";
    }
  };

  return {
    zoteroAnnotation:
      bridgedData?.["zotero/annotation"] || safeGet(ZOTERO_ANNOTATION_MIME),
    xZoteroAnnotations:
      bridgedData?.["text/x-zotero-annotations"] ||
      safeGet(X_ZOTERO_ANNOTATIONS_MIME),
    html: bridgedData?.["text/html"] || safeGet("text/html"),
    plainText: bridgedData?.["text/plain"] || safeGet("text/plain"),
    jsonText: bridgedData?.["application/json"] || safeGet("application/json"),
  };
}

/**
 * Builds a persistent Zotero PDF deep link for personal or group libraries
 * (REQ-20, REQ-21 AC1, and REQ-23 AC2). When `preserveHighlightColor` is
 * enabled and a valid hex color is present, appends a standards-compliant
 * `#color=<rrggbb>` fragment (ignored cleanly by Zotero's `PathParser` so
 * Markdown stays 100% pure and export-clean while preserving highlight color).
 */
export function buildPdfAnnotationDeepLink(
  annotation: Pick<
    AnnotationPayload,
    | "libraryType"
    | "groupId"
    | "attachmentKey"
    | "annotationKey"
    | "pageIndex"
    | "pageLabel"
    | "color"
  >,
  options: { preserveHighlightColor?: boolean } = {},
): string {
  const attachmentKey = annotation.attachmentKey.trim();
  if (!attachmentKey) {
    return "";
  }
  const basePath =
    annotation.libraryType === "group" &&
    typeof annotation.groupId === "number" &&
    Number.isFinite(annotation.groupId) &&
    annotation.groupId > 0
      ? `zotero://open-pdf/groups/${Math.round(annotation.groupId)}/items/${encodeURIComponent(attachmentKey)}`
      : `zotero://open-pdf/library/items/${encodeURIComponent(attachmentKey)}`;

  const pageNumber =
    Number.isFinite(annotation.pageIndex) && annotation.pageIndex >= 0
      ? String(Math.round(annotation.pageIndex) + 1)
      : annotation.pageLabel?.trim() || "1";

  const params = new URLSearchParams();
  params.set("page", pageNumber);
  if (annotation.annotationKey && annotation.annotationKey.trim()) {
    params.set("annotation", annotation.annotationKey.trim());
  }

  let fragment = "";
  if (options.preserveHighlightColor) {
    const normalizedColor = normalizeHighlightColorHex(annotation.color);
    if (normalizedColor) {
      fragment = `#color=${normalizedColor.slice(1)}`;
    }
  }
  return `${basePath}?${params.toString()}${fragment}`;
}

export interface ParsedZoteroPdfDeepLink {
  uri: string;
  libraryType: "library" | "group";
  groupId?: number;
  attachmentKey: string;
  page?: number;
  pageLabel?: string;
  annotationKey?: string;
  cfi?: string;
  sel?: string;
  highlightColor?: string;
}

/**
 * Extracts a normalized `#rrggbb` highlight color from a `zotero://open-pdf/...`
 * URI's `#color=<hex>` fragment (REQ-23 AC2), or `null` if absent/invalid.
 */
export function extractHighlightColorFromPdfUri(uri: string): string | null {
  if (!uri || typeof uri !== "string") {
    return null;
  }
  const hashIdx = uri.indexOf("#");
  if (hashIdx === -1) {
    return null;
  }
  const frag = uri.slice(hashIdx + 1).trim();
  const match = /^color=([0-9a-f]{3}(?:[0-9a-f]{3})?)$/i.exec(frag);
  return match ? normalizeHighlightColorHex(match[1]) : null;
}

/**
 * Strips any `#color=...` fragment from a `zotero://open-pdf/...` URI.
 */
export function stripHighlightColorFromPdfUri(uri: string): string {
  return uri.replace(/#color=[0-9a-f]{3}(?:[0-9a-f]{3})?$/i, "");
}

const EXPLICIT_COLOR_COMMENT_REGEX =
  /<!--\s*(?:hl|color)\s*:\s*(#?[0-9a-f]{3}(?:[0-9a-f]{3})?)\s*-->/i;

/**
 * Extracts a preserved annotation highlight color from a line of Markdown — either
 * from a `zotero://open-pdf/...#color=<hex>` link fragment or an explicit
 * `<!-- color:#hex -->` / `<!-- hl:#hex -->` comment.
 */
export function extractHighlightColorFromText(text: string): string | null {
  if (!text) {
    return null;
  }
  const pdfHref = extractFirstPdfDeepLinkFromText(text);
  if (pdfHref) {
    const fromUri = extractHighlightColorFromPdfUri(pdfHref);
    if (fromUri) {
      return fromUri;
    }
  }
  const commentMatch = EXPLICIT_COLOR_COMMENT_REGEX.exec(text);
  if (commentMatch) {
    return normalizeHighlightColorHex(commentMatch[1]);
  }
  return null;
}

/**
 * Parses a `zotero://open-pdf/...` URI (Personal Library, Group Library, or
 * legacy `libraryID_key/page` syntax) into structured navigation coordinates
 * (REQ-21 AC1 & AC3, REQ-23 AC2).
 */
export function parseZoteroPdfDeepLink(
  uri: string,
): ParsedZoteroPdfDeepLink | null {
  if (!uri || typeof uri !== "string") {
    return null;
  }
  const trimmed = uri.trim();
  const match =
    /^zotero:\/\/open-pdf\/(library|groups\/(\d+))\/items\/([A-Za-z0-9]{4,32})(?:\?([^#]*))?(?:#(.*))?$/i.exec(
      trimmed,
    );
  if (!match) {
    return null;
  }

  const scope = match[1].toLowerCase();
  const groupId =
    scope.startsWith("groups/") && match[2]
      ? Number.parseInt(match[2], 10)
      : undefined;
  const libraryType: "library" | "group" =
    groupId !== undefined && Number.isFinite(groupId) && groupId > 0
      ? "group"
      : "library";
  const attachmentKey = match[3];
  const query = new URLSearchParams(match[4] ?? "");

  const rawPage = query.get("page")?.trim() || undefined;
  let page: number | undefined;
  if (rawPage) {
    const parsedPage = Number.parseInt(rawPage, 10);
    if (Number.isFinite(parsedPage) && parsedPage >= 1) {
      page = parsedPage;
    }
  }
  const annotationKey = query.get("annotation")?.trim() || undefined;
  const cfi = query.get("cfi")?.trim() || undefined;
  const sel = query.get("sel")?.trim() || undefined;
  const highlightColor = extractHighlightColorFromPdfUri(trimmed) ?? undefined;

  return {
    uri: trimmed,
    libraryType,
    groupId: libraryType === "group" ? groupId : undefined,
    attachmentKey,
    page,
    pageLabel: rawPage,
    annotationKey,
    cfi,
    sel,
    ...(highlightColor ? { highlightColor } : {}),
  };
}

const PDF_DEEP_LINK_REGEX =
  /zotero:\/\/open-pdf\/(?:library|groups\/\d+)\/items\/[A-Za-z0-9]{4,32}(?:\?[^\s)"'<>#]*)?(?:#color=[0-9a-f]{3}(?:[0-9a-f]{3})?)?/i;

/**
 * Extracts the first `zotero://open-pdf/...` URI from a line of Markdown.
 */
export function extractFirstPdfDeepLinkFromText(text: string): string | null {
  if (!text || !text.includes("zotero://open-pdf/")) {
    return null;
  }
  const match = PDF_DEEP_LINK_REGEX.exec(text);
  return match ? match[0] : null;
}

/**
 * Given a Markdown document's lines and a 0-based blockquote line index, scans
 * the contiguous blockquote (`>`) block and returns its `zotero://open-pdf/...`
 * URI if present so Live Render Mode can treat the entire annotation callout as
 * an interactive jump target (REQ-21 AC2).
 */
export function findPdfDeepLinkInBlockquoteLines(
  lines: readonly string[],
  lineIndex: number,
): string | null {
  if (lineIndex < 0 || lineIndex >= lines.length) {
    return null;
  }
  const isBq = (idx: number): boolean => /^\s{0,3}>/.test(lines[idx] ?? "");
  if (!isBq(lineIndex)) {
    return null;
  }

  let start = lineIndex;
  while (start > 0 && isBq(start - 1)) {
    start -= 1;
  }
  let end = lineIndex;
  while (end + 1 < lines.length && isBq(end + 1)) {
    end += 1;
  }

  // Prefer a link on the clicked line itself first, then scan the contiguous block
  const direct = extractFirstPdfDeepLinkFromText(lines[lineIndex]);
  if (direct) {
    return direct;
  }
  for (let i = start; i <= end; i += 1) {
    const found = extractFirstPdfDeepLinkFromText(lines[i]);
    if (found) {
      return found;
    }
  }
  return null;
}

export interface SourceLinkHit {
  kind: "zotero-pdf" | "zotero-deep" | "external";
  href: string;
  fromCol: number;
  toCol: number;
}

const SOURCE_MD_LINK_REGEX =
  /!?\[([^\]]*)\]\(\s*(<[^>\s]+>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const SOURCE_BARE_URI_REGEX =
  /(?:zotero:\/\/(?:open-pdf|select)\/[^\s)"'<>]+|https?:\/\/[^\s)"'<>]+)/gi;

function classifyLinkHref(href: string): SourceLinkHit["kind"] | null {
  if (parseZoteroPdfDeepLink(href)) {
    return "zotero-pdf";
  }
  if (
    /^zotero:\/\/select\/(?:library|groups\/\d+)\/items\/[A-Za-z0-9]{4,32}/i.test(
      href,
    )
  ) {
    return "zotero-deep";
  }
  if (/^https?:\/\/\S+$/i.test(href)) {
    return "external";
  }
  return null;
}

/**
 * Resolves a clickable Markdown or bare link at a 0-based column offset in Raw
 * Source Mode so `Ctrl/Cmd + Click` jumps straight to PDF annotations or URLs
 * (REQ-21 AC2).
 */
export function findLinkAtSourceColumn(
  lineText: string,
  col: number,
): SourceLinkHit | null {
  if (!lineText || col < 0 || col > lineText.length) {
    return null;
  }

  // 1. Markdown inline links `[label](href)` — clicking anywhere across label or href works
  SOURCE_MD_LINK_REGEX.lastIndex = 0;
  let mdMatch: RegExpExecArray | null;
  while ((mdMatch = SOURCE_MD_LINK_REGEX.exec(lineText)) !== null) {
    if (mdMatch[0].startsWith("!")) {
      continue;
    }
    const fromCol = mdMatch.index;
    const toCol = fromCol + mdMatch[0].length;
    if (col >= fromCol && col <= toCol) {
      let rawHref = mdMatch[2].trim();
      if (rawHref.startsWith("<") && rawHref.endsWith(">")) {
        rawHref = rawHref.slice(1, -1).trim();
      }
      const kind = classifyLinkHref(rawHref);
      if (kind) {
        return { kind, href: rawHref, fromCol, toCol };
      }
    }
  }

  // 2. Bare `zotero://...` or `https://...` URIs
  SOURCE_BARE_URI_REGEX.lastIndex = 0;
  let bareMatch: RegExpExecArray | null;
  while ((bareMatch = SOURCE_BARE_URI_REGEX.exec(lineText)) !== null) {
    const rawHref = bareMatch[0].replace(/[.,;:!?]+$/, "");
    const fromCol = bareMatch.index;
    const toCol = fromCol + rawHref.length;
    if (col >= fromCol && col <= toCol) {
      const kind = classifyLinkHref(rawHref);
      if (kind) {
        return { kind, href: rawHref, fromCol, toCol };
      }
    }
  }

  return null;
}

export interface ParsedFigurePdfCaption {
  label: string;
  href: string;
  pageLabel?: string;
  annotationKey?: string;
}

const STANDALONE_PDF_CAPTION_REGEX =
  /^\s*(?:[*_]{1,2})?\[((?:\\.|[^\]\\])+)\]\((zotero:\/\/open-pdf\/[^\s)]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)(?:[*_]{1,2})?\s*$/i;

/**
 * Parses a standalone Markdown figure caption line pointing to a Zotero PDF
 * deep link (e.g. `[Figure — Smith et al., 2025, p. 6](zotero://open-pdf/...)`),
 * optionally wrapped in emphasis markers.
 */
export function parseStandalonePdfCaptionLine(
  lineText: string,
): ParsedFigurePdfCaption | null {
  const match = STANDALONE_PDF_CAPTION_REGEX.exec(lineText);
  if (!match) {
    return null;
  }
  const href = match[2].trim();
  const parsed = parseZoteroPdfDeepLink(href);
  if (!parsed) {
    return null;
  }
  const label = match[1].replace(/\\([[\]])/g, "$1").trim();
  if (!label) {
    return null;
  }
  return {
    label,
    href,
    pageLabel:
      typeof parsed.page === "number" ? String(parsed.page) : undefined,
    annotationKey: parsed.annotationKey,
  };
}

function prefixBlockquoteLines(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line, index) => (index === 0 ? line : `> ${line}`))
    .join("\n");
}

function escapeMarkdownLinkText(text: string): string {
  return text.replace(/[[\]]/g, (ch) => `\\${ch}`);
}

function formatLocationCitation(annotation: AnnotationPayload): {
  citation: string;
  page: string;
  label: string;
} {
  const citation = annotation.citationLabel?.trim() || "PDF";
  const page =
    annotation.pageLabel?.trim() ||
    String(Math.max(1, Math.round(annotation.pageIndex) + 1));
  return {
    citation,
    page,
    label: `${citation}, p. ${page}`,
  };
}

function formatUnderlinedLines(
  text: string,
  blockquotePrefix: boolean,
): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((rawLine, index) => {
      const trimmed = rawLine.trim();
      const prefix = blockquotePrefix && index > 0 ? "> " : "";
      return trimmed ? `${prefix}<u>${trimmed}</u>` : prefix.trimEnd();
    })
    .join("\n");
}

function renderCustomAnnotationTemplate(
  template: string,
  values: {
    quotePlain: string;
    quoteBlockquote: string;
    commentPlain: string;
    commentBlockquote: string;
    citation: string;
    page: string;
    color: string;
    colorName: string;
    tags: string;
    pdfLink: string;
  },
): string {
  const lines = template.replace(/\r\n?/g, "\n").split("\n");
  const outLines: string[] = [];

  for (const rawLine of lines) {
    const isBqLine = /^\s*>/.test(rawLine);
    const hadOptionalOnly =
      /^\s*>?\s*(?:\{\{\s*(?:comment|tags|color|colorName)\s*\}\}\s*)+$/.test(
        rawLine,
      );

    let line = rawLine;
    if (!values.colorName) {
      line = line
        .replace(/\*\*\[\{\{\s*colorName\s*\}\}\]\*\*\s*/g, "")
        .replace(/\[\{\{\s*colorName\s*\}\}\]\s*/g, "");
    }
    // Use function replacers so `$` characters in math quotes (e.g. `$$E=mc^2$$`, `$&`)
    // are never interpreted as RegExp replacement patterns.
    line = line
      .replace(/\{\{\s*quote\s*\}\}/g, () =>
        isBqLine ? values.quoteBlockquote : values.quotePlain,
      )
      .replace(/\{\{\s*comment\s*\}\}/g, () =>
        isBqLine ? values.commentBlockquote : values.commentPlain,
      )
      .replace(/\{\{\s*citation\s*\}\}/g, () => values.citation)
      .replace(/\{\{\s*page\s*\}\}/g, () => values.page)
      .replace(/\{\{\s*color\s*\}\}/g, () => values.color)
      .replace(/\{\{\s*colorName\s*\}\}/g, () => values.colorName)
      .replace(/\{\{\s*tags\s*\}\}/g, () => values.tags)
      .replace(/\{\{\s*pdfLink\s*\}\}/g, () => values.pdfLink);

    // Strip empty optional-only lines (e.g. `> {{tags}}` when annotation has no tags)
    if (hadOptionalOnly && /^\s*>?\s*$/.test(line)) {
      continue;
    }

    // Clean up stray double spaces created by empty inline optional tokens
    line = line.replace(/[ \t]+$/g, "");
    if (!isBqLine) {
      line = line.replace(/(\S) {2,}(\S)/g, "$1 $2");
    }
    outLines.push(line);
  }

  return outLines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Formats a single normalized PDF annotation (Highlight, Underline, Sticky Note / Comment,
 * or Image / Area Selection) into clean, valid Markdown with clickable Zotero PDF deep links
 * and optional highlight color preservation (REQ-20, REQ-22, REQ-23).
 */
export function formatSinglePdfAnnotationMarkdown(
  annotation: AnnotationPayload,
  options: FormatPdfAnnotationOptions = {},
): string {
  const preserveColor = Boolean(options.preserveHighlightColor);
  const pdfLink = buildPdfAnnotationDeepLink(annotation, {
    preserveHighlightColor: preserveColor,
  });
  const { citation, page, label } = formatLocationCitation(annotation);
  const escapedLabel = escapeMarkdownLinkText(label);
  const colorHex =
    normalizeHighlightColorHex(annotation.color) ??
    annotation.color?.trim() ??
    "";
  const colorName = getAnnotationColorName(colorHex);
  const tagsStr = (annotation.tags ?? [])
    .map((t) => t.trim().replace(/^#+/, "").replace(/\s+/g, "-"))
    .filter(Boolean)
    .map((t) => `#${t}`)
    .join(" ");

  if (annotation.type === "image") {
    const captionText = `Figure — ${escapedLabel}`;
    const resolvedSrc = annotation.imageSrc || annotation.imageDataUrl || "";
    const parts: string[] = [];

    if (resolvedSrc) {
      const imgLine = `![${captionText}](${resolvedSrc})`;
      parts.push(
        pdfLink ? `${imgLine}\n[${captionText}](${pdfLink})` : imgLine,
      );
    } else if (pdfLink) {
      parts.push(`> *[Area Snapshot — ${escapedLabel}](${pdfLink})*`);
    } else {
      parts.push(`> *Area Snapshot — ${escapedLabel}*`);
    }

    if (annotation.comment?.trim()) {
      parts.push(`> ${prefixBlockquoteLines(annotation.comment.trim())}`);
    }
    return parts.join("\n\n");
  }

  if (annotation.type === "note") {
    const noteBody = (annotation.comment || annotation.quote || "").trim();
    const linkPart = pdfLink
      ? ` [(${escapedLabel})](${pdfLink})`
      : ` (${escapedLabel})`;
    if (!noteBody) {
      return `> **Note**${linkPart}`;
    }
    return `> **Note:** ${prefixBlockquoteLines(noteBody)}${linkPart}`;
  }

  // Highlight or Underline
  const rawQuote = (annotation.quote ?? "").trim();
  const quoteBlockquote =
    annotation.type === "underline" && rawQuote
      ? formatUnderlinedLines(rawQuote, true)
      : prefixBlockquoteLines(rawQuote);
  const quotePlain =
    annotation.type === "underline" && rawQuote
      ? formatUnderlinedLines(rawQuote, false)
      : rawQuote;
  const comment = annotation.comment?.trim() ?? "";

  const template =
    options.annotationTemplate?.trim() || DEFAULT_ANNOTATION_TEMPLATE;

  if (!rawQuote && comment) {
    const linkPart = pdfLink
      ? ` [(${escapedLabel})](${pdfLink})`
      : ` (${escapedLabel})`;
    return `> ${prefixBlockquoteLines(comment)}${linkPart}`;
  }

  let rendered: string;
  if (pdfLink) {
    rendered = renderCustomAnnotationTemplate(template, {
      quotePlain,
      quoteBlockquote,
      commentPlain: comment,
      commentBlockquote: comment ? prefixBlockquoteLines(comment) : "",
      citation: escapeMarkdownLinkText(citation),
      page,
      color: colorHex,
      colorName,
      tags: tagsStr,
      pdfLink,
    });
  } else {
    rendered = `> ${quoteBlockquote}${annotation.citationLabel ? ` (${escapedLabel})` : ""}`;
  }

  const templateUsesComment = /\{\{\s*comment\s*\}\}/.test(template);
  if (comment && !templateUsesComment) {
    rendered = `${rendered}\n\n${comment}`;
  }

  return rendered;
}

/**
 * Sample annotation fixture used by the Preferences Live Annotation Preview card
 * (REQ-23 AC1 & AC2).
 */
export function createSamplePreviewAnnotation(
  colorHex = "#ffd400",
): AnnotationPayload {
  return {
    type: "highlight",
    libraryType: "library",
    attachmentKey: "SAMPLE01",
    annotationKey: "ANNPREV1",
    pageIndex: 5,
    pageLabel: "6",
    quote:
      "Self-attention relates different positions of a single sequence in O(1) sequential operations.",
    comment: "Key architectural breakthrough — compare with RNN bottlenecks.",
    citationLabel: "Vaswani et al., 2017",
    color: normalizeHighlightColorHex(colorHex) ?? "#ffd400",
    tags: ["key-finding", "architecture"],
  };
}

/**
 * Renders a live Markdown preview of an Annotation Insertion Template using
 * realistic academic sample metadata (REQ-23 AC1 & AC2).
 */
export function renderAnnotationTemplatePreview(
  template: string,
  options: { preserveHighlightColor: boolean; sampleColor?: string },
): string {
  const sample = createSamplePreviewAnnotation(options.sampleColor);
  return formatSinglePdfAnnotationMarkdown(sample, {
    annotationTemplate: template,
    preserveHighlightColor: options.preserveHighlightColor,
  });
}

/**
 * Formats one or more dropped PDF annotations into a clean Markdown block.
 */
export function formatPdfAnnotationsToMarkdown(
  annotations: readonly AnnotationPayload[],
  options: FormatPdfAnnotationOptions = {},
): string {
  return annotations
    .map((ann) => formatSinglePdfAnnotationMarkdown(ann, options))
    .filter((block) => block.trim().length > 0)
    .join("\n\n");
}
