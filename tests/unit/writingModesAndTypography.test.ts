import { Text } from "@codemirror/state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import { encodeNoteHtml } from "../../src/editor/markdown/notePayload";
import { renderMarkdownRawHtml } from "../../src/editor/markdown/renderer";
import { sanitizeHtml } from "../../src/editor/markdown/sanitizer";
import {
  computeTypewriterTargetScrollTop,
  findActiveFocusRange,
} from "../../src/editor/writingModes";
import { BUILTIN_TEMPLATE_IDS } from "../../src/shared/builtinTemplates";
import { IPC_CHANNEL, type HostToIframeMessage } from "../../src/shared/ipc";
import {
  DEFAULT_TYPOGRAPHY,
  TYPOGRAPHY_FONT_PRESETS,
  clampEditorFontSize,
  clampEditorLineHeight,
  clampEditorMaxWidth,
  resolveEditorFontFamilyCss,
  sanitizeFontFamilyPreference,
} from "../../src/shared/typography";
import type { PluginSettings } from "../../src/shared/types";

const BASE_SETTINGS: PluginSettings = {
  defaultViewMode: "live",
  openStandaloneOnDoubleClick: false,
  defaultNewNoteTemplateId: BUILTIN_TEMPLATE_IDS.PAPER_READING,
  syncTemplatesViaZotero: false,
  preserveHighlightColor: true,
  annotationTemplate: "> {{quote}}",
  editorMaxWidth: 800,
  editorFontFamily: "system",
  editorFontSize: 14,
  editorLineHeight: 1.75,
  focusModeDefault: false,
  typewriterModeDefault: false,
};

function makeEncodedNote(markdown: string): { html: string; rawHash: string } {
  return encodeNoteHtml(
    markdown,
    sanitizeHtml(renderMarkdownRawHtml(markdown)),
  );
}

