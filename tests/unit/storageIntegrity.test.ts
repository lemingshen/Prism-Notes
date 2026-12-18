import { describe, expect, it, vi } from "vitest";
import { ConflictUiController } from "../../src/editor/conflictUi";
import { sha256Hex } from "../../src/editor/markdown/crypto";
import {
  buildCompactDiffRows,
  computeLineDiff,
} from "../../src/editor/markdown/diff";
import { htmlToMarkdown } from "../../src/editor/markdown/htmlToMarkdown";
import {
  computeCanonicalBodyHash,
  decodeNoteHtml,
  encodeNoteHtml,
} from "../../src/editor/markdown/notePayload";
import { renderMarkdownToSafeHtml } from "../../src/editor/markdown/sanitizer";

/**
 * 50 diverse golden Markdown fixtures verifying NFR-05 (100% lossless round-trip
 * fidelity across academic, GFM, Unicode, LaTeX, Mermaid, and edge-case notes).
 */
const GOLDEN_FIXTURES: Array<{ name: string; markdown: string }> = [
  { name: "01-empty-note", markdown: "" },
  { name: "02-single-word", markdown: "Abstract" },
  {
    name: "03-whitespace-and-blank-lines",
    markdown: "\n  Leading indent\n\n\nParagraph with trailing spaces  \n\n",
  },
  {
    name: "04-atx-headings-h1-to-h6",
    markdown: [
      "# Heading 1",
      "## Heading 2",
      "### Heading 3",
      "#### Heading 4",
      "##### Heading 5",
      "###### Heading 6",
      "## Heading 2",
    ].join("\n\n"),
  },
  {
    name: "05-setext-headings",
    markdown: "Title H1\n========\n\nSubtitle H2\n-----------\n",
  },
  {
    name: "06-inline-emphasis-combinations",
    markdown:
      "**bold** __bold2__ *italic* _italic2_ ***both*** ___both2___ ~~strike~~ `inline`",
  },
  {
    name: "07-backslash-escapes",
    markdown:
      "\\*not italic\\* \\_not em\\_ \\$100 \\[not a link\\](x) \\# not heading \\`code\\`",
  },
  {
    name: "08-safe-inline-html",
    markdown:
      'H<sub>2</sub>O, x<sup>2</sup>, <abbr title="World Wide Web">WWW</abbr>, <kbd>Cmd</kbd>+<kbd>K</kbd>, <mark>highlight</mark>, <s>old</s>',
  },
  {
    name: "09-html-entities",
    markdown:
      "&copy; &trade; &reg; &plusmn; &times; &divide; &laquo;text&raquo; &amp; &lt;tag&gt;",
  },
  {
    name: "10-nested-unordered-lists",
    markdown: [
      "- Root A",
      "  * Child A1",
      "    + Grandchild A1a",
      "    + Grandchild A1b",
      "- Root B",
    ].join("\n"),
  },
  {
    name: "11-ordered-lists-custom-start",
    markdown:
      "42. First numbered item\n43. Second item\n    1. Sub-item\n44. Third item",
  },
  {
    name: "12-gfm-task-lists-nested",
    markdown: [
      "- [x] Literature search completed",
      "- [ ] Run ablation experiments",
      "  - [x] Baseline model",
      "  - [ ] Proposed architecture",
    ].join("\n"),
  },
  {
    name: "13-nested-blockquotes",
    markdown: [
      "> Level 1 quote with `code` and [link](https://example.org)",
      ">",
      ">> Level 2 nested quote",
      ">>> Level 3 deeply nested",
    ].join("\n"),
  },
  {
    name: "14-reference-links",
    markdown:
      'See [Transformer paper][vaswani] and [BERT][devlin].\n\n[vaswani]: https://arxiv.org/abs/1706.03762 "Attention Is All You Need"\n[devlin]: https://arxiv.org/abs/1810.04805',
  },
  {
    name: "15-autolinks-and-mentions",
    markdown: "Homepage: <https://zotero.org> and contact @researcher.",
  },
  {
    name: "16-zotero-library-pdf-deeplink",
    markdown:
      '> "We propose the Transformer." [(Vaswani et al., 2017, p. 1)](zotero://open-pdf/library/items/ABCD1234?page=1&annotation=XYZ98765)',
  },
  {
    name: "17-zotero-group-pdf-deeplink",
    markdown:
      "Key figure: [Fig. 3, p. 6](zotero://open-pdf/groups/451920/items/EFGH5678?page=6&annotation=ANN001)",
  },
  {
    name: "18-images-and-linked-images",
    markdown:
      '![Architecture](https://example.org/arch.png "System diagram")\n\n[![Album](https://example.org/thumb.jpg)](https://example.org/full.jpg "Full view")',
  },
  {
    name: "19-data-uri-png-image",
    markdown:
      "![1px](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==)",
  },
  {
    name: "20-gfm-aligned-table",
    markdown: [
      "| Model | Params | BLEU | Notes |",
      "| :--- | :---: | ---: | --- |",
      "| Base | `65M` | 27.3 | **Fast** |",
      "| Big | `213M` | 28.4 | *SOTA* |",
    ].join("\n"),
  },
  {
    name: "21-compact-table-without-outer-pipes",
    markdown: "First | Second\n--- | ---\nCell 1 | Cell 2\nCell 3 | Cell 4",
  },
  {
    name: "22-table-escaped-pipes-and-cjk",
    markdown: [
      "| 表达式 | 含义 |",
      "| :--- | :--- |",
      "| `a \\| b` | 按位或 |",
      "| $P(A \\mid B)$ | 条件概率 |",
    ].join("\n"),
  },
  {
    name: "23-fenced-python-code",
    markdown: [
      "```python",
      "@dataclass",
      "class Experiment:",
      '    name: str = "消融实验"',
      "    lr: float = 3e-4",
      "```",
    ].join("\n"),
  },
  {
    name: "24-fenced-typescript-generics",
    markdown: [
      "```ts",
      "export function mapValues<T, U>(rec: Record<string, T>, fn: (v: T) => U): Record<string, U> {",
      "  return Object.fromEntries(Object.entries(rec).map(([k, v]) => [k, fn(v)]));",
      "}",
      "```",
    ].join("\n"),
  },
  {
    name: "25-nested-backtick-fence",
    markdown: [
      "````markdown",
      "Nested code example:",
      "```bash",
      "echo 'hello'",
      "```",
      "````",
    ].join("\n"),
  },
  {
    name: "26-indented-preformatted-code",
    markdown:
      "Preformatted block:\n\n    line 1\n        indented line 2\n    line 3",
  },
  {
    name: "27-multi-language-fences",
    markdown: [
      "```sql",
      "SELECT id, title FROM items WHERE year >= 2024;",
      "```",
      "",
      "```diff",
      "- const timeout = 1000;",
      "+ const timeout = 1500;",
      "```",
    ].join("\n"),
  },
  {
    name: "28-inline-katex-math",
    markdown:
      "Given $x \\in \\mathbb{R}^d$, attention computes $\\text{softmax}\\left(\\frac{QK^\\top}{\\sqrt{d_k}}\\right)V$.",
  },
  {
    name: "29-display-ams-align",
    markdown: [
      "$$",
      "\\begin{align*}",
      "\\mathcal{L}(\\theta) &= -\\sum_{t=1}^{T} \\log p_\\theta(y_t \\mid y_{<t}, x) \\\\",
      "\\nabla_\\theta \\mathcal{L} &= \\mathbb{E}[\\dots]",
      "\\end{align*}",
      "$$",
    ].join("\n"),
  },
  {
    name: "30-custom-latex-macros-and-cases",
    markdown: [
      "$$",
      "\\def\\R{\\mathbb{R}}",
      "f(x) = \\begin{cases} x^2 & x \\ge 0 \\\\ -x & x < 0 \\end{cases}, \\quad A = \\begin{pmatrix} 1 & 0 \\\\ 0 & 1 \\end{pmatrix}",
      "$$",
    ].join("\n"),
  },
  {
    name: "31-fenced-math-katex-latex",
    markdown: [
      "```math",
      "\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}",
      "```",
      "",
      "```katex",
      "\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}",
      "```",
    ].join("\n"),
  },
  {
    name: "32-invalid-latex-survives-losslessly",
    markdown:
      "Broken formula $\\unknownmacro{1}{2$ and $$\n\\frac{1}{\n$$ still safe.",
  },
  {
    name: "33-mermaid-flowchart-subgraph",
    markdown: [
      "```mermaid",
      "flowchart TD",
      "  subgraph Pipeline",
      "    A[Ingest PDF] --> B{Has OCR?}",
      "    B -->|Yes| C[Index Text]",
      "    B -->|No| D[Run OCR]",
      "  end",
      "```",
    ].join("\n"),
  },
  {
    name: "34-mermaid-sequence-diagram",
    markdown: [
      "```mermaid",
      "sequenceDiagram",
      "  participant E as Editor",
      "  participant H as Host",
      "  E->>H: NOTE_SAVE",
      "  Note right of H: Write SQLite tx",
      "  H-->>E: NOTE_SAVE_ACK",
      "```",
    ].join("\n"),
  },
  {
    name: "35-mermaid-state-diagram",
    markdown: [
      "```mermaid",
      "stateDiagram-v2",
      "  [*] --> Clean",
      "  Clean --> Dirty: keystroke",
      "  Dirty --> Saving: 1500ms debounce",
      "  Saving --> Clean: ack",
      "```",
    ].join("\n"),
  },
  {
    name: "36-editormd-flow-and-seq",
    markdown: [
      "```flow",
      "st=>start: Start",
      "op=>operation: Process",
      "e=>end: Done",
      "st->op->e",
      "```",
      "",
      "```seq",
      "Alice->Bob: Hello",
      "Bob-->Alice: Hi!",
      "```",
    ].join("\n"),
  },
  {
    name: "37-toc-and-tocm",
    markdown:
      "[TOC]\n\n# Introduction\n\n## Background\n\n### Related Work\n\n[TOCM]",
  },
  {
    name: "38-footnotes-multiline",
    markdown: [
      "Claim supported by experiment[^exp1] and ablation[^exp2].",
      "",
      "[^exp1]: Conducted on 8x A100 GPUs.",
      "[^exp2]: See appendix table B.",
    ].join("\n"),
  },
  {
    name: "39-emoji-shortcodes-and-unicode",
    markdown:
      "Status :smiley: :star: :fa-gear: :editormd-logo: — Unicode 🧠🔬👨‍👩‍👧‍👦🏳️‍🌈",
  },
  {
    name: "40-horizontal-rules",
    markdown: "Part 1\n\n---\n\nPart 2\n\n***\n\nPart 3\n\n___",
  },
  {
    name: "41-cjk-multilingual-note",
    markdown: [
      "# 多语言学术笔记 / 研究ノート / 연구 노트",
      "",
      "核心思想：利用自注意力机制捕获长程依赖。",
      "日本語のテキストと한국어 텍스트を混在させる。",
    ].join("\n"),
  },
  {
    name: "42-rtl-arabic-and-hebrew",
    markdown: "ملاحظات بحثية — הערות מחקר — Mixed RTL and LTR (2026).",
  },
  {
    name: "43-yaml-frontmatter-style",
    markdown: [
      "---",
      'title: "Attention Is All You Need"',
      "year: 2017",
      "tags: [nlp, transformer]",
      "---",
      "",
      "# Summary",
    ].join("\n"),
  },
  {
    name: "44-template-placeholders",
    markdown:
      "# {{title}}\n\n- **Authors:** {{authors}}\n{{#doi}}- **DOI:** {{doi}}\n{{/doi}}\n{{cursor}}",
  },
  {
    name: "45-xss-adversarial-strings",
    markdown: [
      "Testing XSS resilience:",
      '<script>alert("xss")</script>',
      '<img src="x" onerror="alert(1)">',
      "[bad link](javascript:alert(2))",
      "Safe paragraph remains.",
    ].join("\n\n"),
  },
  {
    name: "46-complete-paper-reading-note",
    markdown: [
      "# Scaling Laws for Neural Language Models",
      "",
      "[TOC]",
      "",
      "## 1. Key Findings",
      "- [x] Loss scales as a power-law $L(N) = (N_c / N)^{\\alpha_N}$",
      '> "Performance depends strongly on scale." [(Kaplan et al., 2020, p. 2)](zotero://open-pdf/library/items/SCAL1234?page=2&annotation=HIGH99)',
      "",
      "## 2. Scaling Table",
      "| Axis | Exponent |",
      "| :--- | ---: |",
      "| Parameters | `0.076` |",
      "| Dataset | `0.095` |",
    ].join("\n"),
  },
  {
    name: "47-html-comments-and-mxss-inside-code",
    markdown: [
      "```html",
      "<!-- comment -->",
      '<div data-x="a --> b"><svg><desc>--></desc></svg></div>',
      "```",
    ].join("\n"),
  },
  {
    name: "48-tabs-and-hard-line-breaks",
    markdown:
      "Line with hard break  \nNext line\n\n\tTabbed code line\n\t\tDouble tab",
  },
  {
    name: "49-large-note-stress",
    markdown: Array.from(
      { length: 20 },
      (_, idx) =>
        `## Section ${idx + 1}\n\n${"Academic synthesis sentence with $x_i$ and `token`. ".repeat(12)}`,
    ).join("\n\n"),
  },
  {
    name: "50-editormd-kitchen-sink",
    markdown: [
      "# Editor.md Showcase",
      "",
      "[TOC]",
      "",
      "~~del~~ *em* **strong** ***all*** H<sub>2</sub>O O<sup>2</sup>",
      "",
      "- [x] :smiley: task 1",
      "- [ ] task 2 with [link](https://github.com/pandao/editor.md)",
      "",
      "| Item | Price | Qty |",
      "| :--- | ---: | :---: |",
      "| GPU | $1600 | 4 |",
      "",
      "$$\\sin(\\alpha)^\\theta = \\sum_{i=0}^{n}(x^i + \\cos(f))$$",
    ].join("\n"),
  },
];

