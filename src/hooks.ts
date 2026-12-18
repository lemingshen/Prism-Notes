import {
  NoteEditorHostManager,
  registerDefaultTemplateAutoApplyObserver,
  unregisterDefaultTemplateAutoApplyObserver,
} from "./chrome/EmbeddedNoteHost";
import { clearLinkPreviewCache } from "./chrome/linkPreview";
import { clearExportServiceCaches } from "./chrome/noteExportService";
import { startNoteSyncBus, stopNoteSyncBus } from "./chrome/noteSyncBus";
import { cleanupPdfReaderInjections } from "./chrome/pdfAnnotationJump";
import {
  refreshPrefsScripts,
  registerPreferencePane,
  registerPrefsScripts,
  teardownPrefsScripts,
  unregisterPreferencePane,
} from "./chrome/preferences";
import type { PreferencePaneEventData } from "./shared/preferencesPane";
import {
  closeSaveTemplateDialogWindow,
  notifySaveTemplateWindowLoaded,
} from "./chrome/saveTemplateDialog";
import {
  closeAllStandaloneNoteWindows,
  flushAllStandaloneNoteWindows,
  notifyStandaloneNoteWindowLoaded,
} from "./chrome/standaloneWindowManager";
import {
  closeTemplateGalleryWindow,
  notifyTemplateGalleryWindowLoaded,
} from "./chrome/templateGalleryWindow";
import {
  registerTemplateMenus,
  unregisterTemplateMenus,
} from "./chrome/templateMenus";
import { initTemplatePool, resetTemplateStore } from "./chrome/templateStore";
import {
  startTemplateSyncService,
  stopTemplateSyncService,
} from "./chrome/templateSync";
import { startUpdateChecker, stopUpdateChecker } from "./chrome/updateService";
import { clearLocaleCaches, initLocale } from "./utils/locale";
import { createZToolkit } from "./utils/ztoolkit";

function attachHostToWindow(win: Window, watchUnload = false): void {
  detachHostFromWindow(win, false);
  const manager = new NoteEditorHostManager(win);
  manager.attach();
  addon.data.noteHosts.set(win, manager);

  if (watchUnload) {
    const onUnload = (): void => {
      detachHostFromWindow(win, true);
    };
    win.addEventListener("unload", onUnload, { once: true });
    addon.data.noteWindowCleanups.set(win, () => {
      try {
        win.removeEventListener("unload", onUnload);
      } catch {
        // Ignore dead window teardown errors
      }
    });
  }
}

function detachHostFromWindow(win: Window, isWindowUnload = false): void {
  const removeUnload = addon.data.noteWindowCleanups.get(win);
  if (removeUnload) {
    removeUnload();
    addon.data.noteWindowCleanups.delete(win);
  }
  const existing = addon.data.noteHosts.get(win);
  if (existing) {
    existing.detach({ isWindowUnload });
    addon.data.noteHosts.delete(win);
  }
}

function registerNoteWindowObserver(): void {
  const observer: nsIObserver = {
    observe(subject, topic) {
      if (topic !== "domwindowopened" || !addon.data.alive) {
        return;
      }
      const win = subject as unknown as Window;
      let cancelPendingLoad: (() => void) | null = null;
      const onLoad = (): void => {
        if (cancelPendingLoad) {
          addon.data.pendingWindowLoadCleanups.delete(cancelPendingLoad);
          cancelPendingLoad = null;
        }
        if (!addon.data.alive || win.closed) {
          return;
        }
        const winType =
          win.document?.documentElement?.getAttribute("windowtype");
        if (winType === "zotero:note") {
          attachHostToWindow(win, true);
        }
      };
      if (win.document?.readyState === "complete") {
        onLoad();
      } else {
        cancelPendingLoad = () => {
          try {
            win.removeEventListener("load", onLoad);
          } catch {
            // Ignore dead window teardown errors
          }
        };
        addon.data.pendingWindowLoadCleanups.add(cancelPendingLoad);
        win.addEventListener("load", onLoad, { once: true });
      }
    },
  };

  Services.ww.registerNotification(observer);
  addon.data.windowObserver = observer;

  // Also attach to any already-open pop-out zotero:note windows
  const noteWindows = Services.wm.getEnumerator("zotero:note");
  while (noteWindows.hasMoreElements()) {
    const win = noteWindows.getNext() as unknown as Window;
    if (!win.closed) {
      attachHostToWindow(win, true);
    }
  }
}

async function flushAllNoteHosts(): Promise<void> {
  await Promise.allSettled([
    ...Array.from(addon.data.noteHosts.values()).map((host) =>
      host.flushAllSync(),
    ),
    flushAllStandaloneNoteWindows(),
  ]);
}

function registerQuitObserver(): void {
  // Observe `quit-application-granted` to start flushing edits before window teardown.
  // Final async SQLite flush on Zotero exit is awaited by `bootstrap.js` -> `onAppShutdown()`
  // (avoiding Zotero.addShutdownListener, which has no unregister API and would leak across reloads).
  const quitObserver: nsIObserver = {
    observe(_subject, topic) {
      if (topic === "quit-application-granted" && addon.data.alive) {
        void flushAllNoteHosts();
      }
    },
  };
  try {
    Services.obs.addObserver(quitObserver, "quit-application-granted");
    addon.data.quitObserver = quitObserver;
  } catch (err) {
    ztoolkit.log("Failed to register quit observer", err);
  }
}

