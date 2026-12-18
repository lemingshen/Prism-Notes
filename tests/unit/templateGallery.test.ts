import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUILTIN_TEMPLATE_IDS,
  createBuiltinTemplates,
} from "../../src/shared/builtinTemplates";
import {
  IPC_CHANNEL,
  type GalleryToHostMessage,
  type HostToGalleryMessage,
} from "../../src/shared/ipc";

function mountGalleryDom(): void {
  document.body.innerHTML = `
    <div id="prism-gallery-app">
      <div id="prism-gallery-browse-view">
        <header>
          <span id="prism-gallery-subtitle"></span>
          <span id="prism-gallery-count">0</span>
          <input type="search" id="prism-gallery-search" />
          <button type="button" id="prism-gallery-search-clear" hidden>&times;</button>
          <button type="button" id="prism-gallery-restore-all-btn" hidden>Restore Built-ins</button>
          <button type="button" id="prism-gallery-new-btn"><span>New Template</span></button>
        </header>
        <nav id="prism-gallery-categories"></nav>
        <main>
          <section>
            <div id="prism-gallery-grid" role="listbox"></div>
            <div id="prism-gallery-empty" hidden>
              <button type="button" id="prism-gallery-reset-filters">Reset filters</button>
              <button type="button" id="prism-gallery-empty-new-btn">+ New Template</button>
            </div>
          </section>
          <aside id="prism-gallery-inspector">
            <span id="prism-inspector-icon"></span>
            <h2 id="prism-inspector-title"></h2>
            <div id="prism-inspector-badges"></div>
            <p id="prism-inspector-desc"></p>
            <button type="button" id="prism-gallery-edit-btn">Edit</button>
            <button type="button" id="prism-gallery-duplicate-btn">Duplicate</button>
            <button type="button" id="prism-gallery-move-up-btn">Move Up</button>
            <button type="button" id="prism-gallery-move-down-btn">Move Down</button>
            <button type="button" id="prism-gallery-delete-btn">Delete</button>
            <div id="prism-inspector-features"></div>
            <div id="prism-inspector-context" hidden></div>
            <button type="button" class="prism-preview-toggle-btn" data-preview-mode="rendered" aria-pressed="true">Rendered</button>
            <button type="button" class="prism-preview-toggle-btn" data-preview-mode="markdown" aria-pressed="false">Markdown</button>
            <article id="prism-inspector-rendered"></article>
            <pre id="prism-inspector-source" hidden><code id="prism-inspector-source-code"></code></pre>
            <button type="button" id="prism-gallery-default-btn">Set as Default</button>
            <button type="button" id="prism-gallery-restore-btn" hidden>Restore Default</button>
            <button type="button" id="prism-gallery-use-btn">
              <span>Use this template</span>
              <kbd class="prism-btn-kbd"></kbd>
            </button>
          </aside>
        </main>
      </div>

      <div id="prism-gallery-studio-view" hidden>
        <button type="button" id="prism-studio-back-btn">Back</button>
        <span id="prism-studio-heading">New Template</span>
        <span id="prism-studio-dirty-pill" hidden>Unsaved</span>
        <button type="button" class="prism-studio-mode-btn" data-studio-mode="live" aria-pressed="true">Live</button>
        <button type="button" class="prism-studio-mode-btn" data-studio-mode="split" aria-pressed="false">Split</button>
        <button type="button" class="prism-studio-mode-btn" data-studio-mode="source" aria-pressed="false">Source</button>
        <button type="button" id="prism-studio-cancel-btn">Cancel</button>
        <button type="button" id="prism-studio-save-btn">Save Template</button>
        <button type="button" id="prism-studio-save-use-btn">Save &amp; Use</button>
        <input type="text" id="prism-studio-name" />
        <input type="text" id="prism-studio-category" list="prism-studio-category-list" />
        <datalist id="prism-studio-category-list"></datalist>
        <input type="text" id="prism-studio-desc" />
        <div id="prism-studio-editor-mount"></div>
        <span id="prism-studio-stats"></span>
        <span id="prism-studio-var-feedback"></span>
        <input type="search" id="prism-studio-var-search" />
        <div id="prism-studio-vars-list"></div>
      </div>

      <div id="prism-gallery-confirm-backdrop" hidden>
        <h2 id="prism-confirm-title"></h2>
        <p id="prism-confirm-message"></p>
        <button type="button" id="prism-confirm-cancel">Cancel</button>
        <button type="button" id="prism-confirm-ok">Delete</button>
      </div>
    </div>
  `;
}

