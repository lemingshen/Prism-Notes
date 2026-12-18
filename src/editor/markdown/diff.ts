export interface DiffLine {
  kind: "same" | "removed" | "added";
  text: string;
  oldLine: number | null;
  newLine: number | null;
}

export type DiffDisplayRow =
  { type: "line"; line: DiffLine } | { type: "skip"; hiddenCount: number };

export interface LineDiffResult {
  lines: DiffLine[];
  addedCount: number;
  removedCount: number;
}

const MAX_LCS_CELLS = 1_500_000;

function splitLines(text: string): string[] {
  if (!text) {
    return [];
  }
  return text.replace(/\r\n?/g, "\n").split("\n");
}

/**
 * Computes a clean line-by-line unified diff between `previousText` and `currentText`.
 * Trims common prefix/suffix first so LCS remains sub-millisecond even on large notes,
 * with a linear fallback when the changed middle exceeds MAX_LCS_CELLS.
 */
export function computeLineDiff(
  previousText: string,
  currentText: string,
): LineDiffResult {
  const oldLines = splitLines(previousText);
  const newLines = splitLines(currentText);

  let prefixLen = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefixLen < minLen && oldLines[prefixLen] === newLines[prefixLen]) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    oldLines[oldLines.length - 1 - suffixLen] ===
      newLines[newLines.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const lines: DiffLine[] = [];
  let addedCount = 0;
  let removedCount = 0;

  for (let i = 0; i < prefixLen; i += 1) {
    lines.push({
      kind: "same",
      text: oldLines[i],
      oldLine: i + 1,
      newLine: i + 1,
    });
  }

  const oldMid = oldLines.slice(prefixLen, oldLines.length - suffixLen);
  const newMid = newLines.slice(prefixLen, newLines.length - suffixLen);
  const m = oldMid.length;
  const n = newMid.length;

  if (m === 0 && n > 0) {
    for (let j = 0; j < n; j += 1) {
      lines.push({
        kind: "added",
        text: newMid[j],
        oldLine: null,
        newLine: prefixLen + j + 1,
      });
      addedCount += 1;
    }
  } else if (n === 0 && m > 0) {
    for (let i = 0; i < m; i += 1) {
      lines.push({
        kind: "removed",
        text: oldMid[i],
        oldLine: prefixLen + i + 1,
        newLine: null,
      });
      removedCount += 1;
    }
  } else if (m > 0 && n > 0) {
    if (m * n <= MAX_LCS_CELLS) {
      const width = n + 1;
      const dp = new Uint32Array((m + 1) * width);

      for (let i = m - 1; i >= 0; i -= 1) {
        const rowOffset = i * width;
        const nextRowOffset = (i + 1) * width;
        for (let j = n - 1; j >= 0; j -= 1) {
          if (oldMid[i] === newMid[j]) {
            dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
          } else {
            const down = dp[nextRowOffset + j];
            const right = dp[rowOffset + j + 1];
            dp[rowOffset + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        if (oldMid[i] === newMid[j]) {
          lines.push({
            kind: "same",
            text: oldMid[i],
            oldLine: prefixLen + i + 1,
            newLine: prefixLen + j + 1,
          });
          i += 1;
          j += 1;
        } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
          lines.push({
            kind: "removed",
            text: oldMid[i],
            oldLine: prefixLen + i + 1,
            newLine: null,
          });
          removedCount += 1;
          i += 1;
        } else {
          lines.push({
            kind: "added",
            text: newMid[j],
            oldLine: null,
            newLine: prefixLen + j + 1,
          });
          addedCount += 1;
          j += 1;
        }
      }
      while (i < m) {
        lines.push({
          kind: "removed",
          text: oldMid[i],
          oldLine: prefixLen + i + 1,
          newLine: null,
        });
        removedCount += 1;
        i += 1;
      }
      while (j < n) {
        lines.push({
          kind: "added",
          text: newMid[j],
          oldLine: null,
          newLine: prefixLen + j + 1,
        });
        addedCount += 1;
        j += 1;
      }
    } else {
      // Safe O(m + n) fallback for massive rewrites
      for (let i = 0; i < m; i += 1) {
        lines.push({
          kind: "removed",
          text: oldMid[i],
          oldLine: prefixLen + i + 1,
          newLine: null,
        });
        removedCount += 1;
      }
      for (let j = 0; j < n; j += 1) {
        lines.push({
          kind: "added",
          text: newMid[j],
          oldLine: null,
          newLine: prefixLen + j + 1,
        });
        addedCount += 1;
      }
    }
  }

  for (let s = 0; s < suffixLen; s += 1) {
    const oldIdx = oldLines.length - suffixLen + s;
    const newIdx = newLines.length - suffixLen + s;
    lines.push({
      kind: "same",
      text: oldLines[oldIdx],
      oldLine: oldIdx + 1,
      newLine: newIdx + 1,
    });
  }

  return { lines, addedCount, removedCount };
}

/**
 * Collapses long stretches of unchanged lines so the Conflict Diff Drawer
 * highlights edits clearly inside Zotero's compact sidebar.
 */
export function buildCompactDiffRows(
  diffLines: DiffLine[],
  contextLines = 3,
): DiffDisplayRow[] {
  if (diffLines.length === 0) {
    return [];
  }

  const changedIndices: number[] = [];
  for (let i = 0; i < diffLines.length; i += 1) {
    if (diffLines[i].kind !== "same") {
      changedIndices.push(i);
    }
  }

  if (changedIndices.length === 0) {
    return diffLines.map((line) => ({ type: "line", line }));
  }

  const keep = new Uint8Array(diffLines.length);
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(diffLines.length - 1, idx + contextLines);
    for (let k = start; k <= end; k += 1) {
      keep[k] = 1;
    }
  }

  const rows: DiffDisplayRow[] = [];
  let i = 0;
  while (i < diffLines.length) {
    if (keep[i]) {
      rows.push({ type: "line", line: diffLines[i] });
      i += 1;
    } else {
      let hiddenCount = 0;
      while (i < diffLines.length && !keep[i]) {
        hiddenCount += 1;
        i += 1;
      }
      rows.push({ type: "skip", hiddenCount });
    }
  }

  return rows;
}
