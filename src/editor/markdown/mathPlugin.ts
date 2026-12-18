import type { MarkdownIt } from "markdown-it";
import { escapeHtml } from "./highlighter";

/**
 * markdown-it plugin that parses inline (`$...$`, `$$...$$`) and display
 * (`$$...$$`, multi-line `$$\n...\n$$`) LaTeX math into safe inert DOM slots.
 * Slots survive strict DOMPurify (`FORBID_ATTR: ["style"]`) untouched and are
 * hydrated offline by KaTeX in Split-Pane Preview while retaining readable
 * fallback text for Zotero search & mobile viewers.
 */
export function mathPlugin(md: MarkdownIt): void {
  // Block rule: single-line `$$...$$` or multi-line `$$\n...\n$$`
  md.block.ruler.after(
    "blockquote",
    "prism_math_block",
    (state, startLine, endLine, silent) => {
      const pos = state.bMarks[startLine] + state.tShift[startLine];
      const max = state.eMarks[startLine];
      if (pos + 2 > max || state.src.slice(pos, pos + 2) !== "$$") {
        return false;
      }

      const firstLine = state.src.slice(pos + 2, max).trim();
      let texContent: string;
      let nextLine = startLine + 1;

      // Single-line `$$...$$`
      if (firstLine.endsWith("$$") && firstLine.length >= 2) {
        texContent = firstLine.slice(0, -2).trim();
      } else {
        let foundClose = false;
        const bodyLines: string[] = [];
        if (firstLine) {
          bodyLines.push(firstLine);
        }
        while (nextLine < endLine) {
          const linePos = state.bMarks[nextLine] + state.tShift[nextLine];
          const lineMax = state.eMarks[nextLine];
          const lineStr = state.src.slice(linePos, lineMax);
          const trimmed = lineStr.trim();
          if (trimmed === "$$") {
            foundClose = true;
            nextLine += 1;
            break;
          }
          if (trimmed.endsWith("$$")) {
            bodyLines.push(trimmed.slice(0, -2));
            foundClose = true;
            nextLine += 1;
            break;
          }
          bodyLines.push(lineStr);
          nextLine += 1;
        }
        if (!foundClose) {
          return false;
        }
        texContent = bodyLines.join("\n").trim();
      }

      if (!texContent) {
        return false;
      }
      if (silent) {
        return true;
      }

      const token = state.push("prism_math_block", "div", 0);
      token.block = true;
      token.content = texContent;
      token.map = [startLine, nextLine];
      state.line = nextLine;
      return true;
    },
    { alt: ["paragraph", "reference", "blockquote", "list"] },
  );

  // Inline rule: `$$...$$` (editor.md inline math) and `$...$`
  md.inline.ruler.after("escape", "prism_math_inline", (state, silent) => {
    const start = state.pos;
    const src = state.src;
    if (src.charCodeAt(start) !== 0x24 /* $ */) {
      return false;
    }

    const isDouble = src.charCodeAt(start + 1) === 0x24;
    const delimLen = isDouble ? 2 : 1;
    const openEnd = start + delimLen;
    if (openEnd >= state.posMax) {
      return false;
    }

    // Single `$` cannot start with whitespace (prevents currency false positives)
    if (!isDouble && /\s/.test(src[openEnd])) {
      return false;
    }

    let matchEnd = -1;
    for (let i = openEnd; i <= state.posMax - delimLen; i += 1) {
      if (src.charCodeAt(i) === 0x5c /* \ */) {
        i += 1;
        continue;
      }
      if (src.charCodeAt(i) === 0x0a /* \n */) {
        break;
      }
      if (
        src.charCodeAt(i) === 0x24 &&
        (!isDouble || src.charCodeAt(i + 1) === 0x24)
      ) {
        // Single `$` cannot close after whitespace or immediately before a digit (`$12 ... $5`)
        if (!isDouble) {
          if (i === openEnd || /\s/.test(src[i - 1])) {
            continue;
          }
          const nextCh = src[i + 1];
          if (nextCh && /[0-9$]/.test(nextCh)) {
            continue;
          }
        }
        matchEnd = i;
        break;
      }
    }

    if (matchEnd === -1 || matchEnd <= openEnd) {
      return false;
    }

    const tex = src.slice(openEnd, matchEnd).trim();
    if (!tex) {
      return false;
    }

    if (!silent) {
      const token = state.push("prism_math_inline", "span", 0);
      token.content = tex;
    }

    state.pos = matchEnd + delimLen;
    return true;
  });

  md.renderer.rules.prism_math_block = (tokens, idx) => {
    const tex = tokens[idx].content;
    const lineAttr = tokens[idx].map
      ? ` data-source-line="${tokens[idx].map![0]}"`
      : "";
    return `<div class="prism-math-slot prism-math-slot-display" data-math-mode="display"${lineAttr}>${escapeHtml(tex)}</div>\n`;
  };

  md.renderer.rules.prism_math_inline = (tokens, idx) => {
    const tex = tokens[idx].content;
    return `<span class="prism-math-slot prism-math-slot-inline" data-math-mode="inline">${escapeHtml(tex)}</span>`;
  };
}
