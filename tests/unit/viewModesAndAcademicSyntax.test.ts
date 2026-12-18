import { isolateHistory } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import { renderMermaidSvg } from "../../src/editor/markdown/mermaid";
import { sanitizeDiagramSvg } from "../../src/editor/markdown/sanitizer";

function getInternalView(adapter: CodeMirrorEditorAdapter): EditorView {
  const view = (adapter as unknown as { view: EditorView | null }).view;
  if (!view) {
    throw new Error("Expected mounted EditorView");
  }
  return view;
}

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

async function withEditor(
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

describe("REQ-03: View Mode Switcher (Live Render, Split-Pane, Raw Source)", () => {
  it("cycles Live -> Split -> Source -> Live via Ctrl/Cmd+/ and setViewMode while preserving undo/redo history", async () => {
    const md = "# Title\n\nSome **bold** text.";

    await withEditor(md, (container, adapter, view) => {
      const shell = container.querySelector<HTMLElement>(".prism-editor-shell");
      expect(shell?.dataset.mode).toBe("live");
      expect(container.querySelector(".cm-md-h1")?.textContent).toBe("Title");

      // Edit 1 in Live mode
      view.dispatch({
        changes: { from: view.state.doc.length, insert: " Alpha" },
        annotations: isolateHistory.of("full"),
      });
      expect(adapter.getMarkdown()).toBe(
        "# Title\n\nSome **bold** text. Alpha",
      );

      // Switch to Split via Ctrl+/
      const modeEvents: string[] = [];
      adapter.onViewModeChange((m) => modeEvents.push(m));
      pressKey(container, "/", { ctrlKey: true });
      expect(adapter.getViewMode()).toBe("split");
      expect(shell?.dataset.mode).toBe("split");
      expect(modeEvents).toEqual(["split"]);
      // Left editor shows raw Markdown; right preview renders formatted HTML
      expect(container.querySelector(".cm-content")?.textContent).toContain(
        "# Title",
      );
      expect(
        container.querySelector(".prism-split-preview h1")?.textContent,
      ).toBe("Title");
      expect(
        container.querySelector(".prism-split-preview strong")?.textContent,
      ).toBe("bold");

      // Edit 2 in Split mode (isolated as a separate undo step)
      view.dispatch({
        changes: { from: view.state.doc.length, insert: " Beta" },
        annotations: isolateHistory.of("full"),
      });

      // Switch to Raw Source via Ctrl+/
      pressKey(container, "/", { ctrlKey: true });
      expect(adapter.getViewMode()).toBe("source");
      expect(shell?.dataset.mode).toBe("source");
      expect(container.querySelector(".cm-md-h1")).toBeNull();
      expect(container.querySelector(".cm-content")?.textContent).toContain(
        "**bold**",
      );

      // Undo (Ctrl+Z) in Source mode reverts Edit 2, then Edit 1 — full history intact!
      pressKey(container, "z", { ctrlKey: true });
      expect(adapter.getMarkdown()).toBe(
        "# Title\n\nSome **bold** text. Alpha",
      );
      pressKey(container, "z", { ctrlKey: true });
      expect(adapter.getMarkdown()).toBe("# Title\n\nSome **bold** text.");

      // Switch back to Live via Ctrl+/
      pressKey(container, "/", { ctrlKey: true });
      expect(adapter.getViewMode()).toBe("live");
      expect(container.querySelector(".cm-md-h1")?.textContent).toBe("Title");
    });
  });

  it("proportionally syncs scroll from source pane to preview pane and toggles task checkboxes in Split-Pane Mode", async () => {
    const md = [
      "# Tasks",
      "",
      "- [ ] Draft methodology",
      "- [x] Verify math",
    ].join("\n");

    await withEditor(md, (container, adapter, view) => {
      adapter.setViewMode("split");

      const previewPane = container.querySelector<HTMLElement>(
        ".prism-split-preview",
      );
      expect(previewPane).not.toBeNull();

      // Stub scroll geometry in jsdom and invoke syncSplitPreviewScroll
      Object.defineProperty(view.scrollDOM, "scrollHeight", {
        value: 1000,
        configurable: true,
      });
      Object.defineProperty(view.scrollDOM, "clientHeight", {
        value: 200,
        configurable: true,
      });
      view.scrollDOM.scrollTop = 400; // 50% scrolled

      Object.defineProperty(previewPane!, "scrollHeight", {
        value: 2200,
        configurable: true,
      });
      Object.defineProperty(previewPane!, "clientHeight", {
        value: 200,
        configurable: true,
      });

      (
        adapter as unknown as { syncSplitPreviewScroll: () => void }
      ).syncSplitPreviewScroll();
      expect(previewPane!.scrollTop).toBe(1000); // 50% of (2200 - 200)

      // Toggling a checkbox inside Split preview mutates the Markdown source directly
      const firstBox = container.querySelector<HTMLInputElement>(
        ".prism-split-preview input.prism-task-checkbox",
      );
      expect(firstBox).not.toBeNull();
      firstBox!.checked = true;
      firstBox!.dispatchEvent(new Event("change", { bubbles: true }));
      expect(adapter.getMarkdown()).toContain("- [x] Draft methodology");
    });
  });
});

describe("REQ-04: Extended Academic Syntax (KaTeX AMS, Error Tokens, Offline Mermaid & Live [TOC])", () => {
  it("renders offline KaTeX AMS environments (align, matrix, cases, \\mathbb, \\mathcal) in both Live and Split modes", async () => {
    const md = [
      "Inline space $\\mathbb{R}^n \\to \\mathcal{L}(\\mathcal{H})$.",
      "",
      "$$",
      "\\begin{align}",
      "A &= \\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix} \\\\",
      "f(x) &= \\begin{cases} x^2 & x \\ge 0 \\\\ -x & x < 0 \\end{cases}",
      "\\end{align}",
      "$$",
    ].join("\n");

    await withEditor(md, (container, adapter) => {
      // Live Render mode
      expect(container.querySelectorAll(".prism-math-error").length).toBe(0);
      expect(
        container.querySelector(".prism-live-math-inline .katex"),
      ).not.toBeNull();
      expect(
        container.querySelector(".prism-live-math-block .katex"),
      ).not.toBeNull();

      // Split-Pane Preview mode hydrates the exact same AMS equations via KaTeX
      adapter.setViewMode("split");
      expect(
        container.querySelectorAll(".prism-split-preview .prism-math-error")
          .length,
      ).toBe(0);
      expect(
        container.querySelectorAll(".prism-split-preview .katex").length,
      ).toBe(2);
    });
  });

  it("displays an inline non-crashing error indicator showing the offending LaTeX token without breaking valid math", async () => {
    const md = [
      "Broken inline $\\badmacro{x}$ followed by valid $a^2 + b^2 = c^2$.",
      "",
      "$$\\frac{1}{2$$",
    ].join("\n");

    await withEditor(md, (container, adapter) => {
      const errors = container.querySelectorAll(".prism-math-error");
      expect(errors.length).toBe(2);
      const tokens = Array.from(
        container.querySelectorAll(".prism-math-error-token"),
      ).map((el) => el.textContent);
      expect(tokens).toContain("\\badmacro");
      expect(tokens.some((t) => t?.includes("}"))).toBe(true);

      // Valid formula right next to the broken one still renders cleanly
      expect(container.querySelectorAll(".katex").length).toBe(1);

      // Split-Pane Preview shows the same non-crashing error tokens & valid formula
      adapter.setViewMode("split");
      expect(
        container.querySelectorAll(".prism-split-preview .prism-math-error")
          .length,
      ).toBe(2);
      expect(
        container.querySelectorAll(".prism-split-preview .katex").length,
      ).toBe(1);
    });
  });

  it("renders offline Mermaid flowcharts, sequence diagrams, and state diagrams into sanitized SVG", async () => {
    const flow = renderMermaidSvg(
      [
        "flowchart LR",
        "  subgraph Pipeline",
        "    A([Input PDF]) --> B{Parse?}",
        "    B -->|Yes| C[(Vector DB)]",
        "    B -.->|No| D[Fallback]",
        "  end",
      ].join("\n"),
    );
    expect(flow).toContain("prism-mermaid-flow-svg");
    expect(flow).toContain("Pipeline");
    expect(flow).toContain("Input PDF");
    expect(flow).toContain("Vector DB");

    const seq = renderMermaidSvg(
      [
        "sequenceDiagram",
        "  actor U as Researcher",
        "  participant Z as Zotero",
        "  U->>Z: Drag annotation",
        "  Note right of Z: Store link",
        "  loop Auto-Save",
        "    Z-->>U: Saved",
        "  end",
      ].join("\n"),
    );
    expect(seq).toContain("prism-mermaid-seq-svg");
    expect(seq).toContain("Researcher");
    expect(seq).toContain("Drag annotation");
    expect(seq).toContain("loop [Auto-Save]");

    const state = renderMermaidSvg(
      [
        "stateDiagram-v2",
        "  [*] --> Idle",
        "  Idle --> Editing : type()",
        "  Editing --> Saved : debounce",
        "  Saved --> [*]",
      ].join("\n"),
    );
    expect(state).toContain("prism-mermaid-state-svg");
    expect(state).toContain("prism-diag-state-start");
    expect(state).toContain("prism-diag-state-end-outer");
    expect(state).toContain("Editing");
    expect(state).toContain("type()");

    // Sanitizer strips any script/foreignObject attempts while preserving safe SVG
    const hostile = renderMermaidSvg(
      "graph TD\n  A[<script>alert(1)</script>] --> B[Safe]",
    );
    const sanitized = sanitizeDiagramSvg(hostile);
    expect(sanitized).not.toContain("<script>");
    expect(sanitized).toContain("Safe");

    // End-to-end rendering in both Live Render and Split-Pane Preview
    const docMd = [
      "Intro",
      "",
      "```mermaid",
      "graph TD",
      "  Start([Begin]) --> End([Finish])",
      "```",
      "",
      "```mermaid",
      "stateDiagram-v2",
      "  [*] --> Ready",
      "  Ready --> [*]",
      "```",
    ].join("\n");

    await withEditor(docMd, (container, adapter) => {
      expect(container.querySelector(".prism-mermaid-flow-svg")).not.toBeNull();
      expect(
        container.querySelector(".prism-mermaid-state-svg"),
      ).not.toBeNull();

      adapter.setViewMode("split");
      expect(
        container.querySelector(".prism-split-preview .prism-mermaid-flow-svg"),
      ).not.toBeNull();
      expect(
        container.querySelector(
          ".prism-split-preview .prism-mermaid-state-svg",
        ),
      ).not.toBeNull();
    });
  });

  it("renders a live auto-updating [TOC] when headings are added in both Live and Split modes", async () => {
    const md = ["[TOC]", "", "# Introduction"].join("\n");

    await withEditor(md, (container, adapter, view) => {
      expect(container.querySelectorAll(".prism-toc-link").length).toBe(1);

      // Adding a new heading auto-updates the inline [TOC] immediately
      view.dispatch({
        changes: {
          from: view.state.doc.length,
          insert: "\n\n## Methodology",
        },
      });
      const tocTexts = Array.from(
        container.querySelectorAll(".prism-toc-link"),
      ).map((el) => el.textContent);
      expect(tocTexts).toEqual(["Introduction", "Methodology"]);

      // Split-Pane Preview also renders the updated [TOC]
      adapter.setViewMode("split");
      const splitLinks = Array.from(
        container.querySelectorAll(".prism-split-preview .prism-toc a"),
      ).map((el) => el.textContent);
      expect(splitLinks).toEqual(["Introduction", "Methodology"]);
    });
  });
});
