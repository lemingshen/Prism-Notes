import {
  BUILTIN_TEMPLATE_IDS,
  createBuiltinTemplates,
} from "../shared/builtinTemplates";
import { applyI18nToDom, setI18nBundle, t } from "../shared/i18n";
import {
  IPC_CHANNEL,
  extractReferencedNoteImageKeys,
  extractZoteroNoteImageKey,
  isHostToIframeMessage,
  type EditorWindowMode,
  type HostToIframeMessage,
  type IframeToHostMessage,
} from "../shared/ipc";
import { buildFallbackLinkPreview } from "../shared/linkPreviewUtils";
import type {
  MarkdownExportOptions,
  NoteExportFormat,
} from "../shared/noteExport";
import { parseZoteroPdfDeepLink } from "../shared/pdfAnnotations";
import {
  computeNoteDocumentStats,
  deriveNoteTitleFromMarkdown,
  formatStandaloneStatsLabel,
} from "../shared/standaloneWindowRegistry";
import {
  clampEditorFontSize,
  clampEditorLineHeight,
  clampEditorMaxWidth,
  resolveEditorFontFamilyCss,
} from "../shared/typography";
import type {
  AnnotationPayload,
  EditorTheme,
  EditorViewMode,
  LinkPreviewMetadata,
  NoteTemplate,
  PluginSettings,
  SurfaceColors,
} from "../shared/types";
import { CodeMirrorEditorAdapter } from "./CodeMirrorEditorAdapter";
import { ConflictUiController } from "./conflictUi";
import { EmbedPortalBridge } from "./embedPortalBridge";
import { ExportMenuController } from "./exportMenu";
import { FloatingTocController } from "./floatingToc";
import { FormatToolbarController } from "./formatToolbar";
import {
  decodeAndRenderRawNoteForExport,
  renderMarkdownForExport,
} from "./markdown/exportRenderer";
import { setEmbedPortalMode } from "./markdown/htmlBlocks";
import {
  computeNoteFingerprint,
  decodeNoteHtml,
  encodeNoteHtml,
  normalizeNoteTitle,
} from "./markdown/notePayload";
import { renderMarkdownToSafeHtml } from "./markdown/sanitizer";
import type { PreparedImagePayload } from "./markdown/imageAttachments";
import { SaveTemplateModalController } from "./saveTemplateModal";
import { StandaloneOutlineController } from "./standaloneOutline";
import { TemplateQuickPickerController } from "./templateQuickPicker";

const AUTO_SAVE_DEBOUNCE_MS = 1500;
const DRAFT_SYNC_DEBOUNCE_MS = 200;
const LAYOUT_PERSIST_DEBOUNCE_MS = 150;

type SaveStatusState =
  | "ready"
  | "saved"
  | "unsaved"
  | "saving"
  | "syncing"
  | "error"
  | "readonly"
  | "legacy";

const params = new URLSearchParams(window.location.search);
const instanceId = params.get("instanceId") || "default";
const isExportWorkerMode =
  params.get("exportWorker") === "1" || params.get("exportWorker") === "true";
let currentWindowMode: EditorWindowMode =
  params.get("windowMode") === "standalone" ? "standalone" : "embedded";
