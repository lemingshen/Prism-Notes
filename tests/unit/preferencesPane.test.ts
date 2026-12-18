import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import pkg from "../../package.json";
import { createBuiltinTemplates } from "../../src/shared/builtinTemplates";
import {
  FACTORY_RESET_PREFERENCES,
  PRISM_PREFERENCE_PANE_HELP_URL,
  PRISM_PREFERENCE_PANE_SCRIPT_PATH,
  PRISM_PREFERENCE_PANE_STYLESHEET_PATH,
  PRISM_PREFERENCE_PANE_XHTML_PATH,
  attachIsolatedPreferencePaneLifecycle,
  buildPreferencePaneRegistrationOptions,
  filterTemplatesForPreferences,
  getPreferencePaneId,
  getPreferencePaneRootId,
  type PreferencePaneLifecycleEvent,
} from "../../src/shared/preferencesPane";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function readWorkspaceFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf-8");
}

function extractFtlKeys(ftlSource: string): Set<string> {
  const keys = new Set<string>();
  for (const line of ftlSource.split(/\r?\n/)) {
    const match = /^([a-z0-9-]+)\s*=/i.exec(line);
    if (match) {
      keys.add(match[1]);
    }
  }
  return keys;
}

describe("REQ-26: Dedicated Zotero Preferences Pane", () => {
  describe("AC1: Zotero.PreferencePanes.register() & Zotero 8-safe isolated scoping", () => {
    it("registers the pane via Zotero.PreferencePanes.register with isolated scripts, stylesheets, deterministic ID, and helpURL", () => {
      const prefsSrc = readWorkspaceFile("src/chrome/preferences.ts");
      expect(prefsSrc).toContain(
        "Zotero.PreferencePanes.register(paneOptions)",
      );
      expect(prefsSrc).toContain("buildPreferencePaneRegistrationOptions");
      expect(prefsSrc).toContain("Zotero.PreferencePanes.unregister");
      expect(prefsSrc).toContain("openPreferences");

      const opts = buildPreferencePaneRegistrationOptions({
        addonID: pkg.config.addonID,
        addonRef: pkg.config.addonRef,
        rootURI: "chrome://prismnotes-test/",
        label: pkg.config.addonName,
      });
      expect(opts).toEqual({
        id: `zotero-prefpane-${pkg.config.addonRef}`,
        pluginID: pkg.config.addonID,
        src: `chrome://prismnotes-test/${PRISM_PREFERENCE_PANE_XHTML_PATH}`,
        label: pkg.config.addonName,
        image: `chrome://${pkg.config.addonRef}/content/icons/favicon.png`,
        scripts: [
          `chrome://prismnotes-test/${PRISM_PREFERENCE_PANE_SCRIPT_PATH}`,
        ],
        stylesheets: [
          `chrome://prismnotes-test/${PRISM_PREFERENCE_PANE_STYLESHEET_PATH}`,
        ],
        helpURL: PRISM_PREFERENCE_PANE_HELP_URL,
      });

      expect(getPreferencePaneId(pkg.config.addonRef)).toBe(
        `zotero-prefpane-${pkg.config.addonRef}`,
      );
      expect(getPreferencePaneRootId(pkg.config.addonRef)).toBe(
        `zotero-prefpane-${pkg.config.addonRef}-root`,
      );
    });

    it("removes all inline event handlers and global Zotero references from preferences.xhtml", () => {
      const xhtml = readWorkspaceFile("addon/content/preferences.xhtml");
      expect(xhtml).not.toMatch(/\bon(?:load|unload|command|click|change)=/i);
      expect(xhtml).not.toContain("__addonInstance__");
      expect(xhtml).not.toContain("Zotero_Preferences");
      expect(xhtml).toContain(`id="zotero-prefpane-__addonRef__-root"`);
    });

    it("attaches capture-phase load/showing/unload lifecycle without polluting window or Zotero_Preferences", () => {
      const paneRootId = getPreferencePaneRootId(pkg.config.addonRef);
      const events: Array<{ type: PreferencePaneLifecycleEvent; id: string }> =
        [];

      const beforeWindowKeys = Object.keys(window);
      const detach = attachIsolatedPreferencePaneLifecycle({
        win: window,
        doc: document,
        paneRootId,
        onLifecycleEvent: (type, data) => {
          events.push({ type, id: data.root?.id ?? "" });
        },
      });

      // Zero global pollution on window
      expect(Object.keys(window)).toEqual(beforeWindowKeys);

      // Unrelated elements must be ignored
      const otherEl = document.createElement("div");
      otherEl.id = "some-other-pane";
      document.body.appendChild(otherEl);
      otherEl.dispatchEvent(new Event("load", { bubbles: false }));
      otherEl.dispatchEvent(new Event("showing", { bubbles: false }));
      expect(events).toHaveLength(0);

      // Simulate Zotero preferences.js inserting fragment and dispatching non-bubbling events
      const paneRoot = document.createElement("div");
      paneRoot.id = paneRootId;
      document.body.appendChild(paneRoot);

      paneRoot.dispatchEvent(new Event("load", { bubbles: false }));
      paneRoot.dispatchEvent(new Event("showing", { bubbles: false }));
      paneRoot.dispatchEvent(new Event("unload", { bubbles: false }));

      expect(events).toEqual([
        { type: "load", id: paneRootId },
        { type: "showing", id: paneRootId },
        { type: "unload", id: paneRootId },
      ]);

      // Zero leaks after unload: subsequent events must fire nothing
      paneRoot.dispatchEvent(new Event("load", { bubbles: false }));
      paneRoot.dispatchEvent(new Event("showing", { bubbles: false }));
      expect(events).toHaveLength(3);

      detach();
      paneRoot.remove();
      otherEl.remove();
    });

    it("executes the built IIFE preferences.js bundle inside a Zotero 8 Cu.Sandbox simulation with zero window pollution", () => {
      const builtScript = readWorkspaceFile(
        ".scaffold/build/addon/content/scripts/preferences.js",
      );
      const paneRootId = getPreferencePaneRootId(pkg.config.addonRef);
      const lifecycleCalls: string[] = [];
      let capturedDetach: (() => void) | undefined;

      const docListeners = new Map<
        string,
        Set<(ev: { target: { id: string } }) => void>
      >();
      const winListeners = new Map<string, Set<() => void>>();

      const mockDocument = {
        getElementById: () => null,
        addEventListener: (
          type: string,
          fn: (ev: { target: { id: string } }) => void,
          capture?: boolean,
        ) => {
          expect(capture).toBe(true);
          let set = docListeners.get(type);
          if (!set) {
            set = new Set();
            docListeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener: (
          type: string,
          fn: (ev: { target: { id: string } }) => void,
        ) => {
          docListeners.get(type)?.delete(fn);
        },
      };

      const mockZoteroPreferences = { existingKey: true };
      const mockWindow: Record<string, unknown> = {
        document: mockDocument,
        Zotero_Preferences: mockZoteroPreferences,
        Zotero: {
          [pkg.config.addonInstance]: {
            data: { alive: true },
            hooks: {
              onPrefsEvent: (
                type: string,
                data: { detachBootstrap?: () => void },
              ) => {
                lifecycleCalls.push(type);
                capturedDetach = data.detachBootstrap;
              },
            },
          },
        },
        addEventListener: (type: string, fn: () => void) => {
          let set = winListeners.get(type);
          if (!set) {
            set = new Set();
            winListeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener: (type: string, fn: () => void) => {
          winListeners.get(type)?.delete(fn);
        },
      };
      mockWindow.window = mockWindow;

      const beforeWinKeys = Object.keys(mockWindow).sort();
      const beforePrefsObjKeys = Object.keys(mockZoteroPreferences).sort();

      // Simulate Zotero 8's `new Cu.Sandbox(window, { sandboxPrototype: window })`
      const sandbox = Object.create(mockWindow) as Record<string, unknown>;
      vm.createContext(sandbox);
      vm.runInContext(builtScript, sandbox);

      // Strictly ZERO keys written to sandbox, window, or Zotero_Preferences
      expect(Object.getOwnPropertyNames(sandbox)).toEqual([]);
      expect(Object.keys(mockWindow).sort()).toEqual(beforeWinKeys);
      expect(Object.keys(mockZoteroPreferences).sort()).toEqual(
        beforePrefsObjKeys,
      );

      // Dispatching load -> showing -> hot-disable detachBootstrap leaves 0 listeners
      for (const fn of [...(docListeners.get("load") ?? [])]) {
        fn({ target: { id: paneRootId } });
      }
      for (const fn of [...(docListeners.get("showing") ?? [])]) {
        fn({ target: { id: paneRootId } });
      }
      expect(lifecycleCalls).toEqual(["load", "showing"]);
      expect(typeof capturedDetach).toBe("function");

      capturedDetach?.();
      expect(docListeners.get("load")?.size ?? 0).toBe(0);
      expect(docListeners.get("showing")?.size ?? 0).toBe(0);
      expect(docListeners.get("unload")?.size ?? 0).toBe(0);
      expect(winListeners.get("unload")?.size ?? 0).toBe(0);
    });
  });

  describe("AC2: Grouped controls, native searchability, integer-pref safety & bilingual locales", () => {
    it("organizes General, Templates, Annotations, and Appearance into native searchable .main-section blocks", () => {
      const xhtml = readWorkspaceFile("addon/content/preferences.xhtml");

      const requiredSections = [
        "zotero-prefpane-__addonRef__-section-general",
        "zotero-prefpane-__addonRef__-section-templates",
        "zotero-prefpane-__addonRef__-section-annotations",
        "zotero-prefpane-__addonRef__-section-appearance",
      ];
      for (const sectionId of requiredSections) {
        expect(xhtml).toContain(`id="${sectionId}"`);
      }

      // Every major section uses Zotero's native `.main-section` + `data-search-strings-raw`
      const mainSectionCount = (xhtml.match(/class="main-section/g) ?? [])
        .length;
      expect(mainSectionCount).toBeGreaterThanOrEqual(5); // 4 sections + footer
      expect(
        (xhtml.match(/data-search-strings-raw="/g) ?? []).length,
      ).toBeGreaterThanOrEqual(4);

      // Every required REQ-26 AC2 control ID is present
      const requiredControls = [
        // Quick section nav
        "sectionNav",
        // General
        "defaultViewMode",
        "openStandaloneOnDoubleClick",
        "autoCheckUpdates",
        "checkUpdatesNow",
        // Templates
        "defaultNewNoteTemplateId",
        "applyDefaultTemplateOnNewNote",
        "standaloneVariableFallback",
        "syncTemplatesViaZotero",
        "syncTemplatesNow",
        "openTemplateGallery",
        "newTemplate",
        "restoreAllBuiltins",
        "templateFilter",
        "templateList",
        // Annotations
        "preserveHighlightColor",
        "annotationTemplate",
        "annotationPresetBar",
        "annotationVarChips",
        "annotationColorSwatches",
        "annotationRenderedPreview",
        "annotationMarkdownPreview",
        "resetAnnotationTemplate",
        // Appearance
        "editorFontFamilyPreset",
        "editorFontFamilyCustom",
        "editorFontSize",
        "editorLineHeight",
        "editorMaxWidth",
        "typoSample",
        "resetTypography",
        "focusModeDefault",
        "typewriterModeDefault",
        // Footer
        "resetAllPrefs",
      ];
      for (const controlSuffix of requiredControls) {
        expect(xhtml).toContain(
          `id="zotero-prefpane-__addonRef__-${controlSuffix}"`,
        );
      }

      // Numeric inputs MUST NOT use Zotero's string-writing `preference=` attribute
      // (which throws NS_ERROR_UNEXPECTED against PREF_INT in prefs.js)
      expect(xhtml).not.toMatch(/preference="editorFontSize"/);
      expect(xhtml).not.toMatch(/preference="editorMaxWidth"/);
      expect(xhtml).not.toMatch(/preference="editorLineHeight"/);
    });

    it("provides complete bilingual (en-US & zh-CN) Fluent keys for every data-l10n-id in preferences.xhtml", () => {
      const xhtml = readWorkspaceFile("addon/content/preferences.xhtml");
      const enKeys = extractFtlKeys(
        readWorkspaceFile("addon/locale/en-US/preferences.ftl"),
      );
      const zhKeys = extractFtlKeys(
        readWorkspaceFile("addon/locale/zh-CN/preferences.ftl"),
      );

      const usedIds = new Set<string>();
      for (const match of xhtml.matchAll(/data-l10n-id="([^"]+)"/g)) {
        usedIds.add(match[1]);
      }
      expect(usedIds.size).toBeGreaterThan(30);

      for (const id of usedIds) {
        expect(enKeys.has(id), `Missing en-US Fluent key: ${id}`).toBe(true);
        expect(zhKeys.has(id), `Missing zh-CN Fluent key: ${id}`).toBe(true);
      }

      // Also verify Tools -> Prism Notes Settings… menu localization in both locales
      const enMainKeys = extractFtlKeys(
        readWorkspaceFile("addon/locale/en-US/mainWindow.ftl"),
      );
      const zhMainKeys = extractFtlKeys(
        readWorkspaceFile("addon/locale/zh-CN/mainWindow.ftl"),
      );
      expect(enMainKeys.has("menu-tools-settings")).toBe(true);
      expect(zhMainKeys.has("menu-tools-settings")).toBe(true);
    });

    it("keeps FACTORY_RESET_PREFERENCES aligned with addon/prefs.js defaults and wires live defaultViewMode sync", () => {
      const prefsJs = readWorkspaceFile("addon/prefs.js");
      expect(prefsJs).toContain(
        `pref("defaultViewMode", "${FACTORY_RESET_PREFERENCES.defaultViewMode}")`,
      );
      expect(prefsJs).toContain(
        `pref("openStandaloneOnDoubleClick", ${FACTORY_RESET_PREFERENCES.openStandaloneOnDoubleClick})`,
      );
      expect(prefsJs).toContain(
        `pref("editorFontSize", ${FACTORY_RESET_PREFERENCES.editorFontSize})`,
      );
      expect(prefsJs).toContain(
        `pref("editorMaxWidth", ${FACTORY_RESET_PREFERENCES.editorMaxWidth})`,
      );
      expect(prefsJs).toContain(
        `pref("editorLineHeight", "${FACTORY_RESET_PREFERENCES.editorLineHeight}")`,
      );
      expect(prefsJs).toContain(
        `pref("focusModeDefault", ${FACTORY_RESET_PREFERENCES.focusModeDefault})`,
      );
      expect(prefsJs).toContain(
        `pref("typewriterModeDefault", ${FACTORY_RESET_PREFERENCES.typewriterModeDefault})`,
      );

      // Live propagation of defaultViewMode from Preferences to open notes
      const bridgeSrc = readWorkspaceFile("src/chrome/noteBridgeOps.ts");
      const editorMainSrc = readWorkspaceFile("src/editor/main.ts");
      expect(bridgeSrc).toContain('"defaultViewMode"');
      expect(editorMainSrc).toContain(
        "if (!userChangedViewMode && nextSettings.defaultViewMode)",
      );

      // Tools menu shortcut opens Prism Notes preferences directly
      const menusSrc = readWorkspaceFile("src/chrome/templateMenus.ts");
      expect(menusSrc).toContain("openPrismPreferences()");
    });

    it("filters templates by name, category, or description while preserving true pool indices", () => {
      const builtins = createBuiltinTemplates();
      const all = filterTemplatesForPreferences(builtins, "");
      expect(all).toHaveLength(builtins.length);
      expect(all[0].idx).toBe(0);

      const paperMatches = filterTemplatesForPreferences(
        builtins,
        "paper reading",
      );
      expect(paperMatches.length).toBeGreaterThanOrEqual(1);
      expect(paperMatches[0].tpl.name.toLowerCase()).toContain("paper reading");
      expect(builtins[paperMatches[0].idx].id).toBe(paperMatches[0].tpl.id);

      const categoryMatches = filterTemplatesForPreferences(
        builtins,
        "Engineering",
      );
      expect(categoryMatches.length).toBeGreaterThanOrEqual(1);
      for (const entry of categoryMatches) {
        expect(builtins[entry.idx].id).toBe(entry.tpl.id);
      }

      const empty = filterTemplatesForPreferences(
        builtins,
        "zzzz-nonexistent-template",
      );
      expect(empty).toHaveLength(0);
    });

    it("wires load/showing/unload lifecycle hooks, Reset All Settings, and observer teardown cleanly", () => {
      const hooksSrc = readWorkspaceFile("src/hooks.ts");
      expect(hooksSrc).toContain('type === "load"');
      expect(hooksSrc).toContain('type === "showing"');
      expect(hooksSrc).toContain('type === "unload"');
      expect(hooksSrc).toContain("registerPrefsScripts");
      expect(hooksSrc).toContain("refreshPrefsScripts");
      expect(hooksSrc).toContain("teardownPrefsScripts");

      const prefsSrc = readWorkspaceFile("src/chrome/preferences.ts");
      expect(prefsSrc).toContain("handleResetAllPrefsClick");
      expect(prefsSrc).toContain("FACTORY_RESET_PREFERENCES");
      expect(prefsSrc).toContain("observeAppearanceSettingsChanges");
      expect(prefsSrc).toContain("unsubscribeAppearancePrefs()");
      expect(prefsSrc).toContain("detachBootstrap?.()");
    });
  });
});
