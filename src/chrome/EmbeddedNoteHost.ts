import {
  IPC_CHANNEL,
  extractReferencedNoteImageKeys,
  isIframeToHostMessage,
  isSafeNoteImageDataUrl,
  type AllowedEmbeddedImageMime,
  type EmbedPortalSlot,
  type HostToIframeMessage,
  type IframeToHostMessage,
} from "../shared/ipc";
import {
  extractPrismNoteEnvelope,
  wrapNativeHtmlWithPrismEnvelope,
  type PreservedPrismEnvelope,
} from "../shared/noteEnvelope";
import {
  renderTemplate,
  type ItemMetadataContext,
} from "../shared/templateEngine";
import { isEmptyNoteHtml } from "../shared/templateSearch";
import { TEMPLATE_SYNC_NOTE_TAG } from "../shared/templateSyncCodec";
import type {
  EditorTheme,
  NoteTemplate,
  PluginSettings,
  SurfaceColors,
} from "../shared/types";
import {
  getEditorI18nBundle,
  getLocaleID,
  getStringWithFallback,
  onLocaleChange,
} from "../utils/locale";
import { getPref } from "../utils/prefs";
import { ChromeEmbedPortalHost, EMBED_LAYER_CLASS } from "./embedPortalHost";
import {
  extractZoteroItemMetadata,
  resolveParentBibliographicItem,
} from "./itemMetadata";
import { fetchLinkPreview } from "./linkPreview";
import {
  observeAppearanceSettingsChanges,
  openZoteroDeepLink as openZoteroDeepLinkShared,
  readPluginSettings,
} from "./noteBridgeOps";
import {
  executeNoteExport,
  saveMarkdownExportOptions,
} from "./noteExportService";
import {
  beginNoteSyncSave,
  endNoteSyncSave,
  exportMarkdownWithFilePicker,
  publishLocalNoteEdit,
  registerNoteSyncParticipant,
  type NoteDeletionReason,
  type PeerNoteUpdate,
} from "./noteSyncBus";
import {
  attachChromeDropBridge,
  resolveDroppedPdfAnnotations,
} from "./pdfAnnotationResolver";
import {
  getLatestStandaloneHtmlForNote,
  openStandaloneNoteWindow,
} from "./standaloneWindowManager";
import { openTemplateGalleryWindow } from "./templateGalleryWindow";
import {
  createTemplate,
  getTemplateById,
  getTemplatePool,
} from "./templateStore";
import {
  detectZoteroTheme,
  observeZoteroThemeChanges,
  sampleZoteroSurfaceColors,
} from "./zoteroTheme";

interface NativeEditorInstance {
  _disableSaving?: boolean;
  _iframeWindow?: Window & {
    wrappedJSObject?: {
      getDataSync?: (onlyIfChanged?: boolean) => unknown;
    };
  };
  saveSync?: () => void;
  _save?: (
    noteData: unknown,
    skipDateModifiedUpdate?: boolean,
    ...rest: unknown[]
  ) => Promise<void>;
  _importImage?: (...args: unknown[]) => Promise<unknown>;
}

interface NoteEditorElement extends HTMLElement {
  item: Zotero.Item | null;
  mode: string;
  destroy(): void;
  focus(): Promise<void>;
  saveSync?: () => void;
  initEditor?: (state?: unknown, reloaded?: boolean) => Promise<void>;
  onInit?: (callback: () => void) => void;
  _editorInstance?: NativeEditorInstance | null;
}

interface PrismContentWindow extends Window {
  __prismGetSyncSnapshot?: (consumeDirty?: boolean) => string | null;
  wrappedJSObject?: {
    __prismGetSyncSnapshot?: (consumeDirty?: boolean) => string | null;
  };
}

const HOST_BAR_CLASS = "prismnotes-host-bar";
const IFRAME_CLASS = "prismnotes-iframe-host";
const MAX_MOUNT_RETRIES = 15;
const FLUSH_ACK_TIMEOUT_MS = 150;
const NATIVE_RETURN_SETTLE_MS = 80;
interface PendingTemplateApplication {
  template: NoteTemplate;
  parentItem?: Zotero.Item | null;
}

const pendingTemplateByNoteId = new Map<number, PendingTemplateApplication>();
const recentlyAddedEmptyNoteIds = new Map<number, number>();
const autoAppliedNoteIds = new Set<number>();
const autoAppliedUnsavedNotes = new WeakSet<Zotero.Item>();
const explicitTemplateNoteItems = new WeakSet<Zotero.Item>();
const RECENT_NEW_NOTE_TTL_MS = 15000;
let defaultTemplateNotifierId: string | null = null;
let creatingExplicitTemplateDepth = 0;

function pruneRecentlyAddedEmptyNoteIds(now = Date.now()): void {
  for (const [id, addedAt] of recentlyAddedEmptyNoteIds.entries()) {
    if (now - addedAt > RECENT_NEW_NOTE_TTL_MS) {
      recentlyAddedEmptyNoteIds.delete(id);
    }
  }
}

/**
 * Observes newly created empty Zotero notes (`Add Child Note` / `Add Standalone Note`)
 * so REQ-11 AC2 can automatically apply the user's designated Default New Note
 * Template when `applyDefaultTemplateOnNewNote` is enabled without ever touching
 * pre-existing notes or explicit "New Note from Template" actions.
 */
export function registerDefaultTemplateAutoApplyObserver(): void {
  unregisterDefaultTemplateAutoApplyObserver();
  if (typeof Zotero.Notifier?.registerObserver !== "function") {
    return;
  }
  try {
    defaultTemplateNotifierId = Zotero.Notifier.registerObserver(
      {
        notify(event, type, ids) {
          if (
            type !== "item" ||
            event !== "add" ||
            creatingExplicitTemplateDepth > 0 ||
            !shouldAutoApplyDefaultTemplate()
          ) {
            return;
          }
          const now = Date.now();
          pruneRecentlyAddedEmptyNoteIds(now);
          for (const rawId of ids) {
            const id = Number(rawId);
            if (
              !Number.isFinite(id) ||
              id <= 0 ||
              pendingTemplateByNoteId.has(id) ||
              autoAppliedNoteIds.has(id)
            ) {
              continue;
            }
            try {
              const item = Zotero.Items.get(id);
              if (
                item &&
                item.isNote?.() &&
                !explicitTemplateNoteItems.has(item) &&
                isEmptyNoteHtml(item.getNote?.() ?? "")
              ) {
                recentlyAddedEmptyNoteIds.set(id, now);
              }
            } catch {
              // Ignore transient lookup issues
            }
          }
        },
      },
      ["item"],
      "prismnotes-default-template",
    );
  } catch (err) {
    ztoolkit.log("Failed to register default template Notifier observer", err);
  }
}

export function unregisterDefaultTemplateAutoApplyObserver(): void {
  if (
    defaultTemplateNotifierId !== null &&
    typeof Zotero.Notifier?.unregisterObserver === "function"
  ) {
    try {
      Zotero.Notifier.unregisterObserver(defaultTemplateNotifierId);
    } catch {
      // Ignore already unregistered errors
    }
  }
  defaultTemplateNotifierId = null;
  pendingTemplateByNoteId.clear();
  recentlyAddedEmptyNoteIds.clear();
  autoAppliedNoteIds.clear();
}

function shouldAutoApplyDefaultTemplate(): boolean {
  try {
    return Boolean(getPref("applyDefaultTemplateOnNewNote"));
  } catch {
    return false;
  }
}

function getStandaloneVariableFallbackPref(): string {
  try {
    return String(getPref("standaloneVariableFallback") ?? "").trim();
  } catch {
    return "";
  }
}

/**
 * Manages a single `<note-editor>` element's sandboxed Prism Notes iframe host.
 * Works identically inside Zotero's Library Item Pane, PDF Reader Context Pane
 * ("Item Notes" -> Add / Open Note), Standalone Note tabs, and Note pop-out windows.
 */
class NoteEditorBinding {
  private win: Window;
  private noteEditorEl: NoteEditorElement;
  private isNativePreferred: (noteId: number) => boolean;
  private setNativePreferred: (noteId: number, enabled: boolean) => void;
  private instanceId: string;
  private hostBarEl: HTMLElement | null = null;
  private returnBtnEl: HTMLButtonElement | null = null;
  private containerEl: HTMLElement | null = null;
  private origContainerPosition: string | null = null;
  private iframeEl: HTMLIFrameElement | null = null;
  private embedPortalHost: ChromeEmbedPortalHost | null = null;
  private nativeEditorEl: HTMLElement | null = null;
  private iframeReady = false;
  private useNativeEditor = false;
  private currentItem: Zotero.Item | null = null;
  private currentLoadedNoteId: number | null = null;
  private lastLoadedReadOnly: boolean | null = null;
  private lastLoadedHtml = "";
  private loadSeq = 0;
  private lastSentLoadSeq = 0;
  private pendingLoadMessage: HostToIframeMessage | null = null;
  private pendingDraft: {
    noteId: number;
    itemRef: Zotero.Item | null;
    html: string;
    rawHash: string;
  } | null = null;
  private lastPersistedHashByNoteId = new Map<number, string>();
  private lastPersistedHtmlByNoteId = new Map<number, string>();
  private inFlightSaveNoteIds = new Set<number>();
  private pendingImportedImageKeys = new Set<string>();
  private flushAckResolvers = new Set<() => void>();
  private flushAckTimers = new Set<number>();
  private mountRafId: number | null = null;
  private saveChain: Promise<void> = Promise.resolve();
  private inFlightSaves = new Set<Promise<unknown>>();
  private origSaveSync: (() => void) | null = null;
  private origInitEditor:
    ((state?: unknown, reloaded?: boolean) => Promise<void>) | null = null;
  private guardedEditorInstance: NativeEditorInstance | null = null;
  private hasEditorInstanceTrap = false;
  private guardedInstances = new WeakSet<NativeEditorInstance>();
  private silencedInstances = new WeakSet<NativeEditorInstance>();
  private origInstanceHooks = new WeakMap<
    NativeEditorInstance,
    {
      disableSavingDesc?: PropertyDescriptor;
      importImage?: NativeEditorInstance["_importImage"];
      save?: NativeEditorInstance["_save"];
      saveSync?: NativeEditorInstance["saveSync"];
    }
  >();
  private preNativeEnvelope: PreservedPrismEnvelope | null = null;
  private nativeBaselineHtml: string | null = null;
  private nativeUserEdited = false;
  private forceSilenceNative = false;
  private pendingFocus = false;
  private currentNoteDeleted = false;
  private unregisterSyncParticipant: (() => void) | null = null;
  private detachDropBridge: (() => void) | null = null;
  private destroyed = false;

