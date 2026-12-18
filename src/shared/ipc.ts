import { isI18nMessagesMap } from "./i18n";
import type { NoteExportFormat } from "./noteExport";
import {
  ITEM_METADATA_FIELDS,
  type ItemMetadataContext,
} from "./templateEngine";
import type {
  AnnotationPayload,
  EditorTheme,
  LinkPreviewMetadata,
  NoteTemplate,
  PluginSettings,
  SurfaceColors,
} from "./types";

export const IPC_CHANNEL = "prism-notes-ipc-v1" as const;

export const MAX_EMBED_PORTALS = 20;

export interface EmbedPortalSlot {
  id: string;
  src: string;
  visible: boolean;
  clipLeft: number;
  clipTop: number;
  clipWidth: number;
  clipHeight: number;
  innerOffsetLeft: number;
  innerOffsetTop: number;
  fullWidth: number;
  fullHeight: number;
  bottomClipped: boolean;
}

export interface IpcEnvelopeBase {
  channel: typeof IPC_CHANNEL;
  instanceId: string;
}

export type EditorWindowMode = "embedded" | "standalone";

export type HostToIframeMessage = IpcEnvelopeBase &
  (
    | {
        type: "NOTE_LOAD";
        payload: {
          noteId: number;
          html: string;
          readOnly: boolean;
          theme: EditorTheme;
          surfaceColors?: SurfaceColors;
          settings: PluginSettings;
          embedPortalSupported?: boolean;
          windowMode?: EditorWindowMode;
          noteTitle?: string;
          parentTitle?: string;
          sidebarWidth?: number;
          sidebarCollapsed?: boolean;
          locale?: string;
          i18n?: Record<string, string>;
        };
      }
    | {
        type: "SETTINGS_UPDATE";
        payload: {
          settings: PluginSettings;
        };
      }
    | {
        type: "NOTE_DELETED";
        payload: {
          noteId: number;
          reason?: "trashed" | "deleted";
        };
      }
    | {
        type: "NOTE_RESTORED";
        payload: {
          noteId: number;
          html: string;
          readOnly: boolean;
        };
      }
    | {
        type: "EXPORT_NOTE_MARKDOWN_RESULT";
        payload: {
          noteId: number;
          status: "saved" | "canceled" | "error";
        };
      }
    | {
        type: "EXPORT_NOTE_RESULT";
        payload: {
          requestId?: string;
          noteId: number;
          format: NoteExportFormat;
          status: "saved" | "canceled" | "error";
          fileName?: string;
          assetCount?: number;
          message?: string;
        };
      }
    | {
        type: "RENDER_EXPORT_REQUEST";
        payload: {
          requestId: string;
          rawHtml: string;
          preserveHighlightColor: boolean;
          keepZoteroDeepLinks?: boolean;
          forPdf?: boolean;
          theme: EditorTheme;
        };
      }
    | {
        type: "EMBED_STATUS";
        payload: {
          id: string;
          state: "loading" | "loaded" | "error";
          message?: string;
        };
      }
    | {
        type: "LINK_PREVIEW_RESPONSE";
        payload: {
          requestId: string;
          url: string;
          preview: LinkPreviewMetadata;
        };
      }
    | {
        type: "NOTE_IMAGE_RESOLVED";
        payload: {
          requestId: string;
          attachmentKey: string;
          dataUrl: string | null;
        };
      }
    | {
        type: "NOTE_EXTERNAL_UPDATE";
        payload: {
          noteId: number;
          html: string;
          revisionHash: string;
          originInstanceId?: string;
          kind?: "draft" | "saved" | "external";
        };
      }
    | {
        type: "THEME_UPDATE";
        payload: {
          theme: EditorTheme;
          surfaceColors?: SurfaceColors;
          locale?: string;
          i18n?: Record<string, string>;
        };
      }
    | {
        type: "TEMPLATE_INSERT";
        payload: {
          renderedMarkdown: string;
          cursorOffset?: number;
          ensureBlockBoundary?: boolean;
        };
      }
    | {
        type: "TEMPLATE_LIST_RESPONSE";
        payload: {
          requestId: string;
          templates: NoteTemplate[];
          defaultNewNoteTemplateId?: string;
        };
      }
    | {
        type: "STORE_IMAGE_RESPONSE";
        payload: {
          requestId: string;
          ok: boolean;
          imageSrc: string;
          attachmentKey?: string;
          savedNoteId?: number;
          error?: string;
        };
      }
    | {
        type: "NOTE_FLUSH";
        payload: Record<string, never>;
      }
    | {
        type: "EDITOR_FOCUS";
        payload: Record<string, never>;
      }
    | {
        type: "NOTE_SAVE_ACK";
        payload: {
          noteId: number;
          savedNoteId?: number;
          rawHash: string;
          ok: boolean;
        };
      }
    | {
        type: "SAVE_NOTE_AS_TEMPLATE_RESPONSE";
        payload: {
          requestId: string;
          ok: boolean;
          template?: NoteTemplate;
          error?: string;
        };
      }
    | {
        type: "OPEN_SAVE_AS_TEMPLATE";
        payload: {
          fallbackTitle?: string;
          categories?: string[];
        };
      }
    | {
        type: "PDF_ANNOTATIONS_RESOLVED";
        payload: {
          requestId: string;
          annotations: AnnotationPayload[];
          savedNoteId?: number;
        };
      }
    | {
        type: "HOST_TOAST";
        payload: {
          message: string;
          tone?: "info" | "warning" | "error";
          durationMs?: number;
        };
      }
  );

