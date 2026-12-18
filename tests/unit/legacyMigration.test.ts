import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { htmlToMarkdown } from "../../src/editor/markdown/htmlToMarkdown";
import { decodeNoteHtml } from "../../src/editor/markdown/notePayload";
import { renderMarkdownToSafeHtml } from "../../src/editor/markdown/sanitizer";
import {
  IPC_CHANNEL,
  type HostToIframeMessage,
  type IframeToHostMessage,
} from "../../src/shared/ipc";
import type { PluginSettings } from "../../src/shared/types";

const DEFAULT_SETTINGS: PluginSettings = {
  defaultViewMode: "live",
  openStandaloneOnDoubleClick: false,
  defaultNewNoteTemplateId: "builtin-paper-reading",
  syncTemplatesViaZotero: false,
  preserveHighlightColor: true,
  annotationTemplate: "> {{quote}} [({{citation}}, p. {{page}})]({{pdfLink}})",
  editorMaxWidth: 800,
  editorFontSize: 14,
  focusModeDefault: false,
  typewriterModeDefault: false,
};

function encodeAttr(obj: unknown): string {
  return encodeURIComponent(JSON.stringify(obj));
}

function setupLegacyEditorDom(): void {
  document.body.innerHTML = `
    <div id="prism-notes-app">
      <header class="prism-toolbar">
        <div class="prism-mode-switcher">
          <button type="button" class="prism-mode-btn" data-mode="live" aria-pressed="true">Live</button>
          <button type="button" class="prism-mode-btn" data-mode="split" aria-pressed="false">Split</button>
          <button type="button" class="prism-mode-btn" data-mode="source" aria-pressed="false">Source</button>
        </div>
        <span id="prism-word-stats">0 words</span>
        <span id="prism-save-status" data-state="ready">
          <span class="prism-status-label">Ready</span>
        </span>
        <button id="prism-native-btn" type="button">Native</button>
      </header>
      <div id="prism-legacy-banner" class="prism-legacy-banner" hidden>
        <span class="prism-legacy-text">Legacy Zotero HTML</span>
        <button id="prism-legacy-native-btn" type="button">Open in Native Zotero Editor</button>
        <button id="prism-legacy-dismiss-btn" type="button">Dismiss</button>
      </div>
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
      <div id="prism-editor-mount"></div>
    </div>
  `;
}