const initialSidebarWidthParam = (() => {
  const raw = params.get("sidebarWidth");
  if (!raw) {
    return undefined;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
})();
const initialSidebarCollapsedParam =
  params.get("sidebarCollapsed") === "1" ||
  params.get("sidebarCollapsed") === "true";

const adapter = new CodeMirrorEditorAdapter();
let conflictUi: ConflictUiController | null = null;
let embedPortalBridge: EmbedPortalBridge | null = null;
let templateQuickPicker: TemplateQuickPickerController | null = null;
let saveTemplateModal: SaveTemplateModalController | null = null;
let formatToolbar: FormatToolbarController | null = null;
let exportMenu: ExportMenuController | null = null;
let standaloneOutline: StandaloneOutlineController | null = null;
let floatingToc: FloatingTocController | null = null;
let currentPreserveHighlightColor = true;
let exportReqSeq = 0;
let isLightboxOpen = false;
let editorMounted = false;
const queuedHostMessages: HostToIframeMessage[] = [];

// Register message listener at top-level immediately on script evaluation so
// early `NOTE_LOAD` messages posted on iframe `load` are never missed.
window.addEventListener("message", (event: MessageEvent) => {
  // In Gecko XUL <iframe type="content">, messages posted by the privileged
  // Chrome host via `iframe.contentWindow.postMessage(...)` arrive with
  // `event.source === null`. Reject only foreign non-null windows, and
  // authenticate strictly via channel + per-instance random `instanceId`.
  if (
    event.source !== null &&
    event.source !== window &&
    event.source !== window.parent
  ) {
    return;
  }
  if (!isHostToIframeMessage(event.data, instanceId)) {
    return;
  }
  if (!editorMounted) {
    queuedHostMessages.push(event.data);
    return;
  }
  handleHostMessage(event.data);
});

/**
 * Tracks the last known canonical Markdown per noteId in the current session so
 * even if Zotero's native desktop ProseMirror editor strips `.zotero-mdnote-root`
 * during an external edit, returning to Prism Notes still surfaces the Conflict
 * Banner and full Diff Viewer.
 */
const sessionKnownMarkdownByNoteId = new Map<number, string>();

let currentNoteId: number | null = null;
let currentReadOnly = false;
let currentNoteDeleted = false;
let currentNoteDeletedReason: "trashed" | "deleted" = "trashed";
let isUntouchedLegacyNote = false;
let userChangedViewMode = false;
let userToggledFocusMode = false;
let userToggledTypewriterMode = false;
let writingModeToastEl: HTMLDivElement | null = null;
let writingModeToastTimerId: number | null = null;
let lastSavedHash = "";
let isDirty = false;
let saveTimer: number | null = null;
let draftTimer: number | null = null;
let layoutPersistTimer: number | null = null;
let pendingStandaloneLayout: { width: number; collapsed: boolean } | null =
  null;
let lastPersistedStandaloneLayout: {
  width: number;
  collapsed: boolean;
} | null = null;
let diffRefreshTimer: number | null = null;
let titleSyncTimer: number | null = null;
let deletedCopyFeedbackTimer: number | null = null;
let deletedExportFeedbackTimer: number | null = null;
let currentFallbackNoteTitle = "";
let currentNoteTitle = "";
let currentParentItemTitle = "";
let lastPostedWindowTitle = "";
let linkPreviewSeq = 0;
let noteImageSeq = 0;
let imageUploadSeq = 0;
let pdfAnnotationReqSeq = 0;
let templateListReqSeq = 0;
let saveTemplateReqSeq = 0;
let cachedTemplates: NoteTemplate[] = createBuiltinTemplates();
let cachedDefaultTemplateId: string = BUILTIN_TEMPLATE_IDS.PAPER_READING;
let activeSlashRange: { from: number; to: number } | null = null;
let pendingSaveTemplateReqId: string | null = null;
let templateToastEl: HTMLDivElement | null = null;
let templateToastTimerId: number | null = null;
const pendingLinkPreviews = new Map<
  string,
  {
    resolve: (preview: LinkPreviewMetadata) => void;
    timerId: number;
  }
>();
const pendingNoteImages = new Map<
  string,
  {
    cacheKey: string;
    resolve: (dataUrl: string | null) => void;
    timerId: number;
  }
>();
const pendingImageUploads = new Map<
  string,
  {
    originNoteId: number;
    dataUrl: string;
    resolve: (
      result: { imageSrc: string; attachmentKey?: string } | null,
    ) => void;
    timerId: number;
  }
>();
const pendingPdfAnnotations = new Map<
  string,
  {
    originNoteId: number;
    rawAnnotations: AnnotationPayload[];
    resolve: (annotations: AnnotationPayload[] | null) => void;
    timerId: number;
  }
>();
const noteImageCache = new Map<string, string>();

function syncEmbedPortalSuspension(): void {
  embedPortalBridge?.setSuspended(
    isLightboxOpen ||
      adapter.hasOpenOverlay() ||
      Boolean(templateQuickPicker?.isOpen()) ||
      Boolean(saveTemplateModal?.isOpen()) ||
      Boolean(formatToolbar?.isPopoverOpen()) ||
      Boolean(exportMenu?.isPopoverOpen()) ||
      Boolean(floatingToc?.isOpen()),
  );
}

function dismissTemplateToast(): void {
  if (templateToastTimerId !== null) {
    window.clearTimeout(templateToastTimerId);
    templateToastTimerId = null;
  }
  templateToastEl?.remove();
  templateToastEl = null;
}

function showSavedTemplateToast(template: NoteTemplate): void {
  dismissTemplateToast();
  const toast = document.createElement("div");
  toast.id = "prism-template-toast";
  toast.className = "prism-template-toast";
  toast.setAttribute("role", "status");
  toast.setAttribute("aria-live", "polite");

  const dot = document.createElement("span");
  dot.className = "prism-template-toast-dot";
  dot.setAttribute("aria-hidden", "true");

  const text = document.createElement("span");
  text.className = "prism-template-toast-text";
  text.textContent = t(
    "mdnote-toast-template-saved",
    { name: template.name },
    `Saved "${template.name}" to Template Pool`,
  );

  const action = document.createElement("button");
  action.type = "button";
  action.id = "prism-template-toast-open-gallery";
  action.className = "prism-template-toast-action";
  action.textContent = t("mdnote-toast-manage", undefined, "Manage");
  action.addEventListener("click", () => {
    dismissTemplateToast();
    postToHost({
      channel: IPC_CHANNEL,
      instanceId,
      type: "OPEN_TEMPLATE_GALLERY",
      payload: { selectedTemplateId: template.id },
    });
  });

  toast.append(dot, text, action);
  document.body.appendChild(toast);
  templateToastEl = toast;
  templateToastTimerId = window.setTimeout(() => {
    dismissTemplateToast();
  }, 4500);
}

function setSaveTemplateButtonExpanded(expanded: boolean): void {
  const btn = document.getElementById(
    "prism-save-template-btn",
  ) as HTMLButtonElement | null;
  btn?.setAttribute("aria-expanded", expanded ? "true" : "false");
}

function openSaveNoteAsTemplateModal(
  fallbackTitle?: string,
  extraCategories?: readonly string[],
): void {
  templateQuickPicker?.close("api");
  formatToolbar?.closePopover();
  const categories = extraCategories?.length
    ? extraCategories
    : cachedTemplates.map((t) => t.category);
  saveTemplateModal?.open({
    markdown: adapter.getMarkdown(),
    fallbackTitle: currentNoteTitle || fallbackTitle,
    categories,
    mode: "overlay",
  });
  setSaveTemplateButtonExpanded(true);
  syncEmbedPortalSuspension();
  if (!extraCategories?.length) {
    requestTemplateListFromHost();
  }
}

function setTemplatesButtonExpanded(expanded: boolean): void {
  const templatesBtn = document.getElementById(
    "prism-templates-btn",
  ) as HTMLButtonElement | null;
  templatesBtn?.setAttribute("aria-expanded", expanded ? "true" : "false");
}

function requestTemplateListFromHost(): void {
  templateListReqSeq += 1;
  postToHost({
    channel: IPC_CHANNEL,
    instanceId,
    type: "REQUEST_TEMPLATE_LIST",
    payload: { requestId: `tpl-list-${templateListReqSeq}` },
  });
}

function updateTemplatesButtonState(): void {
  const templatesBtn = document.getElementById(
    "prism-templates-btn",
  ) as HTMLButtonElement | null;
  if (!templatesBtn) {
    return;
  }
  templatesBtn.disabled = currentReadOnly;
  templatesBtn.title = currentReadOnly
    ? "Templates unavailable in read-only note"
    : "Insert Template (/template)";
  if (currentReadOnly) {
    templateQuickPicker?.close("api");
  }
}

function pruneNoteImageCache(noteId: number, savedHtml: string): void {
  const prefix = `${noteId}:`;
  const referenced = extractReferencedNoteImageKeys(savedHtml);
  for (const cacheKey of Array.from(noteImageCache.keys())) {
    if (cacheKey.startsWith(prefix)) {
      const attachmentKey = cacheKey.slice(prefix.length);
      if (!referenced.has(attachmentKey)) {
        noteImageCache.delete(cacheKey);
      }
    }
  }
}

function cacheNoteImageDataUrl(
  noteId: number,
  attachmentKey: string,
  dataUrl: string,
): void {
  const cacheKey = `${noteId}:${attachmentKey}`;
  if (noteImageCache.size >= 100) {
    const oldestKey = noteImageCache.keys().next().value;
    if (oldestKey !== undefined) {
      noteImageCache.delete(oldestKey);
    }
  }
  noteImageCache.set(cacheKey, dataUrl);
}

function uploadImageToHost(
  prepared: PreparedImagePayload,
): Promise<{ imageSrc: string; attachmentKey?: string } | null> {
  if (currentReadOnly) {
    return Promise.resolve(null);
  }
  imageUploadSeq += 1;
  const requestId = `img-${imageUploadSeq}`;
  const noteId = currentNoteId ?? 0;
  return new Promise((resolve) => {
    const timerId = window.setTimeout(() => {
      pendingImageUploads.delete(requestId);
      resolve(null);
    }, 15000);
    pendingImageUploads.set(requestId, {
      originNoteId: noteId,
      dataUrl: prepared.dataUrl,
      resolve,
      timerId,
    });
    postToHost({
      channel: IPC_CHANNEL,
      instanceId,
      type: "STORE_IMAGE_ATTACHMENT",
      payload: {
        requestId,
        noteId,
        mimeType: prepared.mimeType,
        bytesBase64: prepared.bytesBase64,
        fileName: prepared.fileName,
      },
    });
  });
}

function resolvePdfAnnotationsWithHost(
  annotations: AnnotationPayload[],
): Promise<AnnotationPayload[] | null> {
  if (currentReadOnly || annotations.length === 0) {
    return Promise.resolve(annotations);
  }
  pdfAnnotationReqSeq += 1;
  const requestId = `pdfann-${pdfAnnotationReqSeq}`;
  const noteId = currentNoteId ?? 0;
  return new Promise((resolve) => {
    const timerId = window.setTimeout(() => {
      pendingPdfAnnotations.delete(requestId);
      resolve(annotations);
    }, 6000);
    pendingPdfAnnotations.set(requestId, {
      originNoteId: noteId,
      rawAnnotations: annotations,
      resolve,
      timerId,
    });
    postToHost({
      channel: IPC_CHANNEL,
      instanceId,
      type: "RESOLVE_PDF_ANNOTATIONS",
      payload: {
        requestId,
        noteId,
        annotations,
      },
    });
  });
}

function requestNoteImageFromHost(
  attachmentKey: string,
): Promise<string | null> {
  const noteId = currentNoteId ?? 0;
  const cacheKey = `${noteId}:${attachmentKey}`;
  const cached = noteImageCache.get(cacheKey);
  if (cached !== undefined) {
    return Promise.resolve(cached);
  }
  noteImageSeq += 1;
  const requestId = `ni-${noteImageSeq}`;
  return new Promise<string | null>((resolve) => {
    const timerId = window.setTimeout(() => {
      pendingNoteImages.delete(requestId);
      resolve(null);
    }, 6000);
    pendingNoteImages.set(requestId, { cacheKey, resolve, timerId });
    postToHost({
      channel: IPC_CHANNEL,
      instanceId,
      type: "RESOLVE_NOTE_IMAGE",
      payload: { requestId, attachmentKey },
    });
  });
}

function requestLinkPreviewFromHost(url: string): Promise<LinkPreviewMetadata> {
  const fallback = buildFallbackLinkPreview(url);
  linkPreviewSeq += 1;
  const requestId = `lp-${linkPreviewSeq}`;
  return new Promise<LinkPreviewMetadata>((resolve) => {
    const timerId = window.setTimeout(() => {
      pendingLinkPreviews.delete(requestId);
      resolve(fallback);
    }, 6500);
    pendingLinkPreviews.set(requestId, { resolve, timerId });
    postToHost({
      channel: IPC_CHANNEL,
      instanceId,
      type: "FETCH_LINK_PREVIEW",
      payload: { requestId, url },
    });
  });
}

const STATUS_I18N_KEYS: Record<SaveStatusState, string> = {
  ready: "mdnote-status-ready",
  saved: "mdnote-status-saved",
  unsaved: "mdnote-status-unsaved",
  saving: "mdnote-status-saving",
  syncing: "mdnote-status-syncing",
  error: "mdnote-status-error",
  readonly: "mdnote-status-readonly",
  legacy: "mdnote-status-legacy",
};

function setStatus(
  state: SaveStatusState,
  label: string,
  tooltip?: string,
): void {
  const localizedLabel = t(STATUS_I18N_KEYS[state], undefined, label);
  const statusEls = [
    document.getElementById("prism-save-status"),
    document.getElementById("prism-standalone-save-status"),
  ];
  for (const statusEl of statusEls) {
    if (!statusEl) {
      continue;
    }
    statusEl.dataset.state = state;
    const resolvedTitle = tooltip || localizedLabel;
    if (resolvedTitle) {
      statusEl.title = resolvedTitle;
    } else {
      statusEl.removeAttribute("title");
    }
    const labelEl = statusEl.querySelector<HTMLElement>(".prism-status-label");
    if (labelEl) {
      labelEl.textContent = localizedLabel;
    } else {
      statusEl.textContent = localizedLabel;
    }
  }
}

async function copyMarkdownToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

function setDeletedBtnLabel(btn: HTMLElement | null, label: string): void {
  if (!btn) {
    return;
  }
  const labelEl = btn.querySelector<HTMLElement>(".prism-deleted-btn-label");
  if (labelEl) {
    labelEl.textContent = label;
  } else {
    btn.textContent = label;
  }
}

function setDeletedBannerVisible(
  visible: boolean,
  reason?: "trashed" | "deleted",
): void {
  const bannerEl = document.getElementById("prism-deleted-banner");
  if (!bannerEl) {
    return;
  }
  const titleEl = document.getElementById("prism-deleted-title");
  if (titleEl && visible) {
    titleEl.textContent =
      reason === "deleted"
        ? "Note permanently deleted in Zotero"
        : "Note moved to Trash in Zotero";
  }
  const closeBtn = document.getElementById(
    "prism-deleted-close-btn",
  ) as HTMLButtonElement | null;
  if (closeBtn) {
    closeBtn.hidden = currentWindowMode !== "standalone";
  }
  if (!visible) {
    if (deletedCopyFeedbackTimer !== null) {
      window.clearTimeout(deletedCopyFeedbackTimer);
      deletedCopyFeedbackTimer = null;
    }
    const copyBtn = document.getElementById("prism-deleted-copy-btn");
    if (copyBtn) {
      setDeletedBtnLabel(copyBtn, "Copy Markdown");
      copyBtn.classList.remove("is-copied");
    }
    if (deletedExportFeedbackTimer !== null) {
      window.clearTimeout(deletedExportFeedbackTimer);
      deletedExportFeedbackTimer = null;
    }
    const exportBtn = document.getElementById("prism-deleted-export-btn");
    if (exportBtn) {
      setDeletedBtnLabel(exportBtn, "Export .md…");
      exportBtn.classList.remove("is-exported", "is-error");
    }
  }
  const changed = bannerEl.hidden === visible;
  bannerEl.hidden = !visible;
  if (changed) {
    embedPortalBridge?.scheduleSync();
  }
}

function applyWindowMode(mode: EditorWindowMode): void {
  currentWindowMode = mode;
  const isStandalone = mode === "standalone";
  const appEl = document.getElementById("prism-notes-app");
  if (appEl) {
    appEl.dataset.windowMode = mode;
  }
  const sidebarToggleBtn = document.getElementById("prism-sidebar-toggle-btn");
  if (sidebarToggleBtn) {
    sidebarToggleBtn.hidden = !isStandalone;
  }
  const breadcrumbEl = document.getElementById("prism-standalone-breadcrumb");
  if (breadcrumbEl) {
    breadcrumbEl.hidden = !isStandalone;
  }
  const statusbarEl = document.getElementById("prism-standalone-statusbar");
  if (statusbarEl) {
    statusbarEl.hidden = !isStandalone;
  }
  const popoutBtn = document.getElementById(
    "prism-popout-btn",
  ) as HTMLButtonElement | null;
  if (popoutBtn) {
    popoutBtn.hidden = isStandalone;
  }
  const deletedCloseBtn = document.getElementById(
    "prism-deleted-close-btn",
  ) as HTMLButtonElement | null;
  if (deletedCloseBtn) {
    deletedCloseBtn.hidden = !isStandalone;
  }
  standaloneOutline?.setEnabled(isStandalone);
  floatingToc?.setEnabled(!isStandalone);
  const headings = adapter.getHeadings();
  if (isStandalone) {
    standaloneOutline?.setHeadings(headings);
  } else {
    floatingToc?.setHeadings(headings);
  }
  embedPortalBridge?.scheduleSync();
}

function autoResizeNoteTitleInput(): void {
  const input = document.getElementById(
    "prism-note-title-input",
  ) as HTMLTextAreaElement | null;
  if (!input) {
    return;
  }
  input.style.height = "auto";
  if (input.scrollHeight > 0) {
    input.style.height = `${input.scrollHeight}px`;
  }
}

function syncNoteTitleInputUi(title: string, markdownText: string): void {
  currentNoteTitle = normalizeNoteTitle(title);
  const input = document.getElementById(
    "prism-note-title-input",
  ) as HTMLTextAreaElement | null;
  if (input) {
    if (input.value !== currentNoteTitle) {
      input.value = currentNoteTitle;
    }
    const derivedPlaceholder = deriveNoteTitleFromMarkdown(
      markdownText,
      currentFallbackNoteTitle,
    );
    input.placeholder = derivedPlaceholder || "Untitled Note";
    input.readOnly = currentReadOnly || currentNoteDeleted;
    autoResizeNoteTitleInput();
  }
  const headerEl = document.getElementById("prism-note-title-header");
  if (headerEl) {
    headerEl.classList.toggle(
      "is-readonly",
      currentReadOnly || currentNoteDeleted,
    );
  }
}

function focusNoteTitleInput(): void {
  const input = document.getElementById(
    "prism-note-title-input",
  ) as HTMLTextAreaElement | null;
  if (!input || input.readOnly) {
    return;
  }
  input.focus();
  const end = input.value.length;
  input.setSelectionRange(end, end);
}

function wireNoteTitleControls(): void {
  const input = document.getElementById(
    "prism-note-title-input",
  ) as HTMLTextAreaElement | null;
  if (input) {
    input.addEventListener("input", () => {
      if (currentReadOnly || currentNoteDeleted) {
        return;
      }
      const rawVal = input.value;
      if (/[\r\n]/.test(rawVal)) {
        const cleanVal = rawVal.replace(/[\r\n]+/g, " ");
        const caret = input.selectionStart ?? cleanVal.length;
        input.value = cleanVal;
        input.setSelectionRange(
          Math.min(caret, cleanVal.length),
          Math.min(caret, cleanVal.length),
        );
      }
      currentNoteTitle = normalizeNoteTitle(input.value);
      autoResizeNoteTitleInput();
      updateStandaloneBreadcrumbAndTitle(adapter.getMarkdown(), false);
      scheduleAutoSave();
      embedPortalBridge?.scheduleSync();
    });

    input.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.isComposing) {
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        adapter.focus();
        return;
      }
      if (
        event.key === "ArrowDown" &&
        input.selectionStart === input.value.length &&
        input.selectionEnd === input.value.length
      ) {
        event.preventDefault();
        adapter.focus();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        input.blur();
        adapter.focus();
      }
    });

    window.addEventListener("resize", () => {
      autoResizeNoteTitleInput();
    });
  }

  const windowTitleBtn = document.getElementById("prism-window-title-btn");
  windowTitleBtn?.addEventListener("click", () => {
    focusNoteTitleInput();
  });

  const standaloneTitleEl = document.getElementById("prism-standalone-title");
  standaloneTitleEl?.addEventListener("click", () => {
    focusNoteTitleInput();
  });
}

