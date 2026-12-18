import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_TEMPLATE_IDS } from "../../src/shared/builtinTemplates";
import {
  IPC_CHANNEL,
  type HostToIframeMessage,
  type HostToSaveDialogMessage,
  type IframeToHostMessage,
  type SaveDialogToHostMessage,
} from "../../src/shared/ipc";
import {
  deriveSuggestedTemplateFields,
  mergeTemplateCategories,
  stripPdfAnnotationBlocks,
} from "../../src/shared/noteToTemplate";
import type { NoteTemplate, PluginSettings } from "../../src/shared/types";

const SAMPLE_NOTE_WITH_ANNOTATIONS = `# **Attention Is All You Need** — Reading Notes

> **Guiding Question:** How does self-attention replace recurrence?

## Core Claims

> “The Transformer allows for significantly more parallelization.” [(Vaswani et al., 2017, p. 2)](zotero://open-pdf/library/items/PDFKEY01?page=2&annotation=ANN001)

- [ ] Check positional encoding ablations
- [ ] Compare training FLOPs

## Key Equations & Figures

> <span style="background-color: rgba(255, 212, 0, 0.28)">“Multi-head attention allows the model to jointly attend to information.”</span> [(Vaswani et al., 2017, p. 4)](zotero://open-pdf/groups/5544/items/GRPPDF09?page=4&annotation=ANN002)

“Legacy converted highlight quote.” [(Alpha, 2019, p. 5)](zotero://open-pdf/library/items/OLDV3PDF?page=5&annotation=OLDANN01)

| Metric | Value |
| --- | --- |
| BLEU | 28.4 |

\`\`\`markdown
> Example inside code fence: [(Ref, p. 1)](zotero://open-pdf/library/items/CODE01?page=1)
\`\`\`
`;