describe("REQ-05 — Pure synchronous SHA-256 (RFC-6234)", () => {
  it("matches official NIST/RFC-6234 vectors and WebCrypto SHA-256 bit-for-bit across edge cases", async () => {
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(
      sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
    ).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");

    const samples = [
      "",
      "a",
      "abc",
      "a".repeat(55),
      "a".repeat(56),
      "a".repeat(63),
      "a".repeat(64),
      "a".repeat(65),
      "a".repeat(128),
      "论文阅读笔记 🚀 — ∑ αβγ",
      "The quick brown fox jumps over the lazy dog.".repeat(2500),
    ];

    for (const sample of samples) {
      const digestBuf = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(sample),
      );
      const expected = Array.from(new Uint8Array(digestBuf))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      expect(sha256Hex(sample)).toBe(expected);
    }
  });
});

describe("REQ-05 / NFR-05 — 50 Golden Markdown Fixtures Lossless Round-Trip", () => {
  it("contains exactly 50 golden fixtures", () => {
    expect(GOLDEN_FIXTURES).toHaveLength(50);
  });

  it.each(GOLDEN_FIXTURES)(
    "round-trips fixture $name character-for-character with gzip+SHA-256",
    ({ markdown }) => {
      const rendered = renderMarkdownToSafeHtml(markdown);
      const encoded = encodeNoteHtml(markdown, rendered);

      // Verify SRS Section 5.4 schema
      expect(encoded.html).toContain('class="zotero-mdnote-root"');
      expect(encoded.html).toContain('data-mdnote-version="1.0"');
      expect(encoded.html).toContain('data-mdnote-encoding="gzip-base64"');
      expect(encoded.html).toContain(
        `data-mdnote-html-hash="${encoded.htmlHash}"`,
      );
      expect(encoded.html).toContain('data-raw="H4sIAAAAAAAA');
      expect(encoded.rawHash).toMatch(/^[0-9a-f]{64}$/);
      expect(encoded.htmlHash).toMatch(/^sha256:[0-9a-f]{64}$/);

      // Ensure semantic body stays XSS-safe (NFR-06)
      const doc = new DOMParser().parseFromString(encoded.html, "text/html");
      const bodyEl = doc.querySelector(".zotero-mdnote-body");
      expect(bodyEl).not.toBeNull();
      expect(bodyEl?.querySelector("script")).toBeNull();
      expect(bodyEl?.innerHTML).not.toMatch(/onerror\s*=/i);

      // Lossless decode
      const decoded = decodeNoteHtml(encoded.html);
      expect(decoded.status).toBe("clean");
      expect(decoded.isMarkdownNote).toBe(true);
      expect(decoded.markdown).toBe(markdown);
      expect(decoded.previousRawMarkdown).toBeUndefined();
    },
  );
});

