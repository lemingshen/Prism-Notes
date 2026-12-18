import { config } from "../package.json";
import type { NoteEditorHostManager } from "./chrome/EmbeddedNoteHost";
import hooks from "./hooks";
import { createZToolkit } from "./utils/ztoolkit";

class Addon {
  public data: {
    alive: boolean;
    config: typeof config;
    env: "development" | "production";
    initialized: boolean;
    ztoolkit: ZToolkit;
    locale?: {
      current: Localization;
      resolveMessage?: (
        id: string,
        args?: Record<string, string | number | null>,
      ) => string | null;
    };
    prefsWindow?: Window;
    noteHosts: Map<Window, NoteEditorHostManager>;
    noteWindowCleanups: Map<Window, () => void>;
    pendingWindowLoadCleanups: Set<() => void>;
    windowObserver?: nsIObserver;
    quitObserver?: nsIObserver;
  };
  public hooks: typeof hooks;
  public api: Record<string, unknown>;

  constructor() {
    this.data = {
      alive: true,
      config,
      env: __env__,
      initialized: false,
      ztoolkit: createZToolkit(),
      noteHosts: new Map(),
      noteWindowCleanups: new Map(),
      pendingWindowLoadCleanups: new Set(),
    };
    this.hooks = hooks;
    this.api = {};
  }
}

export default Addon;
