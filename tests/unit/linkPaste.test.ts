import { afterEach, describe, expect, it, vi } from "vitest";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import { htmlToMarkdown } from "../../src/editor/markdown/htmlToMarkdown";
import {
  buildBookmarkSnippet,
  buildEmbedSnippet,
  buildMentionSnippet,
  extractPastedStandaloneUrl,
} from "../../src/editor/markdown/linkPaste";
import { sanitizeHtml } from "../../src/editor/markdown/sanitizer";
import {
  classifyUrlForEmbed,
  parseHtmlLinkPreview,
} from "../../src/shared/linkPreviewUtils";
import type { LinkPreviewMetadata } from "../../src/shared/types";

function dispatchPasteEvent(target: Element, text: string): void {
  const event = new Event("paste", {
    bubbles: true,
    cancelable: true,
  }) as Event & {
    clipboardData?: { getData: (type: string) => string };
  };
  event.clipboardData = {
    getData: (type: string) => (type === "text/plain" ? text : ""),
  };
  target.dispatchEvent(event);
}

describe("Notion-style URL Paste & Link Previews", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("extracts standalone http(s) URLs and rejects multi-word or unsafe schemes", () => {
    expect(
      extractPastedStandaloneUrl(
        "  https://www.youtube.com/embed/mcPn9H9CmjM?si=a21LtgADSgueP2Zg  ",
      ),
    ).toBe("https://www.youtube.com/embed/mcPn9H9CmjM?si=a21LtgADSgueP2Zg");
    expect(
      extractPastedStandaloneUrl("https://pandao.github.io/editor.md"),
    ).toBe("https://pandao.github.io/editor.md");
    expect(
      extractPastedStandaloneUrl("Check https://example.com out"),
    ).toBeNull();
    expect(
      extractPastedStandaloneUrl("https://a.com\nhttps://b.com"),
    ).toBeNull();
    expect(extractPastedStandaloneUrl("javascript:alert(1)")).toBeNull();
    expect(extractPastedStandaloneUrl("file:///etc/passwd")).toBeNull();
  });

  it("classifies YouTube, Bilibili, Vimeo, Loom, and generic web URLs accurately", () => {
    const ytWatch = classifyUrlForEmbed(
      "https://www.youtube.com/watch?v=mcPn9H9CmjM&t=1m30s",
    );
    expect(ytWatch.embedKind).toBe("video");
    expect(ytWatch.embedUrl).toBe(
      "https://www.youtube.com/embed/mcPn9H9CmjM?start=90",
    );
    expect(ytWatch.metadataFetchUrl).toBe(
      "https://www.youtube.com/watch?v=mcPn9H9CmjM",
    );
    expect(ytWatch.fallbackImage).toBe(
      "https://i.ytimg.com/vi/mcPn9H9CmjM/hqdefault.jpg",
    );

    const ytEmbed = classifyUrlForEmbed(
      "https://www.youtube.com/embed/mcPn9H9CmjM?si=a21LtgADSgueP2Zg",
    );
    expect(ytEmbed.embedKind).toBe("video");
    expect(ytEmbed.embedUrl).toBe(
      "https://www.youtube.com/embed/mcPn9H9CmjM?si=a21LtgADSgueP2Zg",
    );
    expect(ytEmbed.metadataFetchUrl).toBe(
      "https://www.youtube.com/watch?v=mcPn9H9CmjM",
    );

    const bili = classifyUrlForEmbed(
      "https://www.bilibili.com/video/BV1GJ411x7h7/",
    );
    expect(bili.embedKind).toBe("video");
    expect(bili.embedUrl).toContain(
      "player.bilibili.com/player.html?bvid=BV1GJ411x7h7",
    );

    const vimeo = classifyUrlForEmbed("https://vimeo.com/76979871");
    expect(vimeo.embedKind).toBe("video");
    expect(vimeo.embedUrl).toBe("https://player.vimeo.com/video/76979871");

    const web = classifyUrlForEmbed("https://pandao.github.io/editor.md");
    expect(web.embedKind).toBe("embed");
    expect(web.siteName).toBe("pandao.github.io");
  });

  it("parses OpenGraph, title, description, cover image, and favicon safely without executing HTML", () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>Fallback Title</title>
          <meta property="og:title" content="7天狂涨1.8万星！本周GitHub AI周榜前10 &amp; 开源动态" />
          <meta property="og:description" content="刷完这周的 GitHub AI 涨星榜，开源社区的风向真的变了！" />
          <meta property="og:image" content="/assets/cover.jpg" />
          <meta property="og:site_name" content="YouTube" />
          <link rel="icon" href="/favicon-32.png" />
        </head>
        <body><script>alert("xss")</script></body>
      </html>
    `;
    const parsed = parseHtmlLinkPreview(
      "https://www.youtube.com/embed/mcPn9H9CmjM?si=a21LtgADSgueP2Zg",
      html,
      "https://www.youtube.com/watch?v=mcPn9H9CmjM",
    );
    expect(parsed.title).toBe(
      "7天狂涨1.8万星！本周GitHub AI周榜前10 & 开源动态",
    );
    expect(parsed.description).toContain("GitHub AI 涨星榜");
    expect(parsed.image).toBe("https://www.youtube.com/assets/cover.jpg");
    expect(parsed.favicon).toBe("https://www.youtube.com/favicon-32.png");
    expect(parsed.siteName).toBe("YouTube");
    expect(parsed.embedKind).toBe("video");

    // Rejects javascript: meta image/icon URLs cleanly
    const evilHtml = `
      <head>
        <meta property="og:image" content="javascript:alert(1)" />
        <link rel="icon" href="javascript:alert(2)" />
      </head>
    `;
    const safe = parseHtmlLinkPreview("https://example.com/page", evilHtml);
    expect(safe.image).toBeUndefined();
    expect(safe.favicon).toBe("https://example.com/favicon.ico");
  });

  it("generates DOMPurify-safe & Turndown-preserving Mention, Bookmark, and Embed snippets", () => {
    const preview: LinkPreviewMetadata = {
      url: "https://www.youtube.com/embed/mcPn9H9CmjM?si=a21LtgADSgueP2Zg",
      title: '7天狂涨1.8万星! "AI" <Test>',
      description: "刷完这周的 GitHub AI 涨星榜",
      image: "https://i.ytimg.com/vi/mcPn9H9CmjM/hqdefault.jpg",
      favicon: "https://www.youtube.com/favicon.ico",
      siteName: "YouTube",
      embedUrl: "https://www.youtube.com/embed/mcPn9H9CmjM?si=a21LtgADSgueP2Zg",
      embedKind: "video",
    };

    const mentionSafe = sanitizeHtml(buildMentionSnippet(preview));
    expect(mentionSafe).toContain("prism-link-mention");
    expect(mentionSafe).toContain("7天狂涨1.8万星!");
    expect(mentionSafe).not.toContain("<Test>");
    expect(htmlToMarkdown(mentionSafe)).toContain("prism-link-mention");

    const bookmarkSafe = sanitizeHtml(buildBookmarkSnippet(preview));
    expect(bookmarkSafe).toContain("prism-bookmark");
    expect(bookmarkSafe).toContain("prism-bookmark-cover");
    expect(bookmarkSafe).toContain(
      "https://i.ytimg.com/vi/mcPn9H9CmjM/hqdefault.jpg",
    );
    expect(htmlToMarkdown(bookmarkSafe)).toContain("prism-bookmark");

    const embedSafe = sanitizeHtml(buildEmbedSnippet(preview));
    expect(embedSafe).toContain("<iframe");
    expect(embedSafe).toContain(
      "https://www.youtube.com/embed/mcPn9H9CmjM?si=a21LtgADSgueP2Zg",
    );
  });

  it("opens Notion 'Paste as' menu on direct URL paste, supports Bookmark/Embed/Mention/URL + async metadata upgrade", async () => {
    const mountEl = document.createElement("div");
    document.body.appendChild(mountEl);

    let resolvePreview!: (preview: LinkPreviewMetadata) => void;
    const previewFetcher = vi.fn(
      () =>
        new Promise<LinkPreviewMetadata>((resolve) => {
          resolvePreview = resolve;
        }),
    );

    const adapter = new CodeMirrorEditorAdapter();
    adapter.setLinkPreviewFetcher(previewFetcher);
    await adapter.mount(mountEl, { mode: "live", theme: "dark" });

    const cmContent = mountEl.querySelector(".cm-content")!;
    const ytUrl =
      "https://www.youtube.com/embed/mcPn9H9CmjM?si=a21LtgADSgueP2Zg";

    // 1. Direct URL paste inserts URL, renders it as bare link, and opens "Paste as" popover
    dispatchPasteEvent(cmContent, ytUrl);

    expect(adapter.getMarkdown()).toBe(ytUrl);
    expect(mountEl.querySelector(".cm-md-bare-url")?.textContent).toBe(ytUrl);

    const menu = document.querySelector<HTMLElement>(".prism-paste-menu");
    expect(menu).not.toBeNull();
    expect(menu?.querySelector(".prism-paste-menu-header")?.textContent).toBe(
      "Paste as",
    );
    const items = Array.from(
      menu!.querySelectorAll<HTMLButtonElement>(".prism-paste-menu-item"),
    ).map((b) => b.textContent);
    expect(items).toEqual(["Mention", "Embed video", "Bookmark", "URL"]);
    expect(previewFetcher).toHaveBeenCalledWith(ytUrl);

    // 2. Clicking "Bookmark" converts to rendered Bookmark card immediately and upgrades on metadata resolve
    const bookmarkBtn = menu!.querySelector<HTMLButtonElement>(
      '[data-action="bookmark"]',
    )!;
    bookmarkBtn.click();

    expect(document.querySelector(".prism-paste-menu")).toBeNull();
    expect(
      mountEl.querySelector(".prism-live-html .prism-bookmark"),
    ).not.toBeNull();
    expect(mountEl.querySelector(".cm-md-codeblock-line")).toBeNull();

    // Resolve async metadata -> card updates live with full title & description
    resolvePreview({
      url: ytUrl,
      title: "7天狂涨1.8万星！本周GitHub AI周榜前10",
      description: "刷完这周的 GitHub AI 涨星榜，开源社区的风向真的变了！",
      image: "https://i.ytimg.com/vi/mcPn9H9CmjM/hqdefault.jpg",
      favicon: "https://www.youtube.com/favicon.ico",
      siteName: "YouTube",
      embedUrl: ytUrl,
      embedKind: "video",
    });
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve();
    }

    expect(mountEl.querySelector(".prism-bookmark-title")?.textContent).toBe(
      "7天狂涨1.8万星！本周GitHub AI周榜前10",
    );
    expect(
      mountEl.querySelector(".prism-bookmark-desc")?.textContent,
    ).toContain("开源社区的风向真的变了");

    // 3. Keyboard ArrowDown -> Enter selects "Embed video" on a watch URL and normalizes to /embed/
    adapter.resetDocument("");
    const watchUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    dispatchPasteEvent(mountEl.querySelector(".cm-content")!, watchUrl);
    expect(document.querySelector(".prism-paste-menu")).not.toBeNull();

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(document.querySelector(".prism-paste-menu")).toBeNull();
    expect(adapter.getMarkdown()).toContain(
      'src="https://www.youtube.com/embed/dQw4w9WgXcQ"',
    );
    expect(mountEl.querySelector(".prism-html-embed-card")).not.toBeNull();

    // 4. Generic website shows "Embed" (not "Embed video"), and Escape keeps plain URL
    adapter.resetDocument("");
    dispatchPasteEvent(
      mountEl.querySelector(".cm-content")!,
      "https://pandao.github.io/editor.md",
    );
    const webLabels = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".prism-paste-menu-item"),
    ).map((b) => b.textContent);
    expect(webLabels).toEqual(["Mention", "Embed", "Bookmark", "URL"]);

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(document.querySelector(".prism-paste-menu")).toBeNull();
    expect(adapter.getMarkdown()).toBe("https://pandao.github.io/editor.md");

    // 5. Clicking "Mention" renders inline Notion mention pill
    adapter.resetDocument("");
    dispatchPasteEvent(
      mountEl.querySelector(".cm-content")!,
      "https://pandao.github.io/editor.md",
    );
    document
      .querySelector<HTMLButtonElement>(
        '.prism-paste-menu-item[data-action="mention"]',
      )
      ?.click();
    expect(mountEl.querySelector(".prism-link-mention")).not.toBeNull();

    // 6. Pasting inside a fenced code block does NOT trigger the "Paste as" popover
    adapter.resetDocument("```js\n\n```");
    const codePos = 6; // empty line inside code fence
    const cmView = (
      adapter as unknown as {
        view?: { dispatch: (spec: unknown) => void };
      }
    ).view;
    cmView?.dispatch({ selection: { anchor: codePos } });
    dispatchPasteEvent(
      mountEl.querySelector(".cm-content")!,
      "https://example.com",
    );
    expect(document.querySelector(".prism-paste-menu")).toBeNull();

    adapter.destroy();
    mountEl.remove();
  });
});