describe("REQ-05 — Gzip Compression, Backward Compatibility & Hash Stability", () => {
  it("compresses large Markdown notes deterministically via RFC-1952 gzip", () => {
    const bigNote =
      "# Experiment Log\n\n" +
      "- Repeated observation entry for compression benchmark.\n".repeat(120);
    const rendered = renderMarkdownToSafeHtml(bigNote);
    const first = encodeNoteHtml(bigNote, rendered);
    const second = encodeNoteHtml(bigNote, rendered);

    expect(first.html).toBe(second.html);

    const doc = new DOMParser().parseFromString(first.html, "text/html");
    const rawAttr =
      doc.querySelector(".zotero-mdnote-raw")?.getAttribute("data-raw") ?? "";
    expect(rawAttr.startsWith("H4sIAAAAAAAA")).toBe(true);
    // Compressed base64 should be drastically smaller than raw Markdown
    expect(rawAttr.length).toBeLessThan(bigNote.length * 0.2);
  });

  it("remains backward-compatible with v0.1 utf8-base64 notes without a hash", () => {
    const original = "# Old Note\n\nSaved before REQ-05 with utf8-base64.";
    const utf8 = new TextEncoder().encode(original);
    let binary = "";
    for (let i = 0; i < utf8.length; i += 1) {
      binary += String.fromCharCode(utf8[i]);
    }
    const base64Utf8 = btoa(binary);
    const v01Html = `<div class="zotero-mdnote-root" data-mdnote-version="1.0" data-mdnote-encoding="utf8-base64"><div class="zotero-mdnote-body"><h1>Old Note</h1><p>Saved before REQ-05 with utf8-base64.</p></div><div class="zotero-mdnote-raw" style="display:none;" data-raw="${base64Utf8}"></div></div>`;

    const decoded = decodeNoteHtml(v01Html);
    expect(decoded.status).toBe("clean");
    expect(decoded.isMarkdownNote).toBe(true);
    expect(decoded.markdown).toBe(original);
  });

  it("supports data-html-hash alias and avoids false-positive conflicts on harmless HTML re-serialization", () => {
    const markdown = [
      "# Sync Test",
      "",
      "- [x] Checked item",
      "- [ ] Unchecked item",
      "",
      "Visit [Zotero](https://zotero.org).",
    ].join("\n");

    const rendered = renderMarkdownToSafeHtml(markdown);
    const encoded = encodeNoteHtml(markdown, rendered);

    // Simulate Zotero Sync / Web / Mobile wrapping & re-formatting attributes/whitespace
    const reformatted = `<div data-schema-version="9">\n${encoded.html
      .replace("data-mdnote-html-hash=", "data-html-hash=")
      .replace(
        'type="checkbox" checked=""',
        'checked="checked" type="checkbox"',
      )
      .replace("><p>", ">\n  <p>")}\n</div>`;

    const decoded = decodeNoteHtml(reformatted);
    expect(decoded.status).toBe("clean");
    expect(decoded.isMarkdownNote).toBe(true);
    expect(decoded.markdown).toBe(markdown);
  });

  it("recovers gracefully via Turndown when data-raw is corrupted", () => {
    const corruptedHtml = [
      '<div class="zotero-mdnote-root" data-mdnote-version="1.0" data-mdnote-encoding="gzip-base64">',
      '<div class="zotero-mdnote-body"><h2>Recovered Heading</h2><p>Body stays safe.</p></div>',
      '<div class="zotero-mdnote-raw" style="display:none;" data-raw="!!!not-valid-base64!!!"></div>',
      "</div>",
    ].join("");

    const decoded = decodeNoteHtml(corruptedHtml);
    expect(decoded.status).toBe("legacy");
    expect(decoded.isMarkdownNote).toBe(false);
    expect(decoded.markdown).toContain("## Recovered Heading");
    expect(decoded.markdown).toContain("Body stays safe.");
  });
});

