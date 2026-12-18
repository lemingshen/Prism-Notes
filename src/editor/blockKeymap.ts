import { syntaxTree } from "@codemirror/language";
import type { EditorState, TransactionSpec } from "@codemirror/state";
import type { EditorView, KeyBinding } from "@codemirror/view";
import {
  activeEditBlockField,
  closeBlockEditEffect,
  openBlockEditEffect,
} from "./livePreview";

const TASK_ITEM_REGEX = /^(\s*)((?:[-*+]|\d+[.)])\s+)\[([ xX])\](\s+|$)(.*)$/;
const BULLET_ITEM_REGEX = /^(\s*)([-*+])(\s+)(.*)$/;
const ORDERED_ITEM_REGEX = /^(\s*)(\d+)([.)])(\s+)(.*)$/;
const BLOCKQUOTE_LINE_REGEX = /^(\s*(?:>\s?)+)(.*)$/;
const ATX_HEADING_REGEX = /^(\s*#{1,6}\s+)(.*)$/;
const TABLE_SEP_REGEX = /^\s*\|?[\s:|-]+\|[\s:|-]*$/;
const SINGLE_LINE_MATH_REGEX = /^\s*\$\$(.+?)\$\$\s*$/;
const TOC_LINE_REGEX = /^\s*\[TOCM?\]\s*$/;

interface EnclosingBlock {
  kind: "code" | "math" | "table" | "toc";
  from: number;
  to: number;
  startLine: number;
  endLine: number;
}

/**
 * Finds an enclosing fenced code block, multi-line `$$` math block, or GFM table
 * containing `pos`.
 */
export function findEnclosingBlock(
  state: EditorState,
  pos: number,
): EnclosingBlock | null {
  const doc = state.doc;
  const tree = syntaxTree(state);
  let found: EnclosingBlock | null = null;

  tree.iterate({
    from: pos,
    to: pos,
    enter(node) {
      if (node.name === "FencedCode" || node.name === "CodeBlock") {
        const s = doc.lineAt(node.from);
        const e = doc.lineAt(node.to);
        found = {
          kind: "code",
          from: s.from,
          to: e.to,
          startLine: s.number,
          endLine: e.number,
        };
        return false;
      }
      if (node.name === "Table") {
        const s = doc.lineAt(node.from);
        const e = doc.lineAt(node.to);
        found = {
          kind: "table",
          from: s.from,
          to: e.to,
          startLine: s.number,
          endLine: e.number,
        };
        return false;
      }
      return undefined;
    },
  });

  if (found) {
    return found;
  }

  // Check single-line `$$...$$` display math or `[TOC]`/`[TOCM]` block
  const activeLine = doc.lineAt(pos);
  if (SINGLE_LINE_MATH_REGEX.test(activeLine.text)) {
    return {
      kind: "math",
      from: activeLine.from,
      to: activeLine.to,
      startLine: activeLine.number,
      endLine: activeLine.number,
    };
  }
  if (TOC_LINE_REGEX.test(activeLine.text)) {
    return {
      kind: "toc",
      from: activeLine.from,
      to: activeLine.to,
      startLine: activeLine.number,
      endLine: activeLine.number,
    };
  }

  // Detect enclosing multi-line `$$\n...\n$$` math block
  const curLine = doc.lineAt(pos).number;
  let openLn = -1;
  for (let ln = curLine; ln >= 1; ln -= 1) {
    const text = doc.line(ln).text;
    if (/^\s*\$\$\s*$/.test(text)) {
      if (ln < curLine) {
        openLn = ln;
        break;
      }
      // Cursor is on a `$$` fence line itself — check whether it opens or closes
      let priorDelims = 0;
      for (let prev = 1; prev < ln; prev += 1) {
        if (/^\s*\$\$\s*$/.test(doc.line(prev).text)) {
          priorDelims += 1;
        }
      }
      if (priorDelims % 2 === 0) {
        openLn = ln;
      } else {
        // Closing fence: scan backward for its matching opening fence
        for (let prev = ln - 1; prev >= 1; prev -= 1) {
          if (/^\s*\$\$\s*$/.test(doc.line(prev).text)) {
            openLn = prev;
            break;
          }
        }
      }
      break;
    }
  }

  if (openLn !== -1) {
    let closeLn = -1;
    for (let ln = openLn + 1; ln <= doc.lines; ln += 1) {
      if (/^\s*\$\$\s*$/.test(doc.line(ln).text)) {
        closeLn = ln;
        break;
      }
    }
    if (closeLn !== -1 && curLine >= openLn && curLine <= closeLn) {
      const s = doc.line(openLn);
      const e = doc.line(closeLn);
      return {
        kind: "math",
        from: s.from,
        to: e.to,
        startLine: openLn,
        endLine: closeLn,
      };
    }
  }

  return null;
}

function getTableCellRanges(
  lineFrom: number,
  text: string,
): Array<{ from: number; to: number }> {
  const pipeIndices: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\\" && i + 1 < text.length) {
      i += 1;
      continue;
    }
    if (text[i] === "|") {
      pipeIndices.push(i);
    }
  }

  if (pipeIndices.length === 0) {
    return [];
  }

  const trimmed = text.trim();
  const hasLeading = trimmed.startsWith("|");
  const hasTrailing = trimmed.endsWith("|");

  const boundaries: number[] = [];
  if (!hasLeading) {
    boundaries.push(-1);
  }
  boundaries.push(...pipeIndices);
  if (!hasTrailing) {
    boundaries.push(text.length);
  }

  const cells: Array<{ from: number; to: number }> = [];
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const rawStart = boundaries[i] + 1;
    const rawEnd = boundaries[i + 1];
    const slice = text.slice(rawStart, rawEnd);
    const leadingSpaces = slice.length - slice.trimStart().length;
    const trimmedContent = slice.trim();
    if (trimmedContent.length === 0) {
      const mid =
        rawStart + Math.min(1, Math.max(0, Math.floor(slice.length / 2)));
      cells.push({ from: lineFrom + mid, to: lineFrom + mid });
    } else {
      const start = lineFrom + rawStart + leadingSpaces;
      cells.push({ from: start, to: start + trimmedContent.length });
    }
  }

  return cells;
}

