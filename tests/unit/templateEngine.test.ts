import { describe, expect, it } from "vitest";
import {
  BUILTIN_TEMPLATE_IDS,
  createBuiltinTemplates,
} from "../../src/shared/builtinTemplates";
import {
  extractItemMetadataFromSnapshot,
  renderTemplate,
  type ItemMetadataContext,
} from "../../src/shared/templateEngine";

const SAMPLE_PAPER: ItemMetadataContext = {
  title: "Attention Is All You Need",
  shortTitle: "Transformer",
  authors: "Ashish Vaswani, Noam Shazeer, Niki Parmar",
  firstAuthor: "Ashish Vaswani",
  year: "2017",
  datePublished: "2017-06-12",
  publicationTitle: "Advances in Neural Information Processing Systems",
  conferenceName: "NeurIPS 2017",
  doi: "10.48550/arXiv.1706.03762",
  url: "https://arxiv.org/abs/1706.03762",
  abstractNote:
    "The dominant sequence transduction models are based on complex recurrent or convolutional neural networks.",
  tags: "transformers, attention, deep-learning",
  citekey: "vaswani2017attention",
  itemKey: "ABCD1234",
};

const FIXED_NOW = new Date(2026, 11, 17, 14, 5);

describe("REQ-10: Dynamic Item Metadata Variable Interpolation", () => {
  it("resolves all 17 required bibliographic, temporal, BBT citekey, and cursor variables (AC1)", () => {
    const template = {
      id: "test-all-vars",
      name: "Complete Metadata Test",
      content: [
        "# {{title}}",
        "Short: {{shortTitle}}",
        "Authors: {{authors}}",
        "First: {{firstAuthor}}",
        "Year: {{year}}",
        "Published: {{datePublished}}",
        "Venue: {{publicationTitle}}",
        "Conf: {{conferenceName}}",
        "DOI: {{doi}}",
        "URL: {{url}}",
        "Abstract: {{abstractNote}}",
        "Tags: {{tags}}",
        "Citekey: {{citekey}}",
        "Key: {{itemKey}}",
        "Today: {{today}}",
        "Now: {{now}}",
        "",
        "Notes: {{cursor}}end",
      ].join("\n"),
    };

    const result = renderTemplate(template, {
      item: SAMPLE_PAPER,
      now: FIXED_NOW,
    });

    expect(result.markdown).toContain("# Attention Is All You Need");
    expect(result.markdown).toContain("Short: Transformer");
    expect(result.markdown).toContain(
      "Authors: Ashish Vaswani, Noam Shazeer, Niki Parmar",
    );
    expect(result.markdown).toContain("First: Ashish Vaswani");
    expect(result.markdown).toContain("Year: 2017");
    expect(result.markdown).toContain("Published: 2017-06-12");
    expect(result.markdown).toContain(
      "Venue: Advances in Neural Information Processing Systems",
    );
    expect(result.markdown).toContain("Conf: NeurIPS 2017");
    expect(result.markdown).toContain("DOI: 10.48550/arXiv.1706.03762");
    expect(result.markdown).toContain("URL: https://arxiv.org/abs/1706.03762");
    expect(result.markdown).toContain(
      "Abstract: The dominant sequence transduction models",
    );
    expect(result.markdown).toContain(
      "Tags: transformers, attention, deep-learning",
    );
    expect(result.markdown).toContain("Citekey: vaswani2017attention");
    expect(result.markdown).toContain("Key: ABCD1234");
    expect(result.markdown).toContain("Today: 2026-12-17");
    expect(result.markdown).toContain("Now: 2026-12-17 14:05");
    expect(result.markdown).not.toMatch(/\{\{[^}]+\}\}/);

    // Exact `{{cursor}}` position after multi-field expansion
    expect(result.cursorOffset).toBe(result.markdown.indexOf("end"));
  });

  it("gracefully resolves missing BBT citekey to empty string without errors (AC1)", () => {
    const withoutBbt = extractItemMetadataFromSnapshot({
      key: "XYZ98765",
      title: "Paper Without BBT",
      creators: [
        { firstName: "Ada", lastName: "Lovelace", creatorType: "author" },
      ],
      date: "2025-03-10",
    });
    expect(withoutBbt.citekey).toBe("");

    const result = renderTemplate(
      {
        id: "test-bbt",
        name: "BBT Test",
        content:
          "# {{title}}\n{{#citekey}}- **Citekey:** `{{citekey}}`\n{{/citekey}}- **Key:** {{itemKey}}\n{{cursor}}",
      },
      { item: withoutBbt, now: FIXED_NOW },
    );

    expect(result.markdown).not.toContain("Citekey:");
    expect(result.markdown).not.toMatch(/\{\{[^}]+\}\}/);
    expect(result.markdown).toContain("- **Key:** XYZ98765");
  });

  it("resolves standalone notes cleanly to empty strings or configurable fallback text without raw tokens (AC2)", () => {
    const paperTpl = createBuiltinTemplates()[0];

    // Default empty standalone resolution: omits conditional optional lines cleanly
    const standalone = renderTemplate(paperTpl, {
      item: null,
      now: FIXED_NOW,
    });
    expect(standalone.markdown).toContain("# Paper Reading Note\n");
    expect(standalone.markdown).toContain("- **Read on:** 2026-12-17");
    expect(standalone.markdown).not.toContain("- **Venue:**");
    expect(standalone.markdown).not.toContain("- **DOI:**");
    expect(standalone.markdown).not.toContain("- **Link:**");
    expect(standalone.markdown).not.toContain("- **Tags:**");
    expect(standalone.markdown).not.toContain(" ()");
    expect(standalone.markdown).not.toMatch(/\{\{[^}]+\}\}/);
    // Omitted conditional lines inside the metadata list leave zero blank-line gaps
    expect(standalone.markdown).toContain(
      "- **Authors:** \n- **Read on:** 2026-12-17",
    );

    // Configurable fallback text populates unconditional item variables
    const withFallback = renderTemplate(
      {
        id: "custom-standalone",
        name: "Custom Standalone",
        content:
          "# {{title}}\n- **Authors:** {{authors}}\n{{#doi}}- **DOI:** {{doi}}{{/doi}}\n{{cursor}}",
      },
      {
        item: null,
        standaloneFallback: "TBD",
        now: FIXED_NOW,
      },
    );
    expect(withFallback.markdown).toContain("# TBD\n");
    expect(withFallback.markdown).toContain("- **Authors:** TBD\n");
    // Conditional `{{#doi}}` stays omitted because parent item has no DOI
    expect(withFallback.markdown).not.toContain("DOI:");
    expect(withFallback.markdown).not.toMatch(/\{\{[^}]+\}\}/);

    // Blank Markdown Note on standalone starts with `# ` and caret at offset 2
    const blankTpl = createBuiltinTemplates().find(
      (t) => t.id === BUILTIN_TEMPLATE_IDS.BLANK_NOTE,
    )!;
    const blankStandalone = renderTemplate(blankTpl, {
      item: null,
      now: FIXED_NOW,
    });
    expect(blankStandalone.markdown).toBe("# ");
    expect(blankStandalone.cursorOffset).toBe(2);

    // Blank Markdown Note on a paper fills the paper title!
    const blankPaper = renderTemplate(blankTpl, {
      item: SAMPLE_PAPER,
      now: FIXED_NOW,
    });
    expect(blankPaper.markdown).toBe("# Attention Is All You Need\n\n");
    expect(blankPaper.cursorOffset).toBe(
      "# Attention Is All You Need\n\n".length,
    );
  });

  it("supports inline, whole-line, multi-line, nested, and inverted conditional blocks without blank-line gaps (AC3)", () => {
    const template = {
      id: "cond-test",
      name: "Conditional Test",
      content: [
        "# {{title}}",
        "",
        "{{#authors}}- **Authors:** {{authors}}{{#year}} ({{year}}){{/year}}{{/authors}}",
        "{{#doi}}- **DOI:** {{doi}}{{/doi}}",
        "{{#url}}- **Link:** {{url}}{{/url}}",
        "{{^doi}}- *No DOI recorded*{{/doi}}",
        "- **Date:** {{today}}",
        "",
        "{{#abstractNote}}",
        "## Abstract",
        "",
        "> {{abstractNote}}",
        "{{/abstractNote}}",
        "",
        "## Notes",
        "",
        "{{cursor}}",
      ].join("\n"),
    };

    // Case A: Partial metadata (authors + url present; year, doi, abstractNote missing)
    const partial = renderTemplate(template, {
      item: {
        title: "Sparse Preprint",
        authors: "Jane Doe",
        url: "https://example.org/paper",
      },
      now: FIXED_NOW,
    });
    expect(partial.markdown).toBe(
      [
        "# Sparse Preprint",
        "",
        "- **Authors:** Jane Doe",
        "- **Link:** https://example.org/paper",
        "- *No DOI recorded*",
        "- **Date:** 2026-12-17",
        "",
        "## Notes",
        "",
        "",
      ].join("\n"),
    );
    expect(partial.cursorOffset).toBe(partial.markdown.length);

    // Case B: Full metadata (abstractNote multi-line block expands cleanly; inverted {{^doi}} omitted)
    const full = renderTemplate(template, {
      item: SAMPLE_PAPER,
      now: FIXED_NOW,
    });
    expect(full.markdown).toContain(
      "- **Authors:** Ashish Vaswani, Noam Shazeer, Niki Parmar (2017)\n- **DOI:** 10.48550/arXiv.1706.03762\n- **Link:** https://arxiv.org/abs/1706.03762\n- **Date:** 2026-12-17",
    );
    expect(full.markdown).not.toContain("No DOI recorded");
    expect(full.markdown).toContain(
      "\n\n## Abstract\n\n> The dominant sequence transduction models",
    );
    expect(full.markdown).not.toContain("\n\n\n");
  });

  it("extracts Zotero item metadata cleanly across creators, dates, conference/preprint venues, Extra DOI/Citekey, and tags", () => {
    const meta = extractItemMetadataFromSnapshot({
      key: "P9Q8R7S6",
      title: "VLA Knows Its Limits",
      shortTitle: "VLA Limits",
      creators: [
        { firstName: "Alice", lastName: "Smith", creatorType: "editor" },
        { firstName: "Bob", lastName: "Chen", creatorType: "author" },
        { lastName: "DeepMind Robotics", fieldMode: 1, creatorType: "author" },
      ],
      date: "February 2026",
      proceedingsTitle: "Proceedings of ICRA 2026",
      extra:
        "arXiv:2602.21445\nDOI: 10.48550/arXiv.2602.21445\nCitation Key: chen2026vla",
      tags: ["robotics", "vla", "robotics", "  edge-ai  "],
    });

    expect(meta.title).toBe("VLA Knows Its Limits");
    expect(meta.shortTitle).toBe("VLA Limits");
    // Prefers explicit `author` creators over `editor`, formatting single-field institutional authors cleanly
    expect(meta.authors).toBe("Bob Chen, DeepMind Robotics");
    expect(meta.firstAuthor).toBe("Bob Chen");
    expect(meta.year).toBe("2026");
    expect(meta.datePublished).toBe("February 2026");
    expect(meta.publicationTitle).toBe("Proceedings of ICRA 2026");
    expect(meta.conferenceName).toBe("Proceedings of ICRA 2026");
    expect(meta.doi).toBe("10.48550/arXiv.2602.21445");
    expect(meta.citekey).toBe("chen2026vla");
    expect(meta.tags).toBe("robotics, vla, edge-ai");
    expect(meta.itemKey).toBe("P9Q8R7S6");

    // Falls back to non-author creators (e.g. edited book) when no `author` exists
    const editedBook = extractItemMetadataFromSnapshot({
      title: "Handbook of Robotics",
      creators: [
        { firstName: "Bruno", lastName: "Siciliano", creatorType: "editor" },
      ],
      bookTitle: "Springer Handbooks",
      date: "2016",
    });
    expect(editedBook.authors).toBe("Bruno Siciliano");
    expect(editedBook.firstAuthor).toBe("Bruno Siciliano");
    expect(editedBook.publicationTitle).toBe("Springer Handbooks");
    expect(editedBook.year).toBe("2016");
  });

  it("renders all 30 built-in templates cleanly for BOTH a bibliographic item AND a standalone note", () => {
    const builtins = createBuiltinTemplates();
    expect(builtins).toHaveLength(30);

    for (const tpl of builtins) {
      const withPaper = renderTemplate(tpl, {
        item: SAMPLE_PAPER,
        now: FIXED_NOW,
      });
      expect(withPaper.markdown).not.toMatch(/\{\{[^}]+\}\}/);
      expect(withPaper.markdown).not.toContain(" ()");
      expect(withPaper.markdown).toContain("Attention Is All You Need");
      expect(withPaper.cursorOffset).toBeTypeOf("number");
      expect(withPaper.cursorOffset!).toBeGreaterThanOrEqual(0);
      expect(withPaper.cursorOffset!).toBeLessThanOrEqual(
        withPaper.markdown.length,
      );
      // Outside the intentional empty paragraph line holding `{{cursor}}`, never produce 3+ blank lines
      const beforeCursor = withPaper.markdown.slice(0, withPaper.cursorOffset!);
      const afterCursor = withPaper.markdown.slice(withPaper.cursorOffset!);
      expect(beforeCursor).not.toContain("\n\n\n");
      expect(afterCursor).not.toContain("\n\n\n");

      const standalone = renderTemplate(tpl, {
        item: null,
        now: FIXED_NOW,
      });
      expect(standalone.markdown).not.toMatch(/\{\{[^}]+\}\}/);
      expect(standalone.markdown).not.toContain(" ()");
      expect(standalone.cursorOffset).toBeTypeOf("number");
      expect(
        standalone.markdown.slice(0, standalone.cursorOffset!),
      ).not.toContain("\n\n\n");
      expect(standalone.markdown.slice(standalone.cursorOffset!)).not.toContain(
        "\n\n\n",
      );
    }
  });

  it("handles Markdown table pipes, multi-paragraph blockquotes, DOI URL normalization, literal braces in titles, and Blank Note fallback safety", () => {
    // 1. DOI prefix normalization (`https://doi.org/...` and `doi:...` -> bare `10.xxxx/...`)
    const meta1 = extractItemMetadataFromSnapshot({
      title: "Evaluating {{#foo}} | Real-Time Control",
      doi: "https://doi.org/10.1145/3581783.3612001",
      abstractNote: "Paragraph one of abstract.\n\nParagraph two of abstract.",
    });
    expect(meta1.doi).toBe("10.1145/3581783.3612001");

    const meta2 = extractItemMetadataFromSnapshot({
      title: "Paper Two",
      extra: "DOI: doi:10.48550/arXiv.2501.00001",
    });
    expect(meta2.doi).toBe("10.48550/arXiv.2501.00001");

    // 2. Table row escapes `|`, blockquote prefixes multi-paragraph abstract, and literal `{{#foo}}` in title stays intact
    const rendered = renderTemplate(
      {
        id: "edge-case-test",
        name: "Edge Case Test",
        content: [
          "# {{title}}",
          "",
          "| Paper | DOI |",
          "| :--- | :--- |",
          "| {{title}} | {{doi}} |",
          "",
          "> {{abstractNote}}",
          "",
          "{{#unclosedTag}}Leftover",
          "{{cursor}}",
        ].join("\n"),
      },
      { item: meta1, now: FIXED_NOW },
    );

    expect(rendered.markdown).toContain(
      "# Evaluating {{#foo}} | Real-Time Control",
    );
    expect(rendered.markdown).toContain(
      "| Evaluating {{#foo}} \\| Real-Time Control | 10.1145/3581783.3612001 |",
    );
    expect(rendered.markdown).toContain(
      "> Paragraph one of abstract.\n> \n> Paragraph two of abstract.",
    );
    expect(rendered.markdown).not.toContain("{{#unclosedTag}}");

    // 3. Blank Note stays `# ` on standalone even when `standaloneFallback` is configured
    const blankTpl = createBuiltinTemplates().find(
      (t) => t.id === BUILTIN_TEMPLATE_IDS.BLANK_NOTE,
    )!;
    const blankWithFallback = renderTemplate(blankTpl, {
      item: null,
      standaloneFallback: "TBD",
      now: FIXED_NOW,
    });
    expect(blankWithFallback.markdown).toBe("# ");
    expect(blankWithFallback.cursorOffset).toBe(2);
  });
});