describe("REQ-05 — Conflict Detection State Machine & Turndown Sync", () => {
  it("detects external HTML edits (e.g. Zotero iOS/Web), converts updated HTML via Turndown, and preserves previous raw Markdown", () => {
    const originalMd = [
      "# Transformer Notes",
      "",
      "Original paragraph with custom math $\\def\\R{\\mathbb{R}} x \\in \\R$.",
      "",
      "- [ ] Read Section 4",
    ].join("\n");

    const rendered = renderMarkdownToSafeHtml(originalMd);
    const encoded = encodeNoteHtml(originalMd, rendered);

    // Simulate an external edit made in Zotero iOS / Web inside `.zotero-mdnote-body`
    const externallyEditedHtml = encoded.html.replace(
      "</ul>",
      "</ul><p>Added on Zotero iPad while commuting.</p>",
    );

    const decoded = decodeNoteHtml(externallyEditedHtml);
    expect(decoded.status).toBe("conflict");
    expect(decoded.isMarkdownNote).toBe(true);
    expect(decoded.previousRawMarkdown).toBe(originalMd);
    expect(decoded.storedHtmlHash).toBe(encoded.htmlHash);
    expect(decoded.computedHtmlHash).not.toBe(encoded.htmlHash);
    expect(decoded.markdown).toContain("# Transformer Notes");
    expect(decoded.markdown).toContain("Added on Zotero iPad while commuting.");
    expect(decoded.markdown).toContain("- [ ] Read Section 4");
  });

  it("detects subtle edits such as toggling a checkbox or adding inline highlight styles", () => {
    const md = "- [ ] Pending task\n\nImportant sentence.";
    const encoded = encodeNoteHtml(md, renderMarkdownToSafeHtml(md));

    const highlightedHtml = encoded.html.replace(
      "Important sentence.",
      '<span style="background-color: #ffd400;">Important sentence.</span>',
    );

    const decoded = decodeNoteHtml(highlightedHtml);
    expect(decoded.status).toBe("conflict");
    expect(decoded.previousRawMarkdown).toBe(md);
    expect(computeCanonicalBodyHash("<p>a</p>")).not.toBe(
      computeCanonicalBodyHash('<p style="color:red">a</p>'),
    );
  });

  it("converts rich Prism/Zotero HTML back to clean GFM via Turndown without leaking UI chrome", () => {
    const sourceMd = [
      "# Synthesis",
      "",
      "[TOC]",
      "",
      "~~Deprecated~~ **Active** H<sub>2</sub>O",
      "",
      "- [x] Completed",
      "- [ ] Todo",
      "",
      "| Metric | Score |",
      "| :--- | ---: |",
      "| F1 | 94.2 |",
      "",
      "```python",
      "print('clean code')",
      "```",
      "",
      "> Quote [(Author, 2025, p. 4)](zotero://open-pdf/library/items/ITEM1234?page=4&annotation=ANN5678)",
    ].join("\n");

    const safeHtml = renderMarkdownToSafeHtml(sourceMd);
    const converted = htmlToMarkdown(safeHtml);

    expect(converted).toContain("# Synthesis");
    expect(converted).toContain("[TOC]");
    expect(converted).toContain("~~Deprecated~~");
    expect(converted).toContain("**Active**");
    expect(converted).toContain("H<sub>2</sub>O");
    expect(converted).toContain("- [x] Completed");
    expect(converted).toContain("- [ ] Todo");
    expect(converted).toContain("| Metric | Score |");
    expect(converted).toContain("| :--- | ---: |");
    expect(converted).toContain("| F1 | 94.2 |");
    expect(converted).toContain("```python\nprint('clean code')\n```");
    expect(converted).not.toContain("pythonCopy");
    expect(converted).not.toContain("Copy");
    expect(converted).toContain(
      "zotero://open-pdf/library/items/ITEM1234?page=4&annotation=ANN5678",
    );
  });

  it("handles nested ProseMirror lists cleanly without trailing spaces and recovers rendered KaTeX annotations", () => {
    const nestedHtml = [
      "<ul>",
      "  <li><p>Parent A</p><ul><li><p>Child A1</p></li><li><p>Child A2</p></li></ul></li>",
      "  <li><p>Parent B</p></li>",
      "</ul>",
      '<p>Formula <span class="katex"><annotation encoding="application/x-tex">E = mc^2</annotation></span> inline.</p>',
      '<div class="katex-display"><span class="katex"><annotation encoding="application/x-tex">\\int_0^1 x^2\\,dx</annotation></span></div>',
    ].join("");

    const converted = htmlToMarkdown(nestedHtml);
    expect(converted).not.toMatch(/[ \t]+$/m);
    expect(converted).toContain("- Parent A");
    expect(converted).toContain("  - Child A1");
    expect(converted).toContain("  - Child A2");
    expect(converted).toContain("- Parent B");
    expect(converted).toContain("Formula $E = mc^2$ inline.");
    expect(converted).toContain("$$\n\\int_0^1 x^2\\,dx\n$$");
  });
});

