import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import { EmbedPortalBridge } from "../../src/editor/embedPortalBridge";
import {
  buildBookmarkSnippet,
  buildEmbedSnippet,
  buildMentionSnippet,
} from "../../src/editor/markdown/linkPaste";
import {
  computeNoteFingerprint,
  decodeNoteHtml,
  encodeNoteHtml,
} from "../../src/editor/markdown/notePayload";
import { renderMarkdownToSafeHtml } from "../../src/editor/markdown/sanitizer";
import { BUILTIN_TEMPLATE_IDS } from "../../src/shared/builtinTemplates";
import {
  IPC_CHANNEL,
  type EmbedPortalSlot,
  type HostToIframeMessage,
  type IframeToHostMessage,
} from "../../src/shared/ipc";
import {
  extractPrismNoteEnvelope,
  wrapNativeHtmlWithPrismEnvelope,
} from "../../src/shared/noteEnvelope";
import type { PluginSettings } from "../../src/shared/types";

describe("Special HTML persistence, Embed Portal popup z-order, and Note/Window Title", () => {
  describe("Lossless Bookmark/Mention/Embed persistence & Native envelope recovery", () => {
    it("round-trips Bookmark cards, Mention pills, and YouTube embeds cleanly with status='clean'", () => {
      const bookmarkMd = buildBookmarkSnippet({
        url: "https://arxiv.org/abs/2501.00001",
        title: "VLA Knows Its Limits",
        siteName: "arXiv.org",
        description: "Adaptive execution horizons for robot policies.",
        favicon: "https://arxiv.org/favicon.ico",
        image: "https://arxiv.org/static/browse/0.3.4/images/arxiv-logo-fb.png",
        embedUrl: "https://arxiv.org/abs/2501.00001",
        embedKind: "embed",
      });
      const mentionMd = buildMentionSnippet({
        url: "https://pandao.github.io/editor.md/",
        title: "Editor.md",
        siteName: "pandao.github.io",
        description: "",
        favicon: "https://pandao.github.io/editor.md/favicon.ico",
        embedUrl: "https://pandao.github.io/editor.md/",
        embedKind: "embed",
      });
      const embedMd = buildEmbedSnippet({
        url: "https://youtu.be/zYmCQJtJM9Q",
        title: "Demo Video",
        siteName: "youtube.com",
        description: "",
        embedUrl: "https://www.youtube.com/embed/zYmCQJtJM9Q",
        embedKind: "video",
      });

      const fullMarkdown = [bookmarkMd, "", mentionMd, "", embedMd].join("\n");
      const safeHtml = renderMarkdownToSafeHtml(fullMarkdown);
      const encoded = encodeNoteHtml(
        fullMarkdown,
        safeHtml,
        "Robot Policy Links",
      );

      const decoded = decodeNoteHtml(encoded.html);
      expect(decoded.status).toBe("clean");
      expect(decoded.isMarkdownNote).toBe(true);
      expect(decoded.title).toBe("Robot Policy Links");
      expect(decoded.markdown).toBe(fullMarkdown);
    });

    it("preserves Prism envelope across real Native ProseMirror edits so returning recovers raw bookmarks via conflict diff instead of legacy degradation", () => {
      const bookmarkMd = buildBookmarkSnippet({
        url: "https://pandao.github.io/editor.md/",
        title: "Editor.md - Open Source Markdown Editor",
        siteName: "pandao.github.io",
        description: "A simple online markdown editor.",
        favicon: "https://pandao.github.io/editor.md/favicon.ico",
        embedUrl: "https://pandao.github.io/editor.md/",
        embedKind: "embed",
      });
      const safeHtml = renderMarkdownToSafeHtml(bookmarkMd);
      const encoded = encodeNoteHtml(bookmarkMd, safeHtml, "Editor References");

      const envelope = extractPrismNoteEnvelope(encoded.html);
      expect(envelope).not.toBeNull();
      expect(envelope?.title).toBe("Editor References");
      expect(envelope?.htmlHash).toBe(encoded.htmlHash);

      // Simulate Zotero Native ProseMirror stripping `.zotero-mdnote-root` and
      // saving plain edited HTML, then EmbeddedNoteHost wrapping it back in envelope
      const nativeEditedHtml =
        "<h1>Editor References</h1><p>Added a quick note in Native editor.</p>";
      const wrapped = wrapNativeHtmlWithPrismEnvelope(
        nativeEditedHtml,
        envelope!,
      );

      const decoded = decodeNoteHtml(wrapped);
      expect(decoded.status).toBe("conflict");
      expect(decoded.isMarkdownNote).toBe(true);
      expect(decoded.title).toBe("Editor References");
      expect(decoded.previousRawMarkdown).toBe(bookmarkMd);
      expect(decoded.markdown).toContain(
        "Added a quick note in Native editor.",
      );
    });
  });

  describe("Embed Portal z-order protection over floating popups", () => {
    afterEach(() => {
      document.body.innerHTML = "";
    });

    it("hides embed portals overlapping a mounted .prism-paste-menu and restores them when dismissed", () => {
      document.body.innerHTML = `
        <div id="prism-notes-app">
          <div class="cm-scroller">
            <div class="prism-html-iframe-viewport" data-embed-portal="true" data-embed-src="https://www.youtube.com/embed/abc123"></div>
          </div>
        </div>
      `;

      const scroller = document.querySelector(".cm-scroller") as HTMLElement;
      const viewport = document.querySelector(
        ".prism-html-iframe-viewport",
      ) as HTMLElement;
      vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 800, 600),
      );
      vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(
        new DOMRect(40, 60, 560, 320),
      );

      let latestSlots: EmbedPortalSlot[] = [];
      const bridge = new EmbedPortalBridge(document, window, (slots) => {
        latestSlots = slots;
      });
      bridge.setEnabled(true);
      bridge.syncNow();

      expect(latestSlots).toHaveLength(1);
      expect(latestSlots[0].visible).toBe(true);

      // Mount a Link Paste popup overlapping the bottom of the YouTube embed
      const pasteMenu = document.createElement("div");
      pasteMenu.className = "prism-paste-menu";
      vi.spyOn(pasteMenu, "getBoundingClientRect").mockReturnValue(
        new DOMRect(120, 260, 184, 176),
      );
      document.body.appendChild(pasteMenu);
      bridge.syncNow();

      expect(latestSlots).toHaveLength(1);
      expect(latestSlots[0].visible).toBe(false);

      // Removing the popup restores portal visibility cleanly
      pasteMenu.remove();
      bridge.syncNow();
      expect(latestSlots[0].visible).toBe(true);

      bridge.destroy();
    });

    it("notifies onOverlayOpenChange when pasting a standalone URL opens/closes the Paste As popup", async () => {
      document.body.innerHTML = `<div id="mount"></div>`;
      const mountEl = document.getElementById("mount") as HTMLDivElement;
      const adapter = new CodeMirrorEditorAdapter();
      await adapter.mount(mountEl, { mode: "live", theme: "dark" });

      const states: boolean[] = [];
      adapter.onOverlayOpenChange((open) => states.push(open));
      expect(adapter.hasOpenOverlay()).toBe(false);

      const contentDom = mountEl.querySelector(".cm-content") as HTMLElement;
      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      }) as ClipboardEvent;
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          files: [],
          items: [],
          getData: (type: string) =>
            type === "text/plain" ? "https://youtu.be/zYmCQJtJM9Q?si=test" : "",
        },
      });
      contentDom.dispatchEvent(pasteEvent);

      expect(document.querySelector(".prism-paste-menu")).not.toBeNull();
      expect(adapter.hasOpenOverlay()).toBe(true);
      expect(states[states.length - 1]).toBe(true);

      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      expect(document.querySelector(".prism-paste-menu")).toBeNull();
      expect(adapter.hasOpenOverlay()).toBe(false);
      expect(states[states.length - 1]).toBe(false);

      adapter.destroy();
    });
  });

  describe("Editable Note Title in Note & Window Chrome", () => {
    const DEFAULT_SETTINGS: PluginSettings = {
      defaultViewMode: "live",
      openStandaloneOnDoubleClick: true,
      defaultNewNoteTemplateId: BUILTIN_TEMPLATE_IDS.PAPER_READING,
      syncTemplatesViaZotero: false,
      preserveHighlightColor: true,
      annotationTemplate:
        "> {{quote}} [({{citation}}, p. {{page}})]({{pdfLink}})",
      editorMaxWidth: 840,
      editorFontSize: 15,
      focusModeDefault: false,
      typewriterModeDefault: false,
    };

    const postedMessages: IframeToHostMessage[] = [];
    let postMessageSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      vi.useFakeTimers();
      postedMessages.length = 0;
      document.body.innerHTML = `
        <div id="prism-notes-app" class="prism-app">
          <aside id="prism-outline-sidebar" class="prism-outline" hidden></aside>
          <div id="prism-outline-resizer" class="prism-outline-resizer" hidden></div>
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
              </div>
              <button type="button" id="prism-window-title-btn">
                <span id="prism-window-title-text">Untitled Note</span>
              </button>
              <div class="prism-toolbar-meta">
                <span id="prism-word-stats">0 words</span>
                <span id="prism-save-status" data-state="ready"><span class="prism-status-label">Ready</span></span>
              </div>
            </header>
            <main id="prism-editor-canvas">
              <div id="prism-note-title-header">
                <div class="prism-note-title-inner">
                  <textarea id="prism-note-title-input" rows="1" placeholder="Untitled Note"></textarea>
                </div>
              </div>
              <div id="prism-editor-mount"></div>
            </main>
            <footer id="prism-standalone-statusbar" hidden>
              <button id="prism-statusbar-sidebar-btn" type="button">Outline</button>
              <span id="prism-standalone-save-status" data-state="ready"><span class="prism-status-label">Ready</span></span>
              <span id="prism-standalone-stats"></span>
            </footer>
          </div>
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

    it("stores explicit title in Zotero-compatible <h1 class='prism-note-title'>, syncs window/note title live, and persists cleanly", async () => {
      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(10);

      const initialMd = "Body paragraph without heading.";
      const initialEncoded = encodeNoteHtml(
        initialMd,
        renderMarkdownToSafeHtml(initialMd),
        "Initial Paper Note",
      );
      expect(initialEncoded.html).toContain(
        '<h1 class="prism-note-title">Initial Paper Note</h1>',
      );
      expect(initialEncoded.rawHash).toBe(
        computeNoteFingerprint(initialMd, "Initial Paper Note"),
      );

      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "NOTE_LOAD",
            payload: {
              noteId: 707,
              html: initialEncoded.html,
              readOnly: false,
              theme: "dark",
              settings: DEFAULT_SETTINGS,
              windowMode: "embedded",
              noteTitle: "Initial Paper Note",
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );

      const titleInput = document.getElementById(
        "prism-note-title-input",
      ) as HTMLTextAreaElement;
      const windowTitleText = document.getElementById(
        "prism-window-title-text",
      ) as HTMLElement;
      const standaloneTitle = document.getElementById(
        "prism-standalone-title",
      ) as HTMLElement;

      expect(titleInput.value).toBe("Initial Paper Note");
      expect(windowTitleText.textContent).toBe("Initial Paper Note");
      expect(standaloneTitle.textContent).toBe("Initial Paper Note");

      // Clicking the window title focuses the note title input
      (
        document.getElementById("prism-window-title-btn") as HTMLButtonElement
      ).click();
      expect(document.activeElement).toBe(titleInput);

      // Editing the note title updates window title, emits WINDOW_TITLE_UPDATE, and saves HTML with new title
      postedMessages.length = 0;
      titleInput.value = "Updated VLA Survey Notes";
      titleInput.dispatchEvent(new Event("input", { bubbles: true }));

      expect(windowTitleText.textContent).toBe("Updated VLA Survey Notes");
      expect(standaloneTitle.textContent).toBe("Updated VLA Survey Notes");
      expect(document.title).toContain("Updated VLA Survey Notes");

      await vi.advanceTimersByTimeAsync(1600);

      const titleUpdateMsg = postedMessages.find(
        (
          m,
        ): m is Extract<IframeToHostMessage, { type: "WINDOW_TITLE_UPDATE" }> =>
          m.type === "WINDOW_TITLE_UPDATE",
      );
      expect(titleUpdateMsg?.payload).toEqual({
        noteId: 707,
        title: "Updated VLA Survey Notes",
      });

      const saveMsg = postedMessages.find(
        (m): m is Extract<IframeToHostMessage, { type: "NOTE_SAVE" }> =>
          m.type === "NOTE_SAVE",
      );
      expect(saveMsg).toBeDefined();
      expect(saveMsg?.payload.html).toContain(
        'data-mdnote-title="Updated VLA Survey Notes"',
      );
      expect(saveMsg?.payload.html).toContain(
        '<h1 class="prism-note-title">Updated VLA Survey Notes</h1>',
      );

      const roundTripped = decodeNoteHtml(saveMsg!.payload.html);
      expect(roundTripped.status).toBe("clean");
      expect(roundTripped.title).toBe("Updated VLA Survey Notes");
      expect(roundTripped.markdown).toBe(initialMd);
    });
  });
});