function countTableColumns(text: string): number {
  const cells = getTableCellRanges(0, text);
  return Math.max(1, cells.length);
}

function buildEmptyTableRow(cols: number, hasOuterPipes: boolean): string {
  const inner = Array.from({ length: cols }, () => "  ").join("|");
  return hasOuterPipes ? `|${inner}|` : inner.trim();
}

function isRowAllEmpty(text: string): boolean {
  const stripped = text.replace(/\|/g, "").trim();
  return stripped.length === 0;
}

function moveTableCell(view: EditorView, direction: 1 | -1): boolean {
  const state = view.state;
  const sel = state.selection.main;
  const block = findEnclosingBlock(state, sel.head);
  if (!block || block.kind !== "table") {
    return false;
  }

  const doc = state.doc;
  const curLine = doc.lineAt(sel.head);
  const cells = getTableCellRanges(curLine.from, curLine.text);
  if (cells.length === 0) {
    return false;
  }

  // Locate current cell index
  let curIdx = 0;
  for (let i = 0; i < cells.length; i += 1) {
    if (sel.head >= cells[i].from - 1) {
      curIdx = i;
    }
  }

  const nextIdx = curIdx + direction;
  if (nextIdx >= 0 && nextIdx < cells.length) {
    const target = cells[nextIdx];
    view.dispatch({
      selection: { anchor: target.from, head: target.to },
      scrollIntoView: true,
    });
    return true;
  }

  // Move across rows, skipping the alignment separator row (`| --- | --- |`)
  let targetLn = curLine.number + direction;
  while (
    targetLn >= block.startLine &&
    targetLn <= block.endLine &&
    TABLE_SEP_REGEX.test(doc.line(targetLn).text)
  ) {
    targetLn += direction;
  }

  if (targetLn >= block.startLine && targetLn <= block.endLine) {
    const targetLine = doc.line(targetLn);
    const targetCells = getTableCellRanges(targetLine.from, targetLine.text);
    if (targetCells.length > 0) {
      const chosen =
        direction > 0 ? targetCells[0] : targetCells[targetCells.length - 1];
      view.dispatch({
        selection: { anchor: chosen.from, head: chosen.to },
        scrollIntoView: true,
      });
      return true;
    }
  }

  // Tabbing past the very last cell appends a new row automatically (Typora style)
  if (direction > 0) {
    const headerText = doc.line(block.startLine).text;
    const cols = countTableColumns(headerText);
    const hasOuterPipes = headerText.trim().startsWith("|");
    const newRow = buildEmptyTableRow(cols, hasOuterPipes);
    const insertPos = block.to;
    const caretPos = insertPos + 1 + (hasOuterPipes ? 2 : 0);
    view.dispatch({
      changes: { from: insertPos, to: insertPos, insert: `\n${newRow}` },
      selection: { anchor: caretPos },
      scrollIntoView: true,
    });
    return true;
  }

  return false;
}

