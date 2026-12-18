import { formatFluentPattern } from "../shared/i18n";
import {
  LOCALE_METADATA,
  formatLocaleMenuLabel,
  type LocalePreference,
} from "../shared/locales";
import type { NoteTemplate } from "../shared/types";
import {
  getMainWindowI18nBundle,
  getPluginLocalePreference,
  onLocaleChange,
  setPluginLocalePreference,
} from "../utils/locale";
import {
  applyTemplateToActiveOrNewNote,
  createNoteFromTemplate,
  getActiveContextItemMetadata,
  getLatestHtmlForNoteItem,
} from "./EmbeddedNoteHost";
import { extractZoteroItemMetadata } from "./itemMetadata";
import {
  exportNoteItemFromContextMenu,
  readMarkdownExportOptions,
  saveMarkdownExportOptions,
} from "./noteExportService";
import { openPrismPreferences } from "./preferences";
import { openSaveTemplateDialogWindow } from "./saveTemplateDialog";
import { openStandaloneNoteWindow } from "./standaloneWindowManager";
import { openTemplateGalleryWindow } from "./templateGalleryWindow";
import { getTemplatePool, onTemplatePoolChange } from "./templateStore";
import { checkForPluginUpdatesNow } from "./updateService";

const registeredMenuIds: string[] = [];
let unsubscribePool: (() => void) | null = null;
let unsubscribeLocale: (() => void) | null = null;
let menusActive = false;
let menuGeneration = 0;

function menuLabelProps(
  ref: string,
  key: string,
  useOverrideLabels: boolean,
  messages: Record<string, string>,
  args?: Record<string, string>,
): { l10nID: string; l10nArgs?: object } {
  if (!useOverrideLabels) {
    return {
      l10nID: `${ref}-${key}`,
      ...(args ? { l10nArgs: JSON.stringify(args) as unknown as object } : {}),
    };
  }
  const pattern = messages[`${key}.label`] ?? messages[key];
  const resolved = pattern ? formatFluentPattern(pattern, args) : key;
  // Pass resolved override string via Zotero MenuManager's native l10nID/l10nArgs API
  return {
    l10nID: `${ref}-menu-template-entry`,
    l10nArgs: JSON.stringify({ name: resolved }) as unknown as object,
  };
}

type NoteTemplateMenuTarget =
  | "main/library/item"
  | "main/library/addNote"
  | "notesPane/addItemNote"
  | "notesPane/addStandaloneNote";

const SUBMENU_TARGETS: readonly {
  target: NoteTemplateMenuTarget;
  menuIdSuffix: string;
  standaloneOnly: boolean;
  preferReaderNotesPane: boolean;
}[] = [
  {
    target: "main/library/item",
    menuIdSuffix: "library-item",
    standaloneOnly: false,
    preferReaderNotesPane: false,
  },
  {
    target: "main/library/addNote",
    menuIdSuffix: "library-add-note",
    standaloneOnly: false,
    preferReaderNotesPane: false,
  },
  {
    target: "notesPane/addItemNote",
    menuIdSuffix: "notespane-item-note",
    standaloneOnly: false,
    preferReaderNotesPane: true,
  },
  {
    target: "notesPane/addStandaloneNote",
    menuIdSuffix: "notespane-standalone-note",
    standaloneOnly: true,
    preferReaderNotesPane: true,
  },
];

function openManagerFromMenu(
  parentItem?: Zotero.Item | null,
  standaloneOnly = false,
  preferReaderNotesPane = false,
): void {
  const mainWin = Zotero.getMainWindow?.() as Window | null | undefined;
  const contextItem = standaloneOnly
    ? null
    : parentItem
      ? extractZoteroItemMetadata(parentItem)
      : getActiveContextItemMetadata();
  openTemplateGalleryWindow({
    parentWindow: mainWin ?? null,
    mode: "insert",
    contextItem,
    onUseTemplate: async (tpl) => {
      if (parentItem || standaloneOnly || preferReaderNotesPane) {
        await createNoteFromTemplate(tpl, {
          parentItem: parentItem ?? null,
          standaloneOnly,
          preferReaderNotesPane,
        });
      } else {
        await applyTemplateToActiveOrNewNote(tpl);
      }
    },
  });
}

