import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  IPC_CHANNEL,
  type HostToIframeMessage,
  type IframeToHostMessage,
} from "../../src/shared/ipc";
import type { PluginSettings } from "../../src/shared/types";
import {
  decodeNoteHtml,
  encodeNoteHtml,
} from "../../src/editor/markdown/notePayload";
import { renderMarkdownToSafeHtml } from "../../src/editor/markdown/sanitizer";

const DEFAULT_SETTINGS: PluginSettings = {
  defaultViewMode: "live",
  openStandaloneOnDoubleClick: false,
  defaultNewNoteTemplateId: "builtin-paper-reading",
  syncTemplatesViaZotero: false,
  preserveHighlightColor: true,
  annotationTemplate: "> {{quote}} [({{citation}}, p. {{page}})]({{pdfLink}})",
  editorMaxWidth: 800,
  editorFontSize: 14,
  focusModeDefault: false,
  typewriterModeDefault: false,
};

function setupEditorDom(): void {
  document.body.innerHTML = `
    <div id="prism-notes-app">
      <div id="prism-conflict-banner" hidden>
        <button id="prism-conflict-diff-btn" aria-expanded="false">View Diff</button>
        <button id="prism-conflict-accept-btn">Accept Synced</button>
        <button id="prism-conflict-dismiss-btn">Dismiss</button>
      </div>
      <section id="prism-diff-drawer" hidden>
        <span id="prism-diff-stats"></span>
        <button id="prism-diff-copy-btn">Copy Previous</button>
        <button id="prism-diff-restore-btn">Restore Previous</button>
        <button id="prism-diff-close-btn">Close</button>
        <div id="prism-diff-content"></div>
      </section>
      <span id="prism-word-stats">0 words</span>
      <span id="prism-save-status" data-state="ready">
        <span class="prism-status-label">Ready</span>
      </span>
      <button id="prism-native-btn" type="button">Native</button>
      <div id="prism-editor-mount"></div>
    </div>
  `;
}

