import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isExternalPdfReaderConfigured,
  jumpToPdfAnnotationDetailed,
} from "../../src/chrome/pdfAnnotationJump";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import { IPC_CHANNEL, isHostToIframeMessage } from "../../src/shared/ipc";

describe("REQ-24: Broken Link Detection, Deleted Annotation & External Reader Fallback", () => {
  const originalZotero = (globalThis as Record<string, unknown>).Zotero;
  const originalServices = (globalThis as Record<string, unknown>).Services;

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = "";
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
    if (originalZotero === undefined) {
      delete (globalThis as Record<string, unknown>).Zotero;
    } else {
      (globalThis as Record<string, unknown>).Zotero = originalZotero;
    }
    if (originalServices === undefined) {
      delete (globalThis as Record<string, unknown>).Services;
    } else {
      (globalThis as Record<string, unknown>).Services = originalServices;
    }
  });

  describe("AC1: Deleted annotation fallback to target PDF page + non-intrusive toast", () => {
    it("jumps cleanly to ?page={page}, flashes page indicator, and reports deleted-annotation toast (including standalone reader overlay)", async () => {
      const pdfDoc = document.implementation.createHTMLDocument("pdf");
      const viewerContainer = pdfDoc.createElement("div");
      viewerContainer.id = "viewerContainer";
      Object.defineProperty(viewerContainer, "clientHeight", { value: 600 });
      Object.defineProperty(viewerContainer, "scrollHeight", { value: 5000 });
      viewerContainer.scrollTop = 0;

      const page6El = pdfDoc.createElement("div");
      page6El.className = "page";
      page6El.setAttribute("data-page-number", "6");
      Object.defineProperty(page6El, "offsetTop", { value: 2400 });
      viewerContainer.appendChild(page6El);
      pdfDoc.body.appendChild(viewerContainer);

      const readerDoc = document.implementation.createHTMLDocument("reader");

      const pages: Array<Record<string, unknown>> = new Array(6).fill({});
      pages[5] = { div: page6El };

      const fakeHostWin = {
        closed: false,
        focus: vi.fn(),
        matchMedia: () => ({ matches: true }),
        requestAnimationFrame: window.requestAnimationFrame.bind(window),
        cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
        setTimeout: window.setTimeout.bind(window),
        clearTimeout: window.clearTimeout.bind(window),
        Zotero_Tabs: { select: vi.fn() },
      } as unknown as Window;

      const fakeReader = {
        itemID: 201,
        tabID: "tab-pdf-201",
        _isTabClosed: false,
        _window: fakeHostWin,
        _iframeWindow: {
          document: readerDoc,
          setTimeout: window.setTimeout.bind(window),
          clearTimeout: window.clearTimeout.bind(window),
        } as unknown as Window,
        _internalReader: {
          // Annotation DELANN01 is no longer present in the reader's annotations
          _state: { annotations: [{ id: "OTHER_ANN", type: "highlight" }] },
          _primaryView: {
            _iframeWindow: {
              document: pdfDoc,
              setTimeout: window.setTimeout.bind(window),
              clearTimeout: window.clearTimeout.bind(window),
              wrappedJSObject: {
                PDFViewerApplication: { pdfViewer: { _pages: pages } },
              },
            } as unknown as Window,
          },
          setSelectedAnnotations: vi.fn(),
        },
      };

      const readerOpenSpy = vi.fn();
      (globalThis as Record<string, unknown>).Zotero = {
        Libraries: { userLibraryID: 1 },
        Prefs: { get: () => "" },
        Items: {
          getByLibraryAndKeyAsync: vi.fn(async (_lib: number, key: string) => {
            if (key === "ATT00201") {
              return {
                id: 201,
                key: "ATT00201",
                deleted: false,
                isAttachment: () => true,
              };
            }
            if (key === "DELANN01") {
              return {
                id: 999,
                key: "DELANN01",
                deleted: true,
                parentID: 201,
              };
            }
            return null;
          }),
        },
        Reader: {
          _readers: [fakeReader],
          open: readerOpenSpy,
        },
      };

      const outcome = await jumpToPdfAnnotationDetailed(
        "zotero://open-pdf/library/items/ATT00201?page=6&annotation=DELANN01#color=ffd400",
        { showReaderOverlayToast: true },
      );

      expect(outcome).toEqual({
        ok: true,
        status: "annotation-deleted",
        page: 6,
        toast: {
          message: "Original annotation was deleted; jumped to page 6.",
          tone: "warning",
        },
      });
      // Smoothly jumped to page 6 top (`offsetTop - 20`)
      expect(viewerContainer.scrollTop).toBe(2380);
      // Played subtle page-top flash rather than stale annotation rect
      expect(
        page6El.querySelector(".prism-pdf-blink-page-flash"),
      ).not.toBeNull();
      // Displayed non-intrusive floating toast inside PDF reader viewport and auto-cleans it
      const viewportToast = readerDoc.querySelector<HTMLElement>(
        ".prism-pdf-viewport-toast.is-warning",
      );
      expect(viewportToast?.textContent).toBe(
        "Original annotation was deleted; jumped to page 6.",
      );
      vi.advanceTimersByTime(4000);
      expect(readerDoc.querySelector(".prism-pdf-viewport-toast")).toBeNull();
    });

    it("opens closed PDF with page-only location (stripping deleted annotationID) when annotation was deleted in DB", async () => {
      const readerOpenSpy = vi.fn(async () => undefined);
      (globalThis as Record<string, unknown>).Zotero = {
        Libraries: { userLibraryID: 1 },
        Prefs: { get: () => "" },
        Items: {
          getByLibraryAndKeyAsync: vi.fn(async (_lib: number, key: string) => {
            if (key === "ATT00202") {
              return {
                id: 202,
                key: "ATT00202",
                deleted: false,
                isAttachment: () => true,
              };
            }
            return {
              id: 888,
              key: "DELANN02",
              deleted: true,
              parentID: 202,
            };
          }),
        },
        Reader: {
          _readers: [],
          open: readerOpenSpy,
        },
      };

      const jumpPromise = jumpToPdfAnnotationDetailed(
        "zotero://open-pdf/library/items/ATT00202?page=9&annotation=DELANN02",
      );
      await vi.advanceTimersByTimeAsync(4000);
      const outcome = await jumpPromise;

      expect(readerOpenSpy).toHaveBeenCalledWith(
        202,
        { pageIndex: 8 },
        { openInWindow: false },
      );
      expect(outcome).toEqual({
        ok: true,
        status: "annotation-deleted",
        page: 9,
        toast: {
          message: "Original annotation was deleted; jumped to page 9.",
          tone: "warning",
        },
      });
    });
  });

  describe("AC2: Deleted or trashed PDF attachment toast + parent item library selection", () => {
    it("shows 'Source PDF attachment not found' and selects parent item when PDF is in Trash", async () => {
      const selectItems = vi.fn(async () => undefined);
      const tabSelect = vi.fn();
      const focusWin = vi.fn();

      (globalThis as Record<string, unknown>).Zotero = {
        Libraries: { userLibraryID: 1 },
        Items: {
          getByLibraryAndKeyAsync: vi.fn(async () => ({
            id: 301,
            key: "TRASHPDF",
            deleted: true,
            parentID: 555,
          })),
          get: vi.fn((id: number) =>
            id === 555 ? { id: 555, key: "PARENT55", deleted: false } : null,
          ),
        },
        getMainWindow: () => ({
          closed: false,
          focus: focusWin,
          Zotero_Tabs: { select: tabSelect },
          ZoteroPane: { selectItems },
        }),
      };

      const outcome = await jumpToPdfAnnotationDetailed(
        "zotero://open-pdf/library/items/TRASHPDF?page=3&annotation=ANN1",
      );

      expect(outcome).toEqual({
        ok: false,
        status: "attachment-missing",
        selectedParentItemId: 555,
        toast: {
          message: "Source PDF attachment not found",
          tone: "error",
        },
      });
      expect(tabSelect).toHaveBeenCalledWith("zotero-pane", true);
      expect(selectItems).toHaveBeenCalledWith([555]);
      expect(focusWin).toHaveBeenCalled();
    });

    it("falls back to context note's parent bibliographic item when PDF was permanently purged from Trash", async () => {
      const selectItems = vi.fn(async () => undefined);
      const focusWin = vi.fn();

      (globalThis as Record<string, unknown>).Zotero = {
        Libraries: { userLibraryID: 1 },
        Items: {
          getByLibraryAndKeyAsync: vi.fn(async () => null),
          get: vi.fn((id: number) =>
            id === 777 ? { id: 777, key: "PARENT77", deleted: false } : null,
          ),
        },
        getMainWindow: () => ({
          closed: false,
          focus: focusWin,
          ZoteroPane: { selectItems },
        }),
      };

      const outcome = await jumpToPdfAnnotationDetailed(
        "zotero://open-pdf/library/items/PURGED01?page=4&annotation=ANN2",
        { contextNoteItem: { parentID: 777, libraryID: 1 } },
      );

      expect(outcome).toEqual({
        ok: false,
        status: "attachment-missing",
        selectedParentItemId: 777,
        toast: {
          message: "Source PDF attachment not found",
          tone: "error",
        },
      });
      expect(selectItems).toHaveBeenCalledWith([777]);
      expect(focusWin).toHaveBeenCalled();
    });
  });

  describe("AC3: External PDF reader delegation", () => {
    it("detects Zotero's native fileHandler.pdf pref and delegates cleanly to Zotero.FileHandlers.open", async () => {
      const fileOpenSpy = vi.fn(async () => true);
      const readerOpenSpy = vi.fn();

      (globalThis as Record<string, unknown>).Zotero = {
        Libraries: { userLibraryID: 1 },
        Prefs: {
          get: (key: string, global?: boolean) => {
            // Real Zotero stores `fileHandler.pdf` under Zotero branch (global omitted/false)
            if (key === "fileHandler.pdf" && !global) {
              return "/Applications/Skim.app";
            }
            return "";
          },
        },
        Items: {
          getByLibraryAndKeyAsync: vi.fn(async (_lib: number, key: string) => {
            if (key === "EXTPDF01") {
              return {
                id: 401,
                key: "EXTPDF01",
                deleted: false,
                attachmentReaderType: "pdf",
                isAttachment: () => true,
              };
            }
            return {
              id: 402,
              key: "EXTANN01",
              deleted: false,
              parentID: 401,
            };
          }),
        },
        FileHandlers: { open: fileOpenSpy },
        Reader: { _readers: [], open: readerOpenSpy },
      };

      expect(
        isExternalPdfReaderConfigured({ attachmentReaderType: "pdf" }),
      ).toBe(true);

      const outcome = await jumpToPdfAnnotationDetailed(
        "zotero://open-pdf/library/items/EXTPDF01?page=8&annotation=EXTANN01#color=2ea8e5",
      );

      expect(outcome).toEqual({
        ok: true,
        status: "external-reader",
        page: 8,
      });
      expect(readerOpenSpy).not.toHaveBeenCalled();
      expect(fileOpenSpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: 401, key: "EXTPDF01" }),
        {
          location: { pageIndex: 7, annotationID: "EXTANN01" },
          openInWindow: false,
          fromLink: true,
        },
      );
    });

    it("delegates to Zotero's native protocol URI handler when FileHandlers is absent, stripping #color fragment", async () => {
      const doActionSpy = vi.fn(async () => undefined);
      const newUriSpy = vi.fn((spec: string) => ({ spec }));

      (globalThis as Record<string, unknown>).Services = {
        io: {
          newURI: newUriSpy,
          getProtocolHandler: () => ({
            wrappedJSObject: {
              getExtension: () => ({ doAction: doActionSpy }),
            },
          }),
        },
      };
      (globalThis as Record<string, unknown>).Zotero = {
        Libraries: { userLibraryID: 1 },
        Prefs: {
          get: (key: string) => (key === "fileHandler.pdf" ? "system" : ""),
        },
        Items: {
          getByLibraryAndKeyAsync: vi.fn(async (_lib: number, key: string) =>
            key === "EXTPDF02"
              ? { id: 410, key: "EXTPDF02", deleted: false }
              : { id: 411, key: "EXTANN02", deleted: false, parentID: 410 },
          ),
        },
      };

      const outcome = await jumpToPdfAnnotationDetailed(
        "zotero://open-pdf/library/items/EXTPDF02?page=5&annotation=EXTANN02#color=ffd400",
      );

      expect(outcome).toEqual({
        ok: true,
        status: "external-reader",
        page: 5,
      });
      expect(newUriSpy).toHaveBeenCalledWith(
        "zotero://open-pdf/library/items/EXTPDF02?page=5&annotation=EXTANN02",
      );
      expect(doActionSpy).toHaveBeenCalledTimes(1);
    });

    it("falls back to AC2 missing-PDF toast & parent selection when opening a broken linked PDF file throws or returns false", async () => {
      const selectItems = vi.fn(async () => undefined);
      const focusWin = vi.fn();

      (globalThis as Record<string, unknown>).Zotero = {
        Libraries: { userLibraryID: 1 },
        Prefs: { get: () => "" },
        Items: {
          getByLibraryAndKeyAsync: vi.fn(async () => ({
            id: 450,
            key: "BROKEN01",
            deleted: false,
            parentID: 909,
            isAttachment: () => true,
          })),
          get: vi.fn((id: number) =>
            id === 909 ? { id: 909, key: "PARENT09", deleted: false } : null,
          ),
        },
        Reader: {
          _readers: [],
          open: vi.fn(async () => {
            throw new Error("File not found on disk");
          }),
        },
        getMainWindow: () => ({
          closed: false,
          focus: focusWin,
          ZoteroPane: { selectItems },
        }),
      };

      const outcome = await jumpToPdfAnnotationDetailed(
        "zotero://open-pdf/library/items/BROKEN01?page=2&annotation=ANN9",
      );
      expect(outcome).toEqual({
        ok: false,
        status: "attachment-missing",
        selectedParentItemId: 909,
        toast: {
          message: "Source PDF attachment not found",
          tone: "error",
        },
      });
      expect(selectItems).toHaveBeenCalledWith([909]);
      expect(focusWin).toHaveBeenCalled();
    });
  });

  describe("HOST_TOAST IPC validation & editor toast UI", () => {
    it("validates HOST_TOAST payloads and renders warning/error tones with auto-dismiss in the editor", async () => {
      expect(
        isHostToIframeMessage({
          channel: IPC_CHANNEL,
          instanceId: "inst-1",
          type: "HOST_TOAST",
          payload: {
            message: "Original annotation was deleted; jumped to page 6.",
            tone: "warning",
            durationMs: 3800,
          },
        }),
      ).toBe(true);

      expect(
        isHostToIframeMessage({
          channel: IPC_CHANNEL,
          instanceId: "inst-1",
          type: "HOST_TOAST",
          payload: { message: "   ", tone: "warning" },
        }),
      ).toBe(false);

      const mount = document.createElement("div");
      document.body.appendChild(mount);
      const adapter = new CodeMirrorEditorAdapter();
      await adapter.mount(mount, { mode: "live", theme: "dark" });

      adapter.showToast(
        "Original annotation was deleted; jumped to page 6.",
        "warning",
        3000,
      );
      const toastEl = mount.querySelector<HTMLElement>(".prism-image-toast");
      expect(toastEl?.hidden).toBe(false);
      expect(toastEl?.textContent).toBe(
        "Original annotation was deleted; jumped to page 6.",
      );
      expect(toastEl?.classList.contains("is-warning")).toBe(true);
      expect(toastEl?.classList.contains("is-error")).toBe(false);

      adapter.showToast("Source PDF attachment not found", "error", 2000);
      expect(toastEl?.classList.contains("is-error")).toBe(true);
      expect(toastEl?.classList.contains("is-warning")).toBe(false);

      vi.advanceTimersByTime(2100);
      expect(toastEl?.hidden).toBe(true);

      adapter.destroy();
    });
  });
});
