import {
  extractReferencedNoteImageKeys,
  isSafeExternalUrl,
  isSafeNoteImageDataUrl,
  isSafeZoteroDeepLink,
  type AllowedEmbeddedImageMime,
} from "../shared/ipc";
import { TEMPLATE_SYNC_NOTE_TAG } from "../shared/templateSyncCodec";
import {
  clampEditorFontSize,
  clampEditorLineHeight,
  clampEditorMaxWidth,
  sanitizeFontFamilyPreference,
} from "../shared/typography";
import type { EditorViewMode, PluginSettings } from "../shared/types";
import { PREFS_PREFIX, getPref } from "../utils/prefs";
import {
  jumpToPdfAnnotationDetailed,
  type PdfJumpOutcome,
  type PdfJumpToast,
} from "./pdfAnnotationJump";

const APPEARANCE_PREF_KEYS = [
  "pluginLocale",
  "defaultViewMode",
  "editorMaxWidth",
  "editorFontFamily",
  "editorFontSize",
  "editorLineHeight",
  "focusModeDefault",
  "typewriterModeDefault",
  "preserveHighlightColor",
  "annotationTemplate",
  "exportIncludeYamlFrontmatter",
  "exportKeepZoteroLinks",
] as const;

/**
 * Observes all typography & writing-mode appearance preferences so open
 * embedded and standalone editors update live when the user edits Preferences
 * (REQ-18 AC3).
 */
export function observeAppearanceSettingsChanges(
  onChange: () => void,
): () => void {
  if (typeof Zotero.Prefs?.registerObserver !== "function") {
    return () => undefined;
  }
  const tokens: symbol[] = [];
  for (const key of APPEARANCE_PREF_KEYS) {
    try {
      const sym = Zotero.Prefs.registerObserver(
        `${PREFS_PREFIX}.${key}`,
        onChange,
        true,
      ) as unknown as symbol;
      tokens.push(sym);
    } catch (err) {
      ztoolkit.log(`Failed to register ${key} pref observer`, err);
    }
  }
  return () => {
    if (typeof Zotero.Prefs?.unregisterObserver !== "function") {
      return;
    }
    for (const sym of tokens) {
      try {
        Zotero.Prefs.unregisterObserver(sym);
      } catch {
        // Ignore already unregistered errors
      }
    }
    tokens.length = 0;
  };
}

/**
 * Reads current Prism Notes settings from Zotero preferences with safe bounds.
 */
export function readPluginSettings(): PluginSettings {
  const rawMode = getPref("defaultViewMode");
  const defaultViewMode: EditorViewMode =
    rawMode === "split" || rawMode === "source" ? rawMode : "live";

  const editorMaxWidth = clampEditorMaxWidth(getPref("editorMaxWidth"));
  const editorFontFamily = sanitizeFontFamilyPreference(
    getPref("editorFontFamily"),
  );
  const editorFontSize = clampEditorFontSize(getPref("editorFontSize"));
  const editorLineHeight = clampEditorLineHeight(getPref("editorLineHeight"));

  return {
    defaultViewMode,
    openStandaloneOnDoubleClick: Boolean(
      getPref("openStandaloneOnDoubleClick"),
    ),
    defaultNewNoteTemplateId:
      getPref("defaultNewNoteTemplateId") || "builtin-paper-reading",
    syncTemplatesViaZotero: Boolean(getPref("syncTemplatesViaZotero")),
    preserveHighlightColor: Boolean(getPref("preserveHighlightColor") ?? true),
    annotationTemplate:
      getPref("annotationTemplate") ||
      "> {{quote}} [({{citation}}, p. {{page}})]({{pdfLink}})",
    editorMaxWidth,
    editorFontFamily,
    editorFontSize,
    editorLineHeight,
    focusModeDefault: Boolean(getPref("focusModeDefault")),
    typewriterModeDefault: Boolean(getPref("typewriterModeDefault")),
    exportIncludeYamlFrontmatter: Boolean(
      getPref("exportIncludeYamlFrontmatter") ?? true,
    ),
    exportKeepZoteroLinks: Boolean(getPref("exportKeepZoteroLinks") ?? true),
  };
}

