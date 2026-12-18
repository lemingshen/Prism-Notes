/**
 * Pure, zero-dependency Mozilla Fluent (`.ftl`) parser & localized string
 * catalog shared between Zotero's privileged Chrome layer and sandboxed
 * `<iframe type="content">` UI surfaces (REQ-28 AC2, NFR-06, NFR-09).
 *
 * Message IDs follow the plugin-prefixed `mdnote-*` convention in source `.ftl`
 * files (and `prismnotes-mdnote-*` after `zotero-plugin-scaffold` builds the
 * XPI). The parser normalizes optional addon prefixes cleanly so both raw
 * source `.ftl` files (in Vitest) and built XPI `.ftl` files (in Zotero) map
 * to identical `mdnote-*` keys.
 */

import {
  SUPPORTED_LOCALES,
  normalizeLocalePreference,
  normalizeSupportedLocale,
  type LocalePreference,
  type SupportedLocale,
} from "./locales";

export {
  SUPPORTED_LOCALES,
  normalizeLocalePreference,
  normalizeSupportedLocale,
  type LocalePreference,
  type SupportedLocale,
};

export type I18nArgs = Record<string, string | number | null | undefined>;

export interface I18nBundle {
  locale: SupportedLocale;
  messages: Record<string, string>;
}

const DEFAULT_LOCALE: SupportedLocale = "en-US";
const BUILT_ADDON_PREFIX = "prismnotes-";

let activeLocale: SupportedLocale = DEFAULT_LOCALE;
let activeMessages: Record<string, string> = {};
const changeListeners = new Set<(locale: string) => void>();

/**
 * Parses a Mozilla Fluent (`.ftl`) document into a flat `id -> pattern` map.
 * Supports:
 * - Single-line messages: `mdnote-foo = Hello { $name }`
 * - Multi-line indented values
 * - Message attributes: `.label = ...`, `.title = ...` (stored as `id.attr`)
 * - Comments (`# ...`) and blank lines
 * - Optional stripping of a build-time prefix (e.g. `prismnotes-`)
 */
