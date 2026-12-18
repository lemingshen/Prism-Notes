import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { BUILTIN_TEMPLATE_IDS } from "../../src/shared/builtinTemplates";
import {
  IPC_CHANNEL,
  type HostToIframeMessage,
  type IframeToHostMessage,
} from "../../src/shared/ipc";
import { buildMarkdownTableSnippet } from "../../src/editor/markdown/formatCommands";
import type { PluginSettings } from "../../src/shared/types";

describe("Markdown Formatting Ribbon & Interactive Syntax Hints", () => {
  it("builds cleanly formatted GFM tables clamped to valid row/col bounds", () => {
    const t = buildMarkdownTableSnippet(2, 3);
    expect(t.markdown).toBe(
      "| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n|   |   |   |\n|   |   |   |",
    );
    expect(t.markdown.slice(t.selectionStart, t.selectionEnd)).toBe("Column 1");

    const clamped = buildMarkdownTableSnippet(0, 1);
    expect(clamped.markdown.split("\n").length).toBe(3); // header + sep + 1 row
    expect(clamped.markdown).toContain("| Column 1 | Column 2 |");
  });

  describe("Editor Formatting Bar, Heading/Table Pickers & Hints Popover", () => {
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

    const postedMessages: IframeToHostMessage[] = [];
    let postMessageSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      vi.useFakeTimers();
      postedMessages.length = 0;
      window.localStorage.clear();
      document.body.innerHTML = `
        <div id="prism-notes-app">
          <span id="prism-word-stats">0 words</span>
          <span id="prism-save-status" data-state="ready">
            <span class="prism-status-label">Ready</span>
          </span>
          <button id="prism-format-toggle-btn" type="button" aria-pressed="true">Aa</button>
          <button id="prism-templates-btn" type="button" aria-expanded="false">Templates</button>
          <button id="prism-save-template-btn" type="button" aria-expanded="false">Save Template</button>
          <button id="prism-native-btn" type="button">Native</button>
          <div id="prism-format-bar" class="prism-format-bar" role="toolbar"></div>
          <div id="prism-editor-mount"></div>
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
      window.localStorage.clear();
      document.body.innerHTML = "";
    });

    function getMountedView(): EditorView {
      const cmEl = document.querySelector<HTMLElement>(".cm-editor");
      expect(cmEl).not.toBeNull();
      const view = EditorView.findFromDOM(cmEl!);
      expect(view).not.toBeNull();
      return view!;
    }

    function loadNote(html: string, readOnly = false, noteId = 700): void {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "NOTE_LOAD",
            payload: {
              noteId,
              html,
              readOnly,
              theme: "dark",
              settings: DEFAULT_SETTINGS,
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );
    }

    it("applies inline formatting, headings, lists, undo/redo, and updates live active button states", async () => {
      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(10);
      loadNote("<p>Hello world</p>");

      const view = getMountedView();
      const undoBtn = document.querySelector<HTMLButtonElement>(
        '[data-format-action="undo"]',
      )!;
      const redoBtn = document.querySelector<HTMLButtonElement>(
        '[data-format-action="redo"]',
      )!;
      const boldBtn = document.querySelector<HTMLButtonElement>(
        '[data-format-action="bold"]',
      )!;
      const highlightBtn = document.querySelector<HTMLButtonElement>(
        '[data-format-action="highlight"]',
      )!;
      const taskBtn = document.querySelector<HTMLButtonElement>(
        '[data-format-action="taskList"]',
      )!;
      const headingBtn = document.getElementById(
        "prism-fmt-heading-btn",
      ) as HTMLButtonElement;

      expect(undoBtn.disabled).toBe(true);
      expect(redoBtn.disabled).toBe(true);

      // Select "world" and click Bold
      const doc = view.state.doc.toString();
      const worldStart = doc.indexOf("world");
      view.dispatch({
        selection: { anchor: worldStart, head: worldStart + 5 },
      });
      boldBtn.click();
      expect(view.state.doc.toString()).toContain("**world**");
      expect(boldBtn.classList.contains("is-active")).toBe(true);
      expect(undoBtn.disabled).toBe(false);

      // Undo reverts bold and enables Redo
      undoBtn.click();
      expect(view.state.doc.toString()).not.toContain("**world**");
      expect(redoBtn.disabled).toBe(false);

      // Redo restores bold
      redoBtn.click();
      expect(view.state.doc.toString()).toContain("**world**");

      // Click Heading dropdown -> select Heading 2
      headingBtn.click();
      const h2Opt = document.querySelector<HTMLButtonElement>(
        '.prism-fmt-heading-opt[data-heading-level="2"]',
      )!;
      h2Opt.click();
      expect(view.state.doc.toString()).toMatch(/^## /);
      expect(headingBtn.textContent).toContain("H2");
      expect(headingBtn.classList.contains("is-active")).toBe(true);

      // Highlight wraps selection with <mark>
      const helloIdx = view.state.doc.toString().indexOf("Hello");
      view.dispatch({
        selection: { anchor: helloIdx, head: helloIdx + 5 },
      });
      highlightBtn.click();
      expect(view.state.doc.toString()).toContain("<mark>Hello</mark>");
      expect(highlightBtn.classList.contains("is-active")).toBe(true);

      // Task list toggles cleanly on/off
      taskBtn.click();
      expect(view.state.doc.toString()).toContain("- [ ] ");
      expect(taskBtn.classList.contains("is-active")).toBe(true);
      taskBtn.click();
      expect(view.state.doc.toString()).not.toContain("- [ ] ");
    });

    it("inserts custom R×C tables via interactive Table Grid Picker and supports clickable Markdown Hints + /template", async () => {
      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(10);
      loadNote("");

      const view = getMountedView();

      // Open Table Size Grid Picker and select 4 cols × 3 rows
      const tableBtn = document.getElementById(
        "prism-fmt-table-btn",
      ) as HTMLButtonElement;
      tableBtn.click();
      const cell = document.querySelector<HTMLButtonElement>(
        '.prism-fmt-table-cell[data-row="3"][data-col="4"]',
      )!;
      cell.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      expect(
        document.getElementById("prism-fmt-table-readout")?.textContent,
      ).toContain("4 cols × 3 rows");
      cell.click();

      const afterTable = view.state.doc.toString();
      expect(afterTable).toContain(
        "| Column 1 | Column 2 | Column 3 | Column 4 |",
      );
      expect(document.getElementById("prism-fmt-table-popover")).toBeNull();

      // Open Markdown Hints popover and click "Display Math" to insert $$ block
      const hintsBtn = document.getElementById(
        "prism-md-hints-btn",
      ) as HTMLButtonElement;
      hintsBtn.click();
      expect(document.getElementById("prism-md-hints-popover")).not.toBeNull();

      const mathHint = document.querySelector<HTMLButtonElement>(
        '[data-hint-action="mathBlock"]',
      )!;
      mathHint.click();
      expect(view.state.doc.toString()).toContain("$$\nE = mc^2\n$$");
      expect(document.getElementById("prism-md-hints-popover")).toBeNull();

      // Clicking /template inside Markdown Hints opens the REQ-11 Quick Picker
      hintsBtn.click();
      const tplHint = document.querySelector<HTMLButtonElement>(
        '[data-hint-action="templatePicker"]',
      )!;
      tplHint.click();
      expect(document.querySelector(".prism-tpl-picker")).not.toBeNull();
    });

    it("collapses/expands formatting bar with persistence and disables edit buttons in read-only notes while keeping Hints readable", async () => {
      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(10);
      loadNote("<p>Locked note</p>", true);

      const boldBtn = document.querySelector<HTMLButtonElement>(
        '[data-format-action="bold"]',
      )!;
      const hintsBtn = document.getElementById(
        "prism-md-hints-btn",
      ) as HTMLButtonElement;
      expect(boldBtn.disabled).toBe(true);
      expect(hintsBtn.disabled).toBe(false);

      // Hints popover opens in read-only mode without clickable mutation buttons
      hintsBtn.click();
      expect(document.getElementById("prism-md-hints-popover")).not.toBeNull();
      expect(
        document.querySelectorAll(".prism-md-hints-row.is-clickable").length,
      ).toBe(0);

      // Escape closes Hints popover
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      expect(document.getElementById("prism-md-hints-popover")).toBeNull();

      // Collapse button hides format bar and updates Aa toggle & localStorage
      const formatBar = document.getElementById("prism-format-bar")!;
      const toggleBtn = document.getElementById(
        "prism-format-toggle-btn",
      ) as HTMLButtonElement;
      (
        document.getElementById("prism-fmt-collapse-btn") as HTMLButtonElement
      ).click();
      expect(formatBar.hidden).toBe(true);
      expect(toggleBtn.getAttribute("aria-pressed")).toBe("false");
      expect(
        window.localStorage.getItem("prism-notes-format-bar-collapsed"),
      ).toBe("1");

      // Clicking Aa toggle brings the formatting bar right back
      toggleBtn.click();
      expect(formatBar.hidden).toBe(false);
      expect(toggleBtn.getAttribute("aria-pressed")).toBe("true");
    });

    it("tracks horizontal scroll overflow fades and pans on vertical wheel over narrow formatting bar", async () => {
      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(10);

      const scrollEl = document.querySelector<HTMLElement>(
        ".prism-format-scroll",
      )!;
      expect(scrollEl).not.toBeNull();

      Object.defineProperty(scrollEl, "scrollWidth", {
        value: 640,
        configurable: true,
      });
      Object.defineProperty(scrollEl, "clientWidth", {
        value: 320,
        configurable: true,
      });
      scrollEl.scrollLeft = 0;
      scrollEl.dispatchEvent(new Event("scroll"));
      expect(scrollEl.dataset.scrollFade).toBe("right");

      // Vertical wheel translates smoothly into horizontal ribbon pan
      const wheelEvt = new WheelEvent("wheel", {
        deltaY: 80,
        deltaX: 0,
        cancelable: true,
      });
      scrollEl.dispatchEvent(wheelEvt);
      expect(wheelEvt.defaultPrevented).toBe(true);
      expect(scrollEl.scrollLeft).toBe(80);

      scrollEl.dispatchEvent(new Event("scroll"));
      expect(scrollEl.dataset.scrollFade).toBe("both");

      scrollEl.scrollLeft = 320;
      scrollEl.dispatchEvent(new Event("scroll"));
      expect(scrollEl.dataset.scrollFade).toBe("left");
    });
  });
});