/**
 * Checks whether a Zotero note item is editable, explicitly protecting the
 * internal `_prism-notes-template-pool-sync` note as read-only (REQ-13).
 */
export function isNoteItemEditable(item: Zotero.Item | null): boolean {
  if (!item || !item.isNote?.() || item.deleted) {
    return false;
  }
  if (item.hasTag?.(TEMPLATE_SYNC_NOTE_TAG)) {
    return false;
  }
  try {
    return Boolean(item.isEditable?.());
  } catch {
    return false;
  }
}

/**
 * Resolves a note's parent bibliographic item if it is a child note.
 */
export function getNoteParentItem(
  noteItem: Zotero.Item | null,
): Zotero.Item | null {
  if (!noteItem || !noteItem.parentID) {
    return null;
  }
  try {
    const parent = Zotero.Items.get(noteItem.parentID);
    return parent || null;
  } catch {
    return null;
  }
}

/**
 * Returns crisp display metadata (`noteTitle`, `parentTitle`) for standalone
 * window title bars and top breadcrumbs.
 */
export function getNoteDisplayMetadata(noteItem: Zotero.Item | null): {
  noteTitle: string;
  parentTitle: string;
} {
  if (!noteItem) {
    return { noteTitle: "Untitled Note", parentTitle: "" };
  }
  let noteTitle: string;
  try {
    noteTitle = (noteItem.getNoteTitle?.() ?? "").trim();
  } catch {
    noteTitle = "";
  }
  let parentTitle = "";
  const parent = getNoteParentItem(noteItem);
  if (parent) {
    try {
      const rawTitle = parent.getField?.("title");
      parentTitle = typeof rawTitle === "string" ? rawTitle.trim() : "";
    } catch {
      parentTitle = "";
    }
  }
  return {
    noteTitle: noteTitle || "Untitled Note",
    parentTitle,
  };
}

export function resolveLibraryId(
  scope: string,
  groupIdStr?: string,
): number | null {
  if (scope === "library") {
    return Zotero.Libraries.userLibraryID;
  }
  if (groupIdStr) {
    const groupId = Number.parseInt(groupIdStr, 10);
    if (Number.isFinite(groupId) && groupId > 0) {
      const groupLibId = (
        Zotero.Groups as unknown as {
          getLibraryIDFromGroupID?: (id: number) => number | false;
        }
      )?.getLibraryIDFromGroupID?.(groupId);
      if (typeof groupLibId === "number" && groupLibId > 0) {
        return groupLibId;
      }
    }
  }
  return null;
}

export async function getItemByLibraryAndKey(
  libraryID: number,
  key: string,
): Promise<Zotero.Item | null> {
  const itemsApi = Zotero.Items as unknown as {
    getByLibraryAndKeyAsync?: (
      libID: number,
      itemKey: string,
    ) => Promise<Zotero.Item | false>;
    getByLibraryAndKey?: (
      libID: number,
      itemKey: string,
    ) => Zotero.Item | false;
  };
  if (typeof itemsApi.getByLibraryAndKeyAsync === "function") {
    const item = await itemsApi.getByLibraryAndKeyAsync(libraryID, key);
    return item || null;
  }
  if (typeof itemsApi.getByLibraryAndKey === "function") {
    const item = itemsApi.getByLibraryAndKey(libraryID, key);
    return item || null;
  }
  return null;
}

export function openExternalHttpUrl(url: string): void {
  if (!isSafeExternalUrl(url)) {
    return;
  }
  try {
    Zotero.launchURL(url);
  } catch (err) {
    ztoolkit.log(`Failed to open external URL: ${url}`, err);
  }
}

function showZoteroProgressNotice(toast: PdfJumpToast): void {
  try {
    const ProgressWindowCtor = (
      Zotero as unknown as {
        ProgressWindow?: new (opts?: { closeOnClick?: boolean }) => {
          changeHeadline?: (title: string) => void;
          addDescription?: (text: string) => void;
          show?: () => void;
          startCloseTimer?: (ms: number) => void;
        };
      }
    ).ProgressWindow;
    if (typeof ProgressWindowCtor !== "function") {
      return;
    }
    const pw = new ProgressWindowCtor({ closeOnClick: true });
    pw.changeHeadline?.("Prism Notes");
    pw.addDescription?.(toast.message);
    pw.show?.();
    pw.startCloseTimer?.(3800);
  } catch {
    // Non-fatal: ignore if Zotero ProgressWindow is unavailable
  }
}