describe("REQ-12: Save Active Note as Template", () => {
  describe("stripPdfAnnotationBlocks & deriveSuggestedTemplateFields", () => {
    it("strips concrete PDF annotation blockquotes and legacy PDF quotes while keeping headings, prompts, checklists, tables, and code fences", () => {
      const result = stripPdfAnnotationBlocks(SAMPLE_NOTE_WITH_ANNOTATIONS);

      expect(result.strippedCount).toBe(3);
      expect(result.markdown).toContain(
        "# **Attention Is All You Need** — Reading Notes",
      );
      expect(result.markdown).toContain(
        "> **Guiding Question:** How does self-attention replace recurrence?",
      );
      expect(result.markdown).toContain("## Core Claims");
      expect(result.markdown).toContain(
        "- [ ] Check positional encoding ablations",
      );
      expect(result.markdown).toContain("## Key Equations & Figures");
      expect(result.markdown).toContain("| BLEU | 28.4 |");
      // Code fence examples must remain completely intact
      expect(result.markdown).toContain(
        "zotero://open-pdf/library/items/CODE01",
      );

      // Concrete PDF annotations are stripped cleanly
      expect(result.markdown).not.toContain("PDFKEY01");
      expect(result.markdown).not.toContain("GRPPDF09");
      expect(result.markdown).not.toContain("OLDV3PDF");
      expect(result.markdown).not.toContain("\n\n\n");
    });

    it("strips plain page-cited quoted blockquotes without zotero:// URLs too", () => {
      const md = [
        "## Synthesis",
        "",
        '> "Gradient clipping stabilizes recurrent updates." (Pascanu et al., 2013, p. 5)',
        "",
        "> Remember to verify baseline seeds before finalizing.",
      ].join("\n");

      const result = stripPdfAnnotationBlocks(md);
      expect(result.strippedCount).toBe(1);
      expect(result.markdown).toContain("## Synthesis");
      expect(result.markdown).toContain(
        "> Remember to verify baseline seeds before finalizing.",
      );
      expect(result.markdown).not.toContain("Gradient clipping");
    });

    it("derives clean template name, category, heading count, and annotation count", () => {
      const suggested = deriveSuggestedTemplateFields(
        SAMPLE_NOTE_WITH_ANNOTATIONS,
      );
      expect(suggested.name).toBe("Attention Is All You Need — Reading Notes");
      expect(suggested.category).toBe("Academic");
      expect(suggested.headingCount).toBe(3);
      expect(suggested.annotationCount).toBe(3);

      const eng = deriveSuggestedTemplateFields(
        "# System Architecture RFC\n\n```ts\nexport const ok = true;\n```",
      );
      expect(eng.name).toBe("System Architecture RFC");
      expect(eng.category).toBe("Engineering");
      expect(eng.annotationCount).toBe(0);

      const merged = mergeTemplateCategories([
        "academic",
        "Lab Notes",
        "Reading Club",
        "lab notes",
      ]);
      expect(merged).toContain("Academic");
      expect(merged).toContain("Lab Notes");
      expect(merged).toContain("Reading Club");
      expect(merged.filter((c) => c.toLowerCase() === "lab notes").length).toBe(
        1,
      );
    });
  });

  describe("In-editor toolbar 'Save as Template' modal workflow", () => {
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
      document.body.innerHTML = `
        <div id="prism-notes-app">
          <span id="prism-word-stats">0 words</span>
          <span id="prism-save-status" data-state="ready">
            <span class="prism-status-label">Ready</span>
          </span>
          <button id="prism-templates-btn" type="button" aria-expanded="false">Templates</button>
          <button id="prism-save-template-btn" type="button">Save Template</button>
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

    it("opens compact modal from toolbar, strips PDF annotations when checked, submits SAVE_NOTE_AS_TEMPLATE, and displays toast with Gallery action", async () => {
      const { encodeNoteHtml } =
        await import("../../src/editor/markdown/notePayload");
      const { renderMarkdownToSafeHtml } =
        await import("../../src/editor/markdown/sanitizer");
      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(10);

      const encoded = encodeNoteHtml(
        SAMPLE_NOTE_WITH_ANNOTATIONS,
        renderMarkdownToSafeHtml(SAMPLE_NOTE_WITH_ANNOTATIONS),
      );
      // Even in a read-only note, saving its layout as a personal template works cleanly
      const loadMsg: HostToIframeMessage = {
        channel: IPC_CHANNEL,
        instanceId: "default",
        type: "NOTE_LOAD",
        payload: {
          noteId: 501,
          html: encoded.html,
          readOnly: true,
          theme: "light",
          settings: DEFAULT_SETTINGS,
        },
      };
      window.dispatchEvent(
        new MessageEvent("message", { data: loadMsg, source: null }),
      );

      const saveBtn = document.getElementById(
        "prism-save-template-btn",
      ) as HTMLButtonElement;
      saveBtn.click();
      expect(saveBtn.getAttribute("aria-expanded")).toBe("true");

      // Opening modal refreshes custom categories from host via REQUEST_TEMPLATE_LIST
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
              templates: [
                {
                  id: "custom-lab-journal",
                  name: "Lab Journal",
                  category: "Lab Protocols",
                  description: "Lab",
                  content: "# Lab",
                  isBuiltin: false,
                  order: 0,
                  updatedAt: "2026-12-17T00:00:00.000Z",
                },
              ],
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );
      expect(
        document.querySelector(
          '.prism-save-tpl-chip[data-category="Lab Protocols"]',
        ),
      ).not.toBeNull();

      const nameInput = document.getElementById(
        "prism-save-tpl-name",
      ) as HTMLInputElement;
      const catInput = document.getElementById(
        "prism-save-tpl-category",
      ) as HTMLInputElement;
      const descInput = document.getElementById(
        "prism-save-tpl-desc",
      ) as HTMLInputElement;
      const stripCheckbox = document.getElementById(
        "prism-save-tpl-strip-annotations",
      ) as HTMLInputElement;
      const stripBadge = document.getElementById(
        "prism-save-tpl-strip-badge",
      ) as HTMLSpanElement;
      const textarea = document.getElementById(
        "prism-save-tpl-content",
      ) as HTMLTextAreaElement;

      expect(nameInput.value).toBe("Attention Is All You Need — Reading Notes");
      expect(catInput.value).toBe("Academic");
      expect(stripBadge.textContent).toContain("3 PDF quotes detected");
      expect(textarea.value).toContain("PDFKEY01");

      // Pick a category chip
      const synthesisChip = document.querySelector<HTMLButtonElement>(
        '.prism-save-tpl-chip[data-category="Synthesis"]',
      );
      expect(synthesisChip).not.toBeNull();
      synthesisChip!.click();
      expect(catInput.value).toBe("Synthesis");
      expect(synthesisChip!.classList.contains("is-active")).toBe(true);

      // Check "Keep headings & structure only" -> strips concrete PDF annotation quotes
      stripCheckbox.checked = true;
      stripCheckbox.dispatchEvent(new Event("change", { bubbles: true }));
      expect(stripBadge.textContent).toContain("3 PDF quotes stripped");
      expect(textarea.value).not.toContain("PDFKEY01");
      expect(textarea.value).not.toContain("GRPPDF09");
      expect(textarea.value).toContain("## Core Claims");
      expect(textarea.value).toContain("> **Guiding Question:**");

      // Unchecking restores original note content cleanly
      stripCheckbox.checked = false;
      stripCheckbox.dispatchEvent(new Event("change", { bubbles: true }));
      expect(textarea.value).toContain("PDFKEY01");

      // Re-check for final submission
      stripCheckbox.checked = true;
      stripCheckbox.dispatchEvent(new Event("change", { bubbles: true }));

      // Quick-insert variable pill appends {{cursor}} cleanly
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      const cursorVarBtn = document.querySelector<HTMLButtonElement>(
        '.prism-save-tpl-var-chip[data-var-token="{{cursor}}"]',
      );
      expect(cursorVarBtn).not.toBeNull();
      cursorVarBtn!.click();
      expect(textarea.value.endsWith("{{cursor}}")).toBe(true);

      // Flip to Preview tab and verify sanitized Markdown renders cleanly
      const previewTab = document.getElementById(
        "prism-save-tpl-tab-preview",
      ) as HTMLButtonElement;
      previewTab.click();
      const previewPane = document.getElementById(
        "prism-save-tpl-preview",
      ) as HTMLDivElement;
      expect(previewPane.hidden).toBe(false);
      expect(textarea.hidden).toBe(true);
      expect(previewPane.textContent).toContain("Core Claims");

      nameInput.value = "My Refined Paper Layout";
      descInput.value = "Headings and checklist extracted from reading notes";

      // Submit via button
      const submitBtn = document.getElementById(
        "prism-save-tpl-submit",
      ) as HTMLButtonElement;
      submitBtn.click();

      const saveReq = postedMessages.find(
        (
          m,
        ): m is Extract<
          IframeToHostMessage,
          { type: "SAVE_NOTE_AS_TEMPLATE" }
        > => m.type === "SAVE_NOTE_AS_TEMPLATE",
      );
      expect(saveReq).toBeDefined();
      expect(saveReq?.payload.name).toBe("My Refined Paper Layout");
      expect(saveReq?.payload.category).toBe("Synthesis");
      expect(saveReq?.payload.description).toBe(
        "Headings and checklist extracted from reading notes",
      );
      expect(saveReq?.payload.content).toContain("## Core Claims");
      expect(saveReq?.payload.content).not.toContain("PDFKEY01");

      const createdTemplate: NoteTemplate = {
        id: "custom-my-refined-paper-layout",
        name: "My Refined Paper Layout",
        category: "Synthesis",
        description: "Headings and checklist extracted from reading notes",
        content: saveReq!.payload.content,
        isBuiltin: false,
        order: 30,
        updatedAt: "2026-12-17T00:00:00.000Z",
      };

      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "SAVE_NOTE_AS_TEMPLATE_RESPONSE",
            payload: {
              requestId: saveReq!.payload.requestId,
              ok: true,
              template: createdTemplate,
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );

      // Modal closes & toast appears with Manage button
      expect(document.getElementById("prism-save-tpl-backdrop")).toBeNull();
      const toast = document.getElementById("prism-template-toast");
      expect(toast?.textContent).toContain("My Refined Paper Layout");

      const manageBtn = document.getElementById(
        "prism-template-toast-open-gallery",
      ) as HTMLButtonElement;
      manageBtn.click();
      const openGalleryReq = postedMessages.find(
        (
          m,
        ): m is Extract<
          IframeToHostMessage,
          { type: "OPEN_TEMPLATE_GALLERY" }
        > => m.type === "OPEN_TEMPLATE_GALLERY",
      );
      expect(openGalleryReq?.payload.selectedTemplateId).toBe(
        "custom-my-refined-paper-layout",
      );
    });

    it("validates blank template names inline and closes cleanly on Escape", async () => {
      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(10);

      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "NOTE_LOAD",
            payload: {
              noteId: 502,
              html: "<p>Quick note</p>",
              readOnly: false,
              theme: "dark",
              settings: DEFAULT_SETTINGS,
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );

      (
        document.getElementById("prism-save-template-btn") as HTMLButtonElement
      ).click();

      const nameInput = document.getElementById(
        "prism-save-tpl-name",
      ) as HTMLInputElement;
      nameInput.value = "   ";
      (
        document.getElementById("prism-save-tpl-submit") as HTMLButtonElement
      ).click();

      const errEl = document.getElementById("prism-save-tpl-error");
      expect(errEl?.hidden).toBe(false);
      expect(errEl?.textContent).toContain("Please enter a template name");
      expect(
        postedMessages.some((m) => m.type === "SAVE_NOTE_AS_TEMPLATE"),
      ).toBe(false);

      // Escape dismisses modal cleanly
      nameInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      expect(document.getElementById("prism-save-tpl-backdrop")).toBeNull();
    });
  });

  describe("Standalone Save-as-Template dialog window (Library context menu entry point)", () => {
    const postedDialogMessages: SaveDialogToHostMessage[] = [];
    let postMessageSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      postedDialogMessages.length = 0;
      document.body.innerHTML = `<div id="prism-save-template-app"></div>`;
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
            postedDialogMessages.push(data as SaveDialogToHostMessage);
          }
        });
    });

    afterEach(() => {
      postMessageSpy.mockRestore();
      vi.resetModules();
      document.body.innerHTML = "";
    });

    it("decodes legacy Zotero HTML note with PDF highlight annotations, strips quotes when toggled, and submits cleanly", async () => {
      await import("../../src/editor/saveTemplateDialogMain");

      expect(
        postedDialogMessages.some((m) => m.type === "SAVE_DIALOG_READY"),
      ).toBe(true);

      const pdfAnnot = encodeURIComponent(
        JSON.stringify({
          attachmentURI: "http://zotero.org/users/1/items/PDFLEGACY1",
          annotationKey: "ANNLEG01",
          pageLabel: "6",
        }),
      );
      const legacyHtml = `
        <div data-schema-version="9">
          <h1>Lab Paper Critique</h1>
          <h2>Methodology</h2>
          <p><span class="highlight" data-annotation="${pdfAnnot}">“Legacy highlighted excerpt from PDF.”</span></p>
          <ul><li>Check ablation baseline</li></ul>
        </div>
      `;

      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "save-template",
            type: "SAVE_DIALOG_INIT",
            payload: {
              rawHtml: legacyHtml,
              fallbackTitle: "Lab Paper Critique",
              categories: ["Academic", "Custom Lab"],
              theme: "dark",
            },
          } satisfies HostToSaveDialogMessage,
          source: null,
        }),
      );

      expect(document.documentElement.dataset.theme).toBe("dark");
      const nameInput = document.getElementById(
        "prism-save-tpl-name",
      ) as HTMLInputElement;
      const stripCheckbox = document.getElementById(
        "prism-save-tpl-strip-annotations",
      ) as HTMLInputElement;
      const textarea = document.getElementById(
        "prism-save-tpl-content",
      ) as HTMLTextAreaElement;

      expect(nameInput.value).toBe("Lab Paper Critique");
      expect(textarea.value).toContain(
        "zotero://open-pdf/library/items/PDFLEGACY1",
      );

      // Strip concrete PDF annotations
      stripCheckbox.checked = true;
      stripCheckbox.dispatchEvent(new Event("change", { bubbles: true }));
      expect(textarea.value).not.toContain("PDFLEGACY1");
      expect(textarea.value).toContain("## Methodology");
      expect(textarea.value).toContain("Check ablation baseline");

      // Submit via Cmd/Ctrl+Enter
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          ctrlKey: true,
          bubbles: true,
        }),
      );

      const submitMsg = postedDialogMessages.find(
        (
          m,
        ): m is Extract<
          SaveDialogToHostMessage,
          { type: "SAVE_DIALOG_SUBMIT" }
        > => m.type === "SAVE_DIALOG_SUBMIT",
      );
      expect(submitMsg).toBeDefined();
      expect(submitMsg?.payload.name).toBe("Lab Paper Critique");
      expect(submitMsg?.payload.content).not.toContain("PDFLEGACY1");

      // Host confirms save with created template -> renders confirmation view + Open in Template Manager
      const savedTpl: NoteTemplate = {
        id: "custom-lab-paper-critique",
        name: "Lab Paper Critique",
        category: "Academic",
        description: "",
        content: submitMsg!.payload.content,
        isBuiltin: false,
        order: 30,
        updatedAt: "2026-12-17T00:00:00.000Z",
      };
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "save-template",
            type: "SAVE_DIALOG_SUBMIT_RESULT",
            payload: {
              requestId: submitMsg!.payload.requestId,
              ok: true,
              template: savedTpl,
            },
          } satisfies HostToSaveDialogMessage,
          source: null,
        }),
      );
      expect(
        document.getElementById("prism-save-tpl-confirmation"),
      ).not.toBeNull();

      // Open in Template Manager posts SAVE_DIALOG_OPEN_GALLERY with selectedTemplateId
      const openMgrBtn = document.getElementById(
        "prism-save-tpl-open-manager",
      ) as HTMLButtonElement;
      openMgrBtn.click();
      const openGalMsg = postedDialogMessages.find(
        (
          m,
        ): m is Extract<
          SaveDialogToHostMessage,
          { type: "SAVE_DIALOG_OPEN_GALLERY" }
        > => m.type === "SAVE_DIALOG_OPEN_GALLERY",
      );
      expect(openGalMsg?.payload.selectedTemplateId).toBe(
        "custom-lab-paper-critique",
      );

      // Escape on confirmation screen requests dialog close cleanly
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      expect(
        postedDialogMessages.some((m) => m.type === "SAVE_DIALOG_CLOSE"),
      ).toBe(true);
    });
  });
});
