import type { LocalePreference } from "./locales";
import { DEFAULT_ANNOTATION_TEMPLATE } from "./pdfAnnotations";
import { DEFAULT_TYPOGRAPHY } from "./typography";
import type { EditorViewMode, NoteTemplate } from "./types";

export const PRISM_PREFERENCE_PANE_SCRIPT_PATH =
  "content/scripts/preferences.js";
export const PRISM_PREFERENCE_PANE_STYLESHEET_PATH = "content/preferences.css";
export const PRISM_PREFERENCE_PANE_XHTML_PATH = "content/preferences.xhtml";
export const PRISM_PREFERENCE_PANE_HELP_URL =
  "https://github.com/lemingshen/Prism-Notes";

export function getPreferencePaneId(addonRef: string): string {
  return `zotero-prefpane-${addonRef}`;
}

export function getPreferencePaneRootId(addonRef: string): string {
  return `zotero-prefpane-${addonRef}-root`;
}

export interface PreferencePaneRegistrationOptions {
  id: string;
  pluginID: string;
  src: string;
  label: string;
  image: string;
  scripts: string[];
  stylesheets: string[];
  helpURL: string;
}

export function buildPreferencePaneRegistrationOptions(params: {
  addonID: string;
  addonRef: string;
  rootURI: string;
  label: string;
}): PreferencePaneRegistrationOptions {
  const { addonID, addonRef, rootURI, label } = params;
  return {
    id: getPreferencePaneId(addonRef),
    pluginID: addonID,
    src: `${rootURI}${PRISM_PREFERENCE_PANE_XHTML_PATH}`,
    label,
    image: `chrome://${addonRef}/content/icons/favicon.png`,
    scripts: [`${rootURI}${PRISM_PREFERENCE_PANE_SCRIPT_PATH}`],
    stylesheets: [`${rootURI}${PRISM_PREFERENCE_PANE_STYLESHEET_PATH}`],
    helpURL: PRISM_PREFERENCE_PANE_HELP_URL,
  };
}

export interface FilteredTemplateEntry {
  tpl: NoteTemplate;
  idx: number;
}

/**
 * Filters templates by name, category, or description while preserving each
 * template's original pool index so Move Up / Move Down remain exact.
 */
export function filterTemplatesForPreferences(
  templates: readonly NoteTemplate[],
  rawQuery: string,
): FilteredTemplateEntry[] {
  const query = rawQuery.trim().toLowerCase();
  const matched: FilteredTemplateEntry[] = [];
  for (let idx = 0; idx < templates.length; idx += 1) {
    const tpl = templates[idx];
    if (
      !query ||
      tpl.name.toLowerCase().includes(query) ||
      (tpl.category ?? "").toLowerCase().includes(query) ||
      (tpl.description ?? "").toLowerCase().includes(query)
    ) {
      matched.push({ tpl, idx });
    }
  }
  return matched;
}

export type PreferencePaneLifecycleEvent = "load" | "showing" | "unload";

export interface PreferencePaneEventData {
  window?: Window;
  root?: Element | null;
  detachBootstrap?: () => void;
}

export interface ResettablePluginPreferences {
  pluginLocale: LocalePreference;
  defaultViewMode: EditorViewMode;
  openStandaloneOnDoubleClick: boolean;
  autoCheckUpdates: boolean;
  applyDefaultTemplateOnNewNote: boolean;
  standaloneVariableFallback: string;
  preserveHighlightColor: boolean;
  annotationTemplate: string;
  editorFontFamily: string;
  editorFontSize: number;
  editorLineHeight: string;
  editorMaxWidth: number;
  focusModeDefault: boolean;
  typewriterModeDefault: boolean;
}

