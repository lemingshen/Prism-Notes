import {
  createTemplatePoolStore,
  type CreateTemplateInput,
  type TemplatePoolChangeListener,
  type TemplateUpdatePatch,
} from "../shared/templatePool";
import type { NoteTemplate, TemplatePool } from "../shared/types";
import { getPref, setPref } from "../utils/prefs";

const store = createTemplatePoolStore({
  getTemplatePoolJson: () => String(getPref("templatePoolJson") ?? ""),
  setTemplatePoolJson: (json) => {
    setPref("templatePoolJson", json);
  },
  getDefaultNewNoteTemplateId: () =>
    String(getPref("defaultNewNoteTemplateId") ?? ""),
  setDefaultNewNoteTemplateId: (id) => {
    setPref("defaultNewNoteTemplateId", id);
  },
  getSyncViaZotero: () => Boolean(getPref("syncTemplatesViaZotero")),
  setSyncViaZotero: (enabled) => {
    setPref("syncTemplatesViaZotero", enabled);
  },
  onLog: (message, err) => {
    if (err !== undefined) {
      ztoolkit.log(message, err);
    } else {
      ztoolkit.log(message);
    }
  },
});

/**
 * First-run initialization (REQ-08 AC1 & AC2): seeds the template pool with
 * all 5 built-in starter templates if not yet present in Zotero preferences,
 * without overwriting existing user customizations on subsequent launches.
 */
export function initTemplatePool(): TemplatePool {
  return store.init();
}

export function getTemplatePool(): TemplatePool {
  return store.getPool();
}

export function getTemplates(): NoteTemplate[] {
  return store.getTemplates();
}

export function getTemplateById(id: string): NoteTemplate | null {
  return store.getById(id);
}

export function saveTemplatePool(pool: TemplatePool): TemplatePool {
  return store.savePool(pool);
}

export function applySyncedTemplatePool(pool: TemplatePool): TemplatePool {
  return store.applySyncedPool(pool);
}

export function setTemplateSyncViaZotero(enabled: boolean): TemplatePool {
  return store.setSyncViaZotero(enabled);
}

export function createTemplate(input: CreateTemplateInput): {
  pool: TemplatePool;
  template: NoteTemplate;
} {
  return store.createTemplate(input);
}

export function updateTemplate(
  id: string,
  patch: TemplateUpdatePatch,
): TemplatePool {
  return store.updateTemplate(id, patch);
}

export function duplicateTemplate(sourceId: string): {
  pool: TemplatePool;
  template: NoteTemplate | null;
} {
  return store.duplicateTemplate(sourceId);
}

export function deleteTemplate(id: string): {
  pool: TemplatePool;
  deleted: boolean;
} {
  return store.deleteTemplate(id);
}

export function reorderTemplates(orderedIds: readonly string[]): TemplatePool {
  return store.reorderTemplates(orderedIds);
}

export function moveTemplateRelative(
  sourceId: string,
  targetId: string,
  position: "before" | "after",
): TemplatePool {
  return store.moveTemplateRelative(sourceId, targetId, position);
}

export function restoreBuiltinTemplate(id: string): TemplatePool {
  return store.restoreBuiltinTemplate(id);
}

export function restoreAllBuiltinTemplates(): TemplatePool {
  return store.restoreAllBuiltinTemplates();
}

export function setDefaultNewNoteTemplateId(id: string): TemplatePool {
  return store.setDefaultNewNoteTemplateId(id);
}

export function onTemplatePoolChange(
  listener: TemplatePoolChangeListener,
): () => void {
  return store.onChange(listener);
}

export function resetTemplateStore(): void {
  store.reset();
}
