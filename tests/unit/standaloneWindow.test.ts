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
  clampSidebarWidth,
  computeCascadedWindowPosition,
  computeNoteDocumentStats,
  createStandaloneWindowRegistry,
  deriveNoteTitleFromMarkdown,
  formatStandaloneStatsLabel,
  formatStandaloneWindowTitle,
  type StandaloneSessionHandle,
} from "../../src/shared/standaloneWindowRegistry";
import type { PluginSettings } from "../../src/shared/types";

describe("REQ-14: Typora-Style Detached Standalone Note Window", () => {
  describe("Multi-window deduplication registry & cascade positioning (AC3)", () => {
    interface FakeSession extends StandaloneSessionHandle {
      id: string;
      alive: boolean;
      focusCount: number;
    }

    function makeSession(noteId: number, id: string): FakeSession {
      return {
        noteId,
        id,
        alive: true,
        focusCount: 0,
        isAlive() {
          return this.alive;
        },
        focus() {
          this.focusCount += 1;
        },
      };
    }

    it("allows multiple distinct notes open simultaneously and focuses existing window on re-open", () => {
      const registry = createStandaloneWindowRegistry<FakeSession>();

      const r1 = registry.openOrFocus(101, () => makeSession(101, "win-a"));
      expect(r1.action).toBe("created");
      expect(r1.session?.id).toBe("win-a");
      expect(registry.size()).toBe(1);

      const r2 = registry.openOrFocus(202, () => makeSession(202, "win-b"));
      expect(r2.action).toBe("created");
      expect(r2.session?.id).toBe("win-b");
      expect(registry.size()).toBe(2);

      // Re-opening note 101 must focus win-a instead of creating a duplicate
      const createDuplicateSpy = vi.fn(() => makeSession(101, "win-dup"));
      const r1Again = registry.openOrFocus(101, createDuplicateSpy);
      expect(r1Again.action).toBe("focused");
      expect(r1Again.session?.id).toBe("win-a");
      expect(r1Again.session?.focusCount).toBe(1);
      expect(createDuplicateSpy).not.toHaveBeenCalled();
      expect(registry.size()).toBe(2);

      // Closing win-a cleanly prunes dead session so re-opening creates fresh window
      r1.session!.alive = false;
      const r1Fresh = registry.openOrFocus(101, () =>
        makeSession(101, "win-a-new"),
      );
      expect(r1Fresh.action).toBe("created");
      expect(r1Fresh.session?.id).toBe("win-a-new");
      expect(registry.size()).toBe(2);

      // Unregister with stale session reference does not remove newer session
      expect(registry.unregister(101, r1.session!)).toBe(false);
      expect(registry.has(101)).toBe(true);
      expect(registry.unregister(101, r1Fresh.session!)).toBe(true);
      expect(registry.size()).toBe(1);
    });

    it("cascades multiple simultaneous windows by +28px and clamps inside screen bounds", () => {
      const pos = computeCascadedWindowPosition({ x: 100, y: 80 }, 1, {
        availLeft: 0,
        availTop: 0,
        availWidth: 1920,
        availHeight: 1080,
        width: 1080,
        height: 760,
      });
      expect(pos).toEqual({
        x: 100 + STANDALONE_WINDOW_DEFAULTS.cascadeOffsetPx,
        y: 80 + STANDALONE_WINDOW_DEFAULTS.cascadeOffsetPx,
      });

      // Near right/bottom edge wraps cleanly back within screen bounds
      const clamped = computeCascadedWindowPosition({ x: 900, y: 400 }, 2, {
        availLeft: 0,
        availTop: 0,
        availWidth: 1440,
        availHeight: 900,
        width: 1080,
        height: 760,
      });
      expect(clamped).not.toBeNull();
      expect(clamped!.x).toBeGreaterThanOrEqual(0);
      expect(clamped!.x).toBeLessThanOrEqual(1440 - 1080);
      expect(clamped!.y).toBeGreaterThanOrEqual(0);
      expect(clamped!.y).toBeLessThanOrEqual(900 - 760);
    });
  });

  describe("Document stats, window title derivation, and IPC validation", () => {
    it("computes accurate word count (Latin + CJK), character count, and reading time", () => {
      expect(computeNoteDocumentStats("")).toEqual({
        words: 0,
        chars: 0,
        readingMinutes: 0,
      });
      expect(formatStandaloneStatsLabel(computeNoteDocumentStats(""))).toBe(
        "0 words · 0 chars · < 1 min read",
      );

      const mixed = "Transformer 架构研究 notes";
      const mixedStats = computeNoteDocumentStats(mixed);
      // 2 Latin words ("Transformer", "notes") + 4 CJK chars ("架", "构", "研", "究")
      expect(mixedStats.words).toBe(6);
      expect(mixedStats.chars).toBe(mixed.length);
      expect(mixedStats.readingMinutes).toBe(1);

      const longText = Array.from({ length: 450 }, () => "word").join(" ");
      const longStats = computeNoteDocumentStats(longText);
      expect(longStats.words).toBe(450);
      expect(longStats.readingMinutes).toBe(3);
      expect(formatStandaloneStatsLabel(longStats)).toContain("450 words");
      expect(formatStandaloneStatsLabel(longStats)).toContain("3 min read");
    });

    it("derives crisp window titles from headings/first line and formats parent context", () => {
      expect(
        deriveNoteTitleFromMarkdown(
          "# **Attention** Is [All You Need](https://arxiv.org)\n\nBody text",
        ),
      ).toBe("Attention Is All You Need");
      expect(deriveNoteTitleFromMarkdown("", "Fallback Note")).toBe(
        "Fallback Note",
      );
      expect(deriveNoteTitleFromMarkdown("   ")).toBe("Untitled Note");

      expect(
        formatStandaloneWindowTitle("Method Notes", "Vaswani et al. (2017)"),
      ).toBe("Method Notes — Vaswani et al. (2017) · Prism Notes");
      expect(formatStandaloneWindowTitle("Same Title", "same title")).toBe(
        "Same Title — Prism Notes",
      );
    });

    it("clamps sidebar width within ergonomic bounds and validates new standalone IPC schemas", () => {
      expect(clampSidebarWidth(100)).toBe(
        STANDALONE_WINDOW_DEFAULTS.sidebarMinWidth,
      );
      expect(clampSidebarWidth(600)).toBe(
        STANDALONE_WINDOW_DEFAULTS.sidebarMaxWidth,
      );
      expect(clampSidebarWidth(310)).toBe(310);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "s-1",
            type: "NOTE_LOAD",
            payload: {
              noteId: 12,
              html: "<p>Hi</p>",
              readOnly: false,
              theme: "dark",
              settings: {},
              windowMode: "standalone",
              noteTitle: "My Note",
              parentTitle: "Paper A",
            },
          },
          "s-1",
        ),
      ).toBe(true);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "s-1",
            type: "SETTINGS_UPDATE",
            payload: { settings: { editorMaxWidth: 920 } },
          },
          "s-1",
        ),
      ).toBe(true);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "s-1",
            type: "NOTE_DELETED",
            payload: { noteId: 12 },
          },
          "s-1",
        ),
      ).toBe(true);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "s-1",
            type: "WINDOW_TITLE_UPDATE",
            payload: { noteId: 12, title: "Updated Heading" },
          },
          "s-1",
        ),
      ).toBe(true);
    });
  });

  describe("Collapsible, drag-resizable Left Outline Sidebar controller (AC2)", () => {
    let appEl: HTMLDivElement;
    let sidebarEl: HTMLElement;
    let resizerEl: HTMLDivElement;
    let toggleBtn: HTMLButtonElement;

    beforeEach(() => {
      document.body.innerHTML = `
        <div id="app" class="prism-app">
          <aside id="sidebar" class="prism-outline" hidden></aside>
          <div id="resizer" class="prism-outline-resizer" role="separator" tabindex="0" hidden></div>
          <button id="toggle" type="button"></button>
        </div>
      `;
      appEl = document.getElementById("app") as HTMLDivElement;
      sidebarEl = document.getElementById("sidebar") as HTMLElement;
      resizerEl = document.getElementById("resizer") as HTMLDivElement;
      toggleBtn = document.getElementById("toggle") as HTMLButtonElement;
    });

    afterEach(() => {
      document.body.innerHTML = "";
    });

    it("renders empty state, nested headings, click navigation, collapse toggle, and keyboard/double-click resizing", () => {
      const selectSpy = vi.fn();
      const layoutSpy = vi.fn();
      const controller = new StandaloneOutlineController({
        appEl,
        sidebarEl,
        resizerEl,
        toggleButtons: [toggleBtn],
        onSelectHeading: selectSpy,
        onLayoutChange: layoutSpy,
      });

      // Hidden when disabled (embedded mode)
      expect(sidebarEl.hidden).toBe(true);
      expect(resizerEl.hidden).toBe(true);

      // Enable standalone mode -> shows sidebar & empty state
      controller.setEnabled(true);
      expect(sidebarEl.hidden).toBe(false);
      expect(resizerEl.hidden).toBe(false);
      expect(sidebarEl.textContent).toContain("No headings yet");

      // Render nested headings and click one to jump
      controller.setHeadings([
        { id: "intro", level: 1, text: "Introduction", line: 0 },
        { id: "methods", level: 2, text: "Methodology", line: 5 },
      ]);
      const items = sidebarEl.querySelectorAll<HTMLButtonElement>(
        ".prism-outline-item",
      );
      expect(items).toHaveLength(2);
      items[1].click();
      expect(selectSpy).toHaveBeenCalledWith("methods");
      expect(items[1].classList.contains("is-active")).toBe(true);

      // Keyboard resize on separator + double-click reset
      const startWidth = controller.getWidth();
      resizerEl.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
      expect(controller.getWidth()).toBe(startWidth + 16);
      resizerEl.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      expect(controller.getWidth()).toBe(
        STANDALONE_WINDOW_DEFAULTS.sidebarWidth,
      );

      // Collapse / expand via button and Cmd/Ctrl+Shift+L
      toggleBtn.click();
      expect(controller.isCollapsed()).toBe(true);
      expect(sidebarEl.classList.contains("is-collapsed")).toBe(true);
      expect(resizerEl.hidden).toBe(true);

      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "L",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
        }),
      );
      expect(controller.isCollapsed()).toBe(false);
      expect(layoutSpy).toHaveBeenCalled();
      controller.destroy();
    });
  });

  describe("Editor iframe embedded Pop-Out trigger & standalone Typora chrome (AC1 & AC2)", () => {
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
                <button type="button" class="prism-mode-btn" data-mode="split" aria-pressed="false">Split</button>
                <button type="button" class="prism-mode-btn" data-mode="source" aria-pressed="false">Source</button>
              </div>
              <div class="prism-toolbar-meta">
                <span id="prism-word-stats">0 words</span>
                <span id="prism-save-status" data-state="ready"><span class="prism-status-label">Ready</span></span>
                <button id="prism-popout-btn" type="button">Pop Out</button>
                <button id="prism-native-btn" type="button">Native</button>
              </div>
            </header>
            <div id="prism-deleted-banner" hidden>
              <button id="prism-deleted-copy-btn" type="button">Copy</button>
            </div>
            <main id="prism-editor-canvas">
              <div id="prism-editor-mount"></div>
            </main>
            <footer id="prism-standalone-statusbar" hidden>
              <button id="prism-statusbar-sidebar-btn" type="button">Outline</button>
              <span id="prism-standalone-save-status" data-state="ready"><span class="prism-status-label">Ready</span></span>
              <span id="prism-standalone-stats"></span>
              <div class="prism-mode-switcher prism-statusbar-mode-switcher">
                <button type="button" class="prism-mode-btn" data-mode="live" aria-pressed="true">Live</button>
                <button type="button" class="prism-mode-btn" data-mode="split" aria-pressed="false">Split</button>
                <button type="button" class="prism-mode-btn" data-mode="source" aria-pressed="false">Source</button>
              </div>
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

    it("posts OPEN_STANDALONE_WINDOW from embedded Pop Out button and renders full Typora chrome in standalone mode", async () => {
      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(10);

      const md =
        "# Literature Notes\n\n## Core Findings\n\nTransformers scale smoothly across datasets.";
      const encoded = encodeNoteHtml(
        md,
        sanitizeHtml(renderMarkdownRawHtml(md)),
      );

      // 1. Embedded mode: Pop Out button is visible and triggers OPEN_STANDALONE_WINDOW
      const embeddedLoad: HostToIframeMessage = {
        channel: IPC_CHANNEL,
        instanceId: "default",
        type: "NOTE_LOAD",
        payload: {
          noteId: 303,
          html: encoded.html,
          readOnly: false,
          theme: "light",
          settings: DEFAULT_SETTINGS,
          windowMode: "embedded",
        },
      };
      window.dispatchEvent(
        new MessageEvent("message", { data: embeddedLoad, source: null }),
      );

      const popoutBtn = document.getElementById(
        "prism-popout-btn",
      ) as HTMLButtonElement;
      expect(popoutBtn.hidden).toBe(false);
      expect(
        document.getElementById("prism-standalone-statusbar")?.hidden,
      ).toBe(true);
      expect(document.getElementById("prism-outline-sidebar")?.hidden).toBe(
        true,
      );

      popoutBtn.click();
      const openMsg = postedMessages.find(
        (
          m,
        ): m is Extract<
          IframeToHostMessage,
          { type: "OPEN_STANDALONE_WINDOW" }
        > => m.type === "OPEN_STANDALONE_WINDOW",
      );
      expect(openMsg?.payload.noteId).toBe(303);

      // 2. Standalone mode: activates Typora two-pane chrome, outline, breadcrumb, max-width, bottom statusbar, and title sync
      const standaloneLoad: HostToIframeMessage = {
        channel: IPC_CHANNEL,
        instanceId: "default",
        type: "NOTE_LOAD",
        payload: {
          noteId: 303,
          html: encoded.html,
          readOnly: false,
          theme: "dark",
          settings: DEFAULT_SETTINGS,
          windowMode: "standalone",
          noteTitle: "Literature Notes",
          parentTitle: "Attention Is All You Need",
        },
      };
      window.dispatchEvent(
        new MessageEvent("message", { data: standaloneLoad, source: null }),
      );

      expect(
        document.getElementById("prism-notes-app")?.dataset.windowMode,
      ).toBe("standalone");
      expect(popoutBtn.hidden).toBe(true);
      expect(document.getElementById("prism-outline-sidebar")?.hidden).toBe(
        false,
      );
      expect(
        document.getElementById("prism-standalone-statusbar")?.hidden,
      ).toBe(false);
      expect(
        document.getElementById("prism-standalone-title")?.textContent,
      ).toBe("Literature Notes");
      expect(
        document.getElementById("prism-standalone-parent")?.textContent,
      ).toBe("Attention Is All You Need");
      expect(
        document.documentElement.style.getPropertyValue("--prism-max-width"),
      ).toBe("840px");
      expect(
        document.getElementById("prism-standalone-stats")?.textContent,
      ).toContain("words");
      expect(
        document.getElementById("prism-standalone-stats")?.textContent,
      ).toContain("chars");
      expect(
        document.getElementById("prism-standalone-stats")?.textContent,
      ).toContain("min read");
      expect(
        document.querySelectorAll("#prism-outline-sidebar .prism-outline-item")
          .length,
      ).toBe(2);
      expect(
        document.getElementById("prism-notes-app")?.dataset.outlineCollapsed,
      ).toBe("false");
      expect(
        document
          .querySelector("#prism-outline-sidebar .prism-outline-item")
          ?.classList.contains("is-active"),
      ).toBe(true);

      // Live SETTINGS_UPDATE updates --prism-max-width & --prism-font-size immediately
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "SETTINGS_UPDATE",
            payload: {
              settings: {
                ...DEFAULT_SETTINGS,
                editorMaxWidth: 960,
                editorFontSize: 16,
              },
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );
      expect(
        document.documentElement.style.getPropertyValue("--prism-max-width"),
      ).toBe("960px");
      expect(
        document.documentElement.style.getPropertyValue("--prism-font-size"),
      ).toBe("16px");

      // Bottom statusbar mode switcher toggles view mode cleanly
      const statusbarSplitBtn = document.querySelector<HTMLButtonElement>(
        ".prism-statusbar-mode-switcher .prism-mode-btn[data-mode='split']",
      );
      statusbarSplitBtn?.click();
      expect(statusbarSplitBtn?.getAttribute("aria-pressed")).toBe("true");

      // WINDOW_TITLE_UPDATE was sent for the standalone window
      const titleMsg = postedMessages.find(
        (
          m,
        ): m is Extract<IframeToHostMessage, { type: "WINDOW_TITLE_UPDATE" }> =>
          m.type === "WINDOW_TITLE_UPDATE",
      );
      expect(titleMsg?.payload).toEqual({
        noteId: 303,
        title: "Literature Notes",
      });

      // NOTE_DELETED shows non-destructive recovery banner
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "NOTE_DELETED",
            payload: { noteId: 303 },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );
      expect(document.getElementById("prism-deleted-banner")?.hidden).toBe(
        false,
      );
    });
  });
});
