import type { NoteTemplate } from "./types";

export interface FuzzyTextMatch {
  matched: boolean;
  score: number;
  /** Matched character indices inside the target string (for `<mark>` highlighting). */
  indices: number[];
}

export interface FuzzyTemplateMatch {
  template: NoteTemplate;
  score: number;
  /** Highlight character indices within `template.name` (empty when matched via category/description). */
  nameIndices: number[];
}

export interface TemplateSlashTrigger {
  /** Start offset of `/template...` relative to the start of the line. */
  fromOffsetInLine: number;
  /** End offset (caret position) relative to the start of the line. */
  toOffsetInLine: number;
  /** Optional inline search query typed after `/template `. */
  query: string;
}

/**
 * Lightweight, deterministic fuzzy matcher scoring exact prefix, substring,
 * word-boundary, and subsequence acronym matches (e.g. `"prn"` -> `"Paper Reading Note"`).
 */
export function fuzzyMatchText(
  rawQuery: string,
  target: string,
): FuzzyTextMatch {
  const query = rawQuery.trim().toLowerCase();
  if (!query) {
    return { matched: true, score: 0, indices: [] };
  }
  const lower = target.toLowerCase();
  if (!lower) {
    return { matched: false, score: 0, indices: [] };
  }

  // 1. Direct contiguous substring match (strongest signal)
  const directIdx = lower.indexOf(query);
  if (directIdx !== -1) {
    const indices: number[] = [];
    for (let i = 0; i < query.length; i += 1) {
      indices.push(directIdx + i);
    }
    const atStart = directIdx === 0;
    const atWordBoundary =
      atStart || /[\s\-_/(&:]/.test(lower[directIdx - 1] ?? "");
    const score =
      (atStart ? 1200 : atWordBoundary ? 950 : 750) -
      directIdx * 2 -
      Math.max(0, lower.length - query.length) * 0.25;
    return { matched: true, score, indices };
  }

  // 2. Optimal word-boundary-aware ordered subsequence match (supports acronyms
  // like "prn" -> [P]aper [R]eading [N]ote cleanly)
  const compactQuery = query.replace(/\s+/g, "");
  if (!compactQuery) {
    return { matched: true, score: 0, indices: [] };
  }

  const qLen = compactQuery.length;
  const tLen = lower.length;
  if (qLen > tLen) {
    return { matched: false, score: 0, indices: [] };
  }

  const isBoundaryAt = (idx: number): boolean =>
    idx === 0 || /[\s\-_/(&:]/.test(lower[idx - 1] ?? "");

  if (qLen * tLen <= 6000) {
    // DP table: bestScore[qi][ti] = best score matching query[0..qi] ending at target[ti]
    const NEG_INF = -1e9;
    const dp: number[][] = Array.from({ length: qLen }, () =>
      new Array<number>(tLen).fill(NEG_INF),
    );
    const parent: number[][] = Array.from({ length: qLen }, () =>
      new Array<number>(tLen).fill(-1),
    );

    for (let ti = 0; ti < tLen; ti += 1) {
      if (lower[ti] === compactQuery[0]) {
        dp[0][ti] =
          ti === 0 ? 48 : isBoundaryAt(ti) ? 40 : Math.max(4, 14 - ti * 0.4);
      }
    }

    for (let qi = 1; qi < qLen; qi += 1) {
      const ch = compactQuery[qi];
      for (let ti = qi; ti < tLen; ti += 1) {
        if (lower[ti] !== ch) {
          continue;
        }
        const boundaryBonus = isBoundaryAt(ti) ? 40 : 8;
        let best = NEG_INF;
        let bestPrev = -1;
        for (let prev = qi - 1; prev < ti; prev += 1) {
          const prevScore = dp[qi - 1][prev];
          if (prevScore <= NEG_INF / 2) {
            continue;
          }
          const isConsecutive = prev === ti - 1;
          const step = isConsecutive
            ? Math.max(boundaryBonus, 30)
            : boundaryBonus - Math.min(10, (ti - prev - 1) * 1.25);
          const candidate = prevScore + step;
          if (candidate > best) {
            best = candidate;
            bestPrev = prev;
          }
        }
        dp[qi][ti] = best;
        parent[qi][ti] = bestPrev;
      }
    }

    let bestEnd = -1;
    let bestTotal = NEG_INF;
    for (let ti = qLen - 1; ti < tLen; ti += 1) {
      if (dp[qLen - 1][ti] > bestTotal) {
        bestTotal = dp[qLen - 1][ti];
        bestEnd = ti;
      }
    }

    if (bestEnd === -1 || bestTotal <= NEG_INF / 2) {
      return { matched: false, score: 0, indices: [] };
    }

    const indices = new Array<number>(qLen);
    let cursor = bestEnd;
    for (let qi = qLen - 1; qi >= 0; qi -= 1) {
      indices[qi] = cursor;
      cursor = parent[qi][cursor];
    }

    return {
      matched: true,
      score: Math.max(1, 200 + bestTotal - tLen * 0.15),
      indices,
    };
  }

  // Greedy fallback for unusually long strings
  const indices: number[] = [];
  let qIdx = 0;
  let score = 0;
  let prevMatchIdx = -2;

  for (let tIdx = 0; tIdx < tLen && qIdx < qLen; tIdx += 1) {
    if (lower[tIdx] === compactQuery[qIdx]) {
      indices.push(tIdx);
      const isStart = tIdx === 0;
      const isWordBoundary = isBoundaryAt(tIdx);
      const isContiguous = tIdx === prevMatchIdx + 1;
      score += isStart ? 48 : isWordBoundary ? 40 : isContiguous ? 30 : 8;
      if (prevMatchIdx >= 0 && tIdx - prevMatchIdx > 1) {
        score -= Math.min(10, (tIdx - prevMatchIdx - 1) * 1.25);
      }
      prevMatchIdx = tIdx;
      qIdx += 1;
    }
  }

  if (qIdx !== qLen) {
    return { matched: false, score: 0, indices: [] };
  }

  return {
    matched: true,
    score: Math.max(1, 200 + score - tLen * 0.15),
    indices,
  };
}

function matchDescriptionTokens(rawQuery: string, description: string): number {
  const lowerDesc = description.toLowerCase();
  if (!lowerDesc) {
    return -1;
  }
  const tokens = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return -1;
  }
  let score = 0;
  for (const token of tokens) {
    const idx = lowerDesc.indexOf(token);
    if (idx === -1) {
      return -1;
    }
    const atBoundary =
      idx === 0 || /[\s\-_/(&:]/.test(lowerDesc[idx - 1] ?? "");
    score += (atBoundary ? 520 : 380) - Math.min(120, idx * 0.5);
  }
  return score / tokens.length;
}

/**
 * Ranks templates by fuzzy match quality across name (highest weight),
 * category, and description while preserving pool `order` on ties or empty queries.
 */
export function searchTemplatesFuzzy(
  templates: readonly NoteTemplate[],
  rawQuery: string,
): FuzzyTemplateMatch[] {
  const query = rawQuery.trim();
  if (!query) {
    return templates.map((template) => ({
      template,
      score: 0,
      nameIndices: [],
    }));
  }

  const results: Array<FuzzyTemplateMatch & { originalIndex: number }> = [];

  templates.forEach((template, originalIndex) => {
    const nameMatch = fuzzyMatchText(query, template.name);
    const catMatch = fuzzyMatchText(query, template.category);
    const descScore = matchDescriptionTokens(query, template.description);

    let bestScore = -1;
    if (nameMatch.matched) {
      bestScore = Math.max(bestScore, nameMatch.score * 1.4);
    }
    if (catMatch.matched) {
      bestScore = Math.max(bestScore, catMatch.score * 0.9);
    }
    if (descScore > 0) {
      bestScore = Math.max(bestScore, descScore * 0.55);
    }

    if (bestScore > 0) {
      results.push({
        template,
        score: bestScore,
        nameIndices: nameMatch.matched ? nameMatch.indices : [],
        originalIndex,
      });
    }
  });

  results.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return a.originalIndex - b.originalIndex;
  });

  return results.map(({ template, score, nameIndices }) => ({
    template,
    score,
    nameIndices,
  }));
}

