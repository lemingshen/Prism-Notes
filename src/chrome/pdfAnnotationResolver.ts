import {
  isSafeNoteImageDataUrl,
  type AllowedEmbeddedImageMime,
} from "../shared/ipc";
import {
  X_ZOTERO_ANNOTATIONS_MIME,
  ZOTERO_ANNOTATION_MIME,
  cleanCitationBaseLabel,
  getDataTransferTypes,
  type ChromeBridgedDragMeta,
  type ChromeBridgedDropData,
} from "../shared/pdfAnnotations";
import type { AnnotationPayload } from "../shared/types";
import { extractZoteroItemMetadata } from "./itemMetadata";
import { storeNoteImageAttachment } from "./noteBridgeOps";

interface PrismBridgedContentWindow extends Window {
  __prismDragMeta?: ChromeBridgedDragMeta | null;
  __prismDroppedData?: ChromeBridgedDropData | null;
  wrappedJSObject?: {
    __prismDragMeta?: ChromeBridgedDragMeta | null;
    __prismDroppedData?: ChromeBridgedDropData | null;
  };
}

function assignToContentWindow<T>(
  contentWin: PrismBridgedContentWindow,
  prop: "__prismDragMeta" | "__prismDroppedData",
  value: T | null,
): void {
  try {
    const target = contentWin.wrappedJSObject ?? contentWin;
    if (value === null) {
      target[prop] = null;
      return;
    }
    if (
      typeof Components !== "undefined" &&
      typeof Components.utils?.cloneInto === "function"
    ) {
      target[prop] = Components.utils.cloneInto(value, contentWin) as never;
    } else {
      target[prop] = value as never;
    }
  } catch {
    // Ignore dead or navigated contentWindow wrappers
  }
}

/**
 * Attaches capture-phase Chrome-privileged drag & drop listeners onto a
 * sandboxed `<iframe type="content">` so custom Zotero MIME types
 * (`zotero/annotation`, `text/x-zotero-annotations`) are safely forwarded to
 * the unprivileged editor iframe (Firefox 102+ / Zotero 7 & 8 strip custom
 * DataTransfer types inside unprivileged iframes).
 */
export function attachChromeDropBridge(contentWin: Window): () => void {
  const win = contentWin as PrismBridgedContentWindow;

  const handleDragEnterOrOver = (event: DragEvent): void => {
    const types = getDataTransferTypes(event.dataTransfer);
    const hasAnnotationPayload =
      types.includes(ZOTERO_ANNOTATION_MIME) ||
      types.includes(X_ZOTERO_ANNOTATIONS_MIME);
    const hasTextPayload =
      hasAnnotationPayload ||
      types.includes("text/plain") ||
      types.includes("text/html") ||
      types.includes("application/json") ||
      types.includes("text/unicode");
    assignToContentWindow<ChromeBridgedDragMeta>(win, "__prismDragMeta", {
      hasAnnotationPayload,
      hasTextPayload,
      types,
      timestamp: Date.now(),
    });
  };

  const handleDrop = (event: DragEvent): void => {
    const dt = event.dataTransfer;
    const safeGet = (mime: string): string => {
      try {
        return dt?.getData(mime) ?? "";
      } catch {
        return "";
      }
    };
    const bridged: ChromeBridgedDropData = {
      "zotero/annotation": safeGet(ZOTERO_ANNOTATION_MIME),
      "text/x-zotero-annotations": safeGet(X_ZOTERO_ANNOTATIONS_MIME),
      "text/html": safeGet("text/html"),
      "text/plain": safeGet("text/plain"),
      "application/json": safeGet("application/json"),
      timestamp: Date.now(),
    };
    assignToContentWindow<ChromeBridgedDropData>(
      win,
      "__prismDroppedData",
      bridged,
    );
    assignToContentWindow(win, "__prismDragMeta", null);
  };

  const handleDragEnd = (): void => {
    assignToContentWindow(win, "__prismDragMeta", null);
  };

  win.addEventListener("dragenter", handleDragEnterOrOver, true);
  win.addEventListener("dragover", handleDragEnterOrOver, true);
  win.addEventListener("drop", handleDrop, true);
  win.addEventListener("dragend", handleDragEnd, true);

  return () => {
    try {
      win.removeEventListener("dragenter", handleDragEnterOrOver, true);
      win.removeEventListener("dragover", handleDragEnterOrOver, true);
      win.removeEventListener("drop", handleDrop, true);
      win.removeEventListener("dragend", handleDragEnd, true);
      assignToContentWindow(win, "__prismDragMeta", null);
      assignToContentWindow(win, "__prismDroppedData", null);
    } catch {
      // Ignore already-destroyed contentWindow errors
    }
  };
}