function extractContextItem(context: unknown): Zotero.Item | null {
  if (!context || typeof context !== "object") {
    return null;
  }
  const ctx = context as {
    items?: Zotero.Item[];
    item?: Zotero.Item | null;
    parentItem?: Zotero.Item | null;
  };
  return ctx.items?.[0] ?? ctx.item ?? ctx.parentItem ?? null;
}

function buildTemplateSubmenuItems(
  templates: NoteTemplate[],
  defaultTemplateId: string,
  ref: string,
  standaloneOnly: boolean,
  preferReaderNotesPane: boolean,
  useOverrideLabels: boolean,
  messages: Record<string, string>,
): _ZoteroTypes.MenuManager.MenuData[] {
  const items: _ZoteroTypes.MenuManager.MenuData[] = templates.map((tpl) => ({
    menuType: "menuitem",
    ...menuLabelProps(
      ref,
      tpl.id === defaultTemplateId
        ? "menu-template-entry-default"
        : "menu-template-entry",
      useOverrideLabels,
      messages,
      { name: tpl.name },
    ),
    onCommand: (_event, context) => {
      const parentItem = !standaloneOnly ? extractContextItem(context) : null;
      void createNoteFromTemplate(tpl, {
        parentItem,
        standaloneOnly,
        preferReaderNotesPane,
      });
    },
  }));

  items.push({ menuType: "separator" });
  items.push({
    menuType: "menuitem",
    ...menuLabelProps(
      ref,
      "menu-manage-templates",
      useOverrideLabels,
      messages,
    ),
    onCommand: (_event, context) => {
      const parentItem = !standaloneOnly ? extractContextItem(context) : null;
      openManagerFromMenu(parentItem, standaloneOnly, preferReaderNotesPane);
    },
  });

  return items;
}

function unregisterCurrentMenus(): void {
  const menuManager = Zotero.MenuManager;
  if (typeof menuManager?.unregisterMenu !== "function") {
    registeredMenuIds.length = 0;
    return;
  }
  while (registeredMenuIds.length > 0) {
    const id = registeredMenuIds.pop();
    if (!id) {
      continue;
    }
    try {
      menuManager.unregisterMenu(id);
    } catch (err) {
      ztoolkit.log(`Failed to unregister menu ${id}`, err);
    }
  }
}