export const FACTORY_RESET_PREFERENCES: Readonly<ResettablePluginPreferences> =
  Object.freeze({
    pluginLocale: "auto",
    defaultViewMode: "live",
    openStandaloneOnDoubleClick: false,
    autoCheckUpdates: true,
    applyDefaultTemplateOnNewNote: false,
    standaloneVariableFallback: "",
    preserveHighlightColor: true,
    annotationTemplate: DEFAULT_ANNOTATION_TEMPLATE,
    editorFontFamily: DEFAULT_TYPOGRAPHY.editorFontFamily,
    editorFontSize: DEFAULT_TYPOGRAPHY.editorFontSize,
    editorLineHeight: String(DEFAULT_TYPOGRAPHY.editorLineHeight),
    editorMaxWidth: DEFAULT_TYPOGRAPHY.editorMaxWidth,
    focusModeDefault: false,
    typewriterModeDefault: false,
  });

export interface IsolatedPaneBootstrapOptions {
  win: Window;
  doc: Document;
  paneRootId: string;
  onLifecycleEvent: (
    type: PreferencePaneLifecycleEvent,
    data: Required<PreferencePaneEventData>,
  ) => void;
}

/**
 * Attaches Zotero 7 & Zotero 8 isolated preference-pane lifecycle listeners
 * strictly inside a closure (no globals written to `window` or `Zotero_Preferences`
 * and no inline `onload=` attributes needed).
 *
 * Uses capture-phase listeners on `document` because Zotero's `preferences.js`
 * dispatches non-bubbling `load`, `showing`, and `unload` events directly on
 * each direct child of `pane.container`.
 */
export function attachIsolatedPreferencePaneLifecycle(
  options: IsolatedPaneBootstrapOptions,
): () => void {
  const { win, doc, paneRootId, onLifecycleEvent } = options;
  let detached = false;
  let loadedRoot: Element | null = null;

  const detach = (): void => {
    if (detached) {
      return;
    }
    detached = true;
    doc.removeEventListener("load", handleCaptureLoad, true);
    doc.removeEventListener("showing", handleCaptureShowing, true);
    doc.removeEventListener("unload", handleCaptureUnload, true);
    win.removeEventListener("unload", handleWindowUnload);
  };

  const isTargetPaneRoot = (target: EventTarget | null): Element | null => {
    if (!target || typeof target !== "object") {
      return null;
    }
    const el = target as Element;
    if (el.id === paneRootId) {
      return el;
    }
    return null;
  };

  const dispatchLoadFor = (root: Element): void => {
    if (detached) {
      return;
    }
    loadedRoot = root;
    onLifecycleEvent("load", {
      window: win,
      root,
      detachBootstrap: detach,
    });
  };

  const handleCaptureLoad = (event: Event): void => {
    const root = isTargetPaneRoot(event.target);
    if (!root) {
      return;
    }
    dispatchLoadFor(root);
  };

  const handleCaptureShowing = (event: Event): void => {
    const root = isTargetPaneRoot(event.target);
    if (!root || detached) {
      return;
    }
    if (!loadedRoot) {
      dispatchLoadFor(root);
      return;
    }
    onLifecycleEvent("showing", {
      window: win,
      root,
      detachBootstrap: detach,
    });
  };

  const handleCaptureUnload = (event: Event): void => {
    const root = isTargetPaneRoot(event.target);
    if (!root || detached) {
      return;
    }
    detach();
    onLifecycleEvent("unload", {
      window: win,
      root,
      detachBootstrap: detach,
    });
  };

  const handleWindowUnload = (): void => {
    if (detached) {
      return;
    }
    const root = loadedRoot ?? doc.getElementById(paneRootId);
    detach();
    onLifecycleEvent("unload", {
      window: win,
      root,
      detachBootstrap: detach,
    });
  };

  doc.addEventListener("load", handleCaptureLoad, true);
  doc.addEventListener("showing", handleCaptureShowing, true);
  doc.addEventListener("unload", handleCaptureUnload, true);
  win.addEventListener("unload", handleWindowUnload, { once: true });

  // Fallback if the pane root was already inserted before the script ran
  const existingRoot = doc.getElementById(paneRootId);
  if (existingRoot) {
    dispatchLoadFor(existingRoot);
  }

  return detach;
}
