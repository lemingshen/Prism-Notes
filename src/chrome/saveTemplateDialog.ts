import {
  IPC_CHANNEL,
  isSaveDialogToHostMessage,
  type HostToSaveDialogMessage,
  type SaveDialogToHostMessage,
} from "../shared/ipc";
import { getEditorI18nBundle, onLocaleChange } from "../utils/locale";
import { createTemplate, getTemplatePool } from "./templateStore";
import { openTemplateGalleryWindow } from "./templateGalleryWindow";
import { detectZoteroTheme, sampleZoteroSurfaceColors } from "./zoteroTheme";

export interface OpenSaveTemplateDialogOptions {
  parentWindow?: Window | null;
  rawHtml?: string;
  markdown?: string;
  fallbackTitle?: string;
}

interface ActiveSaveDialogSession {
  win: Window;
  instanceId: string;
  iframeEl: HTMLIFrameElement | null;
  attachedContentWin: Window | null;
  iframeReady: boolean;
  options: OpenSaveTemplateDialogOptions;
  cleanup: () => void;
  pushInit: () => void;
  notifyWindowLoaded: (loadedWin: Window) => void;
}

let activeDialog: ActiveSaveDialogSession | null = null;
let dialogSeq = 0;

function createDialogInstanceId(): string {
  dialogSeq += 1;
  const randomPart = Math.random().toString(36).slice(2, 10);
  return `save-tpl-${Date.now().toString(36)}-${dialogSeq}-${randomPart}`;
}

