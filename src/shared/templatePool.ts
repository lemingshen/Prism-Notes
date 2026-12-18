import {
  BUILTIN_TEMPLATE_IDS,
  DEFAULT_TEMPLATE_TIMESTAMP,
  createBuiltinTemplates,
  getBuiltinTemplateDefault,
  isBuiltinTemplateId,
  isBuiltinTemplateModified,
} from "./builtinTemplates";
import { renderTemplate } from "./templateEngine";
import type { NoteTemplate, TemplatePool } from "./types";

export const TEMPLATE_POOL_SCHEMA_VERSION = "1.0" as const;

export interface TemplatePoolDefaults {
  defaultNewNoteTemplateId?: string;
  syncViaZotero?: boolean;
  timestamp?: string;
}

export type TemplateUpdatePatch = Partial<
  Pick<NoteTemplate, "name" | "category" | "description" | "content" | "order">
>;

export interface CreateTemplateInput {
  name: string;
  category?: string;
  description?: string;
  content: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeDeletedTombstones(
  raw: unknown,
): Record<string, string> | undefined {
  if (!isPlainRecord(raw)) {
    return undefined;
  }
  const out: Record<string, string> = {};
  let count = 0;
  for (const [id, ts] of Object.entries(raw)) {
    if (id.trim() && typeof ts === "string" && ts.trim()) {
      out[id.trim()] = ts.trim();
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function normalizeOptionalIso(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function removeTombstone(
  tombstones: Record<string, string> | undefined,
  id: string,
): Record<string, string> | undefined {
  if (!tombstones || !(id in tombstones)) {
    return tombstones;
  }
  const next = { ...tombstones };
  delete next[id];
  return Object.keys(next).length > 0 ? next : undefined;
}

function addTombstone(
  tombstones: Record<string, string> | undefined,
  id: string,
  timestamp: string,
): Record<string, string> {
  return {
    ...(tombstones ?? {}),
    [id]: timestamp,
  };
}

function normalizeTemplateEntry(
  raw: unknown,
  fallbackOrder: number,
  nowIso: string,
): NoteTemplate | null {
  if (!isPlainRecord(raw)) {
    return null;
  }
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!id || !name) {
    return null;
  }
  const category =
    typeof raw.category === "string" && raw.category.trim()
      ? raw.category.trim()
      : "General";
  const description =
    typeof raw.description === "string" ? raw.description.trim() : "";
  const content = typeof raw.content === "string" ? raw.content : "";
  const order =
    typeof raw.order === "number" && Number.isFinite(raw.order)
      ? Math.max(0, Math.floor(raw.order))
      : fallbackOrder;
  const updatedAt =
    typeof raw.updatedAt === "string" && raw.updatedAt.trim()
      ? raw.updatedAt
      : nowIso;
  // Built-in IDs always retain `isBuiltin: true` so "Restore Default" stays available
  const isBuiltin = isBuiltinTemplateId(id) ? true : Boolean(raw.isBuiltin);

  return {
    id,
    name,
    category,
    isBuiltin,
    order,
    description,
    content,
    updatedAt,
  };
}

function reindexTemplates(templates: NoteTemplate[]): NoteTemplate[] {
  return templates
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((tpl, idx) => ({
      ...tpl,
      order: idx,
    }));
}

function resolveDefaultTemplateId(
  candidate: string | undefined,
  templates: NoteTemplate[],
): string {
  if (candidate && templates.some((t) => t.id === candidate)) {
    return candidate;
  }
  if (templates.some((t) => t.id === BUILTIN_TEMPLATE_IDS.PAPER_READING)) {
    return BUILTIN_TEMPLATE_IDS.PAPER_READING;
  }
  return templates[0]?.id ?? BUILTIN_TEMPLATE_IDS.PAPER_READING;
}

/**
 * Seeds a brand-new `TemplatePool` containing all 5 built-in starter templates
 * (`REQ-08 AC1 & AC2`), matching SRS Section 5.5.
 */
export function createInitialTemplatePool(
  options: TemplatePoolDefaults = {},
): TemplatePool {
  const timestamp = options.timestamp ?? DEFAULT_TEMPLATE_TIMESTAMP;
  const templates = createBuiltinTemplates(timestamp);
  return {
    schemaVersion: TEMPLATE_POOL_SCHEMA_VERSION,
    defaultNewNoteTemplateId: resolveDefaultTemplateId(
      options.defaultNewNoteTemplateId,
      templates,
    ),
    syncViaZotero: Boolean(options.syncViaZotero),
    seededBuiltinIds: templates.map((t) => t.id),
    templates,
  };
}

function normalizeAndMigratePool(
  raw: unknown,
  defaults: TemplatePoolDefaults = {},
): { pool: TemplatePool; migrated: boolean } {
  const nowIso = defaults.timestamp ?? DEFAULT_TEMPLATE_TIMESTAMP;
  if (!isPlainRecord(raw) || !Array.isArray(raw.templates)) {
    return {
      pool: createInitialTemplatePool(defaults),
      migrated: false,
    };
  }

  const seenIds = new Set<string>();
  const normalized: NoteTemplate[] = [];
  raw.templates.forEach((entry, idx) => {
    const item = normalizeTemplateEntry(entry, idx, nowIso);
    if (item && !seenIds.has(item.id)) {
      seenIds.add(item.id);
      normalized.push(item);
    }
  });

  if (normalized.length === 0) {
    return {
      pool: createInitialTemplatePool(defaults),
      migrated: false,
    };
  }

  // Track which built-in IDs were already seeded for this user so newly added
  // gallery built-ins are appended cleanly without re-adding intentionally
  // deleted built-ins or overwriting customizations.
  const hasExplicitSeededList = Array.isArray(raw.seededBuiltinIds);
  const recordedSeededIds = new Set<string>(
    hasExplicitSeededList
      ? (raw.seededBuiltinIds as unknown[]).filter(
          (id): id is string => typeof id === "string" && id.trim().length > 0,
        )
      : normalized.filter((t) => t.isBuiltin).map((t) => t.id),
  );

  let addedNewBuiltins = false;
  const freshBuiltins = createBuiltinTemplates(nowIso);
  for (const builtin of freshBuiltins) {
    if (!seenIds.has(builtin.id) && !recordedSeededIds.has(builtin.id)) {
      seenIds.add(builtin.id);
      normalized.push({
        ...builtin,
        order: normalized.length,
      });
      addedNewBuiltins = true;
    }
    recordedSeededIds.add(builtin.id);
  }

  const ordered = reindexTemplates(normalized);
  const rawDefaultId =
    typeof raw.defaultNewNoteTemplateId === "string"
      ? raw.defaultNewNoteTemplateId
      : defaults.defaultNewNoteTemplateId;
  const syncViaZotero =
    typeof raw.syncViaZotero === "boolean"
      ? raw.syncViaZotero
      : Boolean(defaults.syncViaZotero);

  const deletedTemplateIds = normalizeDeletedTombstones(raw.deletedTemplateIds);
  const defaultUpdatedAt = normalizeOptionalIso(raw.defaultUpdatedAt);
  const orderUpdatedAt = normalizeOptionalIso(raw.orderUpdatedAt);
  const poolUpdatedAt = normalizeOptionalIso(raw.poolUpdatedAt);

  return {
    pool: {
      schemaVersion: TEMPLATE_POOL_SCHEMA_VERSION,
      defaultNewNoteTemplateId: resolveDefaultTemplateId(rawDefaultId, ordered),
      syncViaZotero,
      seededBuiltinIds: Array.from(recordedSeededIds),
      deletedTemplateIds,
      defaultUpdatedAt,
      orderUpdatedAt,
      poolUpdatedAt,
      templates: ordered,
    },
    migrated: addedNewBuiltins || !hasExplicitSeededList,
  };
}

/**
 * Validates and normalizes a deserialized template pool payload.
 * If the stored pool is empty, missing, or malformed, seeds all built-in
 * starter templates cleanly.
 */
export function normalizeTemplatePool(
  raw: unknown,
  defaults: TemplatePoolDefaults = {},
): TemplatePool {
  return normalizeAndMigratePool(raw, defaults).pool;
}

/**
 * Parses a JSON-serialized `TemplatePool`, falling back cleanly to a seeded
 * initial pool when empty or corrupt, and merging newly introduced built-ins
 * non-destructively when upgrading an existing pool.
 */
export function parseTemplatePoolJson(
  rawJson: string | null | undefined,
  defaults: TemplatePoolDefaults = {},
): { pool: TemplatePool; seeded: boolean; migrated: boolean } {
  const trimmed = (rawJson ?? "").trim();
  if (!trimmed) {
    return {
      pool: createInitialTemplatePool(defaults),
      seeded: true,
      migrated: false,
    };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const { pool, migrated } = normalizeAndMigratePool(parsed, defaults);
    return {
      pool,
      seeded: false,
      migrated,
    };
  } catch {
    return {
      pool: createInitialTemplatePool(defaults),
      seeded: true,
      migrated: false,
    };
  }
}

/**
 * Customizes a template in the pool (built-in or user-created) while
 * preserving `isBuiltin: true` on built-in templates so "Restore Default"
 * remains permanently available (REQ-08 AC2).
 */
export function updateTemplateInPool(
  pool: TemplatePool,
  id: string,
  patch: TemplateUpdatePatch,
  timestamp = new Date().toISOString(),
): TemplatePool {
  let found = false;
  const nextTemplates = pool.templates.map((tpl) => {
    if (tpl.id !== id) {
      return tpl;
    }
    found = true;
    return {
      ...tpl,
      name:
        patch.name !== undefined && patch.name.trim()
          ? patch.name.trim()
          : tpl.name,
      category:
        patch.category !== undefined && patch.category.trim()
          ? patch.category.trim()
          : tpl.category,
      description:
        patch.description !== undefined
          ? patch.description.trim()
          : tpl.description,
      content: patch.content !== undefined ? patch.content : tpl.content,
      order:
        patch.order !== undefined && Number.isFinite(patch.order)
          ? Math.max(0, Math.floor(patch.order))
          : tpl.order,
      isBuiltin: isBuiltinTemplateId(tpl.id) ? true : tpl.isBuiltin,
      updatedAt: timestamp,
    };
  });

  if (!found) {
    return pool;
  }

  return {
    ...pool,
    deletedTemplateIds: removeTombstone(pool.deletedTemplateIds, id),
    poolUpdatedAt: timestamp,
    templates: reindexTemplates(nextTemplates),
  };
}

function slugifyTemplateName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return slug || "template";
}

function generateUniqueCustomTemplateId(
  pool: TemplatePool,
  name: string,
): string {
  const existingIds = new Set(pool.templates.map((t) => t.id));
  const base = `custom-${slugifyTemplateName(name)}`;
  if (!existingIds.has(base)) {
    return base;
  }
  let suffix = 2;
  while (existingIds.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

function generateUniqueCopyName(
  pool: TemplatePool,
  sourceName: string,
): string {
  const existingNames = new Set(
    pool.templates.map((t) => t.name.trim().toLowerCase()),
  );
  const stripped = sourceName.trim().replace(/\s+\(Copy(?:\s+\d+)?\)$/i, "");
  const firstCandidate = `${stripped} (Copy)`;
  if (!existingNames.has(firstCandidate.toLowerCase())) {
    return firstCandidate;
  }
  let index = 2;
  while (existingNames.has(`${stripped} (Copy ${index})`.toLowerCase())) {
    index += 1;
  }
  return `${stripped} (Copy ${index})`;
}

/**
 * Creates a new user-authored template (`isBuiltin: false`) in the pool.
 */
export function createTemplateInPool(
  pool: TemplatePool,
  input: CreateTemplateInput,
  timestamp = new Date().toISOString(),
): { pool: TemplatePool; template: NoteTemplate } {
  const name = input.name.trim() || "Untitled Template";
  const category = input.category?.trim() || "General";
  const description = input.description?.trim() ?? "";
  const id = generateUniqueCustomTemplateId(pool, name);
  const template: NoteTemplate = {
    id,
    name,
    category,
    isBuiltin: false,
    order: pool.templates.length,
    description,
    content: input.content,
    updatedAt: timestamp,
  };
  const ordered = reindexTemplates([...pool.templates, template]);
  const created = ordered.find((t) => t.id === id) ?? template;
  return {
    pool: {
      ...pool,
      deletedTemplateIds: removeTombstone(pool.deletedTemplateIds, id),
      poolUpdatedAt: timestamp,
      templates: ordered,
    },
    template: created,
  };
}

/**
 * Duplicates any existing template (built-in or custom) as a fresh user-owned
 * template (`isBuiltin: false`) positioned right after the source template.
 */
export function duplicateTemplateInPool(
  pool: TemplatePool,
  sourceId: string,
  timestamp = new Date().toISOString(),
): { pool: TemplatePool; template: NoteTemplate | null } {
  const sourceIndex = pool.templates.findIndex((t) => t.id === sourceId);
  if (sourceIndex === -1) {
    return { pool, template: null };
  }
  const source = pool.templates[sourceIndex];
  const copyName = generateUniqueCopyName(pool, source.name);
  const id = generateUniqueCustomTemplateId(pool, copyName);
  const duplicate: NoteTemplate = {
    id,
    name: copyName,
    category: source.category,
    isBuiltin: false,
    order: sourceIndex + 1,
    description: source.description,
    content: source.content,
    updatedAt: timestamp,
  };

  const inserted = [
    ...pool.templates.slice(0, sourceIndex + 1),
    duplicate,
    ...pool.templates.slice(sourceIndex + 1),
  ].map((tpl, idx) => ({
    ...tpl,
    order: idx,
  }));

  const created = inserted.find((t) => t.id === id) ?? duplicate;
  return {
    pool: {
      ...pool,
      deletedTemplateIds: removeTombstone(pool.deletedTemplateIds, id),
      orderUpdatedAt: timestamp,
      poolUpdatedAt: timestamp,
      templates: inserted,
    },
    template: created,
  };
}

/**
 * Deletes a template from the pool by ID. Refuses to delete the final
 * remaining template so the pool is never empty, and smoothly re-points
 * `defaultNewNoteTemplateId` if the deleted template was the active default.
 */
export function deleteTemplateInPool(
  pool: TemplatePool,
  id: string,
  timestamp = new Date().toISOString(),
): { pool: TemplatePool; deleted: boolean } {
  if (pool.templates.length <= 1) {
    return { pool, deleted: false };
  }
  const remaining = pool.templates.filter((t) => t.id !== id);
  if (remaining.length === pool.templates.length) {
    return { pool, deleted: false };
  }
  const ordered = remaining.map((tpl, idx) => ({
    ...tpl,
    order: idx,
  }));
  const defaultChanged = pool.defaultNewNoteTemplateId === id;
  return {
    pool: {
      ...pool,
      defaultNewNoteTemplateId: resolveDefaultTemplateId(
        defaultChanged ? undefined : pool.defaultNewNoteTemplateId,
        ordered,
      ),
      deletedTemplateIds: addTombstone(pool.deletedTemplateIds, id, timestamp),
      defaultUpdatedAt: defaultChanged ? timestamp : pool.defaultUpdatedAt,
      orderUpdatedAt: timestamp,
      poolUpdatedAt: timestamp,
      templates: ordered,
    },
    deleted: true,
  };
}

/**
 * Reorders templates according to an ordered list of template IDs. Any IDs not
 * present in `orderedIds` keep their relative order at the end.
 */
export function reorderTemplatesInPool(
  pool: TemplatePool,
  orderedIds: readonly string[],
  timestamp = new Date().toISOString(),
): TemplatePool {
  if (orderedIds.length === 0) {
    return pool;
  }
  const byId = new Map(pool.templates.map((t) => [t.id, t]));
  const seen = new Set<string>();
  const reordered: NoteTemplate[] = [];

  for (const id of orderedIds) {
    if (seen.has(id)) {
      continue;
    }
    const tpl = byId.get(id);
    if (tpl) {
      seen.add(id);
      reordered.push(tpl);
    }
  }
  for (const tpl of pool.templates) {
    if (!seen.has(tpl.id)) {
      reordered.push(tpl);
    }
  }

  return {
    ...pool,
    orderUpdatedAt: timestamp,
    poolUpdatedAt: timestamp,
    templates: reordered.map((tpl, idx) => ({
      ...tpl,
      order: idx,
    })),
  };
}

/**
 * Moves `sourceId` immediately before or after `targetId` in the canonical pool.
 * Works accurately even when invoked from a filtered view.
 */
export function moveTemplateRelativeInPool(
  pool: TemplatePool,
  sourceId: string,
  targetId: string,
  position: "before" | "after",
  timestamp = new Date().toISOString(),
): TemplatePool {
  if (sourceId === targetId) {
    return pool;
  }
  const source = pool.templates.find((t) => t.id === sourceId);
  if (!source) {
    return pool;
  }
  const withoutSource = pool.templates.filter((t) => t.id !== sourceId);
  const targetIdx = withoutSource.findIndex((t) => t.id === targetId);
  if (targetIdx === -1) {
    return pool;
  }
  const insertAt = position === "before" ? targetIdx : targetIdx + 1;
  const next = [
    ...withoutSource.slice(0, insertAt),
    source,
    ...withoutSource.slice(insertAt),
  ].map((tpl, idx) => ({
    ...tpl,
    order: idx,
  }));
  return {
    ...pool,
    orderUpdatedAt: timestamp,
    poolUpdatedAt: timestamp,
    templates: next,
  };
}

/**
 * Returns `true` if any canonical built-in template is either missing from the
 * pool or has been customized relative to its factory default.
 */
export function hasAnyModifiedOrMissingBuiltin(pool: TemplatePool): boolean {
  const byId = new Map(pool.templates.map((t) => [t.id, t]));
  for (const builtinId of Object.values(BUILTIN_TEMPLATE_IDS)) {
    const entry = byId.get(builtinId);
    if (!entry || isBuiltinTemplateModified(entry)) {
      return true;
    }
  }
  return false;
}

/**
 * Restores a single built-in template back to its canonical default content
 * and metadata while keeping all other templates (and custom templates) intact.
 */
export function restoreBuiltinTemplateInPool(
  pool: TemplatePool,
  id: string,
  timestamp = new Date().toISOString(),
): TemplatePool {
  const canonical = getBuiltinTemplateDefault(id, timestamp);
  if (!canonical) {
    return pool;
  }

  const exists = pool.templates.some((t) => t.id === id);
  const updated = exists
    ? pool.templates.map((t) =>
        t.id === id ? { ...canonical, order: t.order } : t,
      )
    : [...pool.templates, { ...canonical, order: pool.templates.length }];

  const ordered = reindexTemplates(updated);
  return {
    ...pool,
    defaultNewNoteTemplateId: resolveDefaultTemplateId(
      pool.defaultNewNoteTemplateId,
      ordered,
    ),
    deletedTemplateIds: removeTombstone(pool.deletedTemplateIds, id),
    poolUpdatedAt: timestamp,
    templates: ordered,
  };
}

/**
 * Restores all 5 built-in starter templates to their factory defaults (and
 * re-adds any missing built-in) without deleting user-created custom templates.
 */
export function restoreAllBuiltinTemplatesInPool(
  pool: TemplatePool,
  timestamp = new Date().toISOString(),
): TemplatePool {
  const freshBuiltins = createBuiltinTemplates(timestamp);
  const builtinById = new Map(freshBuiltins.map((b) => [b.id, b]));
  const keptIds = new Set<string>();

  const nextTemplates: NoteTemplate[] = [];
  for (const existing of pool.templates) {
    const canonical = builtinById.get(existing.id);
    if (canonical) {
      nextTemplates.push({ ...canonical, order: existing.order });
      keptIds.add(existing.id);
    } else if (!existing.isBuiltin) {
      nextTemplates.push({ ...existing });
    }
  }

  for (const builtin of freshBuiltins) {
    if (!keptIds.has(builtin.id)) {
      nextTemplates.push({ ...builtin, order: nextTemplates.length });
    }
  }

  const ordered = reindexTemplates(nextTemplates);
  let nextTombstones = pool.deletedTemplateIds;
  for (const b of freshBuiltins) {
    nextTombstones = removeTombstone(nextTombstones, b.id);
  }
  return {
    ...pool,
    defaultNewNoteTemplateId: resolveDefaultTemplateId(
      pool.defaultNewNoteTemplateId,
      ordered,
    ),
    seededBuiltinIds: freshBuiltins.map((b) => b.id),
    deletedTemplateIds: nextTombstones,
    poolUpdatedAt: timestamp,
    templates: ordered,
  };
}

/**
 * Strips `{{cursor}}` from template content and returns the clean Markdown
 * plus the exact cursor insertion offset (ready for REQ-10 variable engine).
 */
export function extractTemplateCursor(rawMarkdown: string): {
  markdown: string;
  cursorOffset?: number;
} {
  const token = "{{cursor}}";
  const idx = rawMarkdown.indexOf(token);
  if (idx === -1) {
    return { markdown: rawMarkdown };
  }
  return {
    markdown: rawMarkdown.replace(/\{\{cursor\}\}/g, ""),
    cursorOffset: idx,
  };
}

/**
 * Prepares a template for gallery preview or quick-insertion when no parent-item
 * bibliographic context is available, preserving labeled structure hints while
 * resolving `{{today}}`/`{{now}}`, cleaning empty punctuation wrappers, and
 * extracting `{{cursor}}`.
 */
export function prepareTemplateForQuickInsert(
  template: Pick<NoteTemplate, "id" | "name" | "content">,
  now = new Date(),
): {
  markdown: string;
  cursorOffset?: number;
} {
  return renderTemplate(template, {
    item: null,
    now,
    keepEmptyConditionalLabels: true,
  });
}

export interface TemplatePoolStorageAdapter {
  getTemplatePoolJson(): string;
  setTemplatePoolJson(json: string): void;
  getDefaultNewNoteTemplateId(): string;
  setDefaultNewNoteTemplateId(id: string): void;
  getSyncViaZotero(): boolean;
  setSyncViaZotero(enabled: boolean): void;
  onLog?(message: string, err?: unknown): void;
}

export type TemplatePoolChangeSource = "local" | "remote";

export type TemplatePoolChangeListener = (
  pool: TemplatePool,
  meta: { source: TemplatePoolChangeSource },
) => void;

export interface TemplatePoolStore {
  init(): TemplatePool;
  getPool(): TemplatePool;
  getTemplates(): NoteTemplate[];
  getById(id: string): NoteTemplate | null;
  savePool(pool: TemplatePool): TemplatePool;
  applySyncedPool(pool: TemplatePool): TemplatePool;
  setSyncViaZotero(enabled: boolean): TemplatePool;
  createTemplate(input: CreateTemplateInput): {
    pool: TemplatePool;
    template: NoteTemplate;
  };
  updateTemplate(id: string, patch: TemplateUpdatePatch): TemplatePool;
  duplicateTemplate(sourceId: string): {
    pool: TemplatePool;
    template: NoteTemplate | null;
  };
  deleteTemplate(id: string): {
    pool: TemplatePool;
    deleted: boolean;
  };
  reorderTemplates(orderedIds: readonly string[]): TemplatePool;
  moveTemplateRelative(
    sourceId: string,
    targetId: string,
    position: "before" | "after",
  ): TemplatePool;
  restoreBuiltinTemplate(id: string): TemplatePool;
  restoreAllBuiltinTemplates(): TemplatePool;
  setDefaultNewNoteTemplateId(id: string): TemplatePool;
  onChange(listener: TemplatePoolChangeListener): () => void;
  reset(): void;
}

function cloneTemplatePool(pool: TemplatePool): TemplatePool {
  return {
    schemaVersion: pool.schemaVersion,
    defaultNewNoteTemplateId: pool.defaultNewNoteTemplateId,
    syncViaZotero: pool.syncViaZotero,
    seededBuiltinIds: pool.seededBuiltinIds
      ? [...pool.seededBuiltinIds]
      : undefined,
    deletedTemplateIds: pool.deletedTemplateIds
      ? { ...pool.deletedTemplateIds }
      : undefined,
    defaultUpdatedAt: pool.defaultUpdatedAt,
    orderUpdatedAt: pool.orderUpdatedAt,
    poolUpdatedAt: pool.poolUpdatedAt,
    templates: pool.templates.map((t) => ({ ...t })),
  };
}

/**
 * Dependency-injected stateful template pool store used by the Chrome host
 * (`src/chrome/templateStore.ts`) and unit tests without Zotero globals.
 */
export function createTemplatePoolStore(
  storage: TemplatePoolStorageAdapter,
): TemplatePoolStore {
  let cachedPool: TemplatePool | null = null;
  const changeListeners = new Set<TemplatePoolChangeListener>();

  const readDefaults = () => ({
    defaultNewNoteTemplateId:
      storage.getDefaultNewNoteTemplateId() ||
      BUILTIN_TEMPLATE_IDS.PAPER_READING,
    syncViaZotero: storage.getSyncViaZotero(),
  });

  const persistPool = (
    pool: TemplatePool,
    source: TemplatePoolChangeSource = "local",
  ): TemplatePool => {
    const normalized = normalizeTemplatePool(pool, readDefaults());
    cachedPool = normalized;
    try {
      storage.setTemplatePoolJson(JSON.stringify(normalized));
      if (
        storage.getDefaultNewNoteTemplateId() !==
        normalized.defaultNewNoteTemplateId
      ) {
        storage.setDefaultNewNoteTemplateId(
          normalized.defaultNewNoteTemplateId,
        );
      }
      if (storage.getSyncViaZotero() !== normalized.syncViaZotero) {
        storage.setSyncViaZotero(normalized.syncViaZotero);
      }
    } catch (err) {
      storage.onLog?.("Failed to persist templatePoolJson preference", err);
    }
    const snapshot = cloneTemplatePool(normalized);
    for (const listener of changeListeners) {
      try {
        listener(snapshot, { source });
      } catch (err) {
        storage.onLog?.("Template pool change listener threw", err);
      }
    }
    return snapshot;
  };

  const init = (): TemplatePool => {
    const defaults = readDefaults();
    const { pool, seeded, migrated } = parseTemplatePoolJson(
      storage.getTemplatePoolJson(),
      defaults,
    );
    cachedPool = pool;
    if (seeded || migrated) {
      try {
        storage.setTemplatePoolJson(JSON.stringify(pool));
        if (!storage.getDefaultNewNoteTemplateId()) {
          storage.setDefaultNewNoteTemplateId(pool.defaultNewNoteTemplateId);
        }
        storage.onLog?.(
          seeded
            ? `Seeded initial Prism Notes template pool with ${pool.templates.length} built-in templates`
            : `Updated Prism Notes template pool with newly added built-in templates (${pool.templates.length} total)`,
        );
      } catch (err) {
        storage.onLog?.("Failed to save seeded initial template pool", err);
      }
    }
    return cloneTemplatePool(pool);
  };

  const getPool = (): TemplatePool => {
    if (!cachedPool) {
      return init();
    }
    const defaults = readDefaults();
    const synced: TemplatePool = {
      ...cachedPool,
      defaultNewNoteTemplateId: cachedPool.templates.some(
        (t) => t.id === defaults.defaultNewNoteTemplateId,
      )
        ? defaults.defaultNewNoteTemplateId
        : cachedPool.defaultNewNoteTemplateId,
      syncViaZotero: defaults.syncViaZotero,
    };
    cachedPool = synced;
    return cloneTemplatePool(synced);
  };

  return {
    init,
    getPool,
    getTemplates: () => getPool().templates,
    getById: (id: string) =>
      getPool().templates.find((t) => t.id === id) ?? null,
    savePool: (pool: TemplatePool) => persistPool(pool, "local"),
    applySyncedPool: (pool: TemplatePool) => persistPool(pool, "remote"),
    setSyncViaZotero: (enabled: boolean) => {
      const current = getPool();
      return persistPool(
        {
          ...current,
          syncViaZotero: enabled,
        },
        "remote",
      );
    },
    createTemplate: (input: CreateTemplateInput) => {
      const result = createTemplateInPool(getPool(), input);
      const persisted = persistPool(result.pool);
      const persistedTpl =
        persisted.templates.find((t) => t.id === result.template.id) ??
        result.template;
      return { pool: persisted, template: persistedTpl };
    },
    updateTemplate: (id: string, patch: TemplateUpdatePatch) =>
      persistPool(updateTemplateInPool(getPool(), id, patch)),
    duplicateTemplate: (sourceId: string) => {
      const result = duplicateTemplateInPool(getPool(), sourceId);
      if (!result.template) {
        return { pool: getPool(), template: null };
      }
      const persisted = persistPool(result.pool);
      const persistedTpl =
        persisted.templates.find((t) => t.id === result.template!.id) ??
        result.template;
      return { pool: persisted, template: persistedTpl };
    },
    deleteTemplate: (id: string) => {
      const result = deleteTemplateInPool(getPool(), id);
      if (!result.deleted) {
        return { pool: getPool(), deleted: false };
      }
      return { pool: persistPool(result.pool), deleted: true };
    },
    reorderTemplates: (orderedIds: readonly string[]) =>
      persistPool(reorderTemplatesInPool(getPool(), orderedIds)),
    moveTemplateRelative: (
      sourceId: string,
      targetId: string,
      position: "before" | "after",
    ) =>
      persistPool(
        moveTemplateRelativeInPool(getPool(), sourceId, targetId, position),
      ),
    restoreBuiltinTemplate: (id: string) =>
      persistPool(restoreBuiltinTemplateInPool(getPool(), id)),
    restoreAllBuiltinTemplates: () =>
      persistPool(restoreAllBuiltinTemplatesInPool(getPool())),
    setDefaultNewNoteTemplateId: (id: string) => {
      const current = getPool();
      if (!current.templates.some((t) => t.id === id)) {
        return current;
      }
      const now = new Date().toISOString();
      return persistPool({
        ...current,
        defaultNewNoteTemplateId: id,
        defaultUpdatedAt: now,
        poolUpdatedAt: now,
      });
    },
    onChange: (listener: TemplatePoolChangeListener) => {
      changeListeners.add(listener);
      return () => {
        changeListeners.delete(listener);
      };
    },
    reset: () => {
      cachedPool = null;
      changeListeners.clear();
    },
  };
}
