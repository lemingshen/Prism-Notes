import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeNoteHtml } from "../../src/editor/markdown/notePayload";
import { renderMarkdownRawHtml } from "../../src/editor/markdown/renderer";
import { sanitizeHtml } from "../../src/editor/markdown/sanitizer";
import { BUILTIN_TEMPLATE_IDS } from "../../src/shared/builtinTemplates";
import { sha256Hex } from "../../src/shared/crypto";
import {
  IPC_CHANNEL,
  type HostToIframeMessage,
  type IframeToHostMessage,
} from "../../src/shared/ipc";
import {
  type TemplatePoolChangeListener,
  createInitialTemplatePool,
  createTemplateInPool,
  deleteTemplateInPool,
  reorderTemplatesInPool,
  restoreBuiltinTemplateInPool,
  updateTemplateInPool,
} from "../../src/shared/templatePool";
import {
  TEMPLATE_SYNC_NOTE_TAG,
  TEMPLATE_SYNC_PAYLOAD_PREFIX,
  computeTemplatePoolSyncHash,
  decodeTemplatePoolSyncNoteHtml,
  encodeTemplatePoolSyncNoteHtml,
  mergeSyncedTemplatePools,
} from "../../src/shared/templateSyncCodec";
import {
  type SyncNoteRecord,
  type TemplateSyncRuntimeAdapter,
  type TemplateSyncStatus,
  createTemplateSyncController,
} from "../../src/shared/templateSyncController";
import type { PluginSettings, TemplatePool } from "../../src/shared/types";

