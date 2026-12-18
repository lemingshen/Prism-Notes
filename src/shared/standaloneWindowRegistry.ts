export const STANDALONE_WINDOW_DEFAULTS = {
  width: 1080,
  height: 760,
  minWidth: 640,
  minHeight: 480,
  maxWidth: 3840,
  maxHeight: 2400,
  cascadeOffsetPx: 28,
  sidebarWidth: 252,
  sidebarMinWidth: 180,
  sidebarMaxWidth: 460,
} as const;

export interface DisplayBounds {
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
}

export interface PersistedWindowGeometry {
  width: number;
  height: number;
  x: number | null;
  y: number | null;
}

export interface PersistedSidebarLayout {
  width: number;
  collapsed: boolean;
}

export interface ResolvedStandaloneWindowPlacement {
  width: number;
  height: number;
  x: number | null;
  y: number | null;
  centerScreen: boolean;
}

export interface OpenWindowAnchor {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NoteDocumentStats {
  words: number;
  chars: number;
  readingMinutes: number;
}

const CJK_CHAR_PATTERN =
  /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g;

/**
 * Computes accurate word count (supporting Latin words + CJK ideographs),
 * character count, and estimated reading time (~220 WPM) for the standalone
 * Typora status bar (REQ-14 AC2).
 */
export function computeNoteDocumentStats(markdown: string): NoteDocumentStats {
  const chars = markdown.length;
  const trimmed = markdown.trim();
  if (!trimmed) {
    return { words: 0, chars: 0, readingMinutes: 0 };
  }

  const cjkMatches = trimmed.match(CJK_CHAR_PATTERN);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const withoutCjk = trimmed.replace(CJK_CHAR_PATTERN, " ").trim();
  const latinWords = withoutCjk ? withoutCjk.split(/\s+/).length : 0;
  const words = cjkCount + latinWords;
  const readingMinutes = words > 0 ? Math.max(1, Math.ceil(words / 220)) : 0;

  return { words, chars, readingMinutes };
}

/**
 * Formats a compact, Typora-style status bar metrics summary:
 * e.g., `420 words · 2,580 chars · 2 min read`
 */
export function formatStandaloneStatsLabel(stats: NoteDocumentStats): string {
  const wordPart = `${stats.words.toLocaleString("en-US")} ${stats.words === 1 ? "word" : "words"}`;
  const charPart = `${stats.chars.toLocaleString("en-US")} ${stats.chars === 1 ? "char" : "chars"}`;
  const readPart =
    stats.readingMinutes > 0
      ? `${stats.readingMinutes} min read`
      : "< 1 min read";
  return `${wordPart} · ${charPart} · ${readPart}`;
}

/**
 * Strips inline Markdown decorations from a first line / heading to derive a
 * crisp, human-readable window & breadcrumb title.
 */
export function deriveNoteTitleFromMarkdown(
  markdown: string,
  fallbackTitle = "",
): string {
  const lines = markdown.split(/\r?\n/);
  let firstNonEmpty = "";
  let firstHeading = "";

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }
    if (/^#{1,6}\s+/.test(trimmed)) {
      firstHeading = trimmed.replace(/^#{1,6}\s+/, "").replace(/\s+#+\s*$/, "");
      break;
    }
    if (!firstNonEmpty) {
      firstNonEmpty = trimmed;
    }
  }

  const candidate = firstHeading || firstNonEmpty || fallbackTitle.trim();
  const cleaned = candidate
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*_~]+/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) {
    return "Untitled Note";
  }
  return cleaned.length > 96 ? `${cleaned.slice(0, 95).trimEnd()}…` : cleaned;
}

/**
 * Formats the detached OS window title bar text for a standalone note window.
 */
export function formatStandaloneWindowTitle(
  noteTitle: string,
  parentTitle?: string,
): string {
  const cleanNote = noteTitle.trim() || "Untitled Note";
  const cleanParent = parentTitle?.trim() || "";
  if (
    cleanParent &&
    cleanParent.toLowerCase() !== cleanNote.toLowerCase() &&
    cleanNote.length + cleanParent.length <= 108
  ) {
    return `${cleanNote} — ${cleanParent} · Prism Notes`;
  }
  return `${cleanNote} — Prism Notes`;
}

/**
 * Clamps the drag-resizable Outline Sidebar width inside ergonomic bounds.
 */
export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) {
    return STANDALONE_WINDOW_DEFAULTS.sidebarWidth;
  }
  return Math.max(
    STANDALONE_WINDOW_DEFAULTS.sidebarMinWidth,
    Math.min(STANDALONE_WINDOW_DEFAULTS.sidebarMaxWidth, Math.round(width)),
  );
}

/**
 * Parses an optional persisted screen coordinate preference (string or number).
 * Preserves negative multi-monitor coordinates while rejecting empty/minimized
 * sentinels (such as Windows' `-32000`).
 */
