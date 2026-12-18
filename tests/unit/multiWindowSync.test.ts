import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import { encodeNoteHtml } from "../../src/editor/markdown/notePayload";
import { renderMarkdownRawHtml } from "../../src/editor/markdown/renderer";
import { sanitizeHtml } from "../../src/editor/markdown/sanitizer";
import { BUILTIN_TEMPLATE_IDS } from "../../src/shared/builtinTemplates";
import {
  IPC_CHANNEL,
  isHostToIframeMessage,
  isIframeToHostMessage,
  type HostToIframeMessage,
  type IframeToHostMessage,
} from "../../src/shared/ipc";
import {
  computeMinimalTextChange,
  createMultiWindowNoteSyncHub,
  type NoteDeletionReason,
  type PeerNoteUpdate,
} from "../../src/shared/multiWindowSync";
import type { PluginSettings } from "../../src/shared/types";

const DEFAULT_SETTINGS: PluginSettings = {
  defaultViewMode: "live",
  openStandaloneOnDoubleClick: false,
  defaultNewNoteTemplateId: BUILTIN_TEMPLATE_IDS.PAPER_READING,
  syncTemplatesViaZotero: false,
  preserveHighlightColor: true,
  annotationTemplate: "> {{quote}}",
  editorMaxWidth: 840,
  editorFontSize: 15,
  focusModeDefault: false,
  typewriterModeDefault: false,
};

function makeEncodedNote(markdown: string): { html: string; rawHash: string } {
  return encodeNoteHtml(
    markdown,
    sanitizeHtml(renderMarkdownRawHtml(markdown)),
  );
}

