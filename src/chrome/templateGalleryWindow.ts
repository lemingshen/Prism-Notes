import {
  IPC_CHANNEL,
  isGalleryToHostMessage,
  type GalleryInitialAction,
  type GalleryMode,
  type GalleryToHostMessage,
  type HostToGalleryMessage,
} from "../shared/ipc";
import type { ItemMetadataContext } from "../shared/templateEngine";
import type { NoteTemplate } from "../shared/types";
import {
  createTemplate,
  deleteTemplate,
  duplicateTemplate,
  getTemplateById,
  getTemplatePool,
  onTemplatePoolChange,
  reorderTemplates,
  restoreAllBuiltinTemplates,
  restoreBuiltinTemplate,
  setDefaultNewNoteTemplateId,
  updateTemplate,
} from "./templateStore";
import { getEditorI18nBundle, onLocaleChange } from "../utils/locale";
import { detectZoteroTheme, sampleZoteroSurfaceColors } from "./zoteroTheme";

export interface OpenTemplateGalleryOptions {
  parentWindow?: Window | null;
  mode: GalleryMode;
  onUseTemplate?: (template: NoteTemplate) => Promise<void> | void;
  selectedTemplateId?: string;
  initialAction?: GalleryInitialAction;
  contextItem?: ItemMetadataContext | null;
}

interface ActiveGallerySession {
  win: Window;
  instanceId: string;
  iframeEl: HTMLIFrameElement | null;
  attachedContentWin: Window | null;
  iframeReady: boolean;
  options: OpenTemplateGalleryOptions;
  cleanup: () => void;
  pushState: (selectedTemplateId?: string) => void;
  notifyWindowLoaded: (loadedWin: Window) => void;
}

let activeSession: ActiveGallerySession | null = null;
let instanceSeq = 0;

function createGalleryInstanceId(): string {
  instanceSeq += 1;
  const randomPart = Math.random().toString(36).slice(2, 10);
  return `gallery-${Date.now().toString(36)}-${instanceSeq}-${randomPart}`;
}

function getThemeSourceWindow(session: ActiveGallerySession): Window {
  const parent = session.options.parentWindow;
  if (parent && !parent.closed) {
    return parent;
  }
  const mainWin = Zotero.getMainWindow?.() as Window | null | undefined;
  if (mainWin && !mainWin.closed) {
    return mainWin;
  }
  return session.win;
}

/**
 * Opens (or focuses & updates) the dedicated Template Market Gallery window.
 * Enforces a singleton window per Zotero session and isolates all gallery UI
 * inside a sandboxed `<iframe type="content">`.
 */