/**
 * Exits an active code/math/table block cleanly onto a paragraph directly below,
 * creating a blank line if the block sits at the end of the document.
 */
export function exitBlockBelow(view: EditorView): boolean {
  const state = view.state;
  const sel = state.selection.main;
  const block = findEnclosingBlock(state, sel.head);
  if (!block) {
    return false;
  }

  const doc = state.doc;
  if (block.endLine < doc.lines) {
    const nextLine = doc.line(block.endLine + 1);
    view.dispatch({
      effects: closeBlockEditEffect.of(undefined),
      selection: { anchor: nextLine.from },
      scrollIntoView: true,
    });
    return true;
  }

  // Block is at EOF: insert a fresh paragraph line below so cursor is never trapped
  view.dispatch({
    changes: { from: block.to, to: block.to, insert: "\n\n" },
    effects: closeBlockEditEffect.of(undefined),
    selection: { anchor: block.to + 2 },
    scrollIntoView: true,
  });
  return true;
}

/**
 * Toggles inline Markdown source editing for the current block or line without
 * jumping the viewport scroll position. Pressing Escape or moving away re-renders.
 */
export function toggleInlineSourceEdit(view: EditorView): boolean {
  if (view.state.readOnly) {
    return false;
  }
  const active = view.state.field(activeEditBlockField, false);
  const prevScrollTop = view.scrollDOM.scrollTop;
  const sel = view.state.selection.main;
  const block = findEnclosingBlock(view.state, sel.head);

  const isAlreadyExplicitlyEditing =
    active !== null &&
    active !== undefined &&
    (active.explicit ||
      active.mode === "inline" ||
      (block !== null && active.from <= block.to && active.to >= block.from));

  if (isAlreadyExplicitlyEditing) {
    view.dispatch({ effects: closeBlockEditEffect.of(undefined) });
    view.scrollDOM.scrollTop = prevScrollTop;
    return true;
  }

  const range = block
    ? {
        from: block.from,
        to: block.to,
        mode: "block" as const,
        explicit: true,
      }
    : (() => {
        const line = view.state.doc.lineAt(sel.head);
        return {
          from: line.from,
          to: line.to,
          mode: "inline" as const,
          explicit: true,
        };
      })();

  view.dispatch({
    effects: openBlockEditEffect.of(range),
  });
  view.scrollDOM.scrollTop = prevScrollTop;
  return true;
}

/**
 * Sets or toggles ATX heading level (1..6) on the current line, or resets to a
 * plain paragraph when `level === 0` or the line is already at that heading level.
 */