function parseDataUrlImage(dataUrl: string): {
  mimeType: AllowedEmbeddedImageMime;
  bytesBase64: string;
} | null {
  if (!isSafeNoteImageDataUrl(dataUrl)) {
    return null;
  }
  const match =
    /^data:(image\/(?:png|jpeg|jpg|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(
      dataUrl.trim(),
    );
  if (!match) {
    return null;
  }
  const rawMime = match[1].toLowerCase();
  const mimeType: AllowedEmbeddedImageMime =
    rawMime === "image/jpg"
      ? "image/jpeg"
      : (rawMime as AllowedEmbeddedImageMime);
  const bytesBase64 = match[2].replace(/\s+/g, "");
  if (!bytesBase64) {
    return null;
  }
  return { mimeType, bytesBase64 };
}

function uint8ArrayToBase64(win: Window, bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(
      offset,
      Math.min(offset + chunkSize, bytes.length),
    );
    let chunk = "";
    for (let i = 0; i < slice.length; i += 1) {
      chunk += String.fromCharCode(slice[i]);
    }
    binary += chunk;
  }
  return win.btoa(binary);
}

function detectImageMimeFromBytes(
  bytes: Uint8Array,
  pathHint?: string,
): AllowedEmbeddedImageMime {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (
    bytes.byteLength >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "image/jpeg";
  }
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return "image/gif";
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  const lower = (pathHint ?? "").toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
    return "image/jpeg";
  }
  if (lower.endsWith(".webp")) {
    return "image/webp";
  }
  if (lower.endsWith(".gif")) {
    return "image/gif";
  }
  return "image/png";
}

async function readBinaryFile(
  win: Window,
  filePath: string,
): Promise<Uint8Array | null> {
  const ioUtils =
    (
      win as unknown as {
        IOUtils?: {
          exists?: (path: string) => Promise<boolean>;
          read?: (path: string) => Promise<Uint8Array>;
        };
      }
    ).IOUtils ??
    (
      globalThis as unknown as {
        IOUtils?: {
          exists?: (path: string) => Promise<boolean>;
          read?: (path: string) => Promise<Uint8Array>;
        };
      }
    ).IOUtils;

  if (typeof ioUtils?.read === "function") {
    if (
      typeof ioUtils.exists === "function" &&
      !(await ioUtils.exists(filePath))
    ) {
      return null;
    }
    return ioUtils.read(filePath);
  }
  if (typeof Zotero.File?.getBinaryContentsAsync === "function") {
    const binStr = await Zotero.File.getBinaryContentsAsync(filePath);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i += 1) {
      bytes[i] = binStr.charCodeAt(i) & 0xff;
    }
    return bytes;
  }
  return null;
}