describe("REQ-17: Multi-Window Real-Time State Synchronization", () => {
  describe("computeMinimalTextChange", () => {
    it("returns null for identical strings", () => {
      expect(computeMinimalTextChange("hello world", "hello world")).toBeNull();
      expect(computeMinimalTextChange("", "")).toBeNull();
    });

    it("computes minimal prefix/suffix span for middle, prefix, and suffix edits", () => {
      const mid = computeMinimalTextChange(
        "# Title\n\nHello world!\n\nFooter",
        "# Title\n\nHello Prism world!\n\nFooter",
      );
      expect(mid).toEqual({
        from: 15,
        to: 15,
        insert: "Prism ",
      });

      const del = computeMinimalTextChange("alpha beta gamma", "alpha gamma");
      expect(del).toEqual({
        from: 6,
        to: 11,
        insert: "",
      });

      const append = computeMinimalTextChange("Line 1", "Line 1\nLine 2");
      expect(append).toEqual({
        from: 6,
        to: 6,
        insert: "\nLine 2",
      });

      const cjk = computeMinimalTextChange(
        "研究笔记：第一段",
        "研究笔记：修订第一段",
      );
      expect(cjk).toEqual({
        from: 5,
        to: 5,
        insert: "修订",
      });
    });
  });

  describe("createMultiWindowNoteSyncHub (AC1, AC2, AC3)", () => {
    it("relays local drafts and saves to peer windows while never echoing back to origin (AC1 & AC2)", () => {
      let clock = 1000;
      const hub = createMultiWindowNoteSyncHub({
        echoTtlMs: 5000,
        now: () => clock,
      });

      const updatesA: PeerNoteUpdate[] = [];
      const updatesB: PeerNoteUpdate[] = [];
      const updatesOtherNote: PeerNoteUpdate[] = [];

      const unsubA = hub.register({
        windowInstanceId: "win-a",
        getNoteId: () => 42,
        onPeerNoteUpdate: (u) => updatesA.push(u),
        onNoteDeleted: vi.fn(),
      });
      const unsubB = hub.register({
        windowInstanceId: "win-b",
        getNoteId: () => 42,
        onPeerNoteUpdate: (u) => updatesB.push(u),
        onNoteDeleted: vi.fn(),
      });
      const unsubC = hub.register({
        windowInstanceId: "win-c",
        getNoteId: () => 99,
        onPeerNoteUpdate: (u) => updatesOtherNote.push(u),
        onNoteDeleted: vi.fn(),
      });

      expect(hub.getParticipantCount()).toBe(3);

      // 1. Window A types draft H1 -> Window B receives immediately, A & C do not
      const h1 = makeEncodedNote("# Note 42\n\nEdit from Window A");
      hub.publishLocalEdit({
        noteId: 42,
        html: h1.html,
        rawHash: h1.rawHash,
        originInstanceId: "win-a",
        kind: "draft",
      });

      expect(updatesA).toHaveLength(0);
      expect(updatesOtherNote).toHaveLength(0);
      expect(updatesB).toHaveLength(1);
      expect(updatesB[0].originInstanceId).toBe("win-a");
      expect(updatesB[0].kind).toBe("draft");
      expect(updatesB[0].html).toBe(h1.html);

      // 2. Window A persists H1 to SQLite -> Zotero.Notifier fires "modify"
      hub.beginSave(42, "win-a", h1.html, h1.rawHash);
      hub.handleNotifierEvent("modify", 42, () => ({
        deleted: false,
        html: h1.html,
      }));
      hub.endSave(42, "win-a", true);

      // Async echo arriving slightly after endSave (within TTL) is also ignored
      clock += 120;
      hub.handleNotifierEvent("modify", 42, () => ({
        deleted: false,
        html: h1.html,
      }));

      expect(updatesA).toHaveLength(0);
      // Window B receives a single "draft" -> "saved" upgrade confirmation;
      // the duplicate async echo after endSave is deduplicated.
      expect(updatesB).toHaveLength(2);
      expect(updatesB[1].kind).toBe("saved");

      // 3. Bidirectional sync: Window B edits H2 -> Window A receives immediately
      const h2 = makeEncodedNote("# Note 42\n\nReply from Window B");
      hub.publishLocalEdit({
        noteId: 42,
        html: h2.html,
        rawHash: h2.rawHash,
        originInstanceId: "win-b",
        kind: "draft",
      });

      expect(updatesB).toHaveLength(2);
      expect(updatesA).toHaveLength(1);
      expect(updatesA[0].originInstanceId).toBe("win-b");
      expect(updatesA[0].html).toBe(h2.html);

      // 4. Unsubscribing Window B stops further deliveries
      unsubB();
      expect(hub.getParticipantCount()).toBe(2);
      const h3 = makeEncodedNote("# Note 42\n\nAfter B closed");
      hub.publishLocalEdit({
        noteId: 42,
        html: h3.html,
        rawHash: h3.rawHash,
        originInstanceId: "win-a",
        kind: "saved",
      });
      expect(updatesB).toHaveLength(2);

      unsubA();
      unsubC();
      expect(hub.getParticipantCount()).toBe(0);
    });

    it("ignores superseded in-flight save echoes when user keeps typing newer drafts (AC1)", () => {
      let clock = 5000;
      const hub = createMultiWindowNoteSyncHub({
        echoTtlMs: 5000,
        now: () => clock,
      });

      const updatesA: PeerNoteUpdate[] = [];
      const updatesB: PeerNoteUpdate[] = [];

      hub.register({
        windowInstanceId: "win-a",
        getNoteId: () => 7,
        onPeerNoteUpdate: (u) => updatesA.push(u),
        onNoteDeleted: vi.fn(),
      });
      hub.register({
        windowInstanceId: "win-b",
        getNoteId: () => 7,
        onPeerNoteUpdate: (u) => updatesB.push(u),
        onNoteDeleted: vi.fn(),
      });

      const h1 = makeEncodedNote("Version 1");
      const h2 = makeEncodedNote("Version 1 + extra typing");

      // Window A publishes H1, begins saving H1
      hub.publishLocalEdit({
        noteId: 7,
        html: h1.html,
        rawHash: h1.rawHash,
        originInstanceId: "win-a",
        kind: "draft",
      });
      hub.beginSave(7, "win-a", h1.html, h1.rawHash);

      // While H1 saveTx is running, user types H2 -> published to Window B
      clock += 200;
      hub.publishLocalEdit({
        noteId: 7,
        html: h2.html,
        rawHash: h2.rawHash,
        originInstanceId: "win-a",
        kind: "draft",
      });
      expect(updatesB).toHaveLength(2);
      expect(updatesB[1].html).toBe(h2.html);

      // H1 finishes saving and Zotero.Notifier fires asynchronously AFTER endSave
      hub.endSave(7, "win-a", true);
      clock += 25;
      hub.handleNotifierEvent("modify", 7, () => ({
        deleted: false,
        html: h1.html,
      }));

      // Stale H1 echo must NEVER revert Window A or Window B back to H1!
      expect(updatesA).toHaveLength(0);
      expect(updatesB).toHaveLength(2);
    });

    it("broadcasts genuine external Zotero Sync / Native edits to all open windows", () => {
      let clock = 1000;
      const hub = createMultiWindowNoteSyncHub({
        echoTtlMs: 5000,
        now: () => clock,
      });

      const updatesA: PeerNoteUpdate[] = [];
      const updatesB: PeerNoteUpdate[] = [];

      hub.register({
        windowInstanceId: "win-a",
        getNoteId: () => 55,
        onPeerNoteUpdate: (u) => updatesA.push(u),
        onNoteDeleted: vi.fn(),
      });
      hub.register({
        windowInstanceId: "win-b",
        getNoteId: () => 55,
        onPeerNoteUpdate: (u) => updatesB.push(u),
        onNoteDeleted: vi.fn(),
      });

      const externalHtml = "<p>Edited on Zotero iPad</p>";
      hub.handleNotifierEvent("modify", 55, () => ({
        deleted: false,
        html: externalHtml,
      }));

      expect(updatesA).toHaveLength(1);
      expect(updatesB).toHaveLength(1);
      expect(updatesA[0].kind).toBe("external");
      expect(updatesA[0].originInstanceId).toBe("zotero-external");
      expect(updatesB[0].html).toBe(externalHtml);

      // Duplicate refresh with same HTML is deduplicated
      clock += 100;
      hub.handleNotifierEvent("refresh", 55, () => ({
        deleted: false,
        html: externalHtml,
      }));
      expect(updatesA).toHaveLength(1);
      expect(updatesB).toHaveLength(1);
    });

    it("notifies open windows on trash, delete, and restore-from-Trash (AC3)", () => {
      const hub = createMultiWindowNoteSyncHub();
      const deletedEvents: Array<{
        noteId: number;
        reason: NoteDeletionReason;
      }> = [];
      const restoredEvents: Array<{ noteId: number; html: string }> = [];

      hub.register({
        windowInstanceId: "standalone-88",
        getNoteId: () => 88,
        onPeerNoteUpdate: vi.fn(),
        onNoteDeleted: (noteId, reason) =>
          deletedEvents.push({ noteId, reason }),
        onNoteRestored: (noteId, html) => restoredEvents.push({ noteId, html }),
      });

      // Zotero Trash triggers BOTH modify (deleted: true) and trash — deduplicated to one notification
      hub.handleNotifierEvent("modify", 88, () => ({
        deleted: true,
        html: "<p>Moved to trash</p>",
      }));
      hub.handleNotifierEvent("trash", 88, () => ({
        deleted: true,
        html: "<p>Moved to trash</p>",
      }));
      expect(deletedEvents).toEqual([{ noteId: 88, reason: "trashed" }]);

      // Emptying Trash while open escalates reason from "trashed" -> "deleted"
      hub.handleNotifierEvent("delete", 88, () => null);
      expect(deletedEvents).toEqual([
        { noteId: 88, reason: "trashed" },
        { noteId: 88, reason: "deleted" },
      ]);

      // Restoring from Trash triggers modify with deleted: false
      hub.handleNotifierEvent("modify", 88, () => ({
        deleted: false,
        html: "<p>Restored content</p>",
      }));
      expect(restoredEvents).toEqual([
        { noteId: 88, html: "<p>Restored content</p>" },
      ]);
    });
  });

  describe("IPC message schema validation for REQ-17", () => {
    it("validates NOTE_EXTERNAL_UPDATE origin/kind, NOTE_DELETED reason, NOTE_RESTORED, EXPORT_NOTE_MARKDOWN, and CLOSE_STANDALONE_WINDOW", () => {
      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-b",
            type: "NOTE_EXTERNAL_UPDATE",
            payload: {
              noteId: 12,
              html: "<p>hi</p>",
              revisionHash: "abc123",
              originInstanceId: "win-a",
              kind: "draft",
            },
          },
          "win-b",
        ),
      ).toBe(true);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-b",
            type: "NOTE_EXTERNAL_UPDATE",
            payload: {
              noteId: 12,
              html: "<p>hi</p>",
              revisionHash: "abc123",
              kind: "invalid-kind",
            },
          },
          "win-b",
        ),
      ).toBe(false);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-b",
            type: "NOTE_DELETED",
            payload: { noteId: 12, reason: "trashed" },
          },
          "win-b",
        ),
      ).toBe(true);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-b",
            type: "NOTE_RESTORED",
            payload: { noteId: 12, html: "<p>Back</p>", readOnly: false },
          },
          "win-b",
        ),
      ).toBe(true);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-b",
            type: "CLOSE_STANDALONE_WINDOW",
            payload: { noteId: 12 },
          },
          "win-b",
        ),
      ).toBe(true);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-b",
            type: "EXPORT_NOTE_MARKDOWN",
            payload: {
              noteId: 12,
              title: "My Note",
              markdown: "# My Note\n\nContent",
            },
          },
          "win-b",
        ),
      ).toBe(true);
    });
  });

  describe("CodeMirrorEditorAdapter scroll-safe minimal-diff updates (AC2)", () => {
    let container: HTMLDivElement;
    let adapter: CodeMirrorEditorAdapter;

    beforeEach(async () => {
      container = document.createElement("div");
      document.body.appendChild(container);
      adapter = new CodeMirrorEditorAdapter();
      await adapter.mount(container, { mode: "live", theme: "light" });
    });

    afterEach(() => {
      adapter.destroy();
      container.remove();
      vi.useRealTimers();
    });

    it("preserves scrollTop on unfocused buffer updates and never unfolds raw Markdown blocks", async () => {
      vi.useFakeTimers();
      const initial = [
        "# Heading One",
        "",
        "Paragraph one with **bold** text.",
        "",
        "```ts",
        "const x = 1;",
        "```",
        "",
        "## Section Two",
        "",
        "Bottom paragraph.",
      ].join("\n");
      adapter.resetDocument(initial);

      const scroller = container.querySelector<HTMLElement>(".cm-scroller");
      expect(scroller).not.toBeNull();
      scroller!.scrollTop = 240;

      const onChangeSpy = vi.fn();
      adapter.onChange(onChangeSpy);

      const updated = initial.replace("# Heading One", "# Heading One Updated");
      adapter.setMarkdown(updated, true, { addToHistory: false });

      expect(adapter.getMarkdown()).toBe(updated);
      // Programmatic sync must NOT trigger onChange loop
      expect(onChangeSpy).not.toHaveBeenCalled();
      // Scroll position preserved immediately AND after rAF measure cycle
      expect(scroller!.scrollTop).toBe(240);
      await vi.advanceTimersByTimeAsync(32);
      expect(scroller!.scrollTop).toBe(240);

      // Even though edit touched offset 0 (where default caret sits), heading stays rendered!
      expect(container.querySelector(".prism-live-h1-prefix")).toBeNull();
    });
  });

  describe("Iframe multi-window sync & deleted-note recovery banner integration", () => {
    beforeEach(() => {
      vi.resetModules();
      vi.useFakeTimers();
      document.body.innerHTML = `
        <div id="prism-notes-app" class="prism-app">
          <aside id="prism-outline-sidebar" class="prism-outline" hidden></aside>
          <div id="prism-outline-resizer" class="prism-outline-resizer" role="separator" tabindex="0" hidden></div>
          <div class="prism-workspace">
            <header class="prism-toolbar">
              <div class="prism-toolbar-left">
                <button id="prism-sidebar-toggle-btn" type="button" hidden></button>
                <div id="prism-standalone-breadcrumb" hidden>
                  <span id="prism-standalone-title"></span>
                  <span id="prism-standalone-parent-sep" hidden></span>
                  <span id="prism-standalone-parent" hidden></span>
                </div>
              </div>
              <div class="prism-mode-switcher">
                <button type="button" class="prism-mode-btn" data-mode="live" aria-pressed="true">Live</button>
                <button type="button" class="prism-mode-btn" data-mode="split" aria-pressed="false">Split</button>
                <button type="button" class="prism-mode-btn" data-mode="source" aria-pressed="false">Source</button>
              </div>
              <div class="prism-toolbar-meta">
                <span id="prism-word-stats">0 words</span>
                <span id="prism-save-status" data-state="ready"><span class="prism-status-label">Ready</span></span>
                <button id="prism-templates-btn" type="button">Templates</button>
                <button id="prism-popout-btn" type="button">Pop Out</button>
                <button id="prism-native-btn" type="button">Native</button>
              </div>
            </header>
            <div id="prism-deleted-banner" class="prism-deleted-banner" role="alert" hidden>
              <div class="prism-deleted-lead">
                <span class="prism-deleted-text">
                  <strong id="prism-deleted-title" class="prism-deleted-title">Note moved to Trash in Zotero</strong>
                  <span id="prism-deleted-sub" class="prism-deleted-sub">Read-only</span>
                </span>
              </div>
              <div class="prism-deleted-actions">
                <button id="prism-deleted-copy-btn" type="button">Copy Markdown</button>
                <button id="prism-deleted-export-btn" type="button">Export .md…</button>
                <button id="prism-deleted-close-btn" type="button" hidden>Close Window</button>
              </div>
            </div>
            <main id="prism-editor-canvas">
              <div id="prism-editor-mount"></div>
              <div id="prism-floating-toc" hidden></div>
            </main>
            <footer id="prism-standalone-statusbar" hidden>
              <button id="prism-statusbar-sidebar-btn" type="button">Outline</button>
              <span id="prism-standalone-save-status" data-state="ready"><span class="prism-status-label">Ready</span></span>
              <span id="prism-standalone-stats"></span>
            </footer>
          </div>
        </div>
      `;
      window.matchMedia = vi.fn().mockReturnValue({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }) as unknown as typeof window.matchMedia;
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
      document.body.innerHTML = "";
    });

    it("applies peer NOTE_EXTERNAL_UPDATE seamlessly, ignores self-echoes, and supports Copy / Export / Close / Restore on deletion", async () => {
      const postedMessages: IframeToHostMessage[] = [];
      vi.spyOn(window, "postMessage").mockImplementation((msg: unknown) => {
        if (isIframeToHostMessage(msg, "default")) {
          postedMessages.push(msg);
        }
      });

      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: writeTextMock },
      });

      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(20);

      const initialMd = "# Research Note\n\nInitial paragraph.";
      const initialEncoded = makeEncodedNote(initialMd);

      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "NOTE_LOAD",
            payload: {
              noteId: 505,
              html: initialEncoded.html,
              readOnly: false,
              theme: "light",
              settings: DEFAULT_SETTINGS,
              windowMode: "standalone",
              noteTitle: "Research Note",
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );

      // 1. Self-echo (originInstanceId === "default") must be ignored
      const echoEncoded = makeEncodedNote("# Should Be Ignored");
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "NOTE_EXTERNAL_UPDATE",
            payload: {
              noteId: 505,
              html: echoEncoded.html,
              revisionHash: "echo-rev",
              originInstanceId: "default",
              kind: "draft",
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );
      expect(
        document.getElementById("prism-standalone-title")?.textContent,
      ).toBe("Research Note");

      // 2. Peer Window A live draft update applies immediately without triggering a local save loop
      const scroller = document.querySelector<HTMLElement>(".cm-scroller");
      expect(scroller).not.toBeNull();
      scroller!.scrollTop = 180;

      const peerMd =
        "# Updated From Window A\n\n## Live Section\n\nSynced seamlessly.";
      const peerEncoded = makeEncodedNote(peerMd);
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "NOTE_EXTERNAL_UPDATE",
            payload: {
              noteId: 505,
              html: peerEncoded.html,
              revisionHash: "peer-rev-1",
              originInstanceId: "prism-main-window",
              kind: "draft",
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );

      expect(
        document.getElementById("prism-standalone-title")?.textContent,
      ).toBe("Updated From Window A");
      expect(document.getElementById("prism-save-status")?.dataset.state).toBe(
        "syncing",
      );
      expect(
        document.querySelector("#prism-save-status .prism-status-label")
          ?.textContent,
      ).toBe("Live Sync");
      expect(scroller!.scrollTop).toBe(180);

      // Advancing past AUTO_SAVE_DEBOUNCE_MS must NOT emit NOTE_SAVE from Window B
      postedMessages.length = 0;
      await vi.advanceTimersByTimeAsync(2000);
      expect(postedMessages.some((m) => m.type === "NOTE_SAVE")).toBe(false);

      // Follow-up saved confirmation transitions status from pulsing "Live Sync" -> steady "Synced"
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "NOTE_EXTERNAL_UPDATE",
            payload: {
              noteId: 505,
              html: peerEncoded.html,
              revisionHash: "peer-rev-1",
              originInstanceId: "prism-main-window",
              kind: "saved",
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );
      expect(document.getElementById("prism-save-status")?.dataset.state).toBe(
        "saved",
      );
      expect(
        document.querySelector("#prism-save-status .prism-status-label")
          ?.textContent,
      ).toBe("Synced");

      // 3. NOTE_DELETED (moved to Trash) shows warning banner with Copy, Export, and Close Window
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "NOTE_DELETED",
            payload: { noteId: 505, reason: "trashed" },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );

      const banner = document.getElementById("prism-deleted-banner");
      const titleEl = document.getElementById("prism-deleted-title");
      const copyBtn = document.getElementById(
        "prism-deleted-copy-btn",
      ) as HTMLButtonElement;
      const exportBtn = document.getElementById(
        "prism-deleted-export-btn",
      ) as HTMLButtonElement;
      const closeBtn = document.getElementById(
        "prism-deleted-close-btn",
      ) as HTMLButtonElement;

      expect(banner?.hidden).toBe(false);
      expect(titleEl?.textContent).toBe("Note moved to Trash in Zotero");
      expect(closeBtn.hidden).toBe(false);
      expect(
        document.querySelector("#prism-save-status .prism-status-label")
          ?.textContent,
      ).toBe("In Trash");

      // Copy Markdown button copies current Markdown and flashes "Copied!" feedback
      copyBtn.click();
      await vi.advanceTimersByTimeAsync(10);
      expect(writeTextMock).toHaveBeenCalledWith(peerMd);
      expect(copyBtn.textContent).toBe("Copied!");
      await vi.advanceTimersByTimeAsync(1850);
      expect(copyBtn.textContent).toBe("Copy Markdown");

      // Export .md button posts EXPORT_NOTE_MARKDOWN with note title + content
      postedMessages.length = 0;
      exportBtn.click();
      const exportMsg = postedMessages.find(
        (
          m,
        ): m is Extract<
          IframeToHostMessage,
          { type: "EXPORT_NOTE_MARKDOWN" }
        > => m.type === "EXPORT_NOTE_MARKDOWN",
      );
      expect(exportMsg?.payload).toEqual({
        noteId: 505,
        title: "Updated From Window A",
        markdown: peerMd,
      });

      // Host export confirmation flashes "Exported!" cleanly
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "EXPORT_NOTE_MARKDOWN_RESULT",
            payload: { noteId: 505, status: "saved" },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );
      expect(exportBtn.textContent).toBe("Exported!");
      expect(exportBtn.classList.contains("is-exported")).toBe(true);
      await vi.advanceTimersByTimeAsync(2250);
      expect(exportBtn.textContent).toBe("Export .md…");
      expect(exportBtn.classList.contains("is-exported")).toBe(false);

      // Close Window button posts CLOSE_STANDALONE_WINDOW
      closeBtn.click();
      const closeMsg = postedMessages.find(
        (
          m,
        ): m is Extract<
          IframeToHostMessage,
          { type: "CLOSE_STANDALONE_WINDOW" }
        > => m.type === "CLOSE_STANDALONE_WINDOW",
      );
      expect(closeMsg?.payload).toEqual({ noteId: 505 });

      // 4. NOTE_RESTORED hides the banner and re-enables editing
      const restoredMd = "# Restored Note\n\nBack from Trash.";
      const restoredEncoded = makeEncodedNote(restoredMd);
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "NOTE_RESTORED",
            payload: {
              noteId: 505,
              html: restoredEncoded.html,
              readOnly: false,
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );

      expect(banner?.hidden).toBe(true);
      expect(
        document.querySelector("#prism-save-status .prism-status-label")
          ?.textContent,
      ).toBe("Restored");
      expect(
        document.getElementById("prism-standalone-title")?.textContent,
      ).toBe("Restored Note");
    });
  });
});