function updateStandaloneBreadcrumbAndTitle(
  markdownText: string,
  immediate = false,
): void {
  const derivedFallback = deriveNoteTitleFromMarkdown(
    markdownText,
    currentFallbackNoteTitle,
  );
  const resolvedTitle = currentNoteTitle || derivedFallback;

  const titleInput = document.getElementById(
    "prism-note-title-input",
  ) as HTMLTextAreaElement | null;
  if (titleInput && !currentNoteTitle) {
    titleInput.placeholder = derivedFallback || "Untitled Note";
  }

  const embeddedTitleText = document.getElementById("prism-window-title-text");
  if (embeddedTitleText) {
    embeddedTitleText.textContent = resolvedTitle;
  }
  const embeddedTitleBtn = document.getElementById("prism-window-title-btn");
  if (embeddedTitleBtn) {
    embeddedTitleBtn.title = `${resolvedTitle} — Click to edit note title`;
    embeddedTitleBtn.classList.toggle(
      "is-untitled",
      !currentNoteTitle && resolvedTitle === "Untitled Note",
    );
  }

  const titleEl = document.getElementById("prism-standalone-title");
  if (titleEl) {
    titleEl.textContent = resolvedTitle;
    titleEl.title = `${resolvedTitle} — Click to edit note title`;
  }
  document.title = resolvedTitle
    ? `${resolvedTitle} — Prism Notes`
    : "Prism Notes";

  const parentEl = document.getElementById("prism-standalone-parent");
  const parentSep = document.getElementById("prism-standalone-parent-sep");
  const cleanParent = currentParentItemTitle.trim();
  const showParent =
    cleanParent.length > 0 &&
    cleanParent.toLowerCase() !== resolvedTitle.toLowerCase();
  if (parentEl) {
    parentEl.textContent = cleanParent;
    parentEl.title = cleanParent;
    parentEl.hidden = !showParent;
  }
  if (parentSep) {
    parentSep.hidden = !showParent;
  }

  if (currentNoteId === null) {
    return;
  }
  const pushTitle = (): void => {
    if (currentNoteId === null || resolvedTitle === lastPostedWindowTitle) {
      return;
    }
    lastPostedWindowTitle = resolvedTitle;
    postToHost({
      channel: IPC_CHANNEL,
      instanceId,
      type: "WINDOW_TITLE_UPDATE",
      payload: {
        noteId: currentNoteId,
        title: resolvedTitle,
      },
    });
  };
  if (titleSyncTimer !== null) {
    window.clearTimeout(titleSyncTimer);
    titleSyncTimer = null;
  }
  if (immediate) {
    pushTitle();
  } else {
    titleSyncTimer = window.setTimeout(() => {
      titleSyncTimer = null;
      pushTitle();
    }, 250);
  }
}

function requestOpenStandaloneWindow(): void {
  if (currentNoteId === null) {
    return;
  }
  flushSave();
  postToHost({
    channel: IPC_CHANNEL,
    instanceId,
    type: "OPEN_STANDALONE_WINDOW",
    payload: { noteId: currentNoteId },
  });
}

function setLegacyBannerVisible(visible: boolean): void {
  const bannerEl = document.getElementById("prism-legacy-banner");
  if (!bannerEl) {
    return;
  }
  const changed = bannerEl.hidden === visible;
  bannerEl.hidden = !visible;
  if (changed) {
    embedPortalBridge?.scheduleSync();
  }
}

function requestSwitchToNativeEditor(): void {
  flushSave();
  postToHost({
    channel: IPC_CHANNEL,
    instanceId,
    type: "SWITCH_TO_NATIVE_EDITOR",
    payload: {},
  });
}

function updateStats(markdownText: string): void {
  const stats = computeNoteDocumentStats(markdownText);
  const wordsLabel =
    stats.words === 1
      ? t("mdnote-word-count-one", undefined, "1 word")
      : t(
          "mdnote-word-count-many",
          { count: stats.words },
          `${stats.words} words`,
        );
  const charsLabel =
    stats.chars === 1
      ? t("mdnote-char-count-one", undefined, "1 char")
      : t(
          "mdnote-char-count-many",
          { count: stats.chars },
          `${stats.chars} chars`,
        );
  const statsEl = document.getElementById("prism-word-stats");
  if (statsEl) {
    statsEl.textContent = wordsLabel;
    statsEl.title = `${wordsLabel} · ${charsLabel}`;
  }
  const standaloneStatsEl = document.getElementById("prism-standalone-stats");
  if (standaloneStatsEl) {
    const readTimeLabel =
      stats.readingMinutes < 1
        ? t("mdnote-read-time-under-one", undefined, "< 1 min read")
        : t(
            "mdnote-read-time-mins",
            { minutes: stats.readingMinutes },
            `${stats.readingMinutes} min read`,
          );
    const formatted =
      t("mdnote-word-count-many", { count: stats.words }, "") !== ""
        ? `${wordsLabel} · ${charsLabel} · ${readTimeLabel}`
        : formatStandaloneStatsLabel(stats);
    standaloneStatsEl.textContent = formatted;
    standaloneStatsEl.title = formatted;
  }
}

const SAFE_CSS_COLOR_REGEX =
  /^(?:#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/]+\))$/i;

function applySurfaceColors(surfaceColors?: SurfaceColors): void {
  const rootStyle = document.documentElement.style;
  if (surfaceColors?.bg && SAFE_CSS_COLOR_REGEX.test(surfaceColors.bg)) {
    rootStyle.setProperty("--prism-bg", surfaceColors.bg);
  } else {
    rootStyle.removeProperty("--prism-bg");
  }
  if (
    surfaceColors?.subtleBg &&
    SAFE_CSS_COLOR_REGEX.test(surfaceColors.subtleBg)
  ) {
    rootStyle.setProperty("--prism-bg-subtle", surfaceColors.subtleBg);
  } else {
    rootStyle.removeProperty("--prism-bg-subtle");
  }
  if (
    surfaceColors?.border &&
    SAFE_CSS_COLOR_REGEX.test(surfaceColors.border)
  ) {
    rootStyle.setProperty("--prism-border", surfaceColors.border);
  } else {
    rootStyle.removeProperty("--prism-border");
  }
}

function dismissWritingModeToast(): void {
  if (writingModeToastTimerId !== null) {
    window.clearTimeout(writingModeToastTimerId);
    writingModeToastTimerId = null;
  }
  writingModeToastEl?.remove();
  writingModeToastEl = null;
}

function showWritingModeToast(
  label: string,
  enabled: boolean,
  shortcut: string,
): void {
  dismissWritingModeToast();
  const toast = document.createElement("div");
  toast.id = "prism-writing-mode-toast";
  toast.className = enabled
    ? "prism-writing-mode-toast is-on"
    : "prism-writing-mode-toast";
  toast.setAttribute("role", "status");
  toast.setAttribute("aria-live", "polite");

  const dot = document.createElement("span");
  dot.className = "prism-writing-mode-toast-dot";
  dot.setAttribute("aria-hidden", "true");

  const text = document.createElement("span");
  const localizedMode =
    label === "Focus Mode"
      ? t("mdnote-focus-name", undefined, "Focus Mode")
      : label === "Typewriter Mode"
        ? t("mdnote-typewriter-name", undefined, "Typewriter Mode")
        : label;
  text.textContent = enabled
    ? t(
        "mdnote-writing-mode-on",
        { mode: localizedMode, shortcut },
        `${localizedMode} On`,
      )
    : t(
        "mdnote-writing-mode-off",
        { mode: localizedMode, shortcut },
        `${localizedMode} Off`,
      );

  const kbd = document.createElement("kbd");
  kbd.className = "prism-writing-mode-toast-kbd";
  kbd.textContent = shortcut;

  toast.append(dot, text, kbd);
  document.body.appendChild(toast);
  writingModeToastEl = toast;
  writingModeToastTimerId = window.setTimeout(() => {
    dismissWritingModeToast();
  }, 1400);
}

function syncWritingModeButtonsUi(modes: {
  focusMode: boolean;
  typewriterMode: boolean;
}): void {
  const focusBtn = document.getElementById("prism-focus-mode-btn");
  if (focusBtn) {
    focusBtn.setAttribute("aria-pressed", modes.focusMode ? "true" : "false");
    focusBtn.classList.toggle("is-active", modes.focusMode);
  }
  const typewriterBtn = document.getElementById("prism-typewriter-mode-btn");
  if (typewriterBtn) {
    typewriterBtn.setAttribute(
      "aria-pressed",
      modes.typewriterMode ? "true" : "false",
    );
    typewriterBtn.classList.toggle("is-active", modes.typewriterMode);
  }
}

function applyTypographySettings(settings?: PluginSettings): void {
  if (!settings) {
    return;
  }
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty(
    "--prism-max-width",
    `${clampEditorMaxWidth(settings.editorMaxWidth)}px`,
  );
  rootStyle.setProperty(
    "--prism-font-family",
    resolveEditorFontFamilyCss(settings.editorFontFamily),
  );
  rootStyle.setProperty(
    "--prism-font-size",
    `${clampEditorFontSize(settings.editorFontSize)}px`,
  );
  rootStyle.setProperty(
    "--prism-line-height",
    String(clampEditorLineHeight(settings.editorLineHeight)),
  );
  adapter.requestLayoutMeasure();
}

function applyAppearance(
  theme: EditorTheme,
  settings?: PluginSettings,
  surfaceColors?: SurfaceColors,
): void {
  adapter.setTheme(theme);
  applySurfaceColors(surfaceColors);
  applyTypographySettings(settings);
}

function postToHost(message: IframeToHostMessage): void {
  // Inside Zotero's <iframe type="content">, window.parent === window because
  // content docShells are isolated from chrome; chrome listens on contentWindow.
  const targetWindow =
    window.parent && window.parent !== window ? window.parent : window;
  targetWindow.postMessage(message, "*");
}

function pushDraftSnapshot(): void {
  if (draftTimer !== null) {
    window.clearTimeout(draftTimer);
    draftTimer = null;
  }
  if (
    !isDirty ||
    currentNoteId === null ||
    currentReadOnly ||
    currentNoteDeleted
  ) {
    return;
  }
  const markdownText = adapter.getMarkdown();
  const renderedHtml = adapter.getRenderedSafeHtml();
  const { html, rawHash } = encodeNoteHtml(
    markdownText,
    renderedHtml,
    currentNoteTitle,
  );
  postToHost({
    channel: IPC_CHANNEL,
    instanceId,
    type: "NOTE_DRAFT",
    payload: {
      noteId: currentNoteId,
      html,
      rawHash,
    },
  });
}

function buildEncodedSnapshot(): {
  noteId: number;
  html: string;
  rawHash: string;
  markdown: string;
} | null {
  if (currentNoteId === null || currentReadOnly || currentNoteDeleted) {
    return null;
  }
  const markdown = adapter.getMarkdown();
  const renderedHtml = adapter.getRenderedSafeHtml();
  const { html, rawHash } = encodeNoteHtml(
    markdown,
    renderedHtml,
    currentNoteTitle,
  );
  return {
    noteId: currentNoteId,
    html,
    rawHash,
    markdown,
  };
}

function flushSave(): boolean {
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (draftTimer !== null) {
    window.clearTimeout(draftTimer);
    draftTimer = null;
  }
  if (
    !isDirty ||
    currentNoteId === null ||
    currentReadOnly ||
    currentNoteDeleted
  ) {
    return false;
  }

  const snapshot = buildEncodedSnapshot();
  if (!snapshot) {
    return false;
  }
  if (snapshot.rawHash === lastSavedHash) {
    isDirty = false;
    if (isUntouchedLegacyNote) {
      setStatus(
        "legacy",
        "Legacy HTML",
        "Converted from Zotero HTML in memory — original note stays untouched until you edit",
      );
    } else {
      setStatus("saved", "Saved");
    }
    return false;
  }

  isDirty = false;
  isUntouchedLegacyNote = false;
  setLegacyBannerVisible(false);
  lastSavedHash = snapshot.rawHash;
  if (snapshot.noteId > 0) {
    sessionKnownMarkdownByNoteId.set(snapshot.noteId, snapshot.markdown);
    pruneNoteImageCache(snapshot.noteId, snapshot.html);
  }
  setStatus("saving", "Saving...");

  postToHost({
    channel: IPC_CHANNEL,
    instanceId,
    type: "NOTE_SAVE",
    payload: {
      noteId: snapshot.noteId,
      html: snapshot.html,
      rawHash: snapshot.rawHash,
      instanceId,
    },
  });
  return true;
}

/**
 * Synchronous read-only snapshot hook called by the Chrome host during
 * `noteEditor.saveSync()` / unload right before Zotero removes the iframe DOM
 * (where asynchronous `postMessage` flushes could be dropped mid-teardown).
 */
function getSyncSnapshotJson(consumeDirty = true): string | null {
  if (
    !isDirty ||
    currentNoteId === null ||
    currentReadOnly ||
    currentNoteDeleted
  ) {
    return null;
  }
  const snapshot = buildEncodedSnapshot();
  if (!snapshot || snapshot.rawHash === lastSavedHash) {
    if (consumeDirty) {
      isDirty = false;
      setStatus("saved", "Saved");
    }
    return null;
  }

  if (consumeDirty) {
    if (saveTimer !== null) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (draftTimer !== null) {
      window.clearTimeout(draftTimer);
      draftTimer = null;
    }
    isDirty = false;
    isUntouchedLegacyNote = false;
    setLegacyBannerVisible(false);
    lastSavedHash = snapshot.rawHash;
    if (snapshot.noteId > 0) {
      sessionKnownMarkdownByNoteId.set(snapshot.noteId, snapshot.markdown);
    }
    setStatus("saving", "Saving...");
  }

  return JSON.stringify({
    noteId: snapshot.noteId,
    html: snapshot.html,
    rawHash: snapshot.rawHash,
  });
}

function scheduleAutoSave(): void {
  if (currentReadOnly || currentNoteDeleted || currentNoteId === null) {
    return;
  }
  isDirty = true;
  setStatus("unsaved", "Unsaved");
  if (draftTimer !== null) {
    window.clearTimeout(draftTimer);
  }
  draftTimer = window.setTimeout(() => {
    pushDraftSnapshot();
  }, DRAFT_SYNC_DEBOUNCE_MS);

  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
  }
  saveTimer = window.setTimeout(() => {
    flushSave();
  }, AUTO_SAVE_DEBOUNCE_MS);
}

