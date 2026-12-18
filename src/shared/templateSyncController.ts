import type { TemplatePoolChangeListener } from "./templatePool";
import {
  computeTemplatePoolSyncHash,
  decodeTemplatePoolSyncNoteHtml,
  encodeTemplatePoolSyncNoteHtml,
  mergeSyncedTemplatePools,
} from "./templateSyncCodec";
import type { TemplatePool } from "./types";

export type TemplateSyncState =
  "disabled" | "idle" | "syncing" | "synced" | "error";

export interface TemplateSyncStatus {
  enabled: boolean;
  state: TemplateSyncState;
  templateCount: number;
  lastSyncedAt: string | null;
  syncNoteKey: string | null;
  errorMessage: string | null;
}

export type TemplateSyncStatusListener = (status: TemplateSyncStatus) => void;

export interface SyncNoteRecord {
  id: number;
  key: string;
  dateAdded: string;
  getHtml(): string;
  saveHtml(html: string): Promise<void>;
  erase(): Promise<void>;
}

export interface TemplateSyncRuntimeAdapter {
  isEnabled(): boolean;
  setEnabled(enabled: boolean): void;
  getLocalPool(): TemplatePool;
  applyRemotePool(pool: TemplatePool): TemplatePool;
  onLocalPoolChange(listener: TemplatePoolChangeListener): () => void;
  findSyncNotes(): Promise<SyncNoteRecord[]>;
  createSyncNote(html: string): Promise<SyncNoteRecord>;
  registerItemObserver(
    onNotify: (event: string, ids: number[]) => void,
  ): (() => void) | null;
  isNoteSyncItem(id: number): boolean;
  triggerNativeZoteroSync?(): void;
  log?(message: string, err?: unknown): void;
}

export interface TemplateSyncController {
  start(): void;
  stop(): void;
  getStatus(): TemplateSyncStatus;
  onStatusChange(listener: TemplateSyncStatusListener): () => void;
  setEnabled(enabled: boolean): Promise<TemplateSyncStatus>;
  reconcileNow(options?: {
    triggerZoteroSync?: boolean;
  }): Promise<TemplateSyncStatus>;
}

const LOCAL_PUSH_DEBOUNCE_MS = 750;
const REMOTE_PULL_DEBOUNCE_MS = 250;

/**
 * Dependency-injected controller coordinating bidirectional Template Pool sync
 * via a dedicated tagged Zotero Note item (`_prism-notes-template-pool-sync`).
 * Uses Zotero's free native Data Sync so templates replicate identically on
 * Zotero File Storage AND WebDAV setups (REQ-13).
 */
