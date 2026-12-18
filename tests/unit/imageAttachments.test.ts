import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import {
  buildEmbeddedImageMarkdown,
  deriveImageAltText,
  extractReferencedNoteImageKeys,
  prepareImageFileForUpload,
  resolveAllowedImageMime,
  shouldHandlePasteAsImage,
} from "../../src/editor/markdown/imageAttachments";
import { encodeNoteHtml } from "../../src/editor/markdown/notePayload";
import { renderMarkdownToSafeHtml } from "../../src/editor/markdown/sanitizer";
import {
  IPC_CHANNEL,
  type HostToIframeMessage,
  type IframeToHostMessage,
} from "../../src/shared/ipc";
import type { PluginSettings } from "../../src/shared/types";

// 1x1 transparent PNG bytes
const TINY_PNG_BYTES = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0,
  0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120,
  156, 99, 248, 207, 192, 0, 0, 3, 1, 1, 0, 24, 221, 141, 176, 0, 0, 0, 0, 73,
  69, 78, 68, 174, 66, 96, 130,
]);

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

function makeFakeDataTransfer(opts: {
  files?: File[];
  plainText?: string;
  html?: string;
}): DataTransfer {
  const files = opts.files ?? [];
  const items = files.map((file) => ({
    kind: "file",
    type: file.type,
    getAsFile: () => file,
  }));
  return {
    files: files as unknown as FileList,
    items: items as unknown as DataTransferItemList,
    types: files.length > 0 ? ["Files"] : [],
    dropEffect: "none",
    getData: (type: string) => {
      if (type === "text/plain") return opts.plainText ?? "";
      if (type === "text/html") return opts.html ?? "";
      return "";
    },
  } as unknown as DataTransfer;
}

describe("REQ-07: Image Attachment Validation, Encoding & Orphan Key Tracking", () => {
  it("whitelists PNG/JPEG/WebP/GIF strictly and rejects SVG or non-image files", () => {
    expect(resolveAllowedImageMime("image/png")).toBe("image/png");
    expect(resolveAllowedImageMime("image/jpg")).toBe("image/jpeg");
    expect(resolveAllowedImageMime("image/webp")).toBe("image/webp");
    expect(resolveAllowedImageMime("image/gif")).toBe("image/gif");
    expect(resolveAllowedImageMime("", "plot.JPG")).toBe("image/jpeg");
    expect(
      resolveAllowedImageMime("application/octet-stream", "fig.webp"),
    ).toBe("image/webp");

    expect(resolveAllowedImageMime("image/svg+xml", "icon.svg")).toBeNull();
    expect(resolveAllowedImageMime("application/pdf", "paper.pdf")).toBeNull();
    expect(resolveAllowedImageMime("", "notes.txt")).toBeNull();
  });

  it("distinguishes true image pastes from spreadsheet/rich-text pastes with preview bitmaps", () => {
    const pngFile = new File([TINY_PNG_BYTES], "plot.png", {
      type: "image/png",
    });
    expect(
      shouldHandlePasteAsImage(
        makeFakeDataTransfer({ files: [pngFile], plainText: "" }),
      ),
    ).toBe(true);
    expect(
      shouldHandlePasteAsImage(
        makeFakeDataTransfer({ files: [pngFile], plainText: "plot.png" }),
      ),
    ).toBe(true);
    expect(
      shouldHandlePasteAsImage(
        makeFakeDataTransfer({
          files: [pngFile],
          plainText: "Column A\tColumn B",
          html: "<table><tr><td>Column A</td></tr></table>",
        }),
      ),
    ).toBe(false);
  });

  it("prepares valid image files to base64 + data URL and rejects SVG or empty files", async () => {
    const pngFile = new File([TINY_PNG_BYTES], "architecture-v2.png", {
      type: "image/png",
    });
    const prepared = await prepareImageFileForUpload(pngFile);
    expect(prepared.mimeType).toBe("image/png");
    expect(prepared.altText).toBe("architecture-v2");
    expect(prepared.bytesBase64.length).toBeGreaterThan(20);
    expect(prepared.dataUrl).toBe(
      `data:image/png;base64,${prepared.bytesBase64}`,
    );
    expect(deriveImageAltText("image.png")).toBe("Image");
    expect(
      buildEmbeddedImageMarkdown([
        { altText: "Plot [1]", imageSrc: "zotero://note-image/AB12CD34" },
      ]),
    ).toBe("![Plot \\[1\\]](zotero://note-image/AB12CD34)");

    const svgFile = new File(["<svg></svg>"], "bad.svg", {
      type: "image/svg+xml",
    });
    await expect(prepareImageFileForUpload(svgFile)).rejects.toThrow(
      /Unsupported image format/,
    );
    const emptyFile = new File([], "empty.png", { type: "image/png" });
    await expect(prepareImageFileForUpload(emptyFile)).rejects.toThrow(/empty/);
  });

  it("extracts referenced attachment keys accurately for orphan cleanup on save", () => {
    const mdWithTwo = [
      "![Fig 1](zotero://note-image/KEY00001)",
      "",
      "![Fig 2](zotero://note-image/KEY00002)",
    ].join("\n");
    const htmlWithTwo = encodeNoteHtml(
      mdWithTwo,
      renderMarkdownToSafeHtml(mdWithTwo),
    ).html;
    expect(
      Array.from(extractReferencedNoteImageKeys(htmlWithTwo)).sort(),
    ).toEqual(["KEY00001", "KEY00002"]);

    // After deleting Fig 2, KEY00002 is no longer referenced -> eligible for orphan eraseTx()
    const mdAfterDelete = "![Fig 1](zotero://note-image/KEY00001)";
    const htmlAfterDelete = encodeNoteHtml(
      mdAfterDelete,
      renderMarkdownToSafeHtml(mdAfterDelete),
    ).html;
    expect(Array.from(extractReferencedNoteImageKeys(htmlAfterDelete))).toEqual(
      ["KEY00001"],
    );
  });
});