function syncModeSwitcherUi(mode: EditorViewMode): void {
  document
    .querySelectorAll<HTMLButtonElement>(".prism-mode-btn[data-mode]")
    .forEach((btn) => {
      const active = btn.dataset.mode === mode;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
}

function wireToolbarControls(): void {
  const doneEditBtn = document.getElementById("prism-done-edit-btn");
  doneEditBtn?.addEventListener("click", () => {
    adapter.finishSourceEdit();
  });

  adapter.onSourceEditChange((active) => {
    if (doneEditBtn) {
      doneEditBtn.hidden = !active;
    }
    embedPortalBridge?.scheduleSync();
  });

  // View Mode Switcher (REQ-03: Live | Split | Source + Ctrl/Cmd + /)
  document
    .querySelectorAll<HTMLButtonElement>(".prism-mode-btn[data-mode]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextMode = btn.dataset.mode as EditorViewMode | undefined;
        if (
          nextMode === "live" ||
          nextMode === "split" ||
          nextMode === "source"
        ) {
          userChangedViewMode = true;
          adapter.setViewMode(nextMode);
        }
      });
    });

  adapter.onViewModeChange((mode) => {
    userChangedViewMode = true;
    syncModeSwitcherUi(mode);
    embedPortalBridge?.scheduleSync();
  });

  // Global keyboard shortcuts: Find (Ctrl/Cmd+F), Find & Replace (Ctrl/Cmd+H or Cmd/Ctrl+Alt+F),
  // Next/Prev match (Cmd/Ctrl+G, Cmd/Ctrl+Shift+G, F3, Shift+F3),
  // View mode (Ctrl/Cmd+/), Focus Mode (F8), Typewriter Mode (F9)
  window.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.defaultPrevented) {
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    if (mod && !saveTemplateModal?.isOpen()) {
      const lowerKey = event.key.toLowerCase();
      if (!event.shiftKey && !event.altKey && lowerKey === "f") {
        event.preventDefault();
        event.stopPropagation();
        adapter.openFindReplace(false);
        return;
      }
      if (
        !event.shiftKey &&
        ((!event.altKey && lowerKey === "h") ||
          (event.altKey && (lowerKey === "f" || event.code === "KeyF")))
      ) {
        event.preventDefault();
        event.stopPropagation();
        adapter.openFindReplace(true);
        return;
      }
      if (!event.altKey && lowerKey === "g" && adapter.isFindReplaceOpen()) {
        event.preventDefault();
        event.stopPropagation();
        adapter.getFindReplaceController()?.stepMatch(event.shiftKey ? -1 : 1);
        return;
      }
    }
    if (
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      event.key === "F3" &&
      adapter.isFindReplaceOpen()
    ) {
      event.preventDefault();
      event.stopPropagation();
      adapter.getFindReplaceController()?.stepMatch(event.shiftKey ? -1 : 1);
      return;
    }
    if (mod && !event.altKey && !event.shiftKey && event.key === "/") {
      event.preventDefault();
      userChangedViewMode = true;
      adapter.cycleViewMode();
      return;
    }
    if (
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      !saveTemplateModal?.isOpen()
    ) {
      if (event.key === "F8") {
        event.preventDefault();
        userToggledFocusMode = true;
        const enabled = adapter.toggleFocusMode();
        showWritingModeToast("Focus Mode", enabled, "F8");
        return;
      }
      if (event.key === "F9") {
        event.preventDefault();
        userToggledTypewriterMode = true;
        const enabled = adapter.toggleTypewriterMode();
        showWritingModeToast("Typewriter Mode", enabled, "F9");
      }
    }
  });

  const focusModeBtn = document.getElementById("prism-focus-mode-btn");
  focusModeBtn?.addEventListener("click", () => {
    userToggledFocusMode = true;
    const enabled = adapter.toggleFocusMode();
    showWritingModeToast("Focus Mode", enabled, "F8");
    adapter.focus();
  });

  const typewriterModeBtn = document.getElementById(
    "prism-typewriter-mode-btn",
  );
  typewriterModeBtn?.addEventListener("click", () => {
    userToggledTypewriterMode = true;
    const enabled = adapter.toggleTypewriterMode();
    showWritingModeToast("Typewriter Mode", enabled, "F9");
    adapter.focus();
  });

  adapter.onWritingModeChange((modes) => {
    syncWritingModeButtonsUi(modes);
    embedPortalBridge?.scheduleSync();
  });
  syncWritingModeButtonsUi({
    focusMode: adapter.isFocusMode(),
    typewriterMode: adapter.isTypewriterMode(),
  });

  const templatesBtn = document.getElementById(
    "prism-templates-btn",
  ) as HTMLButtonElement | null;
  const openTemplateQuickPickerFromToolbar = (): void => {
    if (currentReadOnly) {
      return;
    }
    formatToolbar?.closePopover();
    activeSlashRange = null;
    const rect = templatesBtn
      ? templatesBtn.getBoundingClientRect()
      : { left: 24, right: 240, top: 36, bottom: 64 };
    templateQuickPicker?.open({
      anchorRect: {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
      },
      templates: cachedTemplates,
      defaultTemplateId: cachedDefaultTemplateId,
      triggerSource: "toolbar",
    });
    setTemplatesButtonExpanded(true);
    syncEmbedPortalSuspension();
    requestTemplateListFromHost();
  };

  templatesBtn?.addEventListener("click", () => {
    if (currentReadOnly) {
      return;
    }
    if (
      templateQuickPicker?.isOpen() &&
      templateQuickPicker.getTriggerSource() === "toolbar"
    ) {
      templateQuickPicker.close("api");
      return;
    }
    openTemplateQuickPickerFromToolbar();
  });

  const saveTemplateBtn = document.getElementById(
    "prism-save-template-btn",
  ) as HTMLButtonElement | null;
  saveTemplateBtn?.addEventListener("click", () => {
    openSaveNoteAsTemplateModal();
  });

  const exportBtn = document.getElementById(
    "prism-export-btn",
  ) as HTMLButtonElement | null;
  if (exportBtn) {
    exportMenu = new ExportMenuController(exportBtn, {
      onExport: async (
        format: NoteExportFormat,
        options: MarkdownExportOptions,
      ) => {
        await triggerNoteExport(format, options);
      },
      onOptionsChange: (options) => {
        postToHost({
          channel: IPC_CHANNEL,
          instanceId,
          type: "EXPORT_OPTIONS_UPDATE",
          payload: options,
        });
      },
      onOpenChange: (open) => {
        if (open) {
          formatToolbar?.closePopover();
          templateQuickPicker?.close("api");
        }
        syncEmbedPortalSuspension();
      },
    });
  }

  const popoutBtn = document.getElementById(
    "prism-popout-btn",
  ) as HTMLButtonElement | null;
  popoutBtn?.addEventListener("click", () => {
    requestOpenStandaloneWindow();
  });

  const deletedCopyBtn = document.getElementById(
    "prism-deleted-copy-btn",
  ) as HTMLButtonElement | null;
  deletedCopyBtn?.addEventListener("click", () => {
    const md = adapter.getMarkdown();
    void copyMarkdownToClipboard(md).then((copied) => {
      if (!copied || !deletedCopyBtn) {
        return;
      }
      if (deletedCopyFeedbackTimer !== null) {
        window.clearTimeout(deletedCopyFeedbackTimer);
      }
      setDeletedBtnLabel(deletedCopyBtn, "Copied!");
      deletedCopyBtn.classList.add("is-copied");
      deletedCopyFeedbackTimer = window.setTimeout(() => {
        deletedCopyFeedbackTimer = null;
        setDeletedBtnLabel(deletedCopyBtn, "Copy Markdown");
        deletedCopyBtn.classList.remove("is-copied");
      }, 1800);
    });
  });

  const deletedExportBtn = document.getElementById(
    "prism-deleted-export-btn",
  ) as HTMLButtonElement | null;
  deletedExportBtn?.addEventListener("click", () => {
    const markdown = adapter.getMarkdown();
    const title = deriveNoteTitleFromMarkdown(
      markdown,
      currentFallbackNoteTitle,
    );
    postToHost({
      channel: IPC_CHANNEL,
      instanceId,
      type: "EXPORT_NOTE_MARKDOWN",
      payload: {
        noteId: currentNoteId ?? 0,
        title,
        markdown,
      },
    });
  });

  const deletedCloseBtn = document.getElementById(
    "prism-deleted-close-btn",
  ) as HTMLButtonElement | null;
  deletedCloseBtn?.addEventListener("click", () => {
    postToHost({
      channel: IPC_CHANNEL,
      instanceId,
      type: "CLOSE_STANDALONE_WINDOW",
      payload: {
        noteId: currentNoteId ?? 0,
      },
    });
  });

  const nativeBtn = document.getElementById("prism-native-btn");
  nativeBtn?.addEventListener("click", () => {
    requestSwitchToNativeEditor();
  });

  const legacyNativeBtn = document.getElementById("prism-legacy-native-btn");
  legacyNativeBtn?.addEventListener("click", () => {
    requestSwitchToNativeEditor();
  });

  const legacyDismissBtn = document.getElementById("prism-legacy-dismiss-btn");
  legacyDismissBtn?.addEventListener("click", () => {
    setLegacyBannerVisible(false);
  });
}