export type IframeToHostMessage = IpcEnvelopeBase &
  (
    | {
        type: "EDITOR_READY";
        payload: Record<string, never>;
      }
    | {
        type: "NOTE_DRAFT";
        payload: {
          noteId: number;
          html: string;
          rawHash: string;
        };
      }
    | {
        type: "NOTE_SAVE";
        payload: {
          noteId: number;
          html: string;
          rawHash: string;
          instanceId: string;
        };
      }
    | {
        type: "NOTE_FLUSH_ACK";
        payload: {
          noteId: number;
          flushed: boolean;
        };
      }
    | {
        type: "OPEN_PDF_ANNOTATION";
        payload: {
          uri: string;
          attachmentKey: string;
          annotationKey?: string;
          page?: number;
          groupId?: number;
        };
      }
    | {
        type: "OPEN_EXTERNAL_URL";
        payload: {
          url: string;
        };
      }
    | {
        type: "OPEN_ZOTERO_URI";
        payload: {
          uri: string;
        };
      }
    | {
        type: "RESOLVE_NOTE_IMAGE";
        payload: {
          requestId: string;
          attachmentKey: string;
        };
      }
    | {
        type: "RESOLVE_PDF_ANNOTATIONS";
        payload: {
          requestId: string;
          noteId: number;
          annotations: AnnotationPayload[];
        };
      }
    | {
        type: "EMBED_SYNC";
        payload: {
          embeds: EmbedPortalSlot[];
        };
      }
    | {
        type: "FETCH_LINK_PREVIEW";
        payload: {
          requestId: string;
          url: string;
        };
      }
    | {
        type: "SWITCH_TO_NATIVE_EDITOR";
        payload: Record<string, never>;
      }
    | {
        type: "OPEN_STANDALONE_WINDOW";
        payload: {
          noteId: number;
        };
      }
    | {
        type: "WINDOW_TITLE_UPDATE";
        payload: {
          noteId: number;
          title: string;
        };
      }
    | {
        type: "CLOSE_STANDALONE_WINDOW";
        payload: {
          noteId: number;
        };
      }
    | {
        type: "STANDALONE_LAYOUT_UPDATE";
        payload: {
          sidebarWidth: number;
          sidebarCollapsed: boolean;
        };
      }
    | {
        type: "EXPORT_NOTE_MARKDOWN";
        payload: {
          noteId: number;
          title: string;
          markdown: string;
        };
      }
    | {
        type: "EXPORT_NOTE";
        payload: {
          requestId?: string;
          noteId: number;
          title: string;
          format: NoteExportFormat;
          markdown: string;
          renderedHtml?: string;
          hasMath?: boolean;
          includeYamlFrontmatter: boolean;
          keepZoteroDeepLinks: boolean;
        };
      }
    | {
        type: "EXPORT_OPTIONS_UPDATE";
        payload: {
          includeYamlFrontmatter: boolean;
          keepZoteroDeepLinks: boolean;
        };
      }
    | {
        type: "RENDER_EXPORT_RESPONSE";
        payload: {
          requestId: string;
          markdown: string;
          title?: string;
          renderedHtml: string;
          hasMath: boolean;
        };
      }
    | {
        type: "STORE_IMAGE_ATTACHMENT";
        payload: {
          requestId: string;
          noteId: number;
          mimeType: AllowedEmbeddedImageMime;
          bytesBase64: string;
          fileName?: string;
        };
      }
    | {
        type: "REQUEST_TEMPLATE_LIST";
        payload: {
          requestId: string;
          parentItemId?: number;
        };
      }
    | {
        type: "OPEN_TEMPLATE_GALLERY";
        payload: {
          selectedTemplateId?: string;
        };
      }
    | {
        type: "INSERT_TEMPLATE_BY_ID";
        payload: {
          templateId: string;
          ensureBlockBoundary?: boolean;
        };
      }
    | {
        type: "SAVE_NOTE_AS_TEMPLATE";
        payload: {
          requestId: string;
          name: string;
          category: string;
          description: string;
          content: string;
        };
      }
  );

export type HostToSaveDialogMessage = IpcEnvelopeBase &
  (
    | {
        type: "SAVE_DIALOG_INIT";
        payload: {
          rawHtml?: string;
          markdown?: string;
          fallbackTitle?: string;
          categories: string[];
          theme: EditorTheme;
          surfaceColors?: SurfaceColors;
          locale?: string;
          i18n?: Record<string, string>;
        };
      }
    | {
        type: "SAVE_DIALOG_THEME_UPDATE";
        payload: {
          theme: EditorTheme;
          surfaceColors?: SurfaceColors;
          locale?: string;
          i18n?: Record<string, string>;
        };
      }
    | {
        type: "SAVE_DIALOG_SUBMIT_RESULT";
        payload: {
          requestId: string;
          ok: boolean;
          template?: NoteTemplate;
          error?: string;
        };
      }
  );

export type SaveDialogToHostMessage = IpcEnvelopeBase &
  (
    | {
        type: "SAVE_DIALOG_READY";
        payload: Record<string, never>;
      }
    | {
        type: "SAVE_DIALOG_SUBMIT";
        payload: {
          requestId: string;
          name: string;
          category: string;
          description: string;
          content: string;
        };
      }
    | {
        type: "SAVE_DIALOG_CLOSE";
        payload: Record<string, never>;
      }
    | {
        type: "SAVE_DIALOG_OPEN_GALLERY";
        payload: {
          selectedTemplateId?: string;
        };
      }
  );