describe("REQ-05 — Line Diff Engine & Conflict Banner/Drawer UI", () => {
  it("computes accurate line diffs and collapses long unchanged stretches", () => {
    const prev = [
      "line 1",
      "line 2",
      "line 3",
      "line 4",
      "line 5",
      "line 6",
      "line 7",
      "line 8",
      "line 9",
      "old conclusion",
    ].join("\n");

    const next = [
      "line 1",
      "line 2",
      "line 3",
      "line 4",
      "line 5",
      "line 6",
      "line 7",
      "line 8",
      "line 9",
      "new conclusion",
      "extra line",
    ].join("\n");

    const diff = computeLineDiff(prev, next);
    expect(diff.removedCount).toBe(1);
    expect(diff.addedCount).toBe(2);

    const compact = buildCompactDiffRows(diff.lines, 2);
    expect(compact[0]).toEqual({ type: "skip", hiddenCount: 7 });
    expect(
      compact.some((r) => r.type === "line" && r.line.kind === "removed"),
    ).toBe(true);
    expect(
      compact.some((r) => r.type === "line" && r.line.kind === "added"),
    ).toBe(true);
  });

  it("renders non-blocking conflict banner, live XSS-safe diff drawer, accept, restore, Escape, and dismiss flows", () => {
    document.body.innerHTML = `
      <div id="prism-conflict-banner" hidden>
        <button id="prism-conflict-diff-btn" aria-expanded="false">View Diff</button>
        <button id="prism-conflict-accept-btn">Accept Synced</button>
        <button id="prism-conflict-dismiss-btn">Dismiss</button>
      </div>
      <section id="prism-diff-drawer" hidden>
        <span id="prism-diff-stats"></span>
        <button id="prism-diff-copy-btn">Copy Previous</button>
        <button id="prism-diff-restore-btn">Restore Previous</button>
        <button id="prism-diff-close-btn">Close</button>
        <div id="prism-diff-content"></div>
      </section>
    `;

    const onRestore = vi.fn();
    const onAcceptSynced = vi.fn();
    const onDismiss = vi.fn();
    const previousRaw =
      "# Heading\n\nOriginal <img src=x onerror=alert(1)> line";
    let currentBuffer = "# Heading\n\nEdited on iOS";

    const ui = new ConflictUiController(document, {
      getCurrentMarkdown: () => currentBuffer,
      onRestorePrevious: onRestore,
      onAcceptSynced,
      onDismiss,
    });

    ui.showConflict(previousRaw, false);
    const banner = document.getElementById("prism-conflict-banner")!;
    const drawer = document.getElementById("prism-diff-drawer")!;
    const diffBtn = document.getElementById("prism-conflict-diff-btn")!;
    const acceptBtn = document.getElementById("prism-conflict-accept-btn")!;
    const content = document.getElementById("prism-diff-content")!;
    const stats = document.getElementById("prism-diff-stats")!;

    expect(banner.hidden).toBe(false);
    expect(drawer.hidden).toBe(true);
    expect(ui.hasActiveConflict()).toBe(true);

    // Open diff drawer
    diffBtn.click();
    expect(drawer.hidden).toBe(false);
    expect(ui.isDrawerOpen()).toBe(true);
    expect(diffBtn.getAttribute("aria-expanded")).toBe("true");
    expect(stats.textContent).toContain("+1");
    expect(stats.textContent).toContain("-1");
    // XSS payload must be rendered strictly as literal text, never an <img> element
    expect(content.querySelector("img")).toBeNull();
    expect(content.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(content.textContent).toContain("Edited on iOS");

    // Live diff refresh when user edits while drawer is open
    currentBuffer = "# Heading\n\nEdited on iOS\nSecond merged line";
    ui.refreshIfOpen();
    expect(stats.textContent).toContain("+2");
    expect(content.textContent).toContain("Second merged line");

    // Pressing Escape inside the drawer closes it cleanly
    drawer.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(drawer.hidden).toBe(true);
    expect(ui.isDrawerOpen()).toBe(false);
    expect(diffBtn.getAttribute("aria-expanded")).toBe("false");

    // Accept Synced resolves conflict and clears banner
    acceptBtn.click();
    expect(onAcceptSynced).toHaveBeenCalledTimes(1);
    expect(banner.hidden).toBe(true);
    expect(ui.hasActiveConflict()).toBe(false);

    // Restore Previous restores canonical Markdown and clears banner/drawer
    ui.showConflict(previousRaw, false);
    diffBtn.click();
    document.getElementById("prism-diff-restore-btn")!.click();
    expect(onRestore).toHaveBeenCalledWith(previousRaw);
    expect(banner.hidden).toBe(true);
    expect(drawer.hidden).toBe(true);
    expect(ui.hasActiveConflict()).toBe(false);

    // Read-only conflict hides Accept & Restore buttons; Dismiss clears banner cleanly
    ui.showConflict(previousRaw, true);
    expect(acceptBtn.hidden).toBe(true);
    expect(document.getElementById("prism-diff-restore-btn")!.hidden).toBe(
      true,
    );
    document.getElementById("prism-conflict-dismiss-btn")!.click();
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(banner.hidden).toBe(true);
  });
});
