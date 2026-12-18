import { describe, expect, it, vi } from "vitest";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import { htmlToMarkdown } from "../../src/editor/markdown/htmlToMarkdown";
import {
  decodeNoteHtml,
  encodeNoteHtml,
} from "../../src/editor/markdown/notePayload";
import {
  normalizeSafeIframeSrc,
  renderMarkdownToSafeHtml,
  sanitizeInlineStyle,
} from "../../src/editor/markdown/sanitizer";

describe("Common HTML & Sandboxed Embed Support", () => {
  it("sanitizes legitimate https/protocol-relative iframes with strict sandbox and strips unsafe iframes", () => {
    const md = [
      '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" title="Demo" width="560" height="315" allowfullscreen onload="alert(1)"></iframe>',
      "",
      '<iframe src="//player.bilibili.com/player.html?bvid=BV1GJ411x7h7&page=1" scrolling="no" frameborder="no" allowfullscreen="true"> </iframe>',
      "",
      '<iframe src="javascript:alert(1)"></iframe>',
      '<iframe src="data:text/html,<script>alert(1)</script>"></iframe>',
      '<iframe src="file:///etc/passwd"></iframe>',
      '<iframe src="https://example.com" srcdoc="<script>alert(1)</script>"></iframe>',
    ].join("\n");

    const safeHtml = renderMarkdownToSafeHtml(md);
    const doc = new DOMParser().parseFromString(safeHtml, "text/html");
    const iframes = Array.from(doc.querySelectorAll("iframe"));

    expect(iframes).toHaveLength(2);
    expect(iframes[0].getAttribute("src")).toBe(
      "https://www.youtube.com/embed/dQw4w9WgXcQ",
    );
    expect(iframes[0].getAttribute("sandbox")).toContain("allow-scripts");
    expect(iframes[0].getAttribute("sandbox")).not.toContain(
      "allow-top-navigation",
    );
    expect(iframes[0].getAttribute("loading")).toBe("lazy");
    expect(iframes[0].hasAttribute("onload")).toBe(false);

    // Protocol-relative Bilibili src normalized to https://
    expect(iframes[1].getAttribute("src")).toBe(
      "https://player.bilibili.com/player.html?bvid=BV1GJ411x7h7&page=1",
    );
    expect(normalizeSafeIframeSrc("javascript:alert(1)")).toBeNull();
    expect(normalizeSafeIframeSrc("//player.bilibili.com/x")).toBe(
      "https://player.bilibili.com/x",
    );
  });

  it("whitelists harmless inline presentation CSS while blocking dangerous CSS vectors", () => {
    expect(
      sanitizeInlineStyle(
        "color: #e11d48; background-color: rgba(250, 204, 21, 0.3); text-align: center; border-radius: 6px",
      ),
    ).toBe(
      "color: #e11d48; background-color: rgba(250, 204, 21, 0.3); text-align: center; border-radius: 6px",
    );

    expect(
      sanitizeInlineStyle("background: url(https://evil.example/leak.png)"),
    ).toBe("");
    expect(sanitizeInlineStyle("width: expression(alert(1))")).toBe("");
    expect(
      sanitizeInlineStyle(
        "position: fixed; z-index: 99999; color: #2563eb; top: 0",
      ),
    ).toBe("color: #2563eb");
  });

  it("enforces controls and strips autoplay on video/audio media tags", () => {
    const md = [
      '<video src="https://example.com/clip.mp4" autoplay width="480" onerror="alert(1)"></video>',
      '<audio src="//cdn.example.com/voice.mp3" autoplay></audio>',
    ].join("\n\n");

    const safeHtml = renderMarkdownToSafeHtml(md);
    const doc = new DOMParser().parseFromString(safeHtml, "text/html");
    const video = doc.querySelector("video");
    const audio = doc.querySelector("audio");

    expect(video?.getAttribute("src")).toBe("https://example.com/clip.mp4");
    expect(video?.hasAttribute("controls")).toBe(true);
    expect(video?.hasAttribute("autoplay")).toBe(false);
    expect(video?.hasAttribute("onerror")).toBe(false);

    expect(audio?.getAttribute("src")).toBe(
      "https://cdn.example.com/voice.mp3",
    );
    expect(audio?.hasAttribute("controls")).toBe(true);
    expect(audio?.hasAttribute("autoplay")).toBe(false);
  });

  it("renders iframe embed cards, collapsible <details> with nested Markdown & KaTeX, HTML tables, <figure>, inline HTML, and hidden comments in Live & Split modes", async () => {
    const mountEl = document.createElement("div");
    document.body.appendChild(mountEl);

    const adapter = new CodeMirrorEditorAdapter();
    await adapter.mount(mountEl, { mode: "live", theme: "light" });

    const externalClick = vi.fn();
    adapter.onExternalLinkClick(externalClick);

    const docText = [
      "# Common HTML Showcase",
      "",
      "<!-- hidden block comment -->",
      "",
      '<iframe src="https://www.desmos.com/calculator" title="Desmos Graph" height="400"></iframe>',
      "",
      '<iframe src="//player.bilibili.com/player.html?bvid=BV1GJ411x7h7" allowfullscreen="true"></iframe>',
      "",
      "<details>",
      "<summary>Derivation Proof</summary>",
      "",
      "Inside details: **bold** and $E = mc^2$.",
      "",
      "```python",
      "print('inside details')",
      "```",
      "",
      "</details>",
      "",
      '<table><tr><th colspan="2">Merged Header</th></tr><tr><td>A</td><td>B</td></tr></table>',
      "",
      '<figure><img src="https://example.com/fig1.png" width="320" alt="Fig 1" /><figcaption>Figure 1: Pipeline</figcaption></figure>',
      "",
      'Inline <span style="color: #e11d48">red</span>, <font color="#2563eb">blue</font>, <a href="https://zotero.org">Zotero</a>, <ruby>漢字<rt>かんじ</rt></ruby>, <progress value="60" max="100"></progress>, and <!-- inline note --> text.',
    ].join("\n");

    adapter.resetDocument(docText);

    // 1. Live Render Mode checks
    const embedCards = mountEl.querySelectorAll(".prism-html-embed-card");
    expect(embedCards.length).toBe(2);
    expect(embedCards[0].textContent).toContain("desmos.com");
    expect(embedCards[0].textContent).toContain("Desmos Graph");
    const firstViewport = embedCards[0].querySelector<HTMLElement>(
      ".prism-html-iframe-viewport",
    );
    expect(firstViewport?.style.height).toBe("400px");

    // Second iframe has no explicit height -> gets responsive 16:9 aspect ratio class
    const secondViewport = embedCards[1].querySelector<HTMLElement>(
      ".prism-html-iframe-viewport",
    );
    expect(secondViewport?.classList.contains("prism-html-iframe-aspect")).toBe(
      true,
    );

    // Clicking "Open" in embed header calls onExternalLinkClick
    embedCards[0]
      .querySelector<HTMLButtonElement>(".prism-html-embed-open")
      ?.click();
    expect(externalClick).toHaveBeenCalledWith(
      "https://www.desmos.com/calculator",
    );

    // <details> renders as a single collapsible block with hydrated KaTeX & code block inside
    const detailsEl = mountEl.querySelector(".prism-live-html details");
    expect(detailsEl).not.toBeNull();
    expect(detailsEl?.querySelector("summary")?.textContent).toBe(
      "Derivation Proof",
    );
    expect(detailsEl?.querySelector(".katex")).not.toBeNull();
    expect(detailsEl?.querySelector(".prism-code-block")).not.toBeNull();

    // HTML table wrapped in .prism-table-wrap with colspan preserved
    const htmlTableCell = mountEl.querySelector(
      '.prism-live-html th[colspan="2"]',
    );
    expect(htmlTableCell?.textContent).toBe("Merged Header");

    // <figure> + <figcaption>
    expect(
      mountEl.querySelector(".prism-live-html figcaption")?.textContent,
    ).toBe("Figure 1: Pipeline");

    // Rich inline HTML rendered cleanly
    expect(
      mountEl.querySelector(".prism-live-inline-html ruby rt")?.textContent,
    ).toBe("かんじ");
    expect(
      mountEl.querySelector(".prism-live-inline-html progress"),
    ).not.toBeNull();
    // HTML comments are hidden from visible Live Render text
    expect(mountEl.textContent).not.toContain("hidden block comment");
    expect(mountEl.textContent).not.toContain("inline note");

    // 2. Split Preview checks
    adapter.setViewMode("split");
    const previewBody = mountEl.querySelector(".prism-preview-body")!;
    expect(previewBody.querySelectorAll(".prism-html-embed-card").length).toBe(
      2,
    );
    expect(previewBody.querySelector("details summary")?.textContent).toBe(
      "Derivation Proof",
    );
    expect(previewBody.querySelector('th[colspan="2"]')).not.toBeNull();
    expect(previewBody.querySelector("figure figcaption")?.textContent).toBe(
      "Figure 1: Pipeline",
    );

    // 3. Lossless dual-storage round-trip & Turndown preservation
    const encoded = encodeNoteHtml(docText, adapter.getRenderedSafeHtml());
    const decoded = decodeNoteHtml(encoded.html);
    expect(decoded.status).toBe("clean");
    expect(decoded.markdown).toBe(docText);

    const turndownMd = htmlToMarkdown(adapter.getRenderedSafeHtml());
    expect(turndownMd).toContain("https://www.desmos.com/calculator");
    expect(turndownMd).toContain(
      "https://player.bilibili.com/player.html?bvid=BV1GJ411x7h7",
    );
    expect(turndownMd).toContain("<details>");
    expect(turndownMd).toContain("<summary>Derivation Proof</summary>");
    expect(turndownMd).toContain("<figcaption>Figure 1: Pipeline</figcaption>");

    adapter.destroy();
    mountEl.remove();
  });

  it("keeps actively edited <details> as one clean raw block without splitting inner code/math, and preserves live <iframe> DOM nodes across edits above", async () => {
    const mountEl = document.createElement("div");
    document.body.appendChild(mountEl);

    const adapter = new CodeMirrorEditorAdapter();
    await adapter.mount(mountEl, { mode: "live", theme: "dark" });

    const docText = [
      "Intro",
      "",
      '<iframe src="https://www.desmos.com/calculator" title="Desmos" height="360"></iframe>',
      "",
      "<details>",
      "<summary>Proof & Code</summary>",
      "",
      'Inside: $E = mc^2$ and <span style="color: #e11d48">red</span>.',
      "",
      "```python",
      'print("inside details")',
      "```",
      "",
      "</details>",
    ].join("\n");

    adapter.resetDocument(docText);

    // Live <iframe> is a freshly constructed element with src & sandbox (no lazy stall)
    const liveIframe = mountEl.querySelector<HTMLIFrameElement>(
      ".prism-html-embed-card iframe.prism-html-iframe",
    );
    expect(liveIframe).not.toBeNull();
    expect(liveIframe?.getAttribute("src")).toBe(
      "https://www.desmos.com/calculator",
    );
    expect(liveIframe?.getAttribute("sandbox")).toContain("allow-scripts");
    expect(liveIframe?.hasAttribute("loading")).toBe(false);

    // Clicking Edit on <details> unfolds the ENTIRE block cleanly as raw lines
    // with NO rendered inner CodeBlockWidget or KaTeX splitting it in half
    const detailsEditBtn = mountEl.querySelector<HTMLButtonElement>(
      ".prism-live-html-details .prism-block-edit-btn",
    );
    expect(detailsEditBtn).not.toBeNull();
    detailsEditBtn?.click();

    expect(mountEl.querySelector(".prism-live-html-details")).toBeNull();
    expect(mountEl.querySelector(".prism-code-block")).toBeNull();
    expect(mountEl.querySelector(".prism-live-math-inline")).toBeNull();
    expect(mountEl.querySelectorAll(".cm-md-codeblock-line").length).toBe(10);

    // Finishing edit re-renders <details> cleanly as one unified block again
    adapter.finishSourceEdit();
    expect(
      mountEl.querySelector(".prism-live-html-details details"),
    ).not.toBeNull();
    expect(
      mountEl.querySelector(".prism-live-html-details .prism-code-block"),
    ).not.toBeNull();

    // The <iframe> DOM node above stayed intact without being torn down/reloaded
    expect(
      mountEl.querySelector(".prism-html-embed-card iframe.prism-html-iframe"),
    ).toBe(liveIframe);

    adapter.destroy();
    mountEl.remove();
  });
});