async function readCachedAnnotationImage(
  win: Window,
  libraryID: number,
  annotationKey: string,
): Promise<{
  mimeType: AllowedEmbeddedImageMime;
  bytesBase64: string;
} | null> {
  if (!annotationKey) {
    return null;
  }
  try {
    const annotationsApi = (
      Zotero as unknown as {
        Annotations?: {
          getCacheImagePath?: (opts: {
            libraryID: number;
            key: string;
          }) => string | null;
        };
      }
    ).Annotations;
    const candidatePaths: string[] = [];
    const primaryPath = annotationsApi?.getCacheImagePath?.({
      libraryID,
      key: annotationKey,
    });
    if (primaryPath) {
      candidatePaths.push(primaryPath);
    }

    // Also try resolving the Zotero annotation item directly if its libraryID/key differs
    try {
      const annItem = await Zotero.Items.getByLibraryAndKeyAsync(
        libraryID,
        annotationKey,
      );
      if (annItem && annotationsApi?.getCacheImagePath) {
        const itemPath = annotationsApi.getCacheImagePath({
          libraryID: annItem.libraryID,
          key: annItem.key,
        });
        if (itemPath && !candidatePaths.includes(itemPath)) {
          candidatePaths.push(itemPath);
        }
      }
    } catch {
      // Ignore annotation item lookup failures
    }

    for (const cachePath of candidatePaths) {
      const bytes = await readBinaryFile(win, cachePath);
      if (
        !bytes ||
        bytes.byteLength === 0 ||
        bytes.byteLength > 15 * 1024 * 1024
      ) {
        continue;
      }
      return {
        mimeType: detectImageMimeFromBytes(bytes, cachePath),
        bytesBase64: uint8ArrayToBase64(win, bytes),
      };
    }
    return null;
  } catch (err) {
    ztoolkit.log(
      `Failed to read cached Zotero annotation image for ${annotationKey}`,
      err,
    );
    return null;
  }
}

/**
 * Fallback for freshly drawn PDF area selections dragged before Zotero finishes
 * writing `{key}.png` to disk (e.g., when Zotero's left Annotations sidebar is
 * closed): crops the exact bounded area box directly from the open PDF.js page canvas.
 */
