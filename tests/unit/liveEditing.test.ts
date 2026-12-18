import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import { prismBlockKeymap } from "../../src/editor/blockKeymap";
import {
  activeEditBlockField,
  livePreviewField,
} from "../../src/editor/livePreview";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";

function pressKey(
  container: HTMLElement,
  key: string,
  opts: Partial<KeyboardEventInit> = {},
): void {
  const contentEl = container.querySelector(".cm-content");
  expect(contentEl).not.toBeNull();
  contentEl?.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...opts,
    }),
  );
}

function getInternalView(adapter: CodeMirrorEditorAdapter): EditorView {
  const view = (adapter as unknown as { view: EditorView | null }).view;
  if (!view) {
    throw new Error("Expected mounted EditorView");
  }
  return view;
}

async function withLiveEditor(
  initialMarkdown: string,
  fn: (
    container: HTMLElement,
    adapter: CodeMirrorEditorAdapter,
    view: EditorView,
  ) => void,
): Promise<void> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const adapter = new CodeMirrorEditorAdapter();
  try {
    await adapter.mount(container, { mode: "live", theme: "dark" });
    adapter.resetDocument(initialMarkdown);
    fn(container, adapter, getInternalView(adapter));
  } finally {
    adapter.destroy();
    container.remove();
  }
}

