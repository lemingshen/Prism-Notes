import katex from "katex";
import { escapeHtml } from "./highlighter";

const NON_MATH_LATEX_DOC_REGEX =
  /\\(?:documentclass|usepackage|begin\{document\}|section|subsection|chapter|maketitle|bibliography)\b/;

const latexMathCheckCache = new Map<string, boolean>();
const MAX_LATEX_CACHE_SIZE = 512;

/**
 * Normalizes editor.md / Markdown-escaped TeX variants before handing to KaTeX:
 * - Unwraps redundant `\(...\)` or `\[...\]` wrappers inside `$$...$$`
 * - Unescapes Markdown-escaped subscript underscores (`\_` -> `_` before operand)
 */
export function normalizeMathTex(raw: string): string {
  let tex = raw.trim();
  if (tex.startsWith("\\(") && tex.endsWith("\\)")) {
    tex = tex.slice(2, -2).trim();
  } else if (tex.startsWith("\\[") && tex.endsWith("\\]")) {
    tex = tex.slice(2, -2).trim();
  }
  tex = tex.replace(/\\_(?=[A-Za-z0-9{])/g, "_");
  return tex;
}

/**
 * Checks whether a ```latex block is a pure KaTeX-renderable math formula
 * rather than a full LaTeX document source snippet (memoized for <16 ms typing).
 */
export function canRenderLatexAsMath(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || NON_MATH_LATEX_DOC_REGEX.test(trimmed)) {
    return false;
  }
  const cached = latexMathCheckCache.get(trimmed);
  if (cached !== undefined) {
    return cached;
  }
  let ok: boolean;
  try {
    katex.renderToString(normalizeMathTex(trimmed), {
      displayMode: true,
      throwOnError: true,
      trust: false,
      strict: "ignore",
      maxSize: 200,
      maxExpand: 500,
    });
    ok = true;
  } catch {
    ok = false;
  }
  if (latexMathCheckCache.size >= MAX_LATEX_CACHE_SIZE) {
    latexMathCheckCache.clear();
  }
  latexMathCheckCache.set(trimmed, ok);
  return ok;
}

interface KatexParseErrorLike extends Error {
  rawMessage?: string;
  position?: number;
  length?: number;
}

export function extractLatexErrorDetails(
  tex: string,
  err: unknown,
): { message: string; token: string } {
  const parseErr = err as KatexParseErrorLike | null;
  const rawMessage =
    (typeof parseErr?.rawMessage === "string" && parseErr.rawMessage) ||
    (err instanceof Error ? err.message : "Invalid LaTeX");

  let token = "";
  if (
    typeof parseErr?.position === "number" &&
    typeof parseErr?.length === "number" &&
    parseErr.length > 0
  ) {
    token = tex.slice(parseErr.position, parseErr.position + parseErr.length);
  }
  if (!token) {
    const cmdMatch = /Undefined control sequence:\s*(\\[A-Za-z@]+)/.exec(
      rawMessage,
    );
    const gotMatch = /got\s+'([^']+)'/.exec(rawMessage);
    const expMatch = /expected\s+'([^']+)'/i.exec(rawMessage);
    token =
      cmdMatch?.[1] ??
      gotMatch?.[1] ??
      (expMatch ? `missing ${expMatch[1]}` : tex.trim().slice(0, 24));
  }

  return {
    message: rawMessage.replace(/^KaTeX parse error:\s*/i, "").trim(),
    token: token.trim() || tex.trim().slice(0, 24),
  };
}

export function renderMathToElement(
  rawTex: string,
  container: HTMLElement,
  displayMode: boolean,
): { ok: boolean; error?: string; offendingToken?: string } {
  const tex = normalizeMathTex(rawTex);
  try {
    katex.render(tex, container, {
      displayMode,
      throwOnError: true,
      trust: false,
      strict: "ignore",
      maxSize: 200,
      maxExpand: 500,
    });
    return { ok: true };
  } catch (err) {
    const { message, token } = extractLatexErrorDetails(tex, err);
    const errEl = document.createElement("span");
    errEl.className = displayMode
      ? "prism-math-error prism-math-error-block"
      : "prism-math-error";
    errEl.setAttribute("role", "alert");
    errEl.title = `LaTeX error: ${message}`;

    const badge = document.createElement("span");
    badge.className = "prism-math-error-badge";
    badge.textContent = "TeX Error";

    const tokenEl = document.createElement("code");
    tokenEl.className = "prism-math-error-token";
    tokenEl.textContent = token;

    errEl.append(badge, tokenEl);

    if (displayMode) {
      const msgEl = document.createElement("span");
      msgEl.className = "prism-math-error-msg";
      msgEl.textContent = message;
      errEl.appendChild(msgEl);
    }

    container.replaceChildren(errEl);
    return { ok: false, error: message, offendingToken: token };
  }
}

export function renderMathToHtml(rawTex: string, displayMode: boolean): string {
  const tex = normalizeMathTex(rawTex);
  try {
    return katex.renderToString(tex, {
      displayMode,
      throwOnError: false,
      trust: false,
      strict: "ignore",
      maxSize: 200,
      maxExpand: 500,
    });
  } catch {
    return `<code class="prism-math-error">${escapeHtml(rawTex)}</code>`;
  }
}
