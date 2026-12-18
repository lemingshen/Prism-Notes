import { gunzipSync, gzipSync } from "fflate";
import {
  BUILTIN_TEMPLATE_IDS,
  DEFAULT_TEMPLATE_TIMESTAMP,
  isBuiltinTemplateModified,
} from "./builtinTemplates";
import { sha256Hex } from "./crypto";
import { normalizeTemplatePool } from "./templatePool";
import type { NoteTemplate, TemplatePool } from "./types";

export const TEMPLATE_SYNC_NOTE_TAG = "_prism-notes-template-pool-sync";
export const TEMPLATE_SYNC_PAYLOAD_PREFIX = "PRISM_TEMPLATE_POOL_V1:";
export const TEMPLATE_SYNC_NOTE_TITLE =
  "Prism Notes — Synced Template Pool (Do Not Delete)";

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

function encodeBase64Pure(bytes: Uint8Array): string {
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const hasB1 = i + 1 < len;
    const hasB2 = i + 2 < len;
    const b1 = hasB1 ? bytes[i + 1] : 0;
    const b2 = hasB2 ? bytes[i + 2] : 0;

    out += BASE64_ALPHABET[b0 >> 2];
    out += BASE64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    out += hasB1 ? BASE64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)] : "=";
    out += hasB2 ? BASE64_ALPHABET[b2 & 0x3f] : "=";
  }
  return out;
}

function decodeBase64Pure(raw: string): Uint8Array | null {
  const clean = raw.replace(/\s+/g, "");
  if (clean.length === 0 || clean.length % 4 !== 0) {
    return null;
  }
  let padding = 0;
  if (clean.endsWith("==")) {
    padding = 2;
  } else if (clean.endsWith("=")) {
    padding = 1;
  }
  const outLen = (clean.length / 4) * 3 - padding;
  const out = new Uint8Array(outLen);
  let outIdx = 0;

  for (let i = 0; i < clean.length; i += 4) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    const c2 = clean.charCodeAt(i + 2);
    const c3 = clean.charCodeAt(i + 3);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) {
      return null;
    }
    const v0 = BASE64_LOOKUP[c0];
    const v1 = BASE64_LOOKUP[c1];
    const v2 = c2 === 61 ? 0 : BASE64_LOOKUP[c2];
    const v3 = c3 === 61 ? 0 : BASE64_LOOKUP[c3];
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      return null;
    }

    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (outIdx < outLen) {
      out[outIdx++] = (triple >> 16) & 0xff;
    }
    if (outIdx < outLen) {
      out[outIdx++] = (triple >> 8) & 0xff;
    }
    if (outIdx < outLen) {
      out[outIdx++] = triple & 0xff;
    }
  }
  return out;
}