async function triggerNoteExport(
  format: NoteExportFormat,
  options: MarkdownExportOptions,
): Promise<void> {
  const markdown = adapter.getMarkdown();
  const title =
    currentNoteTitle ||
    deriveNoteTitleFromMarkdown(markdown, currentFallbackNoteTitle);
  exportReqSeq += 1;
  const requestId = `exp-${exportReqSeq}`;
  exportMenu?.setBusy(format);

  try {
    let renderedHtml: string | undefined;
    let hasMath: boolean | undefined;

    if (format === "html" || format === "pdf") {
      const rendered = await renderMarkdownForExport(markdown, {
        preserveHighlightColor: currentPreserveHighlightColor,
        keepZoteroDeepLinks: options.keepZoteroDeepLinks,
        forPdf: format === "pdf",
        theme: "light",
        resolveNoteImage: requestNoteImageFromHost,
      });
      renderedHtml = rendered.renderedHtml;
      hasMath = rendered.hasMath;
    }

    postToHost({
      channel: IPC_CHANNEL,
      instanceId,
      type: "EXPORT_NOTE",
      payload: {
        requestId,
        noteId: currentNoteId ?? 0,
        title,
        format,
        markdown,
        renderedHtml,
        hasMath,
        includeYamlFrontmatter: options.includeYamlFrontmatter,
        keepZoteroDeepLinks: options.keepZoteroDeepLinks,
      },
    });
  } catch {
    exportMenu?.setBusy(null);
    adapter.showToast(
      t(
        "mdnote-export-prepare-error",
        undefined,
        "Could not prepare note for export. Please try again.",
      ),
      "error",
      4000,
    );
  }
}

function postStandaloneLayoutUpdate(layout: {
  width: number;
  collapsed: boolean;
}): void {
  if (currentWindowMode !== "standalone") {
    return;
  }
  if (
    lastPersistedStandaloneLayout &&
    lastPersistedStandaloneLayout.width === layout.width &&
    lastPersistedStandaloneLayout.collapsed === layout.collapsed
  ) {
    return;
  }
  lastPersistedStandaloneLayout = {
    width: layout.width,
    collapsed: layout.collapsed,
  };
  postToHost({
    channel: IPC_CHANNEL,
    instanceId,
    type: "STANDALONE_LAYOUT_UPDATE",
    payload: {
      sidebarWidth: layout.width,
      sidebarCollapsed: layout.collapsed,
    },
  });
}

function flushStandaloneLayoutPersist(): void {
  if (layoutPersistTimer !== null) {
    window.clearTimeout(layoutPersistTimer);
    layoutPersistTimer = null;
  }
  if (pendingStandaloneLayout) {
    const layout = pendingStandaloneLayout;
    pendingStandaloneLayout = null;
    postStandaloneLayoutUpdate(layout);
  }
}

function scheduleStandaloneLayoutPersist(
  state: { width: number; collapsed: boolean },
  immediate = false,
): void {
  if (currentWindowMode !== "standalone") {
    return;
  }
  pendingStandaloneLayout = {
    width: state.width,
    collapsed: state.collapsed,
  };
  if (immediate) {
    flushStandaloneLayoutPersist();
    return;
  }
  if (layoutPersistTimer !== null) {
    window.clearTimeout(layoutPersistTimer);
  }
  layoutPersistTimer = window.setTimeout(() => {
    layoutPersistTimer = null;
    flushStandaloneLayoutPersist();
  }, LAYOUT_PERSIST_DEBOUNCE_MS);
}

