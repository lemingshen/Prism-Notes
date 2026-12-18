import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import {
  decodeNoteHtml,
  encodeNoteHtml,
} from "../../src/editor/markdown/notePayload";
import { renderMarkdownRawHtml } from "../../src/editor/markdown/renderer";
import { sanitizeHtml } from "../../src/editor/markdown/sanitizer";
import { renderSplitPreview } from "../../src/editor/splitPreview";
import { isSafeZoteroDeepLink, isSafeZoteroPdfUri } from "../../src/shared/ipc";
import {
  ANNOTATION_TEMPLATE_PRESETS,
  ANNOTATION_TEMPLATE_VARIABLES,
  ZOTERO_ANNOTATION_COLORS,
  buildPdfAnnotationDeepLink,
  extractHighlightColorFromPdfUri,
  extractHighlightColorFromText,
  formatSinglePdfAnnotationMarkdown,
  getAnnotationColorName,
  normalizeHighlightColorHex,
  parseZoteroPdfDeepLink,
  renderAnnotationTemplatePreview,
  stripHighlightColorFromPdfUri,
} from "../../src/shared/pdfAnnotations";
import type { AnnotationPayload } from "../../src/shared/types";

describe("REQ-23: Customizable Annotation Drag Format & Highlight Color Preservation", () => {
  describe("AC1: Editable Annotation Insertion Template supporting all 8 variables & presets", () => {
    const richAnnotation: AnnotationPayload = {
      type: "highlight",
      libraryType: "library",
      attachmentKey: "ATT00001",
      annotationKey: "HL000001",
      pageIndex: 4,
      pageLabel: "5",
      quote: "First line of finding.\nSecond line of finding.",
      comment: "Important limitation to address in Section 4.",
      citationLabel: "Smith et al., 2025",
      color: "#ff6666",
      tags: ["limitation", "eval"],
    };

    it("exposes all 8 required template variables and curated presets", () => {
      const keys = ANNOTATION_TEMPLATE_VARIABLES.map((v) => v.key);
      expect(keys).toEqual([
        "quote",
        "comment",
        "citation",
        "page",
        "color",
        "colorName",
        "tags",
        "pdfLink",
      ]);
      expect(ANNOTATION_TEMPLATE_PRESETS.length).toBeGreaterThanOrEqual(4);
    });

    it("substitutes all 8 variables cleanly in blockquote templates and avoids duplicating comments", () => {
      const tpl = [
        "> **[{{colorName}} {{color}}]** {{ quote }} [({{citation}}, p. {{page}})]({{pdfLink}})",
        "> Note: {{comment}}",
        "> {{tags}}",
      ].join("\n");

      const md = formatSinglePdfAnnotationMarkdown(richAnnotation, {
        annotationTemplate: tpl,
        preserveHighlightColor: true,
      });

      expect(md).toBe(
        [
          "> **[Red #ff6666]** First line of finding.",
          "> Second line of finding. [(Smith et al., 2025, p. 5)](zotero://open-pdf/library/items/ATT00001?page=5&annotation=HL000001#color=ff6666)",
          "> Note: Important limitation to address in Section 4.",
          "> #limitation #eval",
        ].join("\n"),
      );
      // Comment is NOT appended a second time when {{comment}} is already in the template
      expect(md.match(/Important limitation/g)).toHaveLength(1);
    });

    it("omits empty optional-only lines cleanly and respects non-blockquote bullet templates", () => {
      const bareHighlight: AnnotationPayload = {
        type: "highlight",
        libraryType: "library",
        attachmentKey: "ATT00001",
        annotationKey: "HL000002",
        pageIndex: 1,
        pageLabel: "2",
        quote: "Method step one.\nMethod step two.",
        citationLabel: "Doe, 2024",
        color: "#2ea8e5",
      };

      const colorCalloutPreset = ANNOTATION_TEMPLATE_PRESETS.find(
        (p) => p.id === "color-callout",
      )!;
      const calloutMd = formatSinglePdfAnnotationMarkdown(bareHighlight, {
        annotationTemplate: colorCalloutPreset.template,
        preserveHighlightColor: true,
      });
      // Empty `> {{comment}}` and `> {{tags}}` lines must be cleanly stripped
      expect(calloutMd).toBe(
        [
          "> **[Blue]** Method step one.",
          "> Method step two. [(Doe, 2024, p. 2)](zotero://open-pdf/library/items/ATT00001?page=2&annotation=HL000002#color=2ea8e5)",
        ].join("\n"),
      );

      const bulletPreset = ANNOTATION_TEMPLATE_PRESETS.find(
        (p) => p.id === "compact-bullet",
      )!;
      const bulletMd = formatSinglePdfAnnotationMarkdown(bareHighlight, {
        annotationTemplate: bulletPreset.template,
        preserveHighlightColor: false,
      });
      // Non-blockquote bullet line must NOT inject stray `> ` prefixes on continuation lines
      expect(bulletMd).not.toContain("\n> ");
      expect(bulletMd).toContain(
        "- Method step one.\nMethod step two. — [Doe, 2024, p. 2](zotero://open-pdf/library/items/ATT00001?page=2&annotation=HL000002)",
      );
    });

    it("normalizes highlight hex colors, maps Zotero & near-Zotero hues, and renders live preview", () => {
      expect(normalizeHighlightColorHex("#F66")).toBe("#ff6666");
      expect(normalizeHighlightColorHex("2EA8E5")).toBe("#2ea8e5");
      expect(normalizeHighlightColorHex("not-a-color")).toBeNull();

      for (const c of ZOTERO_ANNOTATION_COLORS) {
        expect(getAnnotationColorName(c.hex)).toBe(c.name);
      }
      // Near-yellow from external PDF reader still resolves cleanly to Yellow
      expect(getAnnotationColorName("#ffdd22")).toBe("Yellow");

      const previewOn = renderAnnotationTemplatePreview(
        "> **[{{colorName}}]** {{quote}} [({{citation}}, p. {{page}})]({{pdfLink}})\n> {{tags}}",
        { preserveHighlightColor: true, sampleColor: "#5fb236" },
      );
      expect(previewOn).toContain("**[Green]**");
      expect(previewOn).toContain("#key-finding #architecture");
      expect(previewOn).toContain("#color=5fb236");

      const previewOff = renderAnnotationTemplatePreview(
        "> {{quote}} [({{citation}}, p. {{page}})]({{pdfLink}})",
        { preserveHighlightColor: false, sampleColor: "#5fb236" },
      );
      expect(previewOff).not.toContain("#color=");
    });

    it("preserves literal $ math sequences, normalizes spaced tags, and strips empty color badges cleanly", () => {
      const mathAndSpacedTags: AnnotationPayload = {
        type: "highlight",
        libraryType: "library",
        attachmentKey: "ATT00001",
        annotationKey: "HL000099",
        pageIndex: 2,
        pageLabel: "3",
        quote: "Energy satisfies $$E = mc^2$$ with cost $& and $100.",
        citationLabel: "Einstein, 1905",
        tags: ["key finding", "#relativity"],
      };

      const colorCalloutPreset = ANNOTATION_TEMPLATE_PRESETS.find(
        (p) => p.id === "color-callout",
      )!;
      const md = formatSinglePdfAnnotationMarkdown(mathAndSpacedTags, {
        annotationTemplate: colorCalloutPreset.template,
        preserveHighlightColor: true,
      });

      expect(md).toContain("$$E = mc^2$$ with cost $& and $100.");
      expect(md).toContain("#key-finding #relativity");
      expect(md).not.toContain("**[]**");
    });
  });

  describe("AC2: Highlight Color URI Codec, Sanitizer Safety, and Live/Split Color Rendering", () => {
    let mount: HTMLDivElement;

    beforeEach(() => {
      document.body.innerHTML = "";
      mount = document.createElement("div");
      document.body.appendChild(mount);
    });

    afterEach(() => {
      document.body.innerHTML = "";
    });

    it("validates #color fragments strictly in IPC/DOMPurify and preserves clean Markdown round-trips", () => {
      const coloredUri = buildPdfAnnotationDeepLink(
        {
          libraryType: "library",
          attachmentKey: "ATT00001",
          annotationKey: "HL000001",
          pageIndex: 2,
          pageLabel: "3",
          color: "#ffd400",
        },
        { preserveHighlightColor: true },
      );
      expect(coloredUri).toBe(
        "zotero://open-pdf/library/items/ATT00001?page=3&annotation=HL000001#color=ffd400",
      );
      expect(isSafeZoteroPdfUri(coloredUri)).toBe(true);
      expect(isSafeZoteroDeepLink(coloredUri)).toBe(true);

      // Strict fragment validation rejects XSS / arbitrary hashes
      expect(
        isSafeZoteroPdfUri(
          "zotero://open-pdf/library/items/ATT00001?page=3#javascript:alert(1)",
        ),
      ).toBe(false);
      expect(
        isSafeZoteroPdfUri(
          "zotero://open-pdf/library/items/ATT00001?page=3#color=zzzzzz",
        ),
      ).toBe(false);

      const parsed = parseZoteroPdfDeepLink(coloredUri);
      expect(parsed).toMatchObject({
        attachmentKey: "ATT00001",
        page: 3,
        annotationKey: "HL000001",
        highlightColor: "#ffd400",
      });
      expect(extractHighlightColorFromPdfUri(coloredUri)).toBe("#ffd400");
      expect(stripHighlightColorFromPdfUri(coloredUri)).toBe(
        "zotero://open-pdf/library/items/ATT00001?page=3&annotation=HL000001",
      );
      expect(
        extractHighlightColorFromText("> Quote <!-- color:#2ea8e5 -->"),
      ).toBe("#2ea8e5");

      // Dual-storage HTML + lossless decode stays 100% pure Markdown without inline HTML wrappers
      const md = `> Key finding [(Smith, 2025, p. 3)](${coloredUri})`;
      const safeHtml = sanitizeHtml(renderMarkdownRawHtml(md));
      expect(safeHtml).toContain(`href="${coloredUri.replace(/&/g, "&amp;")}"`);
      const encoded = encodeNoteHtml(md, safeHtml);
      const decoded = decodeNoteHtml(encoded.html);
      expect(decoded.status).toBe("clean");
      expect(decoded.markdown).toBe(md);
    });

    it("renders 3.5px colored left borders & colored citation swatches in Live Mode and reacts live when toggled", async () => {
      const md = [
        "> Key finding line 1",
        "> Key finding line 2 [(Smith, 2025, p. 3)](zotero://open-pdf/library/items/ATT00001?page=3&annotation=HL0001#color=ffd400)",
        "",
        "- Bullet method note — [Doe, 2024, p. 8](zotero://open-pdf/library/items/ATT00001?page=8&annotation=HL0002#color=2ea8e5)",
        "",
        "> Plain comment-tagged callout <!-- color:#ff6666 -->",
      ].join("\n");

      const editor = new CodeMirrorEditorAdapter();
      await editor.mount(mount, { mode: "live", theme: "light" });
      editor.setAnnotationSettings({ preserveHighlightColor: true });
      editor.setMarkdown(md);

      const coloredBqLines = mount.querySelectorAll<HTMLElement>(
        ".cm-line.cm-md-annotation-colored",
      );
      expect(coloredBqLines).toHaveLength(3);
      expect(coloredBqLines[0].dataset.hlColor).toBe("#ffd400");
      expect(coloredBqLines[1].dataset.hlColor).toBe("#ffd400");
      expect(coloredBqLines[0].getAttribute("style")).toContain(
        "--prism-hl-color: #ffd400",
      );
      expect(coloredBqLines[2].dataset.hlColor).toBe("#ff6666");

      const coloredBadges = mount.querySelectorAll<HTMLElement>(
        ".cm-md-pdf-link.cm-md-pdf-link-colored",
      );
      expect(coloredBadges).toHaveLength(2);
      expect(coloredBadges[0].dataset.hlColor).toBe("#ffd400");
      expect(coloredBadges[1].dataset.hlColor).toBe("#2ea8e5");

      // Turning Preserve Highlight Color OFF immediately removes colored borders & swatches live
      editor.setAnnotationSettings({ preserveHighlightColor: false });
      expect(mount.querySelectorAll(".cm-md-annotation-colored")).toHaveLength(
        0,
      );
      expect(mount.querySelectorAll(".cm-md-pdf-link-colored")).toHaveLength(0);
      // Links remain clickable Zotero PDF links
      expect(mount.querySelectorAll(".cm-md-pdf-link")).toHaveLength(2);

      // Re-enabling restores colored borders & swatches live
      editor.setAnnotationSettings({ preserveHighlightColor: true });
      expect(mount.querySelectorAll(".cm-md-annotation-colored")).toHaveLength(
        3,
      );
      expect(mount.querySelectorAll(".cm-md-pdf-link-colored")).toHaveLength(2);

      editor.destroy();
    });

    it("renders colored blockquote borders & citation pills in Split Preview when enabled and hides them when disabled", () => {
      const scrollContainer = document.createElement("div");
      const previewBody = document.createElement("div");
      scrollContainer.appendChild(previewBody);
      mount.appendChild(scrollContainer);

      const md = [
        "> Limitation quote [(Smith, 2025, p. 9)](zotero://open-pdf/library/items/ATT00001?page=9&annotation=HL0009#color=ff6666)",
        "",
        "- Method bullet — [Smith, 2025, p. 4](zotero://open-pdf/library/items/ATT00001?page=4&annotation=HL0004#color=2ea8e5)",
      ].join("\n");

      renderSplitPreview(scrollContainer, previewBody, md, {
        readOnly: false,
        onToggleTask: () => {},
        onCopyCode: async () => true,
        onDeepLinkClick: () => {},
        onExternalLinkClick: () => {},
        preserveHighlightColor: true,
      });

      const coloredBq = previewBody.querySelector<HTMLElement>(
        "blockquote.prism-annotation-colored",
      );
      expect(coloredBq).not.toBeNull();
      expect(coloredBq?.dataset.hlColor).toBe("#ff6666");
      expect(coloredBq?.style.getPropertyValue("--prism-hl-color")).toBe(
        "#ff6666",
      );

      const coloredLinks = previewBody.querySelectorAll<HTMLElement>(
        "a.prism-pdf-link-colored",
      );
      expect(coloredLinks).toHaveLength(2);
      expect(coloredLinks[0].dataset.hlColor).toBe("#ff6666");
      expect(coloredLinks[1].dataset.hlColor).toBe("#2ea8e5");

      // Disabled mode renders standard neutral callouts/links
      renderSplitPreview(scrollContainer, previewBody, md, {
        readOnly: false,
        onToggleTask: () => {},
        onCopyCode: async () => true,
        onDeepLinkClick: () => {},
        onExternalLinkClick: () => {},
        preserveHighlightColor: false,
      });
      expect(
        previewBody.querySelector("blockquote.prism-annotation-colored"),
      ).toBeNull();
      expect(
        previewBody.querySelectorAll("a.prism-pdf-link-colored"),
      ).toHaveLength(0);
    });
  });
});
