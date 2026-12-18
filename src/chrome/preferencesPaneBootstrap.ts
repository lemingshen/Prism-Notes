import { config } from "../../package.json";
import {
  attachIsolatedPreferencePaneLifecycle,
  getPreferencePaneRootId,
  type PreferencePaneEventData,
  type PreferencePaneLifecycleEvent,
} from "../shared/preferencesPane";

interface PrismAddonBridge {
  data?: { alive?: boolean };
  hooks?: {
    onPrefsEvent?: (
      type: PreferencePaneLifecycleEvent,
      data: PreferencePaneEventData,
    ) => Promise<void> | void;
  };
}

/**
 * Isolated Zotero 7 & Zotero 8 preference-pane bootstrap script (REQ-26 AC1).
 *
 * Bundled as a strict IIFE (`format: "iife"`) and loaded via
 * `Zotero.PreferencePanes.register({ scripts: [...] })`. Executes inside
 * Zotero 8's per-pane `Cu.Sandbox` (`pane.scope`) and writes ZERO properties
 * to `window`, `globalThis`, or `Zotero_Preferences`.
 */
(() => {
  const scope = globalThis as unknown as {
    window?: Window;
    document?: Document;
    Zotero?: Record<string, PrismAddonBridge | undefined>;
  };
  const win = scope.window;
  const doc = scope.document;
  if (!win || !doc) {
    return;
  }

  const paneRootId = getPreferencePaneRootId(config.addonRef);

  attachIsolatedPreferencePaneLifecycle({
    win,
    doc,
    paneRootId,
    onLifecycleEvent: (type, data) => {
      const pluginInstance = scope.Zotero?.[config.addonInstance];
      if (!pluginInstance?.data?.alive) {
        if (type === "unload") {
          data.detachBootstrap();
        }
        return;
      }
      void pluginInstance.hooks?.onPrefsEvent?.(type, data);
    },
  });
})();