describe("REQ-07: Live Image Paste, Drag-and-Drop, Lightbox Zoom & Missing-Image Fallback", () => {
  let host: HTMLDivElement;
  let adapter: CodeMirrorEditorAdapter;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    adapter = new CodeMirrorEditorAdapter();
  });

  afterEach(() => {
    adapter.destroy();
    host.remove();
    document
      .querySelectorAll(".prism-lightbox-overlay")
      .forEach((el) => el.remove());
  });

  it("embeds pasted screenshots & dropped images, zooms in lightbox, and handles missing attachments gracefully", async () => {
    const uploadedDataByKey = new Map<string, string>();
    let seq = 0;

    adapter.setImageUploader(async (prepared) => {
      seq += 1;
      const key = `IMG0000${seq}`;
      uploadedDataByKey.set(key, prepared.dataUrl);
      return {
        imageSrc: `zotero://note-image/${key}`,
        attachmentKey: key,
      };
    });
    adapter.setNoteImageResolver(async (key) => {
      return uploadedDataByKey.get(key) ?? null;
    });

    await adapter.mount(host, { mode: "live", theme: "dark" });
    adapter.setMarkdown("# Experiment Results");

    // 1. Clipboard image paste (`Ctrl/Cmd + V`)
    const cmContent = host.querySelector<HTMLElement>(".cm-content")!;
    const pastedFile = new File([TINY_PNG_BYTES], "loss-curve.png", {
      type: "image/png",
    });
    const pasteEvent = new Event("paste", {
      bubbles: true,
      cancelable: true,
    }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, "clipboardData", {
      value: makeFakeDataTransfer({ files: [pastedFile], plainText: "" }),
    });
    cmContent.dispatchEvent(pasteEvent);
    expect(pasteEvent.defaultPrevented).toBe(true);

    // Wait for async file read + upload + hydration microtasks
    await new Promise((r) => setTimeout(r, 30));

    expect(adapter.getMarkdown()).toContain(
      "![loss-curve](zotero://note-image/IMG00001)",
    );

    // 2. Rendered image appears inline with zoom button & opens click-to-zoom Lightbox
    const imgEl = host.querySelector<HTMLImageElement>(
      'img[data-attachment-key="IMG00001"]',
    );
    expect(imgEl).not.toBeNull();
    expect(imgEl?.src).toContain("data:image/png;base64,");
    expect(imgEl?.classList.contains("is-zoomable")).toBe(true);

    imgEl!.click();
    const lightbox = document.querySelector<HTMLElement>(
      ".prism-lightbox-overlay",
    );
    expect(lightbox).not.toBeNull();
    expect(
      lightbox?.querySelector(".prism-lightbox-caption")?.textContent,
    ).toBe("loss-curve");

    const zoomReadout = lightbox!.querySelector<HTMLButtonElement>(
      '[data-lightbox-action="zoom-reset"]',
    )!;
    expect(zoomReadout.textContent).toBe("100%");

    // Zoom in -> 125%
    lightbox!
      .querySelector<HTMLButtonElement>('[data-lightbox-action="zoom-in"]')!
      .click();
    expect(zoomReadout.textContent).toBe("125%");

    // Double-click resets to 100%, double-click again toggles to 200%
    const lbImg = lightbox!.querySelector<HTMLImageElement>(
      ".prism-lightbox-img",
    )!;
    lbImg.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(zoomReadout.textContent).toBe("100%");
    lbImg.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(zoomReadout.textContent).toBe("200%");

    // Escape closes lightbox
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(document.querySelector(".prism-lightbox-overlay")).toBeNull();

    // 3. Local file drag-and-drop shows drop zone on dragenter and embeds on drop
    const pane = host.querySelector<HTMLElement>(".prism-editor-pane")!;
    const dropZone = host.querySelector<HTMLElement>(".prism-image-dropzone")!;
    const droppedFile = new File([TINY_PNG_BYTES], "ablation.webp", {
      type: "image/webp",
    });

    const dragEnter = new Event("dragenter", {
      bubbles: true,
      cancelable: true,
    }) as DragEvent;
    Object.defineProperty(dragEnter, "dataTransfer", {
      value: makeFakeDataTransfer({ files: [droppedFile] }),
    });
    pane.dispatchEvent(dragEnter);
    expect(dropZone.hidden).toBe(false);

    const dropEvent = new Event("drop", {
      bubbles: true,
      cancelable: true,
    }) as DragEvent;
    Object.defineProperty(dropEvent, "dataTransfer", {
      value: makeFakeDataTransfer({ files: [droppedFile] }),
    });
    pane.dispatchEvent(dropEvent);
    expect(dropZone.hidden).toBe(true);

    await new Promise((r) => setTimeout(r, 30));
    expect(adapter.getMarkdown()).toContain(
      "![ablation](zotero://note-image/IMG00002)",
    );

    // 4. Missing/deleted attachment key renders graceful non-crashing fallback pill
    //    and hides the Zoom button cleanly
    adapter.setMarkdown("![Deleted plot](zotero://note-image/MISSING9)");
    await new Promise((r) => setTimeout(r, 30));
    const fallback = host.querySelector<HTMLElement>(
      ".prism-live-image-fallback",
    );
    expect(fallback).not.toBeNull();
    expect(fallback?.textContent).toContain("Image unavailable");
    const hiddenZoomBtn = host.querySelector<HTMLButtonElement>(
      ".prism-image-zoom-btn",
    );
    expect(hiddenZoomBtn?.hidden).toBe(true);

    // 5. Escaped brackets in filenames (`Experiment [v2].png`) render cleanly in Live mode
    adapter.setMarkdown("![Experiment \\[v2\\]](zotero://note-image/IMG00001)");
    await new Promise((r) => setTimeout(r, 30));
    const bracketImg = host.querySelector<HTMLImageElement>(
      'img[data-attachment-key="IMG00001"]',
    );
    expect(bracketImg).not.toBeNull();
    expect(bracketImg?.alt).toBe("Experiment [v2]");

    // 6. Dropping an unsupported SVG file prevents navigation and shows an error toast
    const svgFile = new File(["<svg></svg>"], "vector.svg", {
      type: "image/svg+xml",
    });
    const badDrop = new Event("drop", {
      bubbles: true,
      cancelable: true,
    }) as DragEvent;
    Object.defineProperty(badDrop, "dataTransfer", {
      value: makeFakeDataTransfer({ files: [svgFile] }),
    });
    pane.dispatchEvent(badDrop);
    expect(badDrop.defaultPrevented).toBe(true);
    const toast = host.querySelector<HTMLElement>(".prism-image-toast")!;
    expect(toast.hidden).toBe(false);
    expect(toast.classList.contains("is-error")).toBe(true);
    expect(toast.textContent).toContain("Only PNG, JPG, WebP, and GIF");

    // 7. Lightbox open/close notifies listeners (used to suspend remote <browser> embeds)
    const lbStates: boolean[] = [];
    adapter.onLightboxChange((open) => lbStates.push(open));
    bracketImg!.click();
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(lbStates).toEqual([true, false]);
  });
});

