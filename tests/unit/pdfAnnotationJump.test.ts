import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeSmoothScrollPlan,
  computeViewportRectsOnPage,
  extractAnnotationPdfRects,
  jumpToPdfAnnotation,
  parseHexColorToRgb,
  smoothScrollPdfViewport,
  triggerPdfAnnotationBlink,
  triggerSidebarAnnotationBlink,
} from "../../src/chrome/pdfAnnotationJump";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import { encodeNoteHtml } from "../../src/editor/markdown/notePayload";
import { renderMarkdownRawHtml } from "../../src/editor/markdown/renderer";
import { sanitizeHtml } from "../../src/editor/markdown/sanitizer";
import { BUILTIN_TEMPLATE_IDS } from "../../src/shared/builtinTemplates";
import {
  IPC_CHANNEL,
  type HostToIframeMessage,
  type IframeToHostMessage,
} from "../../src/shared/ipc";
import {
  findLinkAtSourceColumn,
  findPdfDeepLinkInBlockquoteLines,
  parseZoteroPdfDeepLink,
} from "../../src/shared/pdfAnnotations";
import type { PluginSettings } from "../../src/shared/types";

describe("REQ-21: Clickable PDF Annotation Deep Linking & Smooth Blinking Jump", () => {
  describe("Deep-link parsing, blockquote callout scanning, and Raw Source column hits (AC1 & AC2)", () => {
    it("parses Personal and Group Library zotero://open-pdf URIs cleanly", () => {
      expect(
        parseZoteroPdfDeepLink(
          "zotero://open-pdf/library/items/ATT001?page=5&annotation=ANN001",
        ),
      ).toEqual({
        uri: "zotero://open-pdf/library/items/ATT001?page=5&annotation=ANN001",
        libraryType: "library",
        groupId: undefined,
        attachmentKey: "ATT001",
        page: 5,
        pageLabel: "5",
        annotationKey: "ANN001",
        cfi: undefined,
        sel: undefined,
      });

      expect(
        parseZoteroPdfDeepLink(
          "zotero://open-pdf/groups/98765/items/GRP001?page=12&annotation=ANN002",
        ),
      ).toEqual({
        uri: "zotero://open-pdf/groups/98765/items/GRP001?page=12&annotation=ANN002",
        libraryType: "group",
        groupId: 98765,
        attachmentKey: "GRP001",
        page: 12,
        pageLabel: "12",
        annotationKey: "ANN002",
        cfi: undefined,
        sel: undefined,
      });

      expect(parseZoteroPdfDeepLink("https://example.com")).toBeNull();
      expect(parseZoteroPdfDeepLink("javascript:alert(1)")).toBeNull();
    });

    it("locates PDF deep links across multiline blockquote callouts and Raw Source columns", () => {
      const lines = [
        "Normal prose line",
        "> First line of a multi-line PDF quote",
        "> Second line [(Smith et al., 2025, p. 4)](zotero://open-pdf/library/items/PDF01?page=4&annotation=HL01)",
        "",
        "> Plain blockquote without any PDF link",
      ];

      expect(findPdfDeepLinkInBlockquoteLines(lines, 1)).toBe(
        "zotero://open-pdf/library/items/PDF01?page=4&annotation=HL01",
      );
      expect(findPdfDeepLinkInBlockquoteLines(lines, 2)).toBe(
        "zotero://open-pdf/library/items/PDF01?page=4&annotation=HL01",
      );
      expect(findPdfDeepLinkInBlockquoteLines(lines, 0)).toBeNull();
      expect(findPdfDeepLinkInBlockquoteLines(lines, 4)).toBeNull();

      const sourceLine =
        "See [(Smith, 2025, p. 4)](zotero://open-pdf/groups/42/items/GKEY1?page=4&annotation=A1) or https://arxiv.org";
      const pdfHitOnLabel = findLinkAtSourceColumn(sourceLine, 10);
      expect(pdfHitOnLabel?.kind).toBe("zotero-pdf");
      expect(pdfHitOnLabel?.href).toBe(
        "zotero://open-pdf/groups/42/items/GKEY1?page=4&annotation=A1",
      );

      const pdfHitOnUri = findLinkAtSourceColumn(sourceLine, 45);
      expect(pdfHitOnUri?.kind).toBe("zotero-pdf");

      const extHit = findLinkAtSourceColumn(sourceLine, sourceLine.length - 3);
      expect(extHit?.kind).toBe("external");
      expect(extHit?.href).toBe("https://arxiv.org");

      expect(findLinkAtSourceColumn(sourceLine, 1)).toBeNull();
    });
  });

  describe("Smooth scroll plan, viewport projection, and blinking highlight overlays", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      document.body.innerHTML = "";
    });

    afterEach(() => {
      vi.useRealTimers();
      document.body.innerHTML = "";
    });

    it("computes color RGB, multi-rect PDF projections, sticky-note spotlight sizing, and smooth scroll plans", () => {
      expect(parseHexColorToRgb("#ffd400")).toEqual({ r: 255, g: 212, b: 0 });
      expect(parseHexColorToRgb("#0f8")).toEqual({ r: 0, g: 255, b: 136 });
      expect(parseHexColorToRgb("invalid")).toEqual({ r: 46, g: 168, b: 229 });

      const multiRects = extractAnnotationPdfRects({
        pageIndex: 2,
        rects: [
          [72, 600, 300, 614],
          [72, 580, 260, 594],
        ],
      });
      expect(multiRects).toHaveLength(2);

      // Ink paths collapse into a bounding box
      const inkRects = extractAnnotationPdfRects({
        pageIndex: 1,
        paths: [
          [10, 20, 40, 60],
          [5, 80, 90, 15],
        ],
      });
      expect(inkRects).toEqual([[5, 15, 90, 80]]);

      // Viewport projection (2x scale, inverted Y axis)
      const projected = computeViewportRectsOnPage(
        [[50, 100, 200, 112]],
        (x, y) => [x * 2, 1000 - y * 2],
        false,
      );
      expect(projected).toHaveLength(1);
      expect(projected[0].width).toBeGreaterThan(300);
      expect(projected[0].height).toBeGreaterThan(24);

      // Sticky note guarantees at least 28x28 spotlight
      const noteProjected = computeViewportRectsOnPage(
        [[100, 100, 104, 104]],
        (x, y) => [x, y],
        true,
      );
      expect(noteProjected[0].width).toBeGreaterThanOrEqual(28);
      expect(noteProjected[0].height).toBeGreaterThanOrEqual(28);

      // Scroll plans: noop, direct smooth, and far multi-page runway glide
      expect(computeSmoothScrollPlan(500, 501, 5000).mode).toBe("noop");
      const direct = computeSmoothScrollPlan(200, 1200, 5000);
      expect(direct.mode).toBe("direct");
      expect(direct.targetTop).toBe(1200);
      expect(direct.durationMs).toBeGreaterThanOrEqual(260);

      const runway = computeSmoothScrollPlan(100, 12000, 20000);
      expect(runway.mode).toBe("runway");
      expect(runway.runwayTop).toBe(12000 - 850);
      expect(runway.targetTop).toBe(12000);
    });

    it("smoothly animates viewerContainer scrollTop and cancels cleanly on user wheel input", async () => {
      const container = document.createElement("div");
      Object.defineProperty(container, "scrollHeight", { value: 6000 });
      Object.defineProperty(container, "clientHeight", { value: 800 });
      Object.defineProperty(container, "scrollWidth", { value: 900 });
      Object.defineProperty(container, "clientWidth", { value: 900 });
      container.scrollTop = 100;

      const rafQueue: Array<(ts: number) => void> = [];
      const mockWin = {
        matchMedia: vi.fn().mockReturnValue({ matches: false }),
        performance: { now: vi.fn(() => 0) },
        requestAnimationFrame: vi.fn((cb: (ts: number) => void) => {
          rafQueue.push(cb);
          return rafQueue.length;
        }),
        cancelAnimationFrame: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      } as unknown as Window;

      const scrollPromise = smoothScrollPdfViewport(mockWin, container, 1100);
      expect(rafQueue.length).toBe(1);

      // Mid-animation progress eases smoothly between 100 and 1100
      rafQueue.shift()!(180);
      expect(container.scrollTop).toBeGreaterThan(100);
      expect(container.scrollTop).toBeLessThan(1100);

      // Final frame lands right at 1100
      rafQueue.shift()!(1000);
      await expect(scrollPromise).resolves.toBe(true);
      expect(container.scrollTop).toBe(1100);

      // User wheel input cancels an active smooth scroll gracefully
      container.scrollTop = 100;
      const cancelPromise = smoothScrollPdfViewport(mockWin, container, 1500);
      container.dispatchEvent(new Event("wheel"));
      await expect(cancelPromise).resolves.toBe(false);
    });

    it("renders multi-rect blinking highlight overlays on page.div & sidebar card and cleans up automatically", () => {
      document.body.innerHTML = `
        <div id="page-div" style="position:relative"></div>
        <div data-sidebar-annotation-id="ANN_BLINK_1">Sidebar Card</div>
      `;
      const pageDiv = document.getElementById("page-div") as HTMLElement;
      const sidebarCard = document.querySelector(
        '[data-sidebar-annotation-id="ANN_BLINK_1"]',
      ) as HTMLElement;
      sidebarCard.scrollIntoView = vi.fn();

      triggerPdfAnnotationBlink({
        pdfWin: window,
        hostEl: pageDiv,
        rects: [
          { left: 40, top: 120, width: 220, height: 22 },
          { left: 40, top: 146, width: 180, height: 22 },
        ],
        colorHex: "#ffd400",
      });

      const layer = pageDiv.querySelector(
        ".prism-pdf-blink-layer",
      ) as HTMLElement;
      expect(layer).not.toBeNull();
      expect(layer.style.getPropertyValue("--prism-blink-rgb")).toBe(
        "255, 212, 0",
      );
      expect(layer.querySelectorAll(".prism-pdf-blink-rect")).toHaveLength(2);
      expect(document.getElementById("prism-pdf-blink-style")).not.toBeNull();

      triggerSidebarAnnotationBlink(window, "ANN_BLINK_1", "#ffd400");
      expect(
        sidebarCard.classList.contains("prism-sidebar-annotation-blink"),
      ).toBe(true);
      expect(sidebarCard.scrollIntoView).toHaveBeenCalled();

      // Failsafe cleanup removes overlay DOM nodes & sidebar blink class automatically
      vi.advanceTimersByTime(2500);
      expect(pageDiv.querySelector(".prism-pdf-blink-layer")).toBeNull();
      expect(
        sidebarCard.classList.contains("prism-sidebar-annotation-blink"),
      ).toBe(false);
    });
  });

  describe("Chrome jumpToPdfAnnotation orchestration (AC3 & AC4)", () => {
    const origZotero = (globalThis as unknown as { Zotero?: unknown }).Zotero;
    const origComponents = (globalThis as unknown as { Components?: unknown })
      .Components;

    afterEach(() => {
      (globalThis as unknown as { Zotero?: unknown }).Zotero = origZotero;
      (globalThis as unknown as { Components?: unknown }).Components =
        origComponents;
      document.body.innerHTML = "";
    });

    it("focuses an already-open PDF tab, brings Zotero to foreground, smoothly scrolls, selects annotation, and blinks viewport + sidebar", async () => {
      document.body.innerHTML = `
        <div id="viewerContainer">
          <div id="page-3" style="position:relative"></div>
        </div>
        <div data-sidebar-annotation-id="ANN777">Annotation Card</div>
      `;
      const viewerContainer = document.getElementById(
        "viewerContainer",
      ) as HTMLElement;
      Object.defineProperty(viewerContainer, "scrollHeight", { value: 5000 });
      Object.defineProperty(viewerContainer, "clientHeight", { value: 700 });
      Object.defineProperty(viewerContainer, "scrollWidth", { value: 900 });
      Object.defineProperty(viewerContainer, "clientWidth", { value: 900 });
      viewerContainer.scrollTop = 0;

      const pageDiv = document.getElementById("page-3") as HTMLElement;
      const sidebarCard = document.querySelector(
        '[data-sidebar-annotation-id="ANN777"]',
      ) as HTMLElement;
      sidebarCard.scrollIntoView = vi.fn();

      const tabSelectSpy = vi.fn();
      const windowFocusSpy = vi.fn();
      const setSelectedSpy = vi.fn();

      // Use reduced-motion in this mock so smoothScroll settles synchronously in test
      const pdfWin = {
        document,
        matchMedia: vi.fn().mockReturnValue({ matches: true }),
        setTimeout: window.setTimeout.bind(window),
        clearTimeout: window.clearTimeout.bind(window),
        PDFViewerApplication: {
          pdfViewer: {
            _pages: [
              null,
              null,
              {
                div: pageDiv,
                viewport: {
                  convertToViewportPoint: (
                    x: number,
                    y: number,
                  ): [number, number] => [x, 800 - y],
                },
              },
            ],
          },
        },
      } as unknown as Window;

      const readerInstance = {
        itemID: 501,
        tabID: "tab-pdf-501",
        _isTabClosed: false,
        _window: {
          closed: false,
          focus: windowFocusSpy,
          Zotero_Tabs: { select: tabSelectSpy },
        },
        _iframeWindow: {
          document,
          matchMedia: vi.fn().mockReturnValue({ matches: true }),
          setTimeout: window.setTimeout.bind(window),
          clearTimeout: window.clearTimeout.bind(window),
        },
        _internalReader: {
          _state: {
            annotations: [
              {
                id: "ANN777",
                type: "highlight",
                color: "#ff6666",
                position: {
                  pageIndex: 2,
                  rects: [[80, 500, 320, 520]],
                },
              },
            ],
          },
          _primaryView: {
            _iframeWindow: pdfWin,
            getPositionBoundingViewRect: () => [80, 1400, 320, 1440],
          },
          setSelectedAnnotations: setSelectedSpy,
        },
      };

      (globalThis as unknown as { Zotero: unknown }).Zotero = {
        Libraries: { userLibraryID: 1 },
        Groups: { getLibraryIDFromGroupID: vi.fn(() => 2) },
        Prefs: { get: vi.fn(() => "") },
        Items: {
          getByLibraryAndKeyAsync: vi.fn(async () => ({
            id: 501,
            key: "PDFKEY501",
            deleted: false,
          })),
        },
        Reader: {
          _readers: [readerInstance],
          open: vi.fn(),
        },
        getMainWindow: vi.fn(() => ({ closed: false, focus: windowFocusSpy })),
      };

      const ok = await jumpToPdfAnnotation(
        "zotero://open-pdf/library/items/PDFKEY501?page=3&annotation=ANN777",
      );
      expect(ok).toBe(true);
      expect(tabSelectSpy).toHaveBeenCalledWith("tab-pdf-501", true);
      expect(windowFocusSpy).toHaveBeenCalled();
      // Centered: (1400 + 1440)/2 - 700/2 = 1420 - 350 = 1070
      expect(viewerContainer.scrollTop).toBe(1070);
      expect(setSelectedSpy).toHaveBeenCalledWith(["ANN777"], false);

      // Luminous blinking highlight overlay painted on page.div & sidebar card
      const blinkLayer = pageDiv.querySelector(
        ".prism-pdf-blink-layer",
      ) as HTMLElement;
      expect(blinkLayer).not.toBeNull();
      expect(blinkLayer.style.getPropertyValue("--prism-blink-rgb")).toBe(
        "255, 102, 102",
      );
      expect(blinkLayer.querySelectorAll(".prism-pdf-blink-rect")).toHaveLength(
        1,
      );
      expect(
        sidebarCard.classList.contains("prism-sidebar-annotation-blink"),
      ).toBe(true);
    });

    it("opens a closed Group Library PDF via Zotero.Reader.open with group library ID and navigates cleanly", async () => {
      const openSpy = vi.fn(async () => undefined);
      const getLibFromGroup = vi.fn(() => 77);
      const getByKey = vi.fn(async () => ({
        id: 888,
        key: "GRPKEY88",
        deleted: false,
      }));
      const mainFocus = vi.fn();

      (globalThis as unknown as { Zotero: unknown }).Zotero = {
        Libraries: { userLibraryID: 1 },
        Groups: { getLibraryIDFromGroupID: getLibFromGroup },
        Prefs: { get: vi.fn(() => "") },
        Items: { getByLibraryAndKeyAsync: getByKey },
        Reader: {
          _readers: [],
          open: openSpy,
        },
        getMainWindow: vi.fn(() => ({ closed: false, focus: mainFocus })),
      };

      vi.useFakeTimers();
      const jumpPromise = jumpToPdfAnnotation(
        "zotero://open-pdf/groups/4200/items/GRPKEY88?page=9&annotation=GANN9",
      );
      await vi.advanceTimersByTimeAsync(3600);
      const ok = await jumpPromise;
      vi.useRealTimers();

      expect(ok).toBe(true);
      expect(getLibFromGroup).toHaveBeenCalledWith(4200);
      expect(getByKey).toHaveBeenCalledWith(77, "GRPKEY88");
      expect(openSpy).toHaveBeenCalledWith(
        888,
        { pageIndex: 8, annotationID: "GANN9" },
        { openInWindow: false },
      );
      expect(mainFocus).toHaveBeenCalled();
    });

    it("unwraps Gecko Xray PDFViewerApplication via wrappedJSObject, clones IDs via Components.utils.cloneInto, and mounts blink on .page[data-page-number]", async () => {
      document.body.innerHTML = `
        <div id="viewerContainer">
          <div class="page" data-page-number="2" style="position:relative"></div>
        </div>
        <div data-sidebar-annotation-id="ANN_XRAY">Sidebar Card</div>
      `;
      const viewerContainer = document.getElementById(
        "viewerContainer",
      ) as HTMLElement;
      Object.defineProperty(viewerContainer, "scrollHeight", { value: 4000 });
      Object.defineProperty(viewerContainer, "clientHeight", { value: 600 });
      Object.defineProperty(viewerContainer, "scrollWidth", { value: 800 });
      Object.defineProperty(viewerContainer, "clientWidth", { value: 800 });
      viewerContainer.scrollTop = 0;

      const pageEl = document.querySelector(
        '.page[data-page-number="2"]',
      ) as HTMLElement;
      const sidebarCard = document.querySelector(
        '[data-sidebar-annotation-id="ANN_XRAY"]',
      ) as HTMLElement;
      sidebarCard.scrollIntoView = vi.fn();

      const cloneIntoSpy = vi.fn((val: unknown) =>
        Array.isArray(val) ? [...val] : val,
      );
      (globalThis as unknown as { Components?: unknown }).Components = {
        utils: { cloneInto: cloneIntoSpy },
      };

      const setSelectedSpy = vi.fn();
      const readerIframeWin = {
        document,
        matchMedia: vi.fn().mockReturnValue({ matches: true }),
      };

      // Simulate Gecko Xray: PDFViewerApplication is ONLY on wrappedJSObject,
      // and hostPage.div is omitted so lookup must resolve .page[data-page-number="2"].
      const pdfWin = {
        document,
        wrappedJSObject: {
          PDFViewerApplication: {
            pdfViewer: {
              _pages: [
                null,
                {
                  viewport: {
                    convertToViewportPoint: (
                      x: number,
                      y: number,
                    ): [number, number] => [x, 700 - y],
                  },
                },
              ],
            },
          },
        },
      } as unknown as Window;

      const readerInstance = {
        itemID: 612,
        tabID: "tab-pdf-612",
        _isTabClosed: false,
        _window: {
          closed: false,
          focus: vi.fn(),
          matchMedia: vi.fn().mockReturnValue({ matches: true }),
          requestAnimationFrame: window.requestAnimationFrame.bind(window),
          cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
          setTimeout: window.setTimeout.bind(window),
          clearTimeout: window.clearTimeout.bind(window),
          addEventListener: window.addEventListener.bind(window),
          removeEventListener: window.removeEventListener.bind(window),
          Zotero_Tabs: { select: vi.fn() },
        },
        _iframeWindow: readerIframeWin,
        _internalReader: {
          _state: {
            annotations: [
              {
                id: "ANN_XRAY",
                type: "highlight",
                color: "#2ea8e5",
                position: {
                  pageIndex: 1,
                  rects: [[60, 420, 260, 440]],
                },
              },
            ],
          },
          _primaryView: {
            _iframeWindow: pdfWin,
            getPositionBoundingViewRect: () => [60, 900, 260, 940],
          },
          setSelectedAnnotations: setSelectedSpy,
        },
      };

      (globalThis as unknown as { Zotero: unknown }).Zotero = {
        Libraries: { userLibraryID: 1 },
        Groups: { getLibraryIDFromGroupID: vi.fn(() => 2) },
        Prefs: { get: vi.fn(() => "") },
        Items: {
          getByLibraryAndKeyAsync: vi.fn(async () => ({
            id: 612,
            key: "XRAYPDF",
            deleted: false,
          })),
        },
        Reader: {
          _readers: [readerInstance],
          open: vi.fn(),
        },
        getMainWindow: vi.fn(() => ({ closed: false, focus: vi.fn() })),
      };

      const ok = await jumpToPdfAnnotation(
        "zotero://open-pdf/library/items/XRAYPDF?page=2&annotation=ANN_XRAY",
      );
      expect(ok).toBe(true);
      expect(cloneIntoSpy).toHaveBeenCalledWith(["ANN_XRAY"], readerIframeWin);
      expect(setSelectedSpy).toHaveBeenCalledWith(["ANN_XRAY"], false);
      // Centered: (900 + 940)/2 - 600/2 = 920 - 300 = 620
      expect(viewerContainer.scrollTop).toBe(620);
      expect(pageEl.querySelectorAll(".prism-pdf-blink-rect")).toHaveLength(1);
      expect(
        sidebarCard.classList.contains("prism-sidebar-annotation-blink"),
      ).toBe(true);
    });
  });

  describe("Live Render Mode interactive callout & Raw Source Ctrl/Cmd + Click (AC2)", () => {
    let mountEl: HTMLDivElement;
    let adapter: CodeMirrorEditorAdapter;

    beforeEach(async () => {
      document.body.innerHTML = `<div id="mount"></div>`;
      mountEl = document.getElementById("mount") as HTMLDivElement;
      adapter = new CodeMirrorEditorAdapter();
      await adapter.mount(mountEl, { mode: "live", theme: "light" });
    });

    afterEach(() => {
      adapter.destroy();
      document.body.innerHTML = "";
    });

    it("triggers jump on clicking annotation link badge OR callout body in Live Mode while never blocking drag/text selection", () => {
      const uri =
        "zotero://open-pdf/library/items/ATT001?page=5&annotation=HL001";
      adapter.setMarkdown(
        `> First line of evidence.\n> Second line [(Smith, 2025, p. 5)](${uri})`,
      );

      const jumpSpy = vi.fn();
      adapter.onDeepLinkClick(jumpSpy);

      // 1. Every line of the annotation blockquote is marked as an interactive callout
      const calloutLines = mountEl.querySelectorAll<HTMLElement>(
        ".cm-md-annotation-callout[data-pdf-href]",
      );
      expect(calloutLines.length).toBe(2);
      expect(calloutLines[0].dataset.pdfHref).toBe(uri);

      // 2. Clicking the rendered link badge jumps immediately
      const badge = mountEl.querySelector<HTMLElement>(
        ".cm-md-pdf-link[data-href]",
      );
      expect(badge).not.toBeNull();
      badge!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(jumpSpy).toHaveBeenCalledTimes(1);
      expect(jumpSpy).toHaveBeenLastCalledWith(uri);

      // 3. Single-clicking the first line of the callout (outside the badge) ALSO jumps
      calloutLines[0].dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: 30,
          clientY: 20,
        }),
      );
      calloutLines[0].dispatchEvent(
        new MouseEvent("mouseup", {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: 31,
          clientY: 20,
        }),
      );
      calloutLines[0].dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: 31,
          clientY: 20,
        }),
      );
      expect(jumpSpy).toHaveBeenCalledTimes(2);

      // 4. Dragging across the callout to select text (> 5px) must NOT trigger jump
      calloutLines[0].dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: 20,
          clientY: 20,
        }),
      );
      calloutLines[0].dispatchEvent(
        new MouseEvent("mouseup", {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: 140,
          clientY: 20,
        }),
      );
      calloutLines[0].dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: 140,
          clientY: 20,
        }),
      );
      expect(jumpSpy).toHaveBeenCalledTimes(2);

      // 5. Double-clicking a word (detail: 2) must NOT trigger jump
      calloutLines[0].dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          button: 0,
          detail: 2,
          clientX: 30,
          clientY: 20,
        }),
      );
      calloutLines[0].dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          button: 0,
          detail: 2,
          clientX: 30,
          clientY: 20,
        }),
      );
      expect(jumpSpy).toHaveBeenCalledTimes(2);
    });

    it("triggers jump on Ctrl/Cmd + Click in Raw Source Mode and ignores plain clicks", () => {
      const uri =
        "zotero://open-pdf/groups/321/items/GRPPDF?page=8&annotation=UL08";
      const lineText = `> Highlighted quote [(Doe, 2024, p. 8)](${uri})`;
      adapter.setViewMode("source");
      adapter.setMarkdown(lineText);

      const jumpSpy = vi.fn();
      adapter.onDeepLinkClick(jumpSpy);

      const view = (
        adapter as unknown as {
          view: {
            contentDOM: HTMLElement;
            posAtCoords: (coords: { x: number; y: number }) => number | null;
          };
        }
      ).view;
      // Click lands right inside the link URI in raw Markdown source
      vi.spyOn(view, "posAtCoords").mockReturnValue(
        lineText.indexOf("zotero://") + 5,
      );

      // Plain click in Raw Source Mode does NOT jump
      view.contentDOM.dispatchEvent(
        new MouseEvent("click", { bubbles: true, button: 0 }),
      );
      expect(jumpSpy).not.toHaveBeenCalled();

      // Cmd + Click in Raw Source Mode jumps immediately
      view.contentDOM.dispatchEvent(
        new MouseEvent("click", { bubbles: true, button: 0, metaKey: true }),
      );
      expect(jumpSpy).toHaveBeenCalledTimes(1);
      expect(jumpSpy).toHaveBeenCalledWith(uri);

      // Ctrl + Click also jumps immediately
      view.contentDOM.dispatchEvent(
        new MouseEvent("click", { bubbles: true, button: 0, ctrlKey: true }),
      );
      expect(jumpSpy).toHaveBeenCalledTimes(2);
    });
  });

  describe("Standalone Window iframe OPEN_PDF_ANNOTATION structured IPC (AC4)", () => {
    const DEFAULT_SETTINGS: PluginSettings = {
      defaultViewMode: "live",
      openStandaloneOnDoubleClick: true,
      defaultNewNoteTemplateId: BUILTIN_TEMPLATE_IDS.PAPER_READING,
      syncTemplatesViaZotero: false,
      preserveHighlightColor: true,
      annotationTemplate:
        "> {{quote}} [({{citation}}, p. {{page}})]({{pdfLink}})",
      editorMaxWidth: 840,
      editorFontSize: 15,
      focusModeDefault: false,
      typewriterModeDefault: false,
    };

    const postedMessages: IframeToHostMessage[] = [];
    let postMessageSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      vi.useFakeTimers();
      postedMessages.length = 0;
      document.body.innerHTML = `
        <div id="prism-notes-app" class="prism-app">
          <aside id="prism-outline-sidebar" class="prism-outline" hidden></aside>
          <div id="prism-outline-resizer" class="prism-outline-resizer" hidden></div>
          <div class="prism-workspace">
            <header class="prism-toolbar">
              <div class="prism-toolbar-left">
                <button id="prism-sidebar-toggle-btn" type="button" hidden></button>
              </div>
              <div class="prism-mode-switcher">
                <button type="button" class="prism-mode-btn" data-mode="live" aria-pressed="true">Live</button>
              </div>
              <div class="prism-toolbar-meta">
                <span id="prism-word-stats">0 words</span>
                <span id="prism-save-status" data-state="ready"><span class="prism-status-label">Ready</span></span>
              </div>
            </header>
            <main id="prism-editor-canvas">
              <div id="prism-editor-mount"></div>
            </main>
            <footer id="prism-standalone-statusbar" hidden>
              <button id="prism-statusbar-sidebar-btn" type="button">Outline</button>
              <span id="prism-standalone-save-status" data-state="ready"><span class="prism-status-label">Ready</span></span>
              <span id="prism-standalone-stats"></span>
            </footer>
          </div>
        </div>
      `;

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
      document.body.innerHTML = "";
    });

    it("emits structured OPEN_PDF_ANNOTATION from standalone window when clicking an annotation callout", async () => {
      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(10);

      const md =
        "> Important finding [(Smith, 2025, p. 7)](zotero://open-pdf/groups/55/items/GRPPDF7?page=7&annotation=ANN7)";
      const encoded = encodeNoteHtml(
        md,
        sanitizeHtml(renderMarkdownRawHtml(md)),
      );

      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "NOTE_LOAD",
            payload: {
              noteId: 404,
              html: encoded.html,
              readOnly: false,
              theme: "dark",
              settings: DEFAULT_SETTINGS,
              windowMode: "standalone",
              noteTitle: "Findings",
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );

      const callout = document.querySelector<HTMLElement>(
        ".cm-md-annotation-callout[data-pdf-href]",
      );
      expect(callout).not.toBeNull();
      callout!.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: 10,
          clientY: 10,
        }),
      );
      callout!.dispatchEvent(
        new MouseEvent("mouseup", {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: 10,
          clientY: 10,
        }),
      );
      callout!.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          button: 0,
          detail: 1,
          clientX: 10,
          clientY: 10,
        }),
      );

      const jumpMsg = postedMessages.find(
        (
          m,
        ): m is Extract<IframeToHostMessage, { type: "OPEN_PDF_ANNOTATION" }> =>
          m.type === "OPEN_PDF_ANNOTATION",
      );
      expect(jumpMsg?.payload).toEqual({
        uri: "zotero://open-pdf/groups/55/items/GRPPDF7?page=7&annotation=ANN7",
        attachmentKey: "GRPPDF7",
        annotationKey: "ANN7",
        page: 7,
        groupId: 55,
      });
    });
  });
});