export type GalleryMode = "insert" | "browse";
export type GalleryInitialAction = "create" | "edit";

export type HostToGalleryMessage = IpcEnvelopeBase &
  (
    | {
        type: "GALLERY_STATE";
        payload: {
          templates: NoteTemplate[];
          defaultNewNoteTemplateId: string;
          mode: GalleryMode;
          canInsert: boolean;
          theme: EditorTheme;
          surfaceColors?: SurfaceColors;
          selectedTemplateId?: string;
          initialAction?: GalleryInitialAction;
          contextItem?: ItemMetadataContext | null;
          locale?: string;
          i18n?: Record<string, string>;
        };
      }
    | {
        type: "GALLERY_THEME_UPDATE";
        payload: {
          theme: EditorTheme;
          surfaceColors?: SurfaceColors;
          locale?: string;
          i18n?: Record<string, string>;
        };
      }
  );

export type GalleryToHostMessage = IpcEnvelopeBase &
  (
    | {
        type: "GALLERY_READY";
        payload: Record<string, never>;
      }
    | {
        type: "GALLERY_USE_TEMPLATE";
        payload: {
          templateId: string;
        };
      }
    | {
        type: "GALLERY_SET_DEFAULT";
        payload: {
          templateId: string;
        };
      }
    | {
        type: "GALLERY_RESTORE_DEFAULT";
        payload: {
          templateId: string;
        };
      }
    | {
        type: "GALLERY_RESTORE_ALL_BUILTINS";
        payload: Record<string, never>;
      }
    | {
        type: "GALLERY_CREATE_TEMPLATE";
        payload: {
          name: string;
          category: string;
          description: string;
          content: string;
          useImmediately?: boolean;
        };
      }
    | {
        type: "GALLERY_UPDATE_TEMPLATE";
        payload: {
          templateId: string;
          name: string;
          category: string;
          description: string;
          content: string;
          useImmediately?: boolean;
        };
      }
    | {
        type: "GALLERY_DUPLICATE_TEMPLATE";
        payload: {
          templateId: string;
        };
      }
    | {
        type: "GALLERY_DELETE_TEMPLATE";
        payload: {
          templateId: string;
        };
      }
    | {
        type: "GALLERY_REORDER_TEMPLATES";
        payload: {
          orderedIds: string[];
        };
      }
    | {
        type: "GALLERY_CLOSE";
        payload: Record<string, never>;
      }
  );

export type AllowedEmbeddedImageMime =
  "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export const ALLOWED_EMBEDDED_IMAGE_MIMES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

/** Max base64 length (~15 MB binary -> ~20 MB base64) */
export const MAX_IMAGE_BASE64_LENGTH = 21 * 1024 * 1024;