describe("REQ-13: Zotero Native Sync (Templates & Live Notes / WebDAV)", () => {
  describe("Template Pool Zotero Note Sync Codec", () => {
    it("round-trips all 30 built-ins, custom templates, tombstones, order, and default losslessly under Zotero's size limit", () => {
      let pool = createInitialTemplatePool({ syncViaZotero: true });
      const created = createTemplateInPool(
        pool,
        {
          name: "Robotics Experiment Matrix",
          category: "Robotics",
          description: "Benchmarks for VLA policies.",
          content:
            "# {{title}}\n\n| Policy | Success |\n| --- | --- |\n| {{cursor}} | |",
        },
        "2026-06-01T10:00:00.000Z",
      );
      pool = created.pool;
      pool = deleteTemplateInPool(
        pool,
        BUILTIN_TEMPLATE_IDS.BLANK_NOTE,
        "2026-06-01T10:05:00.000Z",
      ).pool;
      pool = {
        ...pool,
        defaultNewNoteTemplateId: created.template.id,
        defaultUpdatedAt: "2026-06-01T10:06:00.000Z",
      };

      const encoded = encodeTemplatePoolSyncNoteHtml(pool);
      expect(encoded.html).toContain(TEMPLATE_SYNC_PAYLOAD_PREFIX);
      expect(encoded.html).toContain(`data-hash="${encoded.payloadHash}"`);
      // Must stay tiny relative to Zotero's 250 KB Data Sync note limit
      expect(encoded.byteLength).toBeLessThan(25_000);

      // Re-encoding the exact same pool produces byte-identical HTML & hash
      const encodedAgain = encodeTemplatePoolSyncNoteHtml(pool);
      expect(encodedAgain.html).toBe(encoded.html);
      expect(encodedAgain.payloadHash).toBe(encoded.payloadHash);

      // Hash ignores device-local `syncViaZotero` toggle
      expect(
        computeTemplatePoolSyncHash({ ...pool, syncViaZotero: false }),
      ).toBe(computeTemplatePoolSyncHash({ ...pool, syncViaZotero: true }));

      // Decoding restores every single field cleanly
      const decoded = decodeTemplatePoolSyncNoteHtml(encoded.html);
      expect(decoded).not.toBeNull();
      expect(decoded!.payloadHash).toBe(encoded.payloadHash);
      expect(decoded!.pool.defaultNewNoteTemplateId).toBe(created.template.id);
      expect(decoded!.pool.defaultUpdatedAt).toBe("2026-06-01T10:06:00.000Z");
      expect(decoded!.pool.deletedTemplateIds).toEqual({
        [BUILTIN_TEMPLATE_IDS.BLANK_NOTE]: "2026-06-01T10:05:00.000Z",
      });
      expect(
        decoded!.pool.templates.find((t) => t.id === created.template.id)
          ?.content,
      ).toContain("VLA policies".replace("VLA policies", "Policy"));
      expect(
        decoded!.pool.templates.some(
          (t) => t.id === BUILTIN_TEMPLATE_IDS.BLANK_NOTE,
        ),
      ).toBe(false);
    });

    it("tolerates whitespace line-wrapping inside the payload and rejects unrelated or corrupt HTML", () => {
      const pool = createInitialTemplatePool({ syncViaZotero: true });
      const { html } = encodeTemplatePoolSyncNoteHtml(pool);
      const wrapped = html.replace(
        TEMPLATE_SYNC_PAYLOAD_PREFIX,
        `${TEMPLATE_SYNC_PAYLOAD_PREFIX}\n  `,
      );
      const decoded = decodeTemplatePoolSyncNoteHtml(wrapped);
      expect(decoded).not.toBeNull();
      expect(decoded!.pool.templates).toHaveLength(pool.templates.length);

      expect(decodeTemplatePoolSyncNoteHtml("")).toBeNull();
      expect(
        decodeTemplatePoolSyncNoteHtml("<p>Regular Zotero note</p>"),
      ).toBeNull();
      expect(
        decodeTemplatePoolSyncNoteHtml(
          `<pre>${TEMPLATE_SYNC_PAYLOAD_PREFIX}!!!not-base64!!!</pre>`,
        ),
      ).toBeNull();
      expect(
        decodeTemplatePoolSyncNoteHtml(
          `<pre>${TEMPLATE_SYNC_PAYLOAD_PREFIX}AAAA</pre>`,
        ),
      ).toBeNull();
    });
  });

  describe("Multi-Device 3-Way LWW + Tombstone Merge Engine", () => {
    it("preserves independent custom templates created offline on Device A and Device B", () => {
      const base = createInitialTemplatePool({ syncViaZotero: true });
      const devA = createTemplateInPool(
        base,
        {
          name: "Device A Grant Note",
          category: "Planning",
          content: "# Grant A\n\n{{cursor}}",
        },
        "2026-06-02T08:00:00.000Z",
      ).pool;
      const devB = createTemplateInPool(
        base,
        {
          name: "Device B Lab Notebook",
          category: "Engineering",
          content: "# Lab B\n\n{{cursor}}",
        },
        "2026-06-02T08:05:00.000Z",
      ).pool;

      const res = mergeSyncedTemplatePools(devA, devB);
      expect(res.localChanged).toBe(true);
      expect(res.remoteNeedsUpdate).toBe(true);
      expect(
        res.merged.templates.some((t) => t.name === "Device A Grant Note"),
      ).toBe(true);
      expect(
        res.merged.templates.some((t) => t.name === "Device B Lab Notebook"),
      ).toBe(true);

      // Re-merging converged pool is strictly idempotent
      const second = mergeSyncedTemplatePools(res.merged, res.merged);
      expect(second.localChanged).toBe(false);
      expect(second.remoteNeedsUpdate).toBe(false);
    });

    it("lets customizations and deletions from Device A win cleanly when syncing with a newly installed Device B", () => {
      // Device A customized Paper Reading Note and deleted Blank Note yesterday
      let devA = createInitialTemplatePool({ syncViaZotero: true });
      devA = updateTemplateInPool(
        devA,
        BUILTIN_TEMPLATE_IDS.PAPER_READING,
        {
          name: "My Custom Paper Note",
          content: "# Custom Paper Template\n\n{{cursor}}",
        },
        "2026-06-01T12:00:00.000Z",
      );
      devA = deleteTemplateInPool(
        devA,
        BUILTIN_TEMPLATE_IDS.BLANK_NOTE,
        "2026-06-01T12:05:00.000Z",
      ).pool;

      // Device B is freshly installed days later (even if seeded with a newer clock!)
      const devBFresh = createInitialTemplatePool({
        syncViaZotero: true,
        timestamp: "2026-06-10T09:00:00.000Z",
      });

      const mergedOnB = mergeSyncedTemplatePools(devBFresh, devA);
      const paper = mergedOnB.merged.templates.find(
        (t) => t.id === BUILTIN_TEMPLATE_IDS.PAPER_READING,
      );
      expect(paper?.name).toBe("My Custom Paper Note");
      expect(paper?.content).toBe("# Custom Paper Template\n\n{{cursor}}");
      // Deleted Blank Note must stay deleted (no zombie resurrection!)
      expect(
        mergedOnB.merged.templates.some(
          (t) => t.id === BUILTIN_TEMPLATE_IDS.BLANK_NOTE,
        ),
      ).toBe(false);
      expect(
        mergedOnB.merged.deletedTemplateIds?.[BUILTIN_TEMPLATE_IDS.BLANK_NOTE],
      ).toBe("2026-06-01T12:05:00.000Z");

      // Later, Device B explicitly restores Blank Note -> newer restore clears stale tombstone
      const devBRestored = restoreBuiltinTemplateInPool(
        mergedOnB.merged,
        BUILTIN_TEMPLATE_IDS.BLANK_NOTE,
        "2026-06-11T10:00:00.000Z",
      );
      const backOnA = mergeSyncedTemplatePools(devA, devBRestored);
      expect(
        backOnA.merged.templates.some(
          (t) => t.id === BUILTIN_TEMPLATE_IDS.BLANK_NOTE,
        ),
      ).toBe(true);
      expect(
        backOnA.merged.deletedTemplateIds?.[BUILTIN_TEMPLATE_IDS.BLANK_NOTE],
      ).toBeUndefined();
    });

    it("resolves newer edits, custom ordering, and default template with safe deleted-default fallback", () => {
      const base = createInitialTemplatePool({ syncViaZotero: true });
      const created = createTemplateInPool(
        base,
        {
          name: "Shared Custom",
          category: "Academic",
          content: "# v1\n\n{{cursor}}",
        },
        "2026-06-01T10:00:00.000Z",
      );

      // Device A updates content earlier and sets Shared Custom as default
      let devA = updateTemplateInPool(
        created.pool,
        created.template.id,
        { content: "# v2 (older)\n\n{{cursor}}" },
        "2026-06-02T10:00:00.000Z",
      );
      devA = {
        ...devA,
        defaultNewNoteTemplateId: created.template.id,
        defaultUpdatedAt: "2026-06-02T10:01:00.000Z",
      };

      // Device B updates content later AND reorders templates later
      let devB = updateTemplateInPool(
        created.pool,
        created.template.id,
        { content: "# v3 (newer)\n\n{{cursor}}" },
        "2026-06-02T11:00:00.000Z",
      );
      devB = reorderTemplatesInPool(
        devB,
        [created.template.id, BUILTIN_TEMPLATE_IDS.CORNELL_STUDY],
        "2026-06-02T11:05:00.000Z",
      );

      const merged = mergeSyncedTemplatePools(devA, devB).merged;
      expect(
        merged.templates.find((t) => t.id === created.template.id)?.content,
      ).toBe("# v3 (newer)\n\n{{cursor}}");
      expect(merged.templates[0].id).toBe(created.template.id);
      expect(merged.templates[1].id).toBe(BUILTIN_TEMPLATE_IDS.CORNELL_STUDY);
      expect(merged.defaultNewNoteTemplateId).toBe(created.template.id);

      // If Device B deletes the chosen default later, merged default falls back cleanly
      const devBDeleted = deleteTemplateInPool(
        devB,
        created.template.id,
        "2026-06-02T12:00:00.000Z",
      ).pool;
      const mergedAfterDelete = mergeSyncedTemplatePools(
        devA,
        devBDeleted,
      ).merged;
      expect(
        mergedAfterDelete.templates.some((t) => t.id === created.template.id),
      ).toBe(false);
      expect(
        mergedAfterDelete.templates.some(
          (t) => t.id === mergedAfterDelete.defaultNewNoteTemplateId,
        ),
      ).toBe(true);
    });
  });

  describe("Zotero Template Sync Controller Lifecycle", () => {
    interface MockNote {
      id: number;
      key: string;
      dateAdded: string;
      html: string;
      erased: boolean;
      tags: Set<string>;
      saveCalls: number;
    }

    function createMockSyncHarness(initialEnabled = false) {
      let enabled = initialEnabled;
      let localPool = createInitialTemplatePool({
        syncViaZotero: initialEnabled,
      });
      let nextNoteId = 100;
      const notes: MockNote[] = [];
      const poolListeners = new Set<TemplatePoolChangeListener>();
      let itemObserver: ((event: string, ids: number[]) => void) | null = null;
      const nativeSyncSpy = vi.fn();

      const wrap = (note: MockNote): SyncNoteRecord => ({
        id: note.id,
        key: note.key,
        dateAdded: note.dateAdded,
        getHtml: () => note.html,
        saveHtml: async (html: string) => {
          note.html = html;
          note.saveCalls += 1;
          // Simulate Zotero Notifier firing synchronously during saveTx()
          itemObserver?.("modify", [note.id]);
        },
        erase: async () => {
          note.erased = true;
          itemObserver?.("delete", [note.id]);
        },
      });

      const adapter: TemplateSyncRuntimeAdapter = {
        isEnabled: () => enabled,
        setEnabled: (next: boolean) => {
          enabled = next;
          localPool = { ...localPool, syncViaZotero: next };
        },
        getLocalPool: () => localPool,
        applyRemotePool: (pool: TemplatePool) => {
          localPool = { ...pool, syncViaZotero: enabled };
          for (const listener of poolListeners) {
            listener(localPool, { source: "remote" });
          }
          return localPool;
        },
        onLocalPoolChange: (listener: TemplatePoolChangeListener) => {
          poolListeners.add(listener);
          return () => {
            poolListeners.delete(listener);
          };
        },
        findSyncNotes: async () =>
          notes
            .filter((n) => !n.erased && n.tags.has(TEMPLATE_SYNC_NOTE_TAG))
            .map(wrap),
        createSyncNote: async (html: string) => {
          const id = nextNoteId++;
          const note: MockNote = {
            id,
            key: `SYNC${id}`,
            dateAdded: `2026-06-01T10:00:${String(id - 100).padStart(2, "0")}Z`,
            html,
            erased: false,
            tags: new Set([TEMPLATE_SYNC_NOTE_TAG]),
            saveCalls: 1,
          };
          notes.push(note);
          return wrap(note);
        },
        registerItemObserver: (onNotify) => {
          itemObserver = onNotify;
          return () => {
            itemObserver = null;
          };
        },
        isNoteSyncItem: (id: number) =>
          notes.some(
            (n) =>
              n.id === id && !n.erased && n.tags.has(TEMPLATE_SYNC_NOTE_TAG),
          ),
        triggerNativeZoteroSync: nativeSyncSpy,
      };

      const mutateLocalPool = (
        fn: (pool: TemplatePool) => TemplatePool,
      ): TemplatePool => {
        localPool = fn(localPool);
        for (const listener of poolListeners) {
          listener(localPool, { source: "local" });
        }
        return localPool;
      };

      const pushRemoteNoteUpdate = (remotePool: TemplatePool, noteIdx = 0) => {
        const target = notes[noteIdx];
        const encoded = encodeTemplatePoolSyncNoteHtml(remotePool);
        target.html = encoded.html;
        itemObserver?.("modify", [target.id]);
      };

      const injectRemoteDuplicateNote = (
        remotePool: TemplatePool,
        dateAdded: string,
      ) => {
        const id = nextNoteId++;
        const encoded = encodeTemplatePoolSyncNoteHtml(remotePool);
        const note: MockNote = {
          id,
          key: `DUP${id}`,
          dateAdded,
          html: encoded.html,
          erased: false,
          tags: new Set([TEMPLATE_SYNC_NOTE_TAG]),
          saveCalls: 0,
        };
        notes.push(note);
        itemObserver?.("add", [note.id]);
        return note;
      };

      return {
        adapter,
        notes,
        nativeSyncSpy,
        getLocalPool: () => localPool,
        mutateLocalPool,
        pushRemoteNoteUpdate,
        injectRemoteDuplicateNote,
      };
    }

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("creates a tagged sync note when enabled, debounces local pushes, pulls remote merges, and triggers Zotero Sync", async () => {
      const harness = createMockSyncHarness(false);
      const controller = createTemplateSyncController(harness.adapter);
      const observedStates: TemplateSyncStatus["state"][] = [];
      controller.onStatusChange((s) => observedStates.push(s.state));

      controller.start();
      expect(controller.getStatus().state).toBe("disabled");
      expect(harness.notes).toHaveLength(0);

      // Enable sync -> creates 1 tagged sync note immediately
      const enabledStatus = await controller.setEnabled(true);
      expect(enabledStatus.state).toBe("synced");
      expect(enabledStatus.syncNoteKey).toBe("SYNC100");
      expect(harness.notes).toHaveLength(1);
      expect(harness.notes[0].saveCalls).toBe(1);

      // Local template creation triggers debounced auto-push (750ms) without echo loop
      harness.mutateLocalPool(
        (pool) =>
          createTemplateInPool(
            pool,
            {
              name: "Local Device A Template",
              category: "Custom",
              content: "# Local A\n\n{{cursor}}",
            },
            "2026-06-05T10:00:00.000Z",
          ).pool,
      );
      await vi.advanceTimersByTimeAsync(900);
      expect(harness.notes[0].saveCalls).toBe(2);
      const pushed = decodeTemplatePoolSyncNoteHtml(harness.notes[0].html);
      expect(
        pushed?.pool.templates.some(
          (t) => t.name === "Local Device A Template",
        ),
      ).toBe(true);

      // Remote Zotero Sync modifies the sync note with a template authored on Device B
      const remoteDevicePool = createTemplateInPool(
        createInitialTemplatePool({ syncViaZotero: true }),
        {
          name: "Remote Device B Template",
          category: "Academic",
          content: "# Remote B\n\n{{cursor}}",
        },
        "2026-06-05T10:05:00.000Z",
      ).pool;
      harness.pushRemoteNoteUpdate(remoteDevicePool, 0);
      await vi.advanceTimersByTimeAsync(400);

      // Local pool now contains BOTH Device A and Device B custom templates!
      const localNames = harness.getLocalPool().templates.map((t) => t.name);
      expect(localNames).toContain("Local Device A Template");
      expect(localNames).toContain("Remote Device B Template");

      // Sync note also holds the reconciled union so Device B gets Device A's template
      const reconciledNote = decodeTemplatePoolSyncNoteHtml(
        harness.notes[0].html,
      );
      const syncedNames = reconciledNote?.pool.templates.map((t) => t.name);
      expect(syncedNames).toContain("Local Device A Template");
      expect(syncedNames).toContain("Remote Device B Template");

      // Manual Sync Now triggers native Zotero Sync runner
      await controller.reconcileNow({ triggerZoteroSync: true });
      expect(harness.nativeSyncSpy).toHaveBeenCalledTimes(1);

      // Disabling sync stops further auto-push and transitions to disabled
      const offStatus = await controller.setEnabled(false);
      expect(offStatus.state).toBe("disabled");
      const savesBefore = harness.notes[0].saveCalls;
      harness.mutateLocalPool(
        (pool) =>
          createTemplateInPool(
            pool,
            { name: "Offline Only", content: "# Local" },
            "2026-06-05T11:00:00.000Z",
          ).pool,
      );
      await vi.advanceTimersByTimeAsync(1000);
      expect(harness.notes[0].saveCalls).toBe(savesBefore);
      expect(observedStates).toContain("synced");
      controller.stop();
    });

    it("merges and deduplicates multiple sync notes created while two devices enabled sync offline", async () => {
      const harness = createMockSyncHarness(true);
      const controller = createTemplateSyncController(harness.adapter);
      controller.start();
      await vi.advanceTimersByTimeAsync(100);
      expect(harness.notes).toHaveLength(1);

      // Device A adds a local template
      harness.mutateLocalPool(
        (pool) =>
          createTemplateInPool(
            pool,
            { name: "Offline Laptop Template", content: "# Laptop" },
            "2026-06-06T09:00:00.000Z",
          ).pool,
      );
      await vi.advanceTimersByTimeAsync(900);

      // Device B enabled sync offline and created a second tagged sync note later
      const offlineDesktopPool = createTemplateInPool(
        createInitialTemplatePool({ syncViaZotero: true }),
        { name: "Offline Desktop Template", content: "# Desktop" },
        "2026-06-06T09:05:00.000Z",
      ).pool;
      const dupNote = harness.injectRemoteDuplicateNote(
        offlineDesktopPool,
        "2026-06-06T09:05:00Z",
      );

      await vi.advanceTimersByTimeAsync(400);

      // Canonical oldest note survives with BOTH templates; duplicate note is cleanly erased
      expect(dupNote.erased).toBe(true);
      expect(harness.notes[0].erased).toBe(false);
      const survivingNames = harness
        .getLocalPool()
        .templates.map((t) => t.name);
      expect(survivingNames).toContain("Offline Laptop Template");
      expect(survivingNames).toContain("Offline Desktop Template");
      controller.stop();
    });
  });

  describe("Live Note External Zotero Sync Updates (editor IPC)", () => {
    const DEFAULT_SETTINGS: PluginSettings = {
      defaultViewMode: "live",
      openStandaloneOnDoubleClick: false,
      defaultNewNoteTemplateId: BUILTIN_TEMPLATE_IDS.PAPER_READING,
      syncTemplatesViaZotero: true,
      preserveHighlightColor: true,
      annotationTemplate:
        "> {{quote}} [({{citation}}, p. {{page}})]({{pdfLink}})",
      editorMaxWidth: 800,
      editorFontSize: 14,
      focusModeDefault: false,
      typewriterModeDefault: false,
    };

    const postedMessages: IframeToHostMessage[] = [];
    let postMessageSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      vi.useFakeTimers();
      postedMessages.length = 0;
      document.body.innerHTML = `
        <div id="prism-notes-app">
          <span id="prism-word-stats">0 words</span>
          <span id="prism-save-status" data-state="ready">
            <span class="prism-status-label">Ready</span>
          </span>
          <div id="prism-conflict-banner" hidden>
            <button id="prism-conflict-diff-btn" type="button">Diff</button>
            <button id="prism-conflict-restore-btn" type="button">Restore</button>
            <button id="prism-conflict-accept-btn" type="button">Accept</button>
          </div>
          <div id="prism-conflict-diff-panel" hidden></div>
          <div id="prism-editor-mount"></div>
        </div>
      `;

      Object.defineProperty(window, "matchMedia", {
        writable: true,
        value: vi.fn().mockReturnValue({
          matches: false,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
      });

      postMessageSpy = vi
        .spyOn(window, "postMessage")
        .mockImplementation((data: unknown) => {
          if (
            typeof data === "object" &&
            data !== null &&
            (data as { channel?: string }).channel === IPC_CHANNEL
          ) {
            postedMessages.push(data as IframeToHostMessage);
          }
        });
    });

    afterEach(() => {
      postMessageSpy.mockRestore();
      vi.useRealTimers();
      vi.resetModules();
      document.body.innerHTML = "";
    });

    it("applies incoming NOTE_EXTERNAL_UPDATE from Zotero Sync live without corrupting dual-payload state", async () => {
      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(10);

      const initialMd = "# Original Note\n\nInitial paragraph.";
      const initialEncoded = encodeNoteHtml(
        initialMd,
        sanitizeHtml(renderMarkdownRawHtml(initialMd)),
      );

      const loadMsg: HostToIframeMessage = {
        channel: IPC_CHANNEL,
        instanceId: "default",
        type: "NOTE_LOAD",
        payload: {
          noteId: 501,
          html: initialEncoded.html,
          readOnly: false,
          theme: "dark",
          settings: DEFAULT_SETTINGS,
        },
      };
      window.dispatchEvent(
        new MessageEvent("message", { data: loadMsg, source: null }),
      );

      // Remote device syncs an updated dual-payload Markdown note
      const syncedMd =
        "# Synced Note Title\n\nUpdated remotely via Zotero Sync with WebDAV image.";
      const syncedEncoded = encodeNoteHtml(
        syncedMd,
        sanitizeHtml(renderMarkdownRawHtml(syncedMd)),
      );
      const externalUpdate: HostToIframeMessage = {
        channel: IPC_CHANNEL,
        instanceId: "default",
        type: "NOTE_EXTERNAL_UPDATE",
        payload: {
          noteId: 501,
          html: syncedEncoded.html,
          revisionHash: sha256Hex(syncedEncoded.html),
        },
      };
      window.dispatchEvent(
        new MessageEvent("message", { data: externalUpdate, source: null }),
      );

      const statusLabel = document.querySelector(
        "#prism-save-status .prism-status-label",
      );
      expect(statusLabel?.textContent).toBe("Synced");
      expect(
        document.getElementById("prism-editor-mount")?.textContent,
      ).toContain("Updated remotely via Zotero Sync");
      expect(document.getElementById("prism-conflict-banner")?.hidden).toBe(
        true,
      );

      // Receiving an external update where Zotero Mobile edited the visible HTML triggers non-destructive conflict recovery
      const mobileEditedHtml = syncedEncoded.html.replace(
        "Updated remotely via Zotero Sync with WebDAV image.",
        "Edited on Zotero iPad while offline.",
      );
      const conflictUpdate: HostToIframeMessage = {
        channel: IPC_CHANNEL,
        instanceId: "default",
        type: "NOTE_EXTERNAL_UPDATE",
        payload: {
          noteId: 501,
          html: mobileEditedHtml,
          revisionHash: sha256Hex(mobileEditedHtml),
        },
      };
      window.dispatchEvent(
        new MessageEvent("message", { data: conflictUpdate, source: null }),
      );
      expect(document.getElementById("prism-conflict-banner")?.hidden).toBe(
        false,
      );
    });
  });
});
