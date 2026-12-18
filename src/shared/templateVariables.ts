export type TemplateVariableGroup =
  "bibliographic" | "temporal" | "conditional";

export interface TemplateVariableDescriptor {
  /** Display token shown in the side panel chip (e.g. `{{title}}`). */
  token: string;
  /** Exact Markdown snippet inserted at the editor cursor when clicked. */
  insertText: string;
  /** Short human-friendly label. */
  label: string;
  /** Concise tooltip / helper description. */
  description: string;
  /** Category group in the side panel. */
  group: TemplateVariableGroup;
  /** Optional cursor offset relative to the start of `insertText` after insertion. */
  cursorOffsetInSnippet?: number;
}

export const TEMPLATE_VARIABLE_GROUPS: ReadonlyArray<{
  id: TemplateVariableGroup;
  title: string;
}> = [
  { id: "bibliographic", title: "Bibliographic Metadata" },
  { id: "temporal", title: "Date, Time & Cursor" },
  { id: "conditional", title: "Conditional Blocks" },
];

/**
 * Canonical catalog of clickable template variable placeholders surfaced in
 * the REQ-09 Template Editor side panel (aligned with REQ-10 variable engine).
 */
export const TEMPLATE_VARIABLES: readonly TemplateVariableDescriptor[] = [
  // Bibliographic Metadata
  {
    token: "{{title}}",
    insertText: "{{title}}",
    label: "Title",
    description: "Full title of the parent bibliographic item",
    group: "bibliographic",
  },
  {
    token: "{{shortTitle}}",
    insertText: "{{shortTitle}}",
    label: "Short Title",
    description: "Abbreviated title of the parent item",
    group: "bibliographic",
  },
  {
    token: "{{authors}}",
    insertText: "{{authors}}",
    label: "Authors",
    description: "Formatted list of all creators / authors",
    group: "bibliographic",
  },
  {
    token: "{{firstAuthor}}",
    insertText: "{{firstAuthor}}",
    label: "First Author",
    description: "Primary author's name (e.g. Vaswani et al.)",
    group: "bibliographic",
  },
  {
    token: "{{year}}",
    insertText: "{{year}}",
    label: "Year",
    description: "4-digit publication year",
    group: "bibliographic",
  },
  {
    token: "{{datePublished}}",
    insertText: "{{datePublished}}",
    label: "Date Published",
    description: "Full publication date from item metadata",
    group: "bibliographic",
  },
  {
    token: "{{publicationTitle}}",
    insertText: "{{publicationTitle}}",
    label: "Publication / Journal",
    description: "Journal, book title, or venue name",
    group: "bibliographic",
  },
  {
    token: "{{conferenceName}}",
    insertText: "{{conferenceName}}",
    label: "Conference",
    description: "Conference or proceedings name",
    group: "bibliographic",
  },
  {
    token: "{{doi}}",
    insertText: "{{doi}}",
    label: "DOI",
    description: "Digital Object Identifier",
    group: "bibliographic",
  },
  {
    token: "{{url}}",
    insertText: "{{url}}",
    label: "URL",
    description: "Primary web link for the item",
    group: "bibliographic",
  },
  {
    token: "{{abstractNote}}",
    insertText: "{{abstractNote}}",
    label: "Abstract",
    description: "Abstract summary from Zotero metadata",
    group: "bibliographic",
  },
  {
    token: "{{tags}}",
    insertText: "{{tags}}",
    label: "Tags",
    description: "Comma-separated or inline item tags",
    group: "bibliographic",
  },
  {
    token: "{{citekey}}",
    insertText: "{{citekey}}",
    label: "Citation Key",
    description: "Better BibTeX citation key (empty if unavailable)",
    group: "bibliographic",
  },
  {
    token: "{{itemKey}}",
    insertText: "{{itemKey}}",
    label: "Item Key",
    description: "Zotero internal 8-character item key",
    group: "bibliographic",
  },

  // Date, Time & Cursor
  {
    token: "{{today}}",
    insertText: "{{today}}",
    label: "Today's Date",
    description: "Current local date (YYYY-MM-DD)",
    group: "temporal",
  },
  {
    token: "{{now}}",
    insertText: "{{now}}",
    label: "Date & Time",
    description: "Current local date and time (YYYY-MM-DD HH:mm)",
    group: "temporal",
  },
  {
    token: "{{cursor}}",
    insertText: "{{cursor}}",
    label: "Initial Cursor",
    description: "Places caret here after inserting the template",
    group: "temporal",
  },

  // Conditional Blocks
  {
    token: "{{#doi}}…{{/doi}}",
    insertText: "{{#doi}}- **DOI:** {{doi}}{{/doi}}",
    label: "Conditional DOI",
    description: "Renders the DOI line only when the item has a DOI",
    group: "conditional",
  },
  {
    token: "{{#url}}…{{/url}}",
    insertText: "{{#url}}- **Link:** {{url}}{{/url}}",
    label: "Conditional Link",
    description: "Renders the URL line only when a link is present",
    group: "conditional",
  },
  {
    token: "{{#publicationTitle}}…{{/publicationTitle}}",
    insertText:
      "{{#publicationTitle}}- **Venue:** {{publicationTitle}}{{/publicationTitle}}",
    label: "Conditional Venue",
    description: "Renders the venue line only when publication title exists",
    group: "conditional",
  },
  {
    token: "{{#year}}…{{/year}}",
    insertText: "{{#year}} ({{year}}){{/year}}",
    label: "Conditional Year",
    description: "Appends parenthesized year only when year is present",
    group: "conditional",
  },
  {
    token: "{{#tags}}…{{/tags}}",
    insertText: "{{#tags}}- **Tags:** {{tags}}{{/tags}}",
    label: "Conditional Tags",
    description: "Renders the tags line only when item has tags",
    group: "conditional",
  },
];

export const DEFAULT_TEMPLATE_CATEGORIES: readonly string[] = [
  "Academic",
  "Synthesis",
  "Study",
  "Engineering",
  "Writing",
  "Planning",
  "General",
];