function captureAreaSnapshotFromOpenReader(
  win: Window,
  attachmentItemId: number | undefined,
  annotationKey: string,
): {
  mimeType: AllowedEmbeddedImageMime;
  bytesBase64: string;
} | null {
  if (!annotationKey) {
    return null;
  }
  try {
    const readers = (
      Zotero as unknown as {
        Reader?: {
          _readers?: Array<{
            itemID?: number;
            _isTabClosed?: boolean;
            _internalReader?: {
              _state?: {
                annotations?: Array<{
                  id?: string;
                  position?: { pageIndex?: number; rects?: number[][] };
                }>;
              };
              _primaryView?: {
                _annotations?: Array<{
                  id?: string;
                  position?: { pageIndex?: number; rects?: number[][] };
                }>;
                _iframeWindow?: Window & {
                  PDFViewerApplication?: {
                    pdfViewer?: {
                      _pages?: Array<{
                        viewport?: {
                          width?: number;
                          height?: number;
                          convertToViewportPoint?: (
                            x: number,
                            y: number,
                          ) => [number, number];
                        };
                      }>;
                    };
                  };
                  wrappedJSObject?: {
                    PDFViewerApplication?: {
                      pdfViewer?: {
                        _pages?: Array<{
                          viewport?: {
                            width?: number;
                            height?: number;
                            convertToViewportPoint?: (
                              x: number,
                              y: number,
                            ) => [number, number];
                          };
                        }>;
                      };
                    };
                  };
                };
              };
            };
          }>;
        };
      }
    ).Reader?._readers;
    if (!Array.isArray(readers)) {
      return null;
    }
    const openReaders = readers.filter((r) => r && !r._isTabClosed);
    const reader =
      (typeof attachmentItemId === "number" && Number.isFinite(attachmentItemId)
        ? openReaders.find((r) => r.itemID === attachmentItemId)
        : undefined) ??
      openReaders.find((r) => {
        const list =
          r._internalReader?._state?.annotations ??
          r._internalReader?._primaryView?._annotations ??
          [];
        return list.some((a) => a.id === annotationKey);
      });
    const internal = reader?._internalReader;
    const view = internal?._primaryView;
    const pdfWin = view?._iframeWindow;
    const pdfDoc = pdfWin?.document;
    if (!pdfWin || !pdfDoc) {
      return null;
    }

    const annList = internal?._state?.annotations ?? view?._annotations ?? [];
    const match = annList.find((a) => a.id === annotationKey);
    const pos = match?.position;
    const firstRect = Array.isArray(pos?.rects) ? pos.rects[0] : null;
    const pageIndex =
      typeof pos?.pageIndex === "number" ? pos.pageIndex : undefined;
    if (
      pageIndex === undefined ||
      !Array.isArray(firstRect) ||
      firstRect.length < 4
    ) {
      return null;
    }

    const pdfApp =
      pdfWin.wrappedJSObject?.PDFViewerApplication ??
      pdfWin.PDFViewerApplication;
    const page = pdfApp?.pdfViewer?._pages?.[pageIndex];
    const convertPoint = page?.viewport?.convertToViewportPoint;
    if (typeof convertPoint !== "function") {
      return null;
    }

    const pageEl = pdfDoc.querySelector(
      `.page[data-page-number="${pageIndex + 1}"]`,
    ) as HTMLElement | null;
    const sourceCanvas = (pageEl?.querySelector(".canvasWrapper canvas") ??
      pageEl?.querySelector("canvas")) as HTMLCanvasElement | null;
    if (
      !pageEl ||
      !sourceCanvas ||
      sourceCanvas.width <= 0 ||
      sourceCanvas.height <= 0
    ) {
      return null;
    }

    const [vx1, vy1] = convertPoint(firstRect[0], firstRect[1]);
    const [vx2, vy2] = convertPoint(firstRect[2], firstRect[3]);
    const canvasRect = sourceCanvas.getBoundingClientRect();
    const domRect =
      canvasRect.width > 0 && canvasRect.height > 0
        ? canvasRect
        : pageEl.getBoundingClientRect();
    const cssWidth =
      domRect.width > 0 ? domRect.width : (page?.viewport?.width ?? 0);
    const cssHeight =
      domRect.height > 0 ? domRect.height : (page?.viewport?.height ?? 0);
    if (cssWidth <= 0 || cssHeight <= 0) {
      return null;
    }

    const scaleX = sourceCanvas.width / cssWidth;
    const scaleY = sourceCanvas.height / cssHeight;
    const sx = Math.max(0, Math.floor(Math.min(vx1, vx2) * scaleX));
    const sy = Math.max(0, Math.floor(Math.min(vy1, vy2) * scaleY));
    const sw = Math.min(
      sourceCanvas.width - sx,
      Math.ceil(Math.abs(vx2 - vx1) * scaleX),
    );
    const sh = Math.min(
      sourceCanvas.height - sy,
      Math.ceil(Math.abs(vy2 - vy1) * scaleY),
    );
    if (sw < 4 || sh < 4) {
      return null;
    }

    const outCanvas = (typeof pdfDoc.createElement === "function"
      ? pdfDoc.createElement("canvas")
      : win.document.createElementNS(
          "http://www.w3.org/1999/xhtml",
          "canvas",
        )) as unknown as HTMLCanvasElement;
    outCanvas.width = sw;
    outCanvas.height = sh;
    const ctx = outCanvas.getContext("2d") as CanvasRenderingContext2D | null;
    if (!ctx || typeof ctx.drawImage !== "function") {
      return null;
    }
    ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
    const dataUrl = outCanvas.toDataURL("image/png");
    return parseDataUrlImage(dataUrl);
  } catch {
    return null;
  }
}

function formatCitationLabelFromItem(
  attachmentItem: Zotero.Item,
): string | undefined {
  try {
    const parentItem = attachmentItem.parentID
      ? Zotero.Items.get(attachmentItem.parentID)
      : null;

    if (parentItem && parentItem.isRegularItem?.()) {
      const creators = (
        typeof parentItem.getCreators === "function"
          ? parentItem.getCreators()
          : []
      ) as Array<{
        lastName?: string;
        name?: string;
        firstName?: string;
      }>;
      const surnames: string[] = [];
      for (const c of creators) {
        const surname = (c.lastName || c.name || "").trim();
        if (surname) {
          surnames.push(surname);
        }
      }
      let authorPart = "";
      if (surnames.length === 1) {
        authorPart = surnames[0];
      } else if (surnames.length === 2) {
        authorPart = `${surnames[0]} & ${surnames[1]}`;
      } else if (surnames.length >= 3) {
        authorPart = `${surnames[0]} et al.`;
      }

      const meta = extractZoteroItemMetadata(parentItem);
      const year = (meta?.year ?? "").trim();

      if (authorPart && year) {
        return `${authorPart}, ${year}`;
      }
      if (authorPart) {
        return authorPart;
      }
      const title = (
        meta?.title ||
        parentItem.getDisplayTitle?.() ||
        ""
      ).trim();
      if (title) {
        const shortTitle =
          title.length > 48 ? `${title.slice(0, 47).trimEnd()}…` : title;
        return year ? `${shortTitle}, ${year}` : shortTitle;
      }
    }

    const attTitle = (attachmentItem.getDisplayTitle?.() || "")
      .replace(/\.pdf$/i, "")
      .trim();
    if (attTitle) {
      return attTitle.length > 48
        ? `${attTitle.slice(0, 47).trimEnd()}…`
        : attTitle;
    }
  } catch {
    // Ignore metadata lookup failures
  }
  return undefined;
}