const ZOTERO_PDF_URI_PATTERN =
  /^zotero:\/\/open-pdf\/(?:library|groups\/\d+)\/items\/[A-Za-z0-9]+(?:\?[^\s#]*)?(?:#color=[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?)?$/;

const ZOTERO_SELECT_URI_PATTERN =
  /^zotero:\/\/select\/(?:library|groups\/\d+)\/items\/[A-Za-z0-9]+$/;

const ZOTERO_NOTE_IMAGE_URI_PATTERN =
  /^zotero:\/\/note-image\/([A-Za-z0-9]{4,32})$/;

const ZOTERO_ATTACHMENT_KEY_PATTERN = /^[A-Za-z0-9]{4,32}$/;

const SAFE_DATA_IMAGE_URL_PATTERN =
  /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i;

const EXTERNAL_HTTP_URL_PATTERN = /^https?:\/\/[^\s]+$/i;

export function isSafeZoteroPdfUri(uri: string): boolean {
  return ZOTERO_PDF_URI_PATTERN.test(uri);
}

export function isSafeZoteroSelectUri(uri: string): boolean {
  return ZOTERO_SELECT_URI_PATTERN.test(uri);
}

export function isSafeZoteroDeepLink(uri: string): boolean {
  return isSafeZoteroPdfUri(uri) || isSafeZoteroSelectUri(uri);
}

export function extractZoteroNoteImageKey(uri: string): string | null {
  const m = ZOTERO_NOTE_IMAGE_URI_PATTERN.exec(uri.trim());
  return m ? m[1] : null;
}

/**
 * Extracts all Zotero embedded note-image attachment keys referenced in a
 * persisted note HTML payload (via `data-attachment-key="..."` or `zotero://note-image/...`).
 */
export function extractReferencedNoteImageKeys(html: string): Set<string> {
  const keys = new Set<string>();
  if (!html) {
    return keys;
  }
  const attrRegex = /data-attachment-key=["']([A-Za-z0-9]{4,32})["']/gi;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(html)) !== null) {
    keys.add(match[1]);
  }
  const uriRegex = /zotero:\/\/note-image\/([A-Za-z0-9]{4,32})/gi;
  while ((match = uriRegex.exec(html)) !== null) {
    keys.add(match[1]);
  }
  return keys;
}

export function isSafeNoteImageDataUrl(url: string): boolean {
  return SAFE_DATA_IMAGE_URL_PATTERN.test(url);
}

export function isSafeExternalUrl(url: string): boolean {
  if (!EXTERNAL_HTTP_URL_PATTERN.test(url) || /["'<>]/.test(url)) {
    return false;
  }
  for (let i = 0; i < url.length; i += 1) {
    const code = url.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return false;
    }
  }
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}

function isValidSurfaceColors(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  if (!isPlainRecord(value)) {
    return false;
  }
  const allowedKeys = new Set(["bg", "subtleBg", "border"]);
  for (const [k, v] of Object.entries(value)) {
    if (!allowedKeys.has(k)) {
      return false;
    }
    if (v !== undefined && (typeof v !== "string" || v.length > 128)) {
      return false;
    }
  }
  return true;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isValidEmbedPortalSlot(value: unknown): value is EmbedPortalSlot {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    typeof value.id === "string" &&
    value.id.length > 0 &&
    value.id.length <= 512 &&
    typeof value.src === "string" &&
    isSafeExternalUrl(value.src) &&
    typeof value.visible === "boolean" &&
    isFiniteNumber(value.clipLeft) &&
    isFiniteNumber(value.clipTop) &&
    isFiniteNumber(value.clipWidth) &&
    value.clipWidth >= 0 &&
    isFiniteNumber(value.clipHeight) &&
    value.clipHeight >= 0 &&
    isFiniteNumber(value.innerOffsetLeft) &&
    isFiniteNumber(value.innerOffsetTop) &&
    isFiniteNumber(value.fullWidth) &&
    value.fullWidth >= 0 &&
    isFiniteNumber(value.fullHeight) &&
    value.fullHeight >= 0 &&
    typeof value.bottomClipped === "boolean"
  );
}

function isValidLinkPreview(value: unknown): value is LinkPreviewMetadata {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    typeof value.url === "string" &&
    isSafeExternalUrl(value.url) &&
    typeof value.title === "string" &&
    typeof value.description === "string" &&
    (value.image === undefined ||
      (typeof value.image === "string" &&
        (value.image === "" || isSafeExternalUrl(value.image)))) &&
    (value.favicon === undefined ||
      (typeof value.favicon === "string" &&
        (value.favicon === "" || isSafeExternalUrl(value.favicon)))) &&
    typeof value.siteName === "string" &&
    typeof value.embedUrl === "string" &&
    isSafeExternalUrl(value.embedUrl) &&
    (value.embedKind === "video" || value.embedKind === "embed")
  );
}

function isValidNoteTemplate(value: unknown): value is NoteTemplate {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.name === "string" &&
    value.name.length > 0 &&
    typeof value.category === "string" &&
    typeof value.isBuiltin === "boolean" &&
    isFiniteNumber(value.order) &&
    value.order >= 0 &&
    typeof value.description === "string" &&
    typeof value.content === "string" &&
    typeof value.updatedAt === "string"
  );
}

function hasValidEnvelope(
  data: unknown,
  expectedInstanceId?: string,
): data is Record<string, unknown> & IpcEnvelopeBase {
  if (!isPlainRecord(data)) {
    return false;
  }
  if (data.channel !== IPC_CHANNEL) {
    return false;
  }
  if (typeof data.instanceId !== "string" || data.instanceId.length === 0) {
    return false;
  }
  if (
    expectedInstanceId !== undefined &&
    data.instanceId !== expectedInstanceId
  ) {
    return false;
  }
  return typeof data.type === "string" && isPlainRecord(data.payload);
}

