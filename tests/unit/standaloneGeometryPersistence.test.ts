import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeNoteHtml } from "../../src/editor/markdown/notePayload";
import { renderMarkdownRawHtml } from "../../src/editor/markdown/renderer";
import { sanitizeHtml } from "../../src/editor/markdown/sanitizer";
import { StandaloneOutlineController } from "../../src/editor/standaloneOutline";
import { BUILTIN_TEMPLATE_IDS } from "../../src/shared/builtinTemplates";
import {
  IPC_CHANNEL,
  isHostToIframeMessage,
  isIframeToHostMessage,
  type HostToIframeMessage,
  type IframeToHostMessage,
} from "../../src/shared/ipc";
import {
  STANDALONE_WINDOW_DEFAULTS,
  clampWindowDimensions,
  clampWindowGeometryToDisplays,
  parseOptionalCoordPref,
  resolveNextStandaloneWindowPlacement,
  type DisplayBounds,
} from "../../src/shared/standaloneWindowRegistry";
import type { PluginSettings } from "../../src/shared/types";

const PRIMARY_DISPLAY: DisplayBounds = {
  availLeft: 0,
  availTop: 25,
  availWidth: 1440,
  availHeight: 875,
};

const LEFT_EXTERNAL_DISPLAY: DisplayBounds = {
  availLeft: -1920,
  availTop: 0,
  availWidth: 1920,
  availHeight: 1055,
};

const RIGHT_EXTERNAL_DISPLAY: DisplayBounds = {
  availLeft: 1440,
  availTop: 0,
  availWidth: 2560,
  availHeight: 1415,
};

