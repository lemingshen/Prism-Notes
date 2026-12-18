import type { NoteTemplate } from "../shared/types";
import {
  applyTemplateToActiveOrNewNote,
  createNoteFromTemplate,
  getActiveContextItemMetadata,
  getLatestHtmlForNoteItem,
} from "./EmbeddedNoteHost";
import { extractZoteroItemMetadata } from "./itemMetadata";
import { openSaveTemplateDialogWindow } from "./saveTemplateDialog";
import { openStandaloneNoteWindow } from "./standaloneWindowManager";
import { openTemplateGalleryWindow } from "./templateGalleryWindow";
import { getTemplatePool, onTemplatePoolChange } from "./templateStore";
import { checkForPluginUpdatesNow } from "./updateService";

const registeredMenuIds: string[] = [];
let unsubscribePool: (() => void) | null = null;
let menusActive = false;
let menuGeneration = 0;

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
): _ZoteroTypes.MenuManager.MenuData[] {
  const items: _ZoteroTypes.MenuManager.MenuData[] = templates.map((tpl) => ({
    menuType: "menuitem",
    l10nID:
      tpl.id === defaultTemplateId
        ? `${ref}-menu-template-entry-default`
        : `${ref}-menu-template-entry`,
    // Zotero 8 MenuManager expects `l10nArgs` as a JSON string (object form logs a deprecation warning).
    l10nArgs: JSON.stringify({ name: tpl.name }) as unknown as object,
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
    l10nID: `${ref}-menu-manage-templates`,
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
  // Bump generation so Zotero's MenuManager allocates fresh `_key` classes on
  // every pool mutation (preventing cached `<menuitem>` nodes from retaining
  // stale `data-l10n-args` labels after template renames or reorders).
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
    );
    try {
      const registered = menuManager.registerMenu({
        menuID,
        pluginID,
        target: entry.target,
        menus: [
          {
            menuType: "submenu",
            l10nID: `${ref}-menu-new-from-template`,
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
  const openStandaloneMenuID = `${ref}-open-standalone-note`;
  try {
    const registered = menuManager.registerMenu({
      menuID: openStandaloneMenuID,
      pluginID,
      target: "main/library/item",
      menus: [
        {
          menuType: "menuitem",
          l10nID: `${ref}-menu-open-standalone`,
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
  const saveNoteMenuID = `${ref}-save-note-as-template`;
  try {
    const registered = menuManager.registerMenu({
      menuID: saveNoteMenuID,
      pluginID,
      target: "main/library/item",
      menus: [
        {
          menuType: "menuitem",
          l10nID: `${ref}-menu-save-as-template`,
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

  // Also add a top-level Tools menu shortcut to open the Template Manager
  const toolsMenuID = `${ref}-tools-template-manager`;
  try {
    const registered = menuManager.registerMenu({
      menuID: toolsMenuID,
      pluginID,
      target: "main/menubar/tools",
      menus: [
        {
          menuType: "menuitem",
          l10nID: `${ref}-menu-tools-template-manager`,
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

  // Also add a top-level Tools menu shortcut to check for Prism Notes updates
  const toolsUpdateMenuID = `${ref}-tools-check-updates`;
  try {
    const registered = menuManager.registerMenu({
      menuID: toolsUpdateMenuID,
      pluginID,
      target: "main/menubar/tools",
      menus: [
        {
          menuType: "menuitem",
          l10nID: `${ref}-menu-tools-check-updates`,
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
 * and Tools menu, automatically rebuilding whenever the template pool changes
 * without requiring a Zotero restart (REQ-09 AC4).
 */
export function registerTemplateMenus(): void {
  unregisterTemplateMenus();
  menusActive = true;
  syncTemplateMenus();
  unsubscribePool = onTemplatePoolChange(() => {
    syncTemplateMenus();
  });
}

export function unregisterTemplateMenus(): void {
  menusActive = false;
  if (unsubscribePool) {
    unsubscribePool();
    unsubscribePool = null;
  }
  unregisterCurrentMenus();
}