export function setHeadingLevel(view: EditorView, level: number): boolean {
  if (view.state.readOnly) {
    return false;
  }
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  const existing = /^(\s*)(#{1,6})(\s+)(.*)$/.exec(line.text);
  const prefix = level > 0 ? `${"#".repeat(level)} ` : "";

  if (existing) {
    const currentLevel = existing[2].length;
    const indent = existing[1];
    const body = existing[4];
    const replacement =
      level === 0 || currentLevel === level
        ? `${indent}${body}`
        : `${indent}${prefix}${body}`;
    const delta = replacement.length - line.text.length;
    const nextHead = Math.max(
      line.from,
      Math.min(
        line.from + replacement.length,
        view.state.selection.main.head + delta,
      ),
    );
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: replacement },
      selection: { anchor: nextHead },
    });
    return true;
  }

  if (level === 0) {
    return true;
  }

  const replacement = `${prefix}${line.text}`;
  const nextHead = view.state.selection.main.head + prefix.length;
  view.dispatch({
    changes: { from: line.from, to: line.to, insert: replacement },
    selection: { anchor: nextHead },
  });
  return true;
}

function handleBlockEnter(view: EditorView): boolean {
  if (view.state.readOnly) {
    return false;
  }
  const state = view.state;
  const sel = state.selection.main;
  if (!sel.empty) {
    return false;
  }

  const doc = state.doc;
  const line = doc.lineAt(sel.head);
  const text = line.text;
  const block = findEnclosingBlock(state, sel.head);

  // 1. Inside a GFM table
  if (block && block.kind === "table") {
    // Pressing Enter on an empty row (piped or pipe-less) exits the table cleanly and renders it
    if (
      line.number > block.startLine + 1 &&
      text.includes("|") &&
      isRowAllEmpty(text)
    ) {
      const replaceFrom = Math.max(0, line.from - 1);
      view.dispatch({
        changes: { from: replaceFrom, to: line.to, insert: "\n\n" },
        effects: closeBlockEditEffect.of(undefined),
        selection: { anchor: replaceFrom + 2 },
        scrollIntoView: true,
      });
      return true;
    }

    // Pressing Enter on a populated row appends a matching row directly below
    const headerText = doc.line(block.startLine).text;
    const cols = countTableColumns(headerText);
    const hasOuterPipes = headerText.trim().startsWith("|");
    const newRow = buildEmptyTableRow(cols, hasOuterPipes);
    const caretPos = line.to + 1 + (hasOuterPipes ? 2 : 0);
    view.dispatch({
      changes: { from: line.to, to: line.to, insert: `\n${newRow}` },
      selection: { anchor: caretPos },
      scrollIntoView: true,
    });
    return true;
  }

  // 2. On the closing fence line of a fenced code or `$$` math block -> exit below & render
  if (block && (block.kind === "code" || block.kind === "math")) {
    if (line.number === block.endLine && sel.head === line.to) {
      return exitBlockBelow(view);
    }
    return false;
  }

  // 3. Task list continuation & empty-item exit
  const taskMatch = TASK_ITEM_REGEX.exec(text);
  if (taskMatch) {
    const indent = taskMatch[1];
    const listMarker = taskMatch[2];
    const content = taskMatch[5];
    if (!content.trim() && sel.head === line.to) {
      // Empty task item -> exit list cleanly
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: "" },
        selection: { anchor: line.from },
      });
      return true;
    }
    // Continue with a fresh unchecked task item (incrementing ordered number if needed)
    const ordNum = /^(\d+)([.)]\s+)$/.exec(listMarker);
    const nextMarker = ordNum
      ? `${Number(ordNum[1]) + 1}${ordNum[2]}`
      : listMarker;
    const prefix = `${indent}${nextMarker}[ ] `;
    view.dispatch({
      changes: { from: sel.head, to: sel.head, insert: `\n${prefix}` },
      selection: { anchor: sel.head + 1 + prefix.length },
      scrollIntoView: true,
    });
    return true;
  }

  // 4. Bullet list continuation & empty-item exit
  const bulletMatch = BULLET_ITEM_REGEX.exec(text);
  if (bulletMatch) {
    const indent = bulletMatch[1];
    const marker = bulletMatch[2];
    const content = bulletMatch[4];
    if (!content.trim() && sel.head === line.to) {
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: "" },
        selection: { anchor: line.from },
      });
      return true;
    }
    const prefix = `${indent}${marker} `;
    view.dispatch({
      changes: { from: sel.head, to: sel.head, insert: `\n${prefix}` },
      selection: { anchor: sel.head + 1 + prefix.length },
      scrollIntoView: true,
    });
    return true;
  }

  // 5. Ordered list continuation (auto-increment) & empty-item exit
  const ordMatch = ORDERED_ITEM_REGEX.exec(text);
  if (ordMatch) {
    const indent = ordMatch[1];
    const num = Number(ordMatch[2]);
    const delim = ordMatch[3];
    const content = ordMatch[5];
    if (!content.trim() && sel.head === line.to) {
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: "" },
        selection: { anchor: line.from },
      });
      return true;
    }
    const prefix = `${indent}${num + 1}${delim} `;
    view.dispatch({
      changes: { from: sel.head, to: sel.head, insert: `\n${prefix}` },
      selection: { anchor: sel.head + 1 + prefix.length },
      scrollIntoView: true,
    });
    return true;
  }

  // 6. Blockquote continuation & empty-quote exit
  const bqMatch = BLOCKQUOTE_LINE_REGEX.exec(text);
  if (bqMatch) {
    const rawPrefix = bqMatch[1];
    const content = bqMatch[2];
    if (!content.trim() && sel.head === line.to) {
      // Drop one blockquote depth (`>> ` -> `> `, `> ` -> normal paragraph)
      const rawReduced = rawPrefix.replace(/>\s?$/, "");
      const reduced =
        rawReduced.trim().length > 0 && !rawReduced.endsWith(" ")
          ? `${rawReduced} `
          : rawReduced;
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: reduced },
        selection: { anchor: line.from + reduced.length },
      });
      return true;
    }
    const normalizedPrefix = rawPrefix.endsWith(" ")
      ? rawPrefix
      : `${rawPrefix} `;
    view.dispatch({
      changes: {
        from: sel.head,
        to: sel.head,
        insert: `\n${normalizedPrefix}`,
      },
      selection: { anchor: sel.head + 1 + normalizedPrefix.length },
      scrollIntoView: true,
    });
    return true;
  }

  return false;
}

