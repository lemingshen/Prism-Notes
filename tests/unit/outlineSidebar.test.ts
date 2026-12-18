import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import { extractHeadings } from "../../src/editor/markdown/renderer";
import { StandaloneOutlineController } from "../../src/editor/standaloneOutline";
import {
  buildOutlineTree,
  collectOutlineBranchIds,
  filterOutlineTree,
  findFirstMatchedOutlineNode,
  findOutlineAncestorIds,
  matchOutlineHeadingText,
  resolveVisibleActiveOutlineNode,
} from "../../src/shared/outlineTree";

describe("REQ-15: Live-Synced Outline Sidebar & Click-to-Scroll Navigation", () => {
  describe("Markdown AST extraction & nested H1–H6 tree builder (AC1)", () => {
    it("parses H1–H6 headings from AST with inline code/math, ignores fenced code blocks, and builds nested tree", () => {
      const md = [
        "# Paper Overview",
        "",
        "```markdown",
        "# Not a heading inside code fence",
        "```",
        "",
        "## Method: `Transformer` & $E = mc^2$",
        "",
        "### Architecture",
        "",
        "#### Attention Layer",
        "",
        "##### Head Projection",
        "",
        "###### Complexity Bound",
        "",
        "## Experiments",
        "",
        "#### Skipped Level Under Experiments",
      ].join("\n");

      const headings = extractHeadings(md);
      expect(headings.map((h) => [h.level, h.text])).toEqual([
        [1, "Paper Overview"],
        [2, "Method: Transformer & E = mc^2"],
        [3, "Architecture"],
        [4, "Attention Layer"],
        [5, "Head Projection"],
        [6, "Complexity Bound"],
        [2, "Experiments"],
        [4, "Skipped Level Under Experiments"],
      ]);

      const tree = buildOutlineTree(headings);
      expect(tree).toHaveLength(1);
      expect(tree[0].id).toBe("paper-overview");
      expect(tree[0].depth).toBe(0);
      expect(tree[0].children).toHaveLength(2);

      // Method -> Architecture -> Attention -> Head -> Complexity
      const methodNode = tree[0].children[0];
      expect(methodNode.depth).toBe(1);
      expect(methodNode.parentId).toBe("paper-overview");
      expect(methodNode.children[0].text).toBe("Architecture");
      expect(methodNode.children[0].children[0].text).toBe("Attention Layer");
      expect(methodNode.children[0].children[0].children[0].text).toBe(
        "Head Projection",
      );
      expect(
        methodNode.children[0].children[0].children[0].children[0].text,
      ).toBe("Complexity Bound");

      // Skipped level H4 under H2 nests cleanly at visual depth 2
      const expNode = tree[0].children[1];
      expect(expNode.text).toBe("Experiments");
      expect(expNode.children).toHaveLength(1);
      expect(expNode.children[0].text).toBe("Skipped Level Under Experiments");
      expect(expNode.children[0].depth).toBe(2);

      const branchIds = collectOutlineBranchIds(tree);
      expect(branchIds.has("paper-overview")).toBe(true);
      expect(branchIds.has("experiments")).toBe(true);
      expect(branchIds.has("complexity-bound")).toBe(false);

      // Ancestor resolution & collapsed-branch scroll-spy target
      expect(findOutlineAncestorIds(tree, "complexity-bound")).toEqual([
        "paper-overview",
        methodNode.id,
        "architecture",
        "attention-layer",
        "head-projection",
      ]);
      expect(
        resolveVisibleActiveOutlineNode(
          tree,
          "complexity-bound",
          new Set(["architecture"]),
        ),
      ).toEqual({
        visibleTargetId: "architecture",
        isCollapsedAncestor: true,
      });
      expect(
        resolveVisibleActiveOutlineNode(tree, "complexity-bound", new Set()),
      ).toEqual({
        visibleTargetId: "complexity-bound",
        isCollapsedAncestor: false,
      });
    });
  });

  describe("Collapsible nested outline tree, 150ms live debounce, scroll-spy & empty state (AC1, AC3, AC4)", () => {
    let appEl: HTMLDivElement;
    let sidebarEl: HTMLElement;
    let resizerEl: HTMLDivElement;
    let toggleBtn: HTMLButtonElement;

    beforeEach(() => {
      vi.useFakeTimers();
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
      vi.useRealTimers();
      document.body.innerHTML = "";
    });

    it("renders empty state, nested collapsible branches, preserves collapsed state on 150ms updates, and tracks collapsed ancestors on scroll-spy", () => {
      const selectSpy = vi.fn();
      const outline = new StandaloneOutlineController({
        appEl,
        sidebarEl,
        resizerEl,
        toggleButtons: [toggleBtn],
        onSelectHeading: selectSpy,
      });
      outline.setEnabled(true);

      // AC4: Clean empty state when note has no headings
      expect(sidebarEl.textContent).toContain(
        "No headings yet — add # Heading to build an outline",
      );

      // AC1: Debounced at 150ms
      const headings = extractHeadings(
        "# Part 1\n\n## Section A\n\n### Detail A1\n\n## Section B",
      );
      outline.scheduleHeadingsUpdate(() => headings);
      vi.advanceTimersByTime(100);
      expect(sidebarEl.querySelectorAll(".prism-outline-item")).toHaveLength(0);
      vi.advanceTimersByTime(60);
      expect(sidebarEl.querySelectorAll(".prism-outline-item")).toHaveLength(4);

      // Verify genuine nested ARIA tree DOM
      expect(sidebarEl.querySelector('ul[role="tree"]')).not.toBeNull();
      expect(
        sidebarEl.querySelectorAll('ul[role="group"]').length,
      ).toBeGreaterThanOrEqual(2);

      // Only parent branches with children have disclosure chevrons
      const sectionALi = sidebarEl.querySelector<HTMLLIElement>(
        '.prism-outline-li[data-heading-id="section-a"]',
      )!;
      const sectionBLi = sidebarEl.querySelector<HTMLLIElement>(
        '.prism-outline-li[data-heading-id="section-b"]',
      )!;
      const sectionAChevron = sectionALi.querySelector<HTMLButtonElement>(
        ":scope > .prism-outline-row > .prism-outline-chevron",
      )!;
      expect(sectionAChevron).not.toBeNull();
      expect(
        sectionBLi.querySelector(
          ":scope > .prism-outline-row > .prism-outline-chevron",
        ),
      ).toBeNull();

      // Clicking chevron collapses Section A without firing navigation
      sectionAChevron.click();
      expect(selectSpy).not.toHaveBeenCalled();
      expect(outline.isBranchCollapsed("section-a")).toBe(true);
      expect(sectionALi.classList.contains("is-branch-collapsed")).toBe(true);
      expect(sectionALi.getAttribute("aria-expanded")).toBe("false");

      // AC3: Scroll-spy moving into hidden child `detail-a1` highlights collapsed ancestor `section-a` & scrolls it into view
      const sectionABtn = sectionALi.querySelector<HTMLButtonElement>(
        ":scope > .prism-outline-row > .prism-outline-item",
      )!;
      const scrollSpy = vi.fn();
      sectionABtn.scrollIntoView = scrollSpy;
      outline.setActiveHeading("detail-a1");
      expect(sectionABtn.classList.contains("is-active-ancestor")).toBe(true);
      expect(scrollSpy).toHaveBeenCalledTimes(1);

      // Live heading update with unchanged headings keeps exact same DOM nodes (zero rebuild / zero scroll reset)
      const existingTreeUl = sidebarEl.querySelector('ul[role="tree"]');
      outline.scheduleHeadingsUpdate(() =>
        extractHeadings(
          "# Part 1\n\nExtra body paragraph.\n\n## Section A\n\n### Detail A1\n\n## Section B",
        ),
      );
      vi.advanceTimersByTime(160);
      expect(sidebarEl.querySelector('ul[role="tree"]')).toBe(existingTreeUl);

      // Live heading update with added heading preserves Section A's collapsed state
      const updatedHeadings = extractHeadings(
        "# Part 1\n\n## Section A\n\n### Detail A1\n\n### Detail A2\n\n## Section B",
      );
      outline.scheduleHeadingsUpdate(() => updatedHeadings);
      vi.advanceTimersByTime(160);
      expect(outline.isBranchCollapsed("section-a")).toBe(true);

      // Keyboard ArrowRight expands collapsed branch
      const refreshedSectionABtn = sidebarEl.querySelector<HTMLButtonElement>(
        '.prism-outline-item[data-heading-id="section-a"]',
      )!;
      refreshedSectionABtn.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
      expect(outline.isBranchCollapsed("section-a")).toBe(false);

      outline.destroy();
    });
  });

  describe("Click-to-scroll editor focus & live cursor scroll-spy integration (AC2 & AC3)", () => {
    let mountEl: HTMLDivElement;
    let appEl: HTMLDivElement;
    let sidebarEl: HTMLElement;
    let resizerEl: HTMLDivElement;
    let adapter: CodeMirrorEditorAdapter;
    let outline: StandaloneOutlineController;

    beforeEach(async () => {
      document.body.innerHTML = `
        <div id="app" class="prism-app">
          <aside id="sidebar" class="prism-outline" hidden></aside>
          <div id="resizer" class="prism-outline-resizer" hidden></div>
          <div id="mount"></div>
        </div>
      `;
      appEl = document.getElementById("app") as HTMLDivElement;
      sidebarEl = document.getElementById("sidebar") as HTMLElement;
      resizerEl = document.getElementById("resizer") as HTMLDivElement;
      mountEl = document.getElementById("mount") as HTMLDivElement;

      Object.defineProperty(window, "matchMedia", {
        writable: true,
        value: vi.fn().mockReturnValue({
          matches: false,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
      });

      adapter = new CodeMirrorEditorAdapter();
      await adapter.mount(mountEl, { mode: "live", theme: "light" });

      outline = new StandaloneOutlineController({
        appEl,
        sidebarEl,
        resizerEl,
        toggleButtons: [],
        onSelectHeading: (id) => {
          adapter.scrollToHeading(id);
        },
      });
      outline.setEnabled(true);
      adapter.onActiveHeadingChange((id) => {
        outline.setActiveHeading(id);
      });
    });

    afterEach(() => {
      outline.destroy();
      adapter.destroy();
      document.body.innerHTML = "";
    });

    it("places editor focus at the exact start of the clicked heading line and updates outline highlight", () => {
      const md = [
        "# Introduction",
        "",
        "Opening paragraph.",
        "",
        "## Methodology",
        "",
        "Method details here.",
        "",
        "### Evaluation",
        "",
        "Results summary.",
      ].join("\n");

      adapter.resetDocument(md);
      outline.setHeadings(adapter.getHeadings());

      const evalBtn = sidebarEl.querySelector<HTMLButtonElement>(
        '.prism-outline-item[data-heading-id="evaluation"]',
      )!;
      expect(evalBtn).not.toBeNull();

      // Click Evaluation in the outline sidebar
      evalBtn.click();

      // Editor receives focus and active heading highlights Evaluation
      expect(evalBtn.classList.contains("is-active")).toBe(true);
      expect(mountEl.contains(document.activeElement)).toBe(true);

      // In Live Render Mode, caret lands at the visual start of heading text (right after `### `)
      // so typing never breaks the hidden ATX heading marker
      const expectedLiveOffset = md.indexOf("Evaluation");
      const getSel = () =>
        (
          adapter as unknown as {
            view?: { state: { selection: { main: { head: number } } } };
          }
        ).view?.state.selection.main.head;
      expect(getSel()).toBe(expectedLiveOffset);

      // In Raw Source Mode, caret lands at `line.from` (before `### `)
      adapter.setViewMode("source");
      evalBtn.click();
      expect(getSel()).toBe(md.indexOf("### Evaluation"));
    });
  });

  describe("REQ-16: Outline Filtering, Quick Toggle & Expand/Collapse All Controls", () => {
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

    it("filters headings in real time while preserving ancestor hierarchy and computing multi-token highlight ranges (AC2)", () => {
      const headings = extractHeadings(
        [
          "# Research Synthesis",
          "## Background",
          "### Historical Context",
          "## Methodology",
          "### Attention Layer Design",
          "#### Sparse Attention Pruning",
          "## Unrelated Appendix",
        ].join("\n\n"),
      );
      const tree = buildOutlineTree(headings);

      // Multi-token & repeated-token matching highlights every occurrence accurately
      expect(
        matchOutlineHeadingText("Sparse Attention Pruning", "att prun"),
      ).toEqual([
        [7, 10],
        [17, 21],
      ]);
      expect(
        matchOutlineHeadingText("Loss Function & Loss Ablation", "loss"),
      ).toEqual([
        [0, 4],
        [16, 20],
      ]);

      const filtered = filterOutlineTree(tree, "sparse");
      expect(filtered.matchCount).toBe(1);
      expect(filtered.visibleCount).toBe(4); // Research Synthesis -> Methodology -> Attention Layer Design -> Sparse Attention Pruning
      expect(filtered.nodes).toHaveLength(1);
      expect(filtered.nodes[0].id).toBe("research-synthesis");
      expect(filtered.nodes[0].isContextAncestor).toBe(true);
      expect(filtered.nodes[0].children).toHaveLength(1);
      expect(filtered.nodes[0].children[0].id).toBe("methodology");
      expect(filtered.nodes[0].children[0].isContextAncestor).toBe(true);
      expect(filtered.nodes[0].children[0].children[0].id).toBe(
        "attention-layer-design",
      );
      expect(
        filtered.nodes[0].children[0].children[0].children[0].matchedSelf,
      ).toBe(true);
      expect(findFirstMatchedOutlineNode(filtered.nodes)?.id).toBe(
        "sparse-attention-pruning",
      );
    });

    it("wires real-time filter input, Enter jump, Escape clear, pre-filter collapse restoration, Expand/Collapse All, and Cmd/Ctrl+Shift+L (AC1, AC2, AC3)", () => {
      const selectSpy = vi.fn();
      const focusEditorSpy = vi.fn();
      const outline = new StandaloneOutlineController({
        appEl,
        sidebarEl,
        resizerEl,
        toggleButtons: [toggleBtn],
        onSelectHeading: selectSpy,
        onRequestEditorFocus: focusEditorSpy,
      });
      outline.setEnabled(true);

      const headings = extractHeadings(
        [
          "# Paper Notes",
          "## Introduction",
          "### Motivation",
          "## Architecture",
          "### Attention Kernel",
          "## Conclusion",
        ].join("\n\n"),
      );
      outline.setHeadings(headings);

      const expandAllBtn = sidebarEl.querySelector<HTMLButtonElement>(
        "#prism-outline-expand-all",
      )!;
      const collapseAllBtn = sidebarEl.querySelector<HTMLButtonElement>(
        "#prism-outline-collapse-all",
      )!;
      const filterInput = sidebarEl.querySelector<HTMLInputElement>(
        "#prism-outline-filter-input",
      )!;
      const countBadge = sidebarEl.querySelector<HTMLElement>(
        ".prism-outline-count",
      )!;

      // AC3: Initially all branches expanded -> Expand All disabled, Collapse All enabled
      expect(expandAllBtn.disabled).toBe(true);
      expect(collapseAllBtn.disabled).toBe(false);

      // Clicking Collapse All collapses every branch in one click
      collapseAllBtn.click();
      expect(outline.isBranchCollapsed("paper-notes")).toBe(true);
      expect(outline.isBranchCollapsed("introduction")).toBe(true);
      expect(outline.isBranchCollapsed("architecture")).toBe(true);
      expect(expandAllBtn.disabled).toBe(false);
      expect(collapseAllBtn.disabled).toBe(true);

      // AC2: Typing in filter input reveals hidden matched child with preserved ancestor hierarchy & highlighted <mark>
      filterInput.value = "kernel";
      filterInput.dispatchEvent(new Event("input", { bubbles: true }));
      expect(countBadge.textContent).toBe("1/6");
      const visibleIds = Array.from(
        sidebarEl.querySelectorAll<HTMLButtonElement>(".prism-outline-item"),
      ).map((btn) => btn.dataset.headingId);
      expect(visibleIds).toEqual([
        "paper-notes",
        "architecture",
        "attention-kernel",
      ]);
      // Ancestors are auto-expanded during filter so matched child is visible
      expect(outline.isBranchCollapsed("paper-notes")).toBe(false);
      expect(outline.isBranchCollapsed("architecture")).toBe(false);
      expect(sidebarEl.querySelector(".prism-outline-match")?.textContent).toBe(
        "Kernel",
      );

      // Pressing Enter inside filter jumps directly to the first matched heading
      filterInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      expect(selectSpy).toHaveBeenCalledWith("attention-kernel");

      // Non-matching query displays friendly empty state with Clear filter button
      filterInput.value = "nonexistent-xyz";
      filterInput.dispatchEvent(new Event("input", { bubbles: true }));
      expect(countBadge.textContent).toBe("0/6");
      expect(sidebarEl.textContent).toContain("No headings match");
      const clearEmptyBtn = sidebarEl.querySelector<HTMLButtonElement>(
        ".prism-outline-clear-filter-btn",
      )!;
      clearEmptyBtn.click();
      expect(outline.getFilterQuery()).toBe("");
      expect(countBadge.textContent).toBe("6");

      // Clearing filter restores the exact pre-filter collapsed branch state!
      expect(outline.isBranchCollapsed("paper-notes")).toBe(true);
      expect(outline.isBranchCollapsed("architecture")).toBe(true);

      // Clicking Expand All expands every branch in one click
      expandAllBtn.click();
      expect(outline.isBranchCollapsed("paper-notes")).toBe(false);
      expect(outline.isBranchCollapsed("introduction")).toBe(false);
      expect(outline.isBranchCollapsed("architecture")).toBe(false);
      expect(expandAllBtn.disabled).toBe(true);
      expect(collapseAllBtn.disabled).toBe(false);

      // AC1: Cmd/Ctrl + Shift + L (including IME KeyL code) collapses sidebar and returns focus to editor
      filterInput.focus();
      filterInput.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Process",
          code: "KeyL",
          metaKey: true,
          shiftKey: true,
          bubbles: true,
        }),
      );
      expect(outline.isCollapsed()).toBe(true);
      expect(focusEditorSpy).toHaveBeenCalledTimes(1);
      expect(countBadge.classList.contains("is-filtering")).toBe(false);
      toggleBtn.click();
      expect(outline.isCollapsed()).toBe(false);

      outline.destroy();
    });
  });
});
