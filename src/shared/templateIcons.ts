import { BUILTIN_TEMPLATE_IDS } from "./builtinTemplates";

export interface SvgShapeDescriptor {
  tag: "path" | "rect" | "line" | "circle" | "polyline";
  attrs: Record<string, string>;
}

const SVG_NS = "http://www.w3.org/2000/svg";

const STROKE_BASE: Record<string, string> = {
  fill: "none",
  stroke: "currentColor",
  "stroke-width": "1.3",
  "stroke-linecap": "round",
  "stroke-linejoin": "round",
};

function getTemplateIconShapes(templateId: string): SvgShapeDescriptor[] {
  switch (templateId) {
    case BUILTIN_TEMPLATE_IDS.PAPER_READING:
      return [
        { tag: "path", attrs: { d: "M3.2 2.2h6.6l3 3v8.6H3.2z" } },
        { tag: "path", attrs: { d: "M9.6 2.2v3.2h3.2" } },
        { tag: "line", attrs: { x1: "5.2", y1: "8", x2: "10.8", y2: "8" } },
        {
          tag: "line",
          attrs: { x1: "5.2", y1: "10.8", x2: "9.4", y2: "10.8" },
        },
      ];
    case BUILTIN_TEMPLATE_IDS.LITERATURE_SYNTHESIS:
      return [
        {
          tag: "rect",
          attrs: {
            x: "2.2",
            y: "2.6",
            width: "11.6",
            height: "10.8",
            rx: "1.6",
          },
        },
        { tag: "line", attrs: { x1: "2.4", y1: "6.4", x2: "13.6", y2: "6.4" } },
        { tag: "line", attrs: { x1: "6.2", y1: "6.4", x2: "6.2", y2: "13.2" } },
        { tag: "line", attrs: { x1: "10", y1: "6.4", x2: "10", y2: "13.2" } },
      ];
    case BUILTIN_TEMPLATE_IDS.CORNELL_STUDY:
      return [
        {
          tag: "rect",
          attrs: {
            x: "2.2",
            y: "2.2",
            width: "11.6",
            height: "11.6",
            rx: "1.6",
          },
        },
        { tag: "line", attrs: { x1: "6.2", y1: "2.4", x2: "6.2", y2: "10.4" } },
        {
          tag: "line",
          attrs: { x1: "2.4", y1: "10.4", x2: "13.6", y2: "10.4" },
        },
      ];
    case BUILTIN_TEMPLATE_IDS.EXPERIMENT_LOG:
      return [
        {
          tag: "rect",
          attrs: {
            x: "2.2",
            y: "2.6",
            width: "11.6",
            height: "10.8",
            rx: "1.6",
          },
        },
        { tag: "path", attrs: { d: "M4.8 6.2 7 8 4.8 9.8" } },
        { tag: "line", attrs: { x1: "8.4", y1: "9.8", x2: "11.2", y2: "9.8" } },
      ];
    case BUILTIN_TEMPLATE_IDS.THREE_PASS_READING:
      return [
        { tag: "path", attrs: { d: "M2.4 5.2 8 2.4l5.6 2.8L8 8z" } },
        { tag: "path", attrs: { d: "M2.4 8.2 8 11l5.6-2.8" } },
        { tag: "path", attrs: { d: "M2.4 11.2 8 14l5.6-2.8" } },
      ];
    case BUILTIN_TEMPLATE_IDS.PEER_REVIEW:
      return [
        {
          tag: "rect",
          attrs: {
            x: "2.6",
            y: "2.2",
            width: "10.8",
            height: "11.6",
            rx: "1.6",
          },
        },
        { tag: "path", attrs: { d: "M5.2 6.6 6.8 8.2 10.6 4.6" } },
        { tag: "line", attrs: { x1: "5.2", y1: "11", x2: "10.8", y2: "11" } },
      ];
    case BUILTIN_TEMPLATE_IDS.BOOK_CHAPTER_NOTES:
      return [
        {
          tag: "path",
          attrs: {
            d: "M2.2 3.2h4.4c.8 0 1.4.6 1.4 1.4v8.6c0-.7-.6-1.2-1.4-1.2H2.2z",
          },
        },
        {
          tag: "path",
          attrs: {
            d: "M13.8 3.2H9.4c-.8 0-1.4.6-1.4 1.4v8.6c0-.7.6-1.2 1.4-1.2h4.4z",
          },
        },
      ];
    case BUILTIN_TEMPLATE_IDS.ZETTELKASTEN_ATOMIC:
      return [
        { tag: "circle", attrs: { cx: "8", cy: "8", r: "2.2" } },
        { tag: "circle", attrs: { cx: "3.4", cy: "3.8", r: "1.2" } },
        { tag: "circle", attrs: { cx: "12.6", cy: "4.2", r: "1.2" } },
        { tag: "circle", attrs: { cx: "12.2", cy: "12.4", r: "1.2" } },
        { tag: "line", attrs: { x1: "4.5", y1: "4.8", x2: "6.3", y2: "6.4" } },
        { tag: "line", attrs: { x1: "11.5", y1: "5.1", x2: "9.8", y2: "6.5" } },
        {
          tag: "line",
          attrs: { x1: "9.6", y1: "9.7", x2: "11.2", y2: "11.4" },
        },
      ];
    case BUILTIN_TEMPLATE_IDS.TOPIC_MOC:
      return [
        { tag: "circle", attrs: { cx: "8", cy: "8", r: "5.6" } },
        { tag: "path", attrs: { d: "M10.4 5.6 9 9l-3.4 1.4L7 7z" } },
      ];
    case BUILTIN_TEMPLATE_IDS.FEYNMAN_EXPLAINER:
      return [
        {
          tag: "path",
          attrs: {
            d: "M5.6 10.6c-.9-.8-1.4-1.9-1.4-3.1a3.8 3.8 0 1 1 7.6 0c0 1.2-.5 2.3-1.4 3.1-.4.4-.6.9-.6 1.4H6.2c0-.5-.2-1-.6-1.4z",
          },
        },
        {
          tag: "line",
          attrs: { x1: "6.3", y1: "13.8", x2: "9.7", y2: "13.8" },
        },
      ];
    case BUILTIN_TEMPLATE_IDS.THEOREM_PROOF:
      return [{ tag: "path", attrs: { d: "M12.2 3.2H4.2l4.4 4.8-4.4 4.8h8" } }];
    case BUILTIN_TEMPLATE_IDS.LECTURE_SEMINAR:
      return [
        {
          tag: "rect",
          attrs: {
            x: "2.2",
            y: "2.6",
            width: "11.6",
            height: "7.8",
            rx: "1.4",
          },
        },
        { tag: "line", attrs: { x1: "8", y1: "10.4", x2: "8", y2: "13.4" } },
        {
          tag: "line",
          attrs: { x1: "5.2", y1: "13.4", x2: "10.8", y2: "13.4" },
        },
        { tag: "line", attrs: { x1: "5", y1: "6.2", x2: "11", y2: "6.2" } },
      ];
    case BUILTIN_TEMPLATE_IDS.DATASET_BENCHMARK:
      return [
        {
          tag: "path",
          attrs: {
            d: "M3 4.4c0-1 2.2-1.8 5-1.8s5 .8 5 1.8-2.2 1.8-5 1.8-5-.8-5-1.8z",
          },
        },
        {
          tag: "path",
          attrs: { d: "M3 4.4v7.2c0 1 2.2 1.8 5 1.8s5-.8 5-1.8V4.4" },
        },
        { tag: "path", attrs: { d: "M3 8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8" } },
      ];
    case BUILTIN_TEMPLATE_IDS.ARCHITECTURE_RFC:
      return [
        {
          tag: "rect",
          attrs: { x: "2.2", y: "2.4", width: "4.2", height: "4", rx: "1" },
        },
        {
          tag: "rect",
          attrs: { x: "9.6", y: "2.4", width: "4.2", height: "4", rx: "1" },
        },
        {
          tag: "rect",
          attrs: { x: "5.9", y: "9.8", width: "4.2", height: "3.8", rx: "1" },
        },
        { tag: "path", attrs: { d: "M4.3 6.4v1.7h7.4V6.4" } },
        { tag: "line", attrs: { x1: "8", y1: "8.1", x2: "8", y2: "9.8" } },
      ];
    case BUILTIN_TEMPLATE_IDS.THESIS_SECTION:
      return [
        {
          tag: "path",
          attrs: { d: "M11.8 2.4 13.6 4.2 6.2 11.6 3 12.6l1-3.2z" },
        },
        { tag: "line", attrs: { x1: "9.8", y1: "4.4", x2: "11.6", y2: "6.2" } },
      ];
    case BUILTIN_TEMPLATE_IDS.RESEARCH_PROPOSAL:
      return [
        { tag: "circle", attrs: { cx: "8", cy: "8", r: "5.4" } },
        { tag: "circle", attrs: { cx: "8", cy: "8", r: "2.6" } },
        { tag: "circle", attrs: { cx: "8", cy: "8", r: "0.7" } },
      ];
    case BUILTIN_TEMPLATE_IDS.RESEARCH_MEETING:
      return [
        {
          tag: "rect",
          attrs: {
            x: "2.2",
            y: "3.2",
            width: "11.6",
            height: "10.4",
            rx: "1.6",
          },
        },
        { tag: "line", attrs: { x1: "2.4", y1: "6.4", x2: "13.6", y2: "6.4" } },
        { tag: "line", attrs: { x1: "5.2", y1: "2", x2: "5.2", y2: "4.2" } },
        { tag: "line", attrs: { x1: "10.8", y1: "2", x2: "10.8", y2: "4.2" } },
        { tag: "path", attrs: { d: "M5.8 9.8 7.2 11.2 10.4 8.2" } },
      ];
    case BUILTIN_TEMPLATE_IDS.PEER_REVIEW_REBUTTAL:
      return [
        {
          tag: "path",
          attrs: {
            d: "M2.4 3.2h11.2v7.4H7.2l-3 2.6v-2.6H2.4z",
          },
        },
        { tag: "path", attrs: { d: "M6.4 5.4 4.8 6.9l1.6 1.5" } },
        { tag: "path", attrs: { d: "M5 6.9h4.6a1.6 1.6 0 0 1 1.6 1.6" } },
      ];
    case BUILTIN_TEMPLATE_IDS.PRISMA_SYSTEMATIC_REVIEW:
      return [
        {
          tag: "path",
          attrs: { d: "M2.4 2.8h11.2L9.4 7.8v4.2l-2.8 1.4V7.8z" },
        },
      ];
    case BUILTIN_TEMPLATE_IDS.HEILMEIER_CATECHISM:
      return [
        { tag: "path", attrs: { d: "M8 2.2 13.4 8 8 13.8 2.6 8z" } },
        { tag: "line", attrs: { x1: "8", y1: "5.4", x2: "8", y2: "10.6" } },
        { tag: "line", attrs: { x1: "5.4", y1: "8", x2: "10.6", y2: "8" } },
      ];
    case BUILTIN_TEMPLATE_IDS.CONFERENCE_TALK_NOTES:
      return [
        {
          tag: "rect",
          attrs: { x: "6", y: "2.2", width: "4", height: "6.4", rx: "2" },
        },
        { tag: "path", attrs: { d: "M4 7.6a4 4 0 0 0 8 0" } },
        { tag: "line", attrs: { x1: "8", y1: "11.6", x2: "8", y2: "13.8" } },
        {
          tag: "line",
          attrs: { x1: "5.6", y1: "13.8", x2: "10.4", y2: "13.8" },
        },
      ];
    case BUILTIN_TEMPLATE_IDS.QUALITATIVE_INTERVIEW_CODING:
      return [
        {
          tag: "path",
          attrs: { d: "M2.4 3.4h7.4v5.2H5.2l-2 1.8V8.6h-.8z" },
        },
        {
          tag: "path",
          attrs: { d: "M10.8 6.4h2.8v5.2h-.8v1.8l-2-1.8H6.6v-2" },
        },
      ];
    case BUILTIN_TEMPLATE_IDS.READING_LIST_SPRINT:
      return [
        { tag: "line", attrs: { x1: "6.2", y1: "4.2", x2: "13.4", y2: "4.2" } },
        { tag: "line", attrs: { x1: "6.2", y1: "8", x2: "13.4", y2: "8" } },
        {
          tag: "line",
          attrs: { x1: "6.2", y1: "11.8", x2: "11.8", y2: "11.8" },
        },
        { tag: "path", attrs: { d: "M2.6 4.2 3.6 5.2 5 3.2" } },
        { tag: "path", attrs: { d: "M2.6 8 3.6 9 5 7" } },
        { tag: "circle", attrs: { cx: "3.7", cy: "11.8", r: "0.9" } },
      ];
    case BUILTIN_TEMPLATE_IDS.CODEBASE_WALKTHROUGH:
      return [
        { tag: "path", attrs: { d: "M5.4 4.8 2.4 8l3 3.2" } },
        { tag: "path", attrs: { d: "M10.6 4.8 13.6 8l-3 3.2" } },
        { tag: "line", attrs: { x1: "9.2", y1: "3.2", x2: "6.8", y2: "12.8" } },
      ];
    case BUILTIN_TEMPLATE_IDS.DEBUGGING_POSTMORTEM:
      return [
        {
          tag: "rect",
          attrs: { x: "5", y: "5", width: "6", height: "7.6", rx: "3" },
        },
        { tag: "path", attrs: { d: "M6.4 5a1.6 1.6 0 0 1 3.2 0" } },
        { tag: "line", attrs: { x1: "2.4", y1: "7.2", x2: "5", y2: "7.6" } },
        { tag: "line", attrs: { x1: "13.6", y1: "7.2", x2: "11", y2: "7.6" } },
        { tag: "line", attrs: { x1: "2.4", y1: "10.4", x2: "5", y2: "10" } },
        { tag: "line", attrs: { x1: "13.6", y1: "10.4", x2: "11", y2: "10" } },
        { tag: "line", attrs: { x1: "8", y1: "5.2", x2: "8", y2: "12.4" } },
      ];
    case BUILTIN_TEMPLATE_IDS.DECISION_MATRIX_ADR:
      return [
        { tag: "line", attrs: { x1: "8", y1: "2.4", x2: "8", y2: "13.4" } },
        { tag: "line", attrs: { x1: "5", y1: "13.4", x2: "11", y2: "13.4" } },
        { tag: "line", attrs: { x1: "3.2", y1: "5", x2: "12.8", y2: "5" } },
        { tag: "path", attrs: { d: "M2.4 9.2 4.2 5l1.8 4.2z" } },
        { tag: "path", attrs: { d: "M10 9.2 11.8 5l1.8 4.2z" } },
      ];
    case BUILTIN_TEMPLATE_IDS.ALGORITHM_ANALYSIS:
      return [
        {
          tag: "line",
          attrs: { x1: "2.6", y1: "13.2", x2: "13.6", y2: "13.2" },
        },
        { tag: "line", attrs: { x1: "2.6", y1: "13.2", x2: "2.6", y2: "2.6" } },
        {
          tag: "path",
          attrs: { d: "M3.6 12.2C6.4 11.8 9.2 9.4 12.6 3.4" },
        },
      ];
    case BUILTIN_TEMPLATE_IDS.SPACED_REPETITION_DECK:
      return [
        {
          tag: "rect",
          attrs: {
            x: "2.4",
            y: "4.4",
            width: "9.4",
            height: "7.8",
            rx: "1.4",
          },
        },
        {
          tag: "path",
          attrs: {
            d: "M5 4.4V3.4c0-.6.5-1 1.1-1h6.5c.6 0 1 .4 1 1v6.2c0 .6-.4 1-1 1h-.8",
          },
        },
        { tag: "path", attrs: { d: "M5.4 8.3h3.4" } },
        { tag: "path", attrs: { d: "M7.1 6.6v3.4" } },
      ];
    case BUILTIN_TEMPLATE_IDS.DAILY_RESEARCH_JOURNAL:
      return [
        { tag: "circle", attrs: { cx: "8", cy: "8", r: "2.6" } },
        { tag: "line", attrs: { x1: "8", y1: "2.2", x2: "8", y2: "3.8" } },
        { tag: "line", attrs: { x1: "8", y1: "12.2", x2: "8", y2: "13.8" } },
        { tag: "line", attrs: { x1: "2.2", y1: "8", x2: "3.8", y2: "8" } },
        { tag: "line", attrs: { x1: "12.2", y1: "8", x2: "13.8", y2: "8" } },
        { tag: "line", attrs: { x1: "3.9", y1: "3.9", x2: "5", y2: "5" } },
        { tag: "line", attrs: { x1: "11", y1: "11", x2: "12.1", y2: "12.1" } },
        { tag: "line", attrs: { x1: "12.1", y1: "3.9", x2: "11", y2: "5" } },
        { tag: "line", attrs: { x1: "5", y1: "11", x2: "3.9", y2: "12.1" } },
      ];
    default:
      return [
        { tag: "path", attrs: { d: "M3.5 2.2h6.3l2.7 2.7v8.9H3.5z" } },
        { tag: "path", attrs: { d: "M9.6 2.2v2.9h2.9" } },
      ];
  }
}

/**
 * Builds a clean, XSS-safe miniature SVG icon element for any built-in or
 * custom template using pure `createElementNS`.
 */
export function createTemplateIconElement(
  doc: Document,
  templateId: string,
  size = 14,
): Element {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");

  for (const shape of getTemplateIconShapes(templateId)) {
    const node = doc.createElementNS(SVG_NS, shape.tag);
    for (const [k, v] of Object.entries(STROKE_BASE)) {
      node.setAttribute(k, v);
    }
    for (const [k, v] of Object.entries(shape.attrs)) {
      node.setAttribute(k, v);
    }
    svg.appendChild(node);
  }
  return svg;
}