export interface OpenZoteroDeepLinkOptions {
  contextNoteItem?: Zotero.Item | null;
  onToast?: (toast: PdfJumpToast) => void;
  showReaderOverlayToast?: boolean;
}

/**
 * Opens a `zotero://open-pdf/...` or `zotero://select/...` deep link via
 * Zotero's internal APIs, bringing the main Zotero window to foreground when
 * invoked from a detached standalone window, and handling deleted annotations,
 * deleted/trashed PDFs, and external PDF readers cleanly (REQ-21, REQ-24).
 */
export async function openZoteroDeepLink(
  uri: string,
  options: OpenZoteroDeepLinkOptions = {},
): Promise<PdfJumpOutcome | void> {
  if (!isSafeZoteroDeepLink(uri)) {
    return;
  }
  try {
    if (/^zotero:\/\/open-pdf\//i.test(uri.trim())) {
      const outcome = await jumpToPdfAnnotationDetailed(uri, {
        contextNoteItem: options.contextNoteItem,
        showReaderOverlayToast: options.showReaderOverlayToast,
      });
      if (outcome.toast) {
        if (options.onToast) {
          options.onToast(outcome.toast);
        } else {
          showZoteroProgressNotice(outcome.toast);
        }
        // Selecting the parent bibliographic item in Zotero's library pane can switch
        // focus away from the active note editor (unmounting the iframe toast), so also
        // display a brief non-intrusive Zotero ProgressWindow notice.
        if (
          options.onToast &&
          outcome.status === "attachment-missing" &&
          outcome.selectedParentItemId
        ) {
          showZoteroProgressNotice(outcome.toast);
        }
      }
      if (outcome.ok || outcome.status === "attachment-missing") {
        return outcome;
      }
    }

    const selectMatch =
      /^zotero:\/\/select\/(library|groups\/(\d+))\/items\/([A-Za-z0-9]+)(?:[?#].*)?$/i.exec(
        uri,
      );
    if (selectMatch) {
      const libraryID = resolveLibraryId(
        selectMatch[1].toLowerCase(),
        selectMatch[2],
      );
      const itemKey = selectMatch[3];
      if (libraryID) {
        const item = await getItemByLibraryAndKey(libraryID, itemKey);
        if (item) {
          const mainWin = Zotero.getMainWindow();
          const zp = Zotero.getActiveZoteroPane() ?? mainWin?.ZoteroPane;
          if (zp && typeof zp.selectItems === "function") {
            await zp.selectItems([item.id]);
            mainWin?.focus?.();
            return;
          }
        }
      }
    }

    if (typeof Services !== "undefined") {
      const io = Services.io as unknown as {
        newURI?: (spec: string) => unknown;
        getProtocolHandler?: (scheme: string) => {
          wrappedJSObject?: {
            getExtension?: (u: unknown) => {
              doAction?: (u: unknown) => Promise<unknown>;
            } | null;
          };
        };
      };
      const nsUri = io.newURI?.(uri);
      const ext = io
        .getProtocolHandler?.("zotero")
        ?.wrappedJSObject?.getExtension?.(nsUri);
      if (nsUri && typeof ext?.doAction === "function") {
        await ext.doAction(nsUri);
      }
    }
  } catch (err) {
    ztoolkit.log(`Failed to open Zotero deep link: ${uri}`, err);
  }
}

/**
 * Resolves a Zotero embedded note-image (`LINK_MODE_EMBEDDED_IMAGE = 4`) to a
 * safe `data:image/...` URI, transparently triggering on-demand download from
 * Zotero File Storage or WebDAV if the local cached file is not yet present.
 */
export async function resolveNoteImageDataUrl(
  win: Window,
  noteItem: Zotero.Item | null,
  attachmentKey: string,
): Promise<string | null> {
  if (!noteItem || !noteItem.id) {
    return null;
  }
  try {
    const itemsApi = Zotero.Items as unknown as {
      getByLibraryAndKeyAsync?: (
        libraryID: number,
        key: string,
      ) => Promise<Zotero.Item | false>;
      getByLibraryAndKey?: (
        libraryID: number,
        key: string,
      ) => Zotero.Item | false;
    };
    const attachment =
      typeof itemsApi.getByLibraryAndKeyAsync === "function"
        ? await itemsApi.getByLibraryAndKeyAsync(
            noteItem.libraryID,
            attachmentKey,
          )
        : itemsApi.getByLibraryAndKey?.(noteItem.libraryID, attachmentKey);
    if (
      !attachment ||
      !attachment.isAttachment() ||
      attachment.parentID !== noteItem.id
    ) {
      return null;
    }

    let filePath = await attachment.getFilePathAsync();
    if (!filePath) {
      const notesApi = (
        Zotero as unknown as {
          Notes?: {
            ensureEmbeddedImagesAreAvailable?: (
              item: Zotero.Item,
            ) => Promise<void>;
          };
        }
      ).Notes;
      if (typeof notesApi?.ensureEmbeddedImagesAreAvailable === "function") {
        try {
          await notesApi.ensureEmbeddedImagesAreAvailable(noteItem);
          filePath = await attachment.getFilePathAsync();
        } catch (dlErr) {
          ztoolkit.log("ensureEmbeddedImagesAreAvailable failed", dlErr);
        }
      }
    }
    if (!filePath) {
      const storageLocal = (
        Zotero as unknown as {
          Sync?: {
            Storage?: {
              Local?: {
                downloadFile?: (item: Zotero.Item) => Promise<void>;
              };
            };
          };
        }
      ).Sync?.Storage?.Local;
      if (typeof storageLocal?.downloadFile === "function") {
        try {
          await storageLocal.downloadFile(attachment);
          filePath = await attachment.getFilePathAsync();
        } catch (webdavErr) {
          ztoolkit.log(
            `WebDAV / Storage on-demand image download failed for ${attachmentKey}`,
            webdavErr,
          );
        }
      }
    }
    if (!filePath) {
      return null;
    }

    const rawMime = (attachment.attachmentContentType || "").toLowerCase();
    let mime = "";
    if (
      rawMime === "image/png" ||
      rawMime === "image/jpeg" ||
      rawMime === "image/jpg" ||
      rawMime === "image/gif" ||
      rawMime === "image/webp"
    ) {
      mime = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
    } else {
      const lowerPath = filePath.toLowerCase();
      if (lowerPath.endsWith(".png")) mime = "image/png";
      else if (lowerPath.endsWith(".jpg") || lowerPath.endsWith(".jpeg"))
        mime = "image/jpeg";
      else if (lowerPath.endsWith(".gif")) mime = "image/gif";
      else if (lowerPath.endsWith(".webp")) mime = "image/webp";
    }
    if (!mime) {
      return null;
    }

    const ioUtils =
      (
        win as unknown as {
          IOUtils?: { read?: (path: string) => Promise<Uint8Array> };
        }
      ).IOUtils ??
      (
        globalThis as unknown as {
          IOUtils?: { read?: (path: string) => Promise<Uint8Array> };
        }
      ).IOUtils;

    let bytes: Uint8Array | null = null;
    if (typeof ioUtils?.read === "function") {
      bytes = await ioUtils.read(filePath);
    } else if (typeof Zotero.File?.getBinaryContentsAsync === "function") {
      const binStr = await Zotero.File.getBinaryContentsAsync(filePath);
      bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i += 1) {
        bytes[i] = binStr.charCodeAt(i) & 0xff;
      }
    }
    if (
      !bytes ||
      bytes.byteLength === 0 ||
      bytes.byteLength > 20 * 1024 * 1024
    ) {
      return null;
    }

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
    const b64 = win.btoa(binary);
    const dataUrl = `data:${mime};base64,${b64}`;
    return isSafeNoteImageDataUrl(dataUrl) ? dataUrl : null;
  } catch (err) {
    ztoolkit.log(
      `Failed to resolve Zotero note image attachment: ${attachmentKey}`,
      err,
    );
    return null;
  }
}

