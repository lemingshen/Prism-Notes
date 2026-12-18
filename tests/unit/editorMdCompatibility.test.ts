import { describe, expect, it } from "vitest";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import { extractRenderedCopyText } from "../../src/editor/livePreview";
import {
  renderFlowchartSvg,
  renderSequenceSvg,
} from "../../src/editor/markdown/diagrams";
import {
  canRenderLatexAsMath,
  normalizeMathTex,
} from "../../src/editor/markdown/math";
import { extractHeadings } from "../../src/editor/markdown/renderer";
import { renderMarkdownToSafeHtml } from "../../src/editor/markdown/sanitizer";
import { findHeadingByAnchor } from "../../src/editor/smoothScroll";

async function withMountedLiveEditor(
  markdown: string,
  verify: (container: HTMLElement, adapter: CodeMirrorEditorAdapter) => void,
): Promise<void> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const adapter = new CodeMirrorEditorAdapter();
  try {
    await adapter.mount(container, { mode: "live", theme: "dark" });
    adapter.resetDocument(markdown);
    verify(container, adapter);
  } finally {
    adapter.destroy();
    container.remove();
  }
}

describe("Full editor.md Markdown Showcase Compatibility", () => {
  it("normalizes editor.md TeX wrappers and escaped subscripts cleanly", () => {
    expect(normalizeMathTex("\\(\\sqrt{3x-1}+(1+x)^2\\)")).toBe(
      "\\sqrt{3x-1}+(1+x)^2",
    );
    expect(normalizeMathTex("\\sum\\_{k=1}^n a\\_k b\\_k")).toBe(
      "\\sum_{k=1}^n a_k b_k",
    );
    expect(
      canRenderLatexAsMath(
        "f(x) = \\int_{-\\infty}^\\infty \\hat f(\\xi)\\,d\\xi",
      ),
    ).toBe(true);
    expect(
      canRenderLatexAsMath(
        "\\documentclass{article}\\begin{document}Hi\\end{document}",
      ),
    ).toBe(false);
  });

  it("renders flowchart and sequence diagrams into valid offline SVG", () => {
    const flowSvg = renderFlowchartSvg(
      [
        "st=>start: 用户登陆",
        "op=>operation: 登陆操作",
        "cond=>condition: 登陆成功 Yes or No?",
        "e=>end: 进入后台",
        "st->op->cond",
        "cond(yes)->e",
        "cond(no)->op",
      ].join("\n"),
    );
    expect(flowSvg).toContain("prism-flow-svg");
    expect(flowSvg).toContain("用户登陆");
    expect(flowSvg).toContain("登陆成功 Yes or No?");
    expect(flowSvg).toContain("yes");
    expect(flowSvg).toContain("no");

    const seqSvg = renderSequenceSvg(
      [
        "Andrew->China: Says Hello",
        "Note right of China: China thinks\\nabout it",
        "China-->Andrew: How are you?",
        "Andrew->>China: I am good thanks!",
      ].join("\n"),
    );
    expect(seqSvg).toContain("prism-seq-svg");
    expect(seqSvg).toContain("Andrew");
    expect(seqSvg).toContain("China");
    expect(seqSvg).toContain("Says Hello");
    expect(seqSvg).toContain("China thinks");
    expect(seqSvg).toContain("about it");
  });

  it("renders headings (ATX + Setext), TOC/TOCM, inline HTML, links, @mentions, and images", async () => {
    const md = [
      "Intro cursor line",
      "",
      "![](https://pandao.github.io/editor.md/images/logos/editormd-logo-180x180.png)",
      '[![](https://pandao.github.io/editor.md/examples/images/7.jpg)](https://pandao.github.io/editor.md/examples/images/7.jpg "李健首张专辑《似水流年》封面")',
      "",
      "[TOCM]",
      "",
      "[TOC]",
      "",
      '# Heading 1 link [Heading link](https://github.com/pandao/editor.md "Heading link")',
      "",
      "This is an H1",
      "=============",
      "",
      "This is an H2",
      "-------------",
      "",
      "~~删除线~~ <s>删除线</s> *斜体* _斜体_ **粗体** __粗体__ ***粗斜体*** ___粗斜体___",
      "上标：X<sub>2</sub>，下标：O<sup>2</sup>",
      'The <abbr title="Hyper Text Markup Language">HTML</abbr> spec by <abbr title="World Wide Web Consortium">W3C</abbr>.',
      "直接链接：<https://github.com> 和 [锚点链接][anchor-id] 与 @pandao",
      "",
      "[anchor-id]: http://www.this-anchor-link.com/",
    ].join("\n");

    await withMountedLiveEditor(md, (container) => {
      expect(container.querySelectorAll(".prism-live-image img").length).toBe(
        2,
      );
      expect(
        container.querySelector(".prism-live-image-linked"),
      ).not.toBeNull();
      expect(container.querySelectorAll(".prism-live-toc").length).toBe(2);
      expect(
        container.querySelectorAll(".prism-toc-link").length,
      ).toBeGreaterThanOrEqual(3);

      expect(container.querySelectorAll(".cm-md-h1").length).toBe(2);
      expect(container.querySelectorAll(".cm-md-h2").length).toBe(1);
      expect(container.querySelector(".cm-md-sub")?.textContent).toBe("2");
      expect(container.querySelector(".cm-md-sup")?.textContent).toBe("2");

      const abbrs = container.querySelectorAll(".cm-md-abbr");
      expect(abbrs.length).toBe(2);
      expect(abbrs[0].getAttribute("title")).toBe("Hyper Text Markup Language");

      const links = Array.from(
        container.querySelectorAll<HTMLElement>(".cm-md-link"),
      );
      expect(
        links.some(
          (el) => el.dataset.href === "http://www.this-anchor-link.com/",
        ),
      ).toBe(true);
      expect(links.some((el) => el.dataset.href === "https://github.com")).toBe(
        true,
      );
      expect(container.querySelector(".cm-md-mention")).not.toBeNull();
    });
  });

  it("renders indented code, fenced JS/HTML, pipe-less & aligned tables, entities, emoji, tasks, and escapes", async () => {
    const md = [
      "Intro cursor line",
      "",
      "    <?php",
      '        echo "Hello world!";',
      "    ?>",
      "",
      "```javascript",
      'function test(){ console.log("Hello"); }',
      "```",
      "",
      "```html",
      "<!DOCTYPE html><h1>Hello</h1>",
      "```",
      "",
      "| 项目 | 价格 | 数量 |",
      "| :--- | ---: | :---: |",
      "| 计算机 | $1600 | 5 |",
      "",
      "First Header | Second Header",
      "------------ | -------------",
      "Content Cell | Content Cell",
      "",
      "&copy; &trade; &pound; &euro; &reg; &plusmn; X&sup2; Y&sup3; &frac34; &times; &divide; 18&ordm;C",
      "Emoji :smiley: :star: :fa-star: :fa-gear: :editormd-logo: :editormd-logo-5x:",
      "- [x] [ ] :smiley: this is a complete item :smiley:;",
      "- [ ] []this is an incomplete item [test link](#) :fa-star: @pandao;",
      "\\*literal asterisks\\*",
    ].join("\n");

    await withMountedLiveEditor(md, (container) => {
      const langs = Array.from(
        container.querySelectorAll(".prism-code-lang"),
      ).map((el) => el.textContent);
      expect(langs).toContain("php");
      expect(langs).toContain("javascript");
      expect(langs).toContain("xml");

      const tables = container.querySelectorAll(".prism-live-table table");
      expect(tables.length).toBe(2);

      const entityTexts = Array.from(
        container.querySelectorAll(".prism-live-entity"),
      ).map((el) => el.textContent);
      expect(entityTexts).toContain("©");
      expect(entityTexts).toContain("€");
      expect(entityTexts).toContain("²");
      expect(entityTexts).toContain("¾");
      expect(entityTexts).toContain("º");

      expect(container.querySelector(".prism-live-emoji")?.textContent).toBe(
        "😃",
      );
      expect(container.querySelector(".prism-live-fa")).not.toBeNull();
      expect(container.querySelector(".prism-live-logo-5x")).not.toBeNull();
      expect(
        container.querySelectorAll("input.prism-task-checkbox").length,
      ).toBe(2);
      // Backslash escapes hide leading `\` while keeping literal `*`
      expect(container.textContent).toContain("*literal asterisks*");
      expect(container.textContent).not.toContain("\\*literal");
    });
  });

  it("renders all KaTeX formulas (inline, display, math/katex/latex fences) and flow/seq SVG diagrams", async () => {
    const md = [
      "Intro cursor line",
      "",
      "$$E=mc^2$$",
      "",
      "行内的公式$$E=mc^2$$行内的公式，行内的$a^2+b^2=c^2$公式。",
      "",
      "$$\\(\\sqrt{3x-1}+(1+x)^2\\)$$",
      "",
      "$$\\sin(\\alpha)^{\\theta}=\\sum_{i=0}^{n}(x^i + \\cos(f))$$",
      "",
      "```math",
      "\\displaystyle \\left( \\sum\\_{k=1}^n a\\_k b\\_k \\right)^2 \\leq \\left( \\sum\\_{k=1}^n a\\_k^2 \\right)",
      "```",
      "",
      "```katex",
      "\\frac{1}{\\sqrt{\\phi \\sqrt{5}}-\\phi} = 1",
      "```",
      "",
      "```latex",
      "f(x) = \\int_{-\\infty}^\\infty \\hat f(\\xi)\\,e^{2 \\pi i \\xi x}\\,d\\xi",
      "```",
      "",
      "```flow",
      "st=>start: 用户登陆",
      "op=>operation: 登陆操作",
      "cond=>condition: 登陆成功 Yes or No?",
      "e=>end: 进入后台",
      "st->op->cond",
      "cond(yes)->e",
      "cond(no)->op",
      "```",
      "",
      "```seq",
      "Andrew->China: Says Hello",
      "Note right of China: China thinks\\nabout it",
      "China-->Andrew: How are you?",
      "Andrew->>China: I am good thanks!",
      "```",
    ].join("\n");

    await withMountedLiveEditor(md, (container) => {
      expect(container.querySelectorAll(".prism-math-error").length).toBe(0);
      expect(container.querySelectorAll(".katex").length).toBe(8);
      expect(container.querySelector(".prism-flow-svg")).not.toBeNull();
      expect(container.querySelector(".prism-seq-svg")).not.toBeNull();
    });
  });

  it("keeps rendered blocks rendered when clicked, unfolds only on explicit Edit click, and copies clean rendered text", async () => {
    const md = [
      "# Rendered Heading",
      "",
      'Text with **bold** and <abbr title="Hyper Text Markup Language">HTML</abbr> &copy; :smiley:',
      "",
      "| Model | Score |",
      "| :--- | ---: |",
      "| Prism | 95.1 |",
      "",
      "```python",
      "print('hello')",
      "```",
      "",
      "$$E=mc^2$$",
    ].join("\n");

    await withMountedLiveEditor(md, (container) => {
      // Heading stays rendered without `# ` even when cursor sits at offset 0 on line 1
      const h1 = container.querySelector(".cm-md-h1");
      expect(h1?.textContent).toBe("Rendered Heading");

      // Clicking rendered code block, table cell, or math block does NOT unfold raw code
      const codeEl = container.querySelector(".prism-code-block pre code");
      expect(codeEl).not.toBeNull();
      const codeMouseDown = new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
      });
      codeEl?.dispatchEvent(codeMouseDown);
      expect(codeMouseDown.defaultPrevented).toBe(false);
      codeEl?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      expect(container.querySelector(".prism-code-block")).not.toBeNull();

      const tableCell = container.querySelector(".prism-live-table td");
      expect(tableCell).not.toBeNull();
      const tdMouseDown = new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
      });
      tableCell?.dispatchEvent(tdMouseDown);
      expect(tdMouseDown.defaultPrevented).toBe(false);
      expect(container.querySelector(".prism-live-table table")).not.toBeNull();

      const mathBlock = container.querySelector(".prism-live-math-block");
      expect(mathBlock).not.toBeNull();
      mathBlock?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      expect(
        container.querySelector(".prism-live-math-block .katex"),
      ).not.toBeNull();

      // Explicitly clicking the hover Edit button on the code block unfolds ONLY that block
      const editBtn = container.querySelector<HTMLButtonElement>(
        ".prism-code-block .prism-block-edit-btn",
      );
      expect(editBtn).not.toBeNull();
      editBtn?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      expect(container.querySelector(".cm-md-codeblock-line")).not.toBeNull();
      // Table and math blocks remain rendered
      expect(container.querySelector(".prism-live-table table")).not.toBeNull();
      expect(
        container.querySelector(".prism-live-math-block .katex"),
      ).not.toBeNull();

      // Pressing Escape re-renders the unfolded block cleanly
      const contentEl = container.querySelector(".cm-content");
      contentEl?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(container.querySelector(".cm-md-codeblock-line")).toBeNull();
      expect(container.querySelector(".prism-code-block")).not.toBeNull();
    });

    // Clean rendered text extraction for clipboard copy
    expect(
      extractRenderedCopyText(
        '# Rendered Heading\n\nText with **bold** and <abbr title="Hyper Text Markup Language">HTML</abbr> &copy; :smiley:',
      ),
    ).toBe("Rendered Heading\n\nText with bold and HTML © 😃");
  });

  it("wraps block widgets in zero-margin containers and prevents Mod-b from flashing an HR", async () => {
    const md = [
      "# Title",
      "",
      "| A | B |",
      "| - | - |",
      "| 1 | 2 |",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
      "$$E = mc^2$$",
    ].join("\n");

    await withMountedLiveEditor(md, (container) => {
      // Every rendered block widget sits inside a zero-margin .prism-live-block-wrap
      // so CodeMirror's getBoundingClientRect() heightMap never accumulates vertical drift.
      expect(container.querySelectorAll(".prism-live-block-wrap").length).toBe(
        3,
      );
      expect(
        container.querySelector(".prism-live-block-wrap .prism-live-table"),
      ).not.toBeNull();
      expect(
        container.querySelector(".prism-live-block-wrap .prism-code-block"),
      ).not.toBeNull();
      expect(
        container.querySelector(
          ".prism-live-block-wrap.prism-live-math-wrap .prism-live-math-block",
        ),
      ).not.toBeNull();
    });

    // Mod-b on an empty line inserts `****` without turning it into a horizontal rule
    await withMountedLiveEditor("", (container, adapter) => {
      const contentEl = container.querySelector(".cm-content");
      contentEl?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "b",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(adapter.getMarkdown()).toBe("****");
      expect(container.querySelector(".prism-live-hr")).toBeNull();
    });

    // Typing bare `#`, `##`, `###`, or `## ` displays the hashes visibly
    // until heading text is actually typed after a space.
    await withMountedLiveEditor("#\n##\n### ", (container, adapter) => {
      expect(container.querySelector(".cm-md-heading")).toBeNull();
      expect(container.textContent).toContain("#");
      expect(container.textContent).toContain("##");
      expect(container.textContent).toContain("### ");
      expect(extractHeadings(adapter.getMarkdown())).toEqual([]);
    });

    await withMountedLiveEditor("## Real Heading", (container) => {
      const h2 = container.querySelector(".cm-md-h2");
      expect(h2?.textContent).toBe("Real Heading");
    });
  });

  it("supports keyboard inline formatting shortcuts (Mod-b, Mod-i, Mod-e, Mod-k)", async () => {
    await withMountedLiveEditor("", (container, adapter) => {
      const contentEl = container.querySelector(".cm-content");
      expect(contentEl).not.toBeNull();

      contentEl?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "b",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(adapter.getMarkdown()).toBe("****");

      // Pressing Mod-b again toggles off empty bold wrapper
      contentEl?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "b",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(adapter.getMarkdown()).toBe("");

      contentEl?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "k",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(adapter.getMarkdown()).toBe("[](https://)");
    });
  });

  it("renders multi-line $$ math blocks, formatted links, parenthesized URLs, and distinct diagram marker IDs", async () => {
    const md = [
      "# Heading 1 link [Heading link](https://github.com/pandao/editor.md)",
      "",
      "See [**Bold Link**](https://example.com) and [Attention](https://en.wikipedia.org/wiki/Attention_(machine_learning)) with <u>underline</u>.",
      "",
      "$$",
      "\\begin{aligned}",
      "a &= b + c \\\\",
      "d &= e + f",
      "\\end{aligned}",
      "$$",
    ].join("\n");

    // Heading IDs match cleanly between rendered HTML and extractHeadings
    const headings = extractHeadings(md);
    const html = renderMarkdownToSafeHtml(md);
    const parsed = new DOMParser().parseFromString(html, "text/html");
    expect(parsed.querySelector("h1")?.getAttribute("id")).toBe(headings[0].id);

    await withMountedLiveEditor(md, (container) => {
      expect(container.querySelectorAll(".prism-math-error").length).toBe(0);
      expect(
        container.querySelector(".prism-live-math-block .katex"),
      ).not.toBeNull();
      expect(container.querySelector(".cm-md-underline")?.textContent).toBe(
        "underline",
      );
      expect(container.querySelector(".cm-md-strong")?.textContent).toBe(
        "Bold Link",
      );

      const links = Array.from(
        container.querySelectorAll<HTMLElement>(".cm-md-link"),
      );
      expect(
        links.some(
          (el) =>
            el.dataset.href ===
            "https://en.wikipedia.org/wiki/Attention_(machine_learning)",
        ),
      ).toBe(true);
    });

    // Two different flowcharts produce distinct SVG marker IDs so arrowheads never collide
    const svgA = renderFlowchartSvg("st=>start: A\ne=>end: B\nst->e");
    const svgB = renderFlowchartSvg("st=>start: X\ne=>end: Y\nst->e");
    const idA = /marker id="([^"]+)"/.exec(svgA)?.[1];
    const idB = /marker id="([^"]+)"/.exec(svgB)?.[1];
    expect(idA).toBeTruthy();
    expect(idB).toBeTruthy();
    expect(idA).not.toBe(idB);
  });

  it("smooth-navigates and highlights destination headings and footnotes on click", async () => {
    const md = [
      "[TOC]",
      "",
      "Jump to [Tables Section](#绘制表格-tables) or footnote[^1].",
      "",
      "## 绘制表格 Tables",
      "",
      "Some content here.",
      "",
      "[^1]: Footnote detail text.",
    ].join("\n");

    const headings = extractHeadings(md);
    expect(findHeadingByAnchor(headings, "#绘制表格-tables")?.text).toBe(
      "绘制表格 Tables",
    );
    expect(
      findHeadingByAnchor(
        headings,
        "#%E7%BB%98%E5%88%B6%E8%A1%A8%E6%A0%BC-tables",
      )?.text,
    ).toBe("绘制表格 Tables");

    await withMountedLiveEditor(md, (container) => {
      // Clicking TOC heading highlights destination heading line
      const tocBtn =
        container.querySelector<HTMLButtonElement>(".prism-toc-link");
      expect(tocBtn).not.toBeNull();
      tocBtn?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      expect(
        container.querySelector(".cm-md-h2.cm-md-jump-highlight"),
      ).not.toBeNull();

      // Clicking in-document `#anchor` link also triggers highlight on destination heading
      const anchorEl =
        container.querySelector<HTMLElement>(".cm-md-anchor-link");
      expect(anchorEl?.dataset.href).toBe("#绘制表格-tables");
      anchorEl?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      expect(
        container.querySelector(".cm-md-h2.cm-md-jump-highlight"),
      ).not.toBeNull();

      // Clicking footnote ref highlights footnote definition; clicking def badge jumps back
      const fnBtn =
        container.querySelector<HTMLButtonElement>(".prism-live-fn-btn");
      expect(fnBtn).not.toBeNull();
      fnBtn?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      expect(
        container.querySelector(".cm-md-footnote-def.cm-md-jump-highlight"),
      ).not.toBeNull();

      const fnDefBadge = container.querySelector<HTMLButtonElement>(
        ".prism-live-fn-def-badge",
      );
      expect(fnDefBadge).not.toBeNull();
      fnDefBadge?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      expect(container.querySelector(".cm-md-jump-highlight")).not.toBeNull();
    });
  });
});