export function parseOptionalCoordPref(raw: unknown): number | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      return null;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed <= -25000 || parsed >= 25000) {
      return null;
    }
    return Math.round(parsed);
  }
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= -25000 || raw >= 25000) {
      return null;
    }
    return Math.round(raw);
  }
  return null;
}

/**
 * Clamps standalone window width & height into safe ergonomic bounds.
 */
export function clampWindowDimensions(
  rawWidth: unknown,
  rawHeight: unknown,
  maxBounds?: { availWidth: number; availHeight: number },
): { width: number; height: number } {
  const numW = Number(rawWidth);
  const numH = Number(rawHeight);
  const baseW =
    Number.isFinite(numW) && numW > 0 ? numW : STANDALONE_WINDOW_DEFAULTS.width;
  const baseH =
    Number.isFinite(numH) && numH > 0
      ? numH
      : STANDALONE_WINDOW_DEFAULTS.height;

  const capW =
    maxBounds && maxBounds.availWidth > 0
      ? Math.min(STANDALONE_WINDOW_DEFAULTS.maxWidth, maxBounds.availWidth)
      : STANDALONE_WINDOW_DEFAULTS.maxWidth;
  const capH =
    maxBounds && maxBounds.availHeight > 0
      ? Math.min(STANDALONE_WINDOW_DEFAULTS.maxHeight, maxBounds.availHeight)
      : STANDALONE_WINDOW_DEFAULTS.maxHeight;

  const minW = Math.min(STANDALONE_WINDOW_DEFAULTS.minWidth, capW);
  const minH = Math.min(STANDALONE_WINDOW_DEFAULTS.minHeight, capH);

  return {
    width: Math.max(minW, Math.min(capW, Math.round(baseW))),
    height: Math.max(minH, Math.min(capH, Math.round(baseH))),
  };
}

function computeRectIntersectionArea(
  rect: { x: number; y: number; width: number; height: number },
  display: DisplayBounds,
): number {
  const left = Math.max(rect.x, display.availLeft);
  const right = Math.min(
    rect.x + rect.width,
    display.availLeft + display.availWidth,
  );
  const top = Math.max(rect.y, display.availTop);
  const bottom = Math.min(
    rect.y + rect.height,
    display.availTop + display.availHeight,
  );
  if (right <= left || bottom <= top) {
    return 0;
  }
  return (right - left) * (bottom - top);
}

/**
 * Finds the connected display with the largest intersection area with `rect`.
 * Returns `intersected: false` with the primary display (`displays[0]`) when
 * `rect` lies completely off every connected display (e.g. unplugged monitor).
 */
export function findBestDisplayForRect(
  rect: { x: number; y: number; width: number; height: number },
  displays: readonly DisplayBounds[],
): { display: DisplayBounds; intersected: boolean } | null {
  const validDisplays = displays.filter(
    (d) =>
      Number.isFinite(d.availLeft) &&
      Number.isFinite(d.availTop) &&
      Number.isFinite(d.availWidth) &&
      Number.isFinite(d.availHeight) &&
      d.availWidth > 0 &&
      d.availHeight > 0,
  );
  if (validDisplays.length === 0) {
    return null;
  }

  let best = validDisplays[0];
  let bestArea = 0;
  for (const d of validDisplays) {
    const area = computeRectIntersectionArea(rect, d);
    if (area > bestArea) {
      bestArea = area;
      best = d;
    }
  }
  return { display: best, intersected: bestArea > 0 };
}

/**
 * Clamps persisted `(width, height, x, y)` window geometry cleanly inside the
 * currently connected display bounds (REQ-19 AC1).
 *
 * - Keeps windows on a still-connected secondary monitor (including negative
 *   `x`/`y` coordinates).
 * - If a previously used external monitor is disconnected, relocates and
 *   centers the window safely onto the primary display.
 */
