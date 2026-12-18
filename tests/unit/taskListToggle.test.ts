import { describe, expect, it, vi } from "vitest";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import { toggleTaskListAtLine } from "../../src/editor/markdown/taskList";

describe("REQ-01: Task-list checkbox toggling & single-pane live rendering", () => {
  it("toggles unchecked and checked tasks while preserving indentation and markers", () => {
    const md = [
      "# Reading Checklist",
      "- [ ] Read abstract",
      "  * [x] Check proofs",
      "  + [X] Verify dataset",
      "1. [ ] Reproduce baseline",
      "> - [ ] Quoted task",
    ].join("\n");

    const r1 = toggleTaskListAtLine(md, 1);
    expect(r1.changed).toBe(true);
    expect(r1.checked).toBe(true);
    expect(r1.markdown.split("\n")[1]).toBe("- [x] Read abstract");

    const r2 = toggleTaskListAtLine(md, 2);
    expect(r2.changed).toBe(true);
    expect(r2.checked).toBe(false);
    expect(r2.markdown.split("\n")[2]).toBe("  * [ ] Check proofs");

    const r3 = toggleTaskListAtLine(md, 3);
    expect(r3.changed).toBe(true);
    expect(r3.checked).toBe(false);
    expect(r3.markdown.split("\n")[3]).toBe("  + [ ] Verify dataset");

    const r4 = toggleTaskListAtLine(md, 4);
    expect(r4.changed).toBe(true);
    expect(r4.checked).toBe(true);
    expect(r4.markdown.split("\n")[4]).toBe("1. [x] Reproduce baseline");

    const r5 = toggleTaskListAtLine(md, 5);
    expect(r5.changed).toBe(true);
    expect(r5.checked).toBe(true);
    expect(r5.markdown.split("\n")[5]).toBe("> - [x] Quoted task");
  });

  it("handles CRLF line endings and safely ignores non-task or out-of-range lines", () => {
    const md = "# Title\r\n- [ ] Task A\r\nNormal line";
    const toggled = toggleTaskListAtLine(md, 1);
    expect(toggled.changed).toBe(true);
    expect(toggled.markdown).toBe("# Title\r\n- [x] Task A\r\nNormal line");

    expect(toggleTaskListAtLine(md, 0).changed).toBe(false);
    expect(toggleTaskListAtLine(md, 2).changed).toBe(false);
    expect(toggleTaskListAtLine(md, 99).changed).toBe(false);
    expect(toggleTaskListAtLine(md, -1).changed).toBe(false);
  });

  it("renders a pure single-pane Typora editor with live checkboxes, tables, code blocks, and links", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);

    const adapter = new CodeMirrorEditorAdapter();
    await adapter.mount(container, { mode: "live", theme: "dark" });

    // Confirm no split or raw preview pane exists
    expect(container.querySelector(".prism-live-editor")).not.toBeNull();
    expect(container.querySelector(".prism-source-pane")).toBeNull();
    expect(container.querySelector(".prism-preview-pane")).toBeNull();

    const onChangeSpy = vi.fn();
    const extSpy = vi.fn();
    const pdfSpy = vi.fn();
    adapter.onChange(onChangeSpy);
    adapter.onExternalLinkClick(extSpy);
    adapter.onDeepLinkClick(pdfSpy);

    // Cursor defaults to offset 0 (first line); subsequent lines render live inline
    adapter.resetDocument(
      [
        "Cursor sits on this intro line.",
        "",
        "# Live Heading",
        "",
        "- [ ] First task",
        "- [x] Done task",
        "",
        "| Model | Score |",
        "| :--- | ---: |",
        "| Prism | 95.1 |",
        "",
        "```python",
        "def square(x): return x * x",
        "```",
        "",
        "Links: [Zotero](https://www.zotero.org) and [PDF](zotero://open-pdf/library/items/ABCD1234?page=2).",
      ].join("\n"),
    );

    expect(onChangeSpy).not.toHaveBeenCalled();

    // Headings render live without raw `# ` when cursor is on line 1
    const h1Line = container.querySelector(".cm-md-h1");
    expect(h1Line).not.toBeNull();
    expect(h1Line?.textContent).toBe("Live Heading");

    // GFM table renders inline with column alignment classes
    const tableWidget = container.querySelector(".prism-live-table table");
    expect(tableWidget).not.toBeNull();
    const ths = Array.from(tableWidget?.querySelectorAll("thead th") ?? []);
    expect(ths[0]?.classList.contains("prism-align-left")).toBe(true);
    expect(ths[1]?.classList.contains("prism-align-right")).toBe(true);

    // Fenced code block renders offline highlighted code + Copy button
    const codeWidget = container.querySelector(".prism-code-block");
    expect(codeWidget).not.toBeNull();
    expect(codeWidget?.querySelector(".prism-code-lang")?.textContent).toBe(
      "python",
    );
    expect(codeWidget?.querySelector(".hljs-keyword")).not.toBeNull();
    expect(codeWidget?.querySelector(".prism-code-copy")).not.toBeNull();

    // Interactive live task-list checkboxes toggle underlying Markdown and trigger onChange
    const checkboxes = container.querySelectorAll<HTMLInputElement>(
      "input.prism-task-checkbox",
    );
    expect(checkboxes.length).toBe(2);
    expect(checkboxes[0].checked).toBe(false);
    expect(checkboxes[1].checked).toBe(true);

    checkboxes[0].dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    expect(adapter.getMarkdown()).toContain("- [x] First task");
    expect(onChangeSpy).toHaveBeenCalledTimes(1);

    // Click again to toggle back to unchecked
    const updatedCheckboxes = container.querySelectorAll<HTMLInputElement>(
      "input.prism-task-checkbox",
    );
    expect(updatedCheckboxes[0].checked).toBe(true);
    updatedCheckboxes[0].dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    expect(adapter.getMarkdown()).toContain("- [ ] First task");
    expect(onChangeSpy).toHaveBeenCalledTimes(2);

    // Link clicks: Cmd/Ctrl+Click opens external URL; plain click opens Zotero PDF link
    const linkEls = container.querySelectorAll<HTMLElement>(
      ".cm-md-link[data-href]",
    );
    expect(linkEls.length).toBe(2);
    linkEls[0].dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        metaKey: true,
      }),
    );
    linkEls[1].dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    expect(extSpy).toHaveBeenCalledWith("https://www.zotero.org");
    expect(pdfSpy).toHaveBeenCalledWith(
      "zotero://open-pdf/library/items/ABCD1234?page=2",
    );

    // Read-only mode immediately disables live checkboxes via tr.reconfigured
    adapter.setReadOnly(true);
    const roCheckboxes = container.querySelectorAll<HTMLInputElement>(
      "input.prism-task-checkbox",
    );
    expect(roCheckboxes[0].disabled).toBe(true);

    adapter.destroy();
    container.remove();
  });
});
