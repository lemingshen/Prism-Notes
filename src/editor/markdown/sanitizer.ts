import DOMPurify from "dompurify";
import {
  extractZoteroNoteImageKey,
  isSafeZoteroDeepLink,
} from "../../shared/ipc";
import { renderMarkdownRawHtml } from "./renderer";

const ALLOWED_TAGS = [
  "a",
  "abbr",
  "article",
  "aside",
  "audio",
  "b",
  "bdi",
  "bdo",
  "blockquote",
  "br",
  "button",
  "caption",
  "center",
  "cite",
  "code",
  "col",
  "colgroup",
  "dd",
  "del",
  "details",
  "div",
  "dl",
  "dt",
  "em",
  "figcaption",
  "figure",
  "font",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "i",
  "iframe",
  "img",
  "input",
  "ins",
  "kbd",
  "li",
  "main",
  "mark",
  "meter",
  "nav",
  "ol",
  "p",
  "picture",
  "pre",
  "progress",
  "q",
  "rp",
  "rt",
  "ruby",
  "s",
  "samp",
  "section",
  "small",
  "source",
  "span",
  "strong",
  "sub",
  "summary",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "time",
  "tr",
  "u",
  "ul",
  "var",
  "video",
  "wbr",
];

const ALLOWED_ATTR = [
  "align",
  "allow",
  "allowfullscreen",
  "alt",
  "aria-hidden",
  "aria-label",
  "checked",
  "cite",
  "class",
  "color",
  "colspan",
  "controls",
  "data-annotation",
  "data-attachment-key",
  "data-diagram-kind",
  "data-math-mode",
  "data-source-line",
  "data-task-line",
  "datetime",
  "dir",
  "face",
  "frameborder",
  "height",
  "high",
  "href",
  "id",
  "lang",
  "loading",
  "loop",
  "low",
  "max",
  "min",
  "muted",
  "open",
  "optimum",
  "poster",
  "preload",
  "referrerpolicy",
  "rel",
  "rowspan",
  "sandbox",
  "scope",
  "size",
  "span",
  "src",
  "start",
  "style",
  "title",
  "type",
  "value",
  "width",
];