function syncTemplateMenus(): void {
  const menuManager = Zotero.MenuManager;
  if (!menusActive || typeof menuManager?.registerMenu !== "function") {
    return;
  }

  unregisterCurrentMenus();

  const pluginID = addon.data.config.addonID;
  const ref = addon.data.config.addonRef;
  const pool = getTemplatePool();
  const templates = pool.templates;
  const defaultTemplateId = pool.defaultNewNoteTemplateId;
  const localePref = getPluginLocalePreference();
  const useOverrideLabels = localePref !== "auto";
  const mainWindowMessages = useOverrideLabels
    ? getMainWindowI18nBundle().messages
    : {};
  // Bump generation so Zotero's MenuManager allocates fresh `_key` classes on
  // every pool or locale mutation (preventing cached `<menuitem>` nodes from
  // retaining stale `data-l10n-args` or old locale labels).
  menuGeneration += 1;
  const genSuffix = `g${menuGeneration}`;

  for (const entry of SUBMENU_TARGETS) {
    const menuID = `${ref}-new-note-from-template-${entry.menuIdSuffix}-${genSuffix}`;
    const submenuItems = buildTemplateSubmenuItems(
      templates,
      defaultTemplateId,
      ref,
      entry.standaloneOnly,
      entry.preferReaderNotesPane,
      useOverrideLabels,
      mainWindowMessages,
    );
    try {
      const registered = menuManager.registerMenu({
        menuID,
        pluginID,
        target: entry.target,
        menus: [
          {
            menuType: "submenu",
            ...menuLabelProps(
              ref,
              "menu-new-from-template",
              useOverrideLabels,
              mainWindowMessages,
            ),
            onShowing: (_event, context) => {
              if (entry.target === "main/library/item") {
                const items = context.items ?? [];
                context.setVisible(items.length === 1);
              }
            },
            menus: submenuItems,
          },
        ],
      });
      if (registered) {
        registeredMenuIds.push(registered);
      }
    } catch (err) {
      ztoolkit.log(`Failed to register menu ${menuID}`, err);
    }
  }

  // REQ-14 AC1(b): Register "Open in Prism Notes Standalone Window" in Library item context menu for notes
  const openStandaloneMenuID = `${ref}-open-standalone-note-${genSuffix}`;
  try {
    const registered = menuManager.registerMenu({
      menuID: openStandaloneMenuID,
      pluginID,
      target: "main/library/item",
      menus: [
        {
          menuType: "menuitem",
          ...menuLabelProps(
            ref,
            "menu-open-standalone",
            useOverrideLabels,
            mainWindowMessages,
          ),
          onShowing: (_event, context) => {
            const items = context.items ?? [];
            context.setVisible(
              items.length === 1 && Boolean(items[0]?.isNote?.()),
            );
          },
          onCommand: (_event, context) => {
            const noteItem = extractContextItem(context);
            if (!noteItem || !noteItem.isNote?.()) {
              return;
            }
            const initialHtml = getLatestHtmlForNoteItem(noteItem);
            void openStandaloneNoteWindow(noteItem, { initialHtml });
          },
        },
      ],
    });
    if (registered) {
      registeredMenuIds.push(registered);
    }
  } catch (err) {
    ztoolkit.log(`Failed to register menu ${openStandaloneMenuID}`, err);
  }

  // REQ-12 AC1: Register "Save as Template…" in Library item context menu for notes
  const saveNoteMenuID = `${ref}-save-note-as-template-${genSuffix}`;
  try {
    const registered = menuManager.registerMenu({
      menuID: saveNoteMenuID,
      pluginID,
      target: "main/library/item",
      menus: [
        {
          menuType: "menuitem",
          ...menuLabelProps(
            ref,
            "menu-save-as-template",
            useOverrideLabels,
            mainWindowMessages,
          ),
          onShowing: (_event, context) => {
            const items = context.items ?? [];
            context.setVisible(
              items.length === 1 && Boolean(items[0]?.isNote?.()),
            );
          },
          onCommand: (_event, context) => {
            const noteItem = extractContextItem(context);
            if (!noteItem || !noteItem.isNote?.()) {
              return;
            }
            const rawHtml = getLatestHtmlForNoteItem(noteItem);
            const fallbackTitle = noteItem.getNoteTitle?.() ?? "";
            const mainWin = Zotero.getMainWindow?.() as
              Window | null | undefined;
            openSaveTemplateDialogWindow({
              parentWindow: mainWin ?? null,
              rawHtml,
              fallbackTitle,
            });
          },
        },
      ],
    });
    if (registered) {
      registeredMenuIds.push(registered);
    }
  } catch (err) {
    ztoolkit.log(`Failed to register menu ${saveNoteMenuID}`, err);
  }

  // REQ-27 AC1 & AC2: Register "Export Note -> Markdown (.md) / HTML / PDF" + options in Library item context menu for notes
  const exportNoteMenuID = `${ref}-export-note-submenu-${genSuffix}`;
  try {
    const registered = menuManager.registerMenu({
      menuID: exportNoteMenuID,
      pluginID,
      target: "main/library/item",
      menus: [
        {
          menuType: "submenu",
          ...menuLabelProps(
            ref,
            "menu-export-note",
            useOverrideLabels,
            mainWindowMessages,
          ),
          onShowing: (_event, context) => {
            const items = context.items ?? [];
            context.setVisible(
              items.length === 1 && Boolean(items[0]?.isNote?.()),
            );
          },
          menus: [
            {
              menuType: "menuitem",
              ...menuLabelProps(
                ref,
                "menu-export-markdown",
                useOverrideLabels,
                mainWindowMessages,
              ),
              onCommand: (_event, context) => {
                const noteItem = extractContextItem(context);
                if (!noteItem || !noteItem.isNote?.()) {
                  return;
                }
                const latestHtml = getLatestHtmlForNoteItem(noteItem);
                void exportNoteItemFromContextMenu(
                  noteItem,
                  "markdown",
                  latestHtml,
                );
              },
            },
            {
              menuType: "menuitem",
              ...menuLabelProps(
                ref,
                "menu-export-html",
                useOverrideLabels,
                mainWindowMessages,
              ),
              onCommand: (_event, context) => {
                const noteItem = extractContextItem(context);
                if (!noteItem || !noteItem.isNote?.()) {
                  return;
                }
                const latestHtml = getLatestHtmlForNoteItem(noteItem);
                void exportNoteItemFromContextMenu(
                  noteItem,
                  "html",
                  latestHtml,
                );
              },
            },
            {
              menuType: "menuitem",
              ...menuLabelProps(
                ref,
                "menu-export-pdf",
                useOverrideLabels,
                mainWindowMessages,
              ),
              onCommand: (_event, context) => {
                const noteItem = extractContextItem(context);
                if (!noteItem || !noteItem.isNote?.()) {
                  return;
                }
                const latestHtml = getLatestHtmlForNoteItem(noteItem);
                void exportNoteItemFromContextMenu(noteItem, "pdf", latestHtml);
              },
            },
            { menuType: "separator" },
            {
              menuType: "menuitem",
              ...menuLabelProps(
                ref,
                "menu-export-opt-yaml",
                useOverrideLabels,
                mainWindowMessages,
              ),
              onShowing: (_event, context) => {
                const opts = readMarkdownExportOptions();
                context.menuElem?.setAttribute("type", "checkbox");
                context.menuElem?.setAttribute(
                  "checked",
                  opts.includeYamlFrontmatter ? "true" : "false",
                );
              },
              onCommand: () => {
                const current = readMarkdownExportOptions();
                saveMarkdownExportOptions({
                  includeYamlFrontmatter: !current.includeYamlFrontmatter,
                });
              },
            },
            {
              menuType: "menuitem",
              ...menuLabelProps(
                ref,
                "menu-export-opt-zotero-links",
                useOverrideLabels,
                mainWindowMessages,
              ),
              onShowing: (_event, context) => {
                const opts = readMarkdownExportOptions();
                context.menuElem?.setAttribute("type", "checkbox");
                context.menuElem?.setAttribute(
                  "checked",
                  opts.keepZoteroDeepLinks ? "true" : "false",
                );
              },
              onCommand: () => {
                const current = readMarkdownExportOptions();
                saveMarkdownExportOptions({
                  keepZoteroDeepLinks: !current.keepZoteroDeepLinks,
                });
              },
            },
          ],
        },
      ],
    });
    if (registered) {
      registeredMenuIds.push(registered);
    }
  } catch (err) {
    ztoolkit.log(`Failed to register menu ${exportNoteMenuID}`, err);
  }

  // Also add a top-level Tools menu shortcut to open the Template Manager
  const toolsMenuID = `${ref}-tools-template-manager-${genSuffix}`;
  try {
    const registered = menuManager.registerMenu({
      menuID: toolsMenuID,
      pluginID,
      target: "main/menubar/tools",
      menus: [
        {
          menuType: "menuitem",
          ...menuLabelProps(
            ref,
            "menu-tools-template-manager",
            useOverrideLabels,
            mainWindowMessages,
          ),
          onCommand: () => {
            openManagerFromMenu(null, false);
          },
        },
      ],
    });
    if (registered) {
      registeredMenuIds.push(registered);
    }
  } catch (err) {
    ztoolkit.log(`Failed to register menu ${toolsMenuID}`, err);
  }

  // Add top-level Tools menu shortcut to Prism Notes Settings (REQ-26)
  const toolsSettingsMenuID = `${ref}-tools-settings-${genSuffix}`;
  try {
    const registered = menuManager.registerMenu({
      menuID: toolsSettingsMenuID,
      pluginID,
      target: "main/menubar/tools",
      menus: [
        {
          menuType: "menuitem",
          ...menuLabelProps(
            ref,
            "menu-tools-settings",
            useOverrideLabels,
            mainWindowMessages,
          ),
          onCommand: () => {
            openPrismPreferences();
          },
        },
      ],
    });
    if (registered) {
      registeredMenuIds.push(registered);
    }
  } catch (err) {
    ztoolkit.log(`Failed to register menu ${toolsSettingsMenuID}`, err);
  }

  // Add top-level Tools menu quick-switcher for all 6 languages with flags
  const toolsLanguageMenuID = `${ref}-tools-language-${genSuffix}`;
  try {
    const languageSubmenuItems: _ZoteroTypes.MenuManager.MenuData[] = [
      {
        menuType: "menuitem",
        ...menuLabelProps(
          ref,
          "menu-tools-language-auto",
          useOverrideLabels,
          mainWindowMessages,
        ),
        onShowing: (_event, context) => {
          context.menuElem?.setAttribute("type", "radio");
          context.menuElem?.setAttribute("name", `${ref}-lang-radio`);
          context.menuElem?.setAttribute(
            "checked",
            getPluginLocalePreference() === "auto" ? "true" : "false",
          );
        },
        onCommand: () => {
          setPluginLocalePreference("auto");
        },
      },
      { menuType: "separator" },
      ...LOCALE_METADATA.map((entry): _ZoteroTypes.MenuManager.MenuData => ({
        menuType: "menuitem",
        l10nID: `${ref}-menu-template-entry`,
        l10nArgs: JSON.stringify({
          name: formatLocaleMenuLabel(entry.code),
        }) as unknown as object,
        onShowing: (_event, context) => {
          context.menuElem?.setAttribute("type", "radio");
          context.menuElem?.setAttribute("name", `${ref}-lang-radio`);
          context.menuElem?.setAttribute(
            "checked",
            getPluginLocalePreference() === (entry.code as LocalePreference)
              ? "true"
              : "false",
          );
        },
        onCommand: () => {
          setPluginLocalePreference(entry.code);
        },
      })),
    ];
    const registered = menuManager.registerMenu({
      menuID: toolsLanguageMenuID,
      pluginID,
      target: "main/menubar/tools",
      menus: [
        {
          menuType: "submenu",
          ...menuLabelProps(
            ref,
            "menu-tools-language",
            useOverrideLabels,
            mainWindowMessages,
          ),
          menus: languageSubmenuItems,
        },
      ],
    });
    if (registered) {
      registeredMenuIds.push(registered);
    }
  } catch (err) {
    ztoolkit.log(`Failed to register menu ${toolsLanguageMenuID}`, err);
  }

  // Also add a top-level Tools menu shortcut to check for Prism Notes updates
  const toolsUpdateMenuID = `${ref}-tools-check-updates-${genSuffix}`;
  try {
    const registered = menuManager.registerMenu({
      menuID: toolsUpdateMenuID,
      pluginID,
      target: "main/menubar/tools",
      menus: [
        {
          menuType: "menuitem",
          ...menuLabelProps(
            ref,
            "menu-tools-check-updates",
            useOverrideLabels,
            mainWindowMessages,
          ),
          onCommand: () => {
            void checkForPluginUpdatesNow("manual");
          },
        },
      ],
    });
    if (registered) {
      registeredMenuIds.push(registered);
    }
  } catch (err) {
    ztoolkit.log(`Failed to register menu ${toolsUpdateMenuID}`, err);
  }
}

/**
 * Registers live-updating "New Note from Template" menus across Zotero's
 * library item context menu, toolbar Add Note menu, PDF reader Notes pane,
 * and Tools menu, automatically rebuilding whenever the template pool or
 * plugin language changes without requiring a Zotero restart (REQ-09 AC4).
 */
export function registerTemplateMenus(): void {
  unregisterTemplateMenus();
  menusActive = true;
  syncTemplateMenus();
  unsubscribePool = onTemplatePoolChange(() => {
    syncTemplateMenus();
  });
  unsubscribeLocale = onLocaleChange(() => {
    syncTemplateMenus();
  });
}

export function unregisterTemplateMenus(): void {
  menusActive = false;
  if (unsubscribePool) {
    unsubscribePool();
    unsubscribePool = null;
  }
  if (unsubscribeLocale) {
    unsubscribeLocale();
    unsubscribeLocale = null;
  }
  unregisterCurrentMenus();
}