function handleHostMessage(message: HostToIframeMessage): void {
  switch (message.type) {
    case "NOTE_LOAD": {
      if (isDirty) {
        flushSave();
      }
      templateQuickPicker?.close("api");
      saveTemplateModal?.close("api");
      formatToolbar?.closePopover();
      exportMenu?.close();
      exportMenu?.setBusy(null);
      floatingToc?.close();
      if (message.payload.i18n) {
        setI18nBundle(message.payload.locale ?? "en-US", message.payload.i18n);
        applyI18nToDom(document);
      }
      pendingSaveTemplateReqId = null;
      activeSlashRange = null;
      // Cancel any in-flight image uploads or PDF annotation resolutions from the previous note
      // so they can never mutate or insert into the newly loaded note.
      for (const [reqId, pending] of Array.from(
        pendingImageUploads.entries(),
      )) {
        pendingImageUploads.delete(reqId);
        window.clearTimeout(pending.timerId);
        pending.resolve(null);
      }
      for (const [reqId, pending] of Array.from(
        pendingPdfAnnotations.entries(),
      )) {
        pendingPdfAnnotations.delete(reqId);
        window.clearTimeout(pending.timerId);
        pending.resolve(null);
      }
      const noteChanged = currentNoteId !== message.payload.noteId;
      currentNoteId = message.payload.noteId;
      currentReadOnly = message.payload.readOnly;
      currentNoteDeleted = false;
      currentFallbackNoteTitle = message.payload.noteTitle ?? "";
      currentParentItemTitle = message.payload.parentTitle ?? "";
      lastPostedWindowTitle = "";
      if (noteChanged) {
        standaloneOutline?.resetForNewNote();
      }
      if (message.payload.windowMode) {
        applyWindowMode(message.payload.windowMode);
      } else {
        applyWindowMode(currentWindowMode);
      }
      if (currentWindowMode === "standalone" && standaloneOutline) {
        if (
          message.payload.sidebarWidth !== undefined ||
          message.payload.sidebarCollapsed !== undefined
        ) {
          if (layoutPersistTimer !== null) {
            window.clearTimeout(layoutPersistTimer);
            layoutPersistTimer = null;
          }
          pendingStandaloneLayout = null;
          standaloneOutline.applyPersistedLayout({
            width: message.payload.sidebarWidth,
            collapsed: message.payload.sidebarCollapsed,
          });
          lastPersistedStandaloneLayout = standaloneOutline.getLayoutState();
        } else if (lastPersistedStandaloneLayout === null) {
          lastPersistedStandaloneLayout = standaloneOutline.getLayoutState();
        }
      }
      setDeletedBannerVisible(false);
      updateTemplatesButtonState();
      formatToolbar?.setReadOnly(currentReadOnly);
      const portalSupported = Boolean(message.payload.embedPortalSupported);
      setEmbedPortalMode(portalSupported);
      embedPortalBridge?.setEnabled(portalSupported);
      embedPortalBridge?.resetForNewNote();
      applyAppearance(
        message.payload.theme,
        message.payload.settings,
        message.payload.surfaceColors,
      );
      currentPreserveHighlightColor =
        message.payload.settings?.preserveHighlightColor !== false;
      exportMenu?.setOptions({
        includeYamlFrontmatter:
          message.payload.settings?.exportIncludeYamlFrontmatter ?? true,
        keepZoteroDeepLinks:
          message.payload.settings?.exportKeepZoteroLinks ?? true,
      });
      adapter.setAnnotationSettings({
        annotationTemplate: message.payload.settings?.annotationTemplate,
        preserveHighlightColor:
          message.payload.settings?.preserveHighlightColor,
      });
      if (!userChangedViewMode && message.payload.settings?.defaultViewMode) {
        adapter.setViewMode(message.payload.settings.defaultViewMode);
        syncModeSwitcherUi(message.payload.settings.defaultViewMode);
      }
      if (!userToggledFocusMode) {
        adapter.setFocusMode(
          Boolean(message.payload.settings?.focusModeDefault),
        );
      }
      if (!userToggledTypewriterMode) {
        adapter.setTypewriterMode(
          Boolean(message.payload.settings?.typewriterModeDefault),
        );
      }
      adapter.setReadOnly(currentReadOnly);
      if (diffRefreshTimer !== null) {
        window.clearTimeout(diffRefreshTimer);
        diffRefreshTimer = null;
      }
      conflictUi?.clear();
      isUntouchedLegacyNote = false;
      setLegacyBannerVisible(false);

      const decoded = decodeNoteHtml(message.payload.html);
      lastPostedWindowTitle = "";
      adapter.resetDocument(decoded.markdown);
      syncNoteTitleInputUi(decoded.title ?? "", decoded.markdown);
      updateStats(decoded.markdown);
      updateStandaloneBreadcrumbAndTitle(decoded.markdown, true);
      const loadedHeadings = adapter.getHeadings();
      if (currentWindowMode === "standalone") {
        standaloneOutline?.setHeadings(loadedHeadings);
        standaloneOutline?.setActiveHeading(loadedHeadings[0]?.id ?? null);
      } else {
        floatingToc?.setHeadings(loadedHeadings);
        floatingToc?.setActiveHeading(loadedHeadings[0]?.id ?? null);
      }
      embedPortalBridge?.scheduleSync();
      isDirty = false;

      let conflictPrevious: string | null = null;
      if (
        decoded.status === "conflict" &&
        decoded.previousRawMarkdown !== undefined
      ) {
        conflictPrevious = decoded.previousRawMarkdown;
      } else if (
        decoded.status === "legacy" &&
        currentNoteId > 0 &&
        sessionKnownMarkdownByNoteId.has(currentNoteId)
      ) {
        const knownPrev = sessionKnownMarkdownByNoteId.get(currentNoteId) ?? "";
        if (knownPrev.trim() !== decoded.markdown.trim()) {
          conflictPrevious = knownPrev;
        }
      }

      if (conflictPrevious !== null) {
        conflictUi?.showConflict(conflictPrevious, currentReadOnly);
        // Leave lastSavedHash empty so the next edit or Restore writes fresh dual HTML,
        // while keeping isDirty = false so merely viewing never mutates Zotero's DB.
        lastSavedHash = "";
        setStatus(
          currentReadOnly ? "readonly" : "saved",
          currentReadOnly ? "Read-only" : "Synced",
        );
      } else if (
        decoded.status === "legacy" &&
        decoded.markdown.trim().length > 0
      ) {
        // REQ-06 AC2: Convert legacy Zotero HTML in memory only — keep DB untouched until first edit
        isUntouchedLegacyNote = true;
        lastSavedHash = computeNoteFingerprint(decoded.markdown, decoded.title);
        setLegacyBannerVisible(!currentReadOnly);
        setStatus(
          currentReadOnly ? "readonly" : "legacy",
          currentReadOnly ? "Read-only" : "Legacy HTML",
          currentReadOnly
            ? "Read-only legacy Zotero HTML note"
            : "Converted from Zotero HTML in memory — original note stays untouched until you edit",
        );
      } else {
        if (decoded.isMarkdownNote && currentNoteId > 0) {
          sessionKnownMarkdownByNoteId.set(currentNoteId, decoded.markdown);
        }
        lastSavedHash = computeNoteFingerprint(decoded.markdown, decoded.title);
        setStatus(
          currentReadOnly ? "readonly" : "saved",
          currentReadOnly ? "Read-only" : "Saved",
        );
      }
      break;
    }
    case "THEME_UPDATE": {
      adapter.setTheme(message.payload.theme);
      applySurfaceColors(message.payload.surfaceColors);
      if (message.payload.i18n) {
        setI18nBundle(message.payload.locale ?? "en-US", message.payload.i18n);
        applyI18nToDom(document);
        updateStats(adapter.getMarkdown());
        if (currentNoteDeleted) {
          setDeletedBannerVisible(true, currentNoteDeletedReason);
        } else if (isDirty) {
          setStatus("unsaved", "Unsaved");
        } else if (currentReadOnly) {
          setStatus("readonly", "Read-only");
        } else if (isUntouchedLegacyNote) {
          setStatus("legacy", "Legacy HTML");
        } else {
          setStatus("saved", "Saved");
        }
      }
      break;
    }
    case "SETTINGS_UPDATE": {
      const nextSettings = message.payload.settings;
      if (nextSettings) {
        if (!userChangedViewMode && nextSettings.defaultViewMode) {
          adapter.setViewMode(nextSettings.defaultViewMode);
          syncModeSwitcherUi(nextSettings.defaultViewMode);
        }
        currentPreserveHighlightColor =
          nextSettings.preserveHighlightColor !== false;
        exportMenu?.setOptions({
          includeYamlFrontmatter:
            nextSettings.exportIncludeYamlFrontmatter ?? true,
          keepZoteroDeepLinks: nextSettings.exportKeepZoteroLinks ?? true,
        });
        applyTypographySettings(nextSettings);
        adapter.setAnnotationSettings({
          annotationTemplate: nextSettings.annotationTemplate,
          preserveHighlightColor: nextSettings.preserveHighlightColor,
        });
        if (!userToggledFocusMode) {
          adapter.setFocusMode(Boolean(nextSettings.focusModeDefault));
        }
        if (!userToggledTypewriterMode) {
          adapter.setTypewriterMode(
            Boolean(nextSettings.typewriterModeDefault),
          );
        }
        embedPortalBridge?.scheduleSync();
      }
      break;
    }
    case "NOTE_DELETED": {
      if (currentNoteId !== message.payload.noteId) {
        break;
      }
      if (saveTimer !== null) {
        window.clearTimeout(saveTimer);
        saveTimer = null;
      }
      if (draftTimer !== null) {
        window.clearTimeout(draftTimer);
        draftTimer = null;
      }
      isDirty = false;
      currentNoteDeleted = true;
      currentNoteDeletedReason = message.payload.reason ?? "trashed";
      currentReadOnly = true;
      templateQuickPicker?.close("api");
      formatToolbar?.closePopover();
      exportMenu?.close();
      adapter.setReadOnly(true);
      syncNoteTitleInputUi(currentNoteTitle, adapter.getMarkdown());
      updateTemplatesButtonState();
      formatToolbar?.setReadOnly(true);
      setDeletedBannerVisible(true, message.payload.reason);
      const isPermDeleted = message.payload.reason === "deleted";
      setStatus(
        "error",
        isPermDeleted ? "Deleted" : "In Trash",
        isPermDeleted
          ? "This note was permanently deleted in Zotero"
          : "This note was moved to Trash in Zotero",
      );
      break;
    }
    case "NOTE_RESTORED": {
      if (currentNoteId !== message.payload.noteId) {
        break;
      }
      const prevLocalMarkdown = adapter.getMarkdown();
      currentNoteDeleted = false;
      currentReadOnly = message.payload.readOnly;
      adapter.setReadOnly(currentReadOnly);
      updateTemplatesButtonState();
      formatToolbar?.setReadOnly(currentReadOnly);
      setDeletedBannerVisible(false);
      const decoded = decodeNoteHtml(message.payload.html);
      adapter.setMarkdown(decoded.markdown, true, { addToHistory: false });
      syncNoteTitleInputUi(decoded.title ?? "", decoded.markdown);
      updateStats(decoded.markdown);
      updateStandaloneBreadcrumbAndTitle(decoded.markdown, false);
      const restoredHeadings = adapter.getHeadings();
      if (currentWindowMode === "standalone") {
        standaloneOutline?.setHeadings(restoredHeadings);
      } else {
        floatingToc?.setHeadings(restoredHeadings);
      }
      embedPortalBridge?.scheduleSync();
      isDirty = false;
      if (
        prevLocalMarkdown.trim().length > 0 &&
        prevLocalMarkdown !== decoded.markdown
      ) {
        conflictUi?.showConflict(prevLocalMarkdown, currentReadOnly);
        lastSavedHash = "";
      } else {
        lastSavedHash = computeNoteFingerprint(decoded.markdown, decoded.title);
        if (decoded.isMarkdownNote && currentNoteId > 0) {
          sessionKnownMarkdownByNoteId.set(currentNoteId, decoded.markdown);
        }
      }
      setStatus(
        currentReadOnly ? "readonly" : "saved",
        currentReadOnly ? "Read-only" : "Restored",
      );
      break;
    }
    case "EXPORT_NOTE_MARKDOWN_RESULT": {
      const exportBtn = document.getElementById("prism-deleted-export-btn");
      if (!exportBtn) {
        break;
      }
      if (deletedExportFeedbackTimer !== null) {
        window.clearTimeout(deletedExportFeedbackTimer);
        deletedExportFeedbackTimer = null;
      }
      if (message.payload.status === "saved") {
        setDeletedBtnLabel(exportBtn, "Exported!");
        exportBtn.classList.remove("is-error");
        exportBtn.classList.add("is-exported");
        deletedExportFeedbackTimer = window.setTimeout(() => {
          deletedExportFeedbackTimer = null;
          setDeletedBtnLabel(exportBtn, "Export .md…");
          exportBtn.classList.remove("is-exported");
        }, 2200);
      } else if (message.payload.status === "error") {
        setDeletedBtnLabel(exportBtn, "Export failed");
        exportBtn.classList.remove("is-exported");
        exportBtn.classList.add("is-error");
        deletedExportFeedbackTimer = window.setTimeout(() => {
          deletedExportFeedbackTimer = null;
          setDeletedBtnLabel(exportBtn, "Export .md…");
          exportBtn.classList.remove("is-error");
        }, 2400);
      } else {
        setDeletedBtnLabel(exportBtn, "Export .md…");
        exportBtn.classList.remove("is-exported", "is-error");
      }
      break;
    }
    case "EXPORT_NOTE_RESULT": {
      exportMenu?.setBusy(null);
      if (message.payload.status === "saved") {
        const label =
          message.payload.format === "markdown"
            ? t("mdnote-export-md-label", undefined, "Markdown")
            : message.payload.format === "html"
              ? t("mdnote-export-html-label", undefined, "HTML")
              : t("mdnote-export-pdf-label", undefined, "PDF");
        const fileName = message.payload.fileName ?? "";
        const assetCount =
          message.payload.format === "markdown" &&
          typeof message.payload.assetCount === "number"
            ? message.payload.assetCount
            : 0;
        const toastMsg =
          assetCount > 0
            ? t(
                "mdnote-export-saved-toast-assets",
                { format: label, fileName, count: assetCount },
                `Exported ${label}: ${fileName} (${assetCount} in assets/)`,
              )
            : t(
                "mdnote-export-saved-toast",
                { format: label, fileName },
                `Exported ${label}: ${fileName}`,
              );
        adapter.showToast(toastMsg, "info", 3800);
      } else if (message.payload.status === "error") {
        adapter.showToast(
          message.payload.message ||
            t(
              "mdnote-export-failed-generic",
              undefined,
              "Failed to export note.",
            ),
          "error",
          4500,
        );
      }
      break;
    }
    case "RENDER_EXPORT_REQUEST": {
      const {
        requestId,
        rawHtml,
        preserveHighlightColor,
        keepZoteroDeepLinks,
        forPdf,
        theme,
      } = message.payload;
      void decodeAndRenderRawNoteForExport(rawHtml, {
        preserveHighlightColor,
        keepZoteroDeepLinks,
        forPdf,
        theme,
      })
        .then((res) => {
          postToHost({
            channel: IPC_CHANNEL,
            instanceId,
            type: "RENDER_EXPORT_RESPONSE",
            payload: {
              requestId,
              markdown: res.markdown,
              title: res.title,
              renderedHtml: res.renderedHtml,
              hasMath: res.hasMath,
            },
          });
        })
        .catch(() => {
          postToHost({
            channel: IPC_CHANNEL,
            instanceId,
            type: "RENDER_EXPORT_RESPONSE",
            payload: {
              requestId,
              markdown: "",
              renderedHtml: "",
              hasMath: false,
            },
          });
        });
      break;
    }
    case "EDITOR_FOCUS": {
      adapter.focus();
      break;
    }
    case "NOTE_EXTERNAL_UPDATE": {
      if (currentNoteId !== message.payload.noteId || currentNoteDeleted) {
        break;
      }
      // REQ-17 AC1 defense-in-depth: ignore any echo originating from this window
      if (
        message.payload.originInstanceId &&
        message.payload.originInstanceId === instanceId
      ) {
        break;
      }
      const decoded = decodeNoteHtml(message.payload.html);
      const incomingFingerprint = computeNoteFingerprint(
        decoded.markdown,
        decoded.title,
      );
      if (
        !isDirty &&
        decoded.status !== "conflict" &&
        (message.payload.revisionHash === lastSavedHash ||
          incomingFingerprint === lastSavedHash)
      ) {
        if (message.payload.kind === "saved" && !currentReadOnly) {
          setStatus("saved", "Synced");
        }
        break;
      }
      if (saveTimer !== null) {
        window.clearTimeout(saveTimer);
        saveTimer = null;
      }
      if (draftTimer !== null) {
        window.clearTimeout(draftTimer);
        draftTimer = null;
      }
      const localUnsaved =
        isDirty && adapter.getMarkdown() !== decoded.markdown
          ? adapter.getMarkdown()
          : null;
      adapter.setMarkdown(decoded.markdown, true, { addToHistory: false });
      syncNoteTitleInputUi(decoded.title ?? "", decoded.markdown);
      updateStats(decoded.markdown);
      updateStandaloneBreadcrumbAndTitle(decoded.markdown, false);
      const syncedHeadings = adapter.getHeadings();
      if (currentWindowMode === "standalone") {
        standaloneOutline?.setHeadings(syncedHeadings);
      } else {
        floatingToc?.setHeadings(syncedHeadings);
      }
      embedPortalBridge?.scheduleSync();
      const conflictPrevious =
        localUnsaved ??
        (decoded.status === "conflict" &&
        decoded.previousRawMarkdown !== undefined
          ? decoded.previousRawMarkdown
          : null);
      if (conflictPrevious !== null) {
        isUntouchedLegacyNote = false;
        setLegacyBannerVisible(false);
        conflictUi?.showConflict(conflictPrevious, currentReadOnly);
        lastSavedHash = "";
      } else if (
        decoded.status === "legacy" &&
        decoded.markdown.trim().length > 0
      ) {
        conflictUi?.clear();
        isUntouchedLegacyNote = true;
        lastSavedHash = incomingFingerprint;
        setLegacyBannerVisible(!currentReadOnly);
      } else {
        conflictUi?.clear();
        isUntouchedLegacyNote = false;
        setLegacyBannerVisible(false);
        lastSavedHash = incomingFingerprint;
        if (decoded.isMarkdownNote && currentNoteId > 0) {
          sessionKnownMarkdownByNoteId.set(currentNoteId, decoded.markdown);
        }
      }
      isDirty = false;
      if (isUntouchedLegacyNote && !currentReadOnly) {
        setStatus("legacy", "Legacy HTML");
      } else if (currentReadOnly) {
        setStatus("readonly", "Read-only");
      } else if (message.payload.kind === "draft") {
        setStatus(
          "syncing",
          "Live Sync",
          "Receiving live edits from another open window",
        );
      } else {
        setStatus("saved", "Synced");
      }
      break;
    }
    case "TEMPLATE_INSERT": {
      adapter.insertAtCursor(
        message.payload.renderedMarkdown,
        message.payload.cursorOffset,
        {
          ensureBlockBoundary: Boolean(message.payload.ensureBlockBoundary),
          preserveExistingContent: true,
        },
      );
      adapter.focus();
      break;
    }
    case "NOTE_FLUSH": {
      const flushed = flushSave();
      if (!flushed) {
        postToHost({
          channel: IPC_CHANNEL,
          instanceId,
          type: "NOTE_FLUSH_ACK",
          payload: {
            noteId: currentNoteId ?? 0,
            flushed: false,
          },
        });
      }
      break;
    }
    case "NOTE_SAVE_ACK": {
      if (message.payload.noteId === currentNoteId) {
        if (message.payload.ok) {
          if (typeof message.payload.savedNoteId === "number") {
            currentNoteId = message.payload.savedNoteId;
            if (currentNoteId > 0) {
              sessionKnownMarkdownByNoteId.set(
                currentNoteId,
                adapter.getMarkdown(),
              );
            }
          }
          if (!isDirty) {
            setStatus("saved", "Saved");
          }
        } else {
          isDirty = true;
          lastSavedHash = "";
          setStatus("error", "Save failed");
        }
      }
      break;
    }
    case "EMBED_STATUS": {
      embedPortalBridge?.applyStatusUpdate(message.payload);
      break;
    }
    case "LINK_PREVIEW_RESPONSE": {
      const pending = pendingLinkPreviews.get(message.payload.requestId);
      if (pending) {
        pendingLinkPreviews.delete(message.payload.requestId);
        window.clearTimeout(pending.timerId);
        pending.resolve(message.payload.preview);
      }
      break;
    }
    case "NOTE_IMAGE_RESOLVED": {
      const pending = pendingNoteImages.get(message.payload.requestId);
      if (pending) {
        pendingNoteImages.delete(message.payload.requestId);
        window.clearTimeout(pending.timerId);
        if (message.payload.dataUrl) {
          if (noteImageCache.size >= 100) {
            const oldestKey = noteImageCache.keys().next().value;
            if (oldestKey !== undefined) {
              noteImageCache.delete(oldestKey);
            }
          }
          noteImageCache.set(pending.cacheKey, message.payload.dataUrl);
        }
        pending.resolve(message.payload.dataUrl);
      }
      break;
    }
    case "STORE_IMAGE_RESPONSE": {
      const pending = pendingImageUploads.get(message.payload.requestId);
      if (pending) {
        pendingImageUploads.delete(message.payload.requestId);
        window.clearTimeout(pending.timerId);
        if (
          message.payload.ok &&
          message.payload.imageSrc &&
          (currentNoteId ?? 0) === pending.originNoteId
        ) {
          if (
            typeof message.payload.savedNoteId === "number" &&
            message.payload.savedNoteId > 0
          ) {
            currentNoteId = message.payload.savedNoteId;
          }
          const key =
            message.payload.attachmentKey ||
            extractZoteroNoteImageKey(message.payload.imageSrc) ||
            undefined;
          if (key) {
            cacheNoteImageDataUrl(currentNoteId ?? 0, key, pending.dataUrl);
          }
          pending.resolve({
            imageSrc: message.payload.imageSrc,
            attachmentKey: key,
          });
        } else {
          pending.resolve(null);
        }
      }
      break;
    }
    case "PDF_ANNOTATIONS_RESOLVED": {
      const pending = pendingPdfAnnotations.get(message.payload.requestId);
      if (pending) {
        pendingPdfAnnotations.delete(message.payload.requestId);
        window.clearTimeout(pending.timerId);
        if ((currentNoteId ?? 0) !== pending.originNoteId) {
          pending.resolve(null);
          break;
        }
        if (
          typeof message.payload.savedNoteId === "number" &&
          message.payload.savedNoteId > 0
        ) {
          currentNoteId = message.payload.savedNoteId;
        }
        // Pre-warm note image cache for imported area snapshots so Live Preview paints immediately
        message.payload.annotations.forEach((resolvedAnn, index) => {
          const origDataUrl = pending.rawAnnotations[index]?.imageDataUrl;
          if (resolvedAnn.imageSrc && origDataUrl) {
            const key = extractZoteroNoteImageKey(resolvedAnn.imageSrc);
            if (key) {
              cacheNoteImageDataUrl(currentNoteId ?? 0, key, origDataUrl);
            }
          }
        });
        pending.resolve(message.payload.annotations);
      }
      break;
    }
    case "HOST_TOAST": {
      adapter.showToast(
        message.payload.message,
        message.payload.tone ?? "info",
        message.payload.durationMs ?? 3800,
      );
      break;
    }
    case "TEMPLATE_LIST_RESPONSE": {
      cachedTemplates = message.payload.templates.slice();
      if (message.payload.defaultNewNoteTemplateId) {
        cachedDefaultTemplateId = message.payload.defaultNewNoteTemplateId;
      }
      templateQuickPicker?.updateTemplates(
        cachedTemplates,
        cachedDefaultTemplateId,
      );
      if (saveTemplateModal?.isOpen()) {
        saveTemplateModal.updateCategories(
          cachedTemplates.map((t) => t.category),
        );
      }
      break;
    }
    case "OPEN_SAVE_AS_TEMPLATE": {
      openSaveNoteAsTemplateModal(
        message.payload.fallbackTitle,
        message.payload.categories,
      );
      break;
    }
    case "SAVE_NOTE_AS_TEMPLATE_RESPONSE": {
      if (
        pendingSaveTemplateReqId !== null &&
        message.payload.requestId !== pendingSaveTemplateReqId
      ) {
        break;
      }
      pendingSaveTemplateReqId = null;
      if (message.payload.ok && message.payload.template) {
        const saved = message.payload.template;
        cachedTemplates = [...cachedTemplates, saved];
        saveTemplateModal?.close("saved");
        showSavedTemplateToast(saved);
      } else {
        saveTemplateModal?.setSubmitting(false);
        saveTemplateModal?.setError(
          message.payload.error ||
            t(
              "mdnote-toast-template-save-failed",
              undefined,
              "Failed to save template.",
            ),
        );
      }
      break;
    }
  }
}

