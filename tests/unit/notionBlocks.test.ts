import { Text } from "@codemirror/state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import {
  buildDeleteBlockChange,
  buildDuplicateBlockChange,
  buildInsertBlockBelowChange,
  buildMoveBlockChange,
  buildTurnBlockIntoChange,
  parseMarkdownBlocks,
} from "../../src/editor/markdown/blocks";

function applySpec(
  source: string,
  spec: { from: number; to: number; insert: string },
): string {
  return source.slice(0, spec.from) + spec.insert + source.slice(spec.to);
}

describe("Notion-Style Markdown Block Parser & Atomic Operations", () => {
  it("parses headings, individual paragraph lines, list subtrees, tables, code, math, diagrams, HTML blocks, quotes, HR, TOC, and images", () => {
    const md = [
      "# Multi-Workflow Coordination",
      "",
      "How to construct the dataset",
      "Logistics",
      "Different solvers?",
      "",
      "- Item A",
      "  - Nested A1",
      "- [x] Done task",
      "",
      "| Model | Score |",
      "| --- | ---: |",
      "| Prism | 99.1 |",
      "",
      "```python",
      "print('hi')",
      "```",
      "",
      "```mermaid",
      "graph LR",
      "  A --> B",
      "```",
      "",
      "$$",
      "E = mc^2",
      "$$",
      "",
      "> Quote line 1",
      "> Quote line 2",
      "",
      "<details>",
      "<summary>Proof</summary>",
      "",
      "Details here",
      "",
      "</details>",
      "",
      "![Figure](https://example.com/fig.png)",
      "",
      "---",
      "",
      "[TOC]",
    ].join("\n");

    const blocks = parseMarkdownBlocks(Text.of(md.split("\n")));
    expect(blocks.map((b) => b.kind)).toEqual([
      "heading",
      "paragraph",
      "paragraph",
      "paragraph",
      "list-item",
      "list-item",
      "table",
      "code",
      "diagram",
      "math",
      "blockquote",
      "html",
      "image",
      "hr",
      "toc",
    ]);

    // First list item includes its indented nested child line
    expect(blocks[4].startLine).toBe(7);
    expect(blocks[4].endLine).toBe(8);
    expect(blocks[4].typeLabel).toBe("List");

    // Task item is its own independent block
    expect(blocks[5].startLine).toBe(9);
    expect(blocks[5].endLine).toBe(9);
    expect(blocks[5].typeLabel).toBe("To-do");

    // Multi-line structural blocks expose source toggle
    expect(blocks[6].hasSourceToggle).toBe(true); // table
    expect(blocks[7].hasSourceToggle).toBe(true); // code
    expect(blocks[8].hasSourceToggle).toBe(true); // mermaid diagram
    expect(blocks[9].hasSourceToggle).toBe(true); // math
    expect(blocks[11].hasSourceToggle).toBe(true); // <details>
    expect(blocks[14].hasSourceToggle).toBe(true); // [TOC]
  });

  it("moves blocks cleanly across paragraphs, list subtrees, and multi-line tables without corrupting spacing", () => {
    // 1. Tight Notion-style lines: move 3rd line to top
    const tight = [
      "How to construct the dataset",
      "Logistics",
      "Different solvers?",
    ].join("\n");
    const tightDoc = Text.of(tight.split("\n"));
    const tightBlocks = parseMarkdownBlocks(tightDoc);
    const moveUp = buildMoveBlockChange(tightDoc, tightBlocks, 2, 0)!;
    expect(moveUp).not.toBeNull();
    expect(applySpec(tight, moveUp)).toBe(
      ["Different solvers?", "How to construct the dataset", "Logistics"].join(
        "\n",
      ),
    );
    // Dropping on own slot is a no-op
    expect(buildMoveBlockChange(tightDoc, tightBlocks, 1, 1)).toBeNull();
    expect(buildMoveBlockChange(tightDoc, tightBlocks, 1, 2)).toBeNull();

    // 2. Move list item with nested child below sibling item (stays tight)
    const listMd = ["- First", "  - Child 1", "- Second", "- Third"].join("\n");
    const listDoc = Text.of(listMd.split("\n"));
    const listBlocks = parseMarkdownBlocks(listDoc);
    const moveList = buildMoveBlockChange(listDoc, listBlocks, 0, 2)!;
    expect(applySpec(listMd, moveList)).toBe(
      ["- Second", "- First", "  - Child 1", "- Third"].join("\n"),
    );

    // 3. Move a multi-line table above a heading
    const docMd = [
      "# Heading",
      "",
      "| A | B |",
      "| --- | --- |",
      "| 1 | 2 |",
    ].join("\n");
    const doc = Text.of(docMd.split("\n"));
    const docBlocks = parseMarkdownBlocks(doc);
    const moveTable = buildMoveBlockChange(doc, docBlocks, 1, 0)!;
    expect(applySpec(docMd, moveTable)).toBe(
      ["| A | B |", "| --- | --- |", "| 1 | 2 |", "", "# Heading"].join("\n"),
    );
  });

  it("duplicates, deletes, inserts below, and turns blocks into other Markdown types", () => {
    const src = ["# Title", "", "Different solvers?", "", "- Item 1"].join(
      "\n",
    );
    const doc = Text.of(src.split("\n"));
    const blocks = parseMarkdownBlocks(doc);

    // Duplicate paragraph
    const dup = buildDuplicateBlockChange(doc, blocks[1]);
    expect(applySpec(src, dup)).toBe(
      [
        "# Title",
        "",
        "Different solvers?",
        "",
        "Different solvers?",
        "",
        "- Item 1",
      ].join("\n"),
    );

    // Delete middle block collapses double gaps cleanly
    const del = buildDeleteBlockChange(doc, blocks, 1)!;
    expect(applySpec(src, del)).toBe(["# Title", "", "- Item 1"].join("\n"));

    // Turn paragraph into H2, To-do, Quote, Code, Math, Toggle, and back to Paragraph
    const toH2 = buildTurnBlockIntoChange(doc, blocks[1], "h2")!;
    expect(toH2.insert).toBe("## Different solvers?");
    const toTodo = buildTurnBlockIntoChange(doc, blocks[1], "todo")!;
    expect(toTodo.insert).toBe("- [ ] Different solvers?");
    const toQuote = buildTurnBlockIntoChange(doc, blocks[1], "quote")!;
    expect(toQuote.insert).toBe("> Different solvers?");
    const toCode = buildTurnBlockIntoChange(doc, blocks[1], "code")!;
    expect(toCode.insert).toBe("```\nDifferent solvers?\n```");
    const toMath = buildTurnBlockIntoChange(doc, blocks[1], "math")!;
    expect(toMath.insert).toBe("$$\nDifferent solvers?\n$$");
    const toDetails = buildTurnBlockIntoChange(doc, blocks[1], "details")!;
    expect(toDetails.insert).toContain("<details>");
    expect(toDetails.insert).toContain("<summary>Different solvers?</summary>");

    // Turn heading back into paragraph
    const h1ToP = buildTurnBlockIntoChange(doc, blocks[0], "paragraph")!;
    expect(h1ToP.insert).toBe("Title");

    // Insert table below block
    const insTable = buildInsertBlockBelowChange(doc, blocks[1], "table");
    expect(insTable.openSourceEdit).toBe(true);
    expect(insTable.insert).toContain("| Column 1 | Column 2 |");
  });
});