const SAFE_DIMENSION_REGEX = /^\d{1,5}(?:\.\d+)?(?:%|px)?$/i;
const SAFE_COLOR_REGEX =
  /^(?:#[0-9a-f]{3,8}|[a-z]{3,24}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/]+\)|transparent|inherit|currentcolor)$/i;
const SAFE_LENGTH_REGEX =
  /^(?:0|auto|inherit|\d{1,4}(?:\.\d+)?(?:px|%|em|rem|ch|vh|vw))$/i;
const SAFE_SPACING_REGEX =
  /^(?:(?:0|auto|\d{1,4}(?:\.\d+)?(?:px|%|em|rem))(?:\s+(?:0|auto|\d{1,4}(?:\.\d+)?(?:px|%|em|rem))){0,3})$/i;
const SAFE_BORDER_REGEX =
  /^(?:none|0|\d{1,2}(?:\.\d+)?px\s+(?:solid|dashed|dotted|double)\s+(?:#[0-9a-f]{3,8}|[a-z]{3,24}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/]+\)))$/i;
const SAFE_TEXT_ALIGN_REGEX = /^(?:left|center|right|justify|start|end)$/i;
const SAFE_FONT_WEIGHT_REGEX = /^(?:normal|bold|bolder|lighter|[1-9]00)$/i;
const SAFE_FONT_STYLE_REGEX = /^(?:normal|italic|oblique)$/i;
const SAFE_TEXT_DECORATION_REGEX =
  /^(?:none|underline|overline|line-through)(?:\s+(?:solid|double|dotted|dashed|wavy))?$/i;
const SAFE_ASPECT_RATIO_REGEX =
  /^\d{1,3}(?:\.\d+)?(?:\s*\/\s*\d{1,3}(?:\.\d+)?)?$/;
const SAFE_OPACITY_REGEX = /^(?:0|1|0?\.\d+|100%|\d{1,2}%)$/;
const SAFE_FONT_FAMILY_REGEX = /^[a-z0-9\s,'"-]+$/i;
const SAFE_IFRAME_ALLOW_TOKENS = new Set([
  "accelerometer",
  "autoplay",
  "clipboard-write",
  "encrypted-media",
  "fullscreen",
  "gyroscope",
  "picture-in-picture",
  "web-share",
]);

const IFRAME_SANDBOX_POLICY =
  "allow-scripts allow-same-origin allow-presentation allow-popups allow-forms";

const DOMPURIFY_ALLOWED_URI_REGEXP =
  /^(?:(?:https?|mailto|blob):|zotero:\/\/(?:open-pdf|select|note-image)\/|data:(?:image\/(?:png|jpeg|jpg|gif|webp)|(?:audio|video)\/[a-z0-9.+-]+);base64,|[^a-z]|[a-z+.-]+(?:[^a-z+.:-]|$))/i;

const SVG_FORBID_TAGS = [
  "script",
  "foreignObject",
  "iframe",
  "object",
  "embed",
  "style",
  "animate",
  "animateMotion",
  "animateTransform",
  "set",
  "use",
  "image",
  "a",
  "handler",
];

function hasControlChars(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

function stripUrlControlAndSpaceChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) {
      continue;
    }
    out += raw[i];
  }
  return out;
}

function isSafeRelativeUrl(raw: string): boolean {
  const compact = stripUrlControlAndSpaceChars(raw);
  if (!compact) {
    return true;
  }
  if (compact.startsWith("#")) {
    return true;
  }
  if (compact.startsWith("//")) {
    return false;
  }
  const delimiterIdx = compact.search(/[/?#]/);
  const prefix = delimiterIdx === -1 ? compact : compact.slice(0, delimiterIdx);
  return !prefix.includes(":");
}

function isValidHttpUrl(raw: string): boolean {
  if (hasControlChars(raw) || /[\s"'<>]/.test(raw)) {
    return false;
  }
  try {
    const parsed = new URL(raw);
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}

function isSafeHrefValue(rawHref: string): boolean {
  if (hasControlChars(rawHref)) {
    return false;
  }
  const trimmed = rawHref.trim();
  if (!trimmed) {
    return true;
  }
  if (isSafeZoteroDeepLink(trimmed)) {
    return true;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return isValidHttpUrl(trimmed);
  }
  if (/^mailto:/i.test(trimmed)) {
    return !/[<>"'\s]/.test(trimmed);
  }
  return isSafeRelativeUrl(trimmed);
}

function isSafeImgSrcValue(rawSrc: string): boolean {
  if (hasControlChars(rawSrc)) {
    return false;
  }
  const trimmed = rawSrc.trim();
  if (!trimmed) {
    return false;
  }
  if (extractZoteroNoteImageKey(trimmed) !== null) {
    return true;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return isValidHttpUrl(trimmed);
  }
  if (/^blob:/i.test(trimmed)) {
    return !/[<>"'\s]/.test(trimmed);
  }
  if (
    /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(
      trimmed,
    )
  ) {
    return true;
  }
  return isSafeRelativeUrl(trimmed);
}

function isSafeMediaSrcValue(rawSrc: string): boolean {
  if (hasControlChars(rawSrc)) {
    return false;
  }
  const trimmed = rawSrc.trim();
  if (!trimmed) {
    return false;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return isValidHttpUrl(trimmed);
  }
  if (/^blob:/i.test(trimmed)) {
    return !/[<>"'\s]/.test(trimmed);
  }
  if (
    /^data:(?:audio|video)\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i.test(trimmed)
  ) {
    return true;
  }
  return isSafeRelativeUrl(trimmed);
}

/**
 * Normalizes protocol-relative URLs (`//player.bilibili.com/...`) to `https://`
 * and validates that an iframe embed target uses `https://` or `http://` only.
 */
export function normalizeSafeIframeSrc(rawSrc: string): string | null {
  if (hasControlChars(rawSrc)) {
    return null;
  }
  const trimmed = rawSrc.trim();
  if (!trimmed) {
    return null;
  }
  const normalized = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
  if (!isValidHttpUrl(normalized)) {
    return null;
  }
  try {
    const parsed = new URL(normalized);
    if (
      (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
      !parsed.hostname
    ) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Strict inline CSS whitelist sanitizer: permits harmless presentation styles
 * commonly used in Markdown notes (`color`, `background-color`, `text-align`,
 * `width`, `height`, `border-left`, etc.) while blocking `url()`, `expression()`,
 * `position`, `z-index`, `javascript:`, and all unknown properties.
 */
export function sanitizeInlineStyle(rawStyle: string): string {
  if (
    !rawStyle ||
    hasControlChars(rawStyle) ||
    /[{}<>\\]|\/\*|\*\/|url\s*\(|expression\s*\(|javascript\s*:|vbscript\s*:|@import|-moz-binding|behavior\s*:/i.test(
      rawStyle,
    )
  ) {
    return "";
  }
  const kept: string[] = [];
  for (const decl of rawStyle.split(";")) {
    const colonIdx = decl.indexOf(":");
    if (colonIdx <= 0) {
      continue;
    }
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    const val = decl.slice(colonIdx + 1).trim();
    if (!val) {
      continue;
    }
    let valid: boolean;
    switch (prop) {
      case "color":
      case "background-color":
      case "background":
      case "border-color":
        valid = SAFE_COLOR_REGEX.test(val);
        break;
      case "text-align":
        valid = SAFE_TEXT_ALIGN_REGEX.test(val);
        break;
      case "font-size":
        valid = SAFE_LENGTH_REGEX.test(val);
        break;
      case "font-weight":
        valid = SAFE_FONT_WEIGHT_REGEX.test(val);
        break;
      case "font-style":
        valid = SAFE_FONT_STYLE_REGEX.test(val);
        break;
      case "text-decoration":
        valid = SAFE_TEXT_DECORATION_REGEX.test(val);
        break;
      case "width":
      case "max-width":
      case "min-width":
      case "height":
      case "max-height":
      case "min-height":
        valid = SAFE_LENGTH_REGEX.test(val);
        break;
      case "padding":
      case "padding-left":
      case "padding-right":
      case "padding-top":
      case "padding-bottom":
      case "margin":
      case "margin-left":
      case "margin-right":
      case "margin-top":
      case "margin-bottom":
      case "border-radius":
        valid = SAFE_SPACING_REGEX.test(val);
        break;
      case "border":
      case "border-left":
      case "border-right":
      case "border-top":
      case "border-bottom":
        valid = SAFE_BORDER_REGEX.test(val);
        break;
      case "aspect-ratio":
        valid = SAFE_ASPECT_RATIO_REGEX.test(val);
        break;
      case "opacity":
        valid = SAFE_OPACITY_REGEX.test(val);
        break;
      default:
        valid = false;
        break;
    }
    if (valid) {
      kept.push(`${prop}: ${val}`);
    }
  }
  return kept.join("; ");
}

function sanitizeIframeAllowAttr(rawAllow: string): string {
  return rawAllow
    .split(";")
    .map((part) => part.trim().toLowerCase().split(/\s+/)[0] ?? "")
    .filter((token) => SAFE_IFRAME_ALLOW_TOKENS.has(token))
    .join("; ");
}

let hooksConfigured = false;

function ensurePurifyConfigured(): void {
  if (hooksConfigured) {
    return;
  }
  hooksConfigured = true;

  DOMPurify.addHook("uponSanitizeElement", (node) => {
    if (node.nodeType !== 1) {
      return;
    }
    const el = node as Element;
    const tag = el.tagName.toLowerCase();

    if (tag === "input") {
      const type = el.getAttribute("type")?.toLowerCase();
      const cls = el.getAttribute("class") ?? "";
      if (
        type !== "checkbox" ||
        !cls.split(/\s+/).includes("prism-task-checkbox")
      ) {
        el.remove();
      }
      return;
    }

    // Only allow plugin-generated code-copy buttons; strip user-injected <button>
    if (tag === "button") {
      const cls = el.getAttribute("class") ?? "";
      if (!cls.split(/\s+/).includes("prism-code-copy")) {
        el.remove();
      }
      return;
    }

    // Never permit srcdoc or non-http(s) iframes
    if (tag === "iframe") {
      if (el.hasAttribute("srcdoc")) {
        el.remove();
        return;
      }
      const safeSrc = normalizeSafeIframeSrc(el.getAttribute("src") ?? "");
      if (!safeSrc) {
        el.remove();
      }
    }
  });

  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (node.nodeType !== 1) {
      return;
    }
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    const isSvg = el.namespaceURI === "http://www.w3.org/2000/svg";

    // Defense-in-depth: strip ALL inline event handler attributes (`on*`), `formaction`,
    // `srcdoc`, and any SVG `href`/`xlink:href` navigation vectors.
    for (const attr of Array.from(el.attributes)) {
      const lower = attr.name.toLowerCase();
      if (
        lower.startsWith("on") ||
        lower === "formaction" ||
        lower === "srcdoc" ||
        lower === "xlink:href" ||
        (isSvg && lower === "href")
      ) {
        el.removeAttribute(attr.name);
      }
    }

    if (el.hasAttribute("style")) {
      const cleanStyle = sanitizeInlineStyle(el.getAttribute("style") ?? "");
      if (cleanStyle) {
        el.setAttribute("style", cleanStyle);
      } else {
        el.removeAttribute("style");
      }
    }

    if (el.hasAttribute("cite")) {
      const citeVal = el.getAttribute("cite") ?? "";
      if (!isSafeHrefValue(citeVal)) {
        el.removeAttribute("cite");
      }
    }

    if (el.hasAttribute("width")) {
      const w = (el.getAttribute("width") ?? "").trim();
      if (!SAFE_DIMENSION_REGEX.test(w)) {
        el.removeAttribute("width");
      }
    }

    if (el.hasAttribute("height")) {
      const h = (el.getAttribute("height") ?? "").trim();
      if (!SAFE_DIMENSION_REGEX.test(h)) {
        el.removeAttribute("height");
      }
    }

    if (tag !== "img" && el.hasAttribute("data-attachment-key")) {
      el.removeAttribute("data-attachment-key");
    }

    if (tag === "a" && el.hasAttribute("href")) {
      const href = el.getAttribute("href") ?? "";
      const trimmedHref = href.trim();
      if (!isSafeHrefValue(href)) {
        el.removeAttribute("href");
      } else if (/^https?:\/\//i.test(trimmedHref)) {
        el.setAttribute("rel", "noopener noreferrer");
      }
    }

    if (tag === "img") {
      if (el.hasAttribute("src")) {
        const rawSrc = el.getAttribute("src") ?? "";
        const trimmedSrc = rawSrc.trim();
        const src = trimmedSrc.startsWith("//")
          ? `https:${trimmedSrc}`
          : trimmedSrc;
        if (hasControlChars(rawSrc) || !isSafeImgSrcValue(src)) {
          el.removeAttribute("src");
        } else {
          if (src !== rawSrc) {
            el.setAttribute("src", src);
          }
          const noteImageKey = extractZoteroNoteImageKey(src);
          if (noteImageKey) {
            // Emit Zotero's exact native embedded-image schema (`data-attachment-key`
            // without a custom `zotero://note-image/...` src) so Zotero Native Editor,
            // Web, iOS, and Sync track and display the child attachment cleanly.
            el.setAttribute("data-attachment-key", noteImageKey);
            el.removeAttribute("src");
          }
        }
      }
      if (el.hasAttribute("data-attachment-key")) {
        const key = (el.getAttribute("data-attachment-key") ?? "").trim();
        if (!/^[A-Za-z0-9]{4,32}$/.test(key)) {
          el.removeAttribute("data-attachment-key");
        }
      }
    }

    if (tag === "iframe") {
      el.removeAttribute("srcdoc");
      const safeSrc = normalizeSafeIframeSrc(el.getAttribute("src") ?? "");
      if (!safeSrc) {
        el.remove();
        return;
      }
      el.setAttribute("src", safeSrc);
      el.setAttribute("sandbox", IFRAME_SANDBOX_POLICY);
      el.setAttribute("loading", "lazy");
      el.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
      if (el.hasAttribute("allow")) {
        const cleanAllow = sanitizeIframeAllowAttr(
          el.getAttribute("allow") ?? "",
        );
        if (cleanAllow) {
          el.setAttribute("allow", cleanAllow);
        } else {
          el.removeAttribute("allow");
        }
      }
      // Clear any inner fallback markup inside iframe tags
      el.textContent = "";
      return;
    }

    if (tag === "video" || tag === "audio" || tag === "source") {
      if (el.hasAttribute("src")) {
        const rawSrc = el.getAttribute("src") ?? "";
        const trimmedSrc = rawSrc.trim();
        const src = trimmedSrc.startsWith("//")
          ? `https:${trimmedSrc}`
          : trimmedSrc;
        if (hasControlChars(rawSrc) || !isSafeMediaSrcValue(src)) {
          el.removeAttribute("src");
        } else if (src !== rawSrc) {
          el.setAttribute("src", src);
        }
      }
      if (tag === "video" || tag === "audio") {
        // Always enforce user controls and prevent unexpected autoplay on note open
        el.setAttribute("controls", "");
        el.removeAttribute("autoplay");
        if (tag === "video" && el.hasAttribute("poster")) {
          const poster = el.getAttribute("poster") ?? "";
          const trimmedPoster = poster.trim();
          const normalizedPoster = trimmedPoster.startsWith("//")
            ? `https:${trimmedPoster}`
            : trimmedPoster;
          if (hasControlChars(poster) || !isSafeImgSrcValue(normalizedPoster)) {
            el.removeAttribute("poster");
          } else if (normalizedPoster !== poster) {
            el.setAttribute("poster", normalizedPoster);
          }
        }
      }
      return;
    }

    if (tag === "font") {
      if (el.hasAttribute("color")) {
        const color = (el.getAttribute("color") ?? "").trim();
        if (!SAFE_COLOR_REGEX.test(color)) {
          el.removeAttribute("color");
        }
      }
      if (el.hasAttribute("face")) {
        const face = (el.getAttribute("face") ?? "").trim();
        if (!SAFE_FONT_FAMILY_REGEX.test(face)) {
          el.removeAttribute("face");
        }
      }
      if (el.hasAttribute("size")) {
        const size = (el.getAttribute("size") ?? "").trim();
        if (!/^[+-]?[1-7]$/.test(size)) {
          el.removeAttribute("size");
        }
      }
      return;
    }

    if (tag === "input") {
      el.setAttribute("type", "checkbox");
    }

    if (tag === "button") {
      el.setAttribute("type", "button");
    }
  });
}

export function sanitizeHtml(dirtyHtml: string): string {
  ensurePurifyConfigured();
  return DOMPurify.sanitize(dirtyHtml, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    ALLOWED_URI_REGEXP: DOMPURIFY_ALLOWED_URI_REGEXP,
    FORBID_TAGS: [
      "script",
      "style",
      "object",
      "embed",
      "form",
      "base",
      "meta",
      "link",
      "applet",
      "math",
      "svg",
    ],
    FORBID_ATTR: [
      "srcdoc",
      "autoplay",
      "formaction",
      "onerror",
      "onload",
      "onclick",
      "onmouseover",
      "onfocus",
      "onblur",
      "ontoggle",
      "onanimationstart",
    ],
  });
}

export function sanitizeDiagramSvg(svgMarkup: string): string {
  ensurePurifyConfigured();
  if (!svgMarkup.trimStart().startsWith("<svg")) {
    return sanitizeHtml(svgMarkup);
  }
  return DOMPurify.sanitize(svgMarkup, {
    USE_PROFILES: { svg: true },
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    FORBID_TAGS: SVG_FORBID_TAGS,
    FORBID_ATTR: [
      "href",
      "xlink:href",
      "onerror",
      "onload",
      "onclick",
      "onmouseover",
      "onbegin",
      "onend",
      "onrepeat",
    ],
  });
}

export function renderMarkdownToSafeHtml(markdown: string): string {
  const rawHtml = renderMarkdownRawHtml(markdown);
  return sanitizeHtml(rawHtml);
}
