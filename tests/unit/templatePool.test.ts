import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import {
  BUILTIN_TEMPLATE_IDS,
  createBuiltinTemplates,
  getBuiltinTemplateDefault,
  isBuiltinTemplateId,
  isBuiltinTemplateModified,
} from "../../src/shared/builtinTemplates";
import {
  IPC_CHANNEL,
  type HostToIframeMessage,
  type IframeToHostMessage,
} from "../../src/shared/ipc";
import {
  TEMPLATE_POOL_SCHEMA_VERSION,
  createInitialTemplatePool,
  createTemplateInPool,
  createTemplatePoolStore,
  deleteTemplateInPool,
  duplicateTemplateInPool,
  extractTemplateCursor,
  hasAnyModifiedOrMissingBuiltin,
  moveTemplateRelativeInPool,
  normalizeTemplatePool,
  parseTemplatePoolJson,
  prepareTemplateForQuickInsert,
  reorderTemplatesInPool,
  restoreAllBuiltinTemplatesInPool,
  restoreBuiltinTemplateInPool,
  updateTemplateInPool,
} from "../../src/shared/templatePool";
import { TEMPLATE_VARIABLES } from "../../src/shared/templateVariables";
import type { NoteTemplate, PluginSettings } from "../../src/shared/types";

describe("REQ-08: Pre-Populated Initial Template Pool", () => {
  describe("Built-in starter & market gallery templates (AC1 & AC2)", () => {
    const EXPECTED_BUILTIN_COUNT = Object.values(BUILTIN_TEMPLATE_IDS).length;

    it("seeds all 5 REQ-08 core starter templates first plus the expanded curated catalog tagged isBuiltin: true", () => {
      const templates = createBuiltinTemplates("2026-12-17T00:00:00.000Z");
      expect(templates).toHaveLength(EXPECTED_BUILTIN_COUNT);
      expect(templates.length).toBe(30);
      expect(templates.slice(0, 5).map((t) => t.id)).toEqual([
        BUILTIN_TEMPLATE_IDS.PAPER_READING,
        BUILTIN_TEMPLATE_IDS.LITERATURE_SYNTHESIS,
        BUILTIN_TEMPLATE_IDS.CORNELL_STUDY,
        BUILTIN_TEMPLATE_IDS.EXPERIMENT_LOG,
        BUILTIN_TEMPLATE_IDS.BLANK_NOTE,
      ]);
      expect(templates.slice(0, 5).map((t) => t.name)).toEqual([
        "Paper Reading Note",
        "Literature Synthesis / Comparison Matrix",
        "Cornell Study Note",
        "Experiment & Code Reproduction Log",
        "Blank Markdown Note",
      ]);
      expect(templates.map((t) => t.order)).toEqual(
        templates.map((_, idx) => idx),
      );

      const categories = new Set(templates.map((t) => t.category));
      expect(categories).toEqual(
        new Set([
          "Academic",
          "Synthesis",
          "Study",
          "Engineering",
          "Writing",
          "Planning",
          "General",
        ]),
      );

      for (const tpl of templates) {
        expect(tpl.isBuiltin).toBe(true);
        expect(isBuiltinTemplateId(tpl.id)).toBe(true);
        expect(isBuiltinTemplateModified(tpl)).toBe(false);
        expect(tpl.category.length).toBeGreaterThan(0);
        expect(tpl.description.length).toBeGreaterThan(0);
        expect(tpl.content).toContain("{{cursor}}");
      }

      // AC1: Paper Reading Note includes Metadata, Core Problem, Methodology, Key Results, Limitations, Questions
      const paperNote = templates[0];
      expect(paperNote.content).toContain("{{title}}");
      expect(paperNote.content).toContain("{{authors}}");
      expect(paperNote.content).toContain("Core Problem");
      expect(paperNote.content).toContain("Methodology");
      expect(paperNote.content).toContain("Key Results");
      expect(paperNote.content).toContain("Limitations");
      expect(paperNote.content).toContain("Questions");

      // AC1: Literature Synthesis includes comparison table
      expect(templates[1].content).toContain("Comparison Matrix");
      expect(templates[1].content).toContain("| Paper | Core Problem |");

      // AC1: Cornell Study Note includes Cues, Notes, Summary
      expect(templates[2].content).toContain("Cues");
      expect(templates[2].content).toContain("Summary");

      // AC1: Experiment & Code Reproduction Log includes Setup, Code fence, Hyperparameters, Run Results
      expect(templates[3].content).toContain("Environment & Setup");
      expect(templates[3].content).toContain("```bash");
      expect(templates[3].content).toContain("Hyperparameters");
      expect(templates[3].content).toContain("Run Results");
    });

    it("returns fresh mutable copies so mutating one does not pollute factory defaults", () => {
      const copy = getBuiltinTemplateDefault(
        BUILTIN_TEMPLATE_IDS.PAPER_READING,
      );
      expect(copy).not.toBeNull();
      if (copy) {
        copy.name = "Mutated";
        copy.content = "Mutated content";
      }
      const fresh = getBuiltinTemplateDefault(
        BUILTIN_TEMPLATE_IDS.PAPER_READING,
      );
      expect(fresh?.name).toBe("Paper Reading Note");
      expect(fresh?.content).toContain("Core Problem");
      expect(getBuiltinTemplateDefault("user-custom-id")).toBeNull();
    });
  });

  describe("First-run seeding, customization, and Restore Default logic", () => {
    it("seeds initial pool on empty or corrupt JSON and preserves valid customized pools", () => {
      const expectedCount = Object.values(BUILTIN_TEMPLATE_IDS).length;
      const emptyResult = parseTemplatePoolJson("");
      expect(emptyResult.seeded).toBe(true);
      expect(emptyResult.pool.schemaVersion).toBe(TEMPLATE_POOL_SCHEMA_VERSION);
      expect(emptyResult.pool.defaultNewNoteTemplateId).toBe(
        BUILTIN_TEMPLATE_IDS.PAPER_READING,
      );
      expect(emptyResult.pool.templates).toHaveLength(expectedCount);

      const corruptResult = parseTemplatePoolJson("{not valid json");
      expect(corruptResult.seeded).toBe(true);
      expect(corruptResult.pool.templates).toHaveLength(expectedCount);

      // Customize one built-in and serialize
      const customized = updateTemplateInPool(
        emptyResult.pool,
        BUILTIN_TEMPLATE_IDS.CORNELL_STUDY,
        {
          name: "My Custom Cornell",
          content: "# Custom Cornell\n\n{{cursor}}",
        },
        "2026-12-17T08:00:00.000Z",
      );
      const reloaded = parseTemplatePoolJson(JSON.stringify(customized));
      expect(reloaded.seeded).toBe(false);
      const cornell = reloaded.pool.templates.find(
        (t) => t.id === BUILTIN_TEMPLATE_IDS.CORNELL_STUDY,
      );
      expect(cornell?.name).toBe("My Custom Cornell");
      expect(cornell?.content).toBe("# Custom Cornell\n\n{{cursor}}");
      expect(cornell?.isBuiltin).toBe(true);
      expect(cornell ? isBuiltinTemplateModified(cornell) : false).toBe(true);
    });

    it("always preserves isBuiltin: true for built-in IDs even if stored JSON says false", () => {
      const initial = createInitialTemplatePool();
      const tampered = {
        ...initial,
        templates: initial.templates.map((t) =>
          t.id === BUILTIN_TEMPLATE_IDS.PAPER_READING
            ? { ...t, isBuiltin: false, content: "# Edited" }
            : t,
        ),
      };
      const normalized = normalizeTemplatePool(tampered);
      const paper = normalized.templates.find(
        (t) => t.id === BUILTIN_TEMPLATE_IDS.PAPER_READING,
      );
      expect(paper?.isBuiltin).toBe(true);
      expect(paper ? isBuiltinTemplateModified(paper) : false).toBe(true);
    });

    it("restores a single customized built-in without affecting other customized or custom templates", () => {
      const base = createInitialTemplatePool();
      const customTemplate: NoteTemplate = {
        id: "user-lab-meeting",
        name: "Weekly Lab Meeting",
        category: "Meeting",
        isBuiltin: false,
        order: 5,
        description: "Group meeting agenda and action items.",
        content: "# Lab Meeting\n\n{{cursor}}",
        updatedAt: "2026-12-17T09:00:00.000Z",
      };
      let pool = {
        ...base,
        templates: [...base.templates, customTemplate],
      };

      pool = updateTemplateInPool(pool, BUILTIN_TEMPLATE_IDS.PAPER_READING, {
        name: "Paper Notes (Tweaked)",
        content: "# Tweaked Paper Note\n\n{{cursor}}",
      });
      pool = updateTemplateInPool(pool, BUILTIN_TEMPLATE_IDS.EXPERIMENT_LOG, {
        content: "# Tweaked Experiment\n\n{{cursor}}",
      });

      const restoredOne = restoreBuiltinTemplateInPool(
        pool,
        BUILTIN_TEMPLATE_IDS.PAPER_READING,
      );
      const paper = restoredOne.templates.find(
        (t) => t.id === BUILTIN_TEMPLATE_IDS.PAPER_READING,
      );
      const exp = restoredOne.templates.find(
        (t) => t.id === BUILTIN_TEMPLATE_IDS.EXPERIMENT_LOG,
      );
      const custom = restoredOne.templates.find(
        (t) => t.id === "user-lab-meeting",
      );

      expect(paper?.name).toBe("Paper Reading Note");
      expect(paper ? isBuiltinTemplateModified(paper) : true).toBe(false);
      expect(exp?.content).toBe("# Tweaked Experiment\n\n{{cursor}}");
      expect(exp ? isBuiltinTemplateModified(exp) : false).toBe(true);
      expect(custom?.name).toBe("Weekly Lab Meeting");
      expect(custom?.isBuiltin).toBe(false);
    });

    it("restores all 5 built-ins (including deleted ones) while preserving custom user templates", () => {
      const base = createInitialTemplatePool();
      const customTemplate: NoteTemplate = {
        id: "user-grant-notes",
        name: "Grant Proposal Notes",
        category: "Funding",
        isBuiltin: false,
        order: 10,
        description: "Custom user template.",
        content: "# Grant Notes\n\n{{cursor}}",
        updatedAt: "2026-12-17T09:00:00.000Z",
      };

      // Simulate deleting 2 built-ins and modifying 1 built-in alongside a custom template
      let pool = {
        ...base,
        templates: [
          ...base.templates.filter(
            (t) =>
              t.id !== BUILTIN_TEMPLATE_IDS.CORNELL_STUDY &&
              t.id !== BUILTIN_TEMPLATE_IDS.BLANK_NOTE,
          ),
          customTemplate,
        ],
      };
      pool = updateTemplateInPool(pool, BUILTIN_TEMPLATE_IDS.PAPER_READING, {
        content: "# Heavily Edited",
      });

      const restoredAll = restoreAllBuiltinTemplatesInPool(pool);
      expect(restoredAll.templates).toHaveLength(
        Object.values(BUILTIN_TEMPLATE_IDS).length + 1,
      );

      for (const builtinId of Object.values(BUILTIN_TEMPLATE_IDS)) {
        const entry = restoredAll.templates.find((t) => t.id === builtinId);
        expect(entry).toBeDefined();
        expect(entry?.isBuiltin).toBe(true);
        expect(entry ? isBuiltinTemplateModified(entry) : true).toBe(false);
      }

      const custom = restoredAll.templates.find(
        (t) => t.id === "user-grant-notes",
      );
      expect(custom).toBeDefined();
      expect(custom?.isBuiltin).toBe(false);
      expect(custom?.content).toBe("# Grant Notes\n\n{{cursor}}");
    });

    it("extracts {{cursor}} token cleanly and returns exact caret offset", () => {
      const extracted = extractTemplateCursor(
        "# Title\n\n## Core\n{{cursor}}\nMore",
      );
      expect(extracted.markdown).toBe("# Title\n\n## Core\n\nMore");
      expect(extracted.cursorOffset).toBe("# Title\n\n## Core\n".length);

      const withoutCursor = extractTemplateCursor("# Plain Note\n\nBody");
      expect(withoutCursor.markdown).toBe("# Plain Note\n\nBody");
      expect(withoutCursor.cursorOffset).toBeUndefined();
    });

    it("prepares all 5 starter templates for quick-insert with zero raw placeholders, resolved date, and clean headings", () => {
      const fixedNow = new Date(2026, 11, 17, 10, 30);
      const templates = createBuiltinTemplates();

      for (const tpl of templates) {
        const prepared = prepareTemplateForQuickInsert(tpl, fixedNow);
        expect(prepared.markdown).not.toMatch(/\{\{[^}]+\}\}/);
        expect(prepared.markdown).not.toContain(" ()");
        expect(prepared.cursorOffset).toBeTypeOf("number");
        expect(prepared.cursorOffset!).toBeGreaterThanOrEqual(0);
        expect(prepared.cursorOffset!).toBeLessThanOrEqual(
          prepared.markdown.length,
        );
      }

      // Paper Reading Note resolves title, keeps bullet fields clean, resolves {{today}}
      const paper = prepareTemplateForQuickInsert(templates[0], fixedNow);
      expect(paper.markdown).toContain("# Paper Reading Note\n");
      expect(paper.markdown).toContain("- **Authors:** \n- **Venue:** ");
      expect(paper.markdown).toContain("- **Read on:** 2026-12-17");
      expect(paper.markdown).not.toContain("()");

      // Literature Synthesis / Cornell / Experiment strip dangling ": " on empty {{title}}
      expect(
        prepareTemplateForQuickInsert(templates[1], fixedNow).markdown,
      ).toContain("# Literature Synthesis\n");
      expect(
        prepareTemplateForQuickInsert(templates[2], fixedNow).markdown,
      ).toContain("# Cornell Study Note\n");
      expect(
        prepareTemplateForQuickInsert(templates[3], fixedNow).markdown,
      ).toContain("# Experiment Log\n");

      // Blank Markdown Note leaves `# ` with caret at offset 2 ready to type a live heading
      const blank = prepareTemplateForQuickInsert(templates[4], fixedNow);
      expect(blank.markdown).toBe("# ");
      expect(blank.cursorOffset).toBe(2);
    });
  });

  describe("Persistent TemplatePoolStore lifecycle (seeding, restarts, change notifications)", () => {
    function createMemoryStore() {
      let poolJson = "";
      let defaultId = "";
      let syncEnabled = false;
      const store = createTemplatePoolStore({
        getTemplatePoolJson: () => poolJson,
        setTemplatePoolJson: (json) => {
          poolJson = json;
        },
        getDefaultNewNoteTemplateId: () => defaultId,
        setDefaultNewNoteTemplateId: (id) => {
          defaultId = id;
        },
        getSyncViaZotero: () => syncEnabled,
        setSyncViaZotero: (enabled) => {
          syncEnabled = enabled;
        },
      });
      return {
        store,
        getPoolJson: () => poolJson,
        getDefaultId: () => defaultId,
      };
    }

    it("seeds 5 built-ins on first run, preserves customizations across restarts, and restores defaults cleanly", () => {
      const { store, getPoolJson, getDefaultId } = createMemoryStore();
      const changeSpy = vi.fn();
      const unsubscribe = store.onChange(changeSpy);

      const expectedCount = Object.values(BUILTIN_TEMPLATE_IDS).length;
      const seeded = store.init();
      expect(seeded.templates).toHaveLength(expectedCount);
      expect(getPoolJson()).toContain(BUILTIN_TEMPLATE_IDS.PAPER_READING);
      expect(getDefaultId()).toBe(BUILTIN_TEMPLATE_IDS.PAPER_READING);

      // Customize Paper Reading Note and change default new note template
      store.updateTemplate(BUILTIN_TEMPLATE_IDS.PAPER_READING, {
        name: "My Paper Note",
        content: "# Custom Paper Template\n\n{{cursor}}",
      });
      store.setDefaultNewNoteTemplateId(BUILTIN_TEMPLATE_IDS.EXPERIMENT_LOG);
      expect(changeSpy).toHaveBeenCalledTimes(2);
      expect(getDefaultId()).toBe(BUILTIN_TEMPLATE_IDS.EXPERIMENT_LOG);

      // Simulate restart (reset in-memory cache and re-initialize from persisted JSON)
      unsubscribe();
      store.reset();
      const afterRestart = store.init();
      const paper = afterRestart.templates.find(
        (t) => t.id === BUILTIN_TEMPLATE_IDS.PAPER_READING,
      );
      expect(paper?.name).toBe("My Paper Note");
      expect(paper?.content).toBe("# Custom Paper Template\n\n{{cursor}}");
      expect(paper?.isBuiltin).toBe(true);
      expect(paper ? isBuiltinTemplateModified(paper) : false).toBe(true);
      expect(afterRestart.defaultNewNoteTemplateId).toBe(
        BUILTIN_TEMPLATE_IDS.EXPERIMENT_LOG,
      );

      // Restore single built-in template back to canonical default
      const restored = store.restoreBuiltinTemplate(
        BUILTIN_TEMPLATE_IDS.PAPER_READING,
      );
      const restoredPaper = restored.templates.find(
        (t) => t.id === BUILTIN_TEMPLATE_IDS.PAPER_READING,
      );
      expect(restoredPaper?.name).toBe("Paper Reading Note");
      expect(restoredPaper?.content).toContain("Core Problem & Motivation");
      expect(
        restoredPaper ? isBuiltinTemplateModified(restoredPaper) : true,
      ).toBe(false);

      // Restore All resets modified built-ins while preserving user-created templates
      const withCustom = store.savePool({
        ...restored,
        templates: [
          ...restored.templates,
          {
            id: "user-seminar",
            name: "Seminar Notes",
            category: "Custom",
            isBuiltin: false,
            order: 5,
            description: "Weekly seminar summary",
            content: "# Seminar\n\n{{cursor}}",
            updatedAt: "2026-12-17T10:00:00.000Z",
          },
        ],
      });
      expect(withCustom.templates).toHaveLength(expectedCount + 1);
      store.updateTemplate(BUILTIN_TEMPLATE_IDS.CORNELL_STUDY, {
        content: "# Modified Cornell",
      });
      const restoredAll = store.restoreAllBuiltinTemplates();
      expect(restoredAll.templates).toHaveLength(expectedCount + 1);
      expect(
        restoredAll.templates.find(
          (t) => t.id === BUILTIN_TEMPLATE_IDS.CORNELL_STUDY,
        )?.content,
      ).toContain("Cues & Detailed Notes");
      expect(
        restoredAll.templates.find((t) => t.id === "user-seminar")?.name,
      ).toBe("Seminar Notes");
    });

    it("non-destructively merges newly shipped built-in templates into an older 5-template pool while keeping customizations", () => {
      const legacyFive = createBuiltinTemplates().slice(0, 5);
      legacyFive[0] = {
        ...legacyFive[0],
        name: "My Edited Paper Note",
        content: "# Custom Saved Paper\n\n{{cursor}}",
      };
      let poolJson = JSON.stringify({
        schemaVersion: "1.0",
        defaultNewNoteTemplateId: BUILTIN_TEMPLATE_IDS.CORNELL_STUDY,
        syncViaZotero: false,
        templates: legacyFive,
      });
      let defaultId: string = BUILTIN_TEMPLATE_IDS.CORNELL_STUDY;
      let syncEnabled = false;

      const store = createTemplatePoolStore({
        getTemplatePoolJson: () => poolJson,
        setTemplatePoolJson: (json) => {
          poolJson = json;
        },
        getDefaultNewNoteTemplateId: () => defaultId,
        setDefaultNewNoteTemplateId: (id) => {
          defaultId = id;
        },
        getSyncViaZotero: () => syncEnabled,
        setSyncViaZotero: (enabled) => {
          syncEnabled = enabled;
        },
      });

      const upgraded = store.init();
      expect(upgraded.templates).toHaveLength(30);
      expect(upgraded.defaultNewNoteTemplateId).toBe(
        BUILTIN_TEMPLATE_IDS.CORNELL_STUDY,
      );
      expect(
        upgraded.templates.find(
          (t) => t.id === BUILTIN_TEMPLATE_IDS.PAPER_READING,
        )?.name,
      ).toBe("My Edited Paper Note");
      expect(
        upgraded.templates.find(
          (t) => t.id === BUILTIN_TEMPLATE_IDS.THEOREM_PROOF,
        ),
      ).toBeDefined();
      expect(
        upgraded.templates.find(
          (t) => t.id === BUILTIN_TEMPLATE_IDS.PRISMA_SYSTEMATIC_REVIEW,
        ),
      ).toBeDefined();
      expect(poolJson).toContain(BUILTIN_TEMPLATE_IDS.ARCHITECTURE_RFC);
      expect(poolJson).toContain(BUILTIN_TEMPLATE_IDS.DAILY_RESEARCH_JOURNAL);

      // Removing a built-in after migration is respected across restart
      const withoutBlank = store.savePool({
        ...upgraded,
        templates: upgraded.templates.filter(
          (t) => t.id !== BUILTIN_TEMPLATE_IDS.BLANK_NOTE,
        ),
      });
      expect(withoutBlank.templates).toHaveLength(29);

      store.reset();
      const afterRestart = store.init();
      expect(afterRestart.templates).toHaveLength(29);
      expect(
        afterRestart.templates.some(
          (t) => t.id === BUILTIN_TEMPLATE_IDS.BLANK_NOTE,
        ),
      ).toBe(false);
    });
  });

  describe("Editor toolbar Templates quick-insert popover", () => {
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

    it("requests template pool via IPC, lists all 5 starter templates, and inserts selected template cleanly", async () => {
      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(10);

      // Load an empty editable note
      const loadMsg: HostToIframeMessage = {
        channel: IPC_CHANNEL,
        instanceId: "default",
        type: "NOTE_LOAD",
        payload: {
          noteId: 77,
          html: "",
          readOnly: false,
          theme: "light",
          settings: DEFAULT_SETTINGS,
        },
      };
      window.dispatchEvent(
        new MessageEvent("message", { data: loadMsg, source: null }),
      );

      // Click toolbar Templates button -> opens fuzzy Quick Picker & requests template pool via IPC
      const templatesBtn = document.getElementById(
        "prism-templates-btn",
      ) as HTMLButtonElement;
      expect(templatesBtn.disabled).toBe(false);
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
      expect(document.querySelector(".prism-tpl-picker")).not.toBeNull();
      expect(templatesBtn.getAttribute("aria-expanded")).toBe("true");

      // Host returns full template pool
      const listResp: HostToIframeMessage = {
        channel: IPC_CHANNEL,
        instanceId: "default",
        type: "TEMPLATE_LIST_RESPONSE",
        payload: {
          requestId: listReq!.payload.requestId,
          templates: createBuiltinTemplates(),
          defaultNewNoteTemplateId: BUILTIN_TEMPLATE_IDS.PAPER_READING,
        },
      };
      window.dispatchEvent(
        new MessageEvent("message", { data: listResp, source: null }),
      );
      expect(document.querySelectorAll(".prism-tpl-picker-item").length).toBe(
        createBuiltinTemplates().length,
      );

      // Footer launcher opens full Template Gallery window
      const galleryBtn = document.getElementById(
        "prism-tpl-picker-open-gallery",
      ) as HTMLButtonElement;
      galleryBtn.click();

      const openReq = postedMessages.find(
        (
          m,
        ): m is Extract<
          IframeToHostMessage,
          { type: "OPEN_TEMPLATE_GALLERY" }
        > => m.type === "OPEN_TEMPLATE_GALLERY",
      );
      expect(openReq).toBeDefined();
      expect(document.querySelector(".prism-tpl-picker")).toBeNull();

      // Chrome host responds by posting TEMPLATE_INSERT when user picks a template in the Gallery
      const prepared = prepareTemplateForQuickInsert(
        createBuiltinTemplates()[0],
      );
      const insertMsg: HostToIframeMessage = {
        channel: IPC_CHANNEL,
        instanceId: "default",
        type: "TEMPLATE_INSERT",
        payload: {
          renderedMarkdown: prepared.markdown,
          cursorOffset: prepared.cursorOffset,
          ensureBlockBoundary: true,
        },
      };
      window.dispatchEvent(
        new MessageEvent("message", { data: insertMsg, source: null }),
      );

      const snapshotFn = (
        window as unknown as {
          __prismGetSyncSnapshot?: (consume?: boolean) => string | null;
        }
      ).__prismGetSyncSnapshot;
      const snapRaw = snapshotFn?.(false);
      expect(snapRaw).not.toBeNull();
      const snap = JSON.parse(snapRaw!) as { html: string };
      expect(snap.html).toContain("Core Problem");
      expect(snap.html).not.toContain("{{cursor}}");
      expect(snap.html).not.toContain("{{title}}");
      expect(snap.html).not.toContain("{{#publicationTitle}}");

      // Switching to a read-only note disables the Templates toolbar button
      const readOnlyMsg: HostToIframeMessage = {
        channel: IPC_CHANNEL,
        instanceId: "default",
        type: "NOTE_LOAD",
        payload: {
          noteId: 78,
          html: "<p>Locked</p>",
          readOnly: true,
          theme: "dark",
          settings: DEFAULT_SETTINGS,
        },
      };
      window.dispatchEvent(
        new MessageEvent("message", { data: readOnlyMsg, source: null }),
      );
      expect(templatesBtn.disabled).toBe(true);
    });

    it("inserts a clean block boundary before templates inserted mid-paragraph", async () => {
      const mount = document.getElementById(
        "prism-editor-mount",
      ) as HTMLElement;
      const adapter = new CodeMirrorEditorAdapter();
      await adapter.mount(mount, { mode: "live", theme: "light" });
      adapter.resetDocument("");
      adapter.insertAtCursor("Existing line");
      adapter.insertAtCursor("# Cornell Study Note\n\nBody", 22, {
        ensureBlockBoundary: true,
      });
      expect(adapter.getMarkdown()).toBe(
        "Existing line\n\n# Cornell Study Note\n\nBody",
      );

      // Mid-paragraph insertion cleanly breaks before AND after the template block
      adapter.resetDocument("After");
      adapter.insertAtCursor("Before");
      adapter.insertAtCursor("# Split", 7, { ensureBlockBoundary: true });
      expect(adapter.getMarkdown()).toBe("Before\n\n# Split\nAfter");
      adapter.destroy();
    });
  });

  describe("REQ-09: Template Pool Manager Full CRUD & Organization", () => {
    it("creates custom templates with unique IDs, duplicates built-ins cleanly, and enforces delete guards", () => {
      let pool = createInitialTemplatePool({
        timestamp: "2026-12-17T00:00:00.000Z",
      });
      const initialCount = pool.templates.length;

      const first = createTemplateInPool(pool, {
        name: "Robotics Lab Notes",
        category: "Robotics",
        description: "Hardware bring-up checklist.",
        content: "# {{title}}\n\n{{cursor}}",
      });
      pool = first.pool;
      expect(first.template.id).toBe("custom-robotics-lab-notes");
      expect(first.template.isBuiltin).toBe(false);
      expect(first.template.category).toBe("Robotics");
      expect(pool.templates).toHaveLength(initialCount + 1);

      // Duplicate name generates unique suffixed ID
      const second = createTemplateInPool(pool, {
        name: "Robotics Lab Notes",
        category: "Robotics",
        content: "# V2\n\n{{cursor}}",
      });
      pool = second.pool;
      expect(second.template.id).toBe("custom-robotics-lab-notes-2");

      // Duplicating a built-in creates a user-owned copy right after the source
      const dup1 = duplicateTemplateInPool(
        pool,
        BUILTIN_TEMPLATE_IDS.PAPER_READING,
      );
      expect(dup1.template).not.toBeNull();
      expect(dup1.template?.isBuiltin).toBe(false);
      expect(dup1.template?.name).toBe("Paper Reading Note (Copy)");
      expect(dup1.pool.templates[1].id).toBe(dup1.template?.id);

      const dup2 = duplicateTemplateInPool(
        dup1.pool,
        BUILTIN_TEMPLATE_IDS.PAPER_READING,
      );
      expect(dup2.template?.name).toBe("Paper Reading Note (Copy 2)");
      pool = dup2.pool;

      // Deleting the active default template smoothly falls back to a valid default
      pool = {
        ...pool,
        defaultNewNoteTemplateId: first.template.id,
      };
      const delRes = deleteTemplateInPool(pool, first.template.id);
      expect(delRes.deleted).toBe(true);
      expect(delRes.pool.defaultNewNoteTemplateId).toBe(
        BUILTIN_TEMPLATE_IDS.PAPER_READING,
      );
      expect(
        delRes.pool.templates.some((t) => t.id === first.template.id),
      ).toBe(false);

      // Cannot delete the very last remaining template in a pool
      const singlePool = {
        ...pool,
        defaultNewNoteTemplateId: second.template.id,
        templates: [second.template],
      };
      const refused = deleteTemplateInPool(singlePool, second.template.id);
      expect(refused.deleted).toBe(false);
      expect(refused.pool.templates).toHaveLength(1);
    });

    it("reorders templates deterministically by ID list and relative before/after moves", () => {
      const pool = createInitialTemplatePool({
        timestamp: "2026-12-17T00:00:00.000Z",
      });
      const firstId = pool.templates[0].id;
      const secondId = pool.templates[1].id;
      const thirdId = pool.templates[2].id;

      const movedBefore = moveTemplateRelativeInPool(
        pool,
        thirdId,
        firstId,
        "before",
      );
      expect(movedBefore.templates.slice(0, 3).map((t) => t.id)).toEqual([
        thirdId,
        firstId,
        secondId,
      ]);
      expect(movedBefore.templates.map((t) => t.order)).toEqual(
        movedBefore.templates.map((_, i) => i),
      );

      const movedAfter = moveTemplateRelativeInPool(
        movedBefore,
        thirdId,
        secondId,
        "after",
      );
      expect(movedAfter.templates.slice(0, 3).map((t) => t.id)).toEqual([
        firstId,
        secondId,
        thirdId,
      ]);

      const explicitOrder = reorderTemplatesInPool(pool, [secondId, firstId]);
      expect(explicitOrder.templates[0].id).toBe(secondId);
      expect(explicitOrder.templates[1].id).toBe(firstId);
      expect(explicitOrder.templates).toHaveLength(pool.templates.length);
    });

    it("notifies store listeners immediately on CRUD changes and restores all built-ins while preserving custom templates", () => {
      let poolJson = "";
      let defaultId = "";
      let syncEnabled = false;
      const store = createTemplatePoolStore({
        getTemplatePoolJson: () => poolJson,
        setTemplatePoolJson: (json) => {
          poolJson = json;
        },
        getDefaultNewNoteTemplateId: () => defaultId,
        setDefaultNewNoteTemplateId: (id) => {
          defaultId = id;
        },
        getSyncViaZotero: () => syncEnabled,
        setSyncViaZotero: (enabled) => {
          syncEnabled = enabled;
        },
      });

      const observedCounts: number[] = [];
      const unsubscribe = store.onChange((updated) => {
        observedCounts.push(updated.templates.length);
      });

      store.init();
      expect(hasAnyModifiedOrMissingBuiltin(store.getPool())).toBe(false);

      const created = store.createTemplate({
        name: "My Custom Protocol",
        category: "Lab",
        description: "Custom SOP",
        content: "# {{title}}\n\n{{cursor}}",
      });
      expect(created.template.isBuiltin).toBe(false);

      // Modify one built-in and delete another
      store.updateTemplate(BUILTIN_TEMPLATE_IDS.CORNELL_STUDY, {
        name: "Modified Cornell",
      });
      store.deleteTemplate(BUILTIN_TEMPLATE_IDS.BLANK_NOTE);
      expect(hasAnyModifiedOrMissingBuiltin(store.getPool())).toBe(true);

      // Restore all built-ins brings back Blank Note + resets Cornell, while preserving custom template
      const restored = store.restoreAllBuiltinTemplates();
      expect(hasAnyModifiedOrMissingBuiltin(restored)).toBe(false);
      expect(restored.templates.some((t) => t.id === created.template.id)).toBe(
        true,
      );
      expect(
        restored.templates.some(
          (t) => t.id === BUILTIN_TEMPLATE_IDS.BLANK_NOTE,
        ),
      ).toBe(true);
      expect(
        restored.templates.find(
          (t) => t.id === BUILTIN_TEMPLATE_IDS.CORNELL_STUDY,
        )?.name,
      ).toBe("Cornell Study Note");

      // Every mutation emitted live change notifications
      expect(observedCounts.length).toBeGreaterThanOrEqual(4);
      unsubscribe();
    });

    it("exposes all required clickable template variable placeholders", () => {
      const tokens = new Set(TEMPLATE_VARIABLES.map((v) => v.token));
      for (const required of [
        "{{title}}",
        "{{shortTitle}}",
        "{{authors}}",
        "{{firstAuthor}}",
        "{{year}}",
        "{{datePublished}}",
        "{{publicationTitle}}",
        "{{conferenceName}}",
        "{{doi}}",
        "{{url}}",
        "{{abstractNote}}",
        "{{tags}}",
        "{{citekey}}",
        "{{itemKey}}",
        "{{today}}",
        "{{now}}",
        "{{cursor}}",
      ]) {
        expect(tokens.has(required)).toBe(true);
      }
    });
  });
});