/**
 * Detects a `/template` (or `/tpl`) slash trigger immediately preceding the caret
 * on a line. Requires `/` to be at start-of-line or preceded by whitespace so
 * URLs (`https://example.com/template`) and file paths never trigger falsely.
 */
export function detectTemplateSlashTrigger(
  lineText: string,
  cursorInLine: number,
): TemplateSlashTrigger | null {
  const clampedCursor = Math.max(0, Math.min(cursorInLine, lineText.length));
  const beforeCursor = lineText.slice(0, clampedCursor);
  const match = /(?:^|[\s(>])(\/(?:template|tpl)(?:[ \t]+([^\n]*))?)$/i.exec(
    beforeCursor,
  );
  if (!match) {
    return null;
  }
  const commandText = match[1];
  const fromOffsetInLine = clampedCursor - commandText.length;
  return {
    fromOffsetInLine,
    toOffsetInLine: clampedCursor,
    query: (match[2] ?? "").trim(),
  };
}

/**
 * Returns `true` when a Zotero note's stored HTML contains no visible prose,
 * media, embeds, tables, headings, or serialized Prism Notes Markdown payload
 * (handling Zotero 7/8 empty wrapper HTML such as `<div data-schema-version="9"><p></p></div>`).
 */
export function isEmptyNoteHtml(html: string): boolean {
  const trimmed = (html ?? "").trim();
  if (!trimmed) {
    return true;
  }
  if (/data-md-raw\s*=/i.test(trimmed)) {
    return false;
  }
  if (
    /<(?:img|iframe|svg|video|audio|hr|table|pre|code|ul|ol|blockquote|h[1-6])\b/i.test(
      trimmed,
    )
  ) {
    return false;
  }
  const stripped = trimmed
    .replace(/<\/?(?:div|p|span|br)\b[^>]*>/gi, "")
    .replace(/&nbsp;|&#160;|&#xA0;|\u00A0/gi, "")
    .trim();
  return stripped.length === 0;
}