export function clampWindowGeometryToDisplays(
  geometry: PersistedWindowGeometry,
  displays: readonly DisplayBounds[],
): ResolvedStandaloneWindowPlacement {
  const validDisplays = displays.filter(
    (d) =>
      Number.isFinite(d.availLeft) &&
      Number.isFinite(d.availTop) &&
      Number.isFinite(d.availWidth) &&
      Number.isFinite(d.availHeight) &&
      d.availWidth > 0 &&
      d.availHeight > 0,
  );

  if (validDisplays.length === 0) {
    const dims = clampWindowDimensions(geometry.width, geometry.height);
    const hasCoords = geometry.x !== null && geometry.y !== null;
    return {
      width: dims.width,
      height: dims.height,
      x: hasCoords ? Math.round(geometry.x!) : null,
      y: hasCoords ? Math.round(geometry.y!) : null,
      centerScreen: !hasCoords,
    };
  }

  if (geometry.x === null || geometry.y === null) {
    const primary = validDisplays[0];
    const dims = clampWindowDimensions(
      geometry.width,
      geometry.height,
      primary,
    );
    return {
      width: dims.width,
      height: dims.height,
      x: null,
      y: null,
      centerScreen: true,
    };
  }

  const rawDims = clampWindowDimensions(geometry.width, geometry.height);
  const matched = findBestDisplayForRect(
    {
      x: geometry.x,
      y: geometry.y,
      width: rawDims.width,
      height: rawDims.height,
    },
    validDisplays,
  )!;
  const target = matched.display;
  const dims = clampWindowDimensions(rawDims.width, rawDims.height, target);

  if (!matched.intersected) {
    // Saved external monitor is no longer connected: center cleanly on primary display
    const centeredX = Math.max(
      target.availLeft,
      Math.round(target.availLeft + (target.availWidth - dims.width) / 2),
    );
    const centeredY = Math.max(
      target.availTop,
      Math.round(target.availTop + (target.availHeight - dims.height) / 2),
    );
    return {
      width: dims.width,
      height: dims.height,
      x: centeredX,
      y: centeredY,
      centerScreen: false,
    };
  }

  const maxX = Math.max(
    target.availLeft,
    target.availLeft + target.availWidth - dims.width,
  );
  const maxY = Math.max(
    target.availTop,
    target.availTop + target.availHeight - dims.height,
  );

  return {
    width: dims.width,
    height: dims.height,
    x: Math.max(target.availLeft, Math.min(maxX, Math.round(geometry.x))),
    y: Math.max(target.availTop, Math.min(maxY, Math.round(geometry.y))),
    centerScreen: false,
  };
}

/**
 * Computes the placement for a newly opened standalone window (REQ-19 AC1 & AC2):
 * - First window: restores the last persisted size and `(x, y)` coordinates
 *   clamped to currently connected display bounds.
 * - Second+ simultaneous windows: cascades by `(+28px, +28px)` from the most
 *   recently opened window on its active display without stacking identically
 *   on top of another open window.
 */
export function resolveNextStandaloneWindowPlacement(options: {
  savedGeometry: PersistedWindowGeometry;
  openAnchors: readonly OpenWindowAnchor[];
  displays: readonly DisplayBounds[];
}): ResolvedStandaloneWindowPlacement {
  const { savedGeometry, openAnchors, displays } = options;

  if (openAnchors.length === 0) {
    return clampWindowGeometryToDisplays(savedGeometry, displays);
  }

  const last = openAnchors[openAnchors.length - 1];
  const matched = findBestDisplayForRect(last, displays);
  const targetDisplay = matched?.display;
  const dims = clampWindowDimensions(
    savedGeometry.width,
    savedGeometry.height,
    targetDisplay,
  );

  const cascaded = computeCascadedWindowPosition(
    { x: last.x, y: last.y },
    openAnchors.length,
    targetDisplay
      ? {
          availLeft: targetDisplay.availLeft,
          availTop: targetDisplay.availTop,
          availWidth: targetDisplay.availWidth,
          availHeight: targetDisplay.availHeight,
          width: dims.width,
          height: dims.height,
        }
      : undefined,
  );

  if (!cascaded) {
    return {
      width: dims.width,
      height: dims.height,
      x: null,
      y: null,
      centerScreen: true,
    };
  }

  let { x, y } = cascaded;
  const step = STANDALONE_WINDOW_DEFAULTS.cascadeOffsetPx;
  const collides = (cx: number, cy: number): boolean =>
    openAnchors.some((a) => Math.abs(a.x - cx) <= 4 && Math.abs(a.y - cy) <= 4);

  if (targetDisplay && collides(x, y)) {
    const maxX = Math.max(
      targetDisplay.availLeft,
      targetDisplay.availLeft + targetDisplay.availWidth - dims.width,
    );
    const maxY = Math.max(
      targetDisplay.availTop,
      targetDisplay.availTop + targetDisplay.availHeight - dims.height,
    );
    const spanX = Math.max(0, maxX - targetDisplay.availLeft);
    const spanY = Math.max(0, maxY - targetDisplay.availTop);
    const candidates: Array<{ cx: number; cy: number }> = [];
    for (let attempt = 1; attempt <= 8; attempt += 1) {
      const offset = attempt * step;
      // Try forward cascade, wrapped cascade, and backward cascade from bottom-right edges
      candidates.push(
        {
          cx: Math.max(targetDisplay.availLeft, Math.min(maxX, x + offset)),
          cy: Math.max(targetDisplay.availTop, Math.min(maxY, y + offset)),
        },
        {
          cx:
            targetDisplay.availLeft +
            (spanX > 0
              ? (x - targetDisplay.availLeft + offset) % (spanX + 1)
              : 0),
          cy:
            targetDisplay.availTop +
            (spanY > 0
              ? (y - targetDisplay.availTop + offset) % (spanY + 1)
              : 0),
        },
        {
          cx: Math.max(targetDisplay.availLeft, Math.min(maxX, x - offset)),
          cy: Math.max(targetDisplay.availTop, Math.min(maxY, y - offset)),
        },
      );
    }
    candidates.push(
      { cx: targetDisplay.availLeft, cy: targetDisplay.availTop },
      { cx: maxX, cy: targetDisplay.availTop },
      { cx: targetDisplay.availLeft, cy: maxY },
    );

    for (const candidate of candidates) {
      const cx = Math.round(candidate.cx);
      const cy = Math.round(candidate.cy);
      if (!collides(cx, cy)) {
        x = cx;
        y = cy;
        break;
      }
    }
  }

  return {
    width: dims.width,
    height: dims.height,
    x,
    y,
    centerScreen: false,
  };
}

