import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FloatingTocController } from "../../src/editor/floatingToc";
import { encodeNoteHtml } from "../../src/editor/markdown/notePayload";
import { renderMarkdownRawHtml } from "../../src/editor/markdown/renderer";
import { sanitizeHtml } from "../../src/editor/markdown/sanitizer";
import { BUILTIN_TEMPLATE_IDS } from "../../src/shared/builtinTemplates";
import { IPC_CHANNEL, type HostToIframeMessage } from "../../src/shared/ipc";
import type { PluginSettings } from "../../src/shared/types";

describe("Notion-Style Right-Edge Mini-Bars & Hover Floating TOC (Main Window)", () => {
  describe("FloatingTocController unit behavior", () => {
    let rootEl: HTMLDivElement;

    beforeEach(() => {
      vi.useFakeTimers();
      document.body.innerHTML = `<div id="prism-floating-toc" class="prism-floating-toc" hidden></div>`;
      rootEl = document.getElementById("prism-floating-toc") as HTMLDivElement;
    });

    afterEach(() => {
      vi.useRealTimers();
      document.body.innerHTML = "";
    });

    it("renders depth-scaled collapsed bars, opens floating TOC on hover, handles smooth hover transfer, and navigates on click", () => {
      const selectSpy = vi.fn();
      const openChangeSpy = vi.fn();
      const toc = new FloatingTocController({
        rootEl,
        onSelectHeading: selectSpy,
        onOpenChange: openChangeSpy,
      });

      // Hidden until enabled AND headings exist
      expect(rootEl.hidden).toBe(true);
      toc.setEnabled(true);
      expect(rootEl.hidden).toBe(true);

      toc.setHeadings([
        { id: "part-1", level: 2, text: "Part 1. Basis", line: 0 },
        { id: "purpose", level: 3, text: "1. Purpose and scope", line: 3 },
        { id: "module", level: 4, text: "7.1 A module", line: 8 },
        { id: "sub", level: 5, text: "Deep detail", line: 12 },
      ]);
      expect(rootEl.hidden).toBe(false);

      // Relative depth bars: H2 -> d0, H3 -> d1, H4 -> d2, H5 -> d3
      const bars = rootEl.querySelectorAll<HTMLElement>(".prism-toc-bar");
      expect(bars).toHaveLength(4);
      expect(bars[0].dataset.depth).toBe("0");
      expect(bars[1].dataset.depth).toBe("1");
      expect(bars[2].dataset.depth).toBe("2");
      expect(bars[3].dataset.depth).toBe("3");
      expect(bars[0].classList.contains("is-active")).toBe(true);

      // Hovering over the collapsed rail opens the floating TOC card
      const rail = rootEl.querySelector<HTMLButtonElement>(".prism-toc-rail")!;
      const popover =
        rootEl.querySelector<HTMLDivElement>(".prism-toc-popover")!;
      rail.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
      expect(toc.isOpen()).toBe(true);
      expect(rootEl.classList.contains("is-open")).toBe(true);
      expect(openChangeSpy).toHaveBeenLastCalledWith(true);

      // Moving pointer from rail onto the floating TOC card keeps it open without closing
      rail.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
      vi.advanceTimersByTime(60);
      popover.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
      vi.advanceTimersByTime(300);
      expect(toc.isOpen()).toBe(true);

      // Clicking a heading jumps and updates both the active item and active collapsed bar
      const items =
        rootEl.querySelectorAll<HTMLButtonElement>(".prism-toc-item");
      expect(items).toHaveLength(4);
      items[2].click();
      expect(selectSpy).toHaveBeenCalledWith("module");
      expect(items[2].classList.contains("is-active")).toBe(true);
      expect(bars[2].classList.contains("is-active")).toBe(true);
      expect(bars[0].classList.contains("is-active")).toBe(false);

      // Leaving the popover closes smoothly after grace delay
      popover.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
      expect(toc.isOpen()).toBe(true);
      vi.advanceTimersByTime(200);
      expect(toc.isOpen()).toBe(false);
      expect(rootEl.classList.contains("is-open")).toBe(false);
      expect(openChangeSpy).toHaveBeenLastCalledWith(false);

      // Escape closes immediately
      rail.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
      expect(toc.isOpen()).toBe(true);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(toc.isOpen()).toBe(false);

      // Disabling (e.g. standalone window mode) hides completely
      toc.setEnabled(false);
      expect(rootEl.hidden).toBe(true);
      toc.destroy();
    });
  });

  describe("Editor iframe integration (embedded vs standalone window)", () => {
    const DEFAULT_SETTINGS: PluginSettings = {
      defaultViewMode: "live",
      openStandaloneOnDoubleClick: false,
      defaultNewNoteTemplateId: BUILTIN_TEMPLATE_IDS.PAPER_READING,
      syncTemplatesViaZotero: false,
      preserveHighlightColor: true,
      annotationTemplate:
        "> {{quote}} [({{citation}}, p. {{page}})]({{pdfLink}})",
      editorMaxWidth: 800,
      editorFontSize: 14,
      focusModeDefault: false,
      typewriterModeDefault: false,
    };

    let postMessageSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      vi.useFakeTimers();
      document.body.innerHTML = `
        <div id="prism-notes-app" class="prism-app">
          <aside id="prism-outline-sidebar" class="prism-outline" hidden></aside>
          <div id="prism-outline-resizer" class="prism-outline-resizer" hidden></div>
          <div class="prism-workspace">
            <header class="prism-toolbar">
              <div class="prism-toolbar-left">
                <button id="prism-sidebar-toggle-btn" type="button" hidden></button>
                <div id="prism-standalone-breadcrumb" hidden>
                  <span id="prism-standalone-title"></span>
                </div>
              </div>
              <div class="prism-toolbar-meta">
                <span id="prism-word-stats">0 words</span>
                <span id="prism-save-status" data-state="ready"><span class="prism-status-label">Ready</span></span>
                <button id="prism-popout-btn" type="button">Pop Out</button>
              </div>
            </header>
            <main id="prism-editor-canvas" class="prism-canvas">
              <div id="prism-editor-mount"></div>
              <div id="prism-floating-toc" class="prism-floating-toc" hidden></div>
            </main>
            <footer id="prism-standalone-statusbar" hidden></footer>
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
        .mockImplementation(() => undefined);
    });

    afterEach(() => {
      postMessageSpy.mockRestore();
      vi.useRealTimers();
      vi.resetModules();
      document.body.innerHTML = "";
    });

    it("shows Notion mini-bars & hover TOC in main embedded window and hides them in standalone window or headingless notes", async () => {
      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(10);

      const md = [
        "# Backend Spec",
        "",
        "## Part 1. Basis",
        "",
        "### 1. Purpose and scope",
        "",
        "Some body prose.",
      ].join("\n");
      const encoded = encodeNoteHtml(
        md,
        sanitizeHtml(renderMarkdownRawHtml(md)),
      );

      // 1. Main embedded window with headings -> floating TOC visible with 3 bars
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "NOTE_LOAD",
            payload: {
              noteId: 88,
              html: encoded.html,
              readOnly: false,
              theme: "dark",
              settings: DEFAULT_SETTINGS,
              windowMode: "embedded",
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );

      const tocRoot = document.getElementById("prism-floating-toc")!;
      expect(tocRoot.hidden).toBe(false);
      expect(tocRoot.querySelectorAll(".prism-toc-bar")).toHaveLength(3);
      expect(tocRoot.querySelectorAll(".prism-toc-item")).toHaveLength(3);

      // Hovering over the rail pops open the floating TOC card
      const rail = tocRoot.querySelector<HTMLButtonElement>(".prism-toc-rail")!;
      rail.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
      expect(tocRoot.classList.contains("is-open")).toBe(true);

      // 2. Switching to a headingless note hides the mini-bars cleanly
      const plainMd = "Just a quick paragraph without headings.";
      const plainEncoded = encodeNoteHtml(
        plainMd,
        sanitizeHtml(renderMarkdownRawHtml(plainMd)),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "NOTE_LOAD",
            payload: {
              noteId: 89,
              html: plainEncoded.html,
              readOnly: false,
              theme: "dark",
              settings: DEFAULT_SETTINGS,
              windowMode: "embedded",
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );
      expect(tocRoot.hidden).toBe(true);

      // 3. Loading a headed note in standalone mode keeps floating TOC hidden (left sidebar is used instead)
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "NOTE_LOAD",
            payload: {
              noteId: 88,
              html: encoded.html,
              readOnly: false,
              theme: "dark",
              settings: DEFAULT_SETTINGS,
              windowMode: "standalone",
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );
      expect(tocRoot.hidden).toBe(true);
      expect(document.getElementById("prism-outline-sidebar")?.hidden).toBe(
        false,
      );
    });
  });
});
