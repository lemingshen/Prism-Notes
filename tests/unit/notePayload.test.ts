import { describe, expect, it } from "vitest";
import {
  decodeNoteHtml,
  encodeNoteHtml,
} from "../../src/editor/markdown/notePayload";
import { renderMarkdownToSafeHtml } from "../../src/editor/markdown/sanitizer";

describe("Note payload codec (REQ-01 / REQ-05 storage bridge)", () => {
  it("round-trips Unicode Markdown losslessly inside gzip dual-representation HTML", () => {
    const markdown = [
      "# 论文阅读笔记 — Attention Is All You Need",
      "",
      "- [x] 核心公式 `softmax(QK^T / √d_k) V`",
      "- [ ] 复现实验代码 🚀",
      "",
      "| Metric | Value |",
      "| :--- | ---: |",
      "| BLEU | 28.4 |",
    ].join("\n");

    const rendered = renderMarkdownToSafeHtml(markdown);
    const encoded = encodeNoteHtml(markdown, rendered);

    expect(encoded.html).toContain('class="zotero-mdnote-root"');
    expect(encoded.html).toContain('data-mdnote-version="1.0"');
    expect(encoded.html).toContain('data-mdnote-encoding="gzip-base64"');
    expect(encoded.html).toContain(
      `data-mdnote-html-hash="${encoded.htmlHash}"`,
    );
    expect(encoded.html).toContain('class="zotero-mdnote-body"');
    expect(encoded.html).toContain('class="zotero-mdnote-raw"');
    expect(encoded.rawHash).toMatch(/^[0-9a-f]{64}$/);
    expect(encoded.htmlHash).toMatch(/^sha256:[0-9a-f]{64}$/);

    const decoded = decodeNoteHtml(encoded.html);
    expect(decoded.isMarkdownNote).toBe(true);
    expect(decoded.status).toBe("clean");
    expect(decoded.markdown).toBe(markdown);
  });

  it("extracts readable Markdown via Turndown from legacy Zotero HTML notes", () => {
    const legacyHtml =
      "<div><h1>Legacy Paper Note</h1><p>First paragraph.</p><ul><li>Point A</li><li>Point B</li></ul></div>";

    const decoded = decodeNoteHtml(legacyHtml);
    expect(decoded.isMarkdownNote).toBe(false);
    expect(decoded.status).toBe("legacy");
    expect(decoded.markdown).toContain("# Legacy Paper Note");
    expect(decoded.markdown).toContain("First paragraph.");
    expect(decoded.markdown).toContain("- Point A");
    expect(decoded.markdown).toContain("- Point B");
  });
});
