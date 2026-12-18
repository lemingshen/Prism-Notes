import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import {
  BUILTIN_TEMPLATE_IDS,
  createBuiltinTemplates,
} from "../../src/shared/builtinTemplates";
import {
  IPC_CHANNEL,
  type HostToIframeMessage,
  type IframeToHostMessage,
} from "../../src/shared/ipc";
import {
  detectTemplateSlashTrigger,
  fuzzyMatchText,
  isEmptyNoteHtml,
  searchTemplatesFuzzy,
} from "../../src/shared/templateSearch";
import type { NoteTemplate, PluginSettings } from "../../src/shared/types";

describe("REQ-11: Fuzzy template search & /template slash trigger", () => {
  describe("fuzzyMatchText & searchTemplatesFuzzy", () => {
    it("ranks exact prefix, word-boundary substring, and acronym subsequence accurately", () => {
      const prefix = fuzzyMatchText("paper", "Paper Reading Note");
      const midWord = fuzzyMatchText("paper", "Academic Paper Outline");
      const acronym = fuzzyMatchText("prn", "Paper Reading Note");
      const miss = fuzzyMatchText("zzzz", "Paper Reading Note");

      expect(prefix.matched).toBe(true);
      expect(prefix.indices).toEqual([0, 1, 2, 3, 4]);
      expect(midWord.matched).toBe(true);
      expect(acronym.matched).toBe(true);
      expect(acronym.indices).toEqual([0, 6, 14]);
      expect(prefix.score).toBeGreaterThan(midWord.score);
      expect(midWord.score).toBeGreaterThan(acronym.score);
      expect(miss.matched).toBe(false);
    });

    it("ranks matching templates across name, category, and description while preserving pool order for empty queries", () => {
      const templates = createBuiltinTemplates();

      const all = searchTemplatesFuzzy(templates, "");
      expect(all.map((m) => m.template.id)).toEqual(templates.map((t) => t.id));

      const rfcMatches = searchTemplatesFuzzy(templates, "rfc");
      expect(rfcMatches.length).toBeGreaterThan(0);
      expect(rfcMatches[0].template.id).toBe(
        BUILTIN_TEMPLATE_IDS.ARCHITECTURE_RFC,
      );
      expect(rfcMatches[0].nameIndices.length).toBe(3);

      const acronymMatches = searchTemplatesFuzzy(templates, "prn");
      expect(
        acronymMatches.some(
          (m) => m.template.id === BUILTIN_TEMPLATE_IDS.PAPER_READING,
        ),
      ).toBe(true);

      const categoryMatches = searchTemplatesFuzzy(templates, "Synthesis");
      expect(categoryMatches.length).toBeGreaterThan(0);
      expect(categoryMatches[0].template.category).toBe("Synthesis");
    });
  });

  describe("detectTemplateSlashTrigger", () => {
    it("detects /template and /tpl at start of line, after whitespace, and with inline queries", () => {
      expect(detectTemplateSlashTrigger("/template", 9)).toEqual({
        fromOffsetInLine: 0,
        toOffsetInLine: 9,
        query: "",
      });
      expect(detectTemplateSlashTrigger("/tpl", 4)).toEqual({
        fromOffsetInLine: 0,
        toOffsetInLine: 4,
        query: "",
      });
      expect(detectTemplateSlashTrigger("/template cornell", 17)).toEqual({
        fromOffsetInLine: 0,
        toOffsetInLine: 17,
        query: "cornell",
      });
      expect(detectTemplateSlashTrigger("- /template rfc", 15)).toEqual({
        fromOffsetInLine: 2,
        toOffsetInLine: 15,
        query: "rfc",
      });
      expect(detectTemplateSlashTrigger("> /template", 11)).toEqual({
        fromOffsetInLine: 2,
        toOffsetInLine: 11,
        query: "",
      });
    });

    it("ignores URLs, file paths, and non-matching slash commands", () => {
      expect(
        detectTemplateSlashTrigger("https://example.com/template", 28),
      ).toBeNull();
      expect(detectTemplateSlashTrigger("src/shared/template", 19)).toBeNull();
      expect(detectTemplateSlashTrigger("/templat", 8)).toBeNull();
      expect(detectTemplateSlashTrigger("/templates", 10)).toBeNull();
    });
  });

  describe("isEmptyNoteHtml (REQ-11 AC2 default template auto-apply guard)", () => {
    it("recognizes empty Zotero wrapper HTML while treating real content and media as non-empty", () => {
      expect(isEmptyNoteHtml("")).toBe(true);
      expect(isEmptyNoteHtml("   \n\t  ")).toBe(true);
      expect(
        isEmptyNoteHtml('<div data-schema-version="9"><p><br></p></div>'),
      ).toBe(true);
      expect(isEmptyNoteHtml("<p>&nbsp;</p>")).toBe(true);

      expect(isEmptyNoteHtml("<p>Existing thought</p>")).toBe(false);
      expect(
        isEmptyNoteHtml('<p><img src="zotero://note-image/AB12" /></p>'),
      ).toBe(false);
      expect(isEmptyNoteHtml("<hr />")).toBe(false);
      expect(
        isEmptyNoteHtml(
          '<div class="zotero-mdnote-root" data-md-raw="e30="></div>',
        ),
      ).toBe(false);
    });
  });

  describe("Editor Quick Picker & /template slash insertion workflow", () => {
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

    const customTemplates: NoteTemplate[] = [
      ...createBuiltinTemplates().slice(0, 4),
      {
        id: "custom-ablation-check",
        name: "Ablation Checklist",
        category: "Academic",
        description: "Verify hyperparameter sensitivity and error bars",
        content: "## Ablation Study\n\n- [ ] {{cursor}}Baseline",
        isBuiltin: false,
        order: 4,
        updatedAt: "2026-12-17T00:00:00.000Z",
      },
    ];

    const postedMessages: IframeToHostMessage[] = [];
    let postMessageSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      vi.useFakeTimers();
      postedMessages.length = 0;
      document.body.innerHTML = `
        <div id="prism-notes-app">
          <span id="prism-word-stats">0 words</span>
          <span id="prism-save-status" data-state="ready">
            <span class="prism-status-label">Ready</span>
          </span>
          <button id="prism-templates-btn" type="button" aria-expanded="false">Templates</button>
          <button id="prism-native-btn" type="button">Native</button>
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
      document.body.innerHTML = "";
    });

    function getMountedEditorView(): EditorView {
      const cmEl = document.querySelector<HTMLElement>(".cm-editor");
      expect(cmEl).not.toBeNull();
      const view = EditorView.findFromDOM(cmEl!);
      expect(view).not.toBeNull();
      return view!;
    }

    function dispatchNoteLoad(html: string, noteId = 90): void {
      const loadMsg: HostToIframeMessage = {
        channel: IPC_CHANNEL,
        instanceId: "default",
        type: "NOTE_LOAD",
        payload: {
          noteId,
          html,
          readOnly: false,
          theme: "light",
          settings: DEFAULT_SETTINGS,
        },
      };
      window.dispatchEvent(
        new MessageEvent("message", { data: loadMsg, source: null }),
      );
    }

    it("opens Quick Picker from toolbar, fuzzy-filters with highlights, and selects via keyboard", async () => {
      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(10);
      dispatchNoteLoad("<p>Existing note</p>");

      const templatesBtn = document.getElementById(
        "prism-templates-btn",
      ) as HTMLButtonElement;
      templatesBtn.click();

      const listReq = postedMessages.find(
        (
          m,
        ): m is Extract<
          IframeToHostMessage,
          { type: "REQUEST_TEMPLATE_LIST" }
        > => m.type === "REQUEST_TEMPLATE_LIST",
      );
      expect(listReq).toBeDefined();

      // Respond with custom pool
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "TEMPLATE_LIST_RESPONSE",
            payload: {
              requestId: listReq!.payload.requestId,
              templates: customTemplates,
              defaultNewNoteTemplateId: BUILTIN_TEMPLATE_IDS.PAPER_READING,
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );

      const searchInput = document.getElementById(
        "prism-tpl-picker-search",
      ) as HTMLInputElement;
      expect(searchInput).not.toBeNull();

      // Fuzzy query matches custom template with <mark> highlight
      searchInput.value = "abchk";
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));

      const items = document.querySelectorAll<HTMLButtonElement>(
        ".prism-tpl-picker-item",
      );
      expect(items.length).toBe(1);
      expect(items[0].dataset.templateId).toBe("custom-ablation-check");
      expect(
        items[0].querySelectorAll("mark.prism-tpl-match").length,
      ).toBeGreaterThan(0);

      // Press Enter -> dispatches INSERT_TEMPLATE_BY_ID and closes picker
      searchInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );

      const insertReq = postedMessages.find(
        (
          m,
        ): m is Extract<
          IframeToHostMessage,
          { type: "INSERT_TEMPLATE_BY_ID" }
        > => m.type === "INSERT_TEMPLATE_BY_ID",
      );
      expect(insertReq).toBeDefined();
      expect(insertReq?.payload.templateId).toBe("custom-ablation-check");
      expect(insertReq?.payload.ensureBlockBoundary).toBe(true);
      expect(document.querySelector(".prism-tpl-picker")).toBeNull();
      expect(templatesBtn.getAttribute("aria-expanded")).toBe("false");
    });

    it("triggers Quick Picker on typing /template, strips trigger without overwriting surrounding content, and inserts cleanly", async () => {
      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(10);
      dispatchNoteLoad("<p>Intro paragraph</p><p>Closing thoughts</p>");

      const view = getMountedEditorView();
      const initialDoc = view.state.doc.toString();
      expect(initialDoc).toContain("Intro paragraph");
      expect(initialDoc).toContain("Closing thoughts");

      // Insert a blank line between paragraphs and type `/template`
      const insertPos = initialDoc.indexOf("Closing thoughts");
      view.dispatch({
        changes: { from: insertPos, to: insertPos, insert: "/template\n\n" },
        selection: { anchor: insertPos + "/template".length },
        userEvent: "input.type",
      });

      expect(document.querySelector(".prism-tpl-picker")).not.toBeNull();

      // Respond with templates and pick "Ablation Checklist"
      const listReq = postedMessages.find(
        (
          m,
        ): m is Extract<
          IframeToHostMessage,
          { type: "REQUEST_TEMPLATE_LIST" }
        > => m.type === "REQUEST_TEMPLATE_LIST",
      );
      expect(listReq).toBeDefined();
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "TEMPLATE_LIST_RESPONSE",
            payload: {
              requestId: listReq!.payload.requestId,
              templates: customTemplates,
              defaultNewNoteTemplateId: BUILTIN_TEMPLATE_IDS.PAPER_READING,
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );

      const ablationBtn = document.querySelector<HTMLButtonElement>(
        '.prism-tpl-picker-item[data-template-id="custom-ablation-check"]',
      );
      expect(ablationBtn).not.toBeNull();
      ablationBtn!.click();

      // `/template` trigger was stripped cleanly while surrounding paragraphs remain intact
      const afterStrip = view.state.doc.toString();
      expect(afterStrip).not.toContain("/template");
      expect(afterStrip).toContain("Intro paragraph");
      expect(afterStrip).toContain("Closing thoughts");

      const insertReq = postedMessages.find(
        (
          m,
        ): m is Extract<
          IframeToHostMessage,
          { type: "INSERT_TEMPLATE_BY_ID" }
        > => m.type === "INSERT_TEMPLATE_BY_ID",
      );
      expect(insertReq?.payload.templateId).toBe("custom-ablation-check");

      // Host renders and posts TEMPLATE_INSERT back
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "TEMPLATE_INSERT",
            payload: {
              renderedMarkdown: "## Ablation Study\n\n- [ ] Baseline",
              cursorOffset: 25,
              ensureBlockBoundary: true,
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );

      const finalDoc = view.state.doc.toString();
      expect(finalDoc).toContain("Intro paragraph");
      expect(finalDoc).toContain("## Ablation Study");
      expect(finalDoc).toContain("Closing thoughts");
      expect(finalDoc.indexOf("Intro paragraph")).toBeLessThan(
        finalDoc.indexOf("## Ablation Study"),
      );
      expect(finalDoc.indexOf("## Ablation Study")).toBeLessThan(
        finalDoc.indexOf("Closing thoughts"),
      );
    });

    it("does not trigger Quick Picker when typing /template inside a fenced code block and closes cleanly on Escape", async () => {
      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(10);
      dispatchNoteLoad("");

      const view = getMountedEditorView();
      view.dispatch({
        changes: { from: 0, to: 0, insert: "```bash\necho /template\n```" },
        selection: { anchor: "```bash\necho /template".length },
        userEvent: "input.type",
      });
      expect(document.querySelector(".prism-tpl-picker")).toBeNull();

      // Outside code block, `/template` opens picker and Escape dismisses without erasing text
      const eof = view.state.doc.length;
      view.dispatch({
        changes: { from: eof, to: eof, insert: "\n\n/template" },
        selection: { anchor: eof + "\n\n/template".length },
        userEvent: "input.type",
      });
      expect(document.querySelector(".prism-tpl-picker")).not.toBeNull();

      const searchInput = document.getElementById(
        "prism-tpl-picker-search",
      ) as HTMLInputElement;
      searchInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      expect(document.querySelector(".prism-tpl-picker")).toBeNull();
      expect(view.state.doc.toString()).toContain("\n\n/template");
    });

    it("never overwrites highlighted selection on TEMPLATE_INSERT and supports Backspace dismiss, clear button, and ARIA navigation", async () => {
      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(10);
      dispatchNoteLoad("<p>Keep this selected sentence intact.</p>");

      const view = getMountedEditorView();
      const fullText = view.state.doc.toString();
      // Select the entire existing sentence before inserting a template via toolbar
      view.dispatch({
        selection: { anchor: 0, head: fullText.length },
      });

      const templatesBtn = document.getElementById(
        "prism-templates-btn",
      ) as HTMLButtonElement;
      templatesBtn.click();

      const searchInput = document.getElementById(
        "prism-tpl-picker-search",
      ) as HTMLInputElement;
      const clearBtn = document.getElementById(
        "prism-tpl-picker-clear",
      ) as HTMLButtonElement;
      expect(clearBtn.hidden).toBe(true);
      expect(searchInput.getAttribute("aria-activedescendant")).toBe(
        "prism-tpl-picker-opt-0",
      );

      // Ctrl+N moves active option and updates aria-activedescendant
      searchInput.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "n",
          ctrlKey: true,
          bubbles: true,
        }),
      );
      expect(searchInput.getAttribute("aria-activedescendant")).toBe(
        "prism-tpl-picker-opt-1",
      );

      // Typing shows the clear button; clicking it resets query & hides clear button
      searchInput.value = "rfc";
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      expect(clearBtn.hidden).toBe(false);
      clearBtn.click();
      expect(searchInput.value).toBe("");
      expect(clearBtn.hidden).toBe(true);

      // Close via toolbar toggle
      templatesBtn.click();
      expect(document.querySelector(".prism-tpl-picker")).toBeNull();

      // Host inserts a template while the text is still selected -> must NOT overwrite selection
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "TEMPLATE_INSERT",
            payload: {
              renderedMarkdown: "## Added Section\n\nDetails",
              cursorOffset: 18,
              ensureBlockBoundary: true,
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );

      const afterInsert = view.state.doc.toString();
      expect(afterInsert).toContain("Keep this selected sentence intact.");
      expect(afterInsert).toContain("## Added Section");

      // Typing /template and pressing Backspace on empty search box closes picker cleanly
      const eof = view.state.doc.length;
      view.dispatch({
        changes: { from: eof, to: eof, insert: "\n\n/template" },
        selection: { anchor: eof + "\n\n/template".length },
        userEvent: "input.type",
      });
      expect(document.querySelector(".prism-tpl-picker")).not.toBeNull();

      const slashSearch = document.getElementById(
        "prism-tpl-picker-search",
      ) as HTMLInputElement;
      slashSearch.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }),
      );
      expect(document.querySelector(".prism-tpl-picker")).toBeNull();
    });
  });
});