describe("REQ-06 AC1: Legacy Zotero HTML to Markdown conversion", () => {
  it("converts headings, nested lists, blockquotes, tables, citations, and PDF annotations cleanly", () => {
    const pdfAnnot = encodeAttr({
      attachmentURI: "http://zotero.org/users/12345/items/PDFKEY01",
      annotationKey: "ANNKEY01",
      color: "#ffd400",
      pageLabel: "4",
      position: { pageIndex: 3, rects: [[10, 20, 100, 30]] },
    });
    const pdfCite = encodeAttr({
      citationItems: [
        {
          uris: ["http://zotero.org/users/12345/items/PAPER001"],
          locator: "4",
        },
      ],
    });
    const standaloneCite = encodeAttr({
      citationItems: [
        {
          uris: ["http://zotero.org/groups/9921/items/GRPPAP02"],
        },
      ],
    });

    const legacyHtml = `
      <div data-schema-version="9">
        <h1>Literature Review</h1>
        <h2>Key Findings</h2>
        <ul>
          <li>First finding
            <ul>
              <li>Nested detail</li>
            </ul>
          </li>
          <li>Second finding</li>
        </ul>
        <blockquote><p>Important background premise.</p></blockquote>
        <table>
          <thead><tr><th>Model</th><th>Accuracy</th></tr></thead>
          <tbody><tr><td>Baseline</td><td>89.2%</td></tr></tbody>
        </table>
        <p>
          <span class="highlight" data-annotation="${pdfAnnot}">“Attention scales smoothly with context.”</span>
          <span class="citation" data-citation="${pdfCite}"><span>(Vaswani et al., 2017, p. 4)</span></span>
        </p>
        <p>
          See also <span class="citation" data-citation="${standaloneCite}"><span>(Smith &amp; Lee, 2024)</span></span> for follow-up.
        </p>
      </div>
    `;

    const decoded = decodeNoteHtml(legacyHtml);
    expect(decoded.status).toBe("legacy");
    expect(decoded.isMarkdownNote).toBe(false);

    const md = decoded.markdown;
    expect(md).toContain("# Literature Review");
    expect(md).toContain("## Key Findings");
    expect(md).toContain("- First finding");
    expect(md).toContain("Nested detail");
    expect(md).toContain("> Important background premise.");
    expect(md).toContain("| Model | Accuracy |");
    expect(md).toContain("| Baseline | 89.2% |");

    // Paired PDF highlight + citation -> single clean zotero://open-pdf link with annotation key
    expect(md).toContain("“Attention scales smoothly with context.”");
    expect(md).toContain(
      "[(Vaswani et al., 2017, p. 4)](zotero://open-pdf/library/items/PDFKEY01?page=4&annotation=ANNKEY01)",
    );
    // Must not duplicate the PDF link
    expect(
      md.match(/zotero:\/\/open-pdf\/library\/items\/PDFKEY01/g)?.length,
    ).toBe(1);

    // Standalone group citation -> zotero://select/groups/9921/items/GRPPAP02
    expect(md).toContain(
      "[(Smith & Lee, 2024)](zotero://select/groups/9921/items/GRPPAP02)",
    );
  });

  it("converts standalone PDF annotations (group & personal), native math, merged HTML tables, and color highlights", () => {
    const groupAnnot = encodeAttr({
      attachmentURI: "http://zotero.org/groups/5544/items/GRPPDF09",
      annotationKey: "GRPANN09",
      color: "#5fb236",
      pageLabel: "12",
      position: { pageIndex: 11 },
    });

    const legacyHtml = `
      <div data-schema-version="9">
        <p><span class="underline" data-annotation="${groupAnnot}">“Underlined group theorem.”</span></p>
        <p>Inline formula: <span class="math">$E = mc^2$</span> and <span style="background-color: #ffd400">highlighted note</span>.</p>
        <pre class="math">$$\\sum_{i=1}^{n} x_i = S$$</pre>
        <table>
          <tr><th colspan="2">Merged Header</th></tr>
          <tr><td>Left</td><td>Right</td></tr>
        </table>
      </div>
    `;

    const md = htmlToMarkdown(legacyHtml);
    expect(md).toContain(
      "“Underlined group theorem.” [(p. 12)](zotero://open-pdf/groups/5544/items/GRPPDF09?page=12&annotation=GRPANN09)",
    );
    expect(md).toContain("$E = mc^2$");
    expect(md).toContain("<mark>highlighted note</mark>");
    expect(md).toContain("$$\n\\sum_{i=1}^{n} x_i = S\n$$");
    // Merged table with colspan > 1 stays intact as clean HTML table
    expect(md).toContain('colspan="2"');
    expect(md).toContain("Merged Header");
  });

  it("converts Zotero embedded note images and preserves data-attachment-key through rendering & sanitization", () => {
    const areaAnnot = encodeAttr({
      attachmentURI: "http://zotero.org/users/12345/items/PDFIMG02",
      annotationKey: "AREA0002",
      pageLabel: "7",
      position: { pageIndex: 6 },
    });

    const legacyHtml = `
      <div data-schema-version="9">
        <p><img data-attachment-key="IMG12345" alt="Figure 2" data-annotation="${areaAnnot}" /></p>
      </div>
    `;

    const md = htmlToMarkdown(legacyHtml);
    expect(md).toContain("![Figure 2](zotero://note-image/IMG12345)");
    expect(md).toContain(
      "[(Figure, p. 7)](zotero://open-pdf/library/items/PDFIMG02?page=7&annotation=AREA0002)",
    );

    // Crucial Zotero sync safety: rendered dual-representation HTML must retain
    // Zotero's native `data-attachment-key` schema without a custom `zotero://` src
    const safeHtml = renderMarkdownToSafeHtml(md);
    const parsed = new DOMParser().parseFromString(safeHtml, "text/html");
    const img = parsed.querySelector("img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("data-attachment-key")).toBe("IMG12345");
    expect(img?.getAttribute("src")).toBeNull();

    const anchor = parsed.querySelector("a");
    expect(anchor?.getAttribute("href")).toBe(
      "zotero://open-pdf/library/items/PDFIMG02?page=7&annotation=AREA0002",
    );
  });

  it("handles pre-v4 annotation.uri, EPUB/snapshot selectors, multi-item citations, legacy strikethrough, and gapless citations", () => {
    const legacyV3Annot = encodeAttr({
      uri: "http://zotero.org/users/12345/items/OLDV3PDF",
      annotationKey: "OLDANN01",
      position: { pageIndex: 4 },
    });
    const legacyCite = encodeAttr({
      citationItems: [
        { uris: ["http://zotero.org/users/12345/items/OLDITEM1"] },
      ],
    });
    const epubAnnot = encodeAttr({
      attachmentURI: "http://zotero.org/users/12345/items/EPUBKEY1",
      annotationKey: "EPUBANN1",
      position: {
        type: "FragmentSelector",
        value: "/6/14!/4/2/1:0",
      },
    });
    const snapshotAnnot = encodeAttr({
      attachmentURI: "http://zotero.org/users/12345/items/SNAPKEY1",
      annotationKey: "SNAPANN1",
      position: {
        type: "CssSelector",
        value: "article > p:nth-of-type(2)",
      },
    });
    const multiCite = encodeAttr({
      citationItems: [
        { uris: ["http://zotero.org/users/12345/items/PAPERAAA"] },
        { uris: ["http://zotero.org/groups/777/items/PAPERBBB"] },
      ],
    });

    const html = `
      <div data-schema-version="9">
        <p><span class="highlight" data-annotation="${legacyV3Annot}">“Legacy quote”</span><span class="citation" data-citation="${legacyCite}">(Alpha, 2019, p. 5)</span></p>
        <p><span class="highlight" data-annotation="${epubAnnot}">“EPUB passage”</span></p>
        <p><span class="highlight" data-annotation="${snapshotAnnot}">“Web quote”</span></p>
        <p>Prior studies <span class="citation" data-citation="${multiCite}">(<span class="citation-item">Jang et al., 2005</span>; <span class="citation-item">Kongsgaard et al., 2009</span>)</span> confirm this.</p>
        <p><span style="text-decoration: line-through">Obsolete method</span> replaced.</p>
      </div>
    `;

    const md = htmlToMarkdown(html);
    expect(md).toContain(
      "“Legacy quote” [(Alpha, 2019, p. 5)](zotero://open-pdf/library/items/OLDV3PDF?page=5&annotation=OLDANN01)",
    );
    expect(md).toContain(
      "“EPUB passage” [(epub)](zotero://open-pdf/library/items/EPUBKEY1?cfi=%2F6%2F14%21%2F4%2F2%2F1%3A0&annotation=EPUBANN1)",
    );
    expect(md).toContain(
      "“Web quote” [(snapshot)](zotero://open-pdf/library/items/SNAPKEY1?sel=article+%3E+p%3Anth-of-type%282%29&annotation=SNAPANN1)",
    );
    expect(md).toContain(
      "([Jang et al., 2005](zotero://select/library/items/PAPERAAA); [Kongsgaard et al., 2009](zotero://select/groups/777/items/PAPERBBB))",
    );
    expect(md).toContain("~~Obsolete method~~ replaced.");
  });
});

describe("REQ-06 AC2 & AC3: Zero-mutation viewing, image hydration, deep links, and Native fallback", () => {
  const postedMessages: IframeToHostMessage[] = [];
  let postMessageSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    postedMessages.length = 0;
    setupLegacyEditorDom();

    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockReturnValue({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });

    postMessageSpy = vi
      .spyOn(window, "postMessage")
      .mockImplementation((data: unknown) => {
        if (
          typeof data === "object" &&
          data !== null &&
          (data as { channel?: string }).channel === IPC_CHANNEL
        ) {
          postedMessages.push(data as IframeToHostMessage);
        }
      });
  });

  afterEach(() => {
    postMessageSpy.mockRestore();
    vi.useRealTimers();
    vi.resetModules();
  });

  it("converts legacy HTML in memory without mutating DB until first edit, hydrates images, and opens deep links", async () => {
    await import("../../src/editor/main");
    await vi.advanceTimersByTimeAsync(10);

    const pdfAnnot = encodeAttr({
      attachmentURI: "http://zotero.org/users/12345/items/PDFKEY99",
      annotationKey: "ANNKEY99",
      pageLabel: "3",
      position: { pageIndex: 2 },
    });
    const citeAttr = encodeAttr({
      citationItems: [
        { uris: ["http://zotero.org/users/12345/items/ITEM9999"] },
      ],
    });
    const legacyHtml = `
      <div data-schema-version="9">
        <h1>Legacy Paper Notes</h1>
        <p><span class="highlight" data-annotation="${pdfAnnot}">“Original highlight”</span></p>
        <p>Ref: <span class="citation" data-citation="${citeAttr}"><span>(Doe, 2023)</span></span></p>
        <p><img data-attachment-key="IMG99887" alt="Diagram" /></p>
      </div>
    `;

    postedMessages.length = 0;
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          channel: IPC_CHANNEL,
          instanceId: "default",
          type: "NOTE_LOAD",
          payload: {
            noteId: 707,
            html: legacyHtml,
            readOnly: false,
            theme: "light",
            settings: DEFAULT_SETTINGS,
          },
        } satisfies HostToIframeMessage,
        source: null,
      }),
    );

    // 1. Legacy notice banner & status pill are shown; conflict banner stays hidden
    const legacyBanner = document.getElementById("prism-legacy-banner")!;
    const conflictBanner = document.getElementById("prism-conflict-banner")!;
    const statusPill = document.getElementById("prism-save-status")!;
    const statusLabel = statusPill.querySelector(".prism-status-label")!;
    expect(legacyBanner.hidden).toBe(false);
    expect(conflictBanner.hidden).toBe(true);
    expect(statusPill.dataset.state).toBe("legacy");
    expect(statusLabel.textContent).toBe("Legacy HTML");

    // 2. Embedded Zotero image triggers RESOLVE_NOTE_IMAGE and hydrates on NOTE_IMAGE_RESOLVED
    const imgReq = postedMessages.find(
      (m): m is Extract<IframeToHostMessage, { type: "RESOLVE_NOTE_IMAGE" }> =>
        m.type === "RESOLVE_NOTE_IMAGE",
    );
    expect(imgReq).toBeDefined();
    expect(imgReq?.payload.attachmentKey).toBe("IMG99887");

    const fakeDataUrl =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAEElEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==";
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          channel: IPC_CHANNEL,
          instanceId: "default",
          type: "NOTE_IMAGE_RESOLVED",
          payload: {
            requestId: imgReq!.payload.requestId,
            attachmentKey: "IMG99887",
            dataUrl: fakeDataUrl,
          },
        } satisfies HostToIframeMessage,
        source: null,
      }),
    );
    await vi.advanceTimersByTimeAsync(10);

    const renderedImg = document.querySelector<HTMLImageElement>(
      'img[data-attachment-key="IMG99887"]',
    );
    expect(renderedImg).not.toBeNull();
    expect(renderedImg?.src).toBe(fakeDataUrl);

    // 3. Clicking rendered zotero://open-pdf emits OPEN_PDF_ANNOTATION and zotero://select emits OPEN_ZOTERO_URI
    const zoteroLinks = Array.from(
      document.querySelectorAll<HTMLElement>(".cm-md-link[data-href]"),
    );
    const pdfLinkEl = zoteroLinks.find((el) =>
      el.dataset.href?.startsWith("zotero://open-pdf/"),
    );
    const selectLinkEl = zoteroLinks.find((el) =>
      el.dataset.href?.startsWith("zotero://select/"),
    );
    expect(pdfLinkEl).toBeDefined();
    expect(selectLinkEl).toBeDefined();

    pdfLinkEl!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    selectLinkEl!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const deepLinkMsgs = postedMessages.filter(
      (
        m,
      ): m is Extract<
        IframeToHostMessage,
        { type: "OPEN_PDF_ANNOTATION" | "OPEN_ZOTERO_URI" }
      > => m.type === "OPEN_PDF_ANNOTATION" || m.type === "OPEN_ZOTERO_URI",
    );
    expect(deepLinkMsgs.map((m) => m.type)).toEqual([
      "OPEN_PDF_ANNOTATION",
      "OPEN_ZOTERO_URI",
    ]);
    expect(deepLinkMsgs.map((m) => m.payload.uri)).toEqual([
      "zotero://open-pdf/library/items/PDFKEY99?page=3&annotation=ANNKEY99",
      "zotero://select/library/items/ITEM9999",
    ]);

    // 4. REQ-06 AC2: Zero mutations from viewing, mode switching, NOTE_FLUSH, sync snapshot, or Native toggle
    document
      .querySelector<HTMLButtonElement>('.prism-mode-btn[data-mode="split"]')!
      .click();
    document
      .querySelector<HTMLButtonElement>('.prism-mode-btn[data-mode="live"]')!
      .click();

    await vi.advanceTimersByTimeAsync(5000);

    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          channel: IPC_CHANNEL,
          instanceId: "default",
          type: "NOTE_FLUSH",
          payload: {},
        } satisfies HostToIframeMessage,
        source: null,
      }),
    );
    const syncGetter = (
      window as unknown as {
        __prismGetSyncSnapshot?: (consumeDirty?: boolean) => string | null;
      }
    ).__prismGetSyncSnapshot;
    expect(syncGetter?.(true)).toBeNull();

    // Clicking "Open in Native Zotero Editor" on an untouched legacy note must NOT emit NOTE_SAVE
    document.getElementById("prism-legacy-native-btn")!.click();
    expect(
      postedMessages.some((m) => m.type === "SWITCH_TO_NATIVE_EDITOR"),
    ).toBe(true);
    expect(postedMessages.some((m) => m.type === "NOTE_SAVE")).toBe(false);
    expect(postedMessages.some((m) => m.type === "NOTE_DRAFT")).toBe(false);

    // 5. First actual edit hides legacy banner and persists dual-representation HTML with data-attachment-key
    postedMessages.length = 0;
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          channel: IPC_CHANNEL,
          instanceId: "default",
          type: "TEMPLATE_INSERT",
          payload: { renderedMarkdown: "\nAdded reflection.\n" },
        } satisfies HostToIframeMessage,
        source: null,
      }),
    );

    expect(legacyBanner.hidden).toBe(true);
    expect(statusPill.dataset.state).toBe("unsaved");

    await vi.advanceTimersByTimeAsync(1600);
    const saveMsg = postedMessages.find(
      (m): m is Extract<IframeToHostMessage, { type: "NOTE_SAVE" }> =>
        m.type === "NOTE_SAVE",
    );
    expect(saveMsg).toBeDefined();
    expect(saveMsg?.payload.noteId).toBe(707);
    expect(saveMsg?.payload.html).toContain('class="zotero-mdnote-root"');
    expect(saveMsg?.payload.html).toContain('data-attachment-key="IMG99887"');
    expect(saveMsg?.payload.html).toContain("Added reflection.");
  });

  it("does not display the legacy banner for brand-new empty Zotero notes", async () => {
    await import("../../src/editor/main");
    await vi.advanceTimersByTimeAsync(10);

    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          channel: IPC_CHANNEL,
          instanceId: "default",
          type: "NOTE_LOAD",
          payload: {
            noteId: 808,
            html: '<div data-schema-version="9"><p></p></div>',
            readOnly: false,
            theme: "dark",
            settings: DEFAULT_SETTINGS,
          },
        } satisfies HostToIframeMessage,
        source: null,
      }),
    );

    expect(document.getElementById("prism-legacy-banner")!.hidden).toBe(true);
    expect(document.getElementById("prism-save-status")!.dataset.state).toBe(
      "saved",
    );
  });
});