export function isHostToIframeMessage(
  data: unknown,
  expectedInstanceId?: string,
): data is HostToIframeMessage {
  if (!hasValidEnvelope(data, expectedInstanceId)) {
    return false;
  }
  const payload = data.payload as Record<string, unknown>;
  switch (data.type) {
    case "NOTE_LOAD":
      return (
        typeof payload.noteId === "number" &&
        typeof payload.html === "string" &&
        typeof payload.readOnly === "boolean" &&
        (payload.theme === "light" || payload.theme === "dark") &&
        isValidSurfaceColors(payload.surfaceColors) &&
        isPlainRecord(payload.settings) &&
        (payload.embedPortalSupported === undefined ||
          typeof payload.embedPortalSupported === "boolean") &&
        (payload.windowMode === undefined ||
          payload.windowMode === "embedded" ||
          payload.windowMode === "standalone") &&
        (payload.noteTitle === undefined ||
          typeof payload.noteTitle === "string") &&
        (payload.parentTitle === undefined ||
          typeof payload.parentTitle === "string") &&
        (payload.sidebarWidth === undefined ||
          isFiniteNumber(payload.sidebarWidth)) &&
        (payload.sidebarCollapsed === undefined ||
          typeof payload.sidebarCollapsed === "boolean") &&
        (payload.locale === undefined || typeof payload.locale === "string") &&
        (payload.i18n === undefined || isI18nMessagesMap(payload.i18n))
      );
    case "SETTINGS_UPDATE":
      return isPlainRecord(payload.settings);
    case "NOTE_DELETED":
      return (
        typeof payload.noteId === "number" &&
        (payload.reason === undefined ||
          payload.reason === "trashed" ||
          payload.reason === "deleted")
      );
    case "NOTE_RESTORED":
      return (
        typeof payload.noteId === "number" &&
        typeof payload.html === "string" &&
        typeof payload.readOnly === "boolean"
      );
    case "EXPORT_NOTE_MARKDOWN_RESULT":
      return (
        typeof payload.noteId === "number" &&
        (payload.status === "saved" ||
          payload.status === "canceled" ||
          payload.status === "error")
      );
    case "EXPORT_NOTE_RESULT":
      return (
        (payload.requestId === undefined ||
          typeof payload.requestId === "string") &&
        typeof payload.noteId === "number" &&
        (payload.format === "markdown" ||
          payload.format === "html" ||
          payload.format === "pdf") &&
        (payload.status === "saved" ||
          payload.status === "canceled" ||
          payload.status === "error") &&
        (payload.fileName === undefined ||
          typeof payload.fileName === "string") &&
        (payload.assetCount === undefined ||
          isFiniteNumber(payload.assetCount)) &&
        (payload.message === undefined || typeof payload.message === "string")
      );
    case "RENDER_EXPORT_REQUEST":
      return (
        typeof payload.requestId === "string" &&
        payload.requestId.length > 0 &&
        typeof payload.rawHtml === "string" &&
        typeof payload.preserveHighlightColor === "boolean" &&
        (payload.keepZoteroDeepLinks === undefined ||
          typeof payload.keepZoteroDeepLinks === "boolean") &&
        (payload.forPdf === undefined || typeof payload.forPdf === "boolean") &&
        (payload.theme === "light" || payload.theme === "dark")
      );
    case "EMBED_STATUS":
      return (
        typeof payload.id === "string" &&
        payload.id.length > 0 &&
        (payload.state === "loading" ||
          payload.state === "loaded" ||
          payload.state === "error") &&
        (payload.message === undefined || typeof payload.message === "string")
      );
    case "LINK_PREVIEW_RESPONSE":
      return (
        typeof payload.requestId === "string" &&
        payload.requestId.length > 0 &&
        typeof payload.url === "string" &&
        isSafeExternalUrl(payload.url) &&
        isValidLinkPreview(payload.preview)
      );
    case "NOTE_IMAGE_RESOLVED":
      return (
        typeof payload.requestId === "string" &&
        payload.requestId.length > 0 &&
        typeof payload.attachmentKey === "string" &&
        ZOTERO_ATTACHMENT_KEY_PATTERN.test(payload.attachmentKey) &&
        (payload.dataUrl === null ||
          (typeof payload.dataUrl === "string" &&
            SAFE_DATA_IMAGE_URL_PATTERN.test(payload.dataUrl)))
      );
    case "NOTE_EXTERNAL_UPDATE":
      return (
        typeof payload.noteId === "number" &&
        typeof payload.html === "string" &&
        typeof payload.revisionHash === "string" &&
        (payload.originInstanceId === undefined ||
          typeof payload.originInstanceId === "string") &&
        (payload.kind === undefined ||
          payload.kind === "draft" ||
          payload.kind === "saved" ||
          payload.kind === "external")
      );
    case "THEME_UPDATE":
      return (
        (payload.theme === "light" || payload.theme === "dark") &&
        isValidSurfaceColors(payload.surfaceColors) &&
        (payload.locale === undefined || typeof payload.locale === "string") &&
        (payload.i18n === undefined || isI18nMessagesMap(payload.i18n))
      );
    case "TEMPLATE_INSERT":
      return (
        typeof payload.renderedMarkdown === "string" &&
        (payload.cursorOffset === undefined ||
          typeof payload.cursorOffset === "number") &&
        (payload.ensureBlockBoundary === undefined ||
          typeof payload.ensureBlockBoundary === "boolean")
      );
    case "TEMPLATE_LIST_RESPONSE":
      return (
        typeof payload.requestId === "string" &&
        payload.requestId.length > 0 &&
        Array.isArray(payload.templates) &&
        payload.templates.every((tpl) => isValidNoteTemplate(tpl)) &&
        (payload.defaultNewNoteTemplateId === undefined ||
          typeof payload.defaultNewNoteTemplateId === "string")
      );
    case "STORE_IMAGE_RESPONSE":
      return (
        typeof payload.requestId === "string" &&
        payload.requestId.length > 0 &&
        typeof payload.ok === "boolean" &&
        typeof payload.imageSrc === "string" &&
        (payload.ok
          ? ZOTERO_NOTE_IMAGE_URI_PATTERN.test(payload.imageSrc)
          : payload.imageSrc === "") &&
        (payload.attachmentKey === undefined ||
          (typeof payload.attachmentKey === "string" &&
            ZOTERO_ATTACHMENT_KEY_PATTERN.test(payload.attachmentKey))) &&
        (payload.savedNoteId === undefined ||
          typeof payload.savedNoteId === "number") &&
        (payload.error === undefined || typeof payload.error === "string")
      );
    case "NOTE_FLUSH":
    case "EDITOR_FOCUS":
      return true;
    case "NOTE_SAVE_ACK":
      return (
        typeof payload.noteId === "number" &&
        (payload.savedNoteId === undefined ||
          typeof payload.savedNoteId === "number") &&
        typeof payload.rawHash === "string" &&
        typeof payload.ok === "boolean"
      );
    case "SAVE_NOTE_AS_TEMPLATE_RESPONSE":
      return (
        typeof payload.requestId === "string" &&
        payload.requestId.length > 0 &&
        typeof payload.ok === "boolean" &&
        (payload.template === undefined ||
          isValidNoteTemplate(payload.template)) &&
        (payload.error === undefined || typeof payload.error === "string")
      );
    case "OPEN_SAVE_AS_TEMPLATE":
      return (
        (payload.fallbackTitle === undefined ||
          typeof payload.fallbackTitle === "string") &&
        (payload.categories === undefined ||
          (Array.isArray(payload.categories) &&
            payload.categories.every((c) => typeof c === "string")))
      );
    case "PDF_ANNOTATIONS_RESOLVED":
      return (
        typeof payload.requestId === "string" &&
        payload.requestId.length > 0 &&
        Array.isArray(payload.annotations) &&
        payload.annotations.length <= 200 &&
        payload.annotations.every((ann) => isValidAnnotationPayload(ann)) &&
        (payload.savedNoteId === undefined ||
          typeof payload.savedNoteId === "number")
      );
    case "HOST_TOAST":
      return (
        typeof payload.message === "string" &&
        payload.message.trim().length > 0 &&
        payload.message.length <= 400 &&
        (payload.tone === undefined ||
          payload.tone === "info" ||
          payload.tone === "warning" ||
          payload.tone === "error") &&
        (payload.durationMs === undefined ||
          (isFiniteNumber(payload.durationMs) &&
            payload.durationMs >= 0 &&
            payload.durationMs <= 15000))
      );
    default:
      return false;
  }
}