function handleBlockShiftEnter(view: EditorView): boolean {
  if (view.state.readOnly) {
    return false;
  }
  const state = view.state;
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.head);
  const text = line.text;
  const block = findEnclosingBlock(state, sel.head);

  // Inside a table cell: insert inline `<br />` without breaking the row
  if (block && block.kind === "table") {
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: "<br />" },
      selection: { anchor: sel.from + 6 },
      scrollIntoView: true,
    });
    return true;
  }

  // Inside a code or math block: insert a plain newline without exiting
  if (block && (block.kind === "code" || block.kind === "math")) {
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: "\n" },
      selection: { anchor: sel.from + 1 },
      scrollIntoView: true,
    });
    return true;
  }

  // Inside a blockquote: insert a hard Markdown line break staying inside the quote
  const bqMatch = BLOCKQUOTE_LINE_REGEX.exec(text);
  if (bqMatch) {
    const prefix = bqMatch[1].endsWith(" ") ? bqMatch[1] : `${bqMatch[1]} `;
    const insertion = `  \n${prefix}`;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: insertion },
      selection: { anchor: sel.from + insertion.length },
      scrollIntoView: true,
    });
    return true;
  }

  // Inside a list/task item: insert an indented continuation line without adding a bullet
  const listIndentMatch = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/.exec(
    text,
  );
  if (listIndentMatch) {
    const continuation = `\n${listIndentMatch[1]}  `;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: continuation },
      selection: { anchor: sel.from + continuation.length },
      scrollIntoView: true,
    });
    return true;
  }

  return false;
}