/**
 * Imports a pasted/dropped image binary into Zotero's native embedded note
 * image storage (`LINK_MODE_EMBEDDED_IMAGE = 4`) for seamless Zotero/WebDAV sync.
 */
export async function storeNoteImageAttachment(
  win: Window,
  targetItem: Zotero.Item | null,
  mimeType: AllowedEmbeddedImageMime,
  bytesBase64: string,
  pendingImportedKeys: Set<string>,
): Promise<{
  ok: boolean;
  attachmentKey?: string;
  imageSrc: string;
  savedNoteId?: number;
  error?: string;
}> {
  try {
    if (!targetItem || !isNoteItemEditable(targetItem)) {
      return {
        ok: false,
        imageSrc: "",
        error: "Active note is read-only or unavailable.",
      };
    }

    if (!targetItem.id) {
      await targetItem.saveTx();
    }

    const binary = win.atob(bytesBase64);
    if (binary.length === 0 || binary.length > 15 * 1024 * 1024) {
      return {
        ok: false,
        imageSrc: "",
        error: "Image size is empty or exceeds 15 MB.",
      };
    }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }

    const BlobCtor = win.Blob ?? Blob;
    const blob = new BlobCtor([bytes], { type: mimeType });

    const attachmentsApi = Zotero.Attachments as unknown as {
      importEmbeddedImage?: (opts: {
        blob: Blob;
        parentItemID: number;
      }) => Promise<Zotero.Item>;
    };
    if (typeof attachmentsApi?.importEmbeddedImage !== "function") {
      return {
        ok: false,
        imageSrc: "",
        error: "Zotero embedded image API is unavailable.",
      };
    }

    const attachment = await attachmentsApi.importEmbeddedImage({
      blob,
      parentItemID: targetItem.id,
    });
    const attachmentKey = attachment?.key;
    if (!attachmentKey) {
      return {
        ok: false,
        imageSrc: "",
        error: "Zotero did not return an attachment key.",
      };
    }

    pendingImportedKeys.add(attachmentKey);
    return {
      ok: true,
      attachmentKey,
      imageSrc: `zotero://note-image/${attachmentKey}`,
      savedNoteId: targetItem.id,
    };
  } catch (err) {
    ztoolkit.log("Failed to import embedded note image", err);
    return {
      ok: false,
      imageSrc: "",
      error: "Failed to import embedded image into Zotero.",
    };
  }
}