describe("REQ-07: Full Iframe <-> Host IPC Image Storage & Save Pruning", () => {
  const postedMessages: IframeToHostMessage[] = [];
  let postMessageSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    postedMessages.length = 0;
    document.body.innerHTML = `
      <div id="prism-notes-app">
        <span id="prism-word-stats">0 words</span>
        <span id="prism-save-status" data-state="ready"><span class="prism-status-label">Ready</span></span>
        <button id="prism-native-btn" type="button">Native</button>
        <div id="prism-legacy-banner" hidden></div>
        <div id="prism-conflict-banner" hidden></div>
        <section id="prism-diff-drawer" hidden></section>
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
  });

  it("sends STORE_IMAGE_ATTACHMENT, pre-caches data URL on STORE_IMAGE_RESPONSE, and saves data-attachment-key", async () => {
    await import("../../src/editor/main");
    await vi.advanceTimersByTimeAsync(10);

    // Load a brand-new note (noteId = 0)
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          channel: IPC_CHANNEL,
          instanceId: "default",
          type: "NOTE_LOAD",
          payload: {
            noteId: 0,
            html: "",
            readOnly: false,
            theme: "light",
            settings: DEFAULT_SETTINGS,
          },
        } satisfies HostToIframeMessage,
        source: null,
      }),
    );

    postedMessages.length = 0;

    // Paste a PNG image into the brand-new note
    const cmContent = document.querySelector<HTMLElement>(".cm-content")!;
    const pngFile = new File([TINY_PNG_BYTES], "screen.png", {
      type: "image/png",
    });
    const pasteEvent = new Event("paste", {
      bubbles: true,
      cancelable: true,
    }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, "clipboardData", {
      value: makeFakeDataTransfer({ files: [pngFile], plainText: "" }),
    });
    cmContent.dispatchEvent(pasteEvent);

    // Flush FileReader / arrayBuffer microtasks
    await vi.advanceTimersByTimeAsync(20);

    const storeReq = postedMessages.find(
      (
        m,
      ): m is Extract<
        IframeToHostMessage,
        { type: "STORE_IMAGE_ATTACHMENT" }
      > => m.type === "STORE_IMAGE_ATTACHMENT",
    );
    expect(storeReq).toBeDefined();
    expect(storeReq?.payload.mimeType).toBe("image/png");
    expect(storeReq?.payload.fileName).toBe("screen.png");

    // Host persists brand-new note (id -> 555) and imports embedded image (key -> NEWIMG01)
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          channel: IPC_CHANNEL,
          instanceId: "default",
          type: "STORE_IMAGE_RESPONSE",
          payload: {
            requestId: storeReq!.payload.requestId,
            ok: true,
            attachmentKey: "NEWIMG01",
            imageSrc: "zotero://note-image/NEWIMG01",
            savedNoteId: 555,
          },
        } satisfies HostToIframeMessage,
        source: null,
      }),
    );

    await vi.advanceTimersByTimeAsync(20);

    // Because data URL was pre-cached on STORE_IMAGE_RESPONSE, NO RESOLVE_NOTE_IMAGE round-trip is needed!
    expect(postedMessages.some((m) => m.type === "RESOLVE_NOTE_IMAGE")).toBe(
      false,
    );
    const renderedImg = document.querySelector<HTMLImageElement>(
      'img[data-attachment-key="NEWIMG01"]',
    );
    expect(renderedImg).not.toBeNull();
    expect(renderedImg?.src).toContain("data:image/png;base64,");

    // Auto-save after 1500ms persists noteId 555 with native `data-attachment-key="NEWIMG01"`
    await vi.advanceTimersByTimeAsync(1600);
    const saveMsg = postedMessages.find(
      (m): m is Extract<IframeToHostMessage, { type: "NOTE_SAVE" }> =>
        m.type === "NOTE_SAVE",
    );
    expect(saveMsg).toBeDefined();
    expect(saveMsg?.payload.noteId).toBe(555);
    expect(saveMsg?.payload.html).toContain('data-attachment-key="NEWIMG01"');

    // Race-safety check: switching to another note mid-upload must NOT insert Note A's image into Note B
    postedMessages.length = 0;
    const pasteEvent2 = new Event("paste", {
      bubbles: true,
      cancelable: true,
    }) as ClipboardEvent;
    Object.defineProperty(pasteEvent2, "clipboardData", {
      value: makeFakeDataTransfer({ files: [pngFile], plainText: "" }),
    });
    cmContent.dispatchEvent(pasteEvent2);
    await vi.advanceTimersByTimeAsync(20);
    const lateReq = postedMessages.find(
      (
        m,
      ): m is Extract<
        IframeToHostMessage,
        { type: "STORE_IMAGE_ATTACHMENT" }
      > => m.type === "STORE_IMAGE_ATTACHMENT",
    );
    expect(lateReq).toBeDefined();

    // User switches to Note 999 BEFORE host finishes storing Note 555's image
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          channel: IPC_CHANNEL,
          instanceId: "default",
          type: "NOTE_LOAD",
          payload: {
            noteId: 999,
            html: "<p>Different note</p>",
            readOnly: false,
            theme: "light",
            settings: DEFAULT_SETTINGS,
          },
        } satisfies HostToIframeMessage,
        source: null,
      }),
    );

    // Late STORE_IMAGE_RESPONSE arrives -> must be ignored cleanly
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          channel: IPC_CHANNEL,
          instanceId: "default",
          type: "STORE_IMAGE_RESPONSE",
          payload: {
            requestId: lateReq!.payload.requestId,
            ok: true,
            attachmentKey: "LATEIMG2",
            imageSrc: "zotero://note-image/LATEIMG2",
            savedNoteId: 555,
          },
        } satisfies HostToIframeMessage,
        source: null,
      }),
    );
    await vi.advanceTimersByTimeAsync(20);
    expect(
      document.querySelector('img[data-attachment-key="LATEIMG2"]'),
    ).toBeNull();
    expect(document.querySelector(".cm-content")?.textContent).toContain(
      "Different note",
    );
  });
});
