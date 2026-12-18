import type { HeadingNode } from "./types";

export interface OutlineTreeNode extends HeadingNode {
  /** Visual nesting depth starting at 0 for top-level roots */
  depth: number;
  /** Parent heading ID, or `null` for top-level roots */
  parentId: string | null;
  /** Nested descendant headings */
  children: OutlineTreeNode[];
}

/**
 * Builds a genuine nested hierarchical outline tree from a flat list of
 * AST-extracted `H1`–`H6` headings (REQ-15 AC1).
 *
 * Uses a monotonic level stack so every heading nests cleanly under the
 * nearest preceding heading with a strictly smaller level (`parent.level < level`).
 * Skipped levels (e.g. `H1 -> H3 -> H2`) and non-H1 roots (`H2 -> H3 -> H1`)
 * are handled cleanly without dropping or misordering any heading.
 */
export function buildOutlineTree(
  headings: readonly HeadingNode[],
): OutlineTreeNode[] {
  const roots: OutlineTreeNode[] = [];
  const stack: OutlineTreeNode[] = [];

  for (const heading of headings) {
    while (stack.length > 0 && stack[stack.length - 1].level >= heading.level) {
      stack.pop();
    }

    const parent = stack.length > 0 ? stack[stack.length - 1] : null;
    const node: OutlineTreeNode = {
      id: heading.id,
      level: heading.level,
      text: heading.text,
      line: heading.line,
      depth: parent ? parent.depth + 1 : 0,
      parentId: parent ? parent.id : null,
      children: [],
    };

    if (parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push(node);
  }

  return roots;
}

/**
 * Collects all heading IDs that have at least one nested child branch.
 */
export function collectOutlineBranchIds(
  roots: readonly OutlineTreeNode[],
): Set<string> {
  const ids = new Set<string>();
  const walk = (nodes: readonly OutlineTreeNode[]): void => {
    for (const node of nodes) {
      if (node.children.length > 0) {
        ids.add(node.id);
        walk(node.children);
      }
    }
  };
  walk(roots);
  return ids;
}

/**
 * Returns the ordered ancestor IDs from root down to the immediate parent of
 * `targetId` (excluding `targetId` itself). Returns `[]` if `targetId` is a root
 * or not present in the tree.
 */
export function findOutlineAncestorIds(
  roots: readonly OutlineTreeNode[],
  targetId: string | null,
): string[] {
  if (!targetId) {
    return [];
  }
  const path: string[] = [];

  const dfs = (nodes: readonly OutlineTreeNode[]): boolean => {
    for (const node of nodes) {
      if (node.id === targetId) {
        return true;
      }
      if (node.children.length > 0) {
        path.push(node.id);
        if (dfs(node.children)) {
          return true;
        }
        path.pop();
      }
    }
    return false;
  };

  return dfs(roots) ? path : [];
}

/**
 * Resolves the heading ID that should be visually highlighted and scrolled into
 * view in the outline sidebar when `activeId` is active:
 * - If `activeId` is visible (none of its ancestors are collapsed), returns
 *   `{ visibleTargetId: activeId, isCollapsedAncestor: false }`.
 * - If an ancestor branch is collapsed, returns the outermost collapsed ancestor
 *   so scroll-spy stays clearly oriented without unexpectedly forcing closed
 *   branches open.
 */
export function resolveVisibleActiveOutlineNode(
  roots: readonly OutlineTreeNode[],
  activeId: string | null,
  collapsedBranchIds: ReadonlySet<string>,
): { visibleTargetId: string | null; isCollapsedAncestor: boolean } {
  if (!activeId) {
    return { visibleTargetId: null, isCollapsedAncestor: false };
  }
  const ancestors = findOutlineAncestorIds(roots, activeId);
  for (const ancestorId of ancestors) {
    if (collapsedBranchIds.has(ancestorId)) {
      return {
        visibleTargetId: ancestorId,
        isCollapsedAncestor: true,
      };
    }
  }
  return {
    visibleTargetId: activeId,
    isCollapsedAncestor: false,
  };
}

export interface FilteredOutlineTreeNode extends OutlineTreeNode {
  /** Whether this heading's own text matched the active filter query */
  matchedSelf: boolean;
  /** Non-overlapping `[start, end)` match intervals inside `text` */
  matchRanges: Array<[number, number]>;
  /** True when retained strictly as an ancestor of a matched descendant */
  isContextAncestor: boolean;
  children: FilteredOutlineTreeNode[];
}

export interface OutlineFilterResult {
  query: string;
  nodes: FilteredOutlineTreeNode[];
  matchCount: number;
  visibleCount: number;
}

function mergeMatchRanges(
  ranges: Array<[number, number]>,
): Array<[number, number]> {
  if (ranges.length <= 1) {
    return ranges;
  }
  const sorted = ranges.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [sorted[0]];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], curr[1]);
    } else {
      merged.push([curr[0], curr[1]]);
    }
  }
  return merged;
}