  constructor(
    win: Window,
    noteEditorEl: NoteEditorElement,
    isNativePreferred: (noteId: number) => boolean,
    setNativePreferred: (noteId: number, enabled: boolean) => void,
  ) {
    this.win = win;
    this.noteEditorEl = noteEditorEl;
    this.isNativePreferred = isNativePreferred;
    this.setNativePreferred = setNativePreferred;
    this.instanceId = `prism-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

    this.unregisterSyncParticipant = registerNoteSyncParticipant({
      windowInstanceId: this.instanceId,
      getNoteId: () =>
        !this.destroyed &&
        !this.useNativeEditor &&
        this.currentLoadedNoteId !== null &&
        this.currentLoadedNoteId > 0
          ? this.currentLoadedNoteId
          : null,
      onPeerNoteUpdate: (update) => this.handlePeerNoteUpdate(update),
      onNoteDeleted: (noteId, reason) => this.handleNoteDeleted(noteId, reason),
      onNoteRestored: (noteId, html) => this.handleNoteRestored(noteId, html),
    });

    if (typeof noteEditorEl.saveSync === "function") {
      this.origSaveSync = noteEditorEl.saveSync;
      noteEditorEl.saveSync = () => {
        if (this.useNativeEditor) {
          this.origSaveSync?.call(this.noteEditorEl);
        } else {
          this.pullSyncSnapshotFromIframe();
          this.flush();
          this.flushPendingDraft();
        }
      };
    }

    if (typeof noteEditorEl.initEditor === "function") {
      this.origInitEditor = noteEditorEl.initEditor;
      const origInit = this.origInitEditor;
      noteEditorEl.initEditor = async (state?: unknown, reloaded?: boolean) => {
        await origInit.call(this.noteEditorEl, state, reloaded);
        if (!this.destroyed) {
          if (this.useNativeEditor && !this.forceSilenceNative) {
            this.releaseNativeSavingGuard();
          } else {
            this.setNativeSavingDisabled(true);
          }
        }
      };
    }

    noteEditorEl.onInit?.(() => {
      if (!this.destroyed) {
        if (this.useNativeEditor && !this.forceSilenceNative) {
          this.releaseNativeSavingGuard();
        } else {
          this.setNativeSavingDisabled(true);
        }
      }
    });

    // Trap `_editorInstance` assignments so EVERY newly instantiated Zotero
    // EditorInstance is guarded BEFORE `ei.init()` executes its first line
    // (eliminating any race window where `autoImportImages` or `uninit()` could write).
    let backingEditorInstance: NativeEditorInstance | null | undefined =
      noteEditorEl._editorInstance;
    try {
      Object.defineProperty(noteEditorEl, "_editorInstance", {
        configurable: true,
        enumerable: true,
        get: () => backingEditorInstance,
        set: (next: NativeEditorInstance | null | undefined) => {
          backingEditorInstance = next;
          if (next && !this.destroyed) {
            if (this.useNativeEditor && !this.forceSilenceNative) {
              this.silencedInstances.delete(next);
            } else {
              this.silencedInstances.add(next);
            }
            this.installEditorInstanceGuard(next);
          }
        },
      });
      this.hasEditorInstanceTrap = true;
    } catch {
      // Fall back to initEditor/onInit hooks if non-configurable
    }

    this.setNativeSavingDisabled(true);
  }

  private readNativeEditorData(
    ei: NativeEditorInstance | null | undefined,
    onlyIfChanged: boolean,
  ): { html?: string; [key: string]: unknown } | null {
    try {
      const raw =
        ei?._iframeWindow?.wrappedJSObject?.getDataSync?.(onlyIfChanged);
      if (!raw || typeof raw !== "object") {
        return null;
      }
      return JSON.parse(JSON.stringify(raw)) as {
        html?: string;
        [key: string]: unknown;
      };
    } catch {
      return null;
    }
  }

  private installEditorInstanceGuard(ei: NativeEditorInstance): void {
    this.guardedEditorInstance = ei;
    if (this.guardedInstances.has(ei)) {
      return;
    }
    this.guardedInstances.add(ei);
    this.origInstanceHooks.set(ei, {
      disableSavingDesc: Object.getOwnPropertyDescriptor(ei, "_disableSaving"),
      importImage: ei._importImage,
      save: ei._save,
      saveSync: ei.saveSync,
    });

    const isSilenced = (): boolean =>
      this.silencedInstances.has(ei) ||
      (!this.destroyed && (this.forceSilenceNative || !this.useNativeEditor));

    try {
      Object.defineProperty(ei, "_disableSaving", {
        configurable: true,
        enumerable: true,
        get: isSilenced,
        set: () => {
          // Managed dynamically while Prism Notes guards this EditorInstance
        },
      });
    } catch {
      ei._disableSaving = isSilenced();
    }

    if (typeof ei._importImage === "function") {
      const origImportImage = ei._importImage.bind(ei);
      ei._importImage = async (...args: unknown[]) => {
        // Prevent Zotero's ProseMirror `autoImportImages` from downloading external
        // bookmark/mention images into attachments and marking untouched notes dirty.
        if (isSilenced() || !this.nativeUserEdited) {
          return null;
        }
        return origImportImage(...args);
      };
    }

    if (typeof ei._save === "function") {
      const origSave = ei._save.bind(ei);
      ei._save = async (
        noteData: unknown,
        skipDateModifiedUpdate?: boolean,
        ...rest: unknown[]
      ) => {
        if (isSilenced()) {
          return;
        }
        // Ignore ProseMirror's automatic system-only background saves (e.g.
        // schema normalization / autoImportImages) until the user actually edits.
        if (skipDateModifiedUpdate === true && !this.nativeUserEdited) {
          return;
        }
        let payload = noteData as
          { html?: unknown; [key: string]: unknown } | null | undefined;
        if (
          payload &&
          typeof payload === "object" &&
          typeof payload.html === "string"
        ) {
          if (
            !this.nativeUserEdited &&
            this.nativeBaselineHtml !== null &&
            payload.html === this.nativeBaselineHtml
          ) {
            return;
          }
          this.nativeUserEdited = true;
          if (
            this.preNativeEnvelope &&
            !payload.html.includes("zotero-mdnote-root")
          ) {
            payload = {
              ...payload,
              html: wrapNativeHtmlWithPrismEnvelope(
                payload.html,
                this.preNativeEnvelope,
              ),
            };
          }
        }
        return origSave(payload, skipDateModifiedUpdate, ...rest);
      };
    }

    if (typeof ei.saveSync === "function") {
      const origInstanceSaveSync = ei.saveSync.bind(ei);
      ei.saveSync = () => {
        if (isSilenced()) {
          return;
        }
        if (this.useNativeEditor && !this.nativeUserEdited) {
          const live = this.readNativeEditorData(ei, false);
          if (
            !live ||
            (this.nativeBaselineHtml !== null &&
              live.html === this.nativeBaselineHtml)
          ) {
            return;
          }
        }
        origInstanceSaveSync();
      };
    }
  }

  private setNativeSavingDisabled(disabled: boolean): void {
    this.forceSilenceNative = disabled;
    const ei = this.noteEditorEl._editorInstance;
    if (!ei) {
      return;
    }
    if (disabled) {
      this.silencedInstances.add(ei);
    } else {
      this.silencedInstances.delete(ei);
    }
    this.installEditorInstanceGuard(ei);
  }

  private permanentlySilenceEditorInstance(
    ei: NativeEditorInstance | null | undefined,
  ): void {
    if (!ei) {
      return;
    }
    this.silencedInstances.add(ei);
    this.installEditorInstanceGuard(ei);
  }

  private releaseNativeSavingGuard(): void {
    const ei = this.noteEditorEl._editorInstance;
    this.forceSilenceNative = false;
    if (!ei) {
      return;
    }
    this.silencedInstances.delete(ei);
    this.installEditorInstanceGuard(ei);
  }

  private restoreEditorInstanceHooks(
    ei: NativeEditorInstance | null | undefined,
  ): void {
    if (!ei) {
      return;
    }
    const orig = this.origInstanceHooks.get(ei);
    if (!orig) {
      return;
    }
    try {
      if (orig.disableSavingDesc) {
        Object.defineProperty(ei, "_disableSaving", orig.disableSavingDesc);
      } else {
        Object.defineProperty(ei, "_disableSaving", {
          configurable: true,
          enumerable: true,
          writable: true,
          value: false,
        });
      }
    } catch {
      // Ignore if EditorInstance is already disposed
    }
    if (orig.importImage) {
      ei._importImage = orig.importImage;
    }
    if (orig.save) {
      ei._save = orig.save;
    }
    if (orig.saveSync) {
      ei.saveSync = orig.saveSync;
    }
    this.silencedInstances.delete(ei);
    this.guardedInstances.delete(ei);
    this.origInstanceHooks.delete(ei);
  }

  /**
   * Synchronously pulls unsaved encoded note HTML directly from the sandboxed
   * iframe before Zotero destroys it (e.g. `notesContext._handleNoteEditorReturn`
   * calls `editor.saveSync()` and removes the iframe on the very next line).
   */
  private pullSyncSnapshotFromIframe(): boolean {
    if (
      this.destroyed ||
      this.useNativeEditor ||
      this.currentNoteDeleted ||
      !this.iframeEl?.contentWindow
    ) {
      return false;
    }
    try {
      const contentWin = this.iframeEl.contentWindow as PrismContentWindow;
      const getter =
        contentWin.wrappedJSObject?.__prismGetSyncSnapshot ??
        contentWin.__prismGetSyncSnapshot;
      if (typeof getter !== "function") {
        return false;
      }
      const rawJson = getter(true);
      if (typeof rawJson !== "string" || !rawJson) {
        return false;
      }
      const parsed = JSON.parse(rawJson) as {
        noteId?: unknown;
        html?: unknown;
        rawHash?: unknown;
      };
      if (
        typeof parsed.noteId !== "number" ||
        typeof parsed.html !== "string" ||
        typeof parsed.rawHash !== "string"
      ) {
        return false;
      }
      const capturedItem =
        this.currentItem &&
        (parsed.noteId === 0 ||
          this.currentItem.id === parsed.noteId ||
          this.currentLoadedNoteId === parsed.noteId)
          ? this.currentItem
          : null;
      void this.persistNoteHtml(
        parsed.noteId,
        parsed.html,
        parsed.rawHash,
        capturedItem,
      );
      return true;
    } catch (err) {
      ztoolkit.log(
        "Failed to pull synchronous snapshot from Prism iframe",
        err,
      );
      return false;
    }
  }

  private getCurrentTheme(): EditorTheme {
    return detectZoteroTheme(this.win);
  }

  private isItemEditable(item: Zotero.Item): boolean {
    if (this.noteEditorEl.mode && this.noteEditorEl.mode !== "edit") {
      return false;
    }
    if (item.hasTag?.(TEMPLATE_SYNC_NOTE_TAG)) {
      return false;
    }
    return Boolean(item.isEditable() && !item.deleted);
  }

  private handleIframeMessage = (event: MessageEvent): void => {
    if (
      this.destroyed ||
      !this.iframeEl?.contentWindow ||
      event.source !== this.iframeEl.contentWindow
    ) {
      return;
    }
    if (!isIframeToHostMessage(event.data, this.instanceId)) {
      return;
    }
    void this.dispatchIframeMessage(event.data);
  };

  private handleIframeDomReady = (): void => {
    const contentWin = this.iframeEl?.contentWindow;
    if (!contentWin) {
      return;
    }
    try {
      const docShell = (
        this.iframeEl as unknown as {
          docShell?: {
            allowSubframes?: boolean;
            windowDraggingAllowed?: boolean;
          };
        }
      )?.docShell;
      if (docShell) {
        docShell.allowSubframes = true;
        docShell.windowDraggingAllowed = true;
      }
    } catch {
      // Ignore if docShell properties are unavailable in non-XUL environments
    }
    contentWin.removeEventListener("message", this.handleIframeMessage);
    contentWin.addEventListener("message", this.handleIframeMessage);
    this.detachDropBridge?.();
    this.detachDropBridge = attachChromeDropBridge(contentWin);
  };

  private handleIframeLoad = (): void => {
    this.handleIframeDomReady();
    if (!this.iframeReady && this.pendingLoadMessage) {
      this.iframeReady = true;
      if (this.lastSentLoadSeq !== this.loadSeq) {
        this.lastSentLoadSeq = this.loadSeq;
        this.postToIframe(this.pendingLoadMessage);
      }
      this.consumePendingTemplateIfReady();
      if (this.pendingFocus) {
        this.pendingFocus = false;
        this.focusEditor();
      }
    }
  };

  private handleReturnToPrismClick = async (): Promise<void> => {
    const ei = this.noteEditorEl._editorInstance;
    try {
      const activeEl = this.win.document.activeElement as HTMLElement | null;
      activeEl?.blur?.();

      const liveAll = this.readNativeEditorData(ei, false);
      const liveChanged = this.readNativeEditorData(ei, true);
      const hasRealNativeEdits =
        this.nativeUserEdited ||
        (liveAll !== null &&
          typeof liveAll.html === "string" &&
          (this.nativeBaselineHtml !== null
            ? liveAll.html !== this.nativeBaselineHtml
            : liveChanged !== null));

      if (hasRealNativeEdits) {
        this.nativeUserEdited = true;
        let savedDirectly = false;
        if (ei && typeof ei._save === "function" && liveAll) {
          this.setNativeSavingDisabled(false);
          await ei._save(liveAll);
          savedDirectly = true;
        }
        if (!savedDirectly) {
          if (this.origSaveSync) {
            await Promise.resolve(this.origSaveSync.call(this.noteEditorEl));
          } else if (typeof ei?.saveSync === "function") {
            await Promise.resolve(ei.saveSync());
          }
          await new Promise<void>((resolve) => {
            this.win.setTimeout(resolve, NATIVE_RETURN_SETTLE_MS);
          });
        }
      }
    } catch (err) {
      ztoolkit.log("Native noteEditor.saveSync failed", err);
    }

    if (this.destroyed) {
      return;
    }
    this.preNativeEnvelope = null;
    this.nativeBaselineHtml = null;
    this.nativeUserEdited = false;
    if (
      this.currentItem &&
      typeof this.currentItem.id === "number" &&
      this.currentItem.id > 0
    ) {
      this.setNativePreferred(this.currentItem.id, false);
    }
    this.useNativeEditor = false;
    this.permanentlySilenceEditorInstance(ei);
    this.setNativeSavingDisabled(true);
    this.updateVisibility();
    if (this.currentItem) {
      let latestItem = this.currentItem;
      if (typeof this.currentItem.id === "number" && this.currentItem.id > 0) {
        try {
          const refreshed = await Zotero.Items.getAsync(this.currentItem.id);
          if (refreshed && refreshed.isNote()) {
            latestItem = refreshed;
            this.currentItem = refreshed;
          }
        } catch {
          // Fall back to existing item reference
        }
      }
      if (!this.destroyed) {
        this.sendNoteLoad(latestItem);
      }
    }
  };

  setItem(item: Zotero.Item | null): void {
    if (this.destroyed) {
      return;
    }
    if (!item || !item.isNote() || this.noteEditorEl.mode === "merge") {
      if (!this.useNativeEditor && !this.currentNoteDeleted) {
        this.pullSyncSnapshotFromIframe();
        this.flush();
        this.flushPendingDraft();
      }
      this.clearEmbedPortals();
      return;
    }

    const isSameItem =
      this.currentItem === item ||
      (this.currentItem !== null &&
        typeof this.currentItem.id === "number" &&
        this.currentItem.id > 0 &&
        this.currentItem.id === item.id);

    if (this.currentItem && !isSameItem) {
      if (!this.useNativeEditor && !this.currentNoteDeleted) {
        this.pullSyncSnapshotFromIframe();
        this.flush();
        this.flushPendingDraft();
      }
      this.pendingImportedImageKeys.clear();
      this.clearEmbedPortals();
    }

    // REQ-06 AC3: Per-note Native Zotero Editor fallback preference
    const nextNoteId = typeof item.id === "number" ? item.id : 0;
    const wantNative =
      nextNoteId > 0
        ? this.isNativePreferred(nextNoteId)
        : isSameItem
          ? this.useNativeEditor
          : false;

    this.currentItem = item;
    this.currentNoteDeleted = Boolean(item.deleted);
    this.pendingDraft = null;
    this.useNativeEditor = wantNative;
    if (wantNative) {
      this.releaseNativeSavingGuard();
    } else {
      this.setNativeSavingDisabled(true);
    }
    this.mountWithRetry(0);
  }

  handleModeChanged(): void {
    if (this.destroyed || this.useNativeEditor || !this.currentItem) {
      return;
    }
    if (this.noteEditorEl.mode === "merge") {
      return;
    }
    const nextReadOnly = !this.isItemEditable(this.currentItem);
    if (
      this.lastLoadedReadOnly !== null &&
      this.lastLoadedReadOnly !== nextReadOnly
    ) {
      this.sendNoteLoad(this.currentItem);
    }
  }

  updateTheme(theme: EditorTheme, surfaceColors?: SurfaceColors): void {
    if (this.destroyed || !this.iframeReady) {
      return;
    }
    const i18nBundle = getEditorI18nBundle();
    this.postToIframe({
      channel: IPC_CHANNEL,
      instanceId: this.instanceId,
      type: "THEME_UPDATE",
      payload: {
        theme,
        surfaceColors,
        locale: i18nBundle.locale,
        i18n: i18nBundle.messages,
      },
    });
  }

  refreshHostBannerLocale(): void {
    if (this.destroyed || !this.hostBarEl) {
      return;
    }
    const badge = this.hostBarEl.querySelector(".prismnotes-host-badge");
    if (badge) {
      badge.textContent = getStringWithFallback(
        "host-native-banner",
        "Viewing in Zotero Native Editor",
      );
    }
    const returnBtn = this.hostBarEl.querySelector(".prismnotes-host-toggle");
    if (returnBtn) {
      returnBtn.textContent = getStringWithFallback(
        "host-switch-prism",
        "Return to Prism Notes",
      );
    }
  }

  updateSettings(settings: PluginSettings): void {
    if (this.destroyed || !this.iframeReady) {
      return;
    }
    this.postToIframe({
      channel: IPC_CHANNEL,
      instanceId: this.instanceId,
      type: "SETTINGS_UPDATE",
      payload: { settings },
    });
  }

  focusEditor(): boolean {
    if (this.destroyed || this.useNativeEditor) {
      return false;
    }
    if (!this.iframeEl || !this.iframeReady) {
      this.pendingFocus = true;
      return true;
    }
    try {
      this.iframeEl.focus();
      this.iframeEl.contentWindow?.focus();
    } catch {
      // Ignore focus errors if pane is momentarily hidden
    }
    this.postToIframe({
      channel: IPC_CHANNEL,
      instanceId: this.instanceId,
      type: "EDITOR_FOCUS",
      payload: {},
    });
    return true;
  }

  flush(): void {
    if (
      this.destroyed ||
      this.useNativeEditor ||
      this.currentNoteDeleted ||
      !this.iframeReady ||
      !this.iframeEl?.contentWindow
    ) {
      return;
    }
    this.postToIframe({
      channel: IPC_CHANNEL,
      instanceId: this.instanceId,
      type: "NOTE_FLUSH",
      payload: {},
    });
  }

  /**
   * Flushes any pending edits and awaits all in-flight SQLite `saveTx()` writes.
   * When Native Zotero Editor is active for the current note, delegates cleanly
   * to Zotero's original `saveSync()` instead of messaging the hidden iframe.
   */
  async flushSync(): Promise<void> {
    if (this.useNativeEditor) {
      if (!this.destroyed && this.origSaveSync) {
        try {
          this.origSaveSync.call(this.noteEditorEl);
        } catch (err) {
          ztoolkit.log("Native saveSync during flushSync failed", err);
        }
      }
      return;
    }
    const pulled = this.pullSyncSnapshotFromIframe();
    if (
      !pulled &&
      !this.destroyed &&
      this.iframeReady &&
      this.iframeEl?.contentWindow
    ) {
      await new Promise<void>((resolve) => {
        let settled = false;
        let timerId: number | null = null;
        const finish = () => {
          if (settled) {
            return;
          }
          settled = true;
          if (timerId !== null) {
            this.win.clearTimeout(timerId);
            this.flushAckTimers.delete(timerId);
            timerId = null;
          }
          this.flushAckResolvers.delete(finish);
          resolve();
        };
        this.flushAckResolvers.add(finish);
        timerId = this.win.setTimeout(finish, FLUSH_ACK_TIMEOUT_MS);
        this.flushAckTimers.add(timerId);
        this.flush();
      });
    }
    this.flushPendingDraft();
    if (this.inFlightSaves.size > 0) {
      await Promise.allSettled(Array.from(this.inFlightSaves));
    }
  }

  getCurrentItem(): Zotero.Item | null {
    return this.currentItem;
  }

  /**
   * Returns live encoded HTML directly from the sandboxed iframe when the note
   * has unsaved in-memory edits, without consuming dirty state.
   */
  getLiveUnsavedHtmlSnapshot(): string | null {
    if (
      this.destroyed ||
      this.useNativeEditor ||
      !this.iframeEl?.contentWindow
    ) {
      return null;
    }
    try {
      const contentWin = this.iframeEl.contentWindow as PrismContentWindow;
      const getter =
        contentWin.wrappedJSObject?.__prismGetSyncSnapshot ??
        contentWin.__prismGetSyncSnapshot;
      if (typeof getter !== "function") {
        return null;
      }
      const rawJson = getter(false);
      if (typeof rawJson !== "string" || !rawJson) {
        return null;
      }
      const parsed = JSON.parse(rawJson) as { html?: unknown };
      return typeof parsed.html === "string" ? parsed.html : null;
    } catch {
      return null;
    }
  }

  getPendingDraftHtmlForNoteId(noteId: number): string | null {
    if (this.pendingDraft && this.pendingDraft.noteId === noteId) {
      return this.pendingDraft.html;
    }
    return null;
  }

  canAcceptTemplateInsert(): boolean {
    return (
      !this.destroyed &&
      this.iframeReady &&
      !this.useNativeEditor &&
      this.currentItem !== null &&
      this.lastLoadedReadOnly !== true &&
      this.noteEditorEl.isConnected
    );
  }

  insertTemplate(
    template: NoteTemplate,
    explicitParentItem?: Zotero.Item | null,
    ensureBlockBoundary = true,
  ): boolean {
    if (!this.canAcceptTemplateInsert()) {
      return false;
    }
    const itemMeta = extractZoteroItemMetadata(
      explicitParentItem ?? this.currentItem,
    );
    const { markdown, cursorOffset } = renderTemplate(template, {
      item: itemMeta,
      standaloneFallback: getStandaloneVariableFallbackPref(),
    });
    this.postToIframe({
      channel: IPC_CHANNEL,
      instanceId: this.instanceId,
      type: "TEMPLATE_INSERT",
      payload: {
        renderedMarkdown: markdown,
        cursorOffset,
        ensureBlockBoundary,
      },
    });
    this.focusEditor();
    return true;
  }

  consumePendingTemplateIfReady(): void {
    if (!this.iframeReady || this.currentLoadedNoteId === null) {
      return;
    }

    // 1. Explicit template queued from "New Note from Template" menu or Template Gallery
    if (this.currentLoadedNoteId > 0) {
      const pending = pendingTemplateByNoteId.get(this.currentLoadedNoteId);
      if (pending) {
        pendingTemplateByNoteId.delete(this.currentLoadedNoteId);
        recentlyAddedEmptyNoteIds.delete(this.currentLoadedNoteId);
        autoAppliedNoteIds.add(this.currentLoadedNoteId);
        this.insertTemplate(pending.template, pending.parentItem, false);
        return;
      }
    }

    // 2. REQ-11 AC2: Optional automatic Default New Note Template on standard "Add Child Note" / new empty notes
    if (
      !shouldAutoApplyDefaultTemplate() ||
      this.lastLoadedReadOnly === true ||
      !isEmptyNoteHtml(this.lastLoadedHtml) ||
      !this.currentItem ||
      explicitTemplateNoteItems.has(this.currentItem)
    ) {
      return;
    }

    const noteId = this.currentLoadedNoteId;
    let isFreshNewEmptyNote = false;
    if (noteId === 0) {
      // Unsaved brand-new note (e.g. PDF Reader Notes pane "Add Item Note")
      if (!autoAppliedUnsavedNotes.has(this.currentItem)) {
        autoAppliedUnsavedNotes.add(this.currentItem);
        isFreshNewEmptyNote = true;
      }
    } else if (noteId > 0 && !autoAppliedNoteIds.has(noteId)) {
      pruneRecentlyAddedEmptyNoteIds();
      if (recentlyAddedEmptyNoteIds.has(noteId)) {
        recentlyAddedEmptyNoteIds.delete(noteId);
        autoAppliedNoteIds.add(noteId);
        isFreshNewEmptyNote = true;
      }
    }

    if (!isFreshNewEmptyNote) {
      return;
    }

    const pool = getTemplatePool();
    const defaultTpl = getTemplateById(pool.defaultNewNoteTemplateId);
    if (defaultTpl && defaultTpl.content.trim().length > 0) {
      this.insertTemplate(defaultTpl, null, false);
    }
  }

  private resolveFlushWaiters(): void {
    if (this.flushAckResolvers.size === 0) {
      return;
    }
    const waiters = Array.from(this.flushAckResolvers);
    this.flushAckResolvers.clear();
    for (const resolve of waiters) {
      resolve();
    }
  }

  destroy(options?: { restoreNativeForUninstall?: boolean }): void {
    if (this.destroyed) {
      return;
    }
    const wasUsingNative = this.useNativeEditor;
    if (!wasUsingNative && !this.currentNoteDeleted) {
      this.pullSyncSnapshotFromIframe();
      this.flush();
      this.flushPendingDraft();
    }
    this.resolveFlushWaiters();
    for (const timerId of this.flushAckTimers) {
      this.win.clearTimeout(timerId);
    }
    this.flushAckTimers.clear();
    if (this.mountRafId !== null) {
      this.win.cancelAnimationFrame?.(this.mountRafId);
      this.mountRafId = null;
    }
    this.clearEmbedPortals();
    this.destroyed = true;
    this.unregisterSyncParticipant?.();
    this.unregisterSyncParticipant = null;

    // CRITICAL: Never release `_disableSaving` on a hidden ProseMirror instance
    // during teardown/window-unload/Zotero-shutdown, because Zotero's own
    // `noteEditor.destroy() -> ei.uninit() -> ei.saveSync()` runs right after
    // and would overwrite `.zotero-mdnote-root` (bookmarks, mentions, embeds)
    // with schema-stripped ProseMirror HTML.
    const oldGuarded = this.guardedEditorInstance;
    const activeEi = this.noteEditorEl._editorInstance;
    if (!wasUsingNative) {
      this.permanentlySilenceEditorInstance(oldGuarded);
      this.permanentlySilenceEditorInstance(activeEi);
    } else if (options?.restoreNativeForUninstall) {
      this.restoreEditorInstanceHooks(oldGuarded);
      if (activeEi && activeEi !== oldGuarded) {
        this.restoreEditorInstanceHooks(activeEi);
      }
    }
    if (this.hasEditorInstanceTrap) {
      try {
        Object.defineProperty(this.noteEditorEl, "_editorInstance", {
          configurable: true,
          enumerable: true,
          writable: true,
          value: activeEi ?? null,
        });
      } catch {
        // Ignore if element is already torn down
      }
      this.hasEditorInstanceTrap = false;
    }
    this.guardedEditorInstance = null;
    this.preNativeEnvelope = null;
    this.nativeBaselineHtml = null;
    this.nativeUserEdited = false;

    const origInitForUninstall = this.origInitEditor;
    if (this.origSaveSync) {
      this.noteEditorEl.saveSync = this.origSaveSync;
      this.origSaveSync = null;
    }

    if (this.origInitEditor) {
      this.noteEditorEl.initEditor = this.origInitEditor;
      this.origInitEditor = null;
    }

    if (
      options?.restoreNativeForUninstall &&
      !wasUsingNative &&
      !this.win.closed &&
      this.noteEditorEl.isConnected &&
      origInitForUninstall
    ) {
      // Plugin explicitly disabled while Zotero stays running: re-initialize a
      // fresh native ProseMirror instance while keeping the old stale instance
      // permanently muted during `uninit()`.
      void origInitForUninstall
        .call(this.noteEditorEl, null, true)
        .catch(() => {
          // Ignore if editor disconnected before re-init completed
        });
    }

    this.embedPortalHost?.destroy();
    this.embedPortalHost = null;

    if (this.containerEl && this.origContainerPosition !== null) {
      this.containerEl.style.position = this.origContainerPosition;
      this.containerEl = null;
      this.origContainerPosition = null;
    }

    this.detachDropBridge?.();
    this.detachDropBridge = null;

    if (this.iframeEl) {
      this.iframeEl.removeEventListener(
        "DOMContentLoaded",
        this.handleIframeDomReady,
      );
      this.iframeEl.removeEventListener("load", this.handleIframeLoad);
      this.iframeEl.contentWindow?.removeEventListener(
        "message",
        this.handleIframeMessage,
      );
      this.iframeEl.remove();
      this.iframeEl = null;
    }

    if (this.returnBtnEl) {
      this.returnBtnEl.removeEventListener(
        "click",
        this.handleReturnToPrismClick,
      );
      this.returnBtnEl = null;
    }

    if (this.hostBarEl) {
      this.hostBarEl.remove();
      this.hostBarEl = null;
    }

    if (this.nativeEditorEl) {
      this.nativeEditorEl.style.display = "";
      this.nativeEditorEl = null;
    }

    this.currentItem = null;
    this.pendingLoadMessage = null;
    this.pendingImportedImageKeys.clear();
    this.iframeReady = false;
  }

  private mountWithRetry(attempt: number): void {
    if (this.destroyed || !this.currentItem) {
      return;
    }
    if (this.ensureMounted()) {
      this.updateVisibility();
      if (!this.useNativeEditor) {
        this.sendNoteLoad(this.currentItem);
      }
      return;
    }
    if (attempt < MAX_MOUNT_RETRIES) {
      this.mountRafId = this.win.requestAnimationFrame(() => {
        this.mountRafId = null;
        this.mountWithRetry(attempt + 1);
      });
    }
  }

  private ensureMounted(): boolean {
    if (this.iframeEl && this.iframeEl.isConnected) {
      return true;
    }

    const containerEl =
      this.noteEditorEl.querySelector<HTMLElement>("#note-editor");
    const nativeEditorEl =
      this.noteEditorEl.querySelector<HTMLElement>("#editor-view");

    if (!containerEl || !nativeEditorEl) {
      return false;
    }

    this.nativeEditorEl = nativeEditorEl;
    const doc = this.win.document;

    // Clean up any stale Prism nodes inside this <note-editor>
    containerEl.querySelector(`.${HOST_BAR_CLASS}`)?.remove();
    containerEl.querySelector(`.${IFRAME_CLASS}`)?.remove();
    containerEl.querySelector(`.${EMBED_LAYER_CLASS}`)?.remove();

    this.containerEl = containerEl;
    if (this.origContainerPosition === null) {
      this.origContainerPosition = containerEl.style.position;
    }
    if (
      !containerEl.style.position ||
      containerEl.style.position === "static"
    ) {
      containerEl.style.position = "relative";
    }

    const hostBar = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "div",
    ) as unknown as HTMLElement;
    hostBar.className = HOST_BAR_CLASS;

    const badge = doc.createElementNS("http://www.w3.org/1999/xhtml", "span");
    badge.className = "prismnotes-host-badge";
    badge.textContent = getStringWithFallback(
      "host-native-banner",
      "Viewing in Zotero Native Editor",
    );
    badge.setAttribute("data-l10n-id", getLocaleID("host-native-banner"));

    const returnBtn = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "button",
    ) as unknown as HTMLButtonElement;
    returnBtn.type = "button";
    returnBtn.className = "prismnotes-host-toggle";
    returnBtn.textContent = getStringWithFallback(
      "host-switch-prism",
      "Return to Prism Notes",
    );
    returnBtn.setAttribute("data-l10n-id", getLocaleID("host-switch-prism"));
    returnBtn.addEventListener("click", this.handleReturnToPrismClick);

    hostBar.appendChild(badge);
    hostBar.appendChild(returnBtn);

    const xulDoc = doc as unknown as Document & {
      createXULElement?: (tag: string) => Element;
    };
    const iframe = (typeof xulDoc.createXULElement === "function"
      ? xulDoc.createXULElement("iframe")
      : doc.createElement("iframe")) as unknown as HTMLIFrameElement;
    iframe.className = IFRAME_CLASS;
    iframe.setAttribute("type", "content");
    iframe.setAttribute("flex", "1");
    iframe.style.border = "0";
    iframe.style.width = "100%";
    iframe.style.flexGrow = "1";
    iframe.addEventListener("DOMContentLoaded", this.handleIframeDomReady);
    iframe.addEventListener("load", this.handleIframeLoad);
    iframe.setAttribute(
      "src",
      `resource://${addon.data.config.addonRef}/editor/index.html?instanceId=${encodeURIComponent(this.instanceId)}`,
    );

