import { describe, expect, it } from "vitest";
import {
  SUPPORTED_LANGUAGES,
  highlightCode,
  resolveLanguage,
} from "../../src/editor/markdown/highlighter";
import { extractHeadings } from "../../src/editor/markdown/renderer";
import { renderMarkdownToSafeHtml } from "../../src/editor/markdown/sanitizer";

describe("REQ-01: CommonMark & GFM Rendering", () => {
  it("renders headings H1-H6, emphasis, strikethrough, blockquotes, and horizontal rules", () => {
    const md = [
      "# H1 Title",
      "## H2 Section",
      "### H3 Sub",
      "#### H4",
      "##### H5",
      "###### H6",
      "",
      "Text with **bold**, *italic*, ~~strike~~, and `inlineCode()`.",
      "",
      "> Outer blockquote",
      ">> Nested blockquote",
      "",
      "---",
    ].join("\n");

    const html = renderMarkdownToSafeHtml(md);
    const doc = new DOMParser().parseFromString(html, "text/html");

    expect(doc.querySelector("h1")?.textContent).toBe("H1 Title");
    expect(doc.querySelector("h2")?.textContent).toBe("H2 Section");
    expect(doc.querySelector("h3")?.textContent).toBe("H3 Sub");
    expect(doc.querySelector("h4")?.textContent).toBe("H4");
    expect(doc.querySelector("h5")?.textContent).toBe("H5");
    expect(doc.querySelector("h6")?.textContent).toBe("H6");
    expect(doc.querySelector("strong")?.textContent).toBe("bold");
    expect(doc.querySelector("em")?.textContent).toBe("italic");
    expect(doc.querySelector("s")?.textContent).toBe("strike");
    expect(doc.querySelector("code")?.textContent).toBe("inlineCode()");
    expect(doc.querySelectorAll("blockquote").length).toBe(2);
    expect(doc.querySelector("hr")).not.toBeNull();
  });

  it("renders nested ordered/unordered lists, GFM tables, links, images, and footnotes", () => {
    const md = [
      "- Unordered 1",
      "  - Nested bullet",
      "    1. Deep ordered",
      "    2. Second ordered",
      "",
      "| Model | Params | Score |",
      "| :--- | :---: | ---: |",
      "| Prism-A | 7B | 91.4 |",
      "| Prism-B | 14B | 94.2 |",
      "",
      "See [Zotero](https://www.zotero.org) and [PDF p. 3](zotero://open-pdf/library/items/ABCD1234?page=3&annotation=ANN1).",
      "",
      "![Architecture Diagram](https://example.com/arch.png)",
      "",
      "Transformer architecture[^1] scales smoothly.",
      "",
      "[^1]: Vaswani et al., NeurIPS 2017.",
    ].join("\n");

    const html = renderMarkdownToSafeHtml(md);
    const doc = new DOMParser().parseFromString(html, "text/html");

    expect(doc.querySelector("ul > li > ul > li > ol > li")?.textContent).toBe(
      "Deep ordered",
    );
    const tableWrap = doc.querySelector(".prism-table-wrap");
    expect(tableWrap?.querySelector("table")).not.toBeNull();
    expect(tableWrap?.childNodes.length).toBe(1);
    expect(doc.querySelectorAll("tbody tr").length).toBe(2);

    // GFM table alignments survive DOMPurify as safe CSS classes (no inline styles)
    const headerCells = Array.from(doc.querySelectorAll("thead th"));
    expect(headerCells[0].classList.contains("prism-align-left")).toBe(true);
    expect(headerCells[1].classList.contains("prism-align-center")).toBe(true);
    expect(headerCells[2].classList.contains("prism-align-right")).toBe(true);
    expect(headerCells.every((cell) => !cell.hasAttribute("style"))).toBe(true);

    const links = Array.from(doc.querySelectorAll("a"));
    const external = links.find((a) =>
      a.getAttribute("href")?.startsWith("https://www.zotero.org"),
    );
    expect(external?.getAttribute("rel")).toBe("noopener noreferrer");

    const pdfLink = links.find((a) =>
      a.getAttribute("href")?.startsWith("zotero://open-pdf/"),
    );
    expect(pdfLink?.getAttribute("href")).toBe(
      "zotero://open-pdf/library/items/ABCD1234?page=3&annotation=ANN1",
    );

    const img = doc.querySelector("img");
    expect(img?.getAttribute("src")).toBe("https://example.com/arch.png");
    expect(img?.getAttribute("alt")).toBe("Architecture Diagram");

    expect(doc.querySelector("sup.footnote-ref a")).not.toBeNull();
    expect(doc.querySelector("section.footnotes")).not.toBeNull();
    expect(doc.querySelector(".footnote-backref")).not.toBeNull();
  });

  it("extracts headings with deduplicated IDs and line numbers", () => {
    const md = [
      "# Overview",
      "",
      "## Method",
      "",
      "## Method",
      "",
      "### `Code` Heading",
    ].join("\n");

    expect(extractHeadings(md)).toEqual([
      { id: "overview", level: 1, text: "Overview", line: 0 },
      { id: "method", level: 2, text: "Method", line: 2 },
      { id: "method-1", level: 2, text: "Method", line: 4 },
      { id: "code-heading", level: 3, text: "Code Heading", line: 6 },
    ]);
  });
});