describe("REQ-02: Typora-Style Real-Time Inline Rendering & Block Keyboard Ergonomics", () => {
  it("renders inline constructs immediately and toggles raw inline editing via F2 / Escape without jumping scroll", async () => {
    const md =
      "Check **bold**, [Paper](https://example.com), and $E=mc^2$ inline.";

    await withLiveEditor(md, (container, adapter, view) => {
      // Rendered inline by default
      expect(container.querySelector(".cm-md-strong")?.textContent).toBe(
        "bold",
      );
      expect(container.querySelector(".cm-md-link")?.textContent).toBe("Paper");
      expect(
        container.querySelector(".prism-live-math-inline .katex"),
      ).not.toBeNull();

      // Place cursor on line 1 and press F2 -> expands raw syntax inline without scroll jump
      view.scrollDOM.scrollTop = 120;
      view.dispatch({ selection: { anchor: 8 } });
      pressKey(container, "F2");

      expect(container.querySelector(".cm-md-inline-editing")).not.toBeNull();
      expect(container.querySelector(".prism-live-math-inline")).toBeNull();
      expect(container.textContent).toContain("**bold**");
      expect(container.textContent).toContain("$E=mc^2$");
      expect(view.scrollDOM.scrollTop).toBe(120);

      // Escape immediately re-renders inline and keeps scroll position
      pressKey(container, "Escape");
      expect(container.querySelector(".cm-md-inline-editing")).toBeNull();
      expect(
        container.querySelector(".prism-live-math-inline .katex"),
      ).not.toBeNull();
      expect(view.scrollDOM.scrollTop).toBe(120);

      // Double-clicking an inline KaTeX formula also unfolds its line cleanly
      const inlineMath = container.querySelector(".prism-live-math-inline");
      inlineMath?.dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true, cancelable: true }),
      );
      expect(container.querySelector(".cm-md-inline-editing")).not.toBeNull();
      expect(container.textContent).toContain("$E=mc^2$");

      pressKey(container, "Escape");
      expect(
        container.querySelector(".prism-live-math-inline .katex"),
      ).not.toBeNull();

      // Typing on prose creates a passive anchor, yet F2 still opens inline edit on the FIRST press
      // and fires onSourceEditChange(true) -> finishSourceEdit() -> false
      const states: boolean[] = [];
      adapter.onSourceEditChange((active) => states.push(active));
      view.dispatch({
        changes: { from: view.state.doc.length, insert: "!" },
        selection: { anchor: view.state.doc.length + 1 },
      });
      pressKey(container, "F2");
      expect(container.querySelector(".cm-md-inline-editing")).not.toBeNull();
      expect(states).toEqual([true]);

      adapter.finishSourceEdit();
      expect(container.querySelector(".cm-md-inline-editing")).toBeNull();
      expect(states).toEqual([true, false]);
    });

    // Pipe-less GFM table also supports Tab row-append + Enter empty-row exit cleanly
    const pipelessTable = [
      "First Header | Second Header",
      "------------ | -------------",
      "Cell A | Cell B",
    ].join("\n");
    await withLiveEditor(pipelessTable, (container, adapter) => {
      const editBtn = container.querySelector<HTMLButtonElement>(
        ".prism-live-table .prism-block-edit-btn",
      );
      editBtn?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      // Tab across header (2 cells) + row 1 (2 cells) -> appends empty row
      pressKey(container, "Tab");
      pressKey(container, "Tab");
      pressKey(container, "Tab");
      pressKey(container, "Tab");
      expect(adapter.getMarkdown().split("\n").length).toBe(4);
      // Enter on empty pipe-less row exits and re-renders table
      pressKey(container, "Enter");
      expect(container.querySelector(".cm-md-table-line")).toBeNull();
      expect(container.querySelector(".prism-live-table table")).not.toBeNull();
    });
  });

  it("supports intuitive GFM table keyboard editing (Tab, Shift+Tab, Enter, Shift+Enter, empty-row exit)", async () => {
    const tableMd = [
      "| Model | Score |",
      "| :--- | ---: |",
      "| Prism | 95.1 |",
    ].join("\n");

    await withLiveEditor(tableMd, (container, adapter, view) => {
      // Unfold table via hover Edit button
      const editBtn = container.querySelector<HTMLButtonElement>(
        ".prism-live-table .prism-block-edit-btn",
      );
      expect(editBtn).not.toBeNull();
      editBtn?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      expect(container.querySelector(".cm-md-table-line")).not.toBeNull();

      // Tab navigates across header cells -> skips separator row -> lands on row 3 cell 1 -> cell 2
      pressKey(container, "Tab");
      expect(
        view.state.doc.sliceString(
          view.state.selection.main.from,
          view.state.selection.main.to,
        ),
      ).toBe("Score");

      pressKey(container, "Tab");
      expect(
        view.state.doc.sliceString(
          view.state.selection.main.from,
          view.state.selection.main.to,
        ),
      ).toBe("Prism");

      pressKey(container, "Tab");
      expect(
        view.state.doc.sliceString(
          view.state.selection.main.from,
          view.state.selection.main.to,
        ),
      ).toBe("95.1");

      // Shift+Tab jumps back to Prism
      pressKey(container, "Tab", { shiftKey: true });
      expect(
        view.state.doc.sliceString(
          view.state.selection.main.from,
          view.state.selection.main.to,
        ),
      ).toBe("Prism");

      // Shift+Enter inserts `<br />` inside cell without breaking row
      view.dispatch({
        selection: { anchor: view.state.selection.main.to },
      });
      pressKey(container, "Enter", { shiftKey: true });
      expect(adapter.getMarkdown()).toContain("| Prism<br /> | 95.1 |");

      // Tab to final cell, then Tab again auto-appends a new row
      pressKey(container, "Tab");
      pressKey(container, "Tab");
      const linesAfterTab = adapter.getMarkdown().split("\n");
      expect(linesAfterTab.length).toBe(4);
      expect(linesAfterTab[3]).toBe("|  |  |");

      // Pressing Enter on that empty row exits the table cleanly and renders it
      pressKey(container, "Enter");
      expect(container.querySelector(".cm-md-table-line")).toBeNull();
      expect(container.querySelector(".prism-live-table table")).not.toBeNull();
      expect(adapter.getMarkdown().endsWith("\n\n")).toBe(true);
    });
  });

  it("supports fenced code & multi-line math keyboard indent, Mod-Enter exit, and empty-block Backspace delete", async () => {
    const codeMd = ["```python", "print(1)", "```"].join("\n");

    await withLiveEditor(codeMd, (container, adapter, view) => {
      const editBtn = container.querySelector<HTMLButtonElement>(
        ".prism-code-block .prism-block-edit-btn",
      );
      editBtn?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      expect(container.querySelector(".cm-md-codeblock-line")).not.toBeNull();

      // Tab indents code line by 2 spaces, Shift+Tab outdents it back
      pressKey(container, "Tab");
      expect(adapter.getMarkdown()).toContain("\n  print(1)\n");
      pressKey(container, "Tab", { shiftKey: true });
      expect(adapter.getMarkdown()).toContain("\nprint(1)\n");

      // Mod-Enter exits cleanly below the block (appending space at EOF) and renders the code block
      pressKey(container, "Enter", { ctrlKey: true });
      expect(container.querySelector(".cm-md-codeblock-line")).toBeNull();
      expect(container.querySelector(".prism-code-block")).not.toBeNull();
      expect(view.state.selection.main.head).toBe(view.state.doc.length);
    });

    // Empty code block removes itself cleanly on Backspace without trapping cursor
    await withLiveEditor("```\n\n```", (container, adapter, view) => {
      const line2 = view.state.doc.line(2);
      view.dispatch({ selection: { anchor: line2.from } });
      pressKey(container, "Backspace");
      expect(adapter.getMarkdown()).toBe("");
    });

    // ArrowDown at EOF after a trailing rendered block appends a clean line below
    await withLiveEditor("$$\nE = mc^2\n$$", (container, adapter, view) => {
      expect(
        container.querySelector(".prism-live-math-block .katex"),
      ).not.toBeNull();
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      pressKey(container, "ArrowDown");
      expect(adapter.getMarkdown()).toBe("$$\nE = mc^2\n$$\n");
      expect(view.state.selection.main.head).toBe(view.state.doc.length);
    });
  });

  it("supports intuitive list, task list, blockquote, and heading Enter/Shift+Enter/Tab/Backspace flows", async () => {
    // Task list continuation (always unchecked) + empty exit
    await withLiveEditor("- [x] Finished", (container, adapter, view) => {
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      pressKey(container, "Enter");
      expect(adapter.getMarkdown()).toBe("- [x] Finished\n- [ ] ");

      // Tab indents the new task item, Shift+Tab outdents it
      pressKey(container, "Tab");
      expect(adapter.getMarkdown()).toBe("- [x] Finished\n  - [ ] ");
      pressKey(container, "Tab", { shiftKey: true });
      expect(adapter.getMarkdown()).toBe("- [x] Finished\n- [ ] ");

      // Pressing Enter on the empty task item exits the list cleanly
      pressKey(container, "Enter");
      expect(adapter.getMarkdown()).toBe("- [x] Finished\n");
    });

    // Ordered list auto-increment & Backspace strip
    await withLiveEditor("1. First item", (container, adapter, view) => {
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      pressKey(container, "Enter");
      expect(adapter.getMarkdown()).toBe("1. First item\n2. ");
      pressKey(container, "Backspace");
      expect(adapter.getMarkdown()).toBe("1. First item\n");
    });

    // Blockquote continuation, Shift+Enter hard break, empty Enter exit, and Backspace unquote
    await withLiveEditor("> Quoted thought", (container, adapter, view) => {
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      pressKey(container, "Enter", { shiftKey: true });
      expect(adapter.getMarkdown()).toBe("> Quoted thought  \n> ");

      // Enter on empty `> ` exits blockquote
      pressKey(container, "Enter");
      expect(adapter.getMarkdown()).toBe("> Quoted thought  \n");
    });

    await withLiveEditor(">> Nested", (container, adapter, view) => {
      view.dispatch({ selection: { anchor: 3 } }); // Right after `>> `
      pressKey(container, "Backspace");
      expect(adapter.getMarkdown()).toBe("> Nested");
      pressKey(container, "Backspace");
      expect(adapter.getMarkdown()).toBe("Nested");
    });

    // Heading shortcuts (Mod-2 toggle, Mod-0 clear) & Backspace demote
    await withLiveEditor("Section Title", (container, adapter, view) => {
      view.dispatch({ selection: { anchor: 0 } });
      pressKey(container, "2", { ctrlKey: true });
      expect(adapter.getMarkdown()).toBe("## Section Title");
      expect(container.querySelector(".cm-md-h2")?.textContent).toBe(
        "Section Title",
      );

      // Backspace at start of visible heading text removes `## ` cleanly
      view.dispatch({ selection: { anchor: 3 } });
      pressKey(container, "Backspace");
      expect(adapter.getMarkdown()).toBe("Section Title");

      // Mod-3 -> H3, Mod-0 -> plain paragraph
      pressKey(container, "3", { ctrlKey: true });
      expect(adapter.getMarkdown()).toBe("### Section Title");
      pressKey(container, "0", { ctrlKey: true });
      expect(adapter.getMarkdown()).toBe("Section Title");
    });
    // Restore block / paragraph edit protection: always keep an interactive empty blank line at EOF
    await withLiveEditor(
      "> Highlighted quote [(Wu et al., 2026, p. 1)](zotero://open-pdf/library/items/ATT001?page=1&annotation=HL01#color=ffd400)",
      (container, adapter, view) => {
        const trailingZone = container.querySelector<HTMLElement>(
          ".prism-trailing-blank-line",
        );
        expect(trailingZone).not.toBeNull();

        // Clicking the trailing blank line appends `\n\n` and moves caret to a fresh paragraph below
        trailingZone!.dispatchEvent(
          new MouseEvent("mousedown", {
            bubbles: true,
            cancelable: true,
            button: 0,
          }),
        );
        expect(adapter.getMarkdown().endsWith("\n\n")).toBe(true);
        expect(view.state.selection.main.head).toBe(view.state.doc.length);
        // Once a real trailing blank line exists, the placeholder widget hides cleanly
        expect(
          container.querySelector(".prism-trailing-blank-line"),
        ).toBeNull();

        // Typing on the new trailing line never mutates the yellow blockquote above
        const pos = view.state.selection.main.head;
        view.dispatch({
          changes: { from: pos, to: pos, insert: "My own follow-up note." },
          selection: { anchor: pos + "My own follow-up note.".length },
        });
        expect(adapter.getMarkdown()).toContain(
          "p. 1)](zotero://open-pdf/library/items/ATT001?page=1&annotation=HL01#color=ffd400)\n\nMy own follow-up note.",
        );
        // And the trailing blank line zone reappears below the newly typed paragraph
        expect(
          container.querySelector(".prism-trailing-blank-line"),
        ).not.toBeNull();
      },
    );

    // Single trailing newline after a blockquote completes to `\n\n` on click,
    // while readOnly and empty notes omit the widget.
    await withLiveEditor("> Single newline quote\n", (container, adapter) => {
      const trailingZone = container.querySelector<HTMLElement>(
        ".prism-trailing-blank-line",
      );
      expect(trailingZone).not.toBeNull();
      trailingZone!.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          cancelable: true,
          button: 0,
        }),
      );
      expect(adapter.getMarkdown()).toBe("> Single newline quote\n\n");

      adapter.setReadOnly(true);
      adapter.setMarkdown("> Read-only quote");
      expect(container.querySelector(".prism-trailing-blank-line")).toBeNull();

      adapter.setReadOnly(false);
      adapter.setMarkdown("");
      expect(container.querySelector(".prism-trailing-blank-line")).toBeNull();
    });
  });

  it("NFR-01 / REQ-02 AC1: keeps live decoration updates under 16 ms p95 on a 5,000-word academic note with 20 equations and 5 tables", () => {
    const sections: string[] = ["# Benchmark Synthesis Note\n"];
    const para =
      "Modern neural architectures combine attention mechanisms with structured inductive biases across diverse scientific domains, enabling reproducible quantitative evaluation and rigorous theoretical analysis of scaling behaviors. ".repeat(
        10,
      );

    for (let i = 1; i <= 20; i += 1) {
      sections.push(`## Section ${i}\n\n${para}\n`);
      sections.push(`Inline math $E_${i} = m c^2 + \\alpha_{${i}}$ here.\n`);
      sections.push(
        `$$\n\\sum_{k=1}^{${i}} a_k b_k \\leq \\|a\\|_2 \\|b\\|_2\n$$\n`,
      );
      if (i % 4 === 0) {
        sections.push(
          [
            "| Model | Params | Accuracy |",
            "| :--- | :---: | ---: |",
            `| Prism-${i} | 7B | 94.${i % 10}% |`,
            `| Baseline-${i} | 7B | 89.${i % 10}% |`,
            "",
          ].join("\n"),
        );
      }
    }

    const largeDoc = sections.join("\n");
    const wordCount = largeDoc.trim().split(/\s+/).length;
    expect(wordCount).toBeGreaterThanOrEqual(5000);

    let state = EditorState.create({
      doc: largeDoc,
      extensions: [
        markdown({ base: markdownLanguage }),
        activeEditBlockField,
        livePreviewField,
      ],
    });

    // Warm up syntax parser + memo caches
    state = state.update({
      changes: { from: 30, to: 30, insert: "a" },
      selection: { anchor: 31 },
    }).state;

    // Measure 25 consecutive keystroke transactions
    const samplesMs: number[] = [];
    let pos = 31;
    for (let k = 0; k < 25; k += 1) {
      const t0 = performance.now();
      state = state.update({
        changes: { from: pos, to: pos, insert: "x" },
        selection: { anchor: pos + 1 },
      }).state;
      const elapsed = performance.now() - t0;
      samplesMs.push(elapsed);
      pos += 1;
    }

    samplesMs.sort((a, b) => a - b);
    const p95 = samplesMs[Math.floor(samplesMs.length * 0.95)];
    expect(prismBlockKeymap.length).toBeGreaterThan(0);
    expect(p95).toBeLessThan(16);
  });
});