export function createTemplateSyncController(
  adapter: TemplateSyncRuntimeAdapter,
): TemplateSyncController {
  let started = false;
  let unsubPool: (() => void) | null = null;
  let unsubNotifier: (() => void) | null = null;
  let pushTimer: ReturnType<typeof setTimeout> | null = null;
  let pullTimer: ReturnType<typeof setTimeout> | null = null;
  let activeReconcile: Promise<TemplateSyncStatus> | null = null;
  let knownSyncNoteId: number | null = null;
  let lastSyncedHash: string | null = null;
  const inFlightWriteIds = new Set<number>();
  const statusListeners = new Set<TemplateSyncStatusListener>();

  let status: TemplateSyncStatus = {
    enabled: adapter.isEnabled(),
    state: adapter.isEnabled() ? "idle" : "disabled",
    templateCount: adapter.getLocalPool().templates.length,
    lastSyncedAt: null,
    syncNoteKey: null,
    errorMessage: null,
  };

  const emitStatus = (
    patch: Partial<TemplateSyncStatus>,
  ): TemplateSyncStatus => {
    status = {
      ...status,
      ...patch,
    };
    const snapshot = { ...status };
    for (const listener of statusListeners) {
      try {
        listener(snapshot);
      } catch (err) {
        adapter.log?.("Template sync status listener threw", err);
      }
    }
    return snapshot;
  };

  const clearTimers = (): void => {
    if (pushTimer !== null) {
      clearTimeout(pushTimer);
      pushTimer = null;
    }
    if (pullTimer !== null) {
      clearTimeout(pullTimer);
      pullTimer = null;
    }
  };

  const runReconcile = async (options?: {
    triggerZoteroSync?: boolean;
  }): Promise<TemplateSyncStatus> => {
    const enabled = adapter.isEnabled();
    const localPool = adapter.getLocalPool();

    if (!enabled) {
      return emitStatus({
        enabled: false,
        state: "disabled",
        templateCount: localPool.templates.length,
        errorMessage: null,
      });
    }

    emitStatus({
      enabled: true,
      state: "syncing",
      templateCount: localPool.templates.length,
      errorMessage: null,
    });

    try {
      const notes = await adapter.findSyncNotes();
      notes.sort((a, b) => {
        if (a.dateAdded !== b.dateAdded) {
          return a.dateAdded.localeCompare(b.dateAdded);
        }
        return a.key.localeCompare(b.key);
      });

      let canonicalNote: SyncNoteRecord;
      let mergedPool: TemplatePool = localPool;
      let canonicalHash: string | null = null;

      if (notes.length === 0) {
        const encoded = encodeTemplatePoolSyncNoteHtml(localPool);
        canonicalNote = await adapter.createSyncNote(encoded.html);
        knownSyncNoteId = canonicalNote.id;
        lastSyncedHash = encoded.payloadHash;
      } else {
        canonicalNote = notes[0];
        knownSyncNoteId = canonicalNote.id;

        for (let idx = 0; idx < notes.length; idx += 1) {
          const decoded = decodeTemplatePoolSyncNoteHtml(notes[idx].getHtml());
          if (!decoded) {
            continue;
          }
          if (idx === 0) {
            canonicalHash = decoded.payloadHash;
          }
          const result = mergeSyncedTemplatePools(mergedPool, decoded.pool);
          mergedPool = result.merged;
        }

        const localHash = computeTemplatePoolSyncHash(localPool);
        const mergedHash = computeTemplatePoolSyncHash(mergedPool);

        if (mergedHash !== localHash) {
          mergedPool = adapter.applyRemotePool(mergedPool);
        }

        if (canonicalHash !== mergedHash) {
          const encoded = encodeTemplatePoolSyncNoteHtml(mergedPool);
          inFlightWriteIds.add(canonicalNote.id);
          try {
            await canonicalNote.saveHtml(encoded.html);
          } finally {
            inFlightWriteIds.delete(canonicalNote.id);
          }
          lastSyncedHash = encoded.payloadHash;
        } else {
          lastSyncedHash = mergedHash;
        }

        // Clean up duplicate sync notes created while offline on separate devices
        if (notes.length > 1) {
          for (const duplicate of notes.slice(1)) {
            inFlightWriteIds.add(duplicate.id);
            try {
              await duplicate.erase();
            } catch (err) {
              adapter.log?.(
                `Failed to clean duplicate template sync note ${duplicate.key}`,
                err,
              );
            } finally {
              inFlightWriteIds.delete(duplicate.id);
            }
          }
        }
      }

      if (options?.triggerZoteroSync) {
        try {
          adapter.triggerNativeZoteroSync?.();
        } catch (err) {
          adapter.log?.("Failed to trigger Zotero native sync", err);
        }
      }

      return emitStatus({
        enabled: true,
        state: "synced",
        templateCount: mergedPool.templates.length,
        lastSyncedAt: new Date().toISOString(),
        syncNoteKey: canonicalNote.key,
        errorMessage: null,
      });
    } catch (err) {
      adapter.log?.("Template pool Zotero sync failed", err);
      return emitStatus({
        enabled: adapter.isEnabled(),
        state: "error",
        templateCount: adapter.getLocalPool().templates.length,
        errorMessage:
          err instanceof Error
            ? err.message
            : "Template sync failed. Check Zotero Sync status.",
      });
    }
  };

  const reconcileNow = (options?: {
    triggerZoteroSync?: boolean;
  }): Promise<TemplateSyncStatus> => {
    if (activeReconcile) {
      return activeReconcile.then(() => runReconcile(options));
    }
    const p = runReconcile(options).finally(() => {
      if (activeReconcile === p) {
        activeReconcile = null;
      }
    });
    activeReconcile = p;
    return p;
  };

  const schedulePush = (): void => {
    if (!started || !adapter.isEnabled()) {
      return;
    }
    if (pushTimer !== null) {
      clearTimeout(pushTimer);
    }
    pushTimer = setTimeout(() => {
      pushTimer = null;
      const currentHash = computeTemplatePoolSyncHash(adapter.getLocalPool());
      if (currentHash === lastSyncedHash) {
        return;
      }
      void reconcileNow();
    }, LOCAL_PUSH_DEBOUNCE_MS);
  };

  const schedulePull = (): void => {
    if (!started || !adapter.isEnabled()) {
      return;
    }
    if (pullTimer !== null) {
      clearTimeout(pullTimer);
    }
    pullTimer = setTimeout(() => {
      pullTimer = null;
      void reconcileNow();
    }, REMOTE_PULL_DEBOUNCE_MS);
  };

  return {
    start(): void {
      if (started) {
        return;
      }
      started = true;

      unsubPool = adapter.onLocalPoolChange((pool, meta) => {
        emitStatus({
          enabled: adapter.isEnabled(),
          templateCount: pool.templates.length,
        });
        if (meta.source === "local" && adapter.isEnabled()) {
          schedulePush();
        }
      });

      unsubNotifier = adapter.registerItemObserver((event, ids) => {
        if (
          !adapter.isEnabled() ||
          (event !== "add" && event !== "modify" && event !== "refresh")
        ) {
          return;
        }
        const relevant = ids.some(
          (id) =>
            !inFlightWriteIds.has(id) &&
            (id === knownSyncNoteId || adapter.isNoteSyncItem(id)),
        );
        if (relevant) {
          schedulePull();
        }
      });

      if (adapter.isEnabled()) {
        void reconcileNow();
      } else {
        emitStatus({
          enabled: false,
          state: "disabled",
          templateCount: adapter.getLocalPool().templates.length,
        });
      }
    },

    stop(): void {
      const hadPendingPush = pushTimer !== null && adapter.isEnabled();
      clearTimers();
      started = false;
      unsubPool?.();
      unsubPool = null;
      unsubNotifier?.();
      unsubNotifier = null;
      if (hadPendingPush) {
        void reconcileNow();
      }
    },

    getStatus(): TemplateSyncStatus {
      return {
        ...status,
        enabled: adapter.isEnabled(),
        templateCount: adapter.getLocalPool().templates.length,
      };
    },

    onStatusChange(listener: TemplateSyncStatusListener): () => void {
      statusListeners.add(listener);
      listener(this.getStatus());
      return () => {
        statusListeners.delete(listener);
      };
    },

    async setEnabled(enabled: boolean): Promise<TemplateSyncStatus> {
      adapter.setEnabled(enabled);
      if (!enabled) {
        clearTimers();
        return emitStatus({
          enabled: false,
          state: "disabled",
          templateCount: adapter.getLocalPool().templates.length,
          errorMessage: null,
        });
      }
      return reconcileNow();
    },

    reconcileNow,
  };
}