function unregisterQuitObserver(): void {
  if (addon.data.quitObserver) {
    try {
      Services.obs.removeObserver(
        addon.data.quitObserver,
        "quit-application-granted",
      );
    } catch {
      // Ignore if already unregistered
    }
    addon.data.quitObserver = undefined;
  }
}

async function onStartup(): Promise<void> {
  if (addon.data.initialized) {
    return;
  }

  await Promise.all([
    Zotero.initializationPromise,
    Zotero.unlockPromise,
    Zotero.uiReadyPromise,
  ]);

  if (!addon.data.alive) {
    return;
  }

  initLocale();
  initTemplatePool();
  startTemplateSyncService();
  startNoteSyncBus();
  registerPreferencePane();
  registerTemplateMenus();
  registerDefaultTemplateAutoApplyObserver();
  registerNoteWindowObserver();
  registerQuitObserver();
  startUpdateChecker();

  await Promise.all(
    Zotero.getMainWindows().map((win) => onMainWindowLoad(win)),
  );

  addon.data.initialized = true;
  ztoolkit.log("Prism Notes initialized");
}

async function onMainWindowLoad(win: _ZoteroTypes.MainWindow): Promise<void> {
  if (!addon.data.alive || win.closed || addon.data.noteHosts.has(win)) {
    return;
  }
  if (!addon.data.ztoolkit) {
    addon.data.ztoolkit = createZToolkit();
  }

  win.MozXULElement?.insertFTLIfNeeded?.(
    `${addon.data.config.addonRef}-mainWindow.ftl`,
  );

  attachHostToWindow(win, false);
}

async function onMainWindowUnload(win: Window): Promise<void> {
  detachHostFromWindow(win, true);
}

/**
 * Invoked from `bootstrap.js` when `reason === APP_SHUTDOWN`: awaits all pending
 * SQLite note saves across embedded and standalone windows before Zotero closes.
 */
async function onAppShutdown(): Promise<void> {
  stopUpdateChecker();
  unregisterQuitObserver();
  try {
    await flushAllNoteHosts();
  } catch (err) {
    ztoolkit.log("Failed to flush note hosts during Zotero shutdown", err);
  }
  addon.data.alive = false;
  addon.data.initialized = false;
}

/**
 * Full zero-leak teardown invoked on hot plugin disable, uninstall, or upgrade
 * (`REQ-25 AC1`): flushes pending edits, closes all plugin windows, unregisters
 * every observer/menu/preference pane, removes all injected DOM nodes & styles,
 * and reverts Zotero's note panes cleanly back to native ProseMirror.
 */
async function onShutdown(): Promise<void> {
  unregisterQuitObserver();

  if (addon.data.windowObserver) {
    try {
      Services.ww.unregisterNotification(addon.data.windowObserver);
    } catch {
      // Ignore if already unregistered
    }
    addon.data.windowObserver = undefined;
  }

  for (const cancelPendingLoad of addon.data.pendingWindowLoadCleanups) {
    cancelPendingLoad();
  }
  addon.data.pendingWindowLoadCleanups.clear();

  // Flush all active auto-save timers & await SQLite writes BEFORE closing windows or detaching hosts
  await flushAllNoteHosts();

  closeAllStandaloneNoteWindows();
  closeSaveTemplateDialogWindow();
  closeTemplateGalleryWindow();
  stopUpdateChecker();
  stopNoteSyncBus();
  stopTemplateSyncService();
  unregisterTemplateMenus();
  unregisterPreferencePane();
  unregisterDefaultTemplateAutoApplyObserver();
  cleanupPdfReaderInjections();
  clearLinkPreviewCache();
  clearExportServiceCaches();
  clearLocaleCaches();

  for (const removeUnload of addon.data.noteWindowCleanups.values()) {
    removeUnload();
  }
  addon.data.noteWindowCleanups.clear();

  for (const host of addon.data.noteHosts.values()) {
    host.detach();
  }
  addon.data.noteHosts.clear();

  resetTemplateStore();
  ztoolkit.unregisterAll();
  addon.data.alive = false;
  addon.data.initialized = false;
  // @ts-expect-error - Remove dynamically registered plugin instance
  delete Zotero[addon.data.config.addonInstance];
}

async function onPrefsEvent(
  type: string,
  data: PreferencePaneEventData,
): Promise<void> {
  if (!data?.window) {
    return;
  }
  if (type === "load") {
    registerPrefsScripts(data.window, data.detachBootstrap);
  } else if (type === "showing") {
    refreshPrefsScripts(data.window);
  } else if (type === "unload") {
    teardownPrefsScripts(data.window);
  }
}

function onGalleryWindowLoad(win: Window): void {
  notifyTemplateGalleryWindowLoaded(win);
}

function onSaveTemplateWindowLoad(win: Window): void {
  notifySaveTemplateWindowLoaded(win);
}

function onStandaloneNoteWindowLoad(win: Window): void {
  notifyStandaloneNoteWindowLoaded(win);
}

export default {
  onStartup,
  onMainWindowLoad,
  onMainWindowUnload,
  onAppShutdown,
  onShutdown,
  onPrefsEvent,
  onGalleryWindowLoad,
  onSaveTemplateWindowLoad,
  onStandaloneNoteWindowLoad,
};