describe("Template Market Gallery & Manager (REQ-08 + REQ-09)", () => {
  const postedMessages: GalleryToHostMessage[] = [];
  let postMessageSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    postedMessages.length = 0;
    mountGalleryDom();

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
          postedMessages.push(data as GalleryToHostMessage);
        }
      });
  });

  afterEach(() => {
    postMessageSpy.mockRestore();
    vi.resetModules();
    document.body.innerHTML = "";
    delete document.documentElement.dataset.theme;
  });

  it("renders visual market cards, live Rendered/Markdown previews, filters, and CRUD actions", async () => {
    await import("../../src/editor/galleryMain");

    expect(postedMessages.some((m) => m.type === "GALLERY_READY")).toBe(true);

    // Customize Cornell Study Note to verify Customized badge, Restore Default & Restore Built-ins
    const templates = createBuiltinTemplates().map((tpl) =>
      tpl.id === BUILTIN_TEMPLATE_IDS.CORNELL_STUDY
        ? {
            ...tpl,
            content: "# Custom Cornell\n\n- **Topic:** {{cursor}}",
          }
        : tpl,
    );

    const stateMsg: HostToGalleryMessage = {
      channel: IPC_CHANNEL,
      instanceId: "default",
      type: "GALLERY_STATE",
      payload: {
        templates,
        defaultNewNoteTemplateId: BUILTIN_TEMPLATE_IDS.PAPER_READING,
        mode: "insert",
        canInsert: true,
        theme: "dark",
        surfaceColors: {
          bg: "#1e1e1e",
          subtleBg: "#272727",
          border: "rgba(255, 255, 255, 0.12)",
        },
      },
    };
    window.dispatchEvent(
      new MessageEvent("message", { data: stateMsg, source: null }),
    );

    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.getElementById("prism-gallery-count")?.textContent).toBe(
      "30",
    );
    expect(
      (
        document.getElementById(
          "prism-gallery-restore-all-btn",
        ) as HTMLButtonElement
      ).hidden,
    ).toBe(false);

    const cards = document.querySelectorAll<HTMLElement>(".prism-gallery-card");
    expect(cards).toHaveLength(30);
    expect(cards[0].draggable).toBe(true);

    // Category bar shows "All" + all 7 template categories
    const catPills =
      document.querySelectorAll<HTMLButtonElement>(".prism-cat-pill");
    expect(catPills).toHaveLength(8);

    // Live Rendered Preview defaults to Paper Reading Note with zero raw placeholders
    const renderedEl = document.getElementById("prism-inspector-rendered")!;
    expect(renderedEl.hidden).toBe(false);
    expect(renderedEl.textContent).toContain("Core Problem & Motivation");
    expect(renderedEl.textContent).not.toContain("{{title}}");
    expect(renderedEl.textContent).not.toContain("{{cursor}}");

    // Click Algorithm & Complexity Analysis -> updates selection in-place without rebuilding card DOM nodes
    const firstCardNodeBefore = cards[0];
    const algoCard = Array.from(cards).find(
      (c) => c.dataset.templateId === BUILTIN_TEMPLATE_IDS.ALGORITHM_ANALYSIS,
    )!;
    algoCard.click();
    expect(document.querySelector(".prism-gallery-card")).toBe(
      firstCardNodeBefore,
    );
    expect(algoCard.getAttribute("aria-selected")).toBe("true");
    expect(renderedEl.querySelector(".katex")).not.toBeNull();

    // Click PRISMA Systematic Review Protocol -> hydrates live Mermaid SVG diagram
    const prismaCard = Array.from(cards).find(
      (c) =>
        c.dataset.templateId === BUILTIN_TEMPLATE_IDS.PRISMA_SYSTEMATIC_REVIEW,
    )!;
    prismaCard.click();
    expect(renderedEl.querySelector(".prism-live-diagram svg")).not.toBeNull();

    // Category pill filtering works cleanly (Writing -> 3 templates)
    const writingPill = document.querySelector<HTMLButtonElement>(
      '.prism-cat-pill[data-category="Writing"]',
    )!;
    writingPill.click();
    expect(document.querySelectorAll(".prism-gallery-card")).toHaveLength(3);
    document
      .querySelector<HTMLButtonElement>('.prism-cat-pill[data-category="All"]')!
      .click();
    expect(document.querySelectorAll(".prism-gallery-card")).toHaveLength(30);

    // Button reordering moves selected template and dispatches GALLERY_REORDER_TEMPLATES
    const firstCard = document.querySelector<HTMLElement>(
      ".prism-gallery-card",
    )!;
    firstCard.click();
    const moveDownBtn = document.getElementById(
      "prism-gallery-move-down-btn",
    ) as HTMLButtonElement;
    moveDownBtn.click();
    const reorderMsg = postedMessages.at(-1);
    expect(reorderMsg?.type).toBe("GALLERY_REORDER_TEMPLATES");
    if (reorderMsg?.type === "GALLERY_REORDER_TEMPLATES") {
      expect(reorderMsg.payload.orderedIds[0]).toBe(
        BUILTIN_TEMPLATE_IDS.LITERATURE_SYNTHESIS,
      );
      expect(reorderMsg.payload.orderedIds[1]).toBe(
        BUILTIN_TEMPLATE_IDS.PAPER_READING,
      );
    }

    // Duplicate posts GALLERY_DUPLICATE_TEMPLATE
    document.getElementById("prism-gallery-duplicate-btn")?.click();
    expect(postedMessages.at(-1)).toMatchObject({
      type: "GALLERY_DUPLICATE_TEMPLATE",
      payload: { templateId: BUILTIN_TEMPLATE_IDS.PAPER_READING },
    });

    // Delete prompts confirmation dialog with Tab focus trap; canceling does not post, confirming posts GALLERY_DELETE_TEMPLATE
    const confirmBackdrop = document.getElementById(
      "prism-gallery-confirm-backdrop",
    )!;
    const confirmCancel = document.getElementById("prism-confirm-cancel")!;
    const confirmOk = document.getElementById("prism-confirm-ok")!;
    document.getElementById("prism-gallery-delete-btn")?.click();
    expect(confirmBackdrop.hidden).toBe(false);
    expect(document.activeElement).toBe(confirmCancel);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    expect(document.activeElement).toBe(confirmOk);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    expect(document.activeElement).toBe(confirmCancel);
    const countBeforeCancel = postedMessages.length;
    confirmCancel.click();
    expect(confirmBackdrop.hidden).toBe(true);
    expect(postedMessages.length).toBe(countBeforeCancel);

    document.getElementById("prism-gallery-delete-btn")?.click();
    document.getElementById("prism-confirm-ok")?.click();
    expect(confirmBackdrop.hidden).toBe(true);
    expect(postedMessages.at(-1)).toMatchObject({
      type: "GALLERY_DELETE_TEMPLATE",
      payload: { templateId: BUILTIN_TEMPLATE_IDS.PAPER_READING },
    });

    // Restore Built-ins prompts confirmation and posts GALLERY_RESTORE_ALL_BUILTINS
    document.getElementById("prism-gallery-restore-all-btn")?.click();
    expect(confirmBackdrop.hidden).toBe(false);
    document.getElementById("prism-confirm-ok")?.click();
    expect(postedMessages.at(-1)).toMatchObject({
      type: "GALLERY_RESTORE_ALL_BUILTINS",
      payload: {},
    });

    // Click Experiment & Code Reproduction Log -> verify Markdown source toggle + Use + Set as Default
    const expCard = Array.from(
      document.querySelectorAll<HTMLElement>(".prism-gallery-card"),
    ).find(
      (c) => c.dataset.templateId === BUILTIN_TEMPLATE_IDS.EXPERIMENT_LOG,
    )!;
    expCard.click();
    document
      .querySelector<HTMLButtonElement>(
        '.prism-preview-toggle-btn[data-preview-mode="markdown"]',
      )
      ?.click();
    expect(
      document.querySelector(".prism-var-token.is-cursor")?.textContent,
    ).toBe("{{cursor}}");

    document.getElementById("prism-gallery-default-btn")?.click();
    expect(postedMessages.at(-1)).toMatchObject({
      type: "GALLERY_SET_DEFAULT",
      payload: { templateId: BUILTIN_TEMPLATE_IDS.EXPERIMENT_LOG },
    });

    document.getElementById("prism-gallery-use-btn")?.click();
    expect(postedMessages.at(-1)).toMatchObject({
      type: "GALLERY_USE_TEMPLATE",
      payload: { templateId: BUILTIN_TEMPLATE_IDS.EXPERIMENT_LOG },
    });

    // Search filters to Cornell Study Note and exposes Restore Default for customized built-in
    const searchInput = document.getElementById(
      "prism-gallery-search",
    ) as HTMLInputElement;
    searchInput.value = "cornell";
    searchInput.dispatchEvent(new Event("input"));
    expect(document.querySelectorAll(".prism-gallery-card")).toHaveLength(1);
    document.getElementById("prism-gallery-restore-btn")?.click();
    expect(postedMessages.at(-1)).toMatchObject({
      type: "GALLERY_RESTORE_DEFAULT",
      payload: { templateId: BUILTIN_TEMPLATE_IDS.CORNELL_STUDY },
    });

    // Non-matching search shows empty state; Reset filters restores all 30 cards
    searchInput.value = "nonexistent-keyword-xyz";
    searchInput.dispatchEvent(new Event("input"));
    expect(document.getElementById("prism-gallery-empty")?.hidden).toBe(false);
    document.getElementById("prism-gallery-reset-filters")?.click();
    expect(document.getElementById("prism-gallery-empty")?.hidden).toBe(true);
    expect(document.querySelectorAll(".prism-gallery-card")).toHaveLength(30);

    // Pressing Escape posts GALLERY_CLOSE
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(postedMessages.at(-1)).toMatchObject({
      type: "GALLERY_CLOSE",
      payload: {},
    });
  });

  it("opens Prism Notes' own CodeMirror Markdown Studio with clickable variable placeholders to create and edit templates (REQ-09 AC2)", async () => {
    await import("../../src/editor/galleryMain");

    const stateMsg: HostToGalleryMessage = {
      channel: IPC_CHANNEL,
      instanceId: "default",
      type: "GALLERY_STATE",
      payload: {
        templates: createBuiltinTemplates(),
        defaultNewNoteTemplateId: BUILTIN_TEMPLATE_IDS.PAPER_READING,
        mode: "insert",
        canInsert: true,
        theme: "light",
      },
    };
    window.dispatchEvent(
      new MessageEvent("message", { data: stateMsg, source: null }),
    );

    // Filter by "Writing" first, then create a template in a brand-new "Robotics" category
    document
      .querySelector<HTMLButtonElement>(
        '.prism-cat-pill[data-category="Writing"]',
      )
      ?.click();
    expect(document.querySelectorAll(".prism-gallery-card")).toHaveLength(3);

    // Click "+ New Template" -> opens Studio view and mounts CodeMirror 6 editor
    document.getElementById("prism-gallery-new-btn")?.click();
    await new Promise((resolve) => setTimeout(resolve, 25));

    const browseView = document.getElementById("prism-gallery-browse-view")!;
    const studioView = document.getElementById("prism-gallery-studio-view")!;
    expect(browseView.hidden).toBe(true);
    expect(studioView.hidden).toBe(false);
    expect(
      document.querySelector("#prism-studio-editor-mount .cm-editor"),
    ).not.toBeNull();

    // Side panel lists clickable variable placeholders and supports filtering
    const varItems = document.querySelectorAll(".prism-var-item");
    expect(varItems.length).toBeGreaterThanOrEqual(17);

    const varSearch = document.getElementById(
      "prism-studio-var-search",
    ) as HTMLInputElement;
    varSearch.value = "citekey";
    varSearch.dispatchEvent(new Event("input"));
    const citekeyBtn = document.querySelector<HTMLButtonElement>(
      '.prism-var-item[data-variable-token="{{citekey}}"]',
    )!;
    expect(citekeyBtn).not.toBeNull();

    // Clicking a variable placeholder inserts it directly into the CodeMirror editor
    citekeyBtn.click();
    expect(
      document.getElementById("prism-studio-var-feedback")?.textContent,
    ).toContain("{{citekey}}");

    // Empty name blocks save and marks input invalid
    const nameInput = document.getElementById(
      "prism-studio-name",
    ) as HTMLInputElement;
    const beforeInvalidSave = postedMessages.length;
    document.getElementById("prism-studio-save-btn")?.click();
    expect(nameInput.classList.contains("is-invalid")).toBe(true);
    expect(postedMessages.length).toBe(beforeInvalidSave);

    // Fill metadata and save -> dispatches GALLERY_CREATE_TEMPLATE containing inserted {{citekey}}
    nameInput.value = "Hardware Bring-Up Log";
    nameInput.dispatchEvent(new Event("input"));
    const catInput = document.getElementById(
      "prism-studio-category",
    ) as HTMLInputElement;
    catInput.value = "Robotics";
    const descInput = document.getElementById(
      "prism-studio-desc",
    ) as HTMLInputElement;
    descInput.value = "Step-by-step embedded bring-up checklist";

    document.getElementById("prism-studio-save-btn")?.click();
    const createMsg = postedMessages.at(-1);
    expect(createMsg?.type).toBe("GALLERY_CREATE_TEMPLATE");
    if (createMsg?.type === "GALLERY_CREATE_TEMPLATE") {
      expect(createMsg.payload.name).toBe("Hardware Bring-Up Log");
      expect(createMsg.payload.category).toBe("Robotics");
      expect(createMsg.payload.description).toBe(
        "Step-by-step embedded bring-up checklist",
      );
      expect(createMsg.payload.content).toContain("{{citekey}}");
      expect(createMsg.payload.useImmediately).toBe(false);
    }
    expect(browseView.hidden).toBe(false);

    // Simulate host returning updated pool containing the new "Robotics" template -> auto-clears "Writing" filter so it's visible & selected
    const createdTemplate = {
      id: "custom-hardware-bring-up-log",
      name: "Hardware Bring-Up Log",
      category: "Robotics",
      isBuiltin: false,
      order: 30,
      description: "Step-by-step embedded bring-up checklist",
      content: "# {{title}}\n\n{{citekey}}",
      updatedAt: "2026-12-17T12:00:00.000Z",
    };
    const updatedStateMsg: HostToGalleryMessage = {
      channel: IPC_CHANNEL,
      instanceId: "default",
      type: "GALLERY_STATE",
      payload: {
        templates: [...createBuiltinTemplates(), createdTemplate],
        defaultNewNoteTemplateId: BUILTIN_TEMPLATE_IDS.PAPER_READING,
        mode: "insert",
        canInsert: true,
        theme: "light",
        selectedTemplateId: createdTemplate.id,
      },
    };
    window.dispatchEvent(
      new MessageEvent("message", { data: updatedStateMsg, source: null }),
    );
    expect(document.getElementById("prism-inspector-title")?.textContent).toBe(
      "Hardware Bring-Up Log",
    );
    expect(
      document
        .querySelector<HTMLButtonElement>(
          '.prism-cat-pill[data-category="All"]',
        )
        ?.getAttribute("aria-pressed"),
    ).toBe("true");

    // Edit an existing template -> opens Studio pre-filled and posts GALLERY_UPDATE_TEMPLATE
    document.getElementById("prism-gallery-edit-btn")?.click();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(studioView.hidden).toBe(false);
    expect(nameInput.value).toBe("Hardware Bring-Up Log");

    nameInput.value = "Hardware Bring-Up Log v2";
    nameInput.dispatchEvent(new Event("input"));
    document.getElementById("prism-studio-save-use-btn")?.click();
    expect(postedMessages.at(-1)).toMatchObject({
      type: "GALLERY_UPDATE_TEMPLATE",
      payload: {
        templateId: createdTemplate.id,
        name: "Hardware Bring-Up Log v2",
        useImmediately: true,
      },
    });
  });

  it("renders live bibliographic metadata interpolation in the gallery preview when opened with contextItem (REQ-10)", async () => {
    await import("../../src/editor/galleryMain");

    const stateMsg: HostToGalleryMessage = {
      channel: IPC_CHANNEL,
      instanceId: "default",
      type: "GALLERY_STATE",
      payload: {
        templates: createBuiltinTemplates(),
        defaultNewNoteTemplateId: BUILTIN_TEMPLATE_IDS.PAPER_READING,
        mode: "insert",
        canInsert: true,
        theme: "light",
        contextItem: {
          title: "Attention Is All You Need",
          authors: "Ashish Vaswani, Noam Shazeer",
          year: "2017",
          publicationTitle: "NeurIPS",
          doi: "10.48550/arXiv.1706.03762",
        },
      },
    };
    window.dispatchEvent(
      new MessageEvent("message", { data: stateMsg, source: null }),
    );

    const contextEl = document.getElementById("prism-inspector-context")!;
    expect(contextEl.hidden).toBe(false);
    expect(contextEl.textContent).toContain("Attention Is All You Need");

    const renderedEl = document.getElementById("prism-inspector-rendered")!;
    expect(renderedEl.textContent).toContain("Attention Is All You Need");
    expect(renderedEl.textContent).toContain(
      "Ashish Vaswani, Noam Shazeer (2017)",
    );
    expect(renderedEl.textContent).toContain("NeurIPS");
    expect(renderedEl.textContent).toContain("10.48550/arXiv.1706.03762");
    expect(renderedEl.textContent).not.toContain("{{title}}");
  });
});
