import { Text } from "@codemirror/state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeViewportRectsOnPage,
  jumpToPdfAnnotation,
  triggerPdfAnnotationBlink,
} from "../../src/chrome/pdfAnnotationJump";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import { parseMarkdownBlocks } from "../../src/editor/markdown/blocks";
import {
  decodeNoteHtml,
  encodeNoteHtml,
} from "../../src/editor/markdown/notePayload";
import { renderMarkdownRawHtml } from "../../src/editor/markdown/renderer";
import { sanitizeHtml } from "../../src/editor/markdown/sanitizer";
import { renderSplitPreview } from "../../src/editor/splitPreview";
import { findActiveFocusRange } from "../../src/editor/writingModes";
import {
  formatSinglePdfAnnotationMarkdown,
  parseStandalonePdfCaptionLine,
} from "../../src/shared/pdfAnnotations";

const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

describe("REQ-22: Image / Area Annotation Snapshot Embedding with Clickable Backlink", () => {
  describe("Markdown formatting, caption parsing, and Zotero-sync-compatible HTML (AC1 & AC2)", () => {
    it("formats area snapshots with image + directly beneath clickable PDF caption + optional comment", () => {
      const mdWithComment = formatSinglePdfAnnotationMarkdown({
        type: "image",
        libraryType: "library",
        attachmentKey: "ATT00001",
        annotationKey: "AREA0001",
        pageIndex: 5,
        pageLabel: "6",
        imageSrc: "zotero://note-image/IMGKEY88",
        citationLabel: "Smith et al., 2025",
        comment: "Ablation comparing latency vs accuracy.",
      });

      expect(mdWithComment).toBe(
        [
          "![Figure — Smith et al., 2025, p. 6](zotero://note-image/IMGKEY88)",
          "[Figure — Smith et al., 2025, p. 6](zotero://open-pdf/library/items/ATT00001?page=6&annotation=AREA0001)",
          "",
          "> Ablation comparing latency vs accuracy.",
        ].join("\n"),
      );

      const mdGroupNoComment = formatSinglePdfAnnotationMarkdown({
        type: "image",
        libraryType: "group",
        groupId: 778899,
        attachmentKey: "GRPATT01",
        annotationKey: "GRPIMG02",
        pageIndex: 1,
        pageLabel: "2",
        imageSrc: "zotero://note-image/GRPIMG99",
        citationLabel: "Doe & Roe, 2024",
      });

      expect(mdGroupNoComment).toBe(
        [
          "![Figure — Doe & Roe, 2024, p. 2](zotero://note-image/GRPIMG99)",
          "[Figure — Doe & Roe, 2024, p. 2](zotero://open-pdf/groups/778899/items/GRPATT01?page=2&annotation=GRPIMG02)",
        ].join("\n"),
      );
    });

    it("parses standalone PDF figure caption lines (plain, emphasized, escaped brackets) and ignores non-PDF lines", () => {
      expect(
        parseStandalonePdfCaptionLine(
          "[Figure — Smith et al., 2025, p. 6](zotero://open-pdf/library/items/ATT00001?page=6&annotation=AREA0001)",
        ),
      ).toEqual({
        label: "Figure — Smith et al., 2025, p. 6",
        href: "zotero://open-pdf/library/items/ATT00001?page=6&annotation=AREA0001",
        pageLabel: "6",
        annotationKey: "AREA0001",
      });

      expect(
        parseStandalonePdfCaptionLine(
          "*[Figure — \\[Ref 1\\], p. 3](zotero://open-pdf/groups/42/items/GRP001?page=3&annotation=ANN003)*",
        ),
      ).toEqual({
        label: "Figure — [Ref 1], p. 3",
        href: "zotero://open-pdf/groups/42/items/GRP001?page=3&annotation=ANN003",
        pageLabel: "3",
        annotationKey: "ANN003",
      });

      expect(
        parseStandalonePdfCaptionLine("[Web link](https://example.com)"),
      ).toBeNull();
      expect(
        parseStandalonePdfCaptionLine(
          "Extra text [Figure](zotero://open-pdf/library/items/ATT00001?page=2)",
        ),
      ).toBeNull();
    });

    it("emits Zotero-sync-compatible data-attachment-key HTML with stacked figure caption and lossless round-trip", () => {
      const md = [
        "![Figure — Smith et al., 2025, p. 6](zotero://note-image/IMGKEY88)",
        "[Figure — Smith et al., 2025, p. 6](zotero://open-pdf/library/items/ATT00001?page=6&annotation=AREA0001)",
      ].join("\n");

      const safeHtml = sanitizeHtml(renderMarkdownRawHtml(md));
      const parsedDoc = new DOMParser().parseFromString(safeHtml, "text/html");
      const figP = parsedDoc.querySelector("p.prism-figure-block");
      expect(figP).not.toBeNull();

      const img = figP?.querySelector("img");
      expect(img?.getAttribute("data-attachment-key")).toBe("IMGKEY88");
      expect(img?.hasAttribute("src")).toBe(false);
      expect(img?.getAttribute("alt")).toBe(
        "Figure — Smith et al., 2025, p. 6",
      );

      expect(figP?.querySelector("br")).not.toBeNull();

      const captionLink = figP?.querySelector("a.prism-figure-caption-link");
      expect(captionLink?.getAttribute("href")).toBe(
        "zotero://open-pdf/library/items/ATT00001?page=6&annotation=AREA0001",
      );
      expect(captionLink?.textContent).toBe(
        "Figure — Smith et al., 2025, p. 6",
      );

      const encoded = encodeNoteHtml(md, safeHtml);
      const decoded = decodeNoteHtml(encoded.html);
      expect(decoded.status).toBe("clean");
      expect(decoded.markdown).toBe(md);
    });

    it("groups figure snapshot and its clickable PDF caption into one atomic Figure block", () => {
      const doc = Text.of([
        "Intro paragraph",
        "![Figure — Smith et al., 2025, p. 6](zotero://note-image/IMGKEY88)",
        "[Figure — Smith et al., 2025, p. 6](zotero://open-pdf/library/items/ATT00001?page=6&annotation=AREA0001)",
        "",
        "![Plain diagram](zotero://note-image/PLAIN01)",
        "Next paragraph",
      ]);

      const blocks = parseMarkdownBlocks(doc);
      expect(blocks).toHaveLength(4);
      expect(blocks[1]).toMatchObject({
        kind: "image",
        typeLabel: "Figure",
        startLine: 2,
        endLine: 3,
      });
      expect(blocks[2]).toMatchObject({
        kind: "image",
        typeLabel: "Image",
        startLine: 5,
        endLine: 5,
      });

      // Typora Focus Mode illuminates BOTH the figure image and its clickable PDF caption together
      const captionLineStart = doc.line(3).from + 4;
      expect(
        findActiveFocusRange(doc, captionLineStart, captionLineStart),
      ).toMatchObject({
        startLine: 2,
        endLine: 3,
      });
    });
  });

  describe("Live Render & Split Preview figure display and clickable backlinks (AC2)", () => {
    let mount: HTMLDivElement;

    beforeEach(() => {
      document.body.innerHTML = "";
      mount = document.createElement("div");
      document.body.appendChild(mount);
    });

    afterEach(() => {
      document.body.innerHTML = "";
    });

    it("renders figure snapshot cleanly in Live Mode without duplicate caption and routes PDF badge, caption link, and Zoom independently", async () => {
      const deepLinks: string[] = [];
      const resolveNoteImage = vi.fn(async (key: string) =>
        key === "IMGKEY88" ? TINY_PNG_DATA_URL : null,
      );

      const md = [
        "![Figure — Smith et al., 2025, p. 6](zotero://note-image/IMGKEY88)",
        "[Figure — Smith et al., 2025, p. 6](zotero://open-pdf/library/items/ATT00001?page=6&annotation=AREA0001)",
      ].join("\n");

      const editor = new CodeMirrorEditorAdapter();
      await editor.mount(mount, { mode: "live", theme: "light" });
      editor.setNoteImageResolver(resolveNoteImage);
      editor.onDeepLinkClick((uri) => deepLinks.push(uri));
      editor.setMarkdown(md);

      // Flush async resolveNoteImage promise
      await Promise.resolve();
      await Promise.resolve();

      expect(resolveNoteImage).toHaveBeenCalledWith("IMGKEY88");

      const figWrap = mount.querySelector<HTMLElement>(
        ".prism-live-image.prism-live-image-figure",
      );
      expect(figWrap).not.toBeNull();
      // No redundant non-clickable grey caption beneath the image
      expect(figWrap?.querySelector(".prism-live-image-caption")).toBeNull();

      const img = figWrap?.querySelector<HTMLImageElement>("img");
      expect(img?.getAttribute("data-attachment-key")).toBe("IMGKEY88");
      expect(img?.src).toBe(TINY_PNG_DATA_URL);

      // Caption line below carries semantic class + clickable PDF link
      const captionLine = mount.querySelector<HTMLElement>(
        ".cm-line.cm-md-figure-caption",
      );
      expect(captionLine).not.toBeNull();
      const captionLink =
        captionLine?.querySelector<HTMLElement>(".cm-md-pdf-link");
      expect(captionLink?.getAttribute("data-href")).toBe(
        "zotero://open-pdf/library/items/ATT00001?page=6&annotation=AREA0001",
      );

      // Hover PDF pill button jumps to PDF without opening Lightbox
      const pdfBtn = figWrap?.querySelector<HTMLButtonElement>(
        ".prism-image-pdf-btn",
      );
      expect(pdfBtn?.textContent).toContain("PDF p. 6");
      pdfBtn?.click();
      expect(deepLinks).toEqual([
        "zotero://open-pdf/library/items/ATT00001?page=6&annotation=AREA0001",
      ]);
      expect(document.querySelector(".prism-lightbox-overlay")).toBeNull();

      // Clicking the caption PDF link also triggers deep-link jump
      captionLink?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
      );
      expect(deepLinks).toHaveLength(2);

      // Clicking Zoom button opens Lightbox without triggering PDF jump
      const zoomBtn = figWrap?.querySelector<HTMLButtonElement>(
        ".prism-image-zoom-btn",
      );
      expect(zoomBtn?.hidden).toBe(false);
      zoomBtn?.click();
      const lightboxImg = document.querySelector<HTMLImageElement>(
        ".prism-lightbox-overlay img",
      );
      expect(lightboxImg?.src).toBe(TINY_PNG_DATA_URL);
      expect(deepLinks).toHaveLength(2);

      editor.destroy();
    });

    it("renders clickable figure caption beneath hydrated snapshot image in Split Preview", async () => {
      const deepLinks: string[] = [];
      const scrollContainer = document.createElement("div");
      const previewBody = document.createElement("div");
      scrollContainer.appendChild(previewBody);
      mount.appendChild(scrollContainer);

      const md = [
        "![Figure — Smith et al., 2025, p. 6](zotero://note-image/IMGKEY88)",
        "[Figure — Smith et al., 2025, p. 6](zotero://open-pdf/library/items/ATT00001?page=6&annotation=AREA0001)",
      ].join("\n");

      renderSplitPreview(scrollContainer, previewBody, md, {
        readOnly: false,
        onToggleTask: () => {},
        onCopyCode: async () => true,
        onDeepLinkClick: (uri) => deepLinks.push(uri),
        onExternalLinkClick: () => {},
        resolveNoteImage: async (key) =>
          key === "IMGKEY88" ? TINY_PNG_DATA_URL : null,
      });

      await Promise.resolve();
      await Promise.resolve();

      const figP = previewBody.querySelector("p.prism-figure-block");
      expect(figP).not.toBeNull();
      const img = figP?.querySelector<HTMLImageElement>("img");
      expect(img?.src).toBe(TINY_PNG_DATA_URL);

      const link = figP?.querySelector<HTMLAnchorElement>(
        "a.prism-figure-caption-link",
      );
      expect(link).not.toBeNull();
      expect(link?.title).toContain("Zotero PDF Reader");
      link?.click();
      expect(link?.classList.contains("is-jumping")).toBe(true);
      expect(deepLinks).toEqual([
        "zotero://open-pdf/library/items/ATT00001?page=6&annotation=AREA0001",
      ]);
    });

    it("renders dropped area annotations immediately in Live Mode without passive raw-Markdown unfold", async () => {
      const editor = new CodeMirrorEditorAdapter();
      await editor.mount(mount, { mode: "live", theme: "dark" });
      editor.setNoteImageResolver(async () => TINY_PNG_DATA_URL);
      editor.setMarkdown("Intro note");

      const droppedFigure = [
        "![Figure — Smith et al., 2025, p. 6](zotero://note-image/IMGKEY88)",
        "[Figure — Smith et al., 2025, p. 6](zotero://open-pdf/library/items/ATT00001?page=6&annotation=AREA0001)",
      ].join("\n");

      const view = (
        editor as unknown as {
          view: import("@codemirror/view").EditorView;
        }
      ).view;
      const insertAt = view.state.doc.length;
      const payload = `\n\n${droppedFigure}`;
      view.dispatch({
        changes: { from: insertAt, to: insertAt, insert: payload },
        selection: { anchor: insertAt + payload.length },
        userEvent: "input.drop",
      });

      await Promise.resolve();
      await Promise.resolve();

      // Caption line stays cleanly rendered (not unfolded into cm-md-inline-editing raw syntax)
      expect(mount.querySelector(".cm-md-inline-editing")).toBeNull();
      expect(
        mount.querySelector(".prism-live-image.prism-live-image-figure"),
      ).not.toBeNull();
      expect(
        mount.querySelector(".cm-line.cm-md-figure-caption"),
      ).not.toBeNull();

      editor.destroy();
    });
  });

  describe("Bounded area-box PDF navigation & luminous framing blink (AC3)", () => {
    const originalZotero = (globalThis as Record<string, unknown>).Zotero;
    const originalComponents = (globalThis as Record<string, unknown>)
      .Components;

    beforeEach(() => {
      vi.useFakeTimers();
      document.body.innerHTML = "";
    });

    afterEach(() => {
      vi.useRealTimers();
      document.body.innerHTML = "";
      if (originalZotero === undefined) {
        delete (globalThis as Record<string, unknown>).Zotero;
      } else {
        (globalThis as Record<string, unknown>).Zotero = originalZotero;
      }
      if (originalComponents === undefined) {
        delete (globalThis as Record<string, unknown>).Components;
      } else {
        (globalThis as Record<string, unknown>).Components = originalComponents;
      }
    });

    it("computes snug 2px viewport padding for area selections and applies .is-area luminous frame", () => {
      const areaBoxes = computeViewportRectsOnPage(
        [[50, 200, 350, 420]],
        (x, y) => [x * 1.5, (800 - y) * 1.5],
        "image",
      );
      expect(areaBoxes).toEqual([
        {
          left: 73,
          top: 568,
          width: 454,
          height: 334,
        },
      ]);

      const pageHost = document.createElement("div");
      document.body.appendChild(pageHost);
      triggerPdfAnnotationBlink({
        pdfWin: window,
        hostEl: pageHost,
        rects: areaBoxes,
        colorHex: "#5fb236",
        annotationType: "image",
      });

      const rectEl = pageHost.querySelector<HTMLElement>(
        ".prism-pdf-blink-rect.is-area",
      );
      expect(rectEl).not.toBeNull();
      expect(rectEl?.style.width).toBe("454px");
      expect(rectEl?.style.height).toBe("334px");

      vi.advanceTimersByTime(2600);
      expect(pageHost.querySelector(".prism-pdf-blink-layer")).toBeNull();
    });

    it("navigates to a tall bounded area box with top-edge alignment, selects it via cloneInto, and plays .is-area + sidebar blink", async () => {
      const pdfDoc = document.implementation.createHTMLDocument("pdf");
      const viewerContainer = pdfDoc.createElement("div");
      viewerContainer.id = "viewerContainer";
      Object.defineProperty(viewerContainer, "clientHeight", { value: 500 });
      Object.defineProperty(viewerContainer, "clientWidth", { value: 700 });
      Object.defineProperty(viewerContainer, "scrollHeight", { value: 6000 });
      Object.defineProperty(viewerContainer, "scrollWidth", { value: 900 });
      viewerContainer.scrollTop = 100;
      viewerContainer.scrollLeft = 0;

      const pageEl = pdfDoc.createElement("div");
      pageEl.className = "page";
      pageEl.setAttribute("data-page-number", "6");
      viewerContainer.appendChild(pageEl);
      pdfDoc.body.appendChild(viewerContainer);

      const readerDoc = document.implementation.createHTMLDocument("reader");
      const sidebarCard = readerDoc.createElement("div");
      sidebarCard.setAttribute("data-sidebar-annotation-id", "AREA0001");
      sidebarCard.scrollIntoView = vi.fn();
      readerDoc.body.appendChild(sidebarCard);

      const setSelectedAnnotations = vi.fn();
      const cloneInto = vi.fn((val: unknown) =>
        Array.isArray(val) ? [...val] : val,
      );
      (globalThis as Record<string, unknown>).Components = {
        utils: { cloneInto },
      };

      const pages: Array<Record<string, unknown>> = new Array(6).fill({});
      pages[5] = {
        div: pageEl,
        viewport: {
          convertToViewportPoint: (x: number, y: number): [number, number] => [
            x,
            800 - y,
          ],
        },
      };

      const fakePdfWin = {
        document: pdfDoc,
        setTimeout: window.setTimeout.bind(window),
        clearTimeout: window.clearTimeout.bind(window),
        wrappedJSObject: {
          PDFViewerApplication: {
            pdfViewer: { _pages: pages },
          },
        },
      } as unknown as Window;

      const fakeHostWin = {
        closed: false,
        focus: vi.fn(),
        matchMedia: () => ({ matches: true }), // reduced motion -> instant scroll in test
        requestAnimationFrame: window.requestAnimationFrame.bind(window),
        cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
        setTimeout: window.setTimeout.bind(window),
        clearTimeout: window.clearTimeout.bind(window),
        Zotero_Tabs: { select: vi.fn() },
      } as unknown as Window;

      const fakeReader = {
        itemID: 101,
        tabID: "tab-pdf-101",
        _isTabClosed: false,
        _window: fakeHostWin,
        _iframeWindow: {
          document: readerDoc,
        } as unknown as Window,
        _internalReader: {
          _state: {
            annotations: [
              {
                id: "AREA0001",
                type: "image",
                color: "#5fb236",
                position: {
                  pageIndex: 5,
                  rects: [[40, 120, 560, 700]],
                },
              },
            ],
          },
          _primaryView: {
            _iframeWindow: fakePdfWin,
            // Tall figure: height = 580 > viewportHeight - 48 (452) -> align top to 2400 - 24 = 2376
            getPositionBoundingViewRect: () => [40, 2400, 560, 2980],
          },
          setSelectedAnnotations,
        },
      };

      (globalThis as Record<string, unknown>).Zotero = {
        Libraries: { userLibraryID: 1 },
        Prefs: { get: () => false },
        Items: {
          getByLibraryAndKeyAsync: vi.fn(async () => ({
            id: 101,
            key: "ATT00001",
            deleted: false,
          })),
        },
        Reader: {
          _readers: [fakeReader],
        },
      };

      const ok = await jumpToPdfAnnotation(
        "zotero://open-pdf/library/items/ATT00001?page=6&annotation=AREA0001",
      );
      expect(ok).toBe(true);

      // Tall figure top alignment prevents clipping top header of figure
      expect(viewerContainer.scrollTop).toBe(2376);

      // Selected via Xray-safe cloneInto
      expect(cloneInto).toHaveBeenCalled();
      expect(setSelectedAnnotations).toHaveBeenCalledWith(["AREA0001"], false);

      // Luminous .is-area frame blink rendered on page 6 + sidebar card blinked
      const areaBlink = pageEl.querySelector<HTMLElement>(
        ".prism-pdf-blink-rect.is-area",
      );
      expect(areaBlink).not.toBeNull();
      expect(
        sidebarCard.classList.contains("prism-sidebar-annotation-blink"),
      ).toBe(true);

      // Auto-cleanup removes all transient blink overlays cleanly
      vi.advanceTimersByTime(2600);
      expect(pageEl.querySelector(".prism-pdf-blink-layer")).toBeNull();
      expect(
        sidebarCard.classList.contains("prism-sidebar-annotation-blink"),
      ).toBe(false);
    });
  });
});