function getThemeSourceWindow(session: ActiveSaveDialogSession): Window {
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
 * Opens (or updates & focuses) the compact standalone "Save Note as Template"
 * modal dialog window triggered from Zotero's Library item context menu
 * (`REQ-12 AC1`). All UI lives inside a sandboxed `<iframe type="content">`.
 */
export function openSaveTemplateDialogWindow(
  options: OpenSaveTemplateDialogOptions,
): void {
  if (activeDialog && !activeDialog.win.closed) {
    activeDialog.options = options;
    activeDialog.pushInit();
    try {
      activeDialog.win.focus();
    } catch {
      // Ignore OS focus restrictions
    }
    return;
  }

  activeDialog = null;

  const windowUrl = `chrome://${addon.data.config.addonRef}/content/saveTemplate.xhtml`;
  let dialogWin: Window | null = null;
  try {
    dialogWin = Services.ww.openWindow(
      null as unknown as mozIDOMWindowProxy,
      windowUrl,
      "prismnotes-save-template",
      "chrome,resizable,centerscreen,dialog=no,width=540,height=600",
      null as unknown as nsISupports,
    ) as unknown as Window | null;
  } catch (err) {
    ztoolkit.log("Failed to open Save Template dialog window", err);
    return;
  }

  if (!dialogWin) {
    return;
  }

  const instanceId = createDialogInstanceId();
  let disposed = false;
  let initialized = false;
  let unsubscribeLocale: (() => void) | null = null;
  let themeQuery: MediaQueryList | null = null;

  const session: ActiveSaveDialogSession = {
    win: dialogWin,
    instanceId,
    iframeEl: null,
    attachedContentWin: null,
    iframeReady: false,
    options,
    cleanup: () => undefined,
    pushInit: () => undefined,
    notifyWindowLoaded: () => undefined,
  };
  activeDialog = session;

  const postToDialog = (message: HostToSaveDialogMessage): void => {
    if (disposed || !session.iframeEl?.contentWindow) {
      return;
    }
    session.iframeEl.contentWindow.postMessage(message, "*");
  };

  const pushInit = (): void => {
    if (disposed || !session.iframeReady) {
      return;
    }
    const pool = getTemplatePool();
    const themeWin = getThemeSourceWindow(session);
    const i18nBundle = getEditorI18nBundle();
    postToDialog({
      channel: IPC_CHANNEL,
      instanceId,
      type: "SAVE_DIALOG_INIT",
      payload: {
        rawHtml: session.options.rawHtml,
        markdown: session.options.markdown,
        fallbackTitle: session.options.fallbackTitle,
        categories: pool.templates.map((t) => t.category),
        theme: detectZoteroTheme(themeWin),
        surfaceColors: sampleZoteroSurfaceColors(themeWin),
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
    postToDialog({
      channel: IPC_CHANNEL,
      instanceId,
      type: "SAVE_DIALOG_THEME_UPDATE",
      payload: {
        theme: detectZoteroTheme(themeWin),
        surfaceColors: sampleZoteroSurfaceColors(themeWin),
        locale: i18nBundle.locale,
        i18n: i18nBundle.messages,
      },
    });
  };

  const closeDialogWin = (): void => {
    const parent = session.options.parentWindow;
    try {
      session.win.close();
    } catch {
      // Ignore close errors
    }
    if (parent && !parent.closed) {
      try {
        parent.focus();
      } catch {
        // Ignore OS focus restrictions
      }
    }
  };

  const handleDialogMessage = (message: SaveDialogToHostMessage): void => {
    if (disposed) {
      return;
    }
    switch (message.type) {
      case "SAVE_DIALOG_READY": {
        session.iframeReady = true;
        pushInit();
        break;
      }
      case "SAVE_DIALOG_SUBMIT": {
        try {
          const { template } = createTemplate({
            name: message.payload.name,
            category: message.payload.category,
            description: message.payload.description,
            content: message.payload.content,
          });
          postToDialog({
            channel: IPC_CHANNEL,
            instanceId,
            type: "SAVE_DIALOG_SUBMIT_RESULT",
            payload: {
              requestId: message.payload.requestId,
              ok: true,
              template,
            },
          });
        } catch (err) {
          postToDialog({
            channel: IPC_CHANNEL,
            instanceId,
            type: "SAVE_DIALOG_SUBMIT_RESULT",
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
      case "SAVE_DIALOG_CLOSE": {
        closeDialogWin();
        break;
      }
      case "SAVE_DIALOG_OPEN_GALLERY": {
        const parentWin = session.options.parentWindow ?? null;
        closeDialogWin();
        openTemplateGalleryWindow({
          parentWindow: parentWin,
          mode: "browse",
          selectedTemplateId: message.payload.selectedTemplateId,
        });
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
    if (!isSaveDialogToHostMessage(event.data, instanceId)) {
      return;
    }
    handleDialogMessage(event.data);
  };

  const attachContentWindowListener = (): void => {
    if (disposed) {
      return;
    }
    const contentWin = session.iframeEl?.contentWindow ?? null;
    if (!contentWin) {
      return;
    }
    try {
      contentWin.removeEventListener("message", onIframeMessage);
    } catch {
      // Ignore replaced inner window errors
    }
    session.attachedContentWin = contentWin;
    contentWin.addEventListener("message", onIframeMessage);
  };

  const handleIframeLoad = (): void => {
    if (disposed) {
      return;
    }
    attachContentWindowListener();
    session.iframeReady = true;
    pushInit();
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
      dialogWin.removeEventListener("DOMContentLoaded", handleWinLoadEvent);
      dialogWin.removeEventListener("load", handleWinLoadEvent);
      session.win.removeEventListener("unload", cleanup);
    } catch {
      // Ignore dead window errors
    }
    unsubscribeLocale?.();
    unsubscribeLocale = null;
    if (themeQuery) {
      try {
        themeQuery.removeEventListener("change", handleThemeMediaChange);
      } catch {
        // Ignore cleanup errors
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
    if (activeDialog === session) {
      activeDialog = null;
    }
  };

  session.cleanup = cleanup;
  session.pushInit = pushInit;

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
    iframe.id = "prism-save-template-iframe";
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
      `resource://${addon.data.config.addonRef}/saveTemplate/index.html?instanceId=${encodeURIComponent(instanceId)}`,
    );

    session.win = targetWin;
    session.iframeEl = iframe;
    rootEl.appendChild(iframe);
    attachContentWindowListener();

    try {
      themeQuery = targetWin.matchMedia("(prefers-color-scheme: dark)");
      themeQuery?.addEventListener("change", handleThemeMediaChange);
    } catch {
      themeQuery = null;
    }
    unsubscribeLocale = onLocaleChange(() => {
      pushThemeUpdate();
    });
  };

  const tryInitializeOnLoad = (candidateWin?: Window): void => {
    const targetWin = candidateWin ?? dialogWin;
    if (disposed || initialized || targetWin.closed) {
      return;
    }
    const href = targetWin.location?.href ?? "";
    const rootEl = targetWin.document?.getElementById(
      "prism-save-template-root",
    );
    if (!rootEl || href === "about:blank") {
      return;
    }
    initialized = true;
    try {
      dialogWin.removeEventListener("DOMContentLoaded", handleWinLoadEvent);
      dialogWin.removeEventListener("load", handleWinLoadEvent);
    } catch {
      // Ignore dead window errors
    }
    targetWin.addEventListener("unload", cleanup, { once: true });
    initWindowContent(targetWin, rootEl);
  };

  const handleWinLoadEvent = (): void => {
    tryInitializeOnLoad(dialogWin);
  };

  session.notifyWindowLoaded = (loadedWin: Window) => {
    tryInitializeOnLoad(loadedWin);
  };

  dialogWin.addEventListener("DOMContentLoaded", handleWinLoadEvent);
  dialogWin.addEventListener("load", handleWinLoadEvent);
  tryInitializeOnLoad(dialogWin);
}

export function notifySaveTemplateWindowLoaded(win: Window): void {
  if (activeDialog) {
    activeDialog.notifyWindowLoaded(win);
  }
}

export function closeSaveTemplateDialogWindow(): void {
  if (!activeDialog) {
    return;
  }
  const { win, cleanup } = activeDialog;
  cleanup();
  try {
    if (!win.closed) {
      win.close();
    }
  } catch {
    // Ignore close errors during shutdown
  }
}
