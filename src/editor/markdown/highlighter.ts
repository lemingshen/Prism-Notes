import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cmake from "highlight.js/lib/languages/cmake";
import cpp from "highlight.js/lib/languages/cpp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import graphql from "highlight.js/lib/languages/graphql";
import haskell from "highlight.js/lib/languages/haskell";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import julia from "highlight.js/lib/languages/julia";
import kotlin from "highlight.js/lib/languages/kotlin";
import latex from "highlight.js/lib/languages/latex";
import lua from "highlight.js/lib/languages/lua";
import makefile from "highlight.js/lib/languages/makefile";
import markdown from "highlight.js/lib/languages/markdown";
import matlab from "highlight.js/lib/languages/matlab";
import php from "highlight.js/lib/languages/php";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import r from "highlight.js/lib/languages/r";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import shell from "highlight.js/lib/languages/shell";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

hljs.registerLanguage("python", python);
hljs.registerLanguage("c", c);
hljs.registerLanguage("cpp", cpp);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("shell", shell);
hljs.registerLanguage("latex", latex);
hljs.registerLanguage("json", json);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("yaml", yaml);
hljs.registerLanguage("go", go);
hljs.registerLanguage("java", java);
hljs.registerLanguage("r", r);
hljs.registerLanguage("matlab", matlab);
hljs.registerLanguage("julia", julia);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("css", css);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("dockerfile", dockerfile);
hljs.registerLanguage("ini", ini);
hljs.registerLanguage("makefile", makefile);
hljs.registerLanguage("php", php);
hljs.registerLanguage("powershell", powershell);
hljs.registerLanguage("cmake", cmake);
hljs.registerLanguage("lua", lua);
hljs.registerLanguage("swift", swift);
hljs.registerLanguage("kotlin", kotlin);
hljs.registerLanguage("ruby", ruby);
hljs.registerLanguage("graphql", graphql);
hljs.registerLanguage("haskell", haskell);

export const SUPPORTED_LANGUAGES = [
  "python",
  "c",
  "cpp",
  "typescript",
  "javascript",
  "bash",
  "shell",
  "latex",
  "json",
  "sql",
  "rust",
  "yaml",
  "go",
  "java",
  "r",
  "matlab",
  "julia",
  "xml",
  "css",
  "markdown",
  "diff",
  "dockerfile",
  "ini",
  "makefile",
  "php",
  "powershell",
  "cmake",
  "lua",
  "swift",
  "kotlin",
  "ruby",
  "graphql",
  "haskell",
] as const;

const LANGUAGE_ALIASES: Record<string, string> = {
  py: "python",
  h: "c",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  sh: "bash",
  zsh: "bash",
  console: "shell",
  tex: "latex",
  rs: "rust",
  yml: "yaml",
  golang: "go",
  jl: "julia",
  html: "xml",
  xhtml: "xml",
  svg: "xml",
  md: "markdown",
  patch: "diff",
  docker: "dockerfile",
  toml: "ini",
  mk: "makefile",
  make: "makefile",
  ps1: "powershell",
  pwsh: "powershell",
  kt: "kotlin",
  rb: "ruby",
  gql: "graphql",
  hs: "haskell",
};

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function resolveLanguage(rawLang: string): string | null {
  const normalized = rawLang.trim().toLowerCase().split(/\s+/)[0] || "";
  if (!normalized) {
    return null;
  }
  const canonical = LANGUAGE_ALIASES[normalized] ?? normalized;
  return hljs.getLanguage(canonical) ? canonical : null;
}

export function highlightCode(
  code: string,
  rawLang: string,
): { html: string; language: string | null } {
  const language = resolveLanguage(rawLang);
  if (!language) {
    return {
      html: escapeHtml(code),
      language: null,
    };
  }
  try {
    const highlighted = hljs.highlight(code, {
      language,
      ignoreIllegals: true,
    });
    return {
      html: highlighted.value,
      language,
    };
  } catch {
    return {
      html: escapeHtml(code),
      language: null,
    };
  }
}