function parseIsoMs(iso?: string): number {
  if (!iso) {
    return 0;
  }
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function compareIso(a?: string, b?: string): number {
  const ma = parseIsoMs(a);
  const mb = parseIsoMs(b);
  if (ma !== mb) {
    return ma - mb;
  }
  return 0;
}

function canonicalSyncPayload(pool: TemplatePool): Record<string, unknown> {
  const sortedTombstones: Record<string, string> = {};
  if (pool.deletedTemplateIds) {
    for (const key of Object.keys(pool.deletedTemplateIds).sort()) {
      sortedTombstones[key] = pool.deletedTemplateIds[key];
    }
  }
  const seeded = pool.seededBuiltinIds
    ? Array.from(new Set(pool.seededBuiltinIds)).sort()
    : undefined;

  return {
    schemaVersion: pool.schemaVersion,
    defaultNewNoteTemplateId: pool.defaultNewNoteTemplateId,
    defaultUpdatedAt: pool.defaultUpdatedAt,
    orderUpdatedAt: pool.orderUpdatedAt,
    seededBuiltinIds: seeded,
    deletedTemplateIds:
      Object.keys(sortedTombstones).length > 0 ? sortedTombstones : undefined,
    templates: pool.templates.map((t, idx) => ({
      id: t.id,
      name: t.name,
      category: t.category,
      isBuiltin: t.isBuiltin,
      order: idx,
      description: t.description,
      content: t.content,
      updatedAt: t.updatedAt,
    })),
  };
}

/**
 * Computes a deterministic SHA-256 content fingerprint of a TemplatePool's
 * synced state (excluding device-local `syncViaZotero` toggle) so both devices
 * converge cleanly without infinite sync push loops.
 */
export function computeTemplatePoolSyncHash(pool: TemplatePool): string {
  return sha256Hex(JSON.stringify(canonicalSyncPayload(pool)));
}

export interface EncodedTemplateSyncNote {
  html: string;
  payloadHash: string;
  byteLength: number;
}

/**
 * Serializes a `TemplatePool` into a compact, deterministic Zotero Note HTML
 * document safe for Zotero Data Sync (works identically for Zotero Storage &
 * WebDAV users since Data Sync replicates all notes for free).
 */
export function encodeTemplatePoolSyncNoteHtml(
  pool: TemplatePool,
): EncodedTemplateSyncNote {
  const canonical = canonicalSyncPayload(pool);
  const json = JSON.stringify(canonical);
  const payloadHash = sha256Hex(json);
  const compressed = gzipSync(new TextEncoder().encode(json), {
    level: 6,
    mtime: 0,
  });
  const encoded = encodeBase64Pure(compressed);
  const count = pool.templates.length;
  const html = [
    `<div class="prism-notes-template-sync" data-schema="1.0" data-hash="${payloadHash}">`,
    `<p><strong>${TEMPLATE_SYNC_NOTE_TITLE}</strong></p>`,
    `<p>Managed automatically by Prism Notes for Zotero Sync (${count} ${count === 1 ? "template" : "templates"}). Do not edit manually.</p>`,
    `<pre class="prism-template-sync-payload">${TEMPLATE_SYNC_PAYLOAD_PREFIX}${encoded}</pre>`,
    `</div>`,
  ].join("");

  return {
    html,
    payloadHash,
    byteLength: html.length,
  };
}

export interface DecodedTemplateSyncNote {
  pool: TemplatePool;
  payloadHash: string;
}

/**
 * Decodes a Zotero Sync note's HTML back into a normalized `TemplatePool`.
 * Returns `null` if the note does not contain a valid Prism Notes sync payload.
 */
export function decodeTemplatePoolSyncNoteHtml(
  html: string,
): DecodedTemplateSyncNote | null {
  if (!html || !html.includes(TEMPLATE_SYNC_PAYLOAD_PREFIX)) {
    return null;
  }
  const match = /PRISM_TEMPLATE_POOL_V1:([A-Za-z0-9+/=\s]+?)(?:<|$)/i.exec(
    html,
  );
  if (!match) {
    return null;
  }
  try {
    const compressed = decodeBase64Pure(match[1]);
    if (!compressed || compressed.length < 2) {
      return null;
    }
    const jsonBytes = gunzipSync(compressed);
    const json = new TextDecoder().decode(jsonBytes);
    const parsed: unknown = JSON.parse(json);
    const pool = normalizeTemplatePool(parsed, { syncViaZotero: true });
    return {
      pool,
      payloadHash: computeTemplatePoolSyncHash(pool),
    };
  } catch {
    return null;
  }
}

export interface MergedTemplatePoolResult {
  merged: TemplatePool;
  localChanged: boolean;
  remoteNeedsUpdate: boolean;
}

function effectiveUpdatedAt(pool: TemplatePool, tpl: NoteTemplate): string {
  if (!pool.poolUpdatedAt && tpl.isBuiltin && !isBuiltinTemplateModified(tpl)) {
    return DEFAULT_TEMPLATE_TIMESTAMP;
  }
  return tpl.updatedAt;
}

function chooseTemplateVersion(
  localPool: TemplatePool,
  localTpl: NoteTemplate,
  remotePool: TemplatePool,
  remoteTpl: NoteTemplate,
): { template: NoteTemplate; effectiveTs: string } {
  const localTs = effectiveUpdatedAt(localPool, localTpl);
  const remoteTs = effectiveUpdatedAt(remotePool, remoteTpl);
  const cmp = compareIso(localTs, remoteTs);
  if (cmp > 0) {
    return { template: { ...localTpl }, effectiveTs: localTs };
  }
  if (cmp < 0) {
    return { template: { ...remoteTpl }, effectiveTs: remoteTs };
  }
  // Equal timestamps: modified built-in beats untouched factory built-in
  if (localTpl.isBuiltin && remoteTpl.isBuiltin) {
    const localMod = isBuiltinTemplateModified(localTpl);
    const remoteMod = isBuiltinTemplateModified(remoteTpl);
    if (localMod && !remoteMod) {
      return { template: { ...localTpl }, effectiveTs: localTs };
    }
    if (remoteMod && !localMod) {
      return { template: { ...remoteTpl }, effectiveTs: remoteTs };
    }
  }
  // Deterministic tie-breaker so all devices converge identically
  return { template: { ...remoteTpl }, effectiveTs: remoteTs };
}

/**
 * Conflict-free per-template LWW + tombstone merge between a local TemplatePool
 * and a remote pool pulled from Zotero Sync. Guarantees:
 * - Independent custom templates added on different devices are BOTH preserved.
 * - Newer template edits win cleanly without clobbering untouched templates.
 * - Deletions propagate via tombstones without resurrecting zombie templates.
 * - Re-merging a converged pool is strictly idempotent (`localChanged === false`).
 */
export function mergeSyncedTemplatePools(
  localPool: TemplatePool,
  remotePool: TemplatePool,
): MergedTemplatePoolResult {
  const localHash = computeTemplatePoolSyncHash(localPool);
  const remoteHash = computeTemplatePoolSyncHash(remotePool);

  // 1. Merge deletion tombstones (keep latest deletion timestamp per ID)
  const mergedTombstones: Record<string, string> = {};
  const ingestTombstones = (src?: Record<string, string>): void => {
    if (!src) {
      return;
    }
    for (const [id, ts] of Object.entries(src)) {
      if (!mergedTombstones[id] || compareIso(ts, mergedTombstones[id]) > 0) {
        mergedTombstones[id] = ts;
      }
    }
  };
  ingestTombstones(localPool.deletedTemplateIds);
  ingestTombstones(remotePool.deletedTemplateIds);

  // 2. Reconcile templates across both pools
  const localById = new Map(localPool.templates.map((t) => [t.id, t]));
  const remoteById = new Map(remotePool.templates.map((t) => [t.id, t]));
  const allIds = new Set<string>([...localById.keys(), ...remoteById.keys()]);

  const survivingById = new Map<string, NoteTemplate>();
  for (const id of allIds) {
    const localTpl = localById.get(id);
    const remoteTpl = remoteById.get(id);
    let candidate: NoteTemplate;
    let candidateTs: string;
    if (localTpl && remoteTpl) {
      const chosen = chooseTemplateVersion(
        localPool,
        localTpl,
        remotePool,
        remoteTpl,
      );
      candidate = chosen.template;
      candidateTs = chosen.effectiveTs;
    } else if (localTpl) {
      candidate = { ...localTpl };
      candidateTs = effectiveUpdatedAt(localPool, localTpl);
    } else {
      candidate = { ...remoteTpl! };
      candidateTs = effectiveUpdatedAt(remotePool, remoteTpl!);
    }

    const tombstoneTs = mergedTombstones[id];
    if (tombstoneTs) {
      if (compareIso(candidateTs, tombstoneTs) <= 0) {
        // Tombstone is at least as new as the template -> stay deleted
        continue;
      }
      // Template was edited/restored AFTER deletion -> clear stale tombstone
      delete mergedTombstones[id];
    }

    survivingById.set(id, candidate);
  }

  // Safety invariant: pool must never be empty
  if (survivingById.size === 0) {
    const fallback = localPool.templates[0] ?? remotePool.templates[0];
    if (fallback) {
      survivingById.set(fallback.id, { ...fallback });
      delete mergedTombstones[fallback.id];
    }
  }

  // 3. Determine deterministic ordering using `orderUpdatedAt`
  const orderCmp = compareIso(
    remotePool.orderUpdatedAt,
    localPool.orderUpdatedAt,
  );
  const primaryOrderSource = orderCmp >= 0 ? remotePool : localPool;
  const secondaryOrderSource = orderCmp >= 0 ? localPool : remotePool;
  const orderUpdatedAt =
    orderCmp >= 0
      ? (remotePool.orderUpdatedAt ?? localPool.orderUpdatedAt)
      : (localPool.orderUpdatedAt ?? remotePool.orderUpdatedAt);

  const orderedTemplates: NoteTemplate[] = [];
  const placedIds = new Set<string>();
  const appendFrom = (source: TemplatePool): void => {
    for (const tpl of source.templates) {
      if (!placedIds.has(tpl.id) && survivingById.has(tpl.id)) {
        placedIds.add(tpl.id);
        orderedTemplates.push({
          ...survivingById.get(tpl.id)!,
          order: orderedTemplates.length,
        });
      }
    }
  };
  appendFrom(primaryOrderSource);
  appendFrom(secondaryOrderSource);

  // 4. Determine default template using `defaultUpdatedAt`
  const defCmp = compareIso(
    remotePool.defaultUpdatedAt,
    localPool.defaultUpdatedAt,
  );
  let chosenDefault =
    defCmp >= 0
      ? remotePool.defaultNewNoteTemplateId
      : localPool.defaultNewNoteTemplateId;
  const defaultUpdatedAt =
    defCmp >= 0
      ? (remotePool.defaultUpdatedAt ?? localPool.defaultUpdatedAt)
      : (localPool.defaultUpdatedAt ?? remotePool.defaultUpdatedAt);

  if (!survivingById.has(chosenDefault)) {
    const alternate =
      defCmp >= 0
        ? localPool.defaultNewNoteTemplateId
        : remotePool.defaultNewNoteTemplateId;
    if (survivingById.has(alternate)) {
      chosenDefault = alternate;
    } else if (survivingById.has(BUILTIN_TEMPLATE_IDS.PAPER_READING)) {
      chosenDefault = BUILTIN_TEMPLATE_IDS.PAPER_READING;
    } else {
      chosenDefault =
        orderedTemplates[0]?.id ?? BUILTIN_TEMPLATE_IDS.PAPER_READING;
    }
  }

  // 5. Merge seeded built-in IDs so intentionally deleted built-ins don't re-seed
  const seededSet = new Set<string>([
    ...(localPool.seededBuiltinIds ?? []),
    ...(remotePool.seededBuiltinIds ?? []),
  ]);
  for (const tpl of orderedTemplates) {
    if (tpl.isBuiltin) {
      seededSet.add(tpl.id);
    }
  }

  const latestPoolUpdated =
    compareIso(remotePool.poolUpdatedAt, localPool.poolUpdatedAt) >= 0
      ? (remotePool.poolUpdatedAt ?? localPool.poolUpdatedAt)
      : (localPool.poolUpdatedAt ?? remotePool.poolUpdatedAt);

  const merged: TemplatePool = {
    schemaVersion: "1.0",
    defaultNewNoteTemplateId: chosenDefault,
    syncViaZotero: localPool.syncViaZotero,
    seededBuiltinIds: Array.from(seededSet).sort(),
    deletedTemplateIds:
      Object.keys(mergedTombstones).length > 0 ? mergedTombstones : undefined,
    defaultUpdatedAt,
    orderUpdatedAt,
    poolUpdatedAt: latestPoolUpdated,
    templates: orderedTemplates,
  };

  const mergedHash = computeTemplatePoolSyncHash(merged);
  return {
    merged,
    localChanged: mergedHash !== localHash,
    remoteNeedsUpdate: mergedHash !== remoteHash,
  };
}