/**
 * Computes staggered `(x, y)` coordinates when opening multiple simultaneous
 * standalone windows so they do not stack invisibly on top of each other.
 */
export function computeCascadedWindowPosition(
  anchor: { x: number; y: number } | null,
  openWindowCount: number,
  bounds?: {
    availLeft: number;
    availTop: number;
    availWidth: number;
    availHeight: number;
    width: number;
    height: number;
  },
): { x: number; y: number } | null {
  if (!anchor || openWindowCount <= 0) {
    return anchor;
  }
  const step = STANDALONE_WINDOW_DEFAULTS.cascadeOffsetPx;
  let x = anchor.x + step;
  let y = anchor.y + step;
  if (bounds) {
    const maxX = Math.max(
      bounds.availLeft,
      bounds.availLeft + bounds.availWidth - bounds.width,
    );
    const maxY = Math.max(
      bounds.availTop,
      bounds.availTop + bounds.availHeight - bounds.height,
    );
    if (x > maxX) {
      x = bounds.availLeft + ((openWindowCount * step) % Math.max(step, 280));
    }
    if (y > maxY) {
      y = bounds.availTop + ((openWindowCount * step) % Math.max(step, 220));
    }
    x = Math.max(bounds.availLeft, Math.min(maxX, Math.round(x)));
    y = Math.max(bounds.availTop, Math.min(maxY, Math.round(y)));
  }
  return { x: Math.round(x), y: Math.round(y) };
}

export interface StandaloneSessionHandle {
  noteId: number;
  isAlive(): boolean;
  focus(): void;
}

export interface StandaloneWindowRegistry<
  TSession extends StandaloneSessionHandle,
> {
  openOrFocus(
    noteId: number,
    createSession: () => TSession | null,
  ): { action: "focused" | "created" | "failed"; session: TSession | null };
  get(noteId: number): TSession | null;
  has(noteId: number): boolean;
  unregister(noteId: number, expectedSession?: TSession): boolean;
  getAll(): TSession[];
  size(): number;
  clear(): void;
}

/**
 * Pure multi-window deduplication registry keyed by `noteId` (REQ-14 AC3).
 * Guarantees multiple distinct notes can remain open simultaneously while
 * re-opening an already-open note focuses its existing window instead of
 * spawning a duplicate.
 */
export function createStandaloneWindowRegistry<
  TSession extends StandaloneSessionHandle,
>(): StandaloneWindowRegistry<TSession> {
  const sessions = new Map<number, TSession>();

  const pruneDead = (): void => {
    for (const [id, session] of sessions.entries()) {
      if (!session.isAlive()) {
        sessions.delete(id);
      }
    }
  };

  return {
    openOrFocus(noteId, createSession) {
      pruneDead();
      const existing = sessions.get(noteId);
      if (existing && existing.isAlive()) {
        existing.focus();
        return { action: "focused", session: existing };
      }
      const created = createSession();
      if (!created) {
        return { action: "failed", session: null };
      }
      sessions.set(noteId, created);
      return { action: "created", session: created };
    },

    get(noteId) {
      const existing = sessions.get(noteId);
      if (!existing) {
        return null;
      }
      if (!existing.isAlive()) {
        sessions.delete(noteId);
        return null;
      }
      return existing;
    },

    has(noteId) {
      return this.get(noteId) !== null;
    },

    unregister(noteId, expectedSession) {
      const existing = sessions.get(noteId);
      if (!existing) {
        return false;
      }
      if (expectedSession && existing !== expectedSession) {
        return false;
      }
      return sessions.delete(noteId);
    },

    getAll() {
      pruneDead();
      return Array.from(sessions.values());
    },

    size() {
      pruneDead();
      return sessions.size;
    },

    clear() {
      sessions.clear();
    },
  };
}