/**
 * Cleans up unreferenced embedded note-image child attachments (`LINK_MODE_EMBEDDED_IMAGE = 4`)
 * after saving a note.
 */
export async function cleanupOrphanNoteImages(
  noteItem: Zotero.Item,
  savedHtml: string,
  pendingImportedKeys: Set<string>,
): Promise<void> {
  if (!noteItem.id || !isNoteItemEditable(noteItem)) {
    return;
  }
  try {
    const referencedKeys = extractReferencedNoteImageKeys(savedHtml);
    for (const key of referencedKeys) {
      pendingImportedKeys.delete(key);
    }

    const getAttachments = (
      noteItem as unknown as { getAttachments?: () => number[] }
    ).getAttachments;
    const attachmentIds =
      typeof getAttachments === "function" ? getAttachments.call(noteItem) : [];
    if (!Array.isArray(attachmentIds) || attachmentIds.length === 0) {
      return;
    }

    const embeddedLinkMode =
      (
        Zotero.Attachments as unknown as {
          LINK_MODE_EMBEDDED_IMAGE?: number;
        }
      )?.LINK_MODE_EMBEDDED_IMAGE ?? 4;

    const attachments = Zotero.Items.get(attachmentIds);
    for (const att of attachments) {
      if (
        !att ||
        !att.isAttachment() ||
        att.parentID !== noteItem.id ||
        att.attachmentLinkMode !== embeddedLinkMode
      ) {
        continue;
      }
      const key = att.key;
      if (key && !referencedKeys.has(key) && !pendingImportedKeys.has(key)) {
        try {
          await att.eraseTx();
        } catch (eraseErr) {
          ztoolkit.log(
            `Skipped orphan note image cleanup for ${key}`,
            eraseErr,
          );
        }
      }
    }
  } catch (err) {
    ztoolkit.log("Orphan note image cleanup failed", err);
  }
}