describe("REQ-18: Typora Focus Mode, Typewriter Mode & Theme/Typography Parity", () => {
  describe("Typography presets, validation, and bounds clamping (AC3)", () => {
    it("resolves built-in font presets and safely validates custom CSS font stacks", () => {
      for (const preset of TYPOGRAPHY_FONT_PRESETS) {
        expect(sanitizeFontFamilyPreference(preset.id)).toBe(preset.id);
        expect(resolveEditorFontFamilyCss(preset.id)).toBe(preset.cssFamily);
      }

      // Valid custom font stacks (including CJK and quoted names)
      expect(
        sanitizeFontFamilyPreference('"Charter", "Songti SC", serif'),
      ).toBe('"Charter", "Songti SC", serif');
      expect(resolveEditorFontFamilyCss('"Charter", serif')).toContain(
        '"Charter", serif,',
      );

      // Reject CSS injection attempts & malformed quotes
      expect(sanitizeFontFamilyPreference("Arial; background: red")).toBe(
        DEFAULT_TYPOGRAPHY.editorFontFamily,
      );
      expect(
        sanitizeFontFamilyPreference("url(https://evil.test/font.woff)"),
      ).toBe(DEFAULT_TYPOGRAPHY.editorFontFamily);
      expect(sanitizeFontFamilyPreference("var(--prism-accent)")).toBe(
        DEFAULT_TYPOGRAPHY.editorFontFamily,
      );
      expect(sanitizeFontFamilyPreference('"Unbalanced, serif')).toBe(
        DEFAULT_TYPOGRAPHY.editorFontFamily,
      );
    });

    it("clamps font size, line height, and content max width to safe bounds", () => {
      expect(clampEditorFontSize(8)).toBe(12);
      expect(clampEditorFontSize(42)).toBe(28);
      expect(clampEditorFontSize(17.4)).toBe(17);
      expect(clampEditorFontSize("invalid")).toBe(
        DEFAULT_TYPOGRAPHY.editorFontSize,
      );

      expect(clampEditorLineHeight(0.8)).toBe(1.2);
      expect(clampEditorLineHeight(4.0)).toBe(2.6);
      expect(clampEditorLineHeight("1.85")).toBe(1.85);
      expect(clampEditorLineHeight(NaN)).toBe(
        DEFAULT_TYPOGRAPHY.editorLineHeight,
      );

      expect(clampEditorMaxWidth(300)).toBe(480);
      expect(clampEditorMaxWidth(2400)).toBe(1600);
      expect(clampEditorMaxWidth(920)).toBe(920);
      expect(clampEditorMaxWidth(undefined)).toBe(
        DEFAULT_TYPOGRAPHY.editorMaxWidth,
      );
    });
  });

  describe("Focus Mode active block detection (AC1)", () => {
    it("groups contiguous paragraph lines, whole code fences/quotes, multi-block selections, and blank lines", () => {
      const doc = Text.of([
        "# Heading One",
        "",
        "First line of paragraph.",
        "Second line of same paragraph.",
        "",
        "> Quote line 1",
        "> Quote line 2",
        "",
        "```ts",
        "const a = 1;",
        "```",
      ]);

      // Heading (line 1)
      const h1 = findActiveFocusRange(doc, 2, 2);
      expect(h1.startLine).toBe(1);
      expect(h1.endLine).toBe(1);

      // Blank line (line 2)
      const blankPos = doc.line(2).from;
      const blankRange = findActiveFocusRange(doc, blankPos, blankPos);
      expect(blankRange.startLine).toBe(2);
      expect(blankRange.endLine).toBe(2);

      // Contiguous 2-line paragraph (lines 3-4) illuminated together
      const paraPos = doc.line(3).from + 4;
      const paraRange = findActiveFocusRange(doc, paraPos, paraPos);
      expect(paraRange.startLine).toBe(3);
      expect(paraRange.endLine).toBe(4);

      // Contiguous blockquote (lines 6-7) illuminated together
      const quotePos = doc.line(7).from + 2;
      const quoteRange = findActiveFocusRange(doc, quotePos, quotePos);
      expect(quoteRange.startLine).toBe(6);
      expect(quoteRange.endLine).toBe(7);

      // Fenced code block (lines 9-11) illuminated together
      const codePos = doc.line(10).from + 3;
      const codeRange = findActiveFocusRange(doc, codePos, codePos);
      expect(codeRange.startLine).toBe(9);
      expect(codeRange.endLine).toBe(11);

      // Multi-block selection spanning paragraph and quote keeps both at 100% contrast
      const multiRange = findActiveFocusRange(
        doc,
        doc.line(3).from,
        doc.line(6).to,
      );
      expect(multiRange.startLine).toBe(3);
      expect(multiRange.endLine).toBe(7);
    });
  });

  describe("CodeMirrorEditorAdapter Focus Mode & Typewriter Mode (AC1 & AC2)", () => {
    let container: HTMLDivElement;
    let adapter: CodeMirrorEditorAdapter;

    beforeEach(async () => {
      container = document.createElement("div");
      document.body.appendChild(container);
      adapter = new CodeMirrorEditorAdapter();
      await adapter.mount(container, { mode: "live", theme: "light" });
    });

    afterEach(() => {
      adapter.destroy();
      container.remove();
      vi.useRealTimers();
    });

    it("toggles Focus Mode class and illuminates only the active block lines", () => {
      const md = [
        "Paragraph A line one.",
        "",
        "Paragraph B line one.",
        "Paragraph B line two.",
        "",
        "Paragraph C line one.",
      ].join("\n");
      adapter.resetDocument(md);

      const shell = container.querySelector<HTMLElement>(".prism-editor-shell");
      expect(shell?.classList.contains("is-focus-mode")).toBe(false);

      adapter.setFocusMode(true);
      expect(adapter.isFocusMode()).toBe(true);
      expect(shell?.classList.contains("is-focus-mode")).toBe(true);

      // Caret starts at offset 0 -> only Paragraph A is active
      const activeLinesAtTop = container.querySelectorAll(
        ".cm-line.prism-focus-active",
      );
      expect(activeLinesAtTop).toHaveLength(1);
      expect(activeLinesAtTop[0].textContent).toContain("Paragraph A");

      // Disabling Focus Mode removes class and decorations cleanly
      adapter.setFocusMode(false);
      expect(adapter.isFocusMode()).toBe(false);
      expect(shell?.classList.contains("is-focus-mode")).toBe(false);
      expect(
        container.querySelectorAll(".cm-line.prism-focus-active"),
      ).toHaveLength(0);
    });

    it("illuminates a rendered block widget on click in Focus Mode without unfolding raw Markdown", async () => {
      vi.useFakeTimers();
      const md = [
        "Intro paragraph.",
        "",
        "| A | B |",
        "| --- | --- |",
        "| 1 | 2 |",
      ].join("\n");
      adapter.resetDocument(md);
      adapter.setFocusMode(true);
      await vi.advanceTimersByTimeAsync(20);

      const tableWidget = container.querySelector<HTMLElement>(
        ".prism-live-block-wrap",
      );
      expect(tableWidget).not.toBeNull();
      // Caret is on Intro paragraph, so the rendered table starts dimmed
      expect(tableWidget?.classList.contains("prism-focus-active")).toBe(false);

      // Clicking the rendered table illuminates it while keeping it rendered
      tableWidget?.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, button: 0 }),
      );
      await vi.advanceTimersByTimeAsync(20);
      expect(tableWidget?.classList.contains("prism-focus-active")).toBe(true);
      expect(container.querySelector(".prism-live-block-wrap")).not.toBeNull();
    });

    it("toggles Typewriter Mode class and computes vertical-center target scrollTop", () => {
      const md = Array.from({ length: 20 }, (_, i) => `Line ${i + 1}`).join(
        "\n",
      );
      adapter.resetDocument(md);

      const shell = container.querySelector<HTMLElement>(".prism-editor-shell");
      expect(shell?.classList.contains("is-typewriter-mode")).toBe(false);

      adapter.setTypewriterMode(true);
      expect(adapter.isTypewriterMode()).toBe(true);
      expect(shell?.classList.contains("is-typewriter-mode")).toBe(true);

      // Verify pure vertical centering math with mocked viewport geometry
      const fakeView = {
        state: { doc: { length: 100 } },
        scrollDOM: {
          clientHeight: 600,
          scrollHeight: 2400,
          scrollTop: 0,
          getBoundingClientRect: () => ({ top: 0, height: 600 }),
        },
        contentDOM: document.createElement("div"),
        lineBlockAt: () => ({ top: 800, height: 28 }),
        coordsAtPos: () => null,
      };
      fakeView.contentDOM.style.paddingTop = "260px";

      // lineMid = 260 + 800 + 14 = 1074; target = 1074 - 300 = 774
      const target = computeTypewriterTargetScrollTop(
        fakeView as unknown as Parameters<
          typeof computeTypewriterTargetScrollTop
        >[0],
        50,
      );
      expect(target).toBe(774);

      adapter.setTypewriterMode(false);
      expect(adapter.isTypewriterMode()).toBe(false);
      expect(shell?.classList.contains("is-typewriter-mode")).toBe(false);
    });
  });

  describe("Iframe F8 / F9 shortcuts, status bar toggles, live theme & typography updates", () => {
    beforeEach(() => {
      vi.resetModules();
      vi.useFakeTimers();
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
            <main id="prism-editor-canvas">
              <div id="prism-editor-mount"></div>
              <div id="prism-floating-toc" hidden></div>
            </main>
            <footer id="prism-standalone-statusbar" hidden>
              <div class="prism-statusbar-left">
                <button id="prism-statusbar-sidebar-btn" type="button">Outline</button>
                <button id="prism-focus-mode-btn" class="prism-statusbar-btn prism-writing-mode-btn" type="button" aria-pressed="false"><span>Focus</span></button>
                <button id="prism-typewriter-mode-btn" class="prism-statusbar-btn prism-writing-mode-btn" type="button" aria-pressed="false"><span>Typewriter</span></button>
                <span id="prism-standalone-save-status" data-state="ready"><span class="prism-status-label">Ready</span></span>
              </div>
              <div class="prism-statusbar-right">
                <span id="prism-standalone-stats"></span>
              </div>
            </footer>
          </div>
        </div>
      `;
      window.matchMedia = vi.fn().mockReturnValue({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }) as unknown as typeof window.matchMedia;
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
      document.body.innerHTML = "";
    });

    it("supports F8/F9 shortcuts, status bar toggles, default mode prefs, live THEME_UPDATE, and live typography SETTINGS_UPDATE", async () => {
      vi.spyOn(window, "postMessage").mockImplementation(() => undefined);

      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(20);

      const noteMd = "# Draft\n\nFirst paragraph.\n\nSecond paragraph.";
      const encoded = makeEncodedNote(noteMd);

      // 1. Load note with custom typography & default Focus Mode enabled
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "NOTE_LOAD",
            payload: {
              noteId: 601,
              html: encoded.html,
              readOnly: false,
              theme: "light",
              settings: {
                ...BASE_SETTINGS,
                editorFontFamily: "serif",
                editorFontSize: 16,
                editorLineHeight: 1.9,
                editorMaxWidth: 740,
                focusModeDefault: true,
                typewriterModeDefault: false,
              },
              windowMode: "standalone",
              noteTitle: "Draft",
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );

      const rootStyle = document.documentElement.style;
      const shell = document.querySelector<HTMLElement>(".prism-editor-shell");
      const focusBtn = document.getElementById("prism-focus-mode-btn")!;
      const typewriterBtn = document.getElementById(
        "prism-typewriter-mode-btn",
      )!;

      expect(document.documentElement.dataset.theme).toBe("light");
      expect(rootStyle.getPropertyValue("--prism-font-family")).toContain(
        "Georgia",
      );
      expect(rootStyle.getPropertyValue("--prism-font-size")).toBe("16px");
      expect(rootStyle.getPropertyValue("--prism-line-height")).toBe("1.9");
      expect(rootStyle.getPropertyValue("--prism-max-width")).toBe("740px");
      expect(shell?.classList.contains("is-focus-mode")).toBe(true);
      expect(focusBtn.getAttribute("aria-pressed")).toBe("true");
      expect(focusBtn.classList.contains("is-active")).toBe(true);
      expect(shell?.classList.contains("is-typewriter-mode")).toBe(false);

      // 2. Press F8 to toggle Focus Mode OFF & show crisp toast
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F8", cancelable: true }),
      );
      expect(shell?.classList.contains("is-focus-mode")).toBe(false);
      expect(focusBtn.getAttribute("aria-pressed")).toBe("false");
      expect(
        document.getElementById("prism-writing-mode-toast")?.textContent,
      ).toContain("Focus Mode Off");

      // 3. Press F9 to toggle Typewriter Mode ON
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F9", cancelable: true }),
      );
      expect(shell?.classList.contains("is-typewriter-mode")).toBe(true);
      expect(typewriterBtn.getAttribute("aria-pressed")).toBe("true");
      expect(typewriterBtn.classList.contains("is-active")).toBe(true);
      expect(
        document.getElementById("prism-writing-mode-toast")?.textContent,
      ).toContain("Typewriter Mode On");

      // Status bar click toggles Focus Mode back ON
      focusBtn.click();
      expect(shell?.classList.contains("is-focus-mode")).toBe(true);
      expect(focusBtn.getAttribute("aria-pressed")).toBe("true");

      // 4. Live THEME_UPDATE switches to Dark mode with Zotero surface tokens
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "THEME_UPDATE",
            payload: {
              theme: "dark",
              surfaceColors: {
                bg: "#1e1e1e",
                subtleBg: "#272727",
                border: "rgba(255, 255, 255, 0.09)",
              },
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(rootStyle.getPropertyValue("--prism-bg")).toBe("#1e1e1e");

      // 5. Live SETTINGS_UPDATE applies all 4 typography overrides immediately without overriding explicit user F8/F9 choices
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "SETTINGS_UPDATE",
            payload: {
              settings: {
                ...BASE_SETTINGS,
                editorFontFamily: "cjk-serif",
                editorFontSize: 18,
                editorLineHeight: 2.05,
                editorMaxWidth: 960,
                focusModeDefault: false,
                typewriterModeDefault: false,
              },
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );
      expect(rootStyle.getPropertyValue("--prism-font-family")).toContain(
        "Songti SC",
      );
      expect(rootStyle.getPropertyValue("--prism-font-size")).toBe("18px");
      expect(rootStyle.getPropertyValue("--prism-line-height")).toBe("2.05");
      expect(rootStyle.getPropertyValue("--prism-max-width")).toBe("960px");
      // Explicit user toggle via F8/F9 stays respected for the open window
      expect(shell?.classList.contains("is-focus-mode")).toBe(true);
      expect(shell?.classList.contains("is-typewriter-mode")).toBe(true);
    });
  });
});