function isValidAnnotationPayload(value: unknown): value is AnnotationPayload {
  if (!isPlainRecord(value)) {
    return false;
  }
  const typeOk =
    value.type === "highlight" ||
    value.type === "underline" ||
    value.type === "note" ||
    value.type === "image";
  const libOk =
    value.libraryType === "library" || value.libraryType === "group";
  return (
    typeOk &&
    libOk &&
    (value.groupId === undefined || isFiniteNumber(value.groupId)) &&
    (value.attachmentItemId === undefined ||
      isFiniteNumber(value.attachmentItemId)) &&
    (value.attachmentUri === undefined ||
      typeof value.attachmentUri === "string") &&
    typeof value.attachmentKey === "string" &&
    typeof value.annotationKey === "string" &&
    isFiniteNumber(value.pageIndex) &&
    typeof value.pageLabel === "string" &&
    (value.quote === undefined || typeof value.quote === "string") &&
    (value.comment === undefined || typeof value.comment === "string") &&
    (value.color === undefined || typeof value.color === "string") &&
    (value.tags === undefined ||
      (Array.isArray(value.tags) &&
        value.tags.every((t) => typeof t === "string"))) &&
    (value.citationLabel === undefined ||
      typeof value.citationLabel === "string") &&
    (value.imageDataUrl === undefined ||
      (typeof value.imageDataUrl === "string" &&
        value.imageDataUrl.length <= MAX_IMAGE_BASE64_LENGTH + 64)) &&
    (value.imageSrc === undefined ||
      (typeof value.imageSrc === "string" &&
        (ZOTERO_NOTE_IMAGE_URI_PATTERN.test(value.imageSrc) ||
          isSafeNoteImageDataUrl(value.imageSrc))))
  );
}