/**
 * Case-insensitive token matcher for outline headings.
 * Every whitespace-separated token in `query` must appear inside `text`
 * (e.g. `"att layer"` matches `"Attention Layer"`). Returns merged highlight
 * ranges when matched, or `null` otherwise.
 */
export function matchOutlineHeadingText(
  text: string,
  rawQuery: string,
): Array<[number, number]> | null {
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    return [];
  }
  const tokens = trimmed
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  if (tokens.length === 0) {
    return [];
  }

  const lowerText = text.toLowerCase();
  const ranges: Array<[number, number]> = [];
  for (const token of tokens) {
    let searchFrom = 0;
    let foundAny = false;
    while (searchFrom < lowerText.length) {
      const idx = lowerText.indexOf(token, searchFrom);
      if (idx === -1) {
        break;
      }
      foundAny = true;
      ranges.push([idx, Math.min(text.length, idx + token.length)]);
      searchFrom = idx + token.length;
    }
    if (!foundAny) {
      return null;
    }
  }
  return mergeMatchRanges(ranges);
}

/**
 * Filters a nested outline tree in real time while preserving the full
 * ancestor hierarchy for every matched child heading (REQ-16 AC2).
 */
export function filterOutlineTree(
  roots: readonly OutlineTreeNode[],
  rawQuery: string,
): OutlineFilterResult {
  const query = rawQuery.trim();
  let matchCount = 0;
  let visibleCount = 0;

  const walk = (
    nodes: readonly OutlineTreeNode[],
  ): FilteredOutlineTreeNode[] => {
    const kept: FilteredOutlineTreeNode[] = [];
    for (const node of nodes) {
      const filteredChildren = walk(node.children);
      const ranges = query ? matchOutlineHeadingText(node.text, query) : [];
      const matchedSelf = query ? ranges !== null : true;

      if (!matchedSelf && filteredChildren.length === 0) {
        continue;
      }

      if (query && matchedSelf) {
        matchCount += 1;
      }
      visibleCount += 1;

      kept.push({
        id: node.id,
        level: node.level,
        text: node.text,
        line: node.line,
        depth: node.depth,
        parentId: node.parentId,
        matchedSelf,
        matchRanges: ranges ?? [],
        isContextAncestor: Boolean(query) && !matchedSelf,
        children: filteredChildren,
      });
    }
    return kept;
  };

  const nodes = walk(roots);
  if (!query) {
    matchCount = visibleCount;
  }

  return {
    query,
    nodes,
    matchCount,
    visibleCount,
  };
}

/**
 * Finds the first heading in a filtered outline tree that directly matched the
 * active query (useful for pressing Enter inside the filter input).
 */
export function findFirstMatchedOutlineNode(
  nodes: readonly FilteredOutlineTreeNode[],
): FilteredOutlineTreeNode | null {
  for (const node of nodes) {
    if (node.matchedSelf) {
      return node;
    }
    const childMatch = findFirstMatchedOutlineNode(node.children);
    if (childMatch) {
      return childMatch;
    }
  }
  return null;
}