describe("Gecko <iframe type='content'> IPC Bridge & Save Persistence (REQ-05)", () => {
  const postedMessages: IframeToHostMessage[] = [];
  let postMessageSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    postedMessages.length = 0;
    setupEditorDom();

    // Ensure matchMedia exists in jsdom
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
  });

  it("accepts Gecko chrome messages with event.source === null, saves after 1500ms, supports sync snapshot & detects Native edits", async () => {
    await import("../../src/editor/main");
    await vi.advanceTimersByTimeAsync(10);

    expect(postedMessages.some((m) => m.type === "EDITOR_READY")).toBe(true);

    const initialMd = "# Existing Note\n\nInitial paragraph.";
    const initialEncoded = encodeNoteHtml(
      initialMd,
      renderMarkdownToSafeHtml(initialMd),
    );

    const loadMsg: HostToIframeMessage = {
      channel: IPC_CHANNEL,
      instanceId: "default",
      type: "NOTE_LOAD",
      payload: {
        noteId: 42,
        html: initialEncoded.html,
        readOnly: false,
        theme: "light",
        settings: DEFAULT_SETTINGS,
      },
    };

    // Simulate exact Gecko <iframe type="content"> Chrome -> Iframe postMessage (`source: null`)
    window.dispatchEvent(
      new MessageEvent("message", {
        data: loadMsg,
        source: null,
      }),
    );

    const statusLabel = document.querySelector(".prism-status-label");
    expect(statusLabel?.textContent).toBe("Saved");
    const cmContent = document.querySelector(".cm-content");
    expect(cmContent?.textContent).toContain("Initial paragraph.");

    // Simulate user editing inside the editor via a real CodeMirror input mutation
    const viewEl = document.querySelector<HTMLElement>(".cm-editor");
    expect(viewEl).not.toBeNull();

    // Trigger an edit by simulating a restore / typing via the conflict flow first,
    // then verify 1500ms debounced save AND synchronous snapshot capture
    const nativeEditedHtml =
      '<div data-schema-version="9"><h1>Existing Note</h1><p>Initial paragraph.</p><p>Added in Zotero Native Editor.</p></div>';
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          channel: IPC_CHANNEL,
          instanceId: "default",
          type: "NOTE_LOAD",
          payload: {
            noteId: 42,
            html: nativeEditedHtml,
            readOnly: false,
            theme: "light",
            settings: DEFAULT_SETTINGS,
          },
        } satisfies HostToIframeMessage,
        source: null,
      }),
    );

    // Returning after Zotero Native stripped `.zotero-mdnote-root` must surface the Conflict Banner!
    const banner = document.getElementById("prism-conflict-banner")!;
    expect(banner.hidden).toBe(false);
    expect(cmContent?.textContent).toContain("Added in Zotero Native Editor.");

    // Click "Accept Synced" -> must immediately emit NOTE_SAVE with dual-representation HTML
    postedMessages.length = 0;
    document.getElementById("prism-conflict-accept-btn")!.click();

    const saveMsg = postedMessages.find((m) => m.type === "NOTE_SAVE");
    expect(saveMsg).toBeDefined();
    if (saveMsg && saveMsg.type === "NOTE_SAVE") {
      expect(saveMsg.payload.noteId).toBe(42);
      const decoded = decodeNoteHtml(saveMsg.payload.html);
      expect(decoded.status).toBe("clean");
      expect(decoded.markdown).toContain("Added in Zotero Native Editor.");
    }

    // Host sends NOTE_SAVE_ACK with `source: null` -> status must transition to "Saved"
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          channel: IPC_CHANNEL,
          instanceId: "default",
          type: "NOTE_SAVE_ACK",
          payload: {
            noteId: 42,
            savedNoteId: 42,
            rawHash:
              saveMsg?.type === "NOTE_SAVE" ? saveMsg.payload.rawHash : "",
            ok: true,
          },
        } satisfies HostToIframeMessage,
        source: null,
      }),
    );
    expect(statusLabel?.textContent).toBe("Saved");

    // Verify synchronous snapshot hook is exposed for Zotero `noteEditor.saveSync()`
    const syncGetter = (
      window as unknown as {
        __prismGetSyncSnapshot?: (consume?: boolean) => string | null;
      }
    ).__prismGetSyncSnapshot;
    expect(typeof syncGetter).toBe("function");
    expect(syncGetter?.(true)).toBeNull(); // Clean document returns null

    // Insert text (simulating user edit) -> immediately marks Unsaved & exposes sync snapshot
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          channel: IPC_CHANNEL,
          instanceId: "default",
          type: "TEMPLATE_INSERT",
          payload: { renderedMarkdown: "\n\nSync snapshot line" },
        } satisfies HostToIframeMessage,
        source: null,
      }),
    );
    expect(statusLabel?.textContent).toBe("Unsaved");

    const rawSnapshot = syncGetter?.(true);
    expect(rawSnapshot).not.toBeNull();
    const parsedSnap = JSON.parse(rawSnapshot!) as {
      noteId: number;
      html: string;
      rawHash: string;
    };
    expect(parsedSnap.noteId).toBe(42);
    expect(decodeNoteHtml(parsedSnap.html).markdown).toContain(
      "Sync snapshot line",
    );

    // Verify exact 1500ms auto-save debounce timing
    postedMessages.length = 0;
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          channel: IPC_CHANNEL,
          instanceId: "default",
          type: "TEMPLATE_INSERT",
          payload: { renderedMarkdown: "\n\nDebounced line" },
        } satisfies HostToIframeMessage,
        source: null,
      }),
    );
    await vi.advanceTimersByTimeAsync(1499);
    expect(postedMessages.some((m) => m.type === "NOTE_SAVE")).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const debouncedSave = postedMessages.find((m) => m.type === "NOTE_SAVE");
    expect(debouncedSave).toBeDefined();
    if (debouncedSave && debouncedSave.type === "NOTE_SAVE") {
      expect(decodeNoteHtml(debouncedSave.payload.html).markdown).toContain(
        "Debounced line",
      );
    }

    // Foreign non-null event.source must still be rejected
    const foreignSource = {} as Window;
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          channel: IPC_CHANNEL,
          instanceId: "default",
          type: "TEMPLATE_INSERT",
          payload: { renderedMarkdown: "UNTRUSTED" },
        } satisfies HostToIframeMessage,
        source: foreignSource,
      }),
    );
    expect(cmContent?.textContent).not.toContain("UNTRUSTED");
  });

  it("activates Chrome remote embed portal bridge when NOTE_LOAD reports embedPortalSupported: true", async () => {
    await import("../../src/editor/main");
    await vi.advanceTimersByTimeAsync(10);

    const embedMd =
      '<iframe src="https://www.desmos.com/calculator" title="Desmos" height="360"></iframe>';
    const encoded = encodeNoteHtml(embedMd, renderMarkdownToSafeHtml(embedMd));

    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          channel: IPC_CHANNEL,
          instanceId: "default",
          type: "NOTE_LOAD",
          payload: {
            noteId: 77,
            html: encoded.html,
            readOnly: false,
            theme: "dark",
            settings: DEFAULT_SETTINGS,
            embedPortalSupported: true,
          },
        } satisfies HostToIframeMessage,
        source: null,
      }),
    );

    // Must render portal viewport placeholder (NOT a parent-process <iframe src=...>)
    expect(document.querySelector(".prism-html-embed-card iframe")).toBeNull();
    const viewport = document.querySelector<HTMLElement>(
      '.prism-html-iframe-viewport[data-embed-portal="true"]',
    );
    expect(viewport).not.toBeNull();
    expect(viewport?.dataset.embedSrc).toBe(
      "https://www.desmos.com/calculator",
    );

    const scroller = document.querySelector<HTMLElement>(".cm-scroller")!;
    vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 32,
      right: 600,
      bottom: 800,
      width: 600,
      height: 768,
      x: 0,
      y: 32,
      toJSON: () => ({}),
    } as DOMRect);
    vi.spyOn(viewport!, "getBoundingClientRect").mockReturnValue({
      left: 28,
      top: 64,
      right: 572,
      bottom: 424,
      width: 544,
      height: 360,
      x: 28,
      y: 64,
      toJSON: () => ({}),
    } as DOMRect);
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 600,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: 800,
    });

    postedMessages.length = 0;
    window.dispatchEvent(new Event("resize"));
    await vi.advanceTimersByTimeAsync(20);

    const syncMsg = postedMessages.find((m) => m.type === "EMBED_SYNC");
    expect(syncMsg).toBeDefined();
    expect(
      syncMsg && syncMsg.type === "EMBED_SYNC"
        ? syncMsg.payload.embeds[0]
        : null,
    ).toMatchObject({
      src: "https://www.desmos.com/calculator",
      visible: true,
      clipLeft: 28,
      clipTop: 64,
      clipWidth: 544,
      clipHeight: 360,
    });

    const embedId =
      syncMsg && syncMsg.type === "EMBED_SYNC"
        ? syncMsg.payload.embeds[0].id
        : "";
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          channel: IPC_CHANNEL,
          instanceId: "default",
          type: "EMBED_STATUS",
          payload: { id: embedId, state: "loaded" },
        } satisfies HostToIframeMessage,
        source: null,
      }),
    );
    expect(
      viewport?.querySelector<HTMLElement>(".prism-html-embed-status")?.hidden,
    ).toBe(true);
  });
});