function handleBlockTab(view: EditorView, outdent: boolean): boolean {
  if (view.state.readOnly) {
    return false;
  }
  const state = view.state;
  const sel = state.selection.main;
  const block = findEnclosingBlock(state, sel.head);

  // Inside a table: Tab / Shift+Tab navigates between cells (and appends rows)
  if (block && block.kind === "table") {
    return moveTableCell(view, outdent ? -1 : 1);
  }

  const line = state.doc.lineAt(sel.head);
  const text = line.text;

  // Inside a code/math block OR list/task item: 2-space indent / outdent
  const isListLine =
    TASK_ITEM_REGEX.test(text) ||
    BULLET_ITEM_REGEX.test(text) ||
    ORDERED_ITEM_REGEX.test(text);

  if (
    isListLine ||
    (block && (block.kind === "code" || block.kind === "math"))
  ) {
    if (outdent) {
      const leading = /^( {1,2}|\t)/.exec(text);
      if (!leading) {
        return true;
      }
      const removeLen = leading[1].length;
      view.dispatch({
        changes: { from: line.from, to: line.from + removeLen, insert: "" },
        selection: {
          anchor: Math.max(line.from, sel.anchor - removeLen),
          head: Math.max(line.from, sel.head - removeLen),
        },
      });
      return true;
    }

    view.dispatch({
      changes: { from: line.from, to: line.from, insert: "  " },
      selection: {
        anchor: sel.anchor + 2,
        head: sel.head + 2,
      },
    });
    return true;
  }

  return false;
}

function handleBlockBackspace(view: EditorView): boolean {
  if (view.state.readOnly) {
    return false;
  }
  const state = view.state;
  const sel = state.selection.main;
  if (!sel.empty) {
    return false;
  }

  const doc = state.doc;
  const line = doc.lineAt(sel.head);
  const text = line.text;

  // 1. Backspace on an empty fenced code or `$$` math block removes the empty block cleanly
  const block = findEnclosingBlock(state, sel.head);
  if (
    block &&
    (block.kind === "code" || block.kind === "math") &&
    block.endLine - block.startLine <= 2
  ) {
    const innerText =
      block.endLine - block.startLine === 2
        ? doc.line(block.startLine + 1).text.trim()
        : "";
    if (
      !innerText &&
      line.number === block.startLine + 1 &&
      sel.head === line.from
    ) {
      view.dispatch({
        changes: { from: block.from, to: block.to, insert: "" },
        effects: closeBlockEditEffect.of(undefined),
        selection: { anchor: block.from },
      });
      return true;
    }
  }

  // 2. Backspace right at start of ATX heading content (`## |Title`) -> convert to paragraph
  const headingMatch = ATX_HEADING_REGEX.exec(text);
  if (headingMatch) {
    const contentStart = line.from + headingMatch[1].length;
    if (sel.head === contentStart) {
      view.dispatch({
        changes: { from: line.from, to: contentStart, insert: "" },
        selection: { anchor: line.from },
      });
      return true;
    }
  }

  // 3. Backspace right at start of a task item (`- [ ] |Task`) -> outdent or strip marker
  const taskMatch = TASK_ITEM_REGEX.exec(text);
  if (taskMatch) {
    const markerLen =
      taskMatch[1].length + taskMatch[2].length + 3 + taskMatch[4].length;
    const contentStart = line.from + markerLen;
    if (sel.head === contentStart) {
      if (taskMatch[1].length >= 2) {
        view.dispatch({
          changes: { from: line.from, to: line.from + 2, insert: "" },
          selection: { anchor: contentStart - 2 },
        });
      } else {
        view.dispatch({
          changes: { from: line.from, to: contentStart, insert: "" },
          selection: { anchor: line.from },
        });
      }
      return true;
    }
  }

  // 4. Backspace right at start of a bullet or ordered list item -> outdent or strip marker
  const bulletMatch = BULLET_ITEM_REGEX.exec(text);
  if (bulletMatch) {
    const contentStart =
      line.from +
      bulletMatch[1].length +
      bulletMatch[2].length +
      bulletMatch[3].length;
    if (sel.head === contentStart) {
      const tx: TransactionSpec =
        bulletMatch[1].length >= 2
          ? {
              changes: { from: line.from, to: line.from + 2, insert: "" },
              selection: { anchor: contentStart - 2 },
            }
          : {
              changes: { from: line.from, to: contentStart, insert: "" },
              selection: { anchor: line.from },
            };
      view.dispatch(tx);
      return true;
    }
  }

  const ordMatch = ORDERED_ITEM_REGEX.exec(text);
  if (ordMatch) {
    const contentStart =
      line.from +
      ordMatch[1].length +
      ordMatch[2].length +
      ordMatch[3].length +
      ordMatch[4].length;
    if (sel.head === contentStart) {
      const tx: TransactionSpec =
        ordMatch[1].length >= 2
          ? {
              changes: { from: line.from, to: line.from + 2, insert: "" },
              selection: { anchor: contentStart - 2 },
            }
          : {
              changes: { from: line.from, to: contentStart, insert: "" },
              selection: { anchor: line.from },
            };
      view.dispatch(tx);
      return true;
    }
  }

  // 5. Backspace right at start of a blockquote line (`> |Quote`) -> drop one `> ` level
  const bqMatch = BLOCKQUOTE_LINE_REGEX.exec(text);
  if (bqMatch) {
    const contentStart = line.from + bqMatch[1].length;
    if (sel.head === contentStart) {
      const rawReduced = bqMatch[1].replace(/>\s?$/, "");
      const reduced =
        rawReduced.trim().length > 0 && !rawReduced.endsWith(" ")
          ? `${rawReduced} `
          : rawReduced;
      view.dispatch({
        changes: { from: line.from, to: contentStart, insert: reduced },
        selection: { anchor: line.from + reduced.length },
      });
      return true;
    }
  }

  return false;
}

