export interface FindReplaceOptions {
  caseSensitive: boolean;
  useRegex: boolean;
  wholeWord?: boolean;
}

export interface TextMatchRange {
  from: number;
  to: number;
}

export interface FindMatchesResult {
  matches: TextMatchRange[];
  error: string | null;
  truncated: boolean;
}

export const MAX_FIND_MATCHES = 10_000;

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildSearchRegExp(
  query: string,
  options: FindReplaceOptions,
): { regex: RegExp | null; error: string | null } {
  if (!query) {
    return { regex: null, error: null };
  }
  const source = options.useRegex ? query : escapeRegExpLiteral(query);
  const pattern = options.wholeWord ? `\\b(?:${source})\\b` : source;
  const flags = options.caseSensitive ? "gu" : "gui";
  try {
    return { regex: new RegExp(pattern, flags), error: null };
  } catch (err) {
    // Fallback without unicode flag in case a user regex uses legacy escapes like `\-`
    try {
      const legacyFlags = options.caseSensitive ? "g" : "gi";
      return { regex: new RegExp(pattern, legacyFlags), error: null };
    } catch (legacyErr) {
      const msg =
        legacyErr instanceof Error
          ? legacyErr.message
          : err instanceof Error
            ? err.message
            : "Invalid regular expression";
      return { regex: null, error: msg };
    }
  }
}

/**
 * Pure, zero-dependency search engine supporting literal search, case
 * sensitivity, whole-word matching, and full regular expressions with
 * zero-length match loop protection and match count capping (REQ-28 AC1).
 */
export function findMatchesInText(
  text: string,
  query: string,
  options: FindReplaceOptions,
  maxMatches = MAX_FIND_MATCHES,
): FindMatchesResult {
  if (!query) {
    return { matches: [], error: null, truncated: false };
  }

  const { regex, error } = buildSearchRegExp(query, options);
  if (error || !regex) {
    return { matches: [], error, truncated: false };
  }

  const matches: TextMatchRange[] = [];
  let truncated = false;

  regex.lastIndex = 0;
  let match: RegExpExecArray | null = regex.exec(text);
  while (match !== null) {
    const start = match.index;
    const len = match[0].length;
    const end = start + len;

    if (len > 0) {
      matches.push({ from: start, to: end });
      if (matches.length >= maxMatches) {
        truncated = true;
        break;
      }
    }

    // Prevent infinite loops on zero-width regex assertions (e.g. `^`, `$`, `(?=a)`, `a*`)
    if (len === 0) {
      if (regex.lastIndex >= text.length) {
        break;
      }
      regex.lastIndex += 1;
    }

    match = regex.exec(text);
  }

  return { matches, error: null, truncated };
}

/**
 * Computes the replacement string for a single matched text slice.
 * When `useRegex` is enabled, supports standard regex replacement tokens
 * (`$1`, `$2`, `$&`, `$$`, `\\n`, `\\t`). When disabled, treats `replacement`
 * strictly as literal text so `$` characters are preserved verbatim.
 */
export function computeReplacementText(
  matchedText: string,
  replacement: string,
  query: string,
  options: FindReplaceOptions,
): string {
  if (!options.useRegex) {
    return replacement;
  }
  const source = options.wholeWord ? `\\b(?:${query})\\b` : query;
  const flags = options.caseSensitive ? "" : "i";
  try {
    const singleRegex = new RegExp(source, flags);
    const expanded = replacement.replace(
      /\\([ntr\\])/g,
      (_full, esc: string) => {
        if (esc === "n") {
          return "\n";
        }
        if (esc === "t") {
          return "\t";
        }
        if (esc === "r") {
          return "\r";
        }
        return "\\";
      },
    );
    return matchedText.replace(singleRegex, expanded);
  } catch {
    return replacement;
  }
}

/**
 * Computes the next or previous match index relative to a caret position or
 * active match index, wrapping cleanly around the document bounds.
 */
export function findMatchIndexFromCursor(
  matches: readonly TextMatchRange[],
  cursorPos: number,
  direction: 1 | -1 = 1,
): number {
  if (matches.length === 0) {
    return -1;
  }
  if (direction === 1) {
    const idx = matches.findIndex((m) => m.from >= cursorPos);
    return idx >= 0 ? idx : 0;
  }
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    if (matches[i].to <= cursorPos) {
      return i;
    }
  }
  return matches.length - 1;
}

export function stepMatchIndex(
  matches: readonly TextMatchRange[],
  currentIndex: number,
  direction: 1 | -1,
): number {
  if (matches.length === 0) {
    return -1;
  }
  if (currentIndex < 0 || currentIndex >= matches.length) {
    return direction === 1 ? 0 : matches.length - 1;
  }
  return (currentIndex + direction + matches.length) % matches.length;
}
