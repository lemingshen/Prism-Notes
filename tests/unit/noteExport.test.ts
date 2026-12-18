import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { ExportMenuController } from "../../src/editor/exportMenu";
import {
  decodeAndRenderRawNoteForExport,
  renderMarkdownForExport,
} from "../../src/editor/markdown/exportRenderer";
import { encodeNoteHtml } from "../../src/editor/markdown/notePayload";
import {
  IPC_CHANNEL,
  isHostToIframeMessage,
  isIframeToHostMessage,
} from "../../src/shared/ipc";
import {
  buildStandaloneExportHtml,
  buildYamlFrontmatter,
  extractMarkdownNoteImageKeys,
  prepareMarkdownExport,
  sanitizeExportFileName,
  transformZoteroDeepLinks,
  type MarkdownExportOptions,
  type NoteExportFormat,
} from "../../src/shared/noteExport";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function readWorkspaceFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf-8");
}

// Minimal valid 1x1 transparent PNG
const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const SAMPLE_PNG_DATA_URL = `data:image/png;base64,${SAMPLE_PNG_BASE64}`;
const SAMPLE_PNG_BYTES = Uint8Array.from(atob(SAMPLE_PNG_BASE64), (c) =>
  c.charCodeAt(0),
);

describe("REQ-27: Clean Markdown, HTML & PDF Export", () => {
  describe("AC2: YAML frontmatter, deep-link stripping & embedded assets/ extraction", () => {
    it("generates clean YAML frontmatter with title, authors, year, doi, and deduplicated tags", () => {
      const yaml = buildYamlFrontmatter({
        title: "VLA-HIL: Hardware-Aware Evaluation of Policies",
        authors: ["Alice Wu", "Bob Chen"],
        year: "2026",
        doi: "10.1145/123456.7890",
        tags: [
          "robotics",
          "VLA",
          "robotics",
          "_prism-notes-template-pool-sync",
          "edge:ai",
        ],
      });

      expect(yaml).toContain("---\n");
      expect(yaml).toContain(
        'title: "VLA-HIL: Hardware-Aware Evaluation of Policies"',
      );
      expect(yaml).toContain("authors:\n  - Alice Wu\n  - Bob Chen");
      expect(yaml).toContain("year: 2026");
      expect(yaml).toContain("doi: 10.1145/123456.7890");
      expect(yaml).toContain('tags:\n  - robotics\n  - VLA\n  - "edge:ai"');
      expect(yaml).not.toContain("_prism-notes-template-pool-sync");
      expect(yaml.endsWith("---\n\n")).toBe(true);

      // Standalone note fallback uses note title when no parent metadata exists
      expect(buildYamlFrontmatter(null, "Research Ideas")).toBe(
        "---\ntitle: Research Ideas\n---\n\n",
      );
      expect(buildYamlFrontmatter(null, "")).toBe("");
    });

    it("toggles zotero://open-pdf/... deep links cleanly while preserving code spans and linked images", () => {
      const sampleMd = [
        "> Key finding quote [(Wu et al., 2026, p. 4)](zotero://open-pdf/library/items/ATT12345?page=4&annotation=ANN11111&color=%23ffd400)",
        "",
        "Another cite [Smith, 2025, p. 12](zotero://open-pdf/library/items/ATT12345?page=12&annotation=ANN22222).",
        "",
        "[![Architecture](zotero://note-image/IMG99999)](zotero://open-pdf/library/items/ATT12345?page=3&annotation=ANN33333)",
        "",
        "Inline code example: `[(Author, 2026, p. 1)](zotero://open-pdf/library/items/KEEPME?page=1)`",
        "",
        "```markdown",
        "[(Code Block Cite, 2026, p. 9)](zotero://open-pdf/library/items/CODE1234?page=9)",
        "```",
        "",
        'Bare link <zotero://open-pdf/library/items/ATT12345?page=8> and HTML <a href="zotero://open-pdf/library/items/ATT12345?page=6">(Lee, 2024, p. 6)</a>.',
      ].join("\n");

      // Keeping links returns input verbatim
      expect(transformZoteroDeepLinks(sampleMd, true)).toBe(sampleMd);

      // Stripping links converts deep links into plain citations without corrupting code or images
      const stripped = transformZoteroDeepLinks(sampleMd, false);
      expect(stripped).toContain("> Key finding quote (Wu et al., 2026, p. 4)");
      expect(stripped).toContain("Another cite (Smith, 2025, p. 12).");
      expect(stripped).toContain(
        "![Architecture](zotero://note-image/IMG99999)",
      );
      expect(stripped).not.toContain("ATT12345");
      expect(stripped).toContain(
        "`[(Author, 2026, p. 1)](zotero://open-pdf/library/items/KEEPME?page=1)`",
      );
      expect(stripped).toContain(
        "[(Code Block Cite, 2026, p. 9)](zotero://open-pdf/library/items/CODE1234?page=9)",
      );
      expect(stripped).toContain(
        "Bare link (p. 8) and HTML (Lee, 2024, p. 6).",
      );
    });

    it("writes embedded Zotero note images and inline data URLs into deduplicated assets/ paths", () => {
      const md = [
        "# Paper Notes",
        "",
        "![Architecture Diagram](zotero://note-image/ABCD1234)",
        "",
        "Repeated reference: ![Architecture Diagram](zotero://note-image/ABCD1234)",
        "",
        `Inline snapshot: ![Area Fig](${SAMPLE_PNG_DATA_URL})`,
        "",
        '<img alt="Raw Tag" src="zotero://note-image/EFGH5678">',
        "",
        "> Quote [(Wu et al., 2026, p. 2)](zotero://open-pdf/library/items/PDFKEY11?page=2&annotation=ANNKEY22&color=%23ffd400)",
        "",
        "`![DoNotTouch](zotero://note-image/ABCD1234)`",
      ].join("\n");

      const resolvedImages = new Map([
        ["ABCD1234", { mimeType: "image/png", bytes: SAMPLE_PNG_BYTES }],
        ["EFGH5678", { mimeType: "image/jpeg", bytes: SAMPLE_PNG_BYTES }],
      ]);

      expect(extractMarkdownNoteImageKeys(md)).toEqual([
        "ABCD1234",
        "EFGH5678",
      ]);

      const exported = prepareMarkdownExport({
        markdown: md,
        noteTitle: "Paper Notes",
        metadata: {
          title: "Robotics Benchmark",
          authors: ["Jane Doe"],
          year: "2026",
          doi: "10.1000/test",
          tags: ["robotics"],
        },
        options: {
          includeYamlFrontmatter: true,
          keepZoteroDeepLinks: false,
        },
        resolvedImages,
      });

      // Frontmatter prepended cleanly
      expect(
        exported.markdown.startsWith("---\ntitle: Robotics Benchmark\n"),
      ).toBe(true);
      // 3 unique image assets extracted (ABCD1234 deduplicated across 2 references + inline PNG + EFGH5678)
      expect(exported.assets).toHaveLength(3);
      expect(exported.assets[0].relativePath).toBe(
        "assets/architecture-diagram-01-ABCD1234.png",
      );
      expect(exported.assets[1].relativePath).toBe("assets/area-fig-02.png");
      expect(exported.assets[2].relativePath).toBe(
        "assets/raw-tag-03-EFGH5678.jpg",
      );
      expect(exported.markdown).toContain(
        "![Architecture Diagram](assets/architecture-diagram-01-ABCD1234.png)",
      );
      expect(exported.markdown).toContain(
        "![Area Fig](assets/area-fig-02.png)",
      );
      expect(exported.markdown).toContain(
        '<img alt="Raw Tag" src="assets/raw-tag-03-EFGH5678.jpg">',
      );
      expect(exported.markdown).toContain("> Quote (Wu et al., 2026, p. 2)");
      expect(exported.markdown).toContain(
        "`![DoNotTouch](zotero://note-image/ABCD1234)`",
      );
    });

    it("does not duplicate YAML frontmatter when the note already begins with frontmatter and sanitizes filenames", () => {
      const mdWithYaml = "---\ntitle: Custom\n---\n\n# Body\n";
      const res = prepareMarkdownExport({
        markdown: mdWithYaml,
        metadata: { title: "Parent Title", year: "2026" },
        options: {
          includeYamlFrontmatter: true,
          keepZoteroDeepLinks: true,
        },
      });
      expect(res.markdown.match(/^---$/gm)).toHaveLength(2);
      expect(res.markdown).toContain("title: Custom");

      expect(sanitizeExportFileName('A/B:C*?"<>|  ')).toBe("A-B-C-");
      expect(sanitizeExportFileName("CON")).toBe("Untitled-Note");
      expect(sanitizeExportFileName("")).toBe("Untitled-Note");
    });
  });

  describe("AC1: Standalone HTML & PDF rendering pipeline, Toolbar Popover, Context Menu & IPC", () => {
    it("hydrates KaTeX math, diagrams, colored annotation blockquotes, resolved images, and strips XSS for HTML/PDF export", async () => {
      const md = [
        "# Synthesis",
        "",
        "Inline formula $E=mc^2$.",
        "",
        "> Important quote [(Wu et al., 2026, p. 3)](zotero://open-pdf/library/items/ATT12345?page=3&annotation=ANN12345#color=ffd400)",
        "",
        "```seq",
        "Client->Server: Export",
        "Server-->Client: PDF",
        "```",
        "",
        "![Embedded](zotero://note-image/IMGKEY11)",
        "",
        '<script>alert("xss")</script><img src="x" onerror="alert(1)">',
      ].join("\n");

      const rendered = await renderMarkdownForExport(md, {
        preserveHighlightColor: true,
        theme: "light",
        resolveNoteImage: async (key) =>
          key === "IMGKEY11" ? SAMPLE_PNG_DATA_URL : null,
      });

      expect(rendered.hasMath).toBe(true);
      expect(rendered.renderedHtml).toContain("katex");
      expect(rendered.renderedHtml).toContain("<svg");
      expect(rendered.renderedHtml).toContain("prism-annotation-colored");
      expect(rendered.renderedHtml).toContain("--prism-hl-color: #ffd400");
      expect(rendered.renderedHtml).toContain(SAMPLE_PNG_DATA_URL);
      expect(rendered.renderedHtml).not.toContain("<script");
      expect(rendered.renderedHtml).not.toContain("onerror=");

      const htmlDoc = buildStandaloneExportHtml({
        title: "Synthesis Note",
        renderedBodyHtml: rendered.renderedHtml,
        metadata: {
          title: "Robotics Survey",
          authors: ["Alice Wu"],
          year: "2026",
          doi: "10.1000/survey",
          tags: ["vla"],
        },
        mode: "html",
        katexCss: ".katex { font-size: 1.1em; }",
      });
      expect(htmlDoc).toContain("<!doctype html>");
      expect(htmlDoc).toContain("<title>Synthesis Note</title>");
      expect(htmlDoc).toContain("prefers-color-scheme: dark");
      expect(htmlDoc).toContain("Alice Wu");
      expect(htmlDoc).toContain("#vla");
      expect(htmlDoc).toContain('<style id="prism-katex-css">');

      const pdfDoc = buildStandaloneExportHtml({
        title: "Synthesis Note",
        renderedBodyHtml: rendered.renderedHtml,
        mode: "pdf",
      });
      expect(pdfDoc).toContain("@page");
      expect(pdfDoc).not.toContain("prefers-color-scheme: dark");

      // Deduplicate leading H1 title when body already starts with the same heading
      const dedupDoc = buildStandaloneExportHtml({
        title: "Synthesis",
        renderedBodyHtml: rendered.renderedHtml,
        mode: "html",
      });
      expect(dedupDoc).not.toContain('class="prism-note-title"');

      // When keepZoteroDeepLinks is false and forPdf is true, unwrap zotero:// links into spans and turn iframes into link cards
      const pdfRendered = await renderMarkdownForExport(
        [
          "> Quote [(Wu et al., 2026, p. 3)](zotero://open-pdf/library/items/ATT12345?page=3#color=ffd400)",
          "",
          '<iframe src="https://www.youtube.com/embed/abc123" title="Demo Talk"></iframe>',
        ].join("\n"),
        {
          preserveHighlightColor: true,
          keepZoteroDeepLinks: false,
          forPdf: true,
        },
      );
      expect(pdfRendered.renderedHtml).not.toContain("zotero://open-pdf/");
      expect(pdfRendered.renderedHtml).toContain(
        '<span class="prism-annotation-citation-colored"',
      );
      expect(pdfRendered.renderedHtml).not.toContain("<iframe");
      expect(pdfRendered.renderedHtml).toContain("prism-export-embed-card");
      expect(pdfRendered.renderedHtml).toContain(
        "https://www.youtube.com/embed/abc123",
      );

      // Verify PDF service loads via temp file:// URI (avoiding blob:chrome://),
      // uses Zotero's remote HiddenBrowser + waitForDocument(), ignores about:blank, and cleans up temp file
      const serviceSrc = readWorkspaceFile("src/chrome/noteExportService.ts");
      expect(serviceSrc).toContain("newFileURI");
      expect(serviceSrc).toContain("hiddenBrowser.waitForDocument");
      expect(serviceSrc).toContain('reqName.startsWith("about:")');
      expect(serviceSrc).not.toContain("createObjectURL");

      // Also verify lossless envelope round-trip via decodeAndRenderRawNoteForExport
      const encoded = encodeNoteHtml(md, "<p>body</p>", "My Stored Title");
      const decodedRender = await decodeAndRenderRawNoteForExport(encoded.html);
      expect(decodedRender.title).toBe("My Stored Title");
      expect(decodedRender.markdown).toBe(md);
      expect(decodedRender.hasMath).toBe(true);
    });

    it("controls the toolbar Export popover, persists toggles, suspends embed portals, and cleans up on destroy", () => {
      const trigger = document.createElement("button");
      trigger.id = "prism-export-btn";
      document.body.appendChild(trigger);

      const exportedCalls: Array<{
        format: NoteExportFormat;
        options: MarkdownExportOptions;
      }> = [];
      const optionChanges: MarkdownExportOptions[] = [];
      const openChanges: boolean[] = [];

      const menu = new ExportMenuController(trigger, {
        onExport: (format, options) => {
          exportedCalls.push({ format, options });
        },
        onOptionsChange: (options) => {
          optionChanges.push(options);
        },
        onOpenChange: (open) => {
          openChanges.push(open);
        },
      });

      // Open popover
      trigger.click();
      expect(menu.isPopoverOpen()).toBe(true);
      expect(openChanges).toEqual([true]);

      // Toggle YAML frontmatter off and keep zotero:// links off
      const yamlCb = document.getElementById(
        "prism-export-opt-yaml",
      ) as HTMLInputElement;
      const linksCb = document.getElementById(
        "prism-export-opt-zotero-links",
      ) as HTMLInputElement;
      yamlCb.checked = false;
      yamlCb.dispatchEvent(new Event("change"));
      linksCb.checked = false;
      linksCb.dispatchEvent(new Event("change"));

      expect(optionChanges).toEqual([
        { includeYamlFrontmatter: false, keepZoteroDeepLinks: true },
        { includeYamlFrontmatter: false, keepZoteroDeepLinks: false },
      ]);

      // Trigger Markdown export
      const mdBtn = document.querySelector<HTMLButtonElement>(
        '[data-export-format="markdown"]',
      )!;
      mdBtn.click();
      expect(menu.isPopoverOpen()).toBe(false);
      expect(exportedCalls).toEqual([
        {
          format: "markdown",
          options: {
            includeYamlFrontmatter: false,
            keepZoteroDeepLinks: false,
          },
        },
      ]);

      // Trigger HTML and PDF actions
      trigger.click();
      document
        .querySelector<HTMLButtonElement>('[data-export-format="html"]')!
        .click();
      trigger.click();
      document
        .querySelector<HTMLButtonElement>('[data-export-format="pdf"]')!
        .click();
      expect(exportedCalls.map((c) => c.format)).toEqual([
        "markdown",
        "html",
        "pdf",
      ]);

      // Escape closes popover
      trigger.click();
      expect(menu.isPopoverOpen()).toBe(true);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(menu.isPopoverOpen()).toBe(false);

      // Destroy removes popover DOM cleanly
      menu.destroy();
      expect(document.getElementById("prism-export-popover")).toBeNull();
      trigger.remove();
    });

    it("validates REQ-27 IPC messages and registers Library context menu + bilingual Fluent labels", () => {
      expect(
        isIframeToHostMessage({
          channel: IPC_CHANNEL,
          instanceId: "inst-1",
          type: "EXPORT_NOTE",
          payload: {
            requestId: "exp-1",
            noteId: 42,
            title: "My Note",
            format: "markdown",
            markdown: "# Hello",
            includeYamlFrontmatter: true,
            keepZoteroDeepLinks: false,
          },
        }),
      ).toBe(true);

      expect(
        isIframeToHostMessage({
          channel: IPC_CHANNEL,
          instanceId: "inst-1",
          type: "EXPORT_NOTE",
          payload: {
            noteId: 42,
            title: "Bad Format",
            format: "docx",
            markdown: "# Hello",
            includeYamlFrontmatter: true,
            keepZoteroDeepLinks: true,
          },
        }),
      ).toBe(false);

      expect(
        isIframeToHostMessage({
          channel: IPC_CHANNEL,
          instanceId: "inst-1",
          type: "EXPORT_OPTIONS_UPDATE",
          payload: {
            includeYamlFrontmatter: true,
            keepZoteroDeepLinks: false,
          },
        }),
      ).toBe(true);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "inst-1",
            type: "EXPORT_NOTE_RESULT",
            payload: {
              requestId: "exp-1",
              noteId: 42,
              format: "pdf",
              status: "saved",
              fileName: "My Note.pdf",
            },
          },
          "inst-1",
        ),
      ).toBe(true);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "inst-1",
            type: "RENDER_EXPORT_REQUEST",
            payload: {
              requestId: "w-1",
              rawHtml: "<p>hello</p>",
              preserveHighlightColor: true,
              theme: "light",
            },
          },
          "inst-1",
        ),
      ).toBe(true);

      // Context menu + bilingual Fluent keys + startup bundle isolation (NFR-03)
      const menusSrc = readWorkspaceFile("src/chrome/templateMenus.ts");
      expect(menusSrc).toContain("menu-export-note");
      expect(menusSrc).toContain("menu-export-markdown");
      expect(menusSrc).toContain("menu-export-html");
      expect(menusSrc).toContain("menu-export-pdf");
      expect(menusSrc).toContain("menu-export-opt-yaml");
      expect(menusSrc).toContain("menu-export-opt-zotero-links");

      const enMainFtl = readWorkspaceFile("addon/locale/en-US/mainWindow.ftl");
      const zhMainFtl = readWorkspaceFile("addon/locale/zh-CN/mainWindow.ftl");
      for (const key of [
        "menu-export-note",
        "menu-export-markdown",
        "menu-export-html",
        "menu-export-pdf",
        "menu-export-opt-yaml",
        "menu-export-opt-zotero-links",
      ]) {
        expect(enMainFtl).toContain(`${key} =`);
        expect(zhMainFtl).toContain(`${key} =`);
      }

      // Chrome export service must NEVER import heavy rendering libs (NFR-03)
      const exportServiceSrc = readWorkspaceFile(
        "src/chrome/noteExportService.ts",
      );
      expect(exportServiceSrc).not.toMatch(
        /from\s+["'](?:katex|mermaid|markdown-it|highlight\.js|turndown)/,
      );
      // PDF export must use Zotero's remote HiddenBrowser (useHiddenFrame: false),
      // Gecko's required print initialization flags + inch paper geometry,
      // kOutputDestinationFile as primary (never kOutputDestinationStream on macOS
      // due to Zotero.app lacking localizedInfoDictionary in PrintTargetCG),
      // timeout guards, and unconditional cleanup.
      expect(exportServiceSrc).toContain(
        "chrome://zotero/content/HiddenBrowser.mjs",
      );
      expect(exportServiceSrc).toContain("useHiddenFrame: false");
      expect(exportServiceSrc).toContain(
        "settings.isInitializedFromPrinter = true",
      );
      expect(exportServiceSrc).toContain(
        "settings.isInitializedFromPrefs = true",
      );
      expect(exportServiceSrc).toContain("kOutputFormatPDF");
      expect(exportServiceSrc).toContain("kOutputDestinationFile");
      expect(exportServiceSrc).toContain("!isMacOSPlatform(win)");
      expect(exportServiceSrc).toContain("withTimeout(");
      expect(exportServiceSrc).toContain("kPaperSizeInches");
      expect(exportServiceSrc).toContain("hiddenBrowser.destroy()");
      expect(
        exportServiceSrc.indexOf("psIface.kOutputDestinationFile"),
      ).toBeLessThan(
        exportServiceSrc.indexOf("psIface.kOutputDestinationStream"),
      );
      // Context-menu sandboxed worker must attach postMessage listener to iframe.contentWindow
      // (matching Gecko <iframe type="content"> self-targeted postMessage semantics).
      expect(exportServiceSrc).toContain(
        'contentWin.addEventListener("message", onMessage)',
      );

      const hooksSrc = readWorkspaceFile("src/hooks.ts");
      expect(hooksSrc).toContain("clearExportServiceCaches()");

      // Keep vi imported cleanly for future timer assertions if needed
      expect(typeof vi.fn).toBe("function");
    });
  });
});
