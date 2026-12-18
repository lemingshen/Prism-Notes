import {
  IPC_CHANNEL,
  isIframeToHostMessage,
  type HostToIframeMessage,
  type IframeToHostMessage,
} from "../shared/ipc";
import {
  STANDALONE_WINDOW_DEFAULTS,
  clampSidebarWidth,
  clampWindowDimensions,
  createStandaloneWindowRegistry,
  formatStandaloneWindowTitle,
  parseOptionalCoordPref,
  resolveNextStandaloneWindowPlacement,
  type DisplayBounds,
  type OpenWindowAnchor,
  type PersistedSidebarLayout,
  type PersistedWindowGeometry,
  type StandaloneSessionHandle,
} from "../shared/standaloneWindowRegistry";
import { renderTemplate } from "../shared/templateEngine";
import type { NoteTemplate } from "../shared/types";
import { getEditorI18nBundle, onLocaleChange } from "../utils/locale";
import { getPref, setPref } from "../utils/prefs";
import { ChromeEmbedPortalHost } from "./embedPortalHost";
import { extractZoteroItemMetadata } from "./itemMetadata";
import { fetchLinkPreview } from "./linkPreview";
import {
  cleanupOrphanNoteImages,
  getNoteDisplayMetadata,
  getNoteParentItem,
  isNoteItemEditable,
  observeAppearanceSettingsChanges,
  openExternalHttpUrl,
  openZoteroDeepLink,
  readPluginSettings,
  resolveNoteImageDataUrl,
  storeNoteImageAttachment,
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

interface PendingDraft {
  noteId: number;
  html: string;
  rawHash: string;
}

interface StandaloneWindowSession extends StandaloneSessionHandle {
  instanceId: string;
  win: Window;
  iframeEl: HTMLIFrameElement | null;
  embedPortalHost: ChromeEmbedPortalHost | null;
  attachedContentWin: Window | null;
  detachDropBridge: (() => void) | null;
  iframeReady: boolean;
  disposed: boolean;
  initialized: boolean;
  isNoteDeleted: boolean;
  deletedReason: NoteDeletionReason;
  noteItem: Zotero.Item;
  parentTitle: string;
  lastLoadedHtml: string;
  lastPersistedHtml: string;
  lastPersistedHash: string;
  inFlightSave: boolean;
  pendingDraft: PendingDraft | null;
  pendingImportedImageKeys: Set<string>;
  saveChain: Promise<void>;
  inFlightSaves: Set<Promise<unknown>>;
  unregisterSyncParticipant: (() => void) | null;
  notifyWindowLoaded(loadedWin: Window): void;
  pushThemeUpdate(): void;
  pushSettingsUpdate(): void;
  persistGeometryIfPending(): void;
  flushSync(): Promise<void>;
  flushImmediate(): void;
  cleanup(): void;
  close(): void;
}

const WINDOW_GEOMETRY_SAVE_DEBOUNCE_MS = 280;

interface GeckoScreen {
  GetAvailRectDisplayPix?: (
    left: { value?: number },
    top: { value?: number },
    width: { value?: number },
    height: { value?: number },
  ) => void;
}

interface GeckoScreenManager {
  primaryScreen?: GeckoScreen | null;
  screenForRect?: (
    left: number,
    top: number,
    width: number,
    height: number,
  ) => GeckoScreen | null;
}

const registry = createStandaloneWindowRegistry<StandaloneWindowSession>();
const pendingLoadByWindow = new Map<Window, StandaloneWindowSession>();

let sessionSeq = 0;
let stopAppearanceObserver: (() => void) | null = null;
let stopThemeObserver: (() => void) | null = null;
let stopLocaleObserver: (() => void) | null = null;

function createStandaloneInstanceId(noteId: number): string {
  sessionSeq += 1;
  const randomPart = Math.random().toString(36).slice(2, 10);
  return `standalone-${noteId}-${Date.now().toString(36)}-${sessionSeq}-${randomPart}`;
}

function getThemeSourceWindow(fallbackWin: Window): Window {
  const mainWin = Zotero.getMainWindow?.() as Window | null | undefined;
  if (mainWin && !mainWin.closed) {
    return mainWin;
  }
  return fallbackWin;
}

function resolveTemplateForNote(
  noteItem: Zotero.Item,
  template: NoteTemplate,
): { markdown: string; cursorOffset?: number } {
  const parentItem = getNoteParentItem(noteItem);
  const metadata = parentItem ? extractZoteroItemMetadata(parentItem) : null;
  const fallbackRaw = getPref("standaloneVariableFallback");
  const standaloneFallback = typeof fallbackRaw === "string" ? fallbackRaw : "";
  return renderTemplate(template, {
    item: metadata,
    standaloneFallback,
    keepEmptyConditionalLabels: !metadata,
  });
}

function ensureGlobalObservers(): void {
  if (!stopAppearanceObserver) {
    stopAppearanceObserver = observeAppearanceSettingsChanges(() => {
      for (const session of registry.getAll()) {
        session.pushSettingsUpdate();
      }
    });
  }
  if (!stopThemeObserver) {
    const mainWin = Zotero.getMainWindow?.() as Window | null | undefined;
    const themeWin =
      mainWin && !mainWin.closed
        ? mainWin
        : (registry.getAll()[0]?.win ?? null);
    if (themeWin) {
      stopThemeObserver = observeZoteroThemeChanges(themeWin, () => {
        for (const session of registry.getAll()) {
          session.pushThemeUpdate();
        }
      });
    }
  }
  if (!stopLocaleObserver) {
    stopLocaleObserver = onLocaleChange(() => {
      for (const session of registry.getAll()) {
        session.pushThemeUpdate();
      }
    });
  }
}

function teardownGlobalObserversIfIdle(): void {
  if (registry.size() > 0) {
    return;
  }
  stopAppearanceObserver?.();
  stopAppearanceObserver = null;
  stopThemeObserver?.();
  stopThemeObserver = null;
  stopLocaleObserver?.();
  stopLocaleObserver = null;
}

function getCssToDesktopScale(win: Window): number {
  const dpr = Number(win.devicePixelRatio);
  const desktopScale = Number(
    (win as Window & { desktopToDeviceScale?: number }).desktopToDeviceScale,
  );
  if (
    Number.isFinite(dpr) &&
    dpr > 0 &&
    Number.isFinite(desktopScale) &&
    desktopScale > 0
  ) {
    return dpr / desktopScale;
  }
  return 1;
}

function readDisplayBoundsFromGeckoScreen(
  screen: GeckoScreen | null | undefined,
): DisplayBounds | null {
  if (!screen || typeof screen.GetAvailRectDisplayPix !== "function") {
    return null;
  }
  try {
    const left: { value?: number } = {};
    const top: { value?: number } = {};
    const width: { value?: number } = {};
    const height: { value?: number } = {};
    screen.GetAvailRectDisplayPix(left, top, width, height);
    const availLeft = Number(left.value);
    const availTop = Number(top.value);
    const availWidth = Number(width.value);
    const availHeight = Number(height.value);
    if (
      Number.isFinite(availLeft) &&
      Number.isFinite(availTop) &&
      Number.isFinite(availWidth) &&
      Number.isFinite(availHeight) &&
      availWidth > 0 &&
      availHeight > 0
    ) {
      return {
        availLeft: Math.round(availLeft),
        availTop: Math.round(availTop),
        availWidth: Math.round(availWidth),
        availHeight: Math.round(availHeight),
      };
    }
  } catch {
    // Ignore Gecko screen query failures
  }
  return null;
}

function readDisplayBoundsFromWindowScreen(
  win: Window | null | undefined,
): DisplayBounds | null {
  if (!win || win.closed) {
    return null;
  }
  try {
    const screen = win.screen as Screen & {
      availLeft?: number;
      availTop?: number;
    };
    if (!screen) {
      return null;
    }
    const scale = getCssToDesktopScale(win);
    const availLeft = (Number(screen.availLeft) || 0) * scale;
    const availTop = (Number(screen.availTop) || 0) * scale;
    const availWidth = Number(screen.availWidth) * scale;
    const availHeight = Number(screen.availHeight) * scale;
    if (
      Number.isFinite(availLeft) &&
      Number.isFinite(availTop) &&
      Number.isFinite(availWidth) &&
      Number.isFinite(availHeight) &&
      availWidth > 0 &&
      availHeight > 0
    ) {
      return {
        availLeft: Math.round(availLeft),
        availTop: Math.round(availTop),
        availWidth: Math.round(availWidth),
        availHeight: Math.round(availHeight),
      };
    }
  } catch {
    // Ignore dead window screen reads
  }
  return null;
}

function readConnectedDisplays(
  probeRects: ReadonlyArray<{
    x: number;
    y: number;
    width: number;
    height: number;
  }>,
  fallbackWin?: Window | null,
): DisplayBounds[] {
  const displays: DisplayBounds[] = [];
  const seenKeys = new Set<string>();
  const pushUnique = (bounds: DisplayBounds | null): void => {
    if (!bounds) {
      return;
    }
    const key = `${bounds.availLeft},${bounds.availTop},${bounds.availWidth},${bounds.availHeight}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      displays.push(bounds);
    }
  };

  if (typeof Components !== "undefined") {
    try {
      const cc = Components.classes as unknown as Record<
        string,
        { getService?: (iface: unknown) => unknown } | undefined
      >;
      const ci = Components.interfaces as unknown as {
        nsIScreenManager?: unknown;
      };
      const screenManager = ci?.nsIScreenManager
        ? (cc?.["@mozilla.org/gfx/screenmanager;1"]?.getService?.(
            ci.nsIScreenManager,
          ) as GeckoScreenManager | undefined)
        : undefined;
      if (screenManager) {
        // Primary display is always index 0 so off-screen recovery centers on it
        pushUnique(
          readDisplayBoundsFromGeckoScreen(screenManager.primaryScreen),
        );
        if (typeof screenManager.screenForRect === "function") {
          for (const rect of probeRects) {
            try {
              const matchedScreen = screenManager.screenForRect(
                Math.round(rect.x),
                Math.round(rect.y),
                Math.max(1, Math.round(rect.width)),
                Math.max(1, Math.round(rect.height)),
              );
              pushUnique(readDisplayBoundsFromGeckoScreen(matchedScreen));
            } catch {
              // Ignore invalid probe rect
            }
          }
        }
      }
    } catch {
      // Fall back to window.screen below
    }
  }

  if (displays.length === 0) {
    pushUnique(readDisplayBoundsFromWindowScreen(fallbackWin));
  }
  return displays;
}

function readPersistedWindowGeometry(): PersistedWindowGeometry {
  try {
    const dims = clampWindowDimensions(
      getPref("standaloneWindowWidth"),
      getPref("standaloneWindowHeight"),
    );
    const x = parseOptionalCoordPref(getPref("standaloneWindowX"));
    const y = parseOptionalCoordPref(getPref("standaloneWindowY"));
    return {
      width: dims.width,
      height: dims.height,
      x,
      y,
    };
  } catch {
    return {
      width: STANDALONE_WINDOW_DEFAULTS.width,
      height: STANDALONE_WINDOW_DEFAULTS.height,
      x: null,
      y: null,
    };
  }
}

function savePersistedWindowGeometry(win: Window): void {
  if (!win || win.closed) {
    return;
  }
  try {
    // Skip minimized (2) or OS fullscreen (4) states so normal windowed bounds stay intact
    const windowState = (win as Window & { windowState?: number }).windowState;
    if (windowState === 2 || windowState === 4) {
      return;
    }

    const rawW =
      Number(win.innerWidth) > 0
        ? Number(win.innerWidth)
        : Number(win.outerWidth);
    const rawH =
      Number(win.innerHeight) > 0
        ? Number(win.innerHeight)
        : Number(win.outerHeight);
    if (
      !Number.isFinite(rawW) ||
      !Number.isFinite(rawH) ||
      rawW < 320 ||
      rawH < 240
    ) {
      return;
    }

    const dims = clampWindowDimensions(rawW, rawH);
    const scale = getCssToDesktopScale(win);
    const x = parseOptionalCoordPref(Number(win.screenX) * scale);
    const y = parseOptionalCoordPref(Number(win.screenY) * scale);

    setPref("standaloneWindowWidth", dims.width);
    setPref("standaloneWindowHeight", dims.height);
    if (x !== null && y !== null) {
      setPref("standaloneWindowX", String(x));
      setPref("standaloneWindowY", String(y));
    }
  } catch {
    // Ignore transient dead-window or pref write errors
  }
}

function readPersistedSidebarLayout(): PersistedSidebarLayout {
  try {
    const rawWidth = Number(getPref("standaloneSidebarWidth"));
    const collapsed = Boolean(getPref("standaloneSidebarCollapsed"));
    return {
      width: clampSidebarWidth(rawWidth),
      collapsed,
    };
  } catch {
    return {
      width: STANDALONE_WINDOW_DEFAULTS.sidebarWidth,
      collapsed: false,
    };
  }
}

function savePersistedSidebarLayout(width: number, collapsed: boolean): void {
  try {
    setPref("standaloneSidebarWidth", clampSidebarWidth(width));
    setPref("standaloneSidebarCollapsed", Boolean(collapsed));
  } catch {
    // Ignore preference write failures
  }
}

function buildWindowFeatures(openSessions: StandaloneWindowSession[]): string {
  for (const session of openSessions) {
    session.persistGeometryIfPending();
  }

  const savedGeometry = readPersistedWindowGeometry();
  const openAnchors: OpenWindowAnchor[] = [];
  const probeRects: Array<{
    x: number;
    y: number;
    width: number;
    height: number;
  }> = [];

  if (savedGeometry.x !== null && savedGeometry.y !== null) {
    probeRects.push({
      x: savedGeometry.x,
      y: savedGeometry.y,
      width: savedGeometry.width,
      height: savedGeometry.height,
    });
  }

  for (const session of openSessions) {
    const win = session.win;
    if (!win || win.closed) {
      continue;
    }
    try {
      const scale = getCssToDesktopScale(win);
      const x = parseOptionalCoordPref(Number(win.screenX) * scale);
      const y = parseOptionalCoordPref(Number(win.screenY) * scale);
      if (x === null || y === null) {
        continue;
      }
      const rawW =
        Number(win.innerWidth) > 0
          ? Number(win.innerWidth)
          : Number(win.outerWidth);
      const rawH =
        Number(win.innerHeight) > 0
          ? Number(win.innerHeight)
          : Number(win.outerHeight);
      const dims = clampWindowDimensions(rawW, rawH);
      const anchor: OpenWindowAnchor = {
        x,
        y,
        width: dims.width,
        height: dims.height,
      };
      openAnchors.push(anchor);
      probeRects.push(anchor);
    } catch {
      // Ignore closed/unreadable sibling window
    }
  }

  const mainWin = Zotero.getMainWindow?.() as Window | null | undefined;
  if (mainWin && !mainWin.closed) {
    try {
      const scale = getCssToDesktopScale(mainWin);
      const mx = parseOptionalCoordPref(Number(mainWin.screenX) * scale);
      const my = parseOptionalCoordPref(Number(mainWin.screenY) * scale);
      const mw = Number(mainWin.outerWidth) || STANDALONE_WINDOW_DEFAULTS.width;
      const mh =
        Number(mainWin.outerHeight) || STANDALONE_WINDOW_DEFAULTS.height;
      if (mx !== null && my !== null) {
        probeRects.push({ x: mx, y: my, width: mw, height: mh });
      }
    } catch {
      // Ignore main window geometry probe failure
    }
  }

  const fallbackWin =
    openSessions[openSessions.length - 1]?.win ??
    (mainWin && !mainWin.closed ? mainWin : null);
  const displays = readConnectedDisplays(probeRects, fallbackWin);

  const placement = resolveNextStandaloneWindowPlacement({
    savedGeometry,
    openAnchors,
    displays,
  });

  const baseFeatures = `chrome,resizable,dialog=no,width=${placement.width},height=${placement.height}`;
  if (placement.centerScreen || placement.x === null || placement.y === null) {
    return `${baseFeatures},centerscreen`;
  }
  return `${baseFeatures},left=${placement.x},top=${placement.y}`;
}

export interface OpenStandaloneNoteWindowOptions {
  /** Optional fresh HTML override (e.g. unsaved in-memory buffer from embedded pane) */
  initialHtml?: string;
}

/**
 * Opens a note in a Typora-style detached standalone window (REQ-14).
 * Re-opening an already-open note focuses its existing window instead of
 * spawning a duplicate (REQ-14 AC3).
 */
export async function openStandaloneNoteWindow(
  noteIdOrItem: number | Zotero.Item,
  options: OpenStandaloneNoteWindowOptions = {},
): Promise<boolean> {
  let noteItem: Zotero.Item | null = null;
  if (typeof noteIdOrItem === "number") {
    if (!Number.isFinite(noteIdOrItem) || noteIdOrItem <= 0) {
      return false;
    }
    const fetched = await Zotero.Items.getAsync(noteIdOrItem);
    noteItem = fetched || null;
  } else {
    noteItem = noteIdOrItem;
    if (!noteItem.id && noteItem.isNote?.() && noteItem.isEditable?.()) {
      try {
        await noteItem.saveTx();
      } catch (err) {
        ztoolkit.log(
          "Failed to persist unsaved note before opening standalone window",
          err,
        );
        return false;
      }
    }
  }

  if (!noteItem || !noteItem.id || !noteItem.isNote?.() || noteItem.deleted) {
    return false;
  }

  const noteId = noteItem.id;
  const existingSessions = registry.getAll();

  const result = registry.openOrFocus(noteId, () => {
    const windowUrl = `chrome://${addon.data.config.addonRef}/content/standaloneNote.xhtml`;
    const windowName = `prismnotes-standalone-${noteId}`;
    const features = buildWindowFeatures(existingSessions);

    let standaloneWin: Window | null = null;
    try {
      standaloneWin = Services.ww.openWindow(
        null as unknown as mozIDOMWindowProxy,
        windowUrl,
        windowName,
        features,
        null as unknown as nsISupports,
      ) as unknown as Window | null;
    } catch (err) {
      ztoolkit.log(
        `Failed to open standalone note window for note ${noteId}`,
        err,
      );
      return null;
    }

    if (!standaloneWin) {
      return null;
    }

    const instanceId = createStandaloneInstanceId(noteId);
    const displayMeta = getNoteDisplayMetadata(noteItem);
    const initialHtml =
      options.initialHtml !== undefined
        ? options.initialHtml
        : (noteItem.getNote?.() ?? "");

    const session: StandaloneWindowSession = {
      noteId,
      instanceId,
      win: standaloneWin,
      iframeEl: null,
      embedPortalHost: null,
      attachedContentWin: null,
      detachDropBridge: null,
      iframeReady: false,
      disposed: false,
      initialized: false,
      isNoteDeleted: false,
      deletedReason: "deleted",
      noteItem,
      parentTitle: displayMeta.parentTitle,
      lastLoadedHtml: initialHtml,
      lastPersistedHtml: initialHtml,
      lastPersistedHash: "",
      inFlightSave: false,
      pendingDraft: null,
      pendingImportedImageKeys: new Set<string>(),
      saveChain: Promise.resolve(),
      inFlightSaves: new Set<Promise<unknown>>(),
      unregisterSyncParticipant: null,
      isAlive() {
        return !session.disposed && !session.win.closed;
      },
      focus() {
        try {
          session.win.focus();
        } catch {
          // Ignore focus errors if OS blocks focus stealing
        }
        postToIframe({
          channel: IPC_CHANNEL,
          instanceId,
          type: "EDITOR_FOCUS",
          payload: {},
        });
      },
      notifyWindowLoaded: () => undefined,
      pushThemeUpdate: () => undefined,
      pushSettingsUpdate: () => undefined,
      persistGeometryIfPending: () => undefined,
      flushSync: async () => undefined,
      flushImmediate: () => undefined,
      cleanup: () => undefined,
      close() {
        const targetWin = session.win;
        if (session.initialized && !targetWin.closed) {
          savePersistedWindowGeometry(targetWin);
        }
        session.flushImmediate();
        session.cleanup();
        try {
          if (!targetWin.closed) {
            targetWin.close();
          }
        } catch {
          // Ignore close errors
        }
      },
    };

    const postToIframe = (message: HostToIframeMessage): void => {
      if (session.disposed || !session.iframeEl?.contentWindow) {
        return;
      }
      try {
        session.iframeEl.contentWindow.postMessage(message, "*");
      } catch {
        // Ignore dead iframe errors
      }
    };

    const updateOsWindowTitle = (title: string): void => {
      if (session.disposed || session.win.closed) {
        return;
      }
      try {
        const formatted = formatStandaloneWindowTitle(
          title,
          session.parentTitle,
        );
        if (session.win.document) {
          session.win.document.title = formatted;
        }
      } catch {
        // Ignore dead document title updates
      }
    };

    const persistNoteHtml = (
      html: string,
      rawHash: string,
    ): Promise<{ ok: boolean; savedNoteId?: number }> => {
      const run = async (): Promise<{ ok: boolean; savedNoteId?: number }> => {
        if (session.isNoteDeleted) {
          return { ok: false };
        }
        if (
          rawHash &&
          session.lastPersistedHash === rawHash &&
          session.lastPersistedHtml === html
        ) {
          return { ok: true, savedNoteId: noteId };
        }
        try {
          const fresh =
            (await Zotero.Items.getAsync(noteId)) || session.noteItem;
          if (!fresh || fresh.deleted || !isNoteItemEditable(fresh)) {
            return { ok: false };
          }
          session.noteItem = fresh;
          const prevPersistedHtml = session.lastPersistedHtml;
          const changed = fresh.setNote(html);
          if (changed) {
            session.inFlightSave = true;
            session.lastPersistedHtml = html;
            let saveOk = false;
            beginNoteSyncSave(noteId, instanceId, html, rawHash);
            try {
              await fresh.saveTx();
              saveOk = true;
            } catch (saveErr) {
              session.lastPersistedHtml = prevPersistedHtml;
              throw saveErr;
            } finally {
              session.inFlightSave = false;
              endNoteSyncSave(noteId, instanceId, saveOk);
            }
          }
          await cleanupOrphanNoteImages(
            fresh,
            html,
            session.pendingImportedImageKeys,
          );
          session.lastLoadedHtml = html;
          session.lastPersistedHtml = html;
          if (rawHash) {
            session.lastPersistedHash = rawHash;
          }
          if (session.pendingDraft?.rawHash === rawHash) {
            session.pendingDraft = null;
          }
          publishLocalNoteEdit({
            noteId,
            html,
            rawHash,
            originInstanceId: instanceId,
            kind: "saved",
          });
          return { ok: true, savedNoteId: noteId };
        } catch (err) {
          ztoolkit.log(`Failed to persist standalone note ${noteId}`, err);
          return { ok: false };
        }
      };

      const task = session.saveChain.then(run, run);
      session.saveChain = task.then(
        () => undefined,
        () => undefined,
      );
      session.inFlightSaves.add(task);
      void task.finally(() => {
        session.inFlightSaves.delete(task);
      });
      return task;
    };

    const pullSyncSnapshotFromIframe = (): boolean => {
      if (
        session.disposed ||
        session.isNoteDeleted ||
        !session.iframeReady ||
        !session.iframeEl
      ) {
        return false;
      }
      try {
        const contentWin = session.iframeEl.contentWindow as
          | (Window & {
              wrappedJSObject?: {
                __prismGetSyncSnapshot?: (consume?: boolean) => string | null;
              };
              __prismGetSyncSnapshot?: (consume?: boolean) => string | null;
            })
          | null;
        const getter =
          contentWin?.wrappedJSObject?.__prismGetSyncSnapshot ??
          contentWin?.__prismGetSyncSnapshot;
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
          typeof parsed.html === "string" &&
          typeof parsed.rawHash === "string"
        ) {
          session.pendingDraft = null;
          void persistNoteHtml(parsed.html, parsed.rawHash);
          return true;
        }
      } catch (err) {
        ztoolkit.log(
          "Failed to pull sync snapshot from standalone window",
          err,
        );
      }
      return false;
    };

    const flushPendingDraft = (): void => {
      if (session.isNoteDeleted) {
        session.pendingDraft = null;
        return;
      }
      const draft = session.pendingDraft;
      if (!draft) {
        return;
      }
      session.pendingDraft = null;
      void persistNoteHtml(draft.html, draft.rawHash);
    };

    const sendNoteLoad = (): void => {
      if (session.disposed || !session.iframeReady) {
        return;
      }
      const freshItem = Zotero.Items.get(noteId) || session.noteItem;
      if (freshItem && freshItem.isNote?.()) {
        session.noteItem = freshItem;
      }
      const meta = getNoteDisplayMetadata(session.noteItem);
      session.parentTitle = meta.parentTitle;
      const html =
        session.pendingDraft?.html ??
        session.noteItem.getNote?.() ??
        session.lastLoadedHtml;
      session.lastLoadedHtml = html;
      session.lastPersistedHtml = html;
      session.lastPersistedHash = "";
      updateOsWindowTitle(meta.noteTitle);

      const themeWin = getThemeSourceWindow(session.win);
      const sidebarLayout = readPersistedSidebarLayout();
      const i18nBundle = getEditorI18nBundle();
      postToIframe({
        channel: IPC_CHANNEL,
        instanceId,
        type: "NOTE_LOAD",
        payload: {
          noteId,
          html,
          readOnly: !isNoteItemEditable(session.noteItem),
          theme: detectZoteroTheme(themeWin),
          surfaceColors: sampleZoteroSurfaceColors(themeWin),
          settings: readPluginSettings(),
          embedPortalSupported: Boolean(session.embedPortalHost?.isSupported()),
          windowMode: "standalone",
          noteTitle: meta.noteTitle,
          parentTitle: meta.parentTitle,
          sidebarWidth: sidebarLayout.width,
          sidebarCollapsed: sidebarLayout.collapsed,
          locale: i18nBundle.locale,
          i18n: i18nBundle.messages,
        },
      });
      if (session.isNoteDeleted) {
        postToIframe({
          channel: IPC_CHANNEL,
          instanceId,
          type: "NOTE_DELETED",
          payload: { noteId, reason: session.deletedReason },
        });
      }
    };

    session.pushThemeUpdate = (): void => {
      if (session.disposed || !session.iframeReady) {
        return;
      }
      const themeWin = getThemeSourceWindow(session.win);
      const i18nBundle = getEditorI18nBundle();
      postToIframe({
        channel: IPC_CHANNEL,
        instanceId,
        type: "THEME_UPDATE",
        payload: {
          theme: detectZoteroTheme(themeWin),
          surfaceColors: sampleZoteroSurfaceColors(themeWin),
          locale: i18nBundle.locale,
          i18n: i18nBundle.messages,
        },
      });
    };

    session.pushSettingsUpdate = (): void => {
      if (session.disposed || !session.iframeReady) {
        return;
      }
      postToIframe({
        channel: IPC_CHANNEL,
        instanceId,
        type: "SETTINGS_UPDATE",
        payload: {
          settings: readPluginSettings(),
        },
      });
    };

    const handlePeerNoteUpdate = (update: PeerNoteUpdate): void => {
      if (session.disposed || !session.iframeReady || session.inFlightSave) {
        return;
      }
      try {
        const freshItem = Zotero.Items.get(noteId);
        if (freshItem && freshItem.isNote?.()) {
          session.noteItem = freshItem;
        }
        if (
          !session.pendingDraft &&
          update.html === session.lastLoadedHtml &&
          (update.kind === "draft" || update.html === session.lastPersistedHtml)
        ) {
          return;
        }
        session.pendingDraft = null;
        session.lastLoadedHtml = update.html;
        if (update.kind !== "draft") {
          session.lastPersistedHtml = update.html;
        }
        session.lastPersistedHash = "";
        postToIframe({
          channel: IPC_CHANNEL,
          instanceId,
          type: "NOTE_EXTERNAL_UPDATE",
          payload: {
            noteId,
            html: update.html,
            revisionHash: update.revisionHash,
            originInstanceId: update.originInstanceId,
            kind: update.kind,
          },
        });
      } catch (err) {
        ztoolkit.log(
          `Failed to propagate peer edit to standalone window ${noteId}`,
          err,
        );
      }
    };

    const handleNoteDeleted = (
      deletedNoteId: number,
      reason: NoteDeletionReason,
    ): void => {
      session.isNoteDeleted = true;
      session.deletedReason = reason;
      session.pendingDraft = null;
      if (session.disposed || !session.iframeReady) {
        return;
      }
      postToIframe({
        channel: IPC_CHANNEL,
        instanceId,
        type: "NOTE_DELETED",
        payload: { noteId: deletedNoteId, reason },
      });
    };

    const handleNoteRestored = (restoredNoteId: number, html: string): void => {
      session.isNoteDeleted = false;
      const freshItem = Zotero.Items.get(restoredNoteId);
      if (freshItem && freshItem.isNote?.()) {
        session.noteItem = freshItem;
      }
      session.lastLoadedHtml = html;
      session.lastPersistedHtml = html;
      session.lastPersistedHash = "";
      if (session.disposed || !session.iframeReady) {
        return;
      }
      postToIframe({
        channel: IPC_CHANNEL,
        instanceId,
        type: "NOTE_RESTORED",
        payload: {
          noteId: restoredNoteId,
          html,
          readOnly: !isNoteItemEditable(session.noteItem),
        },
      });
    };

    session.unregisterSyncParticipant = registerNoteSyncParticipant({
      windowInstanceId: instanceId,
      getNoteId: () => (session.disposed ? null : noteId),
      onPeerNoteUpdate: handlePeerNoteUpdate,
      onNoteDeleted: handleNoteDeleted,
      onNoteRestored: handleNoteRestored,
    });

    session.flushImmediate = (): void => {
      if (session.isNoteDeleted) {
        session.pendingDraft = null;
        return;
      }
      if (!pullSyncSnapshotFromIframe()) {
        flushPendingDraft();
      }
    };

    session.flushSync = async (): Promise<void> => {
      session.flushImmediate();
      if (session.inFlightSaves.size > 0) {
        await Promise.allSettled(Array.from(session.inFlightSaves));
      }
    };

    const handleIframeMessage = async (
      message: IframeToHostMessage,
    ): Promise<void> => {
      if (session.disposed) {
        return;
      }
      switch (message.type) {
        case "EDITOR_READY": {
          session.iframeReady = true;
          sendNoteLoad();
          break;
        }
        case "NOTE_DRAFT": {
          if (session.isNoteDeleted) {
            break;
          }
          session.pendingDraft = {
            noteId: message.payload.noteId,
            html: message.payload.html,
            rawHash: message.payload.rawHash,
          };
          publishLocalNoteEdit({
            noteId,
            html: message.payload.html,
            rawHash: message.payload.rawHash,
            originInstanceId: instanceId,
            kind: "draft",
          });
          break;
        }
        case "NOTE_SAVE": {
          const { html, rawHash } = message.payload;
          const res = await persistNoteHtml(html, rawHash);
          postToIframe({
            channel: IPC_CHANNEL,
            instanceId,
            type: "NOTE_SAVE_ACK",
            payload: {
              noteId,
              savedNoteId: res.savedNoteId,
              rawHash,
              ok: res.ok,
            },
          });
          break;
        }
        case "WINDOW_TITLE_UPDATE": {
          if (message.payload.noteId === noteId) {
            updateOsWindowTitle(message.payload.title);
          }
          break;
        }
        case "OPEN_EXTERNAL_URL": {
          openExternalHttpUrl(message.payload.url);
          break;
        }
        case "OPEN_ZOTERO_URI":
        case "OPEN_PDF_ANNOTATION": {
          await openZoteroDeepLink(message.payload.uri, {
            contextNoteItem: session.noteItem,
            showReaderOverlayToast: true,
            onToast: (toast) => {
              if (!session.disposed && session.iframeReady) {
                postToIframe({
                  channel: IPC_CHANNEL,
                  instanceId,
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
          break;
        }
        case "RESOLVE_NOTE_IMAGE": {
          const dataUrl = await resolveNoteImageDataUrl(
            session.win,
            session.noteItem,
            message.payload.attachmentKey,
          );
          postToIframe({
            channel: IPC_CHANNEL,
            instanceId,
            type: "NOTE_IMAGE_RESOLVED",
            payload: {
              requestId: message.payload.requestId,
              attachmentKey: message.payload.attachmentKey,
              dataUrl,
            },
          });
          break;
        }
        case "RESOLVE_PDF_ANNOTATIONS": {
          const freshItem =
            (await Zotero.Items.getAsync(noteId)) || session.noteItem;
          if (freshItem && freshItem.isNote?.()) {
            session.noteItem = freshItem;
          }
          const resolved = await resolveDroppedPdfAnnotations(
            session.win,
            session.noteItem,
            message.payload.annotations,
            session.pendingImportedImageKeys,
          );
          if (!session.disposed && session.iframeReady) {
            postToIframe({
              channel: IPC_CHANNEL,
              instanceId,
              type: "PDF_ANNOTATIONS_RESOLVED",
              payload: {
                requestId: message.payload.requestId,
                annotations: resolved.annotations,
                savedNoteId: resolved.savedNoteId,
              },
            });
          }
          break;
        }
        case "STORE_IMAGE_ATTACHMENT": {
          const res = await storeNoteImageAttachment(
            session.win,
            session.noteItem,
            message.payload.mimeType,
            message.payload.bytesBase64,
            session.pendingImportedImageKeys,
          );
          postToIframe({
            channel: IPC_CHANNEL,
            instanceId,
            type: "STORE_IMAGE_RESPONSE",
            payload: {
              requestId: message.payload.requestId,
              ok: res.ok,
              imageSrc: res.imageSrc,
              attachmentKey: res.attachmentKey,
              savedNoteId: res.savedNoteId,
              error: res.error,
            },
          });
          break;
        }
        case "FETCH_LINK_PREVIEW": {
          const preview = await fetchLinkPreview(message.payload.url);
          postToIframe({
            channel: IPC_CHANNEL,
            instanceId,
            type: "LINK_PREVIEW_RESPONSE",
            payload: {
              requestId: message.payload.requestId,
              url: message.payload.url,
              preview,
            },
          });
          break;
        }
        case "REQUEST_TEMPLATE_LIST": {
          const pool = getTemplatePool();
          postToIframe({
            channel: IPC_CHANNEL,
            instanceId,
            type: "TEMPLATE_LIST_RESPONSE",
            payload: {
              requestId: message.payload.requestId,
              templates: pool.templates,
              defaultNewNoteTemplateId: pool.defaultNewNoteTemplateId,
            },
          });
          break;
        }
        case "OPEN_TEMPLATE_GALLERY": {
          const parentItem = getNoteParentItem(session.noteItem);
          const contextItem = parentItem
            ? extractZoteroItemMetadata(parentItem)
            : null;
          openTemplateGalleryWindow({
            parentWindow: session.win,
            mode: "insert",
            selectedTemplateId: message.payload.selectedTemplateId,
            contextItem,
            onUseTemplate: (tpl) => {
              if (session.disposed) {
                return;
              }
              const rendered = resolveTemplateForNote(session.noteItem, tpl);
              postToIframe({
                channel: IPC_CHANNEL,
                instanceId,
                type: "TEMPLATE_INSERT",
                payload: {
                  renderedMarkdown: rendered.markdown,
                  cursorOffset: rendered.cursorOffset,
                  ensureBlockBoundary: true,
                },
              });
            },
          });
          break;
        }
        case "INSERT_TEMPLATE_BY_ID": {
          const tpl = getTemplateById(message.payload.templateId);
          if (!tpl) {
            break;
          }
          const rendered = resolveTemplateForNote(session.noteItem, tpl);
          postToIframe({
            channel: IPC_CHANNEL,
            instanceId,
            type: "TEMPLATE_INSERT",
            payload: {
              renderedMarkdown: rendered.markdown,
              cursorOffset: rendered.cursorOffset,
              ensureBlockBoundary: message.payload.ensureBlockBoundary,
            },
          });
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
            postToIframe({
              channel: IPC_CHANNEL,
              instanceId,
              type: "SAVE_NOTE_AS_TEMPLATE_RESPONSE",
              payload: {
                requestId: message.payload.requestId,
                ok: true,
                template,
              },
            });
          } catch (err) {
            postToIframe({
              channel: IPC_CHANNEL,
              instanceId,
              type: "SAVE_NOTE_AS_TEMPLATE_RESPONSE",
              payload: {
                requestId: message.payload.requestId,
                ok: false,
                error:
                  err instanceof Error
                    ? err.message
                    : "Failed to save template.",
              },
            });
          }
          break;
        }
        case "CLOSE_STANDALONE_WINDOW": {
          session.close();
          break;
        }
        case "STANDALONE_LAYOUT_UPDATE": {
          savePersistedSidebarLayout(
            message.payload.sidebarWidth,
            message.payload.sidebarCollapsed,
          );
          break;
        }
        case "EXPORT_NOTE_MARKDOWN": {
          const status = await exportMarkdownWithFilePicker(
            session.win,
            message.payload.title,
            message.payload.markdown,
          );
          if (!session.disposed && session.iframeReady) {
            postToIframe({
              channel: IPC_CHANNEL,
              instanceId,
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
          const liveNote = fetchedItem || session.noteItem || null;
          const outcome = await executeNoteExport({
            win: session.win,
            noteItem: liveNote,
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
          if (!session.disposed && session.iframeReady) {
            postToIframe({
              channel: IPC_CHANNEL,
              instanceId,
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
        case "EMBED_SYNC": {
          session.embedPortalHost?.sync(message.payload.embeds);
          break;
        }
        case "NOTE_FLUSH_ACK":
        case "SWITCH_TO_NATIVE_EDITOR":
        case "OPEN_STANDALONE_WINDOW":
          break;
      }
    };

    const onIframeMessage = (event: MessageEvent): void => {
      if (session.disposed) {
        return;
      }
      const contentWin = session.iframeEl?.contentWindow;
      if (!contentWin || event.source !== contentWin) {
        return;
      }
      if (!isIframeToHostMessage(event.data, instanceId)) {
        return;
      }
      void handleIframeMessage(event.data);
    };

    const attachContentWindowListener = (): void => {
      if (session.disposed) {
        return;
      }
      const contentWin = session.iframeEl?.contentWindow ?? null;
      if (!contentWin) {
        return;
      }
      try {
        const docShell = (
          session.iframeEl as unknown as {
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
        // Ignore if docShell properties are unavailable
      }
      try {
        contentWin.removeEventListener("message", onIframeMessage);
      } catch {
        // Ignore if inner window was replaced
      }
      session.attachedContentWin = contentWin;
      contentWin.addEventListener("message", onIframeMessage);
      session.detachDropBridge?.();
      session.detachDropBridge = attachChromeDropBridge(contentWin);
    };

    const handleIframeLoad = (): void => {
      if (session.disposed) {
        return;
      }
      attachContentWindowListener();
      if (!session.iframeReady) {
        session.iframeReady = true;
        sendNoteLoad();
      }
    };

    let geometrySaveTimer: ReturnType<typeof setTimeout> | null = null;

    const clearGeometrySaveTimer = (): void => {
      if (geometrySaveTimer !== null) {
        clearTimeout(geometrySaveTimer);
        geometrySaveTimer = null;
      }
    };

    const persistGeometryNow = (): void => {
      clearGeometrySaveTimer();
      if (session.disposed || !session.initialized || session.win.closed) {
        return;
      }
      savePersistedWindowGeometry(session.win);
    };

    const scheduleGeometrySave = (): void => {
      if (session.disposed || !session.initialized || session.win.closed) {
        return;
      }
      clearGeometrySaveTimer();
      geometrySaveTimer = setTimeout(() => {
        geometrySaveTimer = null;
        if (!session.disposed && session.initialized && !session.win.closed) {
          savePersistedWindowGeometry(session.win);
        }
      }, WINDOW_GEOMETRY_SAVE_DEBOUNCE_MS);
    };

    session.persistGeometryIfPending = (): void => {
      if (geometrySaveTimer !== null) {
        persistGeometryNow();
      }
    };

    const handleGeometryChange = (): void => {
      scheduleGeometrySave();
    };

    const handleWindowBlur = (): void => {
      persistGeometryNow();
    };

    const handleBeforeUnload = (): void => {
      persistGeometryNow();
      session.flushImmediate();
    };

    const cleanup = (): void => {
      if (session.disposed) {
        return;
      }
      persistGeometryNow();
      session.flushImmediate();
      session.disposed = true;
      clearGeometrySaveTimer();
      session.unregisterSyncParticipant?.();
      session.unregisterSyncParticipant = null;
      pendingLoadByWindow.delete(standaloneWin);
      pendingLoadByWindow.delete(session.win);
      registry.unregister(noteId, session);

      try {
        standaloneWin.removeEventListener(
          "DOMContentLoaded",
          handleWinLoadEvent,
        );
        standaloneWin.removeEventListener("load", handleWinLoadEvent);
        session.win.removeEventListener("resize", handleGeometryChange);
        session.win.removeEventListener(
          "MozUpdateWindowPos",
          handleGeometryChange,
        );
        session.win.removeEventListener("blur", handleWindowBlur);
        session.win.removeEventListener("beforeunload", handleBeforeUnload);
        session.win.removeEventListener("unload", cleanup);
      } catch {
        // Ignore dead window errors
      }
      session.detachDropBridge?.();
      session.detachDropBridge = null;
      session.embedPortalHost?.destroy();
      session.embedPortalHost = null;
      if (session.attachedContentWin) {
        try {
          session.attachedContentWin.removeEventListener(
            "message",
            onIframeMessage,
          );
        } catch {
          // Ignore dead iframe errors
        }
        session.attachedContentWin = null;
      }
      if (session.iframeEl) {
        session.iframeEl.removeEventListener(
          "DOMContentLoaded",
          attachContentWindowListener,
        );
        session.iframeEl.removeEventListener("load", handleIframeLoad);
        session.iframeEl = null;
      }
      teardownGlobalObserversIfIdle();
    };

    session.cleanup = cleanup;

    const initWindowContent = (targetWin: Window, rootEl: Element): void => {
      if (session.disposed || targetWin.closed) {
        return;
      }
      const doc = targetWin.document as unknown as Document & {
        createXULElement?: (tag: string) => Element;
      };
      rootEl.textContent = "";
      const iframe = (typeof doc.createXULElement === "function"
        ? doc.createXULElement("iframe")
        : doc.createElement("iframe")) as unknown as HTMLIFrameElement;
      iframe.id = "prism-standalone-iframe";
      iframe.setAttribute("type", "content");
      iframe.setAttribute("flex", "1");
      iframe.style.border = "0";
      iframe.style.width = "100%";
      iframe.style.height = "100%";
      iframe.style.flex = "1 1 auto";
      iframe.style.minHeight = "0";
      iframe.addEventListener("DOMContentLoaded", attachContentWindowListener);
      iframe.addEventListener("load", handleIframeLoad);
      const initialSidebar = readPersistedSidebarLayout();
      iframe.setAttribute(
        "src",
        `resource://${addon.data.config.addonRef}/editor/index.html?instanceId=${encodeURIComponent(instanceId)}&windowMode=standalone&sidebarWidth=${initialSidebar.width}&sidebarCollapsed=${initialSidebar.collapsed ? "1" : "0"}`,
      );

      session.win = targetWin;
      session.iframeEl = iframe;
      updateOsWindowTitle(displayMeta.noteTitle);
      const containerEl = rootEl as unknown as HTMLElement;
      if (
        !containerEl.style.position ||
        containerEl.style.position === "static"
      ) {
        containerEl.style.position = "relative";
      }
      rootEl.appendChild(iframe);
      session.embedPortalHost?.destroy();
      session.embedPortalHost = new ChromeEmbedPortalHost(
        targetWin,
        containerEl,
        iframe,
        (status) => {
          if (session.disposed || !session.iframeReady) {
            return;
          }
          postToIframe({
            channel: IPC_CHANNEL,
            instanceId,
            type: "EMBED_STATUS",
            payload: status,
          });
        },
      );
      attachContentWindowListener();
    };

    const tryInitializeOnLoad = (candidateWin?: Window): void => {
      const targetWin = candidateWin ?? standaloneWin;
      if (session.disposed || session.initialized || targetWin.closed) {
        return;
      }
      const href = targetWin.location?.href ?? "";
      const rootEl = targetWin.document?.getElementById(
        "prism-standalone-root",
      );
      if (!rootEl || href === "about:blank") {
        return;
      }
      session.initialized = true;
      pendingLoadByWindow.delete(standaloneWin);
      pendingLoadByWindow.delete(targetWin);
      try {
        standaloneWin.removeEventListener(
          "DOMContentLoaded",
          handleWinLoadEvent,
        );
        standaloneWin.removeEventListener("load", handleWinLoadEvent);
      } catch {
        // Ignore dead window errors
      }
      targetWin.addEventListener("resize", handleGeometryChange);
      targetWin.addEventListener("MozUpdateWindowPos", handleGeometryChange);
      targetWin.addEventListener("blur", handleWindowBlur);
      targetWin.addEventListener("beforeunload", handleBeforeUnload);
      targetWin.addEventListener("unload", cleanup, { once: true });
      initWindowContent(targetWin, rootEl);
    };

    const handleWinLoadEvent = (): void => {
      tryInitializeOnLoad(standaloneWin);
    };

    session.notifyWindowLoaded = (loadedWin: Window) => {
      tryInitializeOnLoad(loadedWin);
    };

    pendingLoadByWindow.set(standaloneWin, session);
    standaloneWin.addEventListener("DOMContentLoaded", handleWinLoadEvent);
    standaloneWin.addEventListener("load", handleWinLoadEvent);
    tryInitializeOnLoad(standaloneWin);
    ensureGlobalObservers();

    return session;
  });

  return result.action !== "failed";
}

/**
 * Invoked from `standaloneNote.xhtml`'s `<window onload="...">` so even if
 * Gecko swaps the initial `about:blank` proxy during `openWindow()`, the
 * standalone editor iframe mounts deterministically.
 */
export function notifyStandaloneNoteWindowLoaded(win: Window): void {
  const pending = pendingLoadByWindow.get(win);
  if (pending) {
    pending.notifyWindowLoaded(win);
    return;
  }
  const winName = win.name ?? "";
  const match = /^prismnotes-standalone-(\d+)$/.exec(winName);
  if (match) {
    const noteId = Number.parseInt(match[1], 10);
    const session = registry.get(noteId);
    if (session) {
      session.notifyWindowLoaded(win);
      return;
    }
  }
  for (const session of registry.getAll()) {
    if (!session.initialized) {
      session.notifyWindowLoaded(win);
      return;
    }
  }
}

export function getLatestStandaloneHtmlForNote(noteId: number): string | null {
  const session = registry.get(noteId);
  if (!session) {
    return null;
  }
  return session.pendingDraft?.html ?? null;
}

export async function flushAllStandaloneNoteWindows(): Promise<void> {
  await Promise.allSettled(
    registry.getAll().map((session) => session.flushSync()),
  );
}

export function closeAllStandaloneNoteWindows(): void {
  for (const session of registry.getAll()) {
    session.close();
  }
  registry.clear();
  pendingLoadByWindow.clear();
  teardownGlobalObserversIfIdle();
}
