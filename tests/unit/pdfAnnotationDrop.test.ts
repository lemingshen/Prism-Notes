import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import {
  decodeNoteHtml,
  encodeNoteHtml,
} from "../../src/editor/markdown/notePayload";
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
  X_ZOTERO_ANNOTATIONS_MIME,
  ZOTERO_ANNOTATION_MIME,
  buildPdfAnnotationDeepLink,
  classifyExternalEditorDrag,
  extractDropPayloadBundle,
  formatPdfAnnotationsToMarkdown,
  formatSinglePdfAnnotationMarkdown,
  getDataTransferTypes,
  hasPdfAnnotationDragTypes,
  parsePdfAnnotationDropPayload,
  type ChromeBridgedDragMeta,
  type ChromeBridgedDropData,
} from "../../src/shared/pdfAnnotations";
import type { AnnotationPayload, PluginSettings } from "../../src/shared/types";

function makeFakeDataTransfer(
  data: Record<string, string>,
  extraTypes: string[] = [],
): DataTransfer {
  const types = Array.from(new Set([...Object.keys(data), ...extraTypes]));
  return {
    types,
    files: [] as unknown as FileList,
    items: [] as unknown as DataTransferItemList,
    dropEffect: "none",
    effectAllowed: "all",
    getData(mime: string) {
      return data[mime] ?? "";
    },
    setData(mime: string, value: string) {
      data[mime] = value;
      if (!types.includes(mime)) {
        types.push(mime);
      }
    },
    clearData() {
      for (const k of Object.keys(data)) {
        delete data[k];
      }
      types.length = 0;
    },
    setDragImage() {
      // no-op
    },
  } as unknown as DataTransfer;
}

function createDragEventWithDataTransfer(
  type: "dragenter" | "dragover" | "dragleave" | "drop",
  dataTransfer: DataTransfer,
  coords: { clientX?: number; clientY?: number } = {},
): DragEvent {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: coords.clientX ?? 40,
    clientY: coords.clientY ?? 40,
  }) as unknown as DragEvent;
  Object.defineProperty(event, "dataTransfer", {
    value: dataTransfer,
    configurable: true,
  });
  return event;
}