describe("REQ-01: Syntax Highlighting (20+ Academic/CS Languages)", () => {
  it("registers at least 20 academic and CS languages offline", () => {
    expect(SUPPORTED_LANGUAGES.length).toBeGreaterThanOrEqual(20);
    const required = [
      "python",
      "c",
      "cpp",
      "typescript",
      "javascript",
      "bash",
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
    ];
    for (const lang of required) {
      expect(resolveLanguage(lang)).toBe(lang);
    }
  });

  it("highlights fenced code blocks using canonical names and common aliases", () => {
    const samples: Array<[string, string]> = [
      ["py", "def loss(x):\n    return x ** 2"],
      ["cpp", "template<typename T> T add(T a, T b) { return a + b; }"],
      ["ts", "export const answer: number = 42;"],
      ["tex", "\\begin{equation} E = mc^2 \\end{equation}"],
      ["sql", "SELECT id, title FROM items WHERE year >= 2024;"],
      ["rs", 'fn main() { println!("hello"); }'],
      ["sh", 'for f in *.pdf; do echo "$f"; done'],
      ["yml", "name: prism-notes\nversion: 1.0"],
    ];

    for (const [lang, snippet] of samples) {
      const result = highlightCode(snippet, lang);
      expect(result.language).not.toBeNull();
      expect(result.html).toContain("hljs-");

      const html = renderMarkdownToSafeHtml(
        `\`\`\`${lang}\n${snippet}\n\`\`\``,
      );
      expect(html).toContain(`language-${result.language}`);
      expect(html).toContain("prism-code-block");
    }
  });

  it("safely escapes unknown fenced code languages without injecting HTML", () => {
    const html = renderMarkdownToSafeHtml(
      "```unknownlang\n<script>alert(1)</script>\n```",
    );
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });
});

describe("NFR-06: Sanitization & XSS Prevention", () => {
  it("strips script tags, event handlers, javascript: links, and unauthorized inputs", () => {
    const hostileMd = [
      '<script>alert("xss")</script>',
      '<img src="x" onerror="alert(1)" />',
      '<svg onload="alert(1)"></svg>',
      '<iframe src="javascript:alert(1)"></iframe>',
      '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
      '<iframe src="data:text/html,<h1>phish</h1>"></iframe>',
      '<input type="text" value="phish" />',
      '<input type="checkbox" onclick="alert(1)" />',
      '<button onclick="alert(1)">Fake Button</button>',
      '<a href="javascript:alert(1)">Raw JS Link</a>',
      '<a href="vbscript:msgbox(1)">Raw VBS Link</a>',
      "[Evil Link](javascript:alert(1))",
      "[VBScript](vbscript:msgbox(1))",
      "",
      "- [ ] Legitimate task item",
    ].join("\n");

    const html = renderMarkdownToSafeHtml(hostileMd);
    const doc = new DOMParser().parseFromString(html, "text/html");

    expect(doc.querySelector("script")).toBeNull();
    expect(doc.querySelector("iframe")).toBeNull();
    expect(doc.querySelector("svg")).toBeNull();
    expect(html.toLowerCase()).not.toContain("onerror");
    expect(html.toLowerCase()).not.toContain("onload");
    expect(html.toLowerCase()).not.toContain("onclick");

    // No anchor retains an executable javascript: or vbscript: href
    const anchors = Array.from(doc.querySelectorAll("a[href]"));
    expect(anchors.length).toBe(0);

    // Only the legitimate GFM task checkbox survives; user-injected button is stripped
    expect(doc.querySelector("button")).toBeNull();
    const inputs = doc.querySelectorAll("input");
    expect(inputs.length).toBe(1);
    expect(inputs[0].getAttribute("type")).toBe("checkbox");
    expect(inputs[0].classList.contains("prism-task-checkbox")).toBe(true);
    expect(doc.querySelector(".prism-task-label")?.textContent).toBe(
      "Legitimate task item",
    );
  });
});