describe("Notion-Style Block Handles UI & Interactive Menus", () => {
  let host: HTMLDivElement;
  let adapter: CodeMirrorEditorAdapter;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    adapter = new CodeMirrorEditorAdapter();
  });

  afterEach(() => {
    adapter.destroy();
    host.remove();
    document
      .querySelectorAll(".prism-block-menu, .prism-block-drag-ghost")
      .forEach((el) => el.remove());
  });

  it("opens Block Action Menu via Mod+Shift+B / drag handle, executes Turn into, Duplicate, Copy, Move, and Delete, and toggles cleanly with view modes & readOnly", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    await adapter.mount(host, { mode: "live", theme: "dark" });
    adapter.setMarkdown(
      ["# Intro", "", "Different solvers?", "", "Conclusion"].join("\n"),
    );

    const pane = host.querySelector<HTMLElement>(".prism-editor-pane")!;
    expect(pane.classList.contains("prism-has-block-handles")).toBe(true);
    expect(host.querySelector(".prism-block-gutter")).not.toBeNull();
    expect(host.querySelector(".prism-block-add-btn")).not.toBeNull();
    expect(host.querySelector(".prism-block-drag-btn")).not.toBeNull();

    // Place caret on "Different solvers?" and open Block Action Menu via keyboard shortcut
    const cmContent = host.querySelector<HTMLElement>(".cm-content")!;
    // Trigger internal blockHandles openMenuForActiveBlock via Mod-Shift-b
    const textOffset = adapter.getMarkdown().indexOf("Different solvers?");
    expect(textOffset).toBeGreaterThan(0);

    // Click inside line 3 by dispatching keyboard shortcut after moving selection
    // (Use adapter's exposed CM view via synthetic keydown on .cm-content)
    const viewDom = host.querySelector<HTMLElement>(".cm-editor")!;
    expect(viewDom).not.toBeNull();

    // Open block menu for first block (# Intro) via Cmd/Ctrl+Shift+B
    const fireBlockMenuKey = () => {
      cmContent.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "B",
          code: "KeyB",
          keyCode: 66,
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    };

    fireBlockMenuKey();

    let menu = document.querySelector<HTMLElement>(".prism-block-menu");
    expect(menu).not.toBeNull();
    expect(menu?.querySelector(".prism-block-menu-type")?.textContent).toBe(
      "H1",
    );

    // 1. Copy Markdown
    menu!.querySelector<HTMLButtonElement>('[data-action="copy"]')!.click();
    expect(writeText).toHaveBeenCalledWith("# Intro");

    // Re-open menu and execute Duplicate
    fireBlockMenuKey();
    menu = document.querySelector<HTMLElement>(".prism-block-menu");
    menu!
      .querySelector<HTMLButtonElement>('[data-action="duplicate"]')!
      .click();
    expect(adapter.getMarkdown()).toBe(
      [
        "# Intro",
        "",
        "# Intro",
        "",
        "Different solvers?",
        "",
        "Conclusion",
      ].join("\n"),
    );

    // Re-open menu on the duplicated # Intro and Turn into -> H2
    fireBlockMenuKey();
    menu = document.querySelector<HTMLElement>(".prism-block-menu");
    menu!
      .querySelector<HTMLButtonElement>('[data-action="turn-into"]')!
      .click();
    const submenu = document.querySelector<HTMLElement>(".prism-block-submenu");
    expect(submenu).not.toBeNull();
    submenu!.querySelector<HTMLButtonElement>('[data-turn-into="h2"]')!.click();
    expect(adapter.getMarkdown()).toContain("## Intro");

    // Re-open menu and Delete the ## Intro block
    fireBlockMenuKey();
    menu = document.querySelector<HTMLElement>(".prism-block-menu");
    menu!.querySelector<HTMLButtonElement>('[data-action="delete"]')!.click();
    expect(adapter.getMarkdown()).not.toContain("## Intro");

    // 2. Test `+` Add-Block palette filter & insert
    host.querySelector<HTMLButtonElement>(".prism-block-add-btn")!.click();
    const insertMenu = document.querySelector<HTMLElement>(
      ".prism-block-insert-menu",
    );
    expect(insertMenu).not.toBeNull();
    const search = insertMenu!.querySelector<HTMLInputElement>(
      ".prism-block-insert-search",
    )!;
    search.value = "mermaid";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    const visibleItems = insertMenu!.querySelectorAll(
      ".prism-block-insert-item",
    );
    expect(visibleItems.length).toBe(1);
    (visibleItems[0] as HTMLButtonElement).click();
    expect(adapter.getMarkdown()).toContain("```mermaid");

    // 3. Test Alt+ArrowDown keyboard block reordering
    adapter.setMarkdown(["# First", "", "Second"].join("\n"));
    cmContent.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(adapter.getMarkdown()).toBe(["Second", "", "# First"].join("\n"));

    // 4. Disables cleanly in Source mode and Read-Only mode
    adapter.setViewMode("source");
    expect(pane.classList.contains("prism-has-block-handles")).toBe(false);
    adapter.setViewMode("live");
    expect(pane.classList.contains("prism-has-block-handles")).toBe(true);
    adapter.setReadOnly(true);
    expect(pane.classList.contains("prism-has-block-handles")).toBe(false);
  });

  it("supports pointer drag-and-drop on the 6-dot handle with ghost pill and drop indicator", async () => {
    await adapter.mount(host, { mode: "live", theme: "dark" });
    adapter.setMarkdown(
      ["First block", "", "Second block", "", "Third block"].join("\n"),
    );

    const view = (
      adapter as unknown as {
        view: {
          lineBlockAt: (pos: number) => {
            top: number;
            bottom: number;
            height: number;
          };
          documentTop: number;
        };
      }
    ).view;

    // Provide deterministic vertical geometry in jsdom (3 blocks at y=0..30, 40..70, 80..110)
    const docText = adapter.getMarkdown();
    const pos2 = docText.indexOf("Second block");
    const pos3 = docText.indexOf("Third block");
    vi.spyOn(view, "lineBlockAt").mockImplementation((pos: number) => {
      if (pos < pos2) {
        return { top: 0, bottom: 30, height: 30 };
      }
      if (pos < pos3) {
        return { top: 40, bottom: 70, height: 30 };
      }
      return { top: 80, bottom: 110, height: 30 };
    });
    Object.defineProperty(view, "documentTop", {
      configurable: true,
      get: () => 0,
    });

    const pane = host.querySelector<HTMLElement>(".prism-editor-pane")!;
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue({
      top: 0,
      left: 0,
      right: 500,
      bottom: 400,
      width: 500,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // Focus block 3 ("Third block") via Cmd+Shift+B then close so hoveredBlock points at block 1,
    // or directly move mouse over block 3 (y=95) and drag to top (y=5)
    const cmContent = host.querySelector<HTMLElement>(".cm-content")!;
    cmContent.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "B",
        code: "KeyB",
        keyCode: 66,
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );

    const dragBtn = host.querySelector<HTMLButtonElement>(
      ".prism-block-drag-btn",
    )!;
    const makePtr = (type: string, clientY: number) => {
      const ev = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 24,
        clientY,
      });
      Object.defineProperty(ev, "pointerId", { value: 1 });
      return ev;
    };

    // Drag block 0 ("First block") down past block 2 ("Third block", midY=95) -> y=105
    dragBtn.dispatchEvent(makePtr("pointerdown", 15));
    window.dispatchEvent(makePtr("pointermove", 105));

    expect(pane.classList.contains("is-dragging-block")).toBe(true);
    const ghost = document.querySelector<HTMLElement>(
      ".prism-block-drag-ghost",
    );
    expect(ghost).not.toBeNull();
    expect(ghost?.textContent).toContain("First block");
    const dropLine = host.querySelector<HTMLElement>(".prism-block-drop-line")!;
    expect(dropLine.hidden).toBe(false);

    window.dispatchEvent(makePtr("pointerup", 105));

    expect(pane.classList.contains("is-dragging-block")).toBe(false);
    expect(document.querySelector(".prism-block-drag-ghost")).toBeNull();
    expect(adapter.getMarkdown()).toBe(
      ["Second block", "", "Third block", "", "First block"].join("\n"),
    );
  });
});
