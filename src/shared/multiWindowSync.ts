import { sha256Hex } from "./crypto";

export type PeerNoteUpdateKind = "draft" | "saved" | "external";
export type NoteDeletionReason = "trashed" | "deleted";

export interface PeerNoteUpdate {
  noteId: number;
  html: string;
  rawHash: string;
  revisionHash: string;
  originInstanceId: string;
  kind: PeerNoteUpdateKind;
}

export interface NoteSyncParticipant {
  windowInstanceId: string;
  getNoteId(): number | null;
  onPeerNoteUpdate(update: PeerNoteUpdate): void;
  onNoteDeleted(noteId: number, reason: NoteDeletionReason): void;
  onNoteRestored?(noteId: number, html: string): void;
}

export interface MinimalTextChange {
  from: number;
  to: number;
  insert: string;
}

/**
 * Computes the minimal prefix/suffix text replacement between `oldText` and
 * `newText` in O(N) time so CodeMirror dispatches only the changed span,
 * preserving unaffected live-preview widgets, cursor mapping, and scroll
 * position in synced peer windows (REQ-17 AC2).
 */
export function computeMinimalTextChange(
  oldText: string,
  newText: string,
): MinimalTextChange | null {
  if (oldText === newText) {
    return null;
  }

  const oldLen = oldText.length;
  const newLen = newText.length;
  const minLen = Math.min(oldLen, newLen);

  let prefix = 0;
  while (
    prefix < minLen &&
    oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)
  ) {
    prefix += 1;
  }

  let oldEnd = oldLen;
  let newEnd = newLen;
  while (
    oldEnd > prefix &&
    newEnd > prefix &&
    oldText.charCodeAt(oldEnd - 1) === newText.charCodeAt(newEnd - 1)
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  return {
    from: prefix,
    to: oldEnd,
    insert: newText.slice(prefix, newEnd),
  };
}

interface RecentOriginWrite {
  originInstanceId: string;
  html: string;
  rawHash: string;
  revisionHash: string;
  expiresAt: number;
}

export interface MultiWindowNoteSyncHubOptions {
  /** How long a recent save echo from `originInstanceId` is suppressed (ms). Default 5000. */
  echoTtlMs?: number;
  now?: () => number;
}

export interface MultiWindowNoteSyncHub {
  register(participant: NoteSyncParticipant): () => void;
  getParticipantCount(): number;
  beginSave(
    noteId: number,
    originInstanceId: string,
    html: string,
    rawHash: string,
  ): void;
  endSave(noteId: number, originInstanceId: string, ok: boolean): void;
  publishLocalEdit(event: {
    noteId: number;
    html: string;
    rawHash: string;
    originInstanceId: string;
    kind: "draft" | "saved";
  }): void;
  handleNotifierEvent(
    event: "modify" | "refresh" | "trash" | "delete",
    noteId: number,
    readFreshItem: () => { deleted: boolean; html: string } | null,
  ): void;
  clear(): void;
}

const DEFAULT_ECHO_TTL_MS = 5000;
const MAX_RECENT_WRITES_PER_NOTE = 24;

/**
 * Pure multi-window note synchronization coordinator (REQ-17).
 *
 * - Tracks originating `windowInstanceId` across in-flight saves AND a bounded
 *   per-note revision history within a post-save TTL window so self-emitted
 *   `Zotero.Notifier` save echoes (including superseded in-flight saves while
 *   the user keeps typing) never loop back into the originating editor or
 *   revert peers to stale revisions (AC1).
 * - Immediately relays debounced local drafts (~200 ms) and saves from Window A
 *   to every peer window viewing the same `noteId`, keeping Window B synced
 *   well under the 500 ms latency target (AC2).
 * - Propagates `trash` / `delete` (and restore-from-Trash) notifications cleanly
 *   to every open window displaying that note (AC3).
 */