describe("REQ-20: Drag-and-Drop PDF Annotation Ingestion (All Annotation Types)", () => {
  describe("Firefox 128+ / Zotero 8 DataTransfer.types & Chrome drag-meta detection (AC2)", () => {
    it("reads standard Array types and legacy array-like types using includes() semantics", () => {
      const dtArray = makeFakeDataTransfer({
        [ZOTERO_ANNOTATION_MIME]: "[]",
        "text/plain": "quote",
      });
      expect(getDataTransferTypes(dtArray)).toEqual([
        ZOTERO_ANNOTATION_MIME,
        "text/plain",
      ]);
      expect(hasPdfAnnotationDragTypes(dtArray)).toBe(true);
      expect(classifyExternalEditorDrag(dtArray)).toBe("annotation");

      // Legacy DOMStringList-like object (no .includes, only .length & numeric indexing)
      const domStringListLike = {
        length: 1,
        0: X_ZOTERO_ANNOTATIONS_MIME,
      };
      const dtLegacy = {
        types: domStringListLike,
      } as unknown as DataTransfer;
      expect(hasPdfAnnotationDragTypes(dtLegacy)).toBe(true);
      expect(classifyExternalEditorDrag(dtLegacy)).toBe("annotation");

      // Unprivileged iframe where Gecko stripped custom types, bridged by Chrome dragMeta
      const strippedDt = makeFakeDataTransfer({ "text/plain": "" });
      const freshMeta: ChromeBridgedDragMeta = {
        hasAnnotationPayload: true,
        hasTextPayload: true,
        types: [ZOTERO_ANNOTATION_MIME, "text/plain"],
        timestamp: Date.now(),
      };
      expect(hasPdfAnnotationDragTypes(strippedDt, freshMeta)).toBe(true);
      expect(classifyExternalEditorDrag(strippedDt, freshMeta)).toBe(
        "annotation",
      );

      // Plain text drag (raw PDF text selection)
      const textOnlyDt = makeFakeDataTransfer({ "text/plain": "raw passage" });
      expect(hasPdfAnnotationDragTypes(textOnlyDt)).toBe(false);
      expect(classifyExternalEditorDrag(textOnlyDt)).toBe("text");
    });
  });

  describe("Multi-format PDF annotation parser & all 4 native annotation types (AC1–AC3)", () => {
    it("parses Zotero 7/8 native zotero/annotation JSON array covering Highlight, Underline, Sticky Note, and Image", () => {
      const tinyPng =
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
      const rawZoteroPayload = JSON.stringify([
        {
          id: "ANN_HL01",
          type: "highlight",
          text: "Self-attention relates different positions of a single sequence.",
          color: "#ffd400",
          comment: "Core mechanism of Transformers.",
          position: { pageIndex: 1 },
          pageLabel: "2",
          tags: [{ name: "architecture" }],
          attachmentItemID: 42,
        },
        {
          id: "ANN_UL02",
          type: "underline",
          text: "Multi-head attention allows joint attention to different subspaces.",
          color: "#2ea8e5",
          position: { pageIndex: 3 },
          pageLabel: "4",
          attachmentItemID: 42,
        },
        {
          id: "ANN_NT03",
          type: "note",
          comment:
            "Compare scaling factor 1/sqrt(d_k) with additive attention.",
          color: "#ff6666",
          position: { pageIndex: 3 },
          pageLabel: "4",
          attachmentItemID: 42,
        },
        {
          id: "ANN_IM04",
          type: "image",
          comment: "Scaled dot-product attention diagram.",
          image: tinyPng,
          color: "#5fb236",
          position: { pageIndex: 3, rects: [[72, 120, 300, 280]] },
          pageLabel: "4",
          attachmentItemID: 42,
        },
      ]);

      const parsed = parsePdfAnnotationDropPayload({
        zoteroAnnotation: rawZoteroPayload,
        plainText: "fallback text",
      });
      expect(parsed.kind).toBe("annotations");
      if (parsed.kind !== "annotations") return;
      expect(parsed.source).toBe("zotero/annotation");
      expect(parsed.annotations).toHaveLength(4);

      expect(parsed.annotations[0]).toMatchObject({
        type: "highlight",
        annotationKey: "ANN_HL01",
        attachmentItemId: 42,
        pageIndex: 1,
        pageLabel: "2",
        quote:
          "Self-attention relates different positions of a single sequence.",
        comment: "Core mechanism of Transformers.",
        color: "#ffd400",
        tags: ["architecture"],
      });
      expect(parsed.annotations[1]).toMatchObject({
        type: "underline",
        annotationKey: "ANN_UL02",
        quote:
          "Multi-head attention allows joint attention to different subspaces.",
      });
      expect(parsed.annotations[2]).toMatchObject({
        type: "note",
        annotationKey: "ANN_NT03",
        quote: undefined,
        comment: "Compare scaling factor 1/sqrt(d_k) with additive attention.",
      });
      expect(parsed.annotations[3]).toMatchObject({
        type: "image",
        annotationKey: "ANN_IM04",
        imageDataUrl: tinyPng,
        comment: "Scaled dot-product attention diagram.",
      });
    });

    it("parses text/x-zotero-annotations payloads including Group Library URIs", () => {
      const payload = JSON.stringify({
        type: "highlight",
        attachmentURI: "http://zotero.org/groups/551234/items/GRPATT99",
        annotationKey: "GRPANN01",
        pageIndex: 6,
        pageLabel: "7",
        quote: "Shared lab group finding.",
        citationLabel: "Smith et al., 2025",
      });

      const parsed = parsePdfAnnotationDropPayload({
        xZoteroAnnotations: payload,
      });
      expect(parsed.kind).toBe("annotations");
      if (parsed.kind !== "annotations") return;
      expect(parsed.source).toBe("text/x-zotero-annotations");
      expect(parsed.annotations[0]).toMatchObject({
        type: "highlight",
        libraryType: "group",
        groupId: 551234,
        attachmentKey: "GRPATT99",
        annotationKey: "GRPANN01",
        pageIndex: 6,
        pageLabel: "7",
      });
      expect(buildPdfAnnotationDeepLink(parsed.annotations[0])).toBe(
        "zotero://open-pdf/groups/551234/items/GRPATT99?page=7&annotation=GRPANN01",
      );
    });

    it("parses HTML data-annotation markup (highlight, underline, image, citation, and comment)", () => {
      const hlMeta = encodeURIComponent(
        JSON.stringify({
          attachmentURI: "http://zotero.org/users/999/items/PDFKEY12",
          annotationKey: "HTMLHL01",
          color: "#ffd400",
          pageLabel: "11",
          position: { pageIndex: 10 },
        }),
      );
      const ulMeta = encodeURIComponent(
        JSON.stringify({
          attachmentURI: "http://zotero.org/users/999/items/PDFKEY12",
          annotationKey: "HTMLUL02",
          color: "#2ea8e5",
          pageLabel: "12",
          position: { pageIndex: 11 },
        }),
      );
      const html = `
        <p>
          <span class="highlight" data-annotation="${hlMeta}">“Quoted evidence from PDF”</span>
          <span class="citation">(Vaswani et al., 2017, p. 11)</span>
          Key insight here
        </p>
        <p>
          <span class="underline" data-annotation="${ulMeta}">Underlined claim</span>
          <span class="citation">(Vaswani et al., 2017, p. 12)</span>
        </p>
      `;

      const parsed = parsePdfAnnotationDropPayload({ html });
      expect(parsed.kind).toBe("annotations");
      if (parsed.kind !== "annotations") return;
      expect(parsed.source).toBe("text/html");
      expect(parsed.annotations).toHaveLength(2);
      expect(parsed.annotations[0]).toMatchObject({
        type: "highlight",
        attachmentKey: "PDFKEY12",
        annotationKey: "HTMLHL01",
        quote: "Quoted evidence from PDF",
        citationLabel: "Vaswani et al., 2017",
        comment: "Key insight here",
        pageLabel: "11",
      });
      expect(parsed.annotations[1]).toMatchObject({
        type: "underline",
        attachmentKey: "PDFKEY12",
        annotationKey: "HTMLUL02",
        quote: "Underlined claim",
      });
    });

    it("parses fallback JSON and raw dragged PDF text cleanly", () => {
      const fallbackJson = JSON.stringify({
        type: "note",
        attachmentKey: "FALLBK01",
        annotationKey: "NOTEKEY9",
        pageIndex: 2,
        comment: "Verify sample size in Table 2.",
      });
      const jsonParsed = parsePdfAnnotationDropPayload({
        plainText: fallbackJson,
      });
      expect(jsonParsed.kind).toBe("annotations");
      if (jsonParsed.kind === "annotations") {
        expect(jsonParsed.source).toBe("fallback-json");
        expect(jsonParsed.annotations[0].type).toBe("note");
        expect(jsonParsed.annotations[0].comment).toBe(
          "Verify sample size in Table 2.",
        );
      }

      const rawParsed = parsePdfAnnotationDropPayload({
        plainText: "Raw paragraph dragged directly from PDF canvas.",
      });
      expect(rawParsed).toEqual({
        kind: "raw-text",
        text: "Raw paragraph dragged directly from PDF canvas.",
      });
    });

    it("formats all 4 annotation types into clean Markdown with clickable Zotero deep links", () => {
      const annotations: AnnotationPayload[] = [
        {
          type: "highlight",
          libraryType: "library",
          attachmentKey: "ATT00001",
          annotationKey: "HL000001",
          pageIndex: 4,
          pageLabel: "5",
          quote: "Attention is all you need.",
          comment: "Landmark claim.",
          citationLabel: "Vaswani et al., 2017",
        },
        {
          type: "underline",
          libraryType: "library",
          attachmentKey: "ATT00001",
          annotationKey: "UL000002",
          pageIndex: 5,
          pageLabel: "6",
          quote: "O(1) sequential operations.",
          citationLabel: "Vaswani et al., 2017",
        },
        {
          type: "note",
          libraryType: "library",
          attachmentKey: "ATT00001",
          annotationKey: "NT000003",
          pageIndex: 6,
          pageLabel: "7",
          comment: "Follow up on positional encoding ablations.",
          citationLabel: "Vaswani et al., 2017",
        },
        {
          type: "image",
          libraryType: "library",
          attachmentKey: "ATT00001",
          annotationKey: "IM000004",
          pageIndex: 2,
          pageLabel: "3",
          imageSrc: "zotero://note-image/IMGKEY88",
          comment: "Transformer encoder-decoder architecture.",
          citationLabel: "Vaswani et al., 2017",
        },
      ];

      const md = formatPdfAnnotationsToMarkdown(annotations);
      expect(md).toContain(
        "> Attention is all you need. [(Vaswani et al., 2017, p. 5)](zotero://open-pdf/library/items/ATT00001?page=5&annotation=HL000001)",
      );
      expect(md).toContain("Landmark claim.");
      expect(md).toContain(
        "> <u>O(1) sequential operations.</u> [(Vaswani et al., 2017, p. 6)](zotero://open-pdf/library/items/ATT00001?page=6&annotation=UL000002)",
      );
      expect(md).toContain(
        "> **Note:** Follow up on positional encoding ablations. [(Vaswani et al., 2017, p. 7)](zotero://open-pdf/library/items/ATT00001?page=7&annotation=NT000003)",
      );
      expect(md).toContain(
        "![Figure — Vaswani et al., 2017, p. 3](zotero://note-image/IMGKEY88)",
      );
      expect(md).toContain(
        "[Figure — Vaswani et al., 2017, p. 3](zotero://open-pdf/library/items/ATT00001?page=3&annotation=IM000004)",
      );
      expect(md).toContain("> Transformer encoder-decoder architecture.");

      // Area snapshot graceful fallback when image binary is unavailable
      const noImageMd = formatSinglePdfAnnotationMarkdown({
        type: "image",
        libraryType: "library",
        attachmentKey: "ATT00001",
        annotationKey: "IM000005",
        pageIndex: 1,
        pageLabel: "2",
        citationLabel: "Doe, 2024",
      });
      expect(noImageMd).toContain(
        "[Area Snapshot — Doe, 2024, p. 2](zotero://open-pdf/library/items/ATT00001?page=2&annotation=IM000005)",
      );

      // Multiline underline wraps each line independently so Live Preview hides tags per line
      const multilineUnderline = formatSinglePdfAnnotationMarkdown({
        type: "underline",
        libraryType: "library",
        attachmentKey: "ATT00001",
        annotationKey: "UL000099",
        pageIndex: 7,
        pageLabel: "8",
        quote: "First underlined line\nSecond underlined line",
        citationLabel: "Doe, 2024",
      });
      expect(multilineUnderline).toContain(
        "> <u>First underlined line</u>\n> <u>Second underlined line</u> [(Doe, 2024, p. 8)](zotero://open-pdf/library/items/ATT00001?page=8&annotation=UL000099)",
      );
    });

    it("merges Chrome-bridged __prismDroppedData ahead of unprivileged DataTransfer.getData", () => {
      const strippedDt = makeFakeDataTransfer({
        "text/plain": "Plain fallback",
      });
      const bridged: ChromeBridgedDropData = {
        "zotero/annotation": JSON.stringify([
          {
            id: "BRIDGED1",
            type: "highlight",
            text: "Bridged from Chrome host",
            attachmentItemID: 77,
            position: { pageIndex: 0 },
            pageLabel: "1",
          },
        ]),
        "text/plain": "Plain fallback",
      };
      const bundle = extractDropPayloadBundle(strippedDt, bridged);
      const parsed = parsePdfAnnotationDropPayload(bundle);
      expect(parsed.kind).toBe("annotations");
      if (parsed.kind === "annotations") {
        expect(parsed.annotations[0].annotationKey).toBe("BRIDGED1");
      }
    });
  });

  describe("IPC validation for RESOLVE_PDF_ANNOTATIONS / PDF_ANNOTATIONS_RESOLVED", () => {
    it("validates structured PDF annotation resolution messages strictly", () => {
      const validAnn: AnnotationPayload = {
        type: "highlight",
        libraryType: "library",
        attachmentKey: "ABCD1234",
        annotationKey: "EFGH5678",
        pageIndex: 0,
        pageLabel: "1",
        quote: "Hello",
      };

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "inst-20",
            type: "RESOLVE_PDF_ANNOTATIONS",
            payload: {
              requestId: "pdfann-1",
              noteId: 101,
              annotations: [validAnn],
            },
          },
          "inst-20",
        ),
      ).toBe(true);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "inst-20",
            type: "PDF_ANNOTATIONS_RESOLVED",
            payload: {
              requestId: "pdfann-1",
              annotations: [validAnn],
              savedNoteId: 101,
            },
          },
          "inst-20",
        ),
      ).toBe(true);

      // Rejects invalid imageSrc protocol injection
      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "inst-20",
            type: "PDF_ANNOTATIONS_RESOLVED",
            payload: {
              requestId: "pdfann-1",
              annotations: [
                {
                  ...validAnn,
                  type: "image",
                  imageSrc: "javascript:alert(1)",
                },
              ],
            },
          },
          "inst-20",
        ),
      ).toBe(false);
    });
  });

  describe("CodeMirror drop-cursor indicator & exact caret/drop target insertion (AC1 & AC4)", () => {
    let mountEl: HTMLDivElement;
    let adapter: CodeMirrorEditorAdapter;

    beforeEach(async () => {
      document.body.innerHTML = `<div id="mount"></div>`;
      mountEl = document.getElementById("mount") as HTMLDivElement;
      adapter = new CodeMirrorEditorAdapter();
      await adapter.mount(mountEl, { mode: "live", theme: "light" });
    });

    afterEach(() => {
      adapter.destroy();
      document.body.innerHTML = "";
    });

    it("shows drop-cursor indicator on dragover, hides on dragleave/drop, and inserts annotations cleanly at exact drop target", async () => {
      adapter.setMarkdown("First paragraph.\n\nSecond paragraph.");
      const editorPane = mountEl.querySelector(
        ".prism-editor-pane",
      ) as HTMLElement;
      const dropCursor = mountEl.querySelector(
        ".prism-annotation-drop-cursor",
      ) as HTMLElement;
      expect(dropCursor).not.toBeNull();
      expect(dropCursor.hidden).toBe(true);

      const dropListener = vi.fn();
      adapter.onAnnotationDrop(dropListener);

      const payloadJson = JSON.stringify([
        {
          id: "DROP_HL1",
          type: "highlight",
          text: "Dropped highlight between paragraphs.",
          attachmentKey: "PDFATT01",
          citationLabel: "Smith, 2025",
          position: { pageIndex: 2 },
          pageLabel: "3",
        },
      ]);

      const dt = makeFakeDataTransfer({
        [X_ZOTERO_ANNOTATIONS_MIME]: payloadJson,
        "text/plain": "Dropped highlight between paragraphs.",
      });

      // Hover shows crisp drop-cursor indicator
      const dragOverEv = createDragEventWithDataTransfer("dragover", dt, {
        clientX: 100,
        clientY: 60,
      });
      editorPane.dispatchEvent(dragOverEv);
      expect(dragOverEv.defaultPrevented).toBe(true);
      expect(dropCursor.hidden).toBe(false);
      expect(dropCursor.dataset.dropKind).toBe("annotation");
      expect(dropCursor.textContent).toContain("Drop PDF annotation");

      // Leaving pane hides drop-cursor indicator
      editorPane.dispatchEvent(
        createDragEventWithDataTransfer("dragleave", dt),
      );
      expect(dropCursor.hidden).toBe(true);

      // Position caret right between "First paragraph." and "\n\nSecond paragraph."
      // (jsdom posAtCoords falls back to selection head when layout rects are 0)
      const view = (
        adapter as unknown as {
          view: {
            dispatch: (spec: unknown) => void;
            posAtCoords: (coords: { x: number; y: number }) => number | null;
          };
        }
      ).view;
      vi.spyOn(view, "posAtCoords").mockReturnValue("First paragraph.".length);

      const dropEv = createDragEventWithDataTransfer("drop", dt, {
        clientX: 100,
        clientY: 60,
      });
      editorPane.dispatchEvent(dropEv);
      expect(dropEv.defaultPrevented).toBe(true);
      expect(dropCursor.hidden).toBe(true);

      // Flush microtask queue for async handlePdfAnnotationDrop
      await Promise.resolve();
      await Promise.resolve();

      expect(dropListener).toHaveBeenCalledTimes(1);
      expect(dropListener.mock.calls[0][0]).toMatchObject({
        type: "highlight",
        annotationKey: "DROP_HL1",
        attachmentKey: "PDFATT01",
      });

      const md = adapter.getMarkdown();
      expect(md).toBe(
        "First paragraph.\n\n> Dropped highlight between paragraphs. [(Smith, 2025, p. 3)](zotero://open-pdf/library/items/PDFATT01?page=3&annotation=DROP_HL1)\n\nSecond paragraph.",
      );

      // Dropping mid-sentence snaps cleanly to a line boundary without splitting words in half
      adapter.setMarkdown("Introductory sentence stays intact.");
      vi.spyOn(view, "posAtCoords").mockReturnValue(18); // Middle of "sentence"
      editorPane.dispatchEvent(
        createDragEventWithDataTransfer("drop", dt, {
          clientX: 100,
          clientY: 60,
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
      expect(adapter.getMarkdown()).toBe(
        "Introductory sentence stays intact.\n\n> Dropped highlight between paragraphs. [(Smith, 2025, p. 3)](zotero://open-pdf/library/items/PDFATT01?page=3&annotation=DROP_HL1)\n\n",
      );
    });

    it("inserts raw dragged PDF text at exact character offset and does not hijack internal editor drags", () => {
      adapter.setMarkdown("Alpha Beta");
      const editorPane = mountEl.querySelector(
        ".prism-editor-pane",
      ) as HTMLElement;
      const view = (
        adapter as unknown as {
          view: {
            contentDOM: HTMLElement;
            posAtCoords: (coords: { x: number; y: number }) => number | null;
          };
        }
      ).view;
      vi.spyOn(view, "posAtCoords").mockReturnValue(6); // Right before "Beta"

      // Internal editor drag must NOT be intercepted as external drop
      view.contentDOM.dispatchEvent(new Event("dragstart", { bubbles: true }));
      const internalDt = makeFakeDataTransfer({ "text/plain": "Alpha" });
      const internalOver = createDragEventWithDataTransfer(
        "dragover",
        internalDt,
      );
      editorPane.dispatchEvent(internalOver);
      expect(internalOver.defaultPrevented).toBe(false);
      window.dispatchEvent(new Event("dragend"));

      // External raw text drag inserts at exact drop offset 6
      const externalDt = makeFakeDataTransfer({ "text/plain": "Gamma " });
      const dropEv = createDragEventWithDataTransfer("drop", externalDt, {
        clientX: 80,
        clientY: 20,
      });
      editorPane.dispatchEvent(dropEv);
      expect(dropEv.defaultPrevented).toBe(true);
      expect(adapter.getMarkdown()).toBe("Alpha Gamma Beta");
    });
  });

  describe("Full editor iframe + Chrome IPC annotation resolution (embedded & standalone modes)", () => {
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
              </div>
              <div class="prism-mode-switcher">
                <button type="button" class="prism-mode-btn" data-mode="live" aria-pressed="true">Live</button>
              </div>
              <div class="prism-toolbar-meta">
                <span id="prism-word-stats">0 words</span>
                <span id="prism-save-status" data-state="ready"><span class="prism-status-label">Ready</span></span>
              </div>
            </header>
            <main id="prism-editor-canvas">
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
      const win = window as unknown as {
        __prismDragMeta?: unknown;
        __prismDroppedData?: unknown;
      };
      win.__prismDragMeta = null;
      win.__prismDroppedData = null;
      document.body.innerHTML = "";
    });

    it("resolves Chrome-bridged PDF image & highlight annotations over IPC in standalone mode and cancels stale drops on note switch", async () => {
      await import("../../src/editor/main");
      await vi.advanceTimersByTimeAsync(10);

      const initialMd = "# Reading Notes";
      const encoded = encodeNoteHtml(
        initialMd,
        sanitizeHtml(renderMarkdownRawHtml(initialMd)),
      );

      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "NOTE_LOAD",
            payload: {
              noteId: 777,
              html: encoded.html,
              readOnly: false,
              theme: "dark",
              settings: DEFAULT_SETTINGS,
              windowMode: "standalone",
              noteTitle: "Reading Notes",
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );

      const editorPane = document.querySelector(
        ".prism-editor-pane",
      ) as HTMLElement;
      const tinyPng =
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

      // Simulate Gecko Chrome-privileged bridge populating __prismDroppedData
      (
        window as unknown as { __prismDroppedData?: ChromeBridgedDropData }
      ).__prismDroppedData = {
        "zotero/annotation": JSON.stringify([
          {
            id: "IMG_ANN_9",
            type: "image",
            image: tinyPng,
            comment: "System diagram",
            position: { pageIndex: 5, rects: [[10, 10, 200, 150]] },
            pageLabel: "6",
            attachmentItemID: 88,
          },
        ]),
        "text/plain": "",
      };

      const strippedDt = makeFakeDataTransfer({});
      editorPane.dispatchEvent(
        createDragEventWithDataTransfer("drop", strippedDt),
      );

      const resolveReq = postedMessages.find(
        (
          m,
        ): m is Extract<
          IframeToHostMessage,
          { type: "RESOLVE_PDF_ANNOTATIONS" }
        > => m.type === "RESOLVE_PDF_ANNOTATIONS",
      );
      expect(resolveReq).toBeDefined();
      expect(resolveReq!.payload.noteId).toBe(777);
      expect(resolveReq!.payload.annotations[0]).toMatchObject({
        type: "image",
        annotationKey: "IMG_ANN_9",
        attachmentItemId: 88,
      });

      // Chrome responds with resolved attachmentKey, citation, and synced zotero://note-image/
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "PDF_ANNOTATIONS_RESOLVED",
            payload: {
              requestId: resolveReq!.payload.requestId,
              annotations: [
                {
                  ...resolveReq!.payload.annotations[0],
                  attachmentKey: "PDF88KEY",
                  citationLabel: "Smith et al., 2025",
                  imageSrc: "zotero://note-image/SNAPKEY1",
                  imageDataUrl: undefined,
                },
              ],
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );

      await vi.advanceTimersByTimeAsync(20);
      const snapshotGetter = (
        window as unknown as {
          __prismGetSyncSnapshot?: (consume?: boolean) => string | null;
        }
      ).__prismGetSyncSnapshot;
      const snap = JSON.parse(snapshotGetter?.(false) ?? "{}");
      expect(snap.html).toContain('data-attachment-key="SNAPKEY1"');
      expect(snap.html).toContain(
        "zotero://open-pdf/library/items/PDF88KEY?page=6&amp;annotation=IMG_ANN_9",
      );
      expect(snap.html).toContain("System diagram");
      const decodedSnap = decodeNoteHtml(snap.html);
      expect(decodedSnap.markdown).toContain("zotero://note-image/SNAPKEY1");
      expect(decodedSnap.markdown).toContain(
        "zotero://open-pdf/library/items/PDF88KEY?page=6&annotation=IMG_ANN_9",
      );

      // Now verify stale drop cancellation if user switches to Note 888 before Chrome replies
      (
        window as unknown as { __prismDroppedData?: ChromeBridgedDropData }
      ).__prismDroppedData = {
        "zotero/annotation": JSON.stringify([
          {
            id: "STALE_HL",
            type: "highlight",
            text: "Should never leak into Note 888",
            position: { pageIndex: 0 },
            pageLabel: "1",
            attachmentItemID: 99,
          },
        ]),
      };
      editorPane.dispatchEvent(
        createDragEventWithDataTransfer("drop", makeFakeDataTransfer({})),
      );

      const note888Encoded = encodeNoteHtml(
        "# Second Note",
        sanitizeHtml(renderMarkdownRawHtml("# Second Note")),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            channel: IPC_CHANNEL,
            instanceId: "default",
            type: "NOTE_LOAD",
            payload: {
              noteId: 888,
              html: note888Encoded.html,
              readOnly: false,
              theme: "dark",
              settings: DEFAULT_SETTINGS,
              windowMode: "embedded",
            },
          } satisfies HostToIframeMessage,
          source: null,
        }),
      );
      await vi.advanceTimersByTimeAsync(20);
      const editorText =
        document.querySelector(".cm-content")?.textContent ?? "";
      expect(editorText).toContain("Second Note");
      expect(editorText).not.toContain("Should never leak into Note 888");
    });
  });
});