export function isIframeToHostMessage(
  data: unknown,
  expectedInstanceId?: string,
): data is IframeToHostMessage {
  if (!hasValidEnvelope(data, expectedInstanceId)) {
    return false;
  }
  const payload = data.payload as Record<string, unknown>;
  switch (data.type) {
    case "EDITOR_READY":
    case "SWITCH_TO_NATIVE_EDITOR":
      return true;
    case "NOTE_DRAFT":
      return (
        typeof payload.noteId === "number" &&
        typeof payload.html === "string" &&
        typeof payload.rawHash === "string"
      );
    case "NOTE_SAVE":
      return (
        typeof payload.noteId === "number" &&
        typeof payload.html === "string" &&
        typeof payload.rawHash === "string" &&
        typeof payload.instanceId === "string" &&
        payload.instanceId === data.instanceId
      );
    case "NOTE_FLUSH_ACK":
      return (
        typeof payload.noteId === "number" &&
        typeof payload.flushed === "boolean"
      );
    case "OPEN_PDF_ANNOTATION":
      return (
        typeof payload.uri === "string" &&
        isSafeZoteroPdfUri(payload.uri) &&
        typeof payload.attachmentKey === "string" &&
        payload.attachmentKey.length > 0 &&
        (payload.annotationKey === undefined ||
          typeof payload.annotationKey === "string") &&
        (payload.page === undefined || typeof payload.page === "number") &&
        (payload.groupId === undefined || typeof payload.groupId === "number")
      );
    case "OPEN_EXTERNAL_URL":
      return typeof payload.url === "string" && isSafeExternalUrl(payload.url);
    case "OPEN_ZOTERO_URI":
      return (
        typeof payload.uri === "string" && isSafeZoteroDeepLink(payload.uri)
      );
    case "RESOLVE_NOTE_IMAGE":
      return (
        typeof payload.requestId === "string" &&
        payload.requestId.length > 0 &&
        typeof payload.attachmentKey === "string" &&
        ZOTERO_ATTACHMENT_KEY_PATTERN.test(payload.attachmentKey)
      );
    case "RESOLVE_PDF_ANNOTATIONS":
      return (
        typeof payload.requestId === "string" &&
        payload.requestId.length > 0 &&
        typeof payload.noteId === "number" &&
        Array.isArray(payload.annotations) &&
        payload.annotations.length > 0 &&
        payload.annotations.length <= 200 &&
        payload.annotations.every((ann) => isValidAnnotationPayload(ann))
      );
    case "EMBED_SYNC":
      return (
        Array.isArray(payload.embeds) &&
        payload.embeds.length <= MAX_EMBED_PORTALS &&
        payload.embeds.every((slot) => isValidEmbedPortalSlot(slot))
      );
    case "FETCH_LINK_PREVIEW":
      return (
        typeof payload.requestId === "string" &&
        payload.requestId.length > 0 &&
        typeof payload.url === "string" &&
        isSafeExternalUrl(payload.url)
      );
    case "OPEN_STANDALONE_WINDOW":
      return typeof payload.noteId === "number";
    case "WINDOW_TITLE_UPDATE":
      return (
        typeof payload.noteId === "number" &&
        typeof payload.title === "string" &&
        payload.title.length <= 256
      );
    case "CLOSE_STANDALONE_WINDOW":
      return typeof payload.noteId === "number";
    case "STANDALONE_LAYOUT_UPDATE":
      return (
        isFiniteNumber(payload.sidebarWidth) &&
        payload.sidebarWidth > 0 &&
        typeof payload.sidebarCollapsed === "boolean"
      );
    case "EXPORT_NOTE_MARKDOWN":
      return (
        typeof payload.noteId === "number" &&
        typeof payload.title === "string" &&
        typeof payload.markdown === "string"
      );
    case "EXPORT_NOTE":
      return (
        (payload.requestId === undefined ||
          typeof payload.requestId === "string") &&
        typeof payload.noteId === "number" &&
        typeof payload.title === "string" &&
        (payload.format === "markdown" ||
          payload.format === "html" ||
          payload.format === "pdf") &&
        typeof payload.markdown === "string" &&
        (payload.renderedHtml === undefined ||
          typeof payload.renderedHtml === "string") &&
        (payload.hasMath === undefined ||
          typeof payload.hasMath === "boolean") &&
        typeof payload.includeYamlFrontmatter === "boolean" &&
        typeof payload.keepZoteroDeepLinks === "boolean"
      );
    case "EXPORT_OPTIONS_UPDATE":
      return (
        typeof payload.includeYamlFrontmatter === "boolean" &&
        typeof payload.keepZoteroDeepLinks === "boolean"
      );
    case "RENDER_EXPORT_RESPONSE":
      return (
        typeof payload.requestId === "string" &&
        payload.requestId.length > 0 &&
        typeof payload.markdown === "string" &&
        (payload.title === undefined || typeof payload.title === "string") &&
        typeof payload.renderedHtml === "string" &&
        typeof payload.hasMath === "boolean"
      );
    case "STORE_IMAGE_ATTACHMENT":
      return (
        typeof payload.requestId === "string" &&
        payload.requestId.length > 0 &&
        typeof payload.noteId === "number" &&
        typeof payload.mimeType === "string" &&
        ALLOWED_EMBEDDED_IMAGE_MIMES.has(payload.mimeType) &&
        typeof payload.bytesBase64 === "string" &&
        payload.bytesBase64.length > 0 &&
        payload.bytesBase64.length <= MAX_IMAGE_BASE64_LENGTH &&
        (payload.fileName === undefined || typeof payload.fileName === "string")
      );
    case "REQUEST_TEMPLATE_LIST":
      return (
        typeof payload.requestId === "string" &&
        payload.requestId.length > 0 &&
        (payload.parentItemId === undefined ||
          typeof payload.parentItemId === "number")
      );
    case "OPEN_TEMPLATE_GALLERY":
      return (
        payload.selectedTemplateId === undefined ||
        typeof payload.selectedTemplateId === "string"
      );
    case "INSERT_TEMPLATE_BY_ID":
      return (
        typeof payload.templateId === "string" &&
        payload.templateId.length > 0 &&
        (payload.ensureBlockBoundary === undefined ||
          typeof payload.ensureBlockBoundary === "boolean")
      );
    case "SAVE_NOTE_AS_TEMPLATE":
      return (
        typeof payload.requestId === "string" &&
        payload.requestId.length > 0 &&
        typeof payload.name === "string" &&
        payload.name.trim().length > 0 &&
        typeof payload.category === "string" &&
        typeof payload.description === "string" &&
        typeof payload.content === "string"
      );
    default:
      return false;
  }
}

function isValidContextItem(value: unknown): value is ItemMetadataContext {
  if (!isPlainRecord(value)) {
    return false;
  }
  const allowed = new Set<string>(ITEM_METADATA_FIELDS);
  for (const [k, v] of Object.entries(value)) {
    if (!allowed.has(k)) {
      return false;
    }
    if (v !== undefined && typeof v !== "string") {
      return false;
    }
  }
  return true;
}

export function isHostToGalleryMessage(
  data: unknown,
  expectedInstanceId?: string,
): data is HostToGalleryMessage {
  if (!hasValidEnvelope(data, expectedInstanceId)) {
    return false;
  }
  const payload = data.payload as Record<string, unknown>;
  switch (data.type) {
    case "GALLERY_STATE":
      return (
        Array.isArray(payload.templates) &&
        payload.templates.every((tpl) => isValidNoteTemplate(tpl)) &&
        typeof payload.defaultNewNoteTemplateId === "string" &&
        (payload.mode === "insert" || payload.mode === "browse") &&
        typeof payload.canInsert === "boolean" &&
        (payload.theme === "light" || payload.theme === "dark") &&
        isValidSurfaceColors(payload.surfaceColors) &&
        (payload.selectedTemplateId === undefined ||
          typeof payload.selectedTemplateId === "string") &&
        (payload.initialAction === undefined ||
          payload.initialAction === "create" ||
          payload.initialAction === "edit") &&
        (payload.contextItem === undefined ||
          payload.contextItem === null ||
          isValidContextItem(payload.contextItem)) &&
        (payload.locale === undefined || typeof payload.locale === "string") &&
        (payload.i18n === undefined || isI18nMessagesMap(payload.i18n))
      );
    case "GALLERY_THEME_UPDATE":
      return (
        (payload.theme === "light" || payload.theme === "dark") &&
        isValidSurfaceColors(payload.surfaceColors) &&
        (payload.locale === undefined || typeof payload.locale === "string") &&
        (payload.i18n === undefined || isI18nMessagesMap(payload.i18n))
      );
    default:
      return false;
  }
}

