import type { EditorTheme, SurfaceColors } from "../shared/types";

/**
 * Detects Zotero's active Light/Dark theme following Zotero 7/8/10's Color Scheme
 * preference (`browser.theme.toolbar-theme`: 0 = Dark, 1 = Light, 2 = Automatic)
 * and falling back to OS `(prefers-color-scheme: dark)` media query.
 */
export function detectZoteroTheme(win: Window): EditorTheme {
  try {
    const toolbarTheme = Zotero.Prefs.get("browser.theme.toolbar-theme", true);
    if (toolbarTheme === 0 || toolbarTheme === "0") {
      return "dark";
    }
    if (toolbarTheme === 1 || toolbarTheme === "1") {
      return "light";
    }
  } catch {
    // Fall back to legacy pref / window media query
  }
  try {
    const legacyScheme = Zotero.Prefs.get("general.theme");
    if (legacyScheme === "dark") {
      return "dark";
    }
    if (legacyScheme === "light") {
      return "light";
    }
  } catch {
    // Fall back to window media query
  }
  try {
    if (win.matchMedia?.("(prefers-color-scheme: dark)")?.matches) {
      return "dark";
    }
  } catch {
    // Ignore matchMedia errors on closing windows
  }
  return "light";
}

/**
 * Observes both OS color-scheme changes (`prefers-color-scheme: dark`) AND
 * Zotero's Settings -> General -> Color Scheme (`browser.theme.toolbar-theme`)
 * so every open Prism Notes window stays in instant Light/Dark parity (REQ-18 AC3).
 */
export function observeZoteroThemeChanges(
  win: Window,
  onChange: () => void,
): () => void {
  let themeQuery: MediaQueryList | null = null;
  let toolbarThemeObserver: symbol | null = null;
  let settleTimer: number | null = null;
  let disposed = false;

  const scheduleNotify = (): void => {
    if (disposed) {
      return;
    }
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
    }
    // Brief settle delay lets Zotero's chrome CSS surface tokens update first
    settleTimer = setTimeout(() => {
      settleTimer = null;
      if (!disposed) {
        onChange();
      }
    }, 35) as unknown as number;
  };

  try {
    themeQuery = win.matchMedia?.("(prefers-color-scheme: dark)") ?? null;
    themeQuery?.addEventListener("change", scheduleNotify);
  } catch {
    themeQuery = null;
  }

  if (typeof Zotero.Prefs?.registerObserver === "function") {
    try {
      toolbarThemeObserver = Zotero.Prefs.registerObserver(
        "browser.theme.toolbar-theme",
        scheduleNotify,
        true,
      ) as unknown as symbol;
    } catch (err) {
      ztoolkit.log(
        "Failed to register browser.theme.toolbar-theme observer",
        err,
      );
    }
  }

  return () => {
    disposed = true;
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
    if (themeQuery) {
      try {
        themeQuery.removeEventListener("change", scheduleNotify);
      } catch {
        // Ignore dead window teardown
      }
      themeQuery = null;
    }
    if (
      toolbarThemeObserver !== null &&
      typeof Zotero.Prefs?.unregisterObserver === "function"
    ) {
      try {
        Zotero.Prefs.unregisterObserver(toolbarThemeObserver);
      } catch {
        // Ignore already unregistered errors
      }
      toolbarThemeObserver = null;
    }
  };
}

export function sampleZoteroSurfaceColors(win: Window): SurfaceColors {
  const rootEl = win.document?.documentElement;
  if (!rootEl) {
    return {};
  }
  const style = win.getComputedStyle(rootEl);
  if (!style) {
    return {};
  }
  const pick = (...vars: string[]): string | undefined => {
    for (const v of vars) {
      const val = style.getPropertyValue(v).trim();
      if (val && val !== "transparent" && val !== "rgba(0, 0, 0, 0)") {
        return val;
      }
    }
    return undefined;
  };
  return {
    bg: pick("--color-background", "--material-background"),
    subtleBg: pick("--color-toolbar", "--material-toolbar"),
    border: pick("--color-border50", "--color-panedivider"),
  };
}