export function createMultiWindowNoteSyncHub(
  options: MultiWindowNoteSyncHubOptions = {},
): MultiWindowNoteSyncHub {
  const echoTtlMs = options.echoTtlMs ?? DEFAULT_ECHO_TTL_MS;
  const now = options.now ?? (() => Date.now());

  const participants = new Map<string, NoteSyncParticipant>();
  const inFlightWrites = new Map<number, Set<string>>();
  const recentWritesByNoteId = new Map<
    number,
    Map<string, RecentOriginWrite>
  >();
  const latestLocalRevisionByNoteId = new Map<
    number,
    { revisionHash: string; originInstanceId: string; expiresAt: number }
  >();
  const lastDeliveredByParticipant = new Map<
    string,
    { revisionHash: string; kind: PeerNoteUpdateKind }
  >();
  const deletedReasonByNoteId = new Map<number, NoteDeletionReason>();

  const deliverKey = (windowInstanceId: string, noteId: number): string =>
    `${windowInstanceId}:${noteId}`;

  const pruneRecentWrites = (
    noteId: number,
    currentTime: number,
  ): Map<string, RecentOriginWrite> | undefined => {
    const map = recentWritesByNoteId.get(noteId);
    if (!map) {
      return undefined;
    }
    for (const [rev, entry] of map.entries()) {
      if (currentTime > entry.expiresAt) {
        map.delete(rev);
      }
    }
    if (map.size === 0) {
      recentWritesByNoteId.delete(noteId);
      return undefined;
    }
    return map;
  };

  const recordRecentWrite = (
    noteId: number,
    originInstanceId: string,
    html: string,
    rawHash: string,
    updateLatest: boolean,
  ): string => {
    const currentTime = now();
    const revisionHash = sha256Hex(html);
    let noteWrites = pruneRecentWrites(noteId, currentTime);
    if (!noteWrites) {
      noteWrites = new Map<string, RecentOriginWrite>();
      recentWritesByNoteId.set(noteId, noteWrites);
    }
    // Re-insert so insertion order tracks recency for LRU eviction
    noteWrites.delete(revisionHash);
    noteWrites.set(revisionHash, {
      originInstanceId,
      html,
      rawHash,
      revisionHash,
      expiresAt: currentTime + echoTtlMs,
    });
    while (noteWrites.size > MAX_RECENT_WRITES_PER_NOTE) {
      const oldestKey = noteWrites.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      noteWrites.delete(oldestKey);
    }
    if (updateLatest) {
      latestLocalRevisionByNoteId.set(noteId, {
        revisionHash,
        originInstanceId,
        expiresAt: currentTime + echoTtlMs,
      });
    }
    lastDeliveredByParticipant.set(deliverKey(originInstanceId, noteId), {
      revisionHash,
      kind: "saved",
    });
    return revisionHash;
  };

  const relayToPeers = (update: PeerNoteUpdate): void => {
    for (const participant of participants.values()) {
      if (participant.windowInstanceId === update.originInstanceId) {
        continue;
      }
      if (participant.getNoteId() !== update.noteId) {
        continue;
      }
      const key = deliverKey(participant.windowInstanceId, update.noteId);
      const prev = lastDeliveredByParticipant.get(key);
      if (prev && prev.revisionHash === update.revisionHash) {
        // Allow a one-time "draft" -> "saved" upgrade so peer status pills
        // transition cleanly from "Live Sync" to "Synced", while deduplicating
        // repeated identical revisions and Zotero.Notifier echoes.
        if (
          prev.kind === update.kind ||
          prev.kind === "saved" ||
          prev.kind === "external"
        ) {
          continue;
        }
      }
      lastDeliveredByParticipant.set(key, {
        revisionHash: update.revisionHash,
        kind: update.kind,
      });
      participant.onPeerNoteUpdate(update);
    }
  };

  return {
    register(participant) {
      participants.set(participant.windowInstanceId, participant);
      return () => {
        if (participants.get(participant.windowInstanceId) === participant) {
          participants.delete(participant.windowInstanceId);
        }
        const prefix = `${participant.windowInstanceId}:`;
        for (const key of Array.from(lastDeliveredByParticipant.keys())) {
          if (key.startsWith(prefix)) {
            lastDeliveredByParticipant.delete(key);
          }
        }
      };
    },

    getParticipantCount() {
      return participants.size;
    },

    beginSave(noteId, originInstanceId, html, rawHash) {
      if (noteId <= 0) {
        return;
      }
      deletedReasonByNoteId.delete(noteId);
      let active = inFlightWrites.get(noteId);
      if (!active) {
        active = new Set<string>();
        inFlightWrites.set(noteId, active);
      }
      active.add(originInstanceId);
      const latest = latestLocalRevisionByNoteId.get(noteId);
      const hasNewerSameOrigin =
        latest !== undefined &&
        latest.originInstanceId === originInstanceId &&
        now() <= latest.expiresAt;
      recordRecentWrite(
        noteId,
        originInstanceId,
        html,
        rawHash,
        !hasNewerSameOrigin,
      );
    },

    endSave(noteId, originInstanceId, ok) {
      const active = inFlightWrites.get(noteId);
      if (active) {
        active.delete(originInstanceId);
        if (active.size === 0) {
          inFlightWrites.delete(noteId);
        }
      }
      if (!ok) {
        const latest = latestLocalRevisionByNoteId.get(noteId);
        if (latest && latest.originInstanceId === originInstanceId) {
          latestLocalRevisionByNoteId.delete(noteId);
        }
      }
    },

    publishLocalEdit({ noteId, html, rawHash, originInstanceId, kind }) {
      if (noteId <= 0) {
        return;
      }
      deletedReasonByNoteId.delete(noteId);
      const revisionHash = recordRecentWrite(
        noteId,
        originInstanceId,
        html,
        rawHash,
        true,
      );
      relayToPeers({
        noteId,
        html,
        rawHash,
        revisionHash,
        originInstanceId,
        kind,
      });
    },

    handleNotifierEvent(event, noteId, readFreshItem) {
      if (noteId <= 0) {
        return;
      }

      if (event === "trash" || event === "delete") {
        const reason: NoteDeletionReason =
          event === "trash" ? "trashed" : "deleted";
        const prevReason = deletedReasonByNoteId.get(noteId);
        recentWritesByNoteId.delete(noteId);
        latestLocalRevisionByNoteId.delete(noteId);
        if (prevReason === reason || prevReason === "deleted") {
          return;
        }
        deletedReasonByNoteId.set(noteId, reason);
        for (const participant of participants.values()) {
          if (participant.getNoteId() === noteId) {
            participant.onNoteDeleted(noteId, reason);
          }
        }
        return;
      }

      const fresh = readFreshItem();
      if (!fresh || fresh.deleted) {
        const reason: NoteDeletionReason = fresh ? "trashed" : "deleted";
        const prevReason = deletedReasonByNoteId.get(noteId);
        recentWritesByNoteId.delete(noteId);
        latestLocalRevisionByNoteId.delete(noteId);
        if (prevReason === reason || prevReason === "deleted") {
          return;
        }
        deletedReasonByNoteId.set(noteId, reason);
        for (const participant of participants.values()) {
          if (participant.getNoteId() === noteId) {
            participant.onNoteDeleted(noteId, reason);
          }
        }
        return;
      }

      if (deletedReasonByNoteId.has(noteId)) {
        deletedReasonByNoteId.delete(noteId);
        const restoredHash = sha256Hex(fresh.html);
        for (const participant of participants.values()) {
          if (participant.getNoteId() === noteId) {
            lastDeliveredByParticipant.set(
              deliverKey(participant.windowInstanceId, noteId),
              { revisionHash: restoredHash, kind: "external" },
            );
            participant.onNoteRestored?.(noteId, fresh.html);
          }
        }
        return;
      }

      const currentTime = now();
      const freshRevisionHash = sha256Hex(fresh.html);
      const noteWrites = pruneRecentWrites(noteId, currentTime);
      const matchedRecent = noteWrites?.get(freshRevisionHash);
      const latestLocal = latestLocalRevisionByNoteId.get(noteId);
      const isLatestValid =
        latestLocal !== undefined && currentTime <= latestLocal.expiresAt;
      if (latestLocal && !isLatestValid) {
        latestLocalRevisionByNoteId.delete(noteId);
      }

      if (matchedRecent) {
        // Ignore superseded save echoes when a newer local revision has already
        // been published by a Prism window (prevents reverting typing progress).
        if (
          isLatestValid &&
          latestLocal &&
          latestLocal.revisionHash !== freshRevisionHash
        ) {
          return;
        }
        // Self-emitted save echo: skip the originating window and any peer that
        // already received this exact revision via fast live draft/save relay.
        relayToPeers({
          noteId,
          html: fresh.html,
          rawHash: matchedRecent.rawHash,
          revisionHash: freshRevisionHash,
          originInstanceId: matchedRecent.originInstanceId,
          kind: "saved",
        });
        return;
      }

      // Genuine external modification (e.g. Zotero Sync or Native Editor)
      latestLocalRevisionByNoteId.delete(noteId);
      const activeWriters = inFlightWrites.get(noteId);
      for (const participant of participants.values()) {
        if (participant.getNoteId() !== noteId) {
          continue;
        }
        if (activeWriters?.has(participant.windowInstanceId)) {
          continue;
        }
        const key = deliverKey(participant.windowInstanceId, noteId);
        const prev = lastDeliveredByParticipant.get(key);
        if (
          prev &&
          prev.revisionHash === freshRevisionHash &&
          prev.kind !== "draft"
        ) {
          continue;
        }
        lastDeliveredByParticipant.set(key, {
          revisionHash: freshRevisionHash,
          kind: "external",
        });
        participant.onPeerNoteUpdate({
          noteId,
          html: fresh.html,
          rawHash: "",
          revisionHash: freshRevisionHash,
          originInstanceId: "zotero-external",
          kind: "external",
        });
      }
    },

    clear() {
      participants.clear();
      inFlightWrites.clear();
      recentWritesByNoteId.clear();
      latestLocalRevisionByNoteId.clear();
      lastDeliveredByParticipant.clear();
      deletedReasonByNoteId.clear();
    },
  };
}