    containerEl.insertBefore(hostBar, nativeEditorEl);
    containerEl.insertBefore(iframe, nativeEditorEl);
    this.handleIframeDomReady();

    this.hostBarEl = hostBar;
    this.returnBtnEl = returnBtn;
    this.iframeEl = iframe;
    this.embedPortalHost?.destroy();
    this.embedPortalHost = new ChromeEmbedPortalHost(
      this.win,
      containerEl,
      iframe,
      (status) => {
        if (this.destroyed || !this.iframeReady) {
          return;
        }
        this.postToIframe({
          channel: IPC_CHANNEL,
          instanceId: this.instanceId,
          type: "EMBED_STATUS",
          payload: status,
        });
      },
      nativeEditorEl,
    );
    this.iframeReady = false;
    return true;
  }

  private updateVisibility(): void {
    if (!this.nativeEditorEl || !this.iframeEl || !this.hostBarEl) {
      return;
    }
    if (this.useNativeEditor) {
      this.iframeEl.style.display = "none";
      this.embedPortalHost?.setVisible(false);
      this.hostBarEl.style.display = "flex";
      this.nativeEditorEl.style.display = "";
    } else {
      this.nativeEditorEl.style.display = "none";
      this.hostBarEl.style.display = "none";
      this.iframeEl.style.display = "";
      this.embedPortalHost?.setVisible(true);
    }
  }

  private supportsRemoteEmbedPortals(): boolean {
    if (this.embedPortalHost) {
      return this.embedPortalHost.isSupported();
    }
    const doc = this.win.document as unknown as {
      createXULElement?: (tag: string) => Element;
    };
    return typeof doc.createXULElement === "function";
  }

  clearEmbedPortals(): void {
    this.embedPortalHost?.clear();
  }

  private syncEmbedPortals(embeds: EmbedPortalSlot[]): void {
    if (this.destroyed || this.useNativeEditor) {
      return;
    }
    this.embedPortalHost?.sync(embeds);
  }

  private sendNoteLoad(item: Zotero.Item): void {
    const numericId = typeof item.id === "number" ? item.id : 0;
    const readOnly = !this.isItemEditable(item);
    const dbHtml = item.getNote() || "";
    const liveStandaloneHtml =
      numericId > 0 ? getLatestStandaloneHtmlForNote(numericId) : null;
    const rawHtml = liveStandaloneHtml ?? dbHtml;
    this.currentLoadedNoteId = numericId;
    this.currentNoteDeleted = Boolean(item.deleted);
    this.lastLoadedReadOnly = readOnly;
    this.lastLoadedHtml = rawHtml;
    if (numericId > 0) {
      // Clear cached hash so returning from Native edits or restoring previous Markdown always persists
      this.lastPersistedHashByNoteId.delete(numericId);
      this.lastPersistedHtmlByNoteId.set(numericId, dbHtml);
    }
    const i18nBundle = getEditorI18nBundle();
    const message: HostToIframeMessage = {
      channel: IPC_CHANNEL,
      instanceId: this.instanceId,
      type: "NOTE_LOAD",
      payload: {
        noteId: numericId,
        html: rawHtml,
        readOnly,
        theme: this.getCurrentTheme(),
        surfaceColors: sampleZoteroSurfaceColors(this.win),
        settings: readPluginSettings(),
        embedPortalSupported: this.supportsRemoteEmbedPortals(),
        locale: i18nBundle.locale,
        i18n: i18nBundle.messages,
      },
    };
    this.loadSeq += 1;
    this.pendingLoadMessage = message;
    if (this.iframeReady) {
      this.lastSentLoadSeq = this.loadSeq;
      this.postToIframe(message);
      this.consumePendingTemplateIfReady();
    }
  }

  private persistNoteHtml(
    noteId: number,
    html: string,
    rawHash: string,
    capturedItem?: Zotero.Item | null,
  ): Promise<{ ok: boolean; savedNoteId?: number }> {
    const run = async (): Promise<{ ok: boolean; savedNoteId?: number }> => {
      const effectiveId =
        capturedItem &&
        typeof capturedItem.id === "number" &&
        capturedItem.id > 0
          ? capturedItem.id
          : noteId;
      if (
        rawHash &&
        effectiveId > 0 &&
        this.lastPersistedHashByNoteId.get(effectiveId) === rawHash
      ) {
        return {
          ok: true,
          savedNoteId: effectiveId,
        };
      }
      try {
        let targetItem: Zotero.Item | null = null;
        if (capturedItem && (noteId === 0 || capturedItem.id === noteId)) {
          targetItem = capturedItem;
        } else if (
          this.currentItem &&
          ((noteId > 0 && this.currentItem.id === noteId) ||
            (noteId === 0 &&
              (!this.currentItem.id || this.currentLoadedNoteId === 0)))
        ) {
          targetItem = this.currentItem;
        } else if (noteId > 0) {
          const fetched = await Zotero.Items.getAsync(noteId);
          targetItem = fetched || null;
        }

        if (
          targetItem &&
          targetItem.isNote() &&
          targetItem.isEditable() &&
          !targetItem.deleted
        ) {
          const wasUnsaved = !targetItem.id;
          const changed = targetItem.setNote(html);
          if (changed || wasUnsaved) {
            const trackId =
              typeof targetItem.id === "number" && targetItem.id > 0
                ? targetItem.id
                : noteId;
            let saveOk = false;
            if (trackId > 0) {
              this.inFlightSaveNoteIds.add(trackId);
              beginNoteSyncSave(trackId, this.instanceId, html, rawHash);
            }
            try {
              await targetItem.saveTx();
              saveOk = true;
            } finally {
              if (trackId > 0) {
                this.inFlightSaveNoteIds.delete(trackId);
                endNoteSyncSave(trackId, this.instanceId, saveOk);
              }
            }
          }
          await this.cleanupOrphanNoteImages(targetItem, html);
          const persistedId =
            typeof targetItem.id === "number" ? targetItem.id : noteId;
          if (persistedId > 0) {
            if (this.currentItem === targetItem) {
              this.currentLoadedNoteId = persistedId;
              this.lastLoadedHtml = html;
            }
            this.lastPersistedHtmlByNoteId.set(persistedId, html);
            if (rawHash) {
              this.lastPersistedHashByNoteId.set(persistedId, rawHash);
            }
            publishLocalNoteEdit({
              noteId: persistedId,
              html,
              rawHash,
              originInstanceId: this.instanceId,
              kind: "saved",
            });
          }
          if (
            this.pendingDraft?.noteId === noteId &&
            this.pendingDraft?.rawHash === rawHash
          ) {
            this.pendingDraft = null;
          }
          return {
            ok: true,
            savedNoteId:
              typeof targetItem.id === "number" ? targetItem.id : undefined,
          };
        }
      } catch (err) {
        ztoolkit.log("Failed to save note", err);
      }
      return { ok: false };
    };

    const task = this.saveChain.then(run, run);
    this.saveChain = task.then(
      () => undefined,
      () => undefined,
    );
    this.inFlightSaves.add(task);
    void task.finally(() => {
      this.inFlightSaves.delete(task);
    });
    return task;
  }

  /**
   * Applies live peer-window or remote Zotero Sync updates into an open Prism
   * Notes editor without losing scroll position or echoing self-saves (REQ-13, REQ-17).
   */
  handlePeerNoteUpdate(update: PeerNoteUpdate): void {
    const { noteId, html, revisionHash, originInstanceId, kind } = update;
    if (
      this.destroyed ||
      this.useNativeEditor ||
      !this.iframeReady ||
      !this.currentItem ||
      this.currentLoadedNoteId !== noteId ||
      this.inFlightSaveNoteIds.has(noteId)
    ) {
      return;
    }
    try {
      const freshItem = Zotero.Items.get(noteId);
      if (freshItem && freshItem.isNote?.()) {
        this.currentItem = freshItem;
      }
      if (
        !this.pendingDraft &&
        html === this.lastLoadedHtml &&
        (kind === "draft" ||
          html === this.lastPersistedHtmlByNoteId.get(noteId))
      ) {
        return;
      }
      this.pendingDraft = null;
      this.lastLoadedHtml = html;
      if (kind !== "draft") {
        this.lastPersistedHtmlByNoteId.set(noteId, html);
      }
      this.lastPersistedHashByNoteId.delete(noteId);
      this.postToIframe({
        channel: IPC_CHANNEL,
        instanceId: this.instanceId,
        type: "NOTE_EXTERNAL_UPDATE",
        payload: {
          noteId,
          html,
          revisionHash,
          originInstanceId,
          kind,
        },
      });
    } catch (err) {
      ztoolkit.log(`Failed to apply peer note sync update for ${noteId}`, err);
    }
  }

  handleNoteDeleted(noteId: number, reason: NoteDeletionReason): void {
    if (
      this.destroyed ||
      this.useNativeEditor ||
      this.currentLoadedNoteId !== noteId
    ) {
      return;
    }
    this.currentNoteDeleted = true;
    this.pendingDraft = null;
    if (!this.iframeReady) {
      return;
    }
    this.postToIframe({
      channel: IPC_CHANNEL,
      instanceId: this.instanceId,
      type: "NOTE_DELETED",
      payload: { noteId, reason },
    });
  }

  handleNoteRestored(noteId: number, html: string): void {
    if (
      this.destroyed ||
      this.useNativeEditor ||
      this.currentLoadedNoteId !== noteId
    ) {
      return;
    }
    this.currentNoteDeleted = false;
    const freshItem = Zotero.Items.get(noteId);
    if (freshItem && freshItem.isNote?.()) {
      this.currentItem = freshItem;
    }
    this.lastLoadedHtml = html;
    this.lastPersistedHtmlByNoteId.set(noteId, html);
    this.lastPersistedHashByNoteId.delete(noteId);
    if (!this.iframeReady) {
      return;
    }
    this.postToIframe({
      channel: IPC_CHANNEL,
      instanceId: this.instanceId,
      type: "NOTE_RESTORED",
      payload: {
        noteId,
        html,
        readOnly: this.currentItem
          ? !this.isItemEditable(this.currentItem)
          : false,
      },
    });
  }

  private flushPendingDraft(): void {
    if (this.currentNoteDeleted) {
      this.pendingDraft = null;
      return;
    }
    const draft = this.pendingDraft;
    if (
      !draft ||
      (draft.noteId > 0 &&
        this.lastPersistedHashByNoteId.get(draft.noteId) === draft.rawHash)
    ) {
      return;
    }
    this.pendingDraft = null;
    void this.persistNoteHtml(
      draft.noteId,
      draft.html,
      draft.rawHash,
      draft.itemRef,
    );
  }

  private postToIframe(message: HostToIframeMessage): void {
    const contentWin = this.iframeEl?.contentWindow;
    if (!contentWin) {
      return;
    }
    contentWin.postMessage(message, "*");
  }

  private async openZoteroDeepLink(uri: string): Promise<void> {
    await openZoteroDeepLinkShared(uri, {
      contextNoteItem: this.currentItem,
      onToast: (toast) => {
        if (!this.destroyed && this.iframeReady) {
          this.postToIframe({
            channel: IPC_CHANNEL,
            instanceId: this.instanceId,
            type: "HOST_TOAST",
            payload: {
              message: toast.message,
              tone: toast.tone,
              durationMs: 3800,
            },
          });
        }
      },
    });
  }

  private async resolveNoteImageAttachment(
    attachmentKey: string,
  ): Promise<string | null> {
    if (!this.currentItem || !/^[A-Za-z0-9]{4,32}$/.test(attachmentKey)) {
      return null;
    }
    try {
      const itemsApi = Zotero.Items as unknown as {
        getByLibraryAndKeyAsync?: (
          libId: number,
          itemKey: string,
        ) => Promise<Zotero.Item | false | null>;
        getByLibraryAndKey?: (
          libId: number,
          itemKey: string,
        ) => Zotero.Item | false | null;
      };
      const attachment =
        typeof itemsApi.getByLibraryAndKeyAsync === "function"
          ? await itemsApi.getByLibraryAndKeyAsync(
              this.currentItem.libraryID,
              attachmentKey,
            )
          : itemsApi.getByLibraryAndKey?.(
              this.currentItem.libraryID,
              attachmentKey,
            );
      if (
        !attachment ||
        !attachment.isAttachment() ||
        attachment.parentID !== this.currentItem.id
      ) {
        return null;
      }

      let filePath = await attachment.getFilePathAsync();
      if (!filePath) {
        // 1. Zotero 7/8 embedded note-image helper (downloads missing note images)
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
            await notesApi.ensureEmbeddedImagesAreAvailable(this.currentItem);
            filePath = await attachment.getFilePathAsync();
          } catch (dlErr) {
            ztoolkit.log("ensureEmbeddedImagesAreAvailable failed", dlErr);
          }
        }
      }
      if (!filePath) {
        // 2. Zotero WebDAV & Zotero File Storage on-demand downloader ("Download files as needed")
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

      let bytes: Uint8Array | null = null;
      const ioUtils = (
        globalThis as unknown as {
          IOUtils?: { read?: (path: string) => Promise<Uint8Array> };
        }
      ).IOUtils;
      if (typeof ioUtils?.read === "function") {
        bytes = await ioUtils.read(filePath);
      } else {
        const osFile = (
          globalThis as unknown as {
            OS?: {
              File?: {
                read?: (
                  path: string,
                  options?: Record<string, never>,
                ) => Promise<Uint8Array>;
              };
            };
          }
        ).OS?.File;
        if (typeof osFile?.read === "function") {
          bytes = await osFile.read(filePath, {});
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
      const b64 = this.win.btoa(binary);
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
   * Stores a pasted or dropped image binary using Zotero's native embedded
   * note-image mechanism (`Zotero.Attachments.importEmbeddedImage` with
   * `LINK_MODE_EMBEDDED_IMAGE = 4`), ensuring seamless Zotero Sync support.
   */
  private async storeImageAttachment(
    noteId: number,
    mimeType: AllowedEmbeddedImageMime,
    bytesBase64: string,
  ): Promise<{
    ok: boolean;
    attachmentKey?: string;
    imageSrc: string;
    savedNoteId?: number;
    error?: string;
  }> {
    try {
      let targetItem: Zotero.Item | null = null;
      if (
        this.currentItem &&
        ((noteId > 0 && this.currentItem.id === noteId) ||
          (noteId === 0 &&
            (!this.currentItem.id || this.currentLoadedNoteId === 0)))
      ) {
        targetItem = this.currentItem;
      } else if (noteId > 0) {
        const fetched = await Zotero.Items.getAsync(noteId);
        targetItem = fetched || null;
      } else if (this.currentItem) {
        targetItem = this.currentItem;
      }

      if (
        !targetItem ||
        !targetItem.isNote() ||
        !targetItem.isEditable() ||
        targetItem.deleted
      ) {
        return {
          ok: false,
          imageSrc: "",
          error: "Active note is read-only or unavailable.",
        };
      }

      // Brand-new notes must be persisted first so Zotero assigns a real parentItemID
      if (!targetItem.id) {
        await targetItem.saveTx();
        if (this.currentItem === targetItem && targetItem.id > 0) {
          this.currentLoadedNoteId = targetItem.id;
        }
      }

      const binary = this.win.atob(bytesBase64);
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

      const BlobCtor = this.win.Blob ?? Blob;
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

      // Guard newly imported image against concurrent auto-save orphan sweeps
      // until the iframe's Markdown reference has been persisted into SQLite.
      this.pendingImportedImageKeys.add(attachmentKey);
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
   * REQ-07 AC3: Cleans up unreferenced embedded note-image child attachments
   * (`LINK_MODE_EMBEDDED_IMAGE = 4`) on save without throwing broken-resource errors.
   */
  private async cleanupOrphanNoteImages(
    noteItem: Zotero.Item,
    savedHtml: string,
  ): Promise<void> {
    if (!noteItem.id || !noteItem.isEditable() || noteItem.deleted) {
      return;
    }
    try {
      const referencedKeys = extractReferencedNoteImageKeys(savedHtml);
      for (const key of referencedKeys) {
        this.pendingImportedImageKeys.delete(key);
      }

      const getAttachments = (
        noteItem as unknown as { getAttachments?: () => number[] }
      ).getAttachments;
      const attachmentIds =
        typeof getAttachments === "function"
          ? getAttachments.call(noteItem)
          : [];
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
        if (
          key &&
          !referencedKeys.has(key) &&
          !this.pendingImportedImageKeys.has(key)
        ) {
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

  private async dispatchIframeMessage(
    message: IframeToHostMessage,
  ): Promise<void> {
    switch (message.type) {
      case "EDITOR_READY": {
        this.iframeReady = true;
        if (this.pendingLoadMessage && this.lastSentLoadSeq !== this.loadSeq) {
          this.lastSentLoadSeq = this.loadSeq;
          this.postToIframe(this.pendingLoadMessage);
        }
        this.consumePendingTemplateIfReady();
        if (this.pendingFocus) {
          this.pendingFocus = false;
          this.focusEditor();
        }
        break;
      }
      case "NOTE_DRAFT": {
        if (this.currentNoteDeleted) {
          break;
        }
        const matchedItem =
          this.currentItem &&
          (message.payload.noteId === 0 ||
            this.currentItem.id === message.payload.noteId ||
            this.currentLoadedNoteId === message.payload.noteId)
            ? this.currentItem
            : null;
        this.pendingDraft = {
          noteId: message.payload.noteId,
          itemRef: matchedItem,
          html: message.payload.html,
          rawHash: message.payload.rawHash,
        };
        const effectiveDraftNoteId =
          message.payload.noteId > 0
            ? message.payload.noteId
            : typeof matchedItem?.id === "number" && matchedItem.id > 0
              ? matchedItem.id
              : 0;
        if (effectiveDraftNoteId > 0) {
          publishLocalNoteEdit({
            noteId: effectiveDraftNoteId,
            html: message.payload.html,
            rawHash: message.payload.rawHash,
            originInstanceId: this.instanceId,
            kind: "draft",
          });
        }
        break;
      }
      case "NOTE_SAVE": {
        const { noteId, html, rawHash } = message.payload;
        const capturedItem =
          this.currentItem &&
          (noteId === 0 ||
            this.currentItem.id === noteId ||
            this.currentLoadedNoteId === noteId)
            ? this.currentItem
            : null;
        const savePromise = this.persistNoteHtml(
          noteId,
          html,
          rawHash,
          capturedItem,
        );
        // Resolve flushSync() once the save is enqueued in `inFlightSaves`
        this.resolveFlushWaiters();
        const result = await savePromise;
        this.postToIframe({
          channel: IPC_CHANNEL,
          instanceId: this.instanceId,
          type: "NOTE_SAVE_ACK",
          payload: {
            noteId,
            savedNoteId: result.savedNoteId,
            rawHash,
            ok: result.ok,
          },
        });
        break;
      }
      case "NOTE_FLUSH_ACK": {
        this.resolveFlushWaiters();
        break;
      }
      case "OPEN_EXTERNAL_URL": {
        try {
          Zotero.launchURL(message.payload.url);
        } catch (err) {
          ztoolkit.log("Failed to launch external URL", err);
        }
        break;
      }
      case "OPEN_ZOTERO_URI": {
        await this.openZoteroDeepLink(message.payload.uri);
        break;
      }
      case "RESOLVE_NOTE_IMAGE": {
        const { requestId, attachmentKey } = message.payload;
        const dataUrl = await this.resolveNoteImageAttachment(attachmentKey);
        if (!this.destroyed && this.iframeReady) {
          this.postToIframe({
            channel: IPC_CHANNEL,
            instanceId: this.instanceId,
            type: "NOTE_IMAGE_RESOLVED",
            payload: {
              requestId,
              attachmentKey,
              dataUrl,
            },
          });
        }
        break;
      }
      case "RESOLVE_PDF_ANNOTATIONS": {
        const { requestId, noteId, annotations } = message.payload;
        let targetItem: Zotero.Item | null = null;
        if (
          this.currentItem &&
          ((noteId > 0 && this.currentItem.id === noteId) ||
            (noteId === 0 &&
              (!this.currentItem.id || this.currentLoadedNoteId === 0)))
        ) {
          targetItem = this.currentItem;
        } else if (noteId > 0) {
          targetItem = (await Zotero.Items.getAsync(noteId)) || null;
        } else if (this.currentItem) {
          targetItem = this.currentItem;
        }
        const resolved = await resolveDroppedPdfAnnotations(
          this.win,
          targetItem,
          annotations,
          this.pendingImportedImageKeys,
        );
        if (
          resolved.savedNoteId &&
          this.currentItem &&
          this.currentItem === targetItem &&
          this.currentLoadedNoteId === 0
        ) {
          this.currentLoadedNoteId = resolved.savedNoteId;
        }
        if (!this.destroyed && this.iframeReady) {
          this.postToIframe({
            channel: IPC_CHANNEL,
            instanceId: this.instanceId,
            type: "PDF_ANNOTATIONS_RESOLVED",
            payload: {
              requestId,
              annotations: resolved.annotations,
              savedNoteId: resolved.savedNoteId,
            },
          });
        }
        break;
      }
      case "EMBED_SYNC": {
        this.syncEmbedPortals(message.payload.embeds);
        break;
      }
      case "FETCH_LINK_PREVIEW": {
        const { requestId, url } = message.payload;
        const preview = await fetchLinkPreview(url);
        if (!this.destroyed && this.iframeReady) {
          this.postToIframe({
            channel: IPC_CHANNEL,
            instanceId: this.instanceId,
            type: "LINK_PREVIEW_RESPONSE",
            payload: {
              requestId,
              url,
              preview,
            },
          });
        }
        break;
      }
      case "SWITCH_TO_NATIVE_EDITOR": {
        // 1. Persist any actual Prism edits into Zotero SQLite before showing Native Editor
        //    (Untouched legacy notes have isDirty === false, so flushSync writes nothing!)
        await this.flushSync();
        if (this.destroyed) {
          break;
        }
        // Snapshot the Prism lossless envelope before Native ProseMirror loads so
        // viewing without edits leaves SQLite 100% untouched, and real Native edits
        // retain `.zotero-mdnote-raw` for lossless Diff/Restore on return.
        this.preNativeEnvelope = extractPrismNoteEnvelope(
          this.currentItem?.getNote?.() ?? "",
        );
        this.nativeBaselineHtml = null;
        this.nativeUserEdited = false;

        // Remember per-note Native preference so switching to another note stays in Prism
        if (
          this.currentItem &&
          typeof this.currentItem.id === "number" &&
          this.currentItem.id > 0
        ) {
          this.setNativePreferred(this.currentItem.id, true);
        }
        // 2. Permanently silence the old hidden ProseMirror instance while re-initializing
        //    so its `uninit()` cannot clobber the note before fresh Native HTML loads.
        this.permanentlySilenceEditorInstance(
          this.noteEditorEl._editorInstance,
        );
        this.setNativeSavingDisabled(true);
        this.useNativeEditor = true;
        this.updateVisibility();
        try {
          if (this.origInitEditor) {
            await this.origInitEditor.call(this.noteEditorEl, null, true);
          } else if (typeof this.noteEditorEl.initEditor === "function") {
            await this.noteEditorEl.initEditor(null, true);
          }
        } catch (err) {
          ztoolkit.log("Failed to refresh Native note editor on switch", err);
        }
        if (!this.destroyed && this.useNativeEditor) {
          const freshEi = this.noteEditorEl._editorInstance;
          const baseline = this.readNativeEditorData(freshEi, false);
          this.nativeBaselineHtml =
            typeof baseline?.html === "string" ? baseline.html : null;
          this.releaseNativeSavingGuard();
        }
        break;
      }
      case "OPEN_PDF_ANNOTATION": {
        await this.openZoteroDeepLink(message.payload.uri);
        break;
      }
      case "STORE_IMAGE_ATTACHMENT": {
        const { requestId, noteId, mimeType, bytesBase64 } = message.payload;
        const result = await this.storeImageAttachment(
          noteId,
          mimeType,
          bytesBase64,
        );
        if (!this.destroyed && this.iframeReady) {
          this.postToIframe({
            channel: IPC_CHANNEL,
            instanceId: this.instanceId,
            type: "STORE_IMAGE_RESPONSE",
            payload: {
              requestId,
              ok: result.ok,
              imageSrc: result.imageSrc,
              attachmentKey: result.attachmentKey,
              savedNoteId: result.savedNoteId,
              error: result.error,
            },
          });
        }
        break;
      }
      case "REQUEST_TEMPLATE_LIST": {
        if (!this.destroyed && this.iframeReady) {
          const pool = getTemplatePool();
          this.postToIframe({
            channel: IPC_CHANNEL,
            instanceId: this.instanceId,
            type: "TEMPLATE_LIST_RESPONSE",
            payload: {
              requestId: message.payload.requestId,
              templates: pool.templates,
              defaultNewNoteTemplateId: pool.defaultNewNoteTemplateId,
            },
          });
        }
        break;
      }
      case "OPEN_TEMPLATE_GALLERY": {
        openTemplateGalleryWindow({
          parentWindow: this.win,
          mode: "insert",
          selectedTemplateId: message.payload.selectedTemplateId,
          contextItem: extractZoteroItemMetadata(this.currentItem),
          onUseTemplate: async (template) => {
            if (!this.insertTemplate(template)) {
              await applyTemplateToActiveOrNewNote(template);
            }
          },
        });
        break;
      }
      case "INSERT_TEMPLATE_BY_ID": {
        const template = getTemplateById(message.payload.templateId);
        if (template) {
          this.insertTemplate(
            template,
            null,
            message.payload.ensureBlockBoundary ?? true,
          );
        }
        break;
      }
      case "SAVE_NOTE_AS_TEMPLATE": {
        try {
          const { template } = createTemplate({
            name: message.payload.name,
            category: message.payload.category,
            description: message.payload.description,
            content: message.payload.content,
          });
          this.postToIframe({
            channel: IPC_CHANNEL,
            instanceId: this.instanceId,
            type: "SAVE_NOTE_AS_TEMPLATE_RESPONSE",
            payload: {
              requestId: message.payload.requestId,
              ok: true,
              template,
            },
          });
        } catch (err) {
          this.postToIframe({
            channel: IPC_CHANNEL,
            instanceId: this.instanceId,
            type: "SAVE_NOTE_AS_TEMPLATE_RESPONSE",
            payload: {
              requestId: message.payload.requestId,
              ok: false,
              error:
                err instanceof Error ? err.message : "Failed to save template.",
            },
          });
        }
        break;
      }
      case "OPEN_STANDALONE_WINDOW": {
        await this.flushSync();
        let targetItem: Zotero.Item | null = null;
        if (
          this.currentItem &&
          this.currentItem.isNote?.() &&
          (message.payload.noteId === 0 ||
            this.currentItem.id === message.payload.noteId ||
            this.currentLoadedNoteId === message.payload.noteId)
        ) {
          targetItem = this.currentItem;
        } else if (message.payload.noteId > 0) {
          const fetched = await Zotero.Items.getAsync(message.payload.noteId);
          targetItem = fetched || null;
        }
        if (targetItem && targetItem.isNote?.() && !targetItem.deleted) {
          const initialHtml =
            this.pendingDraft?.html ?? targetItem.getNote?.() ?? "";
          await openStandaloneNoteWindow(targetItem, { initialHtml });
          if (
            this.currentItem === targetItem &&
            typeof targetItem.id === "number" &&
            targetItem.id > 0 &&
            this.currentLoadedNoteId === 0
          ) {
            this.currentLoadedNoteId = targetItem.id;
            if (!this.destroyed && this.iframeReady) {
              this.postToIframe({
                channel: IPC_CHANNEL,
                instanceId: this.instanceId,
                type: "NOTE_SAVE_ACK",
                payload: {
                  noteId: 0,
                  savedNoteId: targetItem.id,
                  rawHash: "",
                  ok: true,
                },
              });
            }
          }
        }
        break;
      }
      case "EXPORT_NOTE_MARKDOWN": {
        const status = await exportMarkdownWithFilePicker(
          this.win,
          message.payload.title,
          message.payload.markdown,
        );
        if (!this.destroyed && this.iframeReady) {
          this.postToIframe({
            channel: IPC_CHANNEL,
            instanceId: this.instanceId,
            type: "EXPORT_NOTE_MARKDOWN_RESULT",
            payload: {
              noteId: message.payload.noteId,
              status,
            },
          });
        }
        break;
      }
      case "EXPORT_NOTE": {
        const fetchedItem =
          message.payload.noteId > 0
            ? Zotero.Items.get(message.payload.noteId)
            : false;
        const noteItem =
          this.currentItem && this.currentItem.id === message.payload.noteId
            ? this.currentItem
            : fetchedItem || this.currentItem || null;
        const outcome = await executeNoteExport({
          win: this.win,
          noteItem,
          format: message.payload.format,
          title: message.payload.title,
          markdown: message.payload.markdown,
          renderedHtml: message.payload.renderedHtml,
          hasMath: message.payload.hasMath,
          options: {
            includeYamlFrontmatter: message.payload.includeYamlFrontmatter,
            keepZoteroDeepLinks: message.payload.keepZoteroDeepLinks,
          },
          showToast: false,
        });
        if (!this.destroyed && this.iframeReady) {
          this.postToIframe({
            channel: IPC_CHANNEL,
            instanceId: this.instanceId,
            type: "EXPORT_NOTE_RESULT",
            payload: {
              requestId: message.payload.requestId,
              noteId: message.payload.noteId,
              format: outcome.format,
              status: outcome.status,
              fileName: outcome.fileName,
              assetCount: outcome.assetCount,
              message: outcome.message,
            },
          });
        }
        break;
      }
      case "EXPORT_OPTIONS_UPDATE": {
        saveMarkdownExportOptions({
          includeYamlFrontmatter: message.payload.includeYamlFrontmatter,
          keepZoteroDeepLinks: message.payload.keepZoteroDeepLinks,
        });
        break;
      }
      case "RENDER_EXPORT_RESPONSE":
        break;
      case "WINDOW_TITLE_UPDATE": {
        try {
          const winType =
            this.win.document?.documentElement?.getAttribute("windowtype");
          if (winType === "zotero:note" && message.payload.title.trim()) {
            this.win.document.title = message.payload.title.trim();
          }
        } catch {
          // Ignore window title update issues
        }
        break;
      }
      case "CLOSE_STANDALONE_WINDOW":
      case "STANDALONE_LAYOUT_UPDATE":
        break;
    }
  }
}

/**
 * Window-level manager that hooks Zotero's `<note-editor>` custom element prototype
 * so Prism Notes intercepts EVERY note editor instance in that window:
 * - PDF Reader Context Pane ("Item Notes" -> Add Item Note / open existing note)
 * - Library tab right-hand Item Pane
 * - Standalone Note tabs
 * - Pop-out Note windows (`note.xhtml`)
 */
export class NoteEditorHostManager {
  private win: Window;
  private bindings = new Map<NoteEditorElement, NoteEditorBinding>();
  private nativeEditorNoteIds = new Set<number>();
  private noteEditorProto: NoteEditorElement | null = null;
  private origItemDesc: PropertyDescriptor | undefined;
  private origModeDesc: PropertyDescriptor | undefined;
  private origDestroy: (() => void) | null = null;
  private origFocus: (() => Promise<void>) | null = null;

  private itemPane: _ZoteroTypes.ItemPane | null = null;
  private origRenderItemPane: ((item: Zotero.Item) => true) | null = null;
  private origRenderMessage: (() => boolean) | null = null;

  private patchedZoteroPane: {
    viewItems?: (
      items: Zotero.Item[],
      event?: Event,
      options?: Record<string, unknown>,
    ) => Promise<void> | void;
  } | null = null;
  private origViewItems:
    | ((
        items: Zotero.Item[],
        event?: Event,
        options?: Record<string, unknown>,
      ) => Promise<void> | void)
    | null = null;

  private stopThemeObserver: (() => void) | null = null;
  private stopAppearanceObserver: (() => void) | null = null;
  private stopLocaleObserver: (() => void) | null = null;
  private stylesheetEl: HTMLLinkElement | null = null;
  private patchRafId: number | null = null;
  private destroyed = false;

  constructor(win: Window) {
    this.win = win;
  }

  private handleThemeChange = (): void => {
    const theme = detectZoteroTheme(this.win);
    const surfaceColors = sampleZoteroSurfaceColors(this.win);
    for (const binding of this.bindings.values()) {
      binding.updateTheme(theme, surfaceColors);
    }
  };

  private handleLocaleChange = (): void => {
    const theme = detectZoteroTheme(this.win);
    const surfaceColors = sampleZoteroSurfaceColors(this.win);
    for (const binding of this.bindings.values()) {
      binding.refreshHostBannerLocale();
      binding.updateTheme(theme, surfaceColors);
    }
  };

  private handleAppearanceChange = (): void => {
    const settings = readPluginSettings();
    for (const binding of this.bindings.values()) {
      binding.updateSettings(settings);
    }
  };

  private handleWindowUnload = (): void => {
    this.flushAll();
  };

  attach(): void {
    const doc = this.win.document;

    // Ensure Fluent l10n & plugin stylesheet are present even in pop-out note windows
    const mozXul = (
      this.win as unknown as {
        MozXULElement?: { insertFTLIfNeeded?: (path: string) => void };
      }
    ).MozXULElement;
    mozXul?.insertFTLIfNeeded?.(`${addon.data.config.addonRef}-mainWindow.ftl`);

    const existingStylesheet = doc.querySelector(
      `link[href="chrome://${addon.data.config.addonRef}/content/zoteroPane.css"]`,
    ) as HTMLLinkElement | null;
    if (existingStylesheet) {
      this.stylesheetEl = existingStylesheet;
    } else {
      const link = doc.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "link",
      ) as unknown as HTMLLinkElement;
      link.rel = "stylesheet";
      link.type = "text/css";
      link.href = `chrome://${addon.data.config.addonRef}/content/zoteroPane.css`;
      doc.documentElement?.appendChild(link);
      this.stylesheetEl = link;
    }

    this.patchNoteEditorElement();
    this.patchItemPaneFlushes();
    this.patchDoubleClickStandaloneLaunch();

    this.stopThemeObserver = observeZoteroThemeChanges(
      this.win,
      this.handleThemeChange,
    );
    this.stopAppearanceObserver = observeAppearanceSettingsChanges(
      this.handleAppearanceChange,
    );
    this.stopLocaleObserver = onLocaleChange(this.handleLocaleChange);
    this.win.addEventListener("beforeunload", this.handleWindowUnload);
    this.win.addEventListener("unload", this.handleWindowUnload);

    // Upgrade any <note-editor> elements that already have an open note
    const existingEditors = Array.from(
      doc.querySelectorAll("note-editor"),
    ) as unknown as NoteEditorElement[];
    existingEditors.forEach((editorEl) => {
      if (editorEl.item?.isNote() && editorEl.mode !== "merge") {
        this.handleNoteItemAssigned(editorEl, editorEl.item);
      }
    });
  }

  detach(options?: { isWindowUnload?: boolean }): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;

    if (this.patchRafId !== null) {
      this.win.cancelAnimationFrame?.(this.patchRafId);
      this.patchRafId = null;
    }

    this.win.removeEventListener("beforeunload", this.handleWindowUnload);
    this.win.removeEventListener("unload", this.handleWindowUnload);

    this.stopThemeObserver?.();
    this.stopThemeObserver = null;
    this.stopAppearanceObserver?.();
    this.stopAppearanceObserver = null;
    this.stopLocaleObserver?.();
    this.stopLocaleObserver = null;

    const appShuttingDown = Boolean(
      (
        Services as unknown as {
          startup?: { shuttingDown?: boolean };
        }
      )?.startup?.shuttingDown,
    );
    const restoreNativeForUninstall =
      !options?.isWindowUnload && !appShuttingDown && !this.win.closed;

    for (const binding of this.bindings.values()) {
      binding.destroy({ restoreNativeForUninstall });
    }
    this.bindings.clear();
    this.nativeEditorNoteIds.clear();

    if (this.noteEditorProto) {
      if (this.origItemDesc) {
        Object.defineProperty(this.noteEditorProto, "item", this.origItemDesc);
      }
      if (this.origModeDesc) {
        Object.defineProperty(this.noteEditorProto, "mode", this.origModeDesc);
      }
      if (this.origDestroy) {
        this.noteEditorProto.destroy = this.origDestroy;
      }
      if (this.origFocus) {
        this.noteEditorProto.focus = this.origFocus;
      }
      this.noteEditorProto = null;
    }

    if (this.itemPane) {
      if (this.origRenderItemPane) {
        this.itemPane.renderItemPane = this.origRenderItemPane;
      }
      if (this.origRenderMessage) {
        this.itemPane.renderMessage = this.origRenderMessage;
      }
      this.itemPane = null;
    }

    if (this.patchedZoteroPane && this.origViewItems) {
      this.patchedZoteroPane.viewItems = this.origViewItems;
      this.patchedZoteroPane = null;
      this.origViewItems = null;
    }

    this.stylesheetEl?.remove();
    this.stylesheetEl = null;

    if (!options?.isWindowUnload && !this.win.closed) {
      try {
        const ftlHref = `${addon.data.config.addonRef}-mainWindow.ftl`;
        Array.from(
          this.win.document?.querySelectorAll(
            `link[rel="localization"][href="${ftlHref}"]`,
          ) ?? [],
        ).forEach((el) => {
          (el as Element).remove();
        });
      } catch {
        // Ignore document teardown errors
      }
    }
  }

  /**
   * REQ-14 AC1(c): When `openStandaloneOnDoubleClick` is enabled in Preferences,
   * double-clicking (or pressing Enter on) a note item in Zotero's library tree
   * launches Prism Notes' Typora-style standalone window instead of Zotero's
   * default note tab/window. Non-note items pass through untouched.
   */
  private patchDoubleClickStandaloneLaunch(): void {
    const zp = (
      this.win as unknown as {
        ZoteroPane?: {
          viewItems?: (
            items: Zotero.Item[],
            event?: Event,
            options?: Record<string, unknown>,
          ) => Promise<void> | void;
        };
      }
    ).ZoteroPane;
    if (!zp || typeof zp.viewItems !== "function") {
      return;
    }
    this.patchedZoteroPane = zp;
    this.origViewItems = zp.viewItems;
    const origViewItems = zp.viewItems;
    const isDestroyed = (): boolean => this.destroyed;
    zp.viewItems = async function (
      items: Zotero.Item[],
      event?: Event,
      options?: Record<string, unknown>,
    ) {
      if (
        !isDestroyed() &&
        Boolean(getPref("openStandaloneOnDoubleClick")) &&
        Array.isArray(items) &&
        items.length > 0
      ) {
        const noteItems: Zotero.Item[] = [];
        const otherItems: Zotero.Item[] = [];
        for (const item of items) {
          if (item && item.isNote?.() && !item.deleted) {
            noteItems.push(item);
          } else {
            otherItems.push(item);
          }
        }
        if (noteItems.length > 0) {
          for (const note of noteItems) {
            const initialHtml = getLatestHtmlForNoteItem(note);
            await openStandaloneNoteWindow(note, { initialHtml });
          }
          if (otherItems.length === 0) {
            return;
          }
          return origViewItems.call(this, otherItems, event, options);
        }
      }
      return origViewItems.call(this, items, event, options);
    };
  }

  private patchNoteEditorElement(): void {
    const NoteEditorCtor = this.win.customElements?.get("note-editor") as
      { prototype: NoteEditorElement } | undefined;

    if (!NoteEditorCtor?.prototype) {
      ztoolkit.log(
        "note-editor custom element not registered yet; retrying on next frame",
      );
      this.patchRafId = this.win.requestAnimationFrame(() => {
        this.patchRafId = null;
        if (!this.destroyed) {
          this.patchNoteEditorElement();
        }
      });
      return;
    }

    const proto = NoteEditorCtor.prototype;
    const origItemDesc = Object.getOwnPropertyDescriptor(proto, "item");
    if (!origItemDesc?.set) {
      ztoolkit.log("Unable to locate note-editor item setter");
      return;
    }

    this.noteEditorProto = proto;
    this.origItemDesc = origItemDesc;
    this.origModeDesc = Object.getOwnPropertyDescriptor(proto, "mode");
    this.origDestroy = proto.destroy;
    this.origFocus = proto.focus;

    const onItemAssigned = this.handleNoteItemAssigned.bind(this);
    const onModeAssigned = this.handleNoteModeAssigned.bind(this);
    const onUnbind = this.unbindEditor.bind(this);
    const onFocusIfActive = this.focusIfActive.bind(this);

    Object.defineProperty(proto, "item", {
      configurable: true,
      enumerable: origItemDesc.enumerable,
      get: origItemDesc.get,
      set(this: NoteEditorElement, val: Zotero.Item | null) {
        origItemDesc.set?.call(this, val);
        onItemAssigned(this, val);
      },
    });

    const origModeDesc = this.origModeDesc;
    if (origModeDesc?.set) {
      Object.defineProperty(proto, "mode", {
        configurable: true,
        enumerable: origModeDesc.enumerable,
        get: origModeDesc.get,
        set(this: NoteEditorElement, val: string) {
          origModeDesc.set?.call(this, val);
          onModeAssigned(this);
        },
      });
    }

    const origDestroy = this.origDestroy;
    proto.destroy = function (this: NoteEditorElement) {
      onUnbind(this);
      return origDestroy.call(this);
    };

    const origFocus = this.origFocus;
    proto.focus = async function (this: NoteEditorElement) {
      if (onFocusIfActive(this)) {
        return;
      }
      return origFocus.call(this);
    };
  }

  private patchItemPaneFlushes(): void {
    const itemPane = this.win.document.getElementById(
      "zotero-item-pane",
    ) as _ZoteroTypes.ItemPane | null;
    if (!itemPane) {
      return;
    }

    this.itemPane = itemPane;
    this.origRenderItemPane = itemPane.renderItemPane.bind(itemPane);
    this.origRenderMessage = itemPane.renderMessage.bind(itemPane);

    itemPane.renderItemPane = (item: Zotero.Item) => {
      this.flushAll();
      if (!item || !item.isNote()) {
        this.clearAllEmbedPortals();
      }
      return this.origRenderItemPane ? this.origRenderItemPane(item) : true;
    };

    itemPane.renderMessage = () => {
      this.flushAll();
      this.clearAllEmbedPortals();
      return this.origRenderMessage ? this.origRenderMessage() : true;
    };
  }

  private clearAllEmbedPortals(): void {
    for (const binding of this.bindings.values()) {
      binding.clearEmbedPortals();
    }
  }

  private handleNoteItemAssigned(
    editorEl: NoteEditorElement,
    item: Zotero.Item | null,
  ): void {
    if (this.destroyed || editorEl.mode === "merge") {
      return;
    }
    if (!item || !item.isNote()) {
      this.bindings.get(editorEl)?.flush();
      return;
    }

    let binding = this.bindings.get(editorEl);
    if (!binding) {
      binding = new NoteEditorBinding(
        this.win,
        editorEl,
        (noteId) => this.nativeEditorNoteIds.has(noteId),
        (noteId, enabled) => {
          if (enabled) {
            this.nativeEditorNoteIds.add(noteId);
          } else {
            this.nativeEditorNoteIds.delete(noteId);
          }
        },
      );
      this.bindings.set(editorEl, binding);
    }
    binding.setItem(item);
  }

  private handleNoteModeAssigned(editorEl: NoteEditorElement): void {
    if (this.destroyed) {
      return;
    }
    this.bindings.get(editorEl)?.handleModeChanged();
  }

  private unbindEditor(editorEl: NoteEditorElement): void {
    const binding = this.bindings.get(editorEl);
    if (binding) {
      binding.destroy({ restoreNativeForUninstall: false });
      this.bindings.delete(editorEl);
    }
  }

  private focusIfActive(editorEl: NoteEditorElement): boolean {
    const binding = this.bindings.get(editorEl);
    return binding ? binding.focusEditor() : false;
  }

  getActiveEditableBinding(): NoteEditorBinding | null {
    for (const binding of this.bindings.values()) {
      if (binding.canAcceptTemplateInsert()) {
        return binding;
      }
    }
    return null;
  }

  insertTemplateIntoActiveEditor(template: NoteTemplate): boolean {
    const binding = this.getActiveEditableBinding();
    return binding ? binding.insertTemplate(template) : false;
  }

  consumePendingTemplateForNoteId(noteId: number): void {
    for (const binding of this.bindings.values()) {
      if (binding.getCurrentItem()?.id === noteId) {
        binding.consumePendingTemplateIfReady();
      }
    }
  }

  getLiveHtmlForNoteId(noteId: number): string | null {
    for (const binding of this.bindings.values()) {
      if (binding.getCurrentItem()?.id === noteId) {
        const snapshot =
          binding.getLiveUnsavedHtmlSnapshot() ??
          binding.getPendingDraftHtmlForNoteId(noteId);
        if (snapshot !== null) {
          return snapshot;
        }
      }
    }
    return null;
  }

  flushAll(): void {
    for (const binding of this.bindings.values()) {
      void binding.flushSync();
    }
  }

  async flushAllSync(): Promise<void> {
    await Promise.allSettled(
      Array.from(this.bindings.values()).map((binding) => binding.flushSync()),
    );
  }
}

export interface CreateNoteFromTemplateOptions {
  /** Explicit parent bibliographic item for creating a child note. */
  parentItem?: Zotero.Item | null;
  /** Force creating a standalone note rather than attaching to the selected item. */
  standaloneOnly?: boolean;
  /** Keep the user inside the active PDF Reader tab by opening the note in Zotero's ContextPane. */
  preferReaderNotesPane?: boolean;
}

/**
 * Returns bibliographic metadata for the currently active context:
 * 1. If an editable Prism Notes editor is open on a child note, uses its parent paper.
 * 2. Otherwise checks the currently selected item in Zotero's active library pane.
 * Returns `null` when working on a standalone note or with no bibliographic item selected.
 */
export function getActiveContextItemMetadata(): ItemMetadataContext | null {
  for (const [hostWin, host] of addon.data.noteHosts.entries()) {
    if (!hostWin.closed) {
      const binding = host.getActiveEditableBinding();
      if (binding) {
        return extractZoteroItemMetadata(binding.getCurrentItem());
      }
    }
  }
  try {
    const zp = Zotero.getActiveZoteroPane?.() as
      { getSelectedItems?: () => Zotero.Item[] } | undefined;
    const firstSelected = zp?.getSelectedItems?.()?.[0] ?? null;
    return extractZoteroItemMetadata(firstSelected);
  } catch {
    return null;
  }
}

/**
 * Creates a brand-new Zotero note (attached to `parentItem` or the currently
 * selected regular item, or standalone in the active library/collection),
 * queues `template` for immediate application upon editor load, opens the
 * new note in Zotero (staying in the PDF Reader sidebar when triggered there),
 * and focuses the target window.
 */
export async function createNoteFromTemplate(
  template: NoteTemplate,
  options: CreateNoteFromTemplateOptions = {},
): Promise<boolean> {
  try {
    const mainWin = Zotero.getMainWindow?.() as
      | (Window & {
          ZoteroPane?: {
            getSelectedLibraryID?: () => number;
            getSelectedCollection?: () => { id: number } | false | null;
            getSelectedItems?: () => Zotero.Item[];
            selectItems?: (ids: number[]) => Promise<boolean> | boolean;
          };
          Zotero_Tabs?: {
            selectedID?: string;
            select?: (id: string) => void;
          };
          ZoteroContextPane?: {
            item?: Zotero.Item | null;
            updateAddToNote?: () => void;
            context?: {
              _getNotesContext?: (libraryID: number) => {
                _setPinnedNote?: (item: Zotero.Item) => void;
                _updateNotesList?: (force?: boolean) => void;
              } | null;
              _getCurrentNotesContext?: () => {
                _setPinnedNote?: (item: Zotero.Item) => void;
                _updateNotesList?: (force?: boolean) => void;
              } | null;
            };
          };
        })
      | null
      | undefined;
    const zp =
      (Zotero.getActiveZoteroPane?.() as
        | {
            getSelectedLibraryID?: () => number;
            getSelectedCollection?: () => { id: number } | false | null;
            getSelectedItems?: () => Zotero.Item[];
            selectItems?: (ids: number[]) => Promise<boolean> | boolean;
          }
        | undefined) ?? mainWin?.ZoteroPane;

    // Resolve the item open in the active PDF Reader tab (if any) so creating a
    // templated note from the PDF Reader Notes pane always targets the open paper
    // rather than a stale selection in the background Library tab.
    let activeReaderItem: Zotero.Item | null = null;
    const selectedTabId = mainWin?.Zotero_Tabs?.selectedID;
    if (
      options.preferReaderNotesPane &&
      selectedTabId &&
      selectedTabId !== "zotero-pane"
    ) {
      if (mainWin?.ZoteroContextPane?.item) {
        activeReaderItem = mainWin.ZoteroContextPane.item;
      } else {
        try {
          const readerApi = (
            Zotero as unknown as {
              Reader?: {
                getByTabID?: (tabID: string) => { itemID?: number } | null;
              };
            }
          ).Reader;
          const readerItemId = readerApi?.getByTabID?.(selectedTabId)?.itemID;
          if (typeof readerItemId === "number" && readerItemId > 0) {
            activeReaderItem = Zotero.Items.get(readerItemId) || null;
          }
        } catch {
          // Fall back to Library pane selection below
        }
      }
    }

    let libraryID =
      activeReaderItem?.libraryID ??
      zp?.getSelectedLibraryID?.() ??
      Zotero.Libraries.userLibraryID;
    let parentItemID: number | null = null;
    let resolvedParentItem: Zotero.Item | null = null;

    if (!options.standaloneOnly) {
      const candidateItem =
        options.parentItem ??
        activeReaderItem ??
        zp?.getSelectedItems?.()?.[0] ??
        null;
      resolvedParentItem = resolveParentBibliographicItem(candidateItem);
      if (resolvedParentItem && resolvedParentItem.id) {
        libraryID = resolvedParentItem.libraryID;
        parentItemID = resolvedParentItem.id;
      }
    }

    const note = new Zotero.Item("note");
    note.libraryID = libraryID;
    if (parentItemID) {
      note.parentID = parentItemID;
    } else {
      const col = zp?.getSelectedCollection?.();
      if (col && typeof col.id === "number") {
        note.addToCollection(col.id);
      }
    }

    explicitTemplateNoteItems.add(note);
    creatingExplicitTemplateDepth += 1;
    try {
      await note.saveTx();
    } finally {
      creatingExplicitTemplateDepth = Math.max(
        0,
        creatingExplicitTemplateDepth - 1,
      );
    }

    if (typeof note.id === "number" && note.id > 0) {
      recentlyAddedEmptyNoteIds.delete(note.id);
      pendingTemplateByNoteId.set(note.id, {
        template,
        parentItem: resolvedParentItem,
      });

      // If Zotero bound the note synchronously during saveTx(), trigger immediately
      for (const [hostWin, host] of addon.data.noteHosts.entries()) {
        if (!hostWin.closed) {
          host.consumePendingTemplateForNoteId(note.id);
        }
      }

      // When triggered from the PDF Reader's Notes sidebar, open the note right
      // inside that sidebar instead of yanking the user back to the Library tab.
      let openedInReaderPane = false;
      if (
        options.preferReaderNotesPane &&
        mainWin?.Zotero_Tabs?.selectedID &&
        mainWin.Zotero_Tabs.selectedID !== "zotero-pane"
      ) {
        try {
          const notesContext =
            mainWin.ZoteroContextPane?.context?._getNotesContext?.(
              note.libraryID,
            ) ??
            mainWin.ZoteroContextPane?.context?._getCurrentNotesContext?.();
          if (typeof notesContext?._setPinnedNote === "function") {
            notesContext._setPinnedNote(note);
            mainWin.ZoteroContextPane?.updateAddToNote?.();
            notesContext._updateNotesList?.();
            openedInReaderPane = true;
          }
        } catch (err) {
          ztoolkit.log("Failed to open templated note in Reader pane", err);
        }
      }

      if (!openedInReaderPane) {
        mainWin?.Zotero_Tabs?.select?.("zotero-pane");
        if (typeof zp?.selectItems === "function") {
          await zp.selectItems([note.id]);
        }
      }
      try {
        mainWin?.focus();
      } catch {
        // Ignore OS focus restrictions
      }
      return true;
    }
  } catch (err) {
    ztoolkit.log("Failed to create note from template", err);
  }
  return false;
}

/**
 * Applies a chosen template directly to the active editable Prism Notes editor
 * if one is open; otherwise creates a brand-new note (attached to the currently
 * selected Zotero item or standalone in the active library/collection), opens
 * it in Zotero, and applies the template automatically upon load.
 */
export function getLatestHtmlForNoteItem(noteItem: Zotero.Item): string {
  const noteId = typeof noteItem.id === "number" ? noteItem.id : 0;
  if (noteId > 0) {
    const standaloneHtml = getLatestStandaloneHtmlForNote(noteId);
    if (standaloneHtml !== null) {
      return standaloneHtml;
    }
    for (const [hostWin, host] of addon.data.noteHosts.entries()) {
      if (!hostWin.closed) {
        const liveHtml = host.getLiveHtmlForNoteId(noteId);
        if (liveHtml !== null) {
          return liveHtml;
        }
      }
    }
  }
  return noteItem.getNote?.() ?? "";
}

export async function applyTemplateToActiveOrNewNote(
  template: NoteTemplate,
): Promise<boolean> {
  // 1. Prefer inserting directly into an already-open editable Prism Notes editor
  for (const [hostWin, host] of addon.data.noteHosts.entries()) {
    if (!hostWin.closed && host.insertTemplateIntoActiveEditor(template)) {
      try {
        hostWin.focus();
      } catch {
        // Ignore OS focus restrictions
      }
      return true;
    }
  }

  // 2. No editable note is currently open -> create a new Zotero note and apply the template
  return createNoteFromTemplate(template);
}