async function bootstrapEditorIframe(): Promise<void> {
  // Lightweight headless worker path for Library Context Menu exports (NFR-03 & NFR-06)
  if (isExportWorkerMode) {
    editorMounted = true;
    for (const pending of queuedHostMessages) {
      handleHostMessage(pending);
    }
    queuedHostMessages.length = 0;
    postToHost({
      channel: IPC_CHANNEL,
      instanceId,
      type: "EDITOR_READY",
      payload: {},
    });
    return;
  }

  const mountEl = document.getElementById("prism-editor-mount");
  if (!mountEl) {
    return;
  }

  const initialTheme: EditorTheme = window.matchMedia(
    "(prefers-color-scheme: dark)",
  ).matches
    ? "dark"
    : "light";

  await adapter.mount(mountEl, {
    mode: "live",
    theme: initialTheme,
  });

  adapter.setLinkPreviewFetcher(requestLinkPreviewFromHost);
  adapter.setNoteImageResolver(requestNoteImageFromHost);
  adapter.setImageUploader(uploadImageToHost);
  adapter.setPdfAnnotationResolver(resolvePdfAnnotationsWithHost);
  wireNoteTitleControls();

  // Suspend remote <browser> embed portals while the full-pane image lightbox
  // or floating Template Quick Picker is open
  adapter.onLightboxChange((open) => {
    isLightboxOpen = open;
    syncEmbedPortalSuspension();
  });

  adapter.onOverlayOpenChange(() => {
    formatToolbar?.setFindOpen(adapter.isFindReplaceOpen());
    syncEmbedPortalSuspension();
  });

  templateQuickPicker = new TemplateQuickPickerController(document, {
    onSelectTemplate: (template) => {
      const slashRange = activeSlashRange;
      activeSlashRange = null;
      if (currentReadOnly) {
        return;
      }
      if (slashRange) {
        adapter.deleteRange(slashRange.from, slashRange.to);
      }
      postToHost({
        channel: IPC_CHANNEL,
        instanceId,
        type: "INSERT_TEMPLATE_BY_ID",
        payload: {
          templateId: template.id,
          ensureBlockBoundary: true,
        },
      });
    },
    onOpenGallery: () => {
      const slashRange = activeSlashRange;
      activeSlashRange = null;
      if (currentReadOnly) {
        return;
      }
      if (slashRange) {
        adapter.deleteRange(slashRange.from, slashRange.to);
      }
      postToHost({
        channel: IPC_CHANNEL,
        instanceId,
        type: "OPEN_TEMPLATE_GALLERY",
        payload: {},
      });
    },
    onClose: (reason) => {
      setTemplatesButtonExpanded(false);
      syncEmbedPortalSuspension();
      if (reason !== "select" && reason !== "gallery") {
        activeSlashRange = null;
      }
      if (reason === "escape") {
        adapter.focus();
      }
    },
  });

  adapter.onTemplateSlashTrigger((ev) => {
    if (currentReadOnly) {
      return;
    }
    formatToolbar?.closePopover();
    activeSlashRange = { from: ev.from, to: ev.to };
    templateQuickPicker?.open({
      anchorRect: ev.anchorRect,
      templates: cachedTemplates,
      defaultTemplateId: cachedDefaultTemplateId,
      initialQuery: ev.query,
      triggerSource: "slash",
    });
    setTemplatesButtonExpanded(false);
    syncEmbedPortalSuspension();
    requestTemplateListFromHost();
  });

  saveTemplateModal = new SaveTemplateModalController(document, {
    renderPreviewHtml: renderMarkdownToSafeHtml,
    onSubmit: (submission) => {
      saveTemplateReqSeq += 1;
      const requestId = `save-tpl-${saveTemplateReqSeq}`;
      pendingSaveTemplateReqId = requestId;
      postToHost({
        channel: IPC_CHANNEL,
        instanceId,
        type: "SAVE_NOTE_AS_TEMPLATE",
        payload: {
          requestId,
          name: submission.name,
          category: submission.category,
          description: submission.description,
          content: submission.content,
        },
      });
    },
    onClose: (reason) => {
      pendingSaveTemplateReqId = null;
      setSaveTemplateButtonExpanded(false);
      syncEmbedPortalSuspension();
      if (reason === "escape" || reason === "cancel" || reason === "saved") {
        adapter.focus();
      }
    },
  });

  const formatBarEl = document.getElementById("prism-format-bar");
  const formatToggleBtn = document.getElementById(
    "prism-format-toggle-btn",
  ) as HTMLButtonElement | null;
  if (formatBarEl) {
    formatToolbar = new FormatToolbarController(
      document,
      formatBarEl,
      {
        onAction: (action) => {
          adapter.executeFormatAction(action);
        },
        onInsertTable: (rows, cols) => {
          adapter.insertMarkdownTable(rows, cols);
        },
        onOpenTemplatePicker: () => {
          if (currentReadOnly) {
            return;
          }
          const tplBtn = document.getElementById(
            "prism-templates-btn",
          ) as HTMLButtonElement | null;
          activeSlashRange = null;
          const rect = tplBtn
            ? tplBtn.getBoundingClientRect()
            : { left: 24, right: 260, top: 36, bottom: 64 };
          templateQuickPicker?.open({
            anchorRect: {
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
            },
            templates: cachedTemplates,
            defaultTemplateId: cachedDefaultTemplateId,
            triggerSource: "toolbar",
          });
          setTemplatesButtonExpanded(true);
          syncEmbedPortalSuspension();
          requestTemplateListFromHost();
        },
        onOpenFindReplace: (withReplace) => {
          if (!withReplace && adapter.isFindReplaceOpen()) {
            adapter.closeFindReplace(true);
          } else {
            adapter.openFindReplace(withReplace);
          }
        },
        onPopoverOpenChange: () => {
          syncEmbedPortalSuspension();
        },
      },
      formatToggleBtn,
    );
    formatToolbar.setReadOnly(currentReadOnly);
    adapter.onFormatStateChange((state) => {
      formatToolbar?.updateFormatState(state);
    });
  }

  // Prevent Gecko from navigating the editor iframe away if a file or PDF annotation is dropped outside the canvas
  const isNavigableExternalDrop = (event: DragEvent): boolean => {
    const types = Array.from(event.dataTransfer?.types ?? []);
    const dragMeta = (
      window as unknown as {
        __prismDragMeta?: { hasAnnotationPayload?: boolean } | null;
      }
    ).__prismDragMeta;
    return (
      types.includes("Files") ||
      types.includes("zotero/annotation") ||
      types.includes("text/x-zotero-annotations") ||
      Boolean(dragMeta?.hasAnnotationPayload)
    );
  };
  document.addEventListener("dragover", (event: DragEvent) => {
    if (isNavigableExternalDrop(event)) {
      event.preventDefault();
    }
  });
  document.addEventListener("drop", (event: DragEvent) => {
    if (isNavigableExternalDrop(event)) {
      event.preventDefault();
    }
  });

  embedPortalBridge = new EmbedPortalBridge(document, window, (embeds) => {
    postToHost({
      channel: IPC_CHANNEL,
      instanceId,
      type: "EMBED_SYNC",
      payload: { embeds },
    });
  });

  conflictUi = new ConflictUiController(document, {
    getCurrentMarkdown: () => adapter.getMarkdown(),
    onRestorePrevious: (previousMarkdown) => {
      if (currentReadOnly) {
        return;
      }
      adapter.setMarkdown(previousMarkdown, false);
      updateStats(previousMarkdown);
      isDirty = true;
      lastSavedHash = "";
      flushSave();
    },
    onAcceptSynced: () => {
      if (currentReadOnly) {
        return;
      }
      isDirty = true;
      lastSavedHash = "";
      flushSave();
    },
  });

  const appEl = document.getElementById("prism-notes-app");
  const outlineSidebarEl = document.getElementById("prism-outline-sidebar");
  const outlineResizerEl = document.getElementById("prism-outline-resizer");
  const sidebarToggleBtns = [
    document.getElementById("prism-sidebar-toggle-btn"),
    document.getElementById("prism-statusbar-sidebar-btn"),
  ].filter((el): el is HTMLButtonElement => el !== null);
  if (appEl && outlineSidebarEl && outlineResizerEl) {
    standaloneOutline = new StandaloneOutlineController({
      appEl,
      sidebarEl: outlineSidebarEl,
      resizerEl: outlineResizerEl,
      toggleButtons: sidebarToggleBtns,
      initialWidth: initialSidebarWidthParam,
      initialCollapsed: initialSidebarCollapsedParam,
      onSelectHeading: (headingId) => {
        adapter.scrollToHeading(headingId);
      },
      onRequestEditorFocus: () => {
        adapter.focus();
      },
      onLayoutChange: (state) => {
        embedPortalBridge?.scheduleSync();
        const immediate =
          Boolean(state.committed) ||
          (lastPersistedStandaloneLayout !== null &&
            lastPersistedStandaloneLayout.collapsed !== state.collapsed);
        scheduleStandaloneLayoutPersist(state, immediate);
      },
    });
    if (currentWindowMode === "standalone") {
      lastPersistedStandaloneLayout = standaloneOutline.getLayoutState();
    }
  }

  const floatingTocEl = document.getElementById("prism-floating-toc");
  if (floatingTocEl) {
    floatingToc = new FloatingTocController({
      rootEl: floatingTocEl,
      onSelectHeading: (headingId) => {
        adapter.scrollToHeading(headingId);
      },
      onOpenChange: () => {
        syncEmbedPortalSuspension();
      },
    });
  }

  adapter.onActiveHeadingChange((headingId) => {
    standaloneOutline?.setActiveHeading(headingId);
    floatingToc?.setActiveHeading(headingId);
  });

  applyWindowMode(currentWindowMode);

  adapter.onChange((markdownText) => {
    setLegacyBannerVisible(false);
    updateStats(markdownText);
    updateStandaloneBreadcrumbAndTitle(markdownText, false);
    if (currentWindowMode === "standalone") {
      standaloneOutline?.scheduleHeadingsUpdate(() => adapter.getHeadings());
    } else {
      floatingToc?.scheduleHeadingsUpdate(() => adapter.getHeadings());
    }
    scheduleAutoSave();
    embedPortalBridge?.scheduleSync();
    if (conflictUi?.isDrawerOpen()) {
      if (diffRefreshTimer !== null) {
        window.clearTimeout(diffRefreshTimer);
      }
      diffRefreshTimer = window.setTimeout(() => {
        diffRefreshTimer = null;
        conflictUi?.refreshIfOpen();
      }, 150);
    }
  });

  adapter.onDeepLinkClick((uri) => {
    const parsedPdf = parseZoteroPdfDeepLink(uri);
    if (parsedPdf) {
      postToHost({
        channel: IPC_CHANNEL,
        instanceId,
        type: "OPEN_PDF_ANNOTATION",
        payload: {
          uri: parsedPdf.uri,
          attachmentKey: parsedPdf.attachmentKey,
          annotationKey: parsedPdf.annotationKey,
          page: parsedPdf.page,
          groupId: parsedPdf.groupId,
        },
      });
      return;
    }
    postToHost({
      channel: IPC_CHANNEL,
      instanceId,
      type: "OPEN_ZOTERO_URI",
      payload: { uri },
    });
  });

  adapter.onExternalLinkClick((url) => {
    postToHost({
      channel: IPC_CHANNEL,
      instanceId,
      type: "OPEN_EXTERNAL_URL",
      payload: { url },
    });
  });

  (
    window as unknown as {
      __prismGetSyncSnapshot?: (consumeDirty?: boolean) => string | null;
    }
  ).__prismGetSyncSnapshot = getSyncSnapshotJson;

  wireToolbarControls();

  editorMounted = true;
  for (const pending of queuedHostMessages) {
    handleHostMessage(pending);
  }
  queuedHostMessages.length = 0;

  // Synchronous flush hooks for REQ-05 AC3 & NFR-05 crash/unload safety
  window.addEventListener("blur", () => {
    flushStandaloneLayoutPersist();
    flushSave();
  });

  window.addEventListener("pagehide", () => {
    flushStandaloneLayoutPersist();
    flushSave();
  });

  window.addEventListener("beforeunload", () => {
    flushStandaloneLayoutPersist();
    flushSave();
  });

  window.addEventListener("unload", () => {
    flushStandaloneLayoutPersist();
    flushSave();

    // Clear every active timer & pending IPC request timeout for zero-leak GC (NFR-04, REQ-25)
    if (saveTimer !== null) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (draftTimer !== null) {
      window.clearTimeout(draftTimer);
      draftTimer = null;
    }
    if (layoutPersistTimer !== null) {
      window.clearTimeout(layoutPersistTimer);
      layoutPersistTimer = null;
    }
    if (diffRefreshTimer !== null) {
      window.clearTimeout(diffRefreshTimer);
      diffRefreshTimer = null;
    }
    if (titleSyncTimer !== null) {
      window.clearTimeout(titleSyncTimer);
      titleSyncTimer = null;
    }
    if (writingModeToastTimerId !== null) {
      window.clearTimeout(writingModeToastTimerId);
      writingModeToastTimerId = null;
    }
    if (deletedCopyFeedbackTimer !== null) {
      window.clearTimeout(deletedCopyFeedbackTimer);
      deletedCopyFeedbackTimer = null;
    }
    if (deletedExportFeedbackTimer !== null) {
      window.clearTimeout(deletedExportFeedbackTimer);
      deletedExportFeedbackTimer = null;
    }
    for (const pending of pendingLinkPreviews.values()) {
      window.clearTimeout(pending.timerId);
    }
    pendingLinkPreviews.clear();
    for (const pending of pendingNoteImages.values()) {
      window.clearTimeout(pending.timerId);
    }
    pendingNoteImages.clear();
    for (const pending of pendingImageUploads.values()) {
      window.clearTimeout(pending.timerId);
    }
    pendingImageUploads.clear();
    for (const pending of pendingPdfAnnotations.values()) {
      window.clearTimeout(pending.timerId);
    }
    pendingPdfAnnotations.clear();
    noteImageCache.clear();
    sessionKnownMarkdownByNoteId.clear();

    writingModeToastEl?.remove();
    writingModeToastEl = null;
    dismissTemplateToast();

    embedPortalBridge?.destroy();
    embedPortalBridge = null;
    templateQuickPicker?.destroy();
    templateQuickPicker = null;
    saveTemplateModal?.destroy();
    saveTemplateModal = null;
    formatToolbar?.destroy();
    formatToolbar = null;
    exportMenu?.destroy();
    exportMenu = null;
    standaloneOutline?.destroy();
    standaloneOutline = null;
    floatingToc?.destroy();
    floatingToc = null;
    conflictUi = null;
    adapter.destroy();
    delete (
      window as unknown as {
        __prismGetSyncSnapshot?: (consumeDirty?: boolean) => string | null;
      }
    ).__prismGetSyncSnapshot;
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushSave();
    }
  });

  postToHost({
    channel: IPC_CHANNEL,
    instanceId,
    type: "EDITOR_READY",
    payload: {},
  });
}

if (document.readyState === "loading") {
  document.addEventListener(
    "DOMContentLoaded",
    () => {
      void bootstrapEditorIframe();
    },
    { once: true },
  );
} else {
  void bootstrapEditorIframe();
}