async function resolveAttachmentItemForAnnotation(
  ann: AnnotationPayload,
  targetNoteItem: Zotero.Item | null,
): Promise<Zotero.Item | null> {
  try {
    if (
      typeof ann.attachmentItemId === "number" &&
      Number.isFinite(ann.attachmentItemId) &&
      ann.attachmentItemId > 0
    ) {
      const byId =
        Zotero.Items.get(ann.attachmentItemId) ||
        (await Zotero.Items.getAsync(ann.attachmentItemId));
      if (byId) {
        return byId;
      }
    }

    if (ann.attachmentUri) {
      const uriApi = (
        Zotero as unknown as {
          URI?: {
            getURIItem?: (
              uri: string,
            ) =>
              Promise<Zotero.Item | null | false> | Zotero.Item | null | false;
          };
        }
      ).URI;
      if (typeof uriApi?.getURIItem === "function") {
        const byUri = await uriApi.getURIItem(ann.attachmentUri);
        if (byUri) {
          return byUri;
        }
      }
    }

    if (ann.attachmentKey) {
      let libraryID: number | null = null;
      if (ann.libraryType === "group" && ann.groupId) {
        const groupsApi = (
          Zotero as unknown as {
            Groups?: { getLibraryIDFromGroupID?: (gid: number) => number };
          }
        ).Groups;
        libraryID = groupsApi?.getLibraryIDFromGroupID?.(ann.groupId) ?? null;
      } else {
        libraryID =
          targetNoteItem?.libraryID ?? Zotero.Libraries?.userLibraryID ?? 1;
      }
      if (libraryID && libraryID > 0) {
        const byKey = await Zotero.Items.getByLibraryAndKeyAsync(
          libraryID,
          ann.attachmentKey,
        );
        if (byKey) {
          return byKey;
        }
      }
    }
  } catch (err) {
    ztoolkit.log("Failed to resolve PDF attachment item for annotation", err);
  }
  return null;
}

function resolveLibraryDescriptor(libraryID: number): {
  libraryType: "library" | "group";
  groupId?: number;
} {
  try {
    const lib = Zotero.Libraries?.get?.(libraryID) as
      { libraryType?: string; groupID?: number } | null | undefined;
    if (
      lib &&
      (lib.libraryType === "group" ||
        (typeof lib.groupID === "number" && lib.groupID > 0))
    ) {
      return {
        libraryType: "group",
        groupId: lib.groupID,
      };
    }
  } catch {
    // Default to personal library
  }
  return { libraryType: "library" };
}

/**
 * Enriches dropped PDF annotations with canonical Zotero `attachmentKey`,
 * personal/group library info, formatted bibliographic `citationLabel`, and
 * Zotero-sync-compatible embedded image storage (`zotero://note-image/{key}`)
 * for Image / Area Selection annotations (REQ-20 & REQ-22).
 */
