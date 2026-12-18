export type TypographyFontPresetId =
  "system" | "serif" | "humanist" | "cjk-serif" | "mono";

export interface TypographyFontPreset {
  id: TypographyFontPresetId;
  label: string;
  cssFamily: string;
}

export const TYPOGRAPHY_FONT_PRESETS: readonly TypographyFontPreset[] = [
  {
    id: "system",
    label: "System Sans (Default)",
    cssFamily:
      '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  },
  {
    id: "serif",
    label: "Editorial Serif (Georgia / Palatino)",
    cssFamily:
      '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "Times New Roman", serif',
  },
  {
    id: "humanist",
    label: "Academic Humanist (Inter / PingFang)",
    cssFamily:
      '"Inter", "SF Pro Text", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  },
  {
    id: "cjk-serif",
    label: "CJK Book Serif (Songti / Noto Serif)",
    cssFamily:
      '"Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", "STSong", Georgia, serif',
  },
  {
    id: "mono",
    label: "Monospace (SF Mono / Menlo)",
    cssFamily:
      'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace',
  },
] as const;

export const DEFAULT_TYPOGRAPHY = {
  editorFontFamily: "system",
  editorFontSize: 14,
  editorLineHeight: 1.75,
  editorMaxWidth: 800,
} as const;

export const TYPOGRAPHY_BOUNDS = {
  fontSizeMin: 12,
  fontSizeMax: 28,
  lineHeightMin: 1.2,
  lineHeightMax: 2.6,
  maxWidthMin: 480,
  maxWidthMax: 1600,
} as const;

const PRESET_BY_ID = new Map<string, TypographyFontPreset>(
  TYPOGRAPHY_FONT_PRESETS.map((p) => [p.id, p]),
);

const SAFE_CUSTOM_FONT_CHAR_REGEX =
  /^[A-Za-z0-9\u00C0-\u024F\u3000-\u9FFF\uAC00-\uD7AF\s,'"-]+$/;
const FORBIDDEN_CSS_TOKENS_REGEX = /\b(?:url|expression|import|var)\b/i;

export function isTypographyFontPresetId(
  value: string,
): value is TypographyFontPresetId {
  return PRESET_BY_ID.has(value);
}

/**
 * Validates and sanitizes a user-supplied CSS `font-family` value or preset ID.
 * Rejects any CSS-injection characters (`;`, `{`, `}`, `(`, `)`, `:`, `/`, `<`, `>`).
 */
export function sanitizeFontFamilyPreference(raw: unknown): string {
  if (typeof raw !== "string") {
    return DEFAULT_TYPOGRAPHY.editorFontFamily;
  }
  const trimmed = raw.trim().slice(0, 240);
  if (!trimmed) {
    return DEFAULT_TYPOGRAPHY.editorFontFamily;
  }
  if (PRESET_BY_ID.has(trimmed)) {
    return trimmed;
  }
  if (
    !SAFE_CUSTOM_FONT_CHAR_REGEX.test(trimmed) ||
    FORBIDDEN_CSS_TOKENS_REGEX.test(trimmed)
  ) {
    return DEFAULT_TYPOGRAPHY.editorFontFamily;
  }
  // Ensure balanced quotes
  const singleQuotes = (trimmed.match(/'/g) ?? []).length;
  const doubleQuotes = (trimmed.match(/"/g) ?? []).length;
  if (singleQuotes % 2 !== 0 || doubleQuotes % 2 !== 0) {
    return DEFAULT_TYPOGRAPHY.editorFontFamily;
  }
  return trimmed;
}

/**
 * Resolves a stored `editorFontFamily` preference (preset ID or custom stack)
 * to a concrete, safe CSS `font-family` string.
 */
export function resolveEditorFontFamilyCss(raw: unknown): string {
  const sanitized = sanitizeFontFamilyPreference(raw);
  const preset = PRESET_BY_ID.get(sanitized);
  if (preset) {
    return preset.cssFamily;
  }
  return `${sanitized}, ${TYPOGRAPHY_FONT_PRESETS[0].cssFamily}`;
}

export function clampEditorFontSize(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    return DEFAULT_TYPOGRAPHY.editorFontSize;
  }
  return Math.max(
    TYPOGRAPHY_BOUNDS.fontSizeMin,
    Math.min(TYPOGRAPHY_BOUNDS.fontSizeMax, Math.round(num)),
  );
}

export function clampEditorLineHeight(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    return DEFAULT_TYPOGRAPHY.editorLineHeight;
  }
  const clamped = Math.max(
    TYPOGRAPHY_BOUNDS.lineHeightMin,
    Math.min(TYPOGRAPHY_BOUNDS.lineHeightMax, num),
  );
  return Math.round(clamped * 100) / 100;
}

export function clampEditorMaxWidth(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    return DEFAULT_TYPOGRAPHY.editorMaxWidth;
  }
  return Math.max(
    TYPOGRAPHY_BOUNDS.maxWidthMin,
    Math.min(TYPOGRAPHY_BOUNDS.maxWidthMax, Math.round(num)),
  );
}
