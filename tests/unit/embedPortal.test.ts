import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import { EmbedPortalBridge } from "../../src/editor/embedPortalBridge";
import { setEmbedPortalMode } from "../../src/editor/markdown/htmlBlocks";
import type { EmbedPortalSlot } from "../../src/shared/ipc";

function mockRect(left: number, top: number, width: number, height: number) {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

describe("Chrome-Hosted Remote Embed Portal Bridge", () => {
  beforeEach(() => {
    setEmbedPortalMode(true);
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 600,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: 800,
    });
  });

  afterEach(() => {
    setEmbedPortalMode(false);
    document.body.innerHTML = "";
  });

  it("renders embed viewport placeholder without doomed parent-process <iframe src> and computes scroll-clipped geometry", async () => {
    document.body.innerHTML = `
      <div id="prism-notes-app">
        <div class="prism-workspace">
          <div id="prism-editor-mount"></div>
        </div>
      </div>
    `;
    const mountEl = document.getElementById("prism-editor-mount")!;
    const adapter = new CodeMirrorEditorAdapter();
    await adapter.mount(mountEl, { mode: "live", theme: "dark" });

    adapter.resetDocument(
      '<iframe src="https://www.desmos.com/calculator" title="Desmos" height="360"></iframe>',
    );

    // Must NOT mount an <iframe src="https://..."> in the parent-process document
    expect(mountEl.querySelector("iframe")).toBeNull();
    const viewport = mountEl.querySelector<HTMLElement>(
      '.prism-html-iframe-viewport[data-embed-portal="true"]',
    );
    expect(viewport).not.toBeNull();
    expect(viewport?.dataset.embedSrc).toBe(
      "https://www.desmos.com/calculator",
    );

    const scroller = mountEl.querySelector<HTMLElement>(".cm-scroller")!;
    // Simulate toolbar occupying y=0..32 and scroller occupying y=32..800
    vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(
      mockRect(0, 32, 600, 768),
    );
    // Simulate card partially scrolled 40px underneath the 32px toolbar: top = -8, height = 360
    const vpRectSpy = vi
      .spyOn(viewport!, "getBoundingClientRect")
      .mockReturnValue(mockRect(28, -8, 544, 360));

    const emitted: EmbedPortalSlot[][] = [];
    const bridge = new EmbedPortalBridge(document, window, (slots) => {
      emitted.push(slots);
    });
    bridge.setEnabled(true);
    bridge.syncNow();

    expect(emitted.length).toBeGreaterThanOrEqual(1);
    const firstBatch = emitted[emitted.length - 1];
    expect(firstBatch).toHaveLength(1);
    expect(firstBatch[0]).toMatchObject({
      src: "https://www.desmos.com/calculator",
      visible: true,
      clipLeft: 28,
      clipTop: 32,
      clipWidth: 544,
      clipHeight: 320,
      innerOffsetLeft: 0,
      innerOffsetTop: -40,
      fullWidth: 544,
      fullHeight: 360,
      bottomClipped: false,
    });

    // Status update: loaded hides overlay; error displays clean message
    bridge.applyStatusUpdate({
      id: firstBatch[0].id,
      state: "loaded",
    });
    const statusEl = viewport!.querySelector<HTMLElement>(
      ".prism-html-embed-status",
    );
    expect(statusEl?.hidden).toBe(true);
    expect(viewport!.classList.contains("is-portal-loaded")).toBe(true);

    bridge.applyStatusUpdate({
      id: firstBatch[0].id,
      state: "error",
      message: "Could not load desmos.com inside note — click Open above.",
    });
    expect(statusEl?.hidden).toBe(false);
    expect(statusEl?.textContent).toContain("Could not load desmos.com");

    // Scrolling completely below the fold marks visible: false while keeping slot ID
    vpRectSpy.mockReturnValue(mockRect(28, 900, 544, 360));
    bridge.syncNow();
    const offscreenBatch = emitted[emitted.length - 1];
    expect(offscreenBatch).toHaveLength(1);
    expect(offscreenBatch[0].visible).toBe(false);

    // Clicking Edit removes the rendered card -> emits empty embeds array so Chrome destroys <browser>
    mountEl
      .querySelector<HTMLButtonElement>(
        ".prism-html-embed-card .prism-block-edit-btn",
      )
      ?.click();
    bridge.syncNow();
    expect(emitted[emitted.length - 1]).toEqual([]);

    bridge.destroy();
    adapter.destroy();
  });

  it("clips remote embed portal cleanly alongside the standalone Outline sidebar and Note Title header", async () => {
    document.body.innerHTML = `
      <div id="prism-notes-app" data-window-mode="standalone">
        <aside id="prism-outline-sidebar"></aside>
        <div class="prism-workspace">
          <div id="prism-note-title-header"></div>
          <div id="prism-editor-mount"></div>
        </div>
      </div>
    `;
    const mountEl = document.getElementById("prism-editor-mount")!;
    const adapter = new CodeMirrorEditorAdapter();
    await adapter.mount(mountEl, { mode: "live", theme: "dark" });

    adapter.resetDocument(
      '<iframe src="https://www.youtube.com/embed/zYmCQJtJM9Q" title="YouTube" height="360" allowfullscreen></iframe>',
    );

    const viewport = mountEl.querySelector<HTMLElement>(
      '.prism-html-iframe-viewport[data-embed-portal="true"]',
    );
    expect(viewport).not.toBeNull();
    expect(viewport?.dataset.embedSrc).toBe(
      "https://www.youtube.com/embed/zYmCQJtJM9Q",
    );

    const scroller = mountEl.querySelector<HTMLElement>(".cm-scroller")!;
    // Simulate standalone workspace offset to the right of a 252px Outline sidebar
    // and below toolbar + format bar + Note Title header (y=120..772)
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1080,
    });
    vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(
      mockRect(252, 120, 828, 652),
    );
    vi.spyOn(viewport!, "getBoundingClientRect").mockReturnValue(
      mockRect(304, 150, 720, 360),
    );

    const emitted: EmbedPortalSlot[][] = [];
    const bridge = new EmbedPortalBridge(document, window, (slots) => {
      emitted.push(slots);
    });
    bridge.setEnabled(true);
    bridge.syncNow();

    const latest = emitted[emitted.length - 1];
    expect(latest).toHaveLength(1);
    expect(latest[0]).toMatchObject({
      src: "https://www.youtube.com/embed/zYmCQJtJM9Q",
      visible: true,
      clipLeft: 304,
      clipTop: 150,
      clipWidth: 720,
      clipHeight: 360,
    });

    bridge.destroy();
    adapter.destroy();
  });
});