export async function resolveDroppedPdfAnnotations(
  win: Window,
  targetNoteItem: Zotero.Item | null,
  annotations: readonly AnnotationPayload[],
  pendingImportedKeys: Set<string>,
): Promise<{
  annotations: AnnotationPayload[];
  savedNoteId?: number;
}> {
  const resolved: AnnotationPayload[] = [];
  let savedNoteId: number | undefined;

  for (const ann of annotations) {
    const next: AnnotationPayload = { ...ann };
    const attachmentItem = await resolveAttachmentItemForAnnotation(
      ann,
      targetNoteItem,
    );

    if (attachmentItem) {
      if (attachmentItem.key) {
        next.attachmentKey = attachmentItem.key;
      }
      const libDesc = resolveLibraryDescriptor(attachmentItem.libraryID);
      next.libraryType = libDesc.libraryType;
      next.groupId = libDesc.groupId;

      if (!next.citationLabel) {
        const formatted = formatCitationLabelFromItem(attachmentItem);
        if (formatted) {
          next.citationLabel = cleanCitationBaseLabel(formatted);
        }
      }
    }

    const lookupLibraryId =
      attachmentItem?.libraryID ??
      (next.libraryType === "group" && next.groupId
        ? (
            Zotero as unknown as {
              Groups?: { getLibraryIDFromGroupID?: (gid: number) => number };
            }
          ).Groups?.getLibraryIDFromGroupID?.(next.groupId)
        : undefined) ??
      targetNoteItem?.libraryID ??
      Zotero.Libraries?.userLibraryID ??
      1;

    // Enrich missing annotation color, tags, or comment from Zotero's SQLite annotation item
    // (REQ-23 AC1 & AC2: guarantees {{color}}, {{colorName}}, and {{tags}} even on HTML drags)
    if (
      next.annotationKey &&
      lookupLibraryId > 0 &&
      (!next.color || !next.tags?.length || !next.comment)
    ) {
      try {
        const annItem = (await Zotero.Items.getByLibraryAndKeyAsync(
          lookupLibraryId,
          next.annotationKey,
        )) as
          | (Zotero.Item & {
              annotationColor?: string;
              annotationComment?: string;
              getTags?: () => Array<{ tag?: string } | string>;
            })
          | null
          | false;
        if (annItem) {
          if (!next.color && typeof annItem.annotationColor === "string") {
            const c = annItem.annotationColor.trim();
            if (c) {
              next.color = c;
            }
          }
          if (
            !next.comment &&
            typeof annItem.annotationComment === "string" &&
            annItem.annotationComment.trim()
          ) {
            next.comment = annItem.annotationComment.trim();
          }
          if (
            (!next.tags || next.tags.length === 0) &&
            typeof annItem.getTags === "function"
          ) {
            const resolvedTags = annItem
              .getTags()
              .map((t) => (typeof t === "string" ? t : (t?.tag ?? "")).trim())
              .filter(Boolean);
            if (resolvedTags.length > 0) {
              next.tags = resolvedTags;
            }
          }
        }
      } catch {
        // Non-fatal: keep payload fields extracted from drag DataTransfer
      }
    }

    if (next.type === "image" && !next.imageSrc) {
      let preparedImage = next.imageDataUrl
        ? parseDataUrlImage(next.imageDataUrl)
        : null;

      if (!preparedImage && next.annotationKey && lookupLibraryId > 0) {
        preparedImage = await readCachedAnnotationImage(
          win,
          lookupLibraryId,
          next.annotationKey,
        );
      }

      const targetAttachmentId = attachmentItem?.id ?? next.attachmentItemId;
      if (!preparedImage && next.annotationKey) {
        preparedImage = captureAreaSnapshotFromOpenReader(
          win,
          typeof targetAttachmentId === "number" &&
            Number.isFinite(targetAttachmentId)
            ? targetAttachmentId
            : undefined,
          next.annotationKey,
        );
      }

      if (preparedImage && targetNoteItem) {
        const stored = await storeNoteImageAttachment(
          win,
          targetNoteItem,
          preparedImage.mimeType,
          preparedImage.bytesBase64,
          pendingImportedKeys,
        );
        if (stored.ok && stored.imageSrc) {
          next.imageSrc = stored.imageSrc;
          delete next.imageDataUrl;
          if (stored.savedNoteId) {
            savedNoteId = stored.savedNoteId;
          }
        }
      }
    }

    resolved.push(next);
  }

  return {
    annotations: resolved,
    savedNoteId,
  };
}