export function openTemplateGalleryWindow(
  options: OpenTemplateGalleryOptions,
): void {
  if (activeSession && !activeSession.win.closed) {
    activeSession.options = options;
    activeSession.pushState(options.selectedTemplateId);
    try {
      activeSession.win.focus();
    } catch {
      // Ignore focus errors if OS blocks stealing focus
    }
    return;
  }

  activeSession = null;

  const windowUrl = `chrome://${addon.data.config.addonRef}/content/templateGallery.xhtml`;
  let galleryWin: Window | null = null;
  try {
    // Pass `null` as parent (matching Zotero's own `Services.ww.openWindow` calls)
    // so macOS/Windows/Linux create a full independent resizable window.
    galleryWin = Services.ww.openWindow(
      null as unknown as mozIDOMWindowProxy,
      windowUrl,
      "prismnotes-template-gallery",
      "chrome,resizable,centerscreen,dialog=no,width=1120,height=740",
      null as unknown as nsISupports,
    ) as unknown as Window | null;
  } catch (err) {
    ztoolkit.log("Failed to open Template Gallery window", err);
    return;
  }

  if (!galleryWin) {
    return;
  }

  const instanceId = createGalleryInstanceId();
  let disposed = false;
  let initialized = false;
  let unsubscribePool: (() => void) | null = null;
  let unsubscribeLocale: (() => void) | null = null;
  let themeQuery: MediaQueryList | null = null;
  let pendingSelectedTemplateId: string | undefined;
  let suppressPoolPush = false;
  const session: ActiveGallerySession = {
    win: galleryWin,
    instanceId,
    iframeEl: null,
    attachedContentWin: null,
    iframeReady: false,
    options,
    cleanup: () => undefined,
    pushState: () => undefined,
    notifyWindowLoaded: () => undefined,
  };
  activeSession = session;

  const postToGallery = (message: HostToGalleryMessage): void => {
    if (disposed || !session.iframeEl?.contentWindow) {
      return;
    }
    session.iframeEl.contentWindow.postMessage(message, "*");
  };

  const pushState = (selectedTemplateId?: string): void => {
    if (disposed || !session.iframeReady) {
      return;
    }
    const pool = getTemplatePool();
    const themeWin = getThemeSourceWindow(session);
    const canInsert = typeof session.options.onUseTemplate === "function";
    const resolvedSelectedId =
      selectedTemplateId ??
      pendingSelectedTemplateId ??
      session.options.selectedTemplateId;
    pendingSelectedTemplateId = undefined;
    const initialAction = session.options.initialAction;
    session.options.initialAction = undefined;

    const i18nBundle = getEditorI18nBundle();
    postToGallery({
      channel: IPC_CHANNEL,
      instanceId,
      type: "GALLERY_STATE",
      payload: {
        templates: pool.templates,
        defaultNewNoteTemplateId: pool.defaultNewNoteTemplateId,
        mode: session.options.mode,
        canInsert,
        theme: detectZoteroTheme(themeWin),
        surfaceColors: sampleZoteroSurfaceColors(themeWin),
        selectedTemplateId: resolvedSelectedId,
        initialAction,
        contextItem: session.options.contextItem ?? null,
        locale: i18nBundle.locale,
        i18n: i18nBundle.messages,
      },
    });
  };

  const pushThemeUpdate = (): void => {
    if (disposed || !session.iframeReady) {
      return;
    }
    const themeWin = getThemeSourceWindow(session);
    const i18nBundle = getEditorI18nBundle();
    postToGallery({
      channel: IPC_CHANNEL,
      instanceId,
      type: "GALLERY_THEME_UPDATE",
      payload: {
        theme: detectZoteroTheme(themeWin),
        surfaceColors: sampleZoteroSurfaceColors(themeWin),
        locale: i18nBundle.locale,
        i18n: i18nBundle.messages,
      },
    });
  };

  const applyTemplateAndClose = (template: NoteTemplate): void => {
    const callback = session.options.onUseTemplate;
    const targetParent = session.options.parentWindow;
    if (callback) {
      void Promise.resolve(callback(template))
        .catch((err) => {
          ztoolkit.log("Template Gallery insert callback threw", err);
        })
        .finally(() => {
          try {
            session.win.close();
          } catch {
            // Ignore close errors
          }
          if (targetParent && !targetParent.closed) {
            try {
              targetParent.focus();
            } catch {
              // Ignore focus errors
            }
          }
        });
    } else {
      setDefaultNewNoteTemplateId(template.id);
      try {
        session.win.close();
      } catch {
        // Ignore close errors
      }
    }
  };

  const handleGalleryMessage = (message: GalleryToHostMessage): void => {
    if (disposed) {
      return;
    }
    switch (message.type) {
      case "GALLERY_READY": {
        session.iframeReady = true;
        pushState(session.options.selectedTemplateId);
        break;
      }
      case "GALLERY_USE_TEMPLATE": {
        const template = getTemplateById(message.payload.templateId);
        if (!template) {
          break;
        }
        applyTemplateAndClose(template);
        break;
      }
      case "GALLERY_SET_DEFAULT": {
        pendingSelectedTemplateId = message.payload.templateId;
        setDefaultNewNoteTemplateId(message.payload.templateId);
        break;
      }
      case "GALLERY_RESTORE_DEFAULT": {
        pendingSelectedTemplateId = message.payload.templateId;
        restoreBuiltinTemplate(message.payload.templateId);
        break;
      }
      case "GALLERY_RESTORE_ALL_BUILTINS": {
        restoreAllBuiltinTemplates();
        break;
      }
      case "GALLERY_CREATE_TEMPLATE": {
        suppressPoolPush = true;
        const { template } = createTemplate({
          name: message.payload.name,
          category: message.payload.category,
          description: message.payload.description,
          content: message.payload.content,
        });
        suppressPoolPush = false;
        if (message.payload.useImmediately) {
          applyTemplateAndClose(template);
        } else {
          pushState(template.id);
        }
        break;
      }
      case "GALLERY_UPDATE_TEMPLATE": {
        suppressPoolPush = true;
        updateTemplate(message.payload.templateId, {
          name: message.payload.name,
          category: message.payload.category,
          description: message.payload.description,
          content: message.payload.content,
        });
        suppressPoolPush = false;
        const updated = getTemplateById(message.payload.templateId);
        if (message.payload.useImmediately && updated) {
          applyTemplateAndClose(updated);
        } else {
          pushState(message.payload.templateId);
        }
        break;
      }
      case "GALLERY_DUPLICATE_TEMPLATE": {
        suppressPoolPush = true;
        const { template } = duplicateTemplate(message.payload.templateId);
        suppressPoolPush = false;
        if (template) {
          pushState(template.id);
        }
        break;
      }
      case "GALLERY_DELETE_TEMPLATE": {
        deleteTemplate(message.payload.templateId);
        break;
      }
      case "GALLERY_REORDER_TEMPLATES": {
        reorderTemplates(message.payload.orderedIds);
        break;
      }
      case "GALLERY_CLOSE": {
        try {
          session.win.close();
        } catch {
          // Ignore close errors
        }
        break;
      }
    }
  };

  const onIframeMessage = (event: MessageEvent): void => {
    if (disposed) {
      return;
    }
    const contentWin = session.iframeEl?.contentWindow;
    if (!contentWin || event.source !== contentWin) {
      return;
    }
    if (!isGalleryToHostMessage(event.data, instanceId)) {
      return;
    }
    handleGalleryMessage(event.data);
  };

  const attachContentWindowListener = (): void => {
    if (disposed) {
      return;
    }
    const contentWin = session.iframeEl?.contentWindow ?? null;
    if (!contentWin) {
      return;
    }
    // In Gecko, `iframe.contentWindow` stays the same outer WindowProxy across
    // `about:blank -> gallery/index.html` navigation, while event listeners live
    // on the replaced inner window. Always remove + re-add unconditionally!
    try {
      contentWin.removeEventListener("message", onIframeMessage);
    } catch {
      // Ignore if previous inner window was already replaced
    }
    session.attachedContentWin = contentWin;
    contentWin.addEventListener("message", onIframeMessage);
  };

  const handleIframeLoad = (): void => {
    if (disposed) {
      return;
    }
    attachContentWindowListener();
    // Safety net: push state on iframe `load` even if `GALLERY_READY` raced with listener setup
    session.iframeReady = true;
    pushState(session.options.selectedTemplateId);
  };

  const handleThemeMediaChange = (): void => {
    pushThemeUpdate();
  };

  const cleanup = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    try {
      galleryWin.removeEventListener("DOMContentLoaded", handleWinLoadEvent);
      galleryWin.removeEventListener("load", handleWinLoadEvent);
      session.win.removeEventListener("unload", cleanup);
    } catch {
      // Ignore dead window errors
    }
    unsubscribePool?.();
    unsubscribePool = null;
    unsubscribeLocale?.();
    unsubscribeLocale = null;
    if (themeQuery) {
      try {
        themeQuery.removeEventListener("change", handleThemeMediaChange);
      } catch {
        // Ignore cleanup errors on closing window
      }
      themeQuery = null;
    }
    if (session.attachedContentWin) {
      try {
        session.attachedContentWin.removeEventListener(
          "message",
          onIframeMessage,
        );
      } catch {
        // Ignore dead window errors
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
    if (activeSession === session) {
      activeSession = null;
    }
  };

  session.cleanup = cleanup;
  session.pushState = pushState;

  const initWindowContent = (targetWin: Window, rootEl: Element): void => {
    if (disposed || targetWin.closed) {
      return;
    }
    const doc = targetWin.document as unknown as Document & {
      createXULElement?: (tag: string) => Element;
    };
    rootEl.textContent = "";
    const iframe = (typeof doc.createXULElement === "function"
      ? doc.createXULElement("iframe")
      : doc.createElement("iframe")) as unknown as HTMLIFrameElement;
    iframe.id = "prism-gallery-iframe";
    iframe.setAttribute("type", "content");
    iframe.setAttribute("flex", "1");
    iframe.style.border = "0";
    iframe.style.width = "100%";
    iframe.style.height = "100%";
    iframe.style.flex = "1 1 auto";
    iframe.style.minHeight = "0";
    iframe.addEventListener("DOMContentLoaded", attachContentWindowListener);
    iframe.addEventListener("load", handleIframeLoad);
    iframe.setAttribute(
      "src",
      `resource://${addon.data.config.addonRef}/gallery/index.html?instanceId=${encodeURIComponent(instanceId)}`,
    );

    session.win = targetWin;
    session.iframeEl = iframe;
    rootEl.appendChild(iframe);
    attachContentWindowListener();

    unsubscribePool = onTemplatePoolChange(() => {
      if (!suppressPoolPush) {
        pushState();
      }
    });
    unsubscribeLocale = onLocaleChange(() => {
      pushThemeUpdate();
    });

    try {
      themeQuery = targetWin.matchMedia("(prefers-color-scheme: dark)");
      themeQuery?.addEventListener("change", handleThemeMediaChange);
    } catch {
      themeQuery = null;
    }
  };

  // In Gecko, `Services.ww.openWindow()` initially returns an `about:blank` window
  // whose `document.readyState === "complete"`. Always wait for the real
  // `templateGallery.xhtml` document containing `#prism-gallery-root`, and attach
  // `unload` ONLY after the real document loads so replacing `about:blank` never
  // disposes the session prematurely.
  const tryInitializeOnLoad = (candidateWin?: Window): void => {
    const targetWin = candidateWin ?? galleryWin;
    if (disposed || initialized || targetWin.closed) {
      return;
    }
    const href = targetWin.location?.href ?? "";
    const rootEl = targetWin.document?.getElementById("prism-gallery-root");
    if (!rootEl || href === "about:blank") {
      return;
    }
    initialized = true;
    try {
      galleryWin.removeEventListener("DOMContentLoaded", handleWinLoadEvent);
      galleryWin.removeEventListener("load", handleWinLoadEvent);
    } catch {
      // Ignore dead window errors
    }
    targetWin.addEventListener("unload", cleanup, { once: true });
    initWindowContent(targetWin, rootEl);
  };

  const handleWinLoadEvent = (): void => {
    tryInitializeOnLoad(galleryWin);
  };

  session.notifyWindowLoaded = (loadedWin: Window) => {
    tryInitializeOnLoad(loadedWin);
  };

  galleryWin.addEventListener("DOMContentLoaded", handleWinLoadEvent);
  galleryWin.addEventListener("load", handleWinLoadEvent);
  tryInitializeOnLoad(galleryWin);
}

/**
 * Invoked from `templateGallery.xhtml`'s `<window onload="...">` so even if
 * Gecko replaces the initial `about:blank` window proxy during `openWindow()`,
 * the gallery iframe is always mounted deterministically.
 */
export function notifyTemplateGalleryWindowLoaded(win: Window): void {
  if (activeSession) {
    activeSession.notifyWindowLoaded(win);
  }
}

export function closeTemplateGalleryWindow(): void {
  if (!activeSession) {
    return;
  }
  const { win, cleanup } = activeSession;
  cleanup();
  try {
    if (!win.closed) {
      win.close();
    }
  } catch {
    // Ignore close errors during shutdown
  }
}