describe("REQ-19: Standalone Window Geometry & Layout Persistence", () => {
  describe("Coordinate & dimension sanitization helpers (AC1)", () => {
    it("parses valid positive/negative screen coordinates and rejects empty or minimized sentinels", () => {
      expect(parseOptionalCoordPref("")).toBeNull();
      expect(parseOptionalCoordPref("   ")).toBeNull();
      expect(parseOptionalCoordPref(null)).toBeNull();
      expect(parseOptionalCoordPref(undefined)).toBeNull();
      expect(parseOptionalCoordPref("not-a-number")).toBeNull();
      expect(parseOptionalCoordPref("-32000")).toBeNull();
      expect(parseOptionalCoordPref(-32000)).toBeNull();
      expect(parseOptionalCoordPref(32000)).toBeNull();

      expect(parseOptionalCoordPref("0")).toBe(0);
      expect(parseOptionalCoordPref("142.6")).toBe(143);
      expect(parseOptionalCoordPref("-1600")).toBe(-1600);
      expect(parseOptionalCoordPref(2200)).toBe(2200);
    });

    it("clamps window dimensions into ergonomic min/max and display bounds", () => {
      expect(clampWindowDimensions(100, 100)).toEqual({
        width: STANDALONE_WINDOW_DEFAULTS.minWidth,
        height: STANDALONE_WINDOW_DEFAULTS.minHeight,
      });
      expect(clampWindowDimensions(5000, 3200)).toEqual({
        width: STANDALONE_WINDOW_DEFAULTS.maxWidth,
        height: STANDALONE_WINDOW_DEFAULTS.maxHeight,
      });
      expect(clampWindowDimensions(1800, 1200, PRIMARY_DISPLAY)).toEqual({
        width: PRIMARY_DISPLAY.availWidth,
        height: PRIMARY_DISPLAY.availHeight,
      });
    });
  });

  describe("Multi-monitor display clamping & disconnected-display recovery (AC1)", () => {
    it("centers on first launch when coordinates are unset while honoring saved width & height", () => {
      const placement = clampWindowGeometryToDisplays(
        { width: 1180, height: 790, x: null, y: null },
        [PRIMARY_DISPLAY],
      );
      expect(placement).toEqual({
        width: 1180,
        height: 790,
        x: null,
        y: null,
        centerScreen: true,
      });
    });

    it("restores exact persisted geometry on primary and connected secondary monitors (including negative X)", () => {
      const primaryRestored = clampWindowGeometryToDisplays(
        { width: 1120, height: 760, x: 160, y: 70 },
        [PRIMARY_DISPLAY, LEFT_EXTERNAL_DISPLAY],
      );
      expect(primaryRestored).toEqual({
        width: 1120,
        height: 760,
        x: 160,
        y: 70,
        centerScreen: false,
      });

      const leftMonitorRestored = clampWindowGeometryToDisplays(
        { width: 1240, height: 860, x: -1620, y: 90 },
        [PRIMARY_DISPLAY, LEFT_EXTERNAL_DISPLAY],
      );
      expect(leftMonitorRestored).toEqual({
        width: 1240,
        height: 860,
        x: -1620,
        y: 90,
        centerScreen: false,
      });

      const rightMonitorRestored = clampWindowGeometryToDisplays(
        { width: 1360, height: 920, x: 1800, y: 120 },
        [PRIMARY_DISPLAY, RIGHT_EXTERNAL_DISPLAY],
      );
      expect(rightMonitorRestored).toEqual({
        width: 1360,
        height: 920,
        x: 1800,
        y: 120,
        centerScreen: false,
      });
    });

    it("clamps oversized or partially off-edge windows cleanly inside the matched display", () => {
      const clamped = clampWindowGeometryToDisplays(
        { width: 1600, height: 1100, x: 1100, y: 500 },
        [PRIMARY_DISPLAY],
      );
      expect(clamped).toEqual({
        width: PRIMARY_DISPLAY.availWidth,
        height: PRIMARY_DISPLAY.availHeight,
        x: PRIMARY_DISPLAY.availLeft,
        y: PRIMARY_DISPLAY.availTop,
        centerScreen: false,
      });

      const partialRightEdge = clampWindowGeometryToDisplays(
        { width: 1000, height: 700, x: 900, y: 400 },
        [PRIMARY_DISPLAY],
      );
      expect(partialRightEdge).toEqual({
        width: 1000,
        height: 700,
        x: 440,
        y: 200,
        centerScreen: false,
      });
    });

    it("relocates and centers onto primary display when the saved external monitor is disconnected", () => {
      // Previously saved on LEFT_EXTERNAL_DISPLAY (-1620, 90), now only PRIMARY_DISPLAY is connected
      const recovered = clampWindowGeometryToDisplays(
        { width: 1080, height: 760, x: -1620, y: 90 },
        [PRIMARY_DISPLAY],
      );
      expect(recovered.centerScreen).toBe(false);
      expect(recovered.width).toBe(1080);
      expect(recovered.height).toBe(760);
      expect(recovered.x).toBe(
        PRIMARY_DISPLAY.availLeft +
          Math.round((PRIMARY_DISPLAY.availWidth - 1080) / 2),
      );
      expect(recovered.y).toBe(
        PRIMARY_DISPLAY.availTop +
          Math.round((PRIMARY_DISPLAY.availHeight - 760) / 2),
      );
      expect(recovered.x!).toBeGreaterThanOrEqual(PRIMARY_DISPLAY.availLeft);
      expect(recovered.x! + recovered.width).toBeLessThanOrEqual(
        PRIMARY_DISPLAY.availLeft + PRIMARY_DISPLAY.availWidth,
      );
    });
  });

  describe("Multi-window +28px cascade placement (AC2)", () => {
    it("restores Window 1 from saved geometry and cascades Window 2 and Window 3 by (+28px, +28px)", () => {
      const savedGeometry = { width: 1080, height: 760, x: 120, y: 60 };
      const win1 = resolveNextStandaloneWindowPlacement({
        savedGeometry,
        openAnchors: [],
        displays: [PRIMARY_DISPLAY],
      });
      expect(win1).toEqual({
        width: 1080,
        height: 760,
        x: 120,
        y: 60,
        centerScreen: false,
      });

      const win2 = resolveNextStandaloneWindowPlacement({
        savedGeometry,
        openAnchors: [{ x: win1.x!, y: win1.y!, width: 1080, height: 760 }],
        displays: [PRIMARY_DISPLAY],
      });
      expect(win2).toEqual({
        width: 1080,
        height: 760,
        x: 120 + STANDALONE_WINDOW_DEFAULTS.cascadeOffsetPx,
        y: 60 + STANDALONE_WINDOW_DEFAULTS.cascadeOffsetPx,
        centerScreen: false,
      });

      const win3 = resolveNextStandaloneWindowPlacement({
        savedGeometry,
        openAnchors: [
          { x: win1.x!, y: win1.y!, width: 1080, height: 760 },
          { x: win2.x!, y: win2.y!, width: 1080, height: 760 },
        ],
        displays: [PRIMARY_DISPLAY],
      });
      expect(win3).toEqual({
        width: 1080,
        height: 760,
        x: 120 + 2 * STANDALONE_WINDOW_DEFAULTS.cascadeOffsetPx,
        y: 60 + 2 * STANDALONE_WINDOW_DEFAULTS.cascadeOffsetPx,
        centerScreen: false,
      });
    });

    it("cascades by (+28px, +28px) on a negative-X secondary monitor without pulling back to primary", () => {
      const win2 = resolveNextStandaloneWindowPlacement({
        savedGeometry: { width: 1100, height: 780, x: -1600, y: 80 },
        openAnchors: [{ x: -1600, y: 80, width: 1100, height: 780 }],
        displays: [PRIMARY_DISPLAY, LEFT_EXTERNAL_DISPLAY],
      });
      expect(win2).toEqual({
        width: 1100,
        height: 780,
        x: -1600 + 28,
        y: 80 + 28,
        centerScreen: false,
      });
    });

    it("wraps near screen edges and avoids stacking identically on an already-open window", () => {
      const openAnchors = [
        { x: 28, y: 53, width: 1080, height: 760 },
        { x: 360, y: 140, width: 1080, height: 760 },
      ];
      const placed = resolveNextStandaloneWindowPlacement({
        savedGeometry: { width: 1080, height: 760, x: 360, y: 140 },
        openAnchors,
        displays: [PRIMARY_DISPLAY],
      });
      expect(placed.x).not.toBeNull();
      expect(placed.y).not.toBeNull();
      expect(placed.x!).toBeGreaterThanOrEqual(PRIMARY_DISPLAY.availLeft);
      expect(placed.x! + placed.width).toBeLessThanOrEqual(
        PRIMARY_DISPLAY.availLeft + PRIMARY_DISPLAY.availWidth,
      );
      expect(placed.y!).toBeGreaterThanOrEqual(PRIMARY_DISPLAY.availTop);
      expect(placed.y! + placed.height).toBeLessThanOrEqual(
        PRIMARY_DISPLAY.availTop + PRIMARY_DISPLAY.availHeight,
      );
      for (const existing of openAnchors) {
        const stacked =
          Math.abs(existing.x - placed.x!) <= 4 &&
          Math.abs(existing.y - placed.y!) <= 4;
        expect(stacked).toBe(false);
      }

      // Tight display where Window 1 sits right at bottom-right (maxX, maxY)
      const tightPlaced = resolveNextStandaloneWindowPlacement({
        savedGeometry: { width: 1410, height: 850, x: 30, y: 50 },
        openAnchors: [{ x: 30, y: 50, width: 1410, height: 850 }],
        displays: [PRIMARY_DISPLAY],
      });
      expect(
        Math.abs(tightPlaced.x! - 30) <= 4 &&
          Math.abs(tightPlaced.y! - 50) <= 4,
      ).toBe(false);
      expect(tightPlaced.x!).toBeGreaterThanOrEqual(PRIMARY_DISPLAY.availLeft);
      expect(tightPlaced.y!).toBeGreaterThanOrEqual(PRIMARY_DISPLAY.availTop);
    });
  });

  describe("IPC schema validation for persisted sidebar layout (AC1)", () => {
    it("validates NOTE_LOAD optional sidebarWidth/sidebarCollapsed and STANDALONE_LAYOUT_UPDATE", () => {
      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "s-19",
            type: "NOTE_LOAD",
            payload: {
              noteId: 55,
              html: "<p>Hello</p>",
              readOnly: false,
              theme: "dark",
              settings: {},
              windowMode: "standalone",
              sidebarWidth: 320,
              sidebarCollapsed: true,
            },
          },
          "s-19",
        ),
      ).toBe(true);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "s-19",
            type: "NOTE_LOAD",
            payload: {
              noteId: 55,
              html: "<p>Hello</p>",
              readOnly: false,
              theme: "dark",
              settings: {},
              sidebarWidth: "320",
            },
          },
          "s-19",
        ),
      ).toBe(false);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "s-19",
            type: "STANDALONE_LAYOUT_UPDATE",
            payload: {
              sidebarWidth: 312,
              sidebarCollapsed: false,
            },
          },
          "s-19",
        ),
      ).toBe(true);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "s-19",
            type: "STANDALONE_LAYOUT_UPDATE",
            payload: {
              sidebarWidth: Number.NaN,
              sidebarCollapsed: false,
            },
          },
          "s-19",
        ),
      ).toBe(false);
    });
  });

  describe("StandaloneOutlineController silent restore & iframe IPC persistence (AC1)", () => {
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
          <div id="prism-outline-resizer" class="prism-outline-resizer" role="separator" tabindex="0" hidden></div>
          <div class="prism-workspace">
            <header class="prism-toolbar">
              <div class="prism-toolbar-left">
                <button id="prism-sidebar-toggle-btn" type="button" hidden></button>
                <div id="prism-standalone-breadcrumb" hidden>
                  <span id="prism-standalone-title"></span>
                  <span id="prism-standalone-parent-sep" hidden></span>
                  <span id="prism-standalone-parent" hidden></span>
                </div>
              </div>
              <div class="prism-mode-switcher">
                <button type="button" class="prism-mode-btn" data-mode="live" aria-pressed="true">Live</button>
              </div>
              <div class="prism-toolbar-meta">
                <span id="prism-word-stats">0 words</span>
                <span id="prism-save-status" data-state="ready"><span class="prism-status-label">Ready</span></span>
                <button id="prism-popout-btn" type="button">Pop Out</button>
                <button id="prism-native-btn" type="button">Native</button>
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

    it("applies persisted sidebar width & collapsed state silently without firing onLayoutChange", () => {
      const appEl = document.getElementById("prism-notes-app") as HTMLElement;
      const sidebarEl = document.getElementById(
        "prism-outline-sidebar",
      ) as HTMLElement;
      const resizerEl = document.getElementById(
        "prism-outline-resizer",
      ) as HTMLElement;
      const toggleBtn = document.getElementById(
        "prism-sidebar-toggle-btn",
      ) as HTMLButtonElement;
      const onLayoutChange = vi.fn();

      const controller = new StandaloneOutlineController({
        appEl,
        sidebarEl,
        resizerEl,
        toggleButtons: [toggleBtn],
        onSelectHeading: vi.fn(),
        onLayoutChange,
      });
      controller.setEnabled(true);

      controller.applyPersistedLayout({ width: 999, collapsed: true });
      expect(controller.getLayoutState()).toEqual({
        width: STANDALONE_WINDOW_DEFAULTS.sidebarMaxWidth,
        collapsed: true,
      });
      expect(appEl.style.getPropertyValue("--prism-outline-width")).toBe(
        `${STANDALONE_WINDOW_DEFAULTS.sidebarMaxWidth}px`,
      );
      expect(appEl.dataset.outlineCollapsed).toBe("true");
      expect(onLayoutChange).not.toHaveBeenCalled();

      controller.destroy();
    });

    it("restores sidebar layout from NOTE_LOAD without echo and persists subsequent toggle & resize updates", async () => {
      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(10);

      const md = "# Chapter 1\n\n## Section A\n\nContent";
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
              noteId: 909,
              html: encoded.html,
              readOnly: false,
              theme: "dark",
              settings: DEFAULT_SETTINGS,
              windowMode: "standalone",
              noteTitle: "Chapter 1",
              sidebarWidth: 344,
              sidebarCollapsed: true,
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );

      const appEl = document.getElementById("prism-notes-app") as HTMLElement;
      expect(appEl.style.getPropertyValue("--prism-outline-width")).toBe(
        "344px",
      );
      expect(appEl.dataset.outlineCollapsed).toBe("true");

      // Advance past debounce window: restoring layout must NEVER echo STANDALONE_LAYOUT_UPDATE
      await vi.advanceTimersByTimeAsync(300);
      const layoutUpdatesAfterLoad = postedMessages.filter(
        (m) => m.type === "STANDALONE_LAYOUT_UPDATE",
      );
      expect(layoutUpdatesAfterLoad).toHaveLength(0);

      // Expanding sidebar via toggle button immediately persists sidebarCollapsed: false
      const toggleBtn = document.getElementById(
        "prism-sidebar-toggle-btn",
      ) as HTMLButtonElement;
      toggleBtn.click();
      const layoutAfterExpand = postedMessages.filter(
        (
          m,
        ): m is Extract<
          IframeToHostMessage,
          { type: "STANDALONE_LAYOUT_UPDATE" }
        > => m.type === "STANDALONE_LAYOUT_UPDATE",
      );
      expect(layoutAfterExpand).toHaveLength(1);
      expect(layoutAfterExpand[0].payload).toEqual({
        sidebarWidth: 344,
        sidebarCollapsed: false,
      });

      // Resizing sidebar via keyboard ArrowRight (+16px -> 360px) commits immediately
      const resizerEl = document.getElementById(
        "prism-outline-resizer",
      ) as HTMLElement;
      resizerEl.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
      expect(appEl.style.getPropertyValue("--prism-outline-width")).toBe(
        "360px",
      );

      const layoutAfterResize = postedMessages.filter(
        (
          m,
        ): m is Extract<
          IframeToHostMessage,
          { type: "STANDALONE_LAYOUT_UPDATE" }
        > => m.type === "STANDALONE_LAYOUT_UPDATE",
      );
      expect(layoutAfterResize).toHaveLength(2);
      expect(layoutAfterResize[1].payload).toEqual({
        sidebarWidth: 360,
        sidebarCollapsed: false,
      });

      // Continuous pointer drag debounces during move, then flushes on beforeunload / pointerup
      const pointerDown = new MouseEvent("pointerdown", {
        button: 0,
        clientX: 360,
        bubbles: true,
      });
      resizerEl.dispatchEvent(pointerDown);
      window.dispatchEvent(
        new MouseEvent("pointermove", { clientX: 384, bubbles: true }),
      );
      expect(appEl.style.getPropertyValue("--prism-outline-width")).toBe(
        "384px",
      );
      // Not posted immediately during active drag (debounced to avoid pref spam)
      expect(
        postedMessages.filter((m) => m.type === "STANDALONE_LAYOUT_UPDATE"),
      ).toHaveLength(2);

      // Releasing pointer immediately commits the final dragged width
      window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
      const layoutAfterDragEnd = postedMessages.filter(
        (
          m,
        ): m is Extract<
          IframeToHostMessage,
          { type: "STANDALONE_LAYOUT_UPDATE" }
        > => m.type === "STANDALONE_LAYOUT_UPDATE",
      );
      expect(layoutAfterDragEnd).toHaveLength(3);
      expect(layoutAfterDragEnd[2].payload).toEqual({
        sidebarWidth: 384,
        sidebarCollapsed: false,
      });

      // Closing mid-drag flushes any pending debounced width via beforeunload
      resizerEl.dispatchEvent(
        new MouseEvent("pointerdown", {
          button: 0,
          clientX: 384,
          bubbles: true,
        }),
      );
      window.dispatchEvent(
        new MouseEvent("pointermove", { clientX: 400, bubbles: true }),
      );
      window.dispatchEvent(new Event("beforeunload"));
      const layoutAfterUnload = postedMessages.filter(
        (
          m,
        ): m is Extract<
          IframeToHostMessage,
          { type: "STANDALONE_LAYOUT_UPDATE" }
        > => m.type === "STANDALONE_LAYOUT_UPDATE",
      );
      expect(layoutAfterUnload).toHaveLength(4);
      expect(layoutAfterUnload[3].payload).toEqual({
        sidebarWidth: 400,
        sidebarCollapsed: false,
      });
    });
  });
});
