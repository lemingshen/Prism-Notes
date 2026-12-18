import { TEMPLATE_SYNC_NOTE_TAG } from "../shared/templateSyncCodec";
import {
  type SyncNoteRecord,
  type TemplateSyncController,
  type TemplateSyncRuntimeAdapter,
  type TemplateSyncState,
  type TemplateSyncStatus,
  type TemplateSyncStatusListener,
  createTemplateSyncController,
} from "../shared/templateSyncController";
import type { TemplatePool } from "../shared/types";
import { getPref, setPref } from "../utils/prefs";
import {
  applySyncedTemplatePool,
  getTemplatePool,
  onTemplatePoolChange,
  setTemplateSyncViaZotero,
} from "./templateStore";

export {
  createTemplateSyncController,
  type SyncNoteRecord,
  type TemplateSyncController,
  type TemplateSyncRuntimeAdapter,
  type TemplateSyncState,
  type TemplateSyncStatus,
  type TemplateSyncStatusListener,
};

function wrapZoteroNoteRecord(item: Zotero.Item): SyncNoteRecord {
  return {
    id: item.id,
    key: item.key,
    dateAdded: String(item.dateAdded ?? ""),
    getHtml: () => item.getNote?.() ?? "",
    saveHtml: async (html: string) => {
      item.setNote(html);
      if (!item.hasTag(TEMPLATE_SYNC_NOTE_TAG)) {
        item.addTag(TEMPLATE_SYNC_NOTE_TAG, 1);
      }
      await item.saveTx();
    },
    erase: async () => {
      await item.eraseTx();
    },
  };
}

function createZoteroTemplateSyncAdapter(): TemplateSyncRuntimeAdapter {
  return {
    isEnabled: () => Boolean(getPref("syncTemplatesViaZotero")),
    setEnabled: (enabled: boolean) => {
      if (Boolean(getPref("syncTemplatesViaZotero")) !== enabled) {
        setPref("syncTemplatesViaZotero", enabled);
      }
      setTemplateSyncViaZotero(enabled);
    },
    getLocalPool: () => getTemplatePool(),
    applyRemotePool: (pool: TemplatePool) => applySyncedTemplatePool(pool),
    onLocalPoolChange: (listener) => onTemplatePoolChange(listener),
    async findSyncNotes(): Promise<SyncNoteRecord[]> {
      if (typeof Zotero.Search !== "function") {
        return [];
      }
      const search = new Zotero.Search({
        libraryID: Zotero.Libraries.userLibraryID,
      });
      search.addCondition("itemType", "is", "note");
      search.addCondition("tag", "is", TEMPLATE_SYNC_NOTE_TAG);
      const ids = await search.search();
      if (!Array.isArray(ids) || ids.length === 0) {
        return [];
      }
      const items = await Zotero.Items.getAsync(ids);
      const records: SyncNoteRecord[] = [];
      for (const item of items) {
        if (
          item &&
          !item.deleted &&
          item.isNote() &&
          !item.parentID &&
          item.hasTag(TEMPLATE_SYNC_NOTE_TAG)
        ) {
          records.push(wrapZoteroNoteRecord(item));
        }
      }
      return records;
    },
    async createSyncNote(html: string): Promise<SyncNoteRecord> {
      const note = new Zotero.Item("note");
      note.libraryID = Zotero.Libraries.userLibraryID;
      note.setNote(html);
      note.addTag(TEMPLATE_SYNC_NOTE_TAG, 1);
      await note.saveTx();
      return wrapZoteroNoteRecord(note);
    },
    registerItemObserver(onNotify) {
      if (typeof Zotero.Notifier?.registerObserver !== "function") {
        return null;
      }
      const id = Zotero.Notifier.registerObserver(
        {
          notify(event, type, ids) {
            if (type !== "item") {
              return;
            }
            const numericIds = ids
              .map((raw) => Number(raw))
              .filter((n) => Number.isFinite(n) && n > 0);
            if (numericIds.length > 0) {
              onNotify(event, numericIds);
            }
          },
        },
        ["item"],
        "prismnotes-template-sync",
      );
      return () => {
        try {
          Zotero.Notifier.unregisterObserver(id);
        } catch {
          // Ignore teardown errors
        }
      };
    },
    isNoteSyncItem(id: number): boolean {
      try {
        const item = Zotero.Items.get(id);
        return Boolean(
          item &&
          !item.deleted &&
          item.isNote?.() &&
          !item.parentID &&
          item.hasTag?.(TEMPLATE_SYNC_NOTE_TAG),
        );
      } catch {
        return false;
      }
    },
    triggerNativeZoteroSync() {
      const syncRunner = (
        Zotero as unknown as {
          Sync?: {
            Runner?: {
              syncing?: boolean;
              sync?: (opts?: { background?: boolean }) => Promise<void> | void;
            };
          };
        }
      ).Sync?.Runner;
      if (
        syncRunner &&
        !syncRunner.syncing &&
        typeof syncRunner.sync === "function"
      ) {
        void syncRunner.sync({ background: true });
      }
    },
    log(message: string, err?: unknown) {
      if (err !== undefined) {
        ztoolkit.log(message, err);
      } else {
        ztoolkit.log(message);
      }
    },
  };
}

let singletonController: TemplateSyncController | null = null;
let prefObserverSymbol: symbol | null = null;

function ensureController(): TemplateSyncController {
  if (!singletonController) {
    singletonController = createTemplateSyncController(
      createZoteroTemplateSyncAdapter(),
    );
  }
  return singletonController;
}

export function startTemplateSyncService(): void {
  const controller = ensureController();
  controller.start();

  // React live if the user toggles `syncTemplatesViaZotero` in Preferences or about:config
  if (
    prefObserverSymbol === null &&
    typeof Zotero.Prefs?.registerObserver === "function"
  ) {
    try {
      prefObserverSymbol = Zotero.Prefs.registerObserver(
        `extensions.zotero.${addon.data.config.addonRef}.syncTemplatesViaZotero`,
        (value: unknown) => {
          const next = Boolean(value);
          if (next !== controller.getStatus().enabled) {
            void controller.setEnabled(next);
          }
        },
        true,
      ) as unknown as symbol;
    } catch (err) {
      ztoolkit.log("Failed to register template sync pref observer", err);
    }
  }
}

export function stopTemplateSyncService(): void {
  if (
    prefObserverSymbol !== null &&
    typeof Zotero.Prefs?.unregisterObserver === "function"
  ) {
    try {
      Zotero.Prefs.unregisterObserver(prefObserverSymbol);
    } catch {
      // Ignore teardown errors
    }
    prefObserverSymbol = null;
  }
  singletonController?.stop();
  singletonController = null;
}

export function getTemplateSyncStatus(): TemplateSyncStatus {
  return ensureController().getStatus();
}

export function onTemplateSyncStatusChange(
  listener: TemplateSyncStatusListener,
): () => void {
  return ensureController().onStatusChange(listener);
}

export function setTemplateSyncEnabled(
  enabled: boolean,
): Promise<TemplateSyncStatus> {
  return ensureController().setEnabled(enabled);
}

export function syncTemplatePoolNow(options?: {
  triggerZoteroSync?: boolean;
}): Promise<TemplateSyncStatus> {
  return ensureController().reconcileNow(options);
}