/**
 * Prevents cursor traps when pressing ArrowDown at the very end of the document
 * after a rendered block widget (table, code, math, diagram) by appending a clean
 * paragraph line below.
 */
function handleArrowDownEscape(view: EditorView): boolean {
  if (view.state.readOnly) {
    return false;
  }
  const state = view.state;
  const sel = state.selection.main;
  if (!sel.empty || sel.head < state.doc.length) {
    return false;
  }
  const block = findEnclosingBlock(state, state.doc.length);
  if (!block || block.to < state.doc.length) {
    return false;
  }
  // Only escape when the trailing block is rendered (not actively edited)
  if (state.field(activeEditBlockField, false) !== null) {
    return false;
  }
  view.dispatch({
    changes: { from: state.doc.length, to: state.doc.length, insert: "\n" },
    selection: { anchor: state.doc.length + 1 },
    scrollIntoView: true,
  });
  return true;
}

export const prismBlockKeymap: KeyBinding[] = [
  { key: "Enter", run: handleBlockEnter },
  { key: "Shift-Enter", run: handleBlockShiftEnter },
  { key: "Mod-Enter", run: exitBlockBelow },
  { key: "Tab", run: (view) => handleBlockTab(view, false) },
  { key: "Shift-Tab", run: (view) => handleBlockTab(view, true) },
  { key: "Backspace", run: handleBlockBackspace },
  { key: "ArrowDown", run: handleArrowDownEscape },
  { key: "F2", run: toggleInlineSourceEdit },
  { key: "Mod-Shift-e", run: toggleInlineSourceEdit },
  { key: "Mod-0", run: (view) => setHeadingLevel(view, 0) },
  { key: "Mod-1", run: (view) => setHeadingLevel(view, 1) },
  { key: "Mod-2", run: (view) => setHeadingLevel(view, 2) },
  { key: "Mod-3", run: (view) => setHeadingLevel(view, 3) },
  { key: "Mod-4", run: (view) => setHeadingLevel(view, 4) },
  { key: "Mod-5", run: (view) => setHeadingLevel(view, 5) },
  { key: "Mod-6", run: (view) => setHeadingLevel(view, 6) },
];
