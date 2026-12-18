import type { MarkdownIt, Token } from "markdown-it";

const TASK_MARKER_PREFIX = /^\[([ xX])\](\s+)/;
const TASK_LINE_REGEX =
  /^((?:\s*>\s*)*\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\](?:\s|$))/;

export interface TaskToggleResult {
  changed: boolean;
  checked: boolean;
  markdown: string;
  from: number;
  to: number;
  replacement: string;
}

/**
 * Toggles a GFM task-list checkbox (`- [ ]` <-> `- [x]`) on a 0-based line index
 * without touching any other line in the document.
 */
export function toggleTaskListAtLine(
  markdown: string,
  lineIndex: number,
): TaskToggleResult {
  if (!Number.isInteger(lineIndex) || lineIndex < 0) {
    return {
      changed: false,
      checked: false,
      markdown,
      from: 0,
      to: 0,
      replacement: "",
    };
  }

  let currentLine = 0;
  let lineStart = 0;

  while (currentLine < lineIndex && lineStart <= markdown.length) {
    const nextNewline = markdown.indexOf("\n", lineStart);
    if (nextNewline === -1) {
      return {
        changed: false,
        checked: false,
        markdown,
        from: 0,
        to: 0,
        replacement: "",
      };
    }
    lineStart = nextNewline + 1;
    currentLine += 1;
  }

  const nextNewline = markdown.indexOf("\n", lineStart);
  const rawLineEnd = nextNewline === -1 ? markdown.length : nextNewline;
  const lineEnd =
    rawLineEnd > lineStart && markdown[rawLineEnd - 1] === "\r"
      ? rawLineEnd - 1
      : rawLineEnd;
  const lineText = markdown.slice(lineStart, lineEnd);

  const match = TASK_LINE_REGEX.exec(lineText);
  if (!match) {
    return {
      changed: false,
      checked: false,
      markdown,
      from: 0,
      to: 0,
      replacement: "",
    };
  }

  const prefix = match[1];
  const stateChar = match[2];
  const isCurrentlyChecked = stateChar === "x" || stateChar === "X";
  const nextChecked = !isCurrentlyChecked;
  const replacement = nextChecked ? "x" : " ";
  const from = lineStart + prefix.length;
  const to = from + 1;
  const updated = markdown.slice(0, from) + replacement + markdown.slice(to);

  return {
    changed: true,
    checked: nextChecked,
    markdown: updated,
    from,
    to,
    replacement,
  };
}

function findParentListToken(tokens: Token[], liIndex: number): Token | null {
  let depth = 0;
  for (let i = liIndex - 1; i >= 0; i -= 1) {
    const type = tokens[i].type;
    if (type === "bullet_list_close" || type === "ordered_list_close") {
      depth += 1;
    } else if (type === "bullet_list_open" || type === "ordered_list_open") {
      if (depth === 0) {
        return tokens[i];
      }
      depth -= 1;
    }
  }
  return null;
}

function addClass(token: Token, className: string): void {
  const existing = token.attrGet("class");
  if (existing === null || existing === "") {
    token.attrSet("class", className);
    return;
  }
  const existingStr = String(existing);
  const parts = existingStr.split(/\s+/);
  if (!parts.includes(className)) {
    token.attrSet("class", `${existingStr} ${className}`);
  }
}

/**
 * markdown-it plugin that converts GFM task-list items into interactive
 * checkboxes carrying their exact 0-based Markdown source line in `data-task-line`,
 * and wraps each task item's inline content in `.prism-task-label` so tight lists
 * and nested subtasks style cleanly.
 */
export function taskListPlugin(md: MarkdownIt): void {
  md.core.ruler.after("inline", "prism-task-lists", (state) => {
    const tokens = state.tokens;

    for (let i = 2; i < tokens.length; i += 1) {
      const inlineToken = tokens[i];
      if (
        inlineToken.type !== "inline" ||
        tokens[i - 1].type !== "paragraph_open" ||
        tokens[i - 2].type !== "list_item_open"
      ) {
        continue;
      }

      const children = inlineToken.children;
      if (!children || children.length === 0) {
        continue;
      }

      const firstChild = children[0];
      if (firstChild.type !== "text") {
        continue;
      }

      const match = TASK_MARKER_PREFIX.exec(firstChild.content);
      if (!match) {
        continue;
      }

      const checked = match[1] === "x" || match[1] === "X";
      const listItemToken = tokens[i - 2];
      const sourceLine = listItemToken.map?.[0] ?? inlineToken.map?.[0];

      firstChild.content = firstChild.content.slice(match[0].length);
      inlineToken.content = inlineToken.content.replace(TASK_MARKER_PREFIX, "");

      const checkboxToken = new state.Token("prism_task_checkbox", "input", 0);
      checkboxToken.attrSet("type", "checkbox");
      checkboxToken.attrSet("class", "prism-task-checkbox");
      checkboxToken.attrSet("aria-label", "Toggle task");
      if (checked) {
        checkboxToken.attrSet("checked", "");
      }
      if (typeof sourceLine === "number") {
        checkboxToken.attrSet("data-task-line", String(sourceLine));
      }

      const labelOpen = new state.Token("prism_task_label_open", "span", 1);
      labelOpen.attrSet(
        "class",
        checked ? "prism-task-label is-checked" : "prism-task-label",
      );
      const labelClose = new state.Token("prism_task_label_close", "span", -1);

      children.unshift(checkboxToken, labelOpen);
      children.push(labelClose);

      addClass(listItemToken, "task-list-item");
      if (checked) {
        addClass(listItemToken, "task-list-item-checked");
      }

      const parentList = findParentListToken(tokens, i - 2);
      if (parentList) {
        addClass(parentList, "contains-task-list");
      }
    }
  });
}
