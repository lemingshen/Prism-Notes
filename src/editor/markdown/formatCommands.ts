import { redoDepth, undoDepth } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState, StateEffect } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { openBlockEditEffect } from "../livePreview";
import { findEnclosingBlock } from "../blockKeymap";

export type HeadingLevel = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface EditorFormatState {
  canUndo: boolean;
  canRedo: boolean;
  headingLevel: HeadingLevel;
  bold: boolean;
  italic: boolean;
  strikethrough: boolean;
  inlineCode: boolean;
  highlight: boolean;
  bulletList: boolean;
  orderedList: boolean;
  taskList: boolean;
  blockquote: boolean;
  inCodeBlock: boolean;
}

export type MarkdownFormatAction =
  | "undo"
  | "redo"
  | "paragraph"
  | "h1"
  | "h2"
  | "h3"
  | "h4"
  | "h5"
  | "h6"
  | "bold"
  | "italic"
  | "strikethrough"
  | "inlineCode"
  | "highlight"
  | "link"
  | "bulletList"
  | "orderedList"
  | "taskList"
  | "blockquote"
  | "codeBlock"
  | "inlineMath"
  | "mathBlock"
  | "smartMath"
  | "mermaid"
  | "image"
  | "hr"
  | "details"
  | "toc";

export const EMPTY_FORMAT_STATE: EditorFormatState = {
  canUndo: false,
  canRedo: false,
  headingLevel: 0,
  bold: false,
  italic: false,
  strikethrough: false,
  inlineCode: false,
  highlight: false,
  bulletList: false,
  orderedList: false,
  taskList: false,
  blockquote: false,
  inCodeBlock: false,
};

export function formatStateEquals(
  a: EditorFormatState,
  b: EditorFormatState,
): boolean {
  return (
    a.canUndo === b.canUndo &&
    a.canRedo === b.canRedo &&
    a.headingLevel === b.headingLevel &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.strikethrough === b.strikethrough &&
    a.inlineCode === b.inlineCode &&
    a.highlight === b.highlight &&
    a.bulletList === b.bulletList &&
    a.orderedList === b.orderedList &&
    a.taskList === b.taskList &&
    a.blockquote === b.blockquote &&
    a.inCodeBlock === b.inCodeBlock
  );
}

function isWrappedOnLine(
  lineText: string,
  relFrom: number,
  relTo: number,
  open: string,
  close: string = open,
): boolean {
  const before = lineText.slice(0, relFrom);
  const after = lineText.slice(relTo);
  if (before.endsWith(open) && after.startsWith(close)) {
    return true;
  }
  const openIdx = before.lastIndexOf(open);
  if (openIdx === -1) {
    return false;
  }
  const closeBetween = before.indexOf(close, openIdx + open.length);
  if (closeBetween !== -1) {
    return false;
  }
  return after.includes(close);
}