export function isGalleryToHostMessage(
  data: unknown,
  expectedInstanceId?: string,
): data is GalleryToHostMessage {
  if (!hasValidEnvelope(data, expectedInstanceId)) {
    return false;
  }
  const payload = data.payload as Record<string, unknown>;
  switch (data.type) {
    case "GALLERY_READY":
    case "GALLERY_CLOSE":
    case "GALLERY_RESTORE_ALL_BUILTINS":
      return true;
    case "GALLERY_USE_TEMPLATE":
    case "GALLERY_SET_DEFAULT":
    case "GALLERY_RESTORE_DEFAULT":
    case "GALLERY_DUPLICATE_TEMPLATE":
    case "GALLERY_DELETE_TEMPLATE":
      return (
        typeof payload.templateId === "string" && payload.templateId.length > 0
      );
    case "GALLERY_CREATE_TEMPLATE":
      return (
        typeof payload.name === "string" &&
        payload.name.trim().length > 0 &&
        typeof payload.category === "string" &&
        typeof payload.description === "string" &&
        typeof payload.content === "string" &&
        (payload.useImmediately === undefined ||
          typeof payload.useImmediately === "boolean")
      );
    case "GALLERY_UPDATE_TEMPLATE":
      return (
        typeof payload.templateId === "string" &&
        payload.templateId.length > 0 &&
        typeof payload.name === "string" &&
        payload.name.trim().length > 0 &&
        typeof payload.category === "string" &&
        typeof payload.description === "string" &&
        typeof payload.content === "string" &&
        (payload.useImmediately === undefined ||
          typeof payload.useImmediately === "boolean")
      );
    case "GALLERY_REORDER_TEMPLATES":
      return (
        Array.isArray(payload.orderedIds) &&
        payload.orderedIds.length > 0 &&
        payload.orderedIds.every(
          (id) => typeof id === "string" && id.length > 0,
        )
      );
    default:
      return false;
  }
}

export function isHostToSaveDialogMessage(
  data: unknown,
  expectedInstanceId?: string,
): data is HostToSaveDialogMessage {
  if (!hasValidEnvelope(data, expectedInstanceId)) {
    return false;
  }
  const payload = data.payload as Record<string, unknown>;
  switch (data.type) {
    case "SAVE_DIALOG_INIT":
      return (
        (payload.rawHtml === undefined ||
          typeof payload.rawHtml === "string") &&
        (payload.markdown === undefined ||
          typeof payload.markdown === "string") &&
        (payload.fallbackTitle === undefined ||
          typeof payload.fallbackTitle === "string") &&
        Array.isArray(payload.categories) &&
        payload.categories.every((c) => typeof c === "string") &&
        (payload.theme === "light" || payload.theme === "dark") &&
        isValidSurfaceColors(payload.surfaceColors) &&
        (payload.locale === undefined || typeof payload.locale === "string") &&
        (payload.i18n === undefined || isI18nMessagesMap(payload.i18n))
      );
    case "SAVE_DIALOG_THEME_UPDATE":
      return (
        (payload.theme === "light" || payload.theme === "dark") &&
        isValidSurfaceColors(payload.surfaceColors) &&
        (payload.locale === undefined || typeof payload.locale === "string") &&
        (payload.i18n === undefined || isI18nMessagesMap(payload.i18n))
      );
    case "SAVE_DIALOG_SUBMIT_RESULT":
      return (
        typeof payload.requestId === "string" &&
        payload.requestId.length > 0 &&
        typeof payload.ok === "boolean" &&
        (payload.template === undefined ||
          isValidNoteTemplate(payload.template)) &&
        (payload.error === undefined || typeof payload.error === "string")
      );
    default:
      return false;
  }
}

export function isSaveDialogToHostMessage(
  data: unknown,
  expectedInstanceId?: string,
): data is SaveDialogToHostMessage {
  if (!hasValidEnvelope(data, expectedInstanceId)) {
    return false;
  }
  const payload = data.payload as Record<string, unknown>;
  switch (data.type) {
    case "SAVE_DIALOG_READY":
    case "SAVE_DIALOG_CLOSE":
      return true;
    case "SAVE_DIALOG_SUBMIT":
      return (
        typeof payload.requestId === "string" &&
        payload.requestId.length > 0 &&
        typeof payload.name === "string" &&
        payload.name.trim().length > 0 &&
        typeof payload.category === "string" &&
        typeof payload.description === "string" &&
        typeof payload.content === "string"
      );
    case "SAVE_DIALOG_OPEN_GALLERY":
      return (
        payload.selectedTemplateId === undefined ||
        typeof payload.selectedTemplateId === "string"
      );
    default:
      return false;
  }
}