export function parseFluentFtl(
  ftlText: string,
  stripPrefix = BUILT_ADDON_PREFIX,
): Record<string, string> {
  const messages: Record<string, string> = {};
  const lines = ftlText.replace(/\r\n?/g, "\n").split("\n");

  let currentId: string | null = null;
  let currentKey: string | null = null;
  let valueLines: string[] = [];

  const flushCurrent = (): void => {
    if (!currentKey) {
      return;
    }
    const nonEmpty = valueLines.filter((l) => l.length > 0);
    let resolved: string;
    if (valueLines.length <= 1) {
      resolved = (valueLines[0] ?? "").trim();
    } else {
      // Trim shared leading indentation on continuation lines per Fluent spec
      let minIndent = Number.POSITIVE_INFINITY;
      for (let i = 1; i < valueLines.length; i += 1) {
        const line = valueLines[i];
        if (!line.trim()) {
          continue;
        }
        const indent = line.length - line.trimStart().length;
        if (indent < minIndent) {
          minIndent = indent;
        }
      }
      const dedented = valueLines.map((line, idx) => {
        if (idx === 0) {
          return line.trim();
        }
        if (!line.trim()) {
          return "";
        }
        return Number.isFinite(minIndent) ? line.slice(minIndent) : line.trim();
      });
      resolved = (nonEmpty.length > 0 ? dedented.join("\n") : "").trim();
    }
    if (resolved.length > 0) {
      messages[currentKey] = resolved;
    }
    currentKey = null;
    valueLines = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (!trimmed) {
      if (currentKey && valueLines.length > 0) {
        valueLines.push("");
      }
      continue;
    }

    if (trimmed.startsWith("#")) {
      flushCurrent();
      currentId = null;
      continue;
    }

    // Message attribute line: `    .label = Value`
    const attrMatch = /^\s+\.([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(rawLine);
    if (attrMatch && currentId) {
      flushCurrent();
      currentKey = `${currentId}.${attrMatch[1]}`;
      valueLines = attrMatch[2] ? [attrMatch[2]] : [];
      continue;
    }

    // Indented continuation line of current message or attribute
    if (/^\s+/.test(rawLine) && currentKey) {
      valueLines.push(rawLine);
      continue;
    }

    // Top-level message definition: `mdnote-key = Value`
    const msgMatch = /^([A-Za-z][A-Za-z0-9_-]*)\s*=\s*(.*)$/.exec(rawLine);
    if (msgMatch) {
      flushCurrent();
      let id = msgMatch[1];
      if (stripPrefix && id.startsWith(stripPrefix)) {
        id = id.slice(stripPrefix.length);
      }
      currentId = id;
      currentKey = id;
      valueLines = msgMatch[2] ? [msgMatch[2]] : [];
    }
  }

  flushCurrent();
  return messages;
}

/**
 * Interpolates Fluent placeables (`{ $var }`) inside a message pattern.
 */
export function formatFluentPattern(pattern: string, args?: I18nArgs): string {
  if (!args || !pattern.includes("{")) {
    return pattern;
  }
  return pattern.replace(
    /\{\s*\$([A-Za-z][A-Za-z0-9_-]*)\s*\}/g,
    (full, name: string) => {
      const val = args[name];
      if (val === undefined || val === null) {
        return full;
      }
      return String(val);
    },
  );
}

/**
 * Installs a resolved Fluent message bundle inside an iframe or runtime context
 * and notifies all mounted UI controllers so they can refresh localized text.
 */
export function setI18nBundle(
  locale: string,
  messages: Record<string, string>,
): void {
  activeLocale = normalizeSupportedLocale(locale);
  activeMessages = { ...messages };
  for (const listener of changeListeners) {
    try {
      listener(activeLocale);
    } catch {
      // Ignore individual subscriber refresh errors
    }
  }
}

export function resetI18nBundle(): void {
  activeLocale = DEFAULT_LOCALE;
  activeMessages = {};
}

export function getI18nLocale(): string {
  return activeLocale;
}

export function onI18nChange(listener: (locale: string) => void): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

/**
 * Translates a Fluent message ID (`mdnote-*`) with optional `{ $var }` args.
 * Falls back cleanly to `fallback` (or `id`) when running in isolated unit
 * tests before a bundle is injected.
 */
export function t(id: string, args?: I18nArgs, fallback?: string): string {
  const pattern = activeMessages[id] ?? fallback ?? id;
  return formatFluentPattern(pattern, args);
}

/**
 * Applies `data-i18n`, `data-i18n-title`, `data-i18n-placeholder`, and
 * `data-i18n-aria` attributes across a DOM subtree using the active Fluent
 * bundle, and updates `<html lang="...">`.
 */
function queryAllElements(
  root: Document | Element,
  selector: string,
): Element[] {
  const list = root.querySelectorAll(selector);
  const out: Element[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list.item(i);
    if (item) {
      out.push(item as Element);
    }
  }
  return out;
}

export function applyI18nToDom(root: Document | Element): void {
  const doc = "documentElement" in root ? root : root.ownerDocument;
  if (doc?.documentElement && "documentElement" in root) {
    doc.documentElement.setAttribute("lang", activeLocale);
  }

  for (const el of queryAllElements(root, "[data-i18n]")) {
    const key = el.getAttribute("data-i18n");
    if (key && activeMessages[key] !== undefined) {
      el.textContent = formatFluentPattern(activeMessages[key]);
    }
  }

  for (const el of queryAllElements(root, "[data-i18n-title]")) {
    const key = el.getAttribute("data-i18n-title");
    if (key && activeMessages[key] !== undefined) {
      el.setAttribute("title", formatFluentPattern(activeMessages[key]));
    }
  }

  for (const el of queryAllElements(root, "[data-i18n-placeholder]")) {
    const key = el.getAttribute("data-i18n-placeholder");
    if (key && activeMessages[key] !== undefined) {
      el.setAttribute("placeholder", formatFluentPattern(activeMessages[key]));
    }
  }

  for (const el of queryAllElements(root, "[data-i18n-aria]")) {
    const key = el.getAttribute("data-i18n-aria");
    if (key && activeMessages[key] !== undefined) {
      el.setAttribute("aria-label", formatFluentPattern(activeMessages[key]));
    }
  }
}

export function isI18nMessagesMap(
  value: unknown,
): value is Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  for (const entry of Object.values(value as Record<string, unknown>)) {
    if (typeof entry !== "string") {
      return false;
    }
  }
  return true;
}