export function computeEditorFormatState(
  state: EditorState,
): EditorFormatState {
  const sel = state.selection.main;
  const head = sel.head;
  const line = state.doc.lineAt(head);
  const text = line.text;

  let headingLevel: HeadingLevel = 0;
  const hMatch = /^\s{0,3}(#{1,6})(?:[ \t]|$)/.exec(text);
  if (hMatch) {
    headingLevel = hMatch[1].length as HeadingLevel;
  }

  const taskList = /^\s*[-*+]\s+\[[ xX]\]\s/.test(text);
  const bulletList = !taskList && /^\s*[-*+]\s+/.test(text);
  const orderedList = /^\s*\d+\.\s+/.test(text);
  const blockquote = /^\s{0,3}>\s?/.test(text);

  let bold = false;
  let italic = false;
  let strikethrough = false;
  let inlineCode = false;
  let inCodeBlock = false;

  const tree =
    ensureSyntaxTree(state, Math.min(state.doc.length, head + 1), 20) ??
    syntaxTree(state);
  let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(
    head,
    -1,
  );
  while (node) {
    switch (node.name) {
      case "StrongEmphasis":
        bold = true;
        break;
      case "Emphasis":
        italic = true;
        break;
      case "Strikethrough":
        strikethrough = true;
        break;
      case "InlineCode":
        inlineCode = true;
        break;
      case "FencedCode":
      case "CodeBlock":
        inCodeBlock = true;
        break;
    }
    node = node.parent;
  }

  const relFrom = Math.max(0, sel.from - line.from);
  const relTo = Math.min(text.length, Math.max(relFrom, sel.to - line.from));
  if (!bold && isWrappedOnLine(text, relFrom, relTo, "**")) {
    bold = true;
  }
  if (!strikethrough && isWrappedOnLine(text, relFrom, relTo, "~~")) {
    strikethrough = true;
  }
  if (!inlineCode && isWrappedOnLine(text, relFrom, relTo, "`")) {
    inlineCode = true;
  }
  const highlight = isWrappedOnLine(text, relFrom, relTo, "<mark>", "</mark>");

  return {
    canUndo: undoDepth(state) > 0,
    canRedo: redoDepth(state) > 0,
    headingLevel: inCodeBlock ? 0 : headingLevel,
    bold: inCodeBlock ? false : bold,
    italic: inCodeBlock ? false : italic,
    strikethrough: inCodeBlock ? false : strikethrough,
    inlineCode: inCodeBlock ? false : inlineCode,
    highlight: inCodeBlock ? false : highlight,
    bulletList: inCodeBlock ? false : bulletList,
    orderedList: inCodeBlock ? false : orderedList,
    taskList: inCodeBlock ? false : taskList,
    blockquote: inCodeBlock ? false : blockquote,
    inCodeBlock,
  };
}

export function buildMarkdownTableSnippet(
  rawRows: number,
  rawCols: number,
): { markdown: string; selectionStart: number; selectionEnd: number } {
  const cols = Math.max(2, Math.min(8, Math.floor(rawCols)));
  const rows = Math.max(1, Math.min(8, Math.floor(rawRows)));

  const headers = Array.from({ length: cols }, (_, i) => `Column ${i + 1}`);
  const headerLine = `| ${headers.join(" | ")} |`;
  const sepLine = `| ${Array.from({ length: cols }, () => "---").join(" | ")} |`;
  const emptyRow = `| ${Array.from({ length: cols }, () => " ").join(" | ")} |`;
  const bodyLines = Array.from({ length: rows }, () => emptyRow);

  const markdown = [headerLine, sepLine, ...bodyLines].join("\n");
  return {
    markdown,
    selectionStart: 2,
    selectionEnd: 2 + "Column 1".length,
  };
}

export function toggleHeadingLevel(
  view: EditorView,
  targetLevel: HeadingLevel,
): boolean {
  if (view.state.readOnly) {
    return false;
  }
  const doc = view.state.doc;
  const sel = view.state.selection.main;
  const startLine = doc.lineAt(sel.from);
  const endLine = doc.lineAt(sel.to);

  const lines: Array<{
    from: number;
    to: number;
    text: string;
    currentLevel: HeadingLevel;
  }> = [];
  for (let n = startLine.number; n <= endLine.number; n += 1) {
    const ln = doc.line(n);
    const m = /^\s{0,3}(#{1,6})[ \t]+/.exec(ln.text);
    const bare = !m ? /^\s{0,3}(#{1,6})$/.exec(ln.text) : null;
    const currentLevel = (
      m ? m[1].length : bare ? bare[1].length : 0
    ) as HeadingLevel;
    lines.push({ from: ln.from, to: ln.to, text: ln.text, currentLevel });
  }

  const allAlreadyTarget =
    targetLevel > 0 && lines.every((ln) => ln.currentLevel === targetLevel);
  const nextLevel: HeadingLevel = allAlreadyTarget ? 0 : targetLevel;
  const prefix = nextLevel > 0 ? `${"#".repeat(nextLevel)} ` : "";

  const changes = lines.map((ln) => {
    const stripped = ln.text.replace(/^\s{0,3}#{1,6}[ \t]*/, "");
    return {
      from: ln.from,
      to: ln.to,
      insert: `${prefix}${stripped}`,
    };
  });

  const deltaFirst = changes[0].insert.length - lines[0].text.length;
  const newAnchor = Math.max(
    startLine.from + prefix.length,
    sel.head + deltaFirst,
  );

  view.dispatch({
    changes,
    selection:
      lines.length === 1 && sel.empty
        ? {
            anchor: Math.min(
              startLine.from + changes[0].insert.length,
              newAnchor,
            ),
          }
        : undefined,
    userEvent: "input.format",
  });
  view.focus();
  return true;
}

export function toggleLineBlockPrefix(
  view: EditorView,
  kind: "bulletList" | "orderedList" | "taskList" | "blockquote",
): boolean {
  if (view.state.readOnly) {
    return false;
  }
  const doc = view.state.doc;
  const sel = view.state.selection.main;
  const startLine = doc.lineAt(sel.from);
  const endLine = doc.lineAt(sel.to);

  const lines: Array<{ from: number; to: number; text: string }> = [];
  for (let n = startLine.number; n <= endLine.number; n += 1) {
    const ln = doc.line(n);
    lines.push({ from: ln.from, to: ln.to, text: ln.text });
  }

  const matchesKind = (text: string): boolean => {
    if (kind === "taskList") {
      return /^\s*[-*+]\s+\[[ xX]\]\s/.test(text);
    }
    if (kind === "bulletList") {
      return !/^\s*[-*+]\s+\[[ xX]\]\s/.test(text) && /^\s*[-*+]\s+/.test(text);
    }
    if (kind === "orderedList") {
      return /^\s*\d+\.\s+/.test(text);
    }
    return /^\s{0,3}>\s?/.test(text);
  };

  const nonEmptyLines = lines.filter((ln) => ln.text.trim().length > 0);
  const checkSet = nonEmptyLines.length > 0 ? nonEmptyLines : lines;
  const shouldRemove = checkSet.every((ln) => matchesKind(ln.text));

  let orderCounter = 1;
  const changes = lines.map((ln) => {
    if (lines.length > 1 && ln.text.trim().length === 0) {
      return { from: ln.from, to: ln.to, insert: ln.text };
    }
    const indentMatch = /^(\s*)/.exec(ln.text);
    const indent = indentMatch ? indentMatch[1] : "";
    const rest = ln.text.slice(indent.length);

    if (shouldRemove) {
      let stripped: string;
      if (kind === "taskList") {
        stripped = rest.replace(/^[-*+]\s+\[[ xX]\]\s+/, "");
      } else if (kind === "bulletList") {
        stripped = rest.replace(/^[-*+]\s+/, "");
      } else if (kind === "orderedList") {
        stripped = rest.replace(/^\d+\.\s+/, "");
      } else {
        stripped = rest.replace(/^>\s?/, "");
      }
      return { from: ln.from, to: ln.to, insert: `${indent}${stripped}` };
    }

    if (kind === "blockquote") {
      return { from: ln.from, to: ln.to, insert: `${indent}> ${rest}` };
    }

    // Strip any existing list marker before applying the new list marker
    const cleanBody = rest
      .replace(/^[-*+]\s+\[[ xX]\]\s+/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+\.\s+/, "");

    let prefix = "- ";
    if (kind === "taskList") {
      prefix = "- [ ] ";
    } else if (kind === "orderedList") {
      prefix = `${orderCounter}. `;
      orderCounter += 1;
    }
    return {
      from: ln.from,
      to: ln.to,
      insert: `${indent}${prefix}${cleanBody}`,
    };
  });

  const singleLineDelta =
    lines.length === 1 ? changes[0].insert.length - lines[0].text.length : 0;

  view.dispatch({
    changes,
    selection:
      lines.length === 1 && sel.empty
        ? {
            anchor: Math.max(
              startLine.from,
              Math.min(
                startLine.from + changes[0].insert.length,
                sel.head + singleLineDelta,
              ),
            ),
          }
        : undefined,
    userEvent: "input.format",
  });
  view.focus();
  return true;
}

export function isSelectionInsideTable(state: EditorState): boolean {
  const { from, to } = state.selection.main;
  const block = findEnclosingBlock(state, from);
  return Boolean(block && block.kind === "table" && to <= block.to);
}

export function insertRichBlockSnippet(
  view: EditorView,
  snippet: string,
  selectionStart: number,
  selectionEnd: number,
  openSourceEdit: boolean,
): boolean {
  if (view.state.readOnly) {
    return false;
  }
  const doc = view.state.doc;
  let { from, to } = view.state.selection.main;

  // Never splice a multi-line block (table/math/code/diagram/hr) into the middle
  // of an existing Markdown table cell — append it cleanly below the table instead.
  const enclosing = findEnclosingBlock(view.state, from);
  if (enclosing && enclosing.kind === "table") {
    from = enclosing.to;
    to = enclosing.to;
  }

  let prefix = "";
  let suffix = "";
  if (from > 0) {
    const prevChar = doc.sliceString(from - 1, from);
    if (prevChar !== "\n") {
      prefix = "\n\n";
    } else if (from > 1 && doc.sliceString(from - 2, from - 1) !== "\n") {
      prefix = "\n";
    }
  }
  if (to < doc.length) {
    const nextChar = doc.sliceString(to, to + 1);
    if (nextChar !== "\n") {
      suffix = "\n\n";
    } else if (
      to + 1 < doc.length &&
      doc.sliceString(to + 1, to + 2) !== "\n"
    ) {
      suffix = "\n";
    }
  }

  const blockFrom = from + prefix.length;
  const blockTo = blockFrom + snippet.length;
  const insertText = `${prefix}${snippet}${suffix}`;
  const effects: StateEffect<unknown>[] = openSourceEdit
    ? [
        openBlockEditEffect.of({
          from: blockFrom,
          to: blockTo,
          mode: "block",
          explicit: true,
        }),
      ]
    : [];

  const canMeasureRanges =
    typeof Range !== "undefined" &&
    typeof Range.prototype.getClientRects === "function";

  view.dispatch({
    changes: { from, to, insert: insertText },
    selection: {
      anchor: blockFrom + Math.max(0, Math.min(selectionStart, snippet.length)),
      head: blockFrom + Math.max(0, Math.min(selectionEnd, snippet.length)),
    },
    effects,
    userEvent: openSourceEdit ? "input" : "input.format",
    scrollIntoView: canMeasureRanges,
  });
  view.focus();
  return true;
}
