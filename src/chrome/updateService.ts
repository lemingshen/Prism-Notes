import { version as PACKAGE_VERSION } from "../../package.json";
import {
  DEFAULT_BETA_UPDATE_MANIFEST_URL,
  DEFAULT_GITHUB_LATEST_RELEASE_API_URL,
  DEFAULT_RELEASES_PAGE_URL,
  DEFAULT_UPDATE_MANIFEST_URL,
  createUpdateCheckerController,
  isTrustedUpdateDownloadUrl,
  type AvailablePluginUpdate,
  type UpdateCheckStatus,
  type UpdateCheckTrigger,
  type UpdateCheckerController,
  type UpdateStatusListener,
} from "../shared/updateChecker";
import { getStringWithFallback } from "../utils/locale";
import { PREFS_PREFIX, getPref, setPref } from "../utils/prefs";

export type {
  AvailablePluginUpdate,
  UpdateCheckStatus,
  UpdateCheckTrigger,
  UpdateStatusListener,
};

interface GeckoAddonInstall {
  install?: () => Promise<void>;
}

interface GeckoAddonManager {
  getInstallForURL?: (
    url: string,
    options?: {
      hash?: string | null;
      name?: string;
      iconURL?: string;
    },
  ) => Promise<GeckoAddonInstall | null>;
}

let singletonController: UpdateCheckerController | null = null;
let prefObserverSymbol: symbol | null = null;

function getCurrentPluginVersion(): string {
  const fromBootstrap = (globalThis as unknown as { version?: unknown })
    .version;
  if (typeof fromBootstrap === "string" && fromBootstrap.trim()) {
    return fromBootstrap.trim();
  }
  return PACKAGE_VERSION;
}

function getZoteroAppVersion(): string {
  try {
    const v = (Zotero as unknown as { version?: unknown }).version;
    return typeof v === "string" ? v.trim() : "";
  } catch {
    return "";
  }
}

function getManifestUrlForVersion(currentVersion: string): string {
  return currentVersion.includes("-")
    ? DEFAULT_BETA_UPDATE_MANIFEST_URL
    : DEFAULT_UPDATE_MANIFEST_URL;
}

function loadAddonManager(): GeckoAddonManager | null {
  try {
    const cu =
      typeof ChromeUtils !== "undefined"
        ? (ChromeUtils as unknown as {
            importESModule?: (uri: string) => {
              AddonManager?: GeckoAddonManager;
            };
          })
        : undefined;
    const mod = cu?.importESModule?.(
      "resource://gre/modules/AddonManager.sys.mjs",
    );
    if (mod?.AddonManager) {
      return mod.AddonManager;
    }
  } catch (err) {
    ztoolkit.log("Failed to import AddonManager.sys.mjs", err);
  }
  const globalAm = (
    globalThis as unknown as { AddonManager?: GeckoAddonManager }
  ).AddonManager;
  return globalAm ?? null;
}

function showUpdateProgressToast(options: {
  headline: string;
  description: string;
  durationMs?: number;
  onClick?: () => void;
}): void {
  try {
    const ProgressWindowCtor = (
      Zotero as unknown as {
        ProgressWindow?: new (opts?: { closeOnClick?: boolean }) => {
          changeHeadline?: (title: string, icon?: string) => void;
          addDescription?: (text: string) => void;
          show?: () => void;
          startCloseTimer?: (ms: number) => void;
          _window?: Window;
        };
      }
    ).ProgressWindow;
    if (typeof ProgressWindowCtor !== "function") {
      return;
    }
    const pw = new ProgressWindowCtor({ closeOnClick: true });
    const icon = `chrome://${addon.data.config.addonRef}/content/icons/favicon.png`;
    pw.changeHeadline?.(options.headline, icon);
    pw.addDescription?.(options.description);
    pw.show?.();
    if (options.onClick && pw._window?.document?.documentElement) {
      const rootEl = pw._window.document.documentElement as HTMLElement;
      if (rootEl.style) {
        rootEl.style.cursor = "pointer";
      }
      rootEl.addEventListener(
        "click",
        () => {
          options.onClick?.();
        },
        { once: true },
      );
    }
    pw.startCloseTimer?.(options.durationMs ?? 5500);
  } catch (err) {
    ztoolkit.log("Failed to show update ProgressWindow toast", err);
  }
}

export function promptUpdateAvailableDialog(
  update: AvailablePluginUpdate,
): void {
  const mainWin = Zotero.getMainWindow?.() as Window | null | undefined;
  const currentVersion = getCurrentPluginVersion();
  const notesPreview = update.releaseNotes
    ? `\n\n${update.releaseNotes.slice(0, 360)}${update.releaseNotes.length > 360 ? "…" : ""}`
    : "";
  const message =
    `A new version of Prism Notes is available (v${update.version}; currently installed: v${currentVersion}).` +
    notesPreview +
    "\n\nInstall the update now?";

  try {
    const prompt = Services?.prompt as unknown as {
      BUTTON_POS_0?: number;
      BUTTON_POS_1?: number;
      BUTTON_POS_2?: number;
      BUTTON_TITLE_IS_STRING?: number;
      confirmEx?: (
        parent: unknown,
        title: string,
        text: string,
        buttonFlags: number,
        btn0: string,
        btn1: string,
        btn2: string,
        checkMsg: string | null,
        checkState: { value: boolean },
      ) => number;
    };
    if (typeof prompt?.confirmEx === "function") {
      const btnTitleStr = prompt.BUTTON_TITLE_IS_STRING ?? 127;
      const flags =
        (prompt.BUTTON_POS_0 ?? 1) * btnTitleStr +
        (prompt.BUTTON_POS_1 ?? 256) * btnTitleStr +
        (prompt.BUTTON_POS_2 ?? 65536) * btnTitleStr;
      const skipState = { value: false };
      const choice = prompt.confirmEx(
        mainWin ?? null,
        "Prism Notes Update Available",
        message,
        flags,
        "Install Update",
        "Later",
        "Release Notes",
        `Skip v${update.version} for automatic reminders`,
        skipState,
      );
      if (choice === 0) {
        void installAvailablePluginUpdate();
        return;
      }
      if (choice === 2) {
        try {
          Zotero.launchURL(update.releaseUrl);
        } catch (err) {
          ztoolkit.log("Failed to open release notes URL", err);
        }
        return;
      }
      if (skipState.value) {
        ensureController().skipVersion(update.version);
      }
      return;
    }
  } catch (err) {
    ztoolkit.log("Update prompt dialog failed", err);
  }

  try {
    Zotero.launchURL(update.releaseUrl);
  } catch (err) {
    ztoolkit.log("Failed to launch update release page", err);
  }
}

function createZoteroUpdateAdapter(): UpdateCheckerController {
  const currentVersion = getCurrentPluginVersion();
  return createUpdateCheckerController({
    addonId: addon.data.config.addonID,
    currentVersion,
    zoteroVersion: getZoteroAppVersion(),
    manifestUrl: getManifestUrlForVersion(currentVersion),
    githubLatestReleaseUrl: DEFAULT_GITHUB_LATEST_RELEASE_API_URL,
    releasesPageUrl: DEFAULT_RELEASES_PAGE_URL,
    isAutoCheckEnabled: () => Boolean(getPref("autoCheckUpdates") ?? true),
    setAutoCheckEnabled: (enabled: boolean) => {
      if (Boolean(getPref("autoCheckUpdates") ?? true) !== enabled) {
        setPref("autoCheckUpdates", enabled);
      }
    },
    getLastCheckedAt: () => {
      const raw = String(getPref("lastUpdateCheckAt") ?? "").trim();
      if (!raw) {
        return null;
      }
      const parsed = Number(raw);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    },
    setLastCheckedAt: (timestampMs: number) => {
      setPref("lastUpdateCheckAt", String(Math.round(timestampMs)));
    },
    getSkippedVersion: () =>
      String(getPref("skippedUpdateVersion") ?? "").trim(),
    setSkippedVersion: (version: string) => {
      setPref("skippedUpdateVersion", version.trim());
    },
    async fetchJsonText(url: string) {
      const http = (
        Zotero as unknown as {
          HTTP?: {
            request?: (
              method: string,
              targetUrl: string,
              options?: Record<string, unknown>,
            ) => Promise<XMLHttpRequest>;
          };
        }
      )?.HTTP;
      if (typeof http?.request !== "function") {
        return null;
      }
      try {
        const xhr = await http.request("GET", url, {
          timeout: 10_000,
          errorDelayMax: 0,
          noRetryOnThrottle: true,
          successCodes: false,
          headers: {
            Accept: "application/json, application/vnd.github+json",
            "Cache-Control": "no-cache",
          },
        });
        return {
          status: Number(xhr.status) || 0,
          text: typeof xhr.responseText === "string" ? xhr.responseText : "",
        };
      } catch (err) {
        ztoolkit.log(`Update check HTTP request failed for ${url}`, err);
        return null;
      }
    },
    async installUpdate(update: AvailablePluginUpdate) {
      if (!isTrustedUpdateDownloadUrl(update.updateLink)) {
        return {
          ok: false,
          method: "browser-download",
          message: "Blocked untrusted update download URL.",
        };
      }

      const am = loadAddonManager();
      if (am && typeof am.getInstallForURL === "function") {
        try {
          const install = await am.getInstallForURL(update.updateLink, {
            hash: update.updateHash ?? null,
            name: addon.data.config.addonName,
            iconURL: `chrome://${addon.data.config.addonRef}/content/icons/favicon.png`,
          });
          if (install && typeof install.install === "function") {
            await install.install();
            showUpdateProgressToast({
              headline: `Prism Notes v${update.version} Installed`,
              description:
                "Update installed cleanly via Zotero Add-on Manager.",
              durationMs: 4200,
            });
            return {
              ok: true,
              method: "addon-manager",
            };
          }
        } catch (err) {
          ztoolkit.log(
            "AddonManager direct install unavailable; falling back to GitHub release page",
            err,
          );
        }
      }

      try {
        Zotero.launchURL(update.releaseUrl);
        return {
          ok: true,
          method: "browser-download",
          message: "Opened GitHub Release page to download the .xpi update.",
        };
      } catch (err) {
        ztoolkit.log("Failed to open update release URL", err);
        return {
          ok: false,
          method: "browser-download",
          message: "Failed to start update download.",
        };
      }
    },
    notifyUpdateAvailable(
      update: AvailablePluginUpdate,
      trigger: UpdateCheckTrigger,
    ) {
      if (!addon.data.alive) {
        return;
      }
      ztoolkit.log(
        `Update available (${trigger}): v${update.version} (${update.updateLink})`,
      );
      showUpdateProgressToast({
        headline: getStringWithFallback(
          "mdnote-update-available-title",
          `Prism Notes v${update.version} Available`,
        ),
        description: getStringWithFallback(
          "mdnote-update-available-desc",
          `Version ${update.version} is available (current: ${currentVersion}). Open Settings → Prism Notes to update.`,
          { version: update.version, current: currentVersion },
        ),
        durationMs: 8000,
        onClick: () => {
          promptUpdateAvailableDialog(update);
        },
      });
    },
    notifyManualCheckResult(status: UpdateCheckStatus) {
      if (!addon.data.alive) {
        return;
      }
      if (status.state === "available" && status.availableUpdate) {
        promptUpdateAvailableDialog(status.availableUpdate);
      } else if (status.state === "up-to-date") {
        showUpdateProgressToast({
          headline: getStringWithFallback(
            "mdnote-update-up-to-date-title",
            "Prism Notes is Up to Date",
          ),
          description: getStringWithFallback(
            "mdnote-update-up-to-date-desc",
            `You are running the latest version (v${status.currentVersion}).`,
            { version: status.currentVersion },
          ),
          durationMs: 3600,
        });
      } else if (status.state === "error") {
        showUpdateProgressToast({
          headline: "Update Check Unavailable",
          description:
            status.errorMessage ||
            "Could not reach GitHub Releases. Please try again later.",
          durationMs: 4200,
        });
      }
    },
    log(message: string, err?: unknown) {
      if (err !== undefined) {
        ztoolkit.log(message, err);
      } else {
        ztoolkit.log(message);
      }
    },
  });
}

function ensureController(): UpdateCheckerController {
  if (!singletonController) {
    singletonController = createZoteroUpdateAdapter();
  }
  return singletonController;
}

/**
 * Starts the automatic update checker: checks once shortly after Zotero opens
 * and once every 24 hours thereafter while enabled in Preferences.
 */
export function startUpdateChecker(): void {
  const controller = ensureController();
  controller.start();

  if (
    prefObserverSymbol === null &&
    typeof Zotero.Prefs?.registerObserver === "function"
  ) {
    try {
      prefObserverSymbol = Zotero.Prefs.registerObserver(
        `${PREFS_PREFIX}.autoCheckUpdates`,
        (value: unknown) => {
          const next = Boolean(value ?? getPref("autoCheckUpdates") ?? true);
          if (next !== controller.getStatus().enabled) {
            controller.setEnabled(next);
          }
        },
        true,
      ) as unknown as symbol;
    } catch (err) {
      ztoolkit.log("Failed to register autoCheckUpdates pref observer", err);
    }
  }
}

/**
 * Stops all update timers, unregisters the pref observer, and clears listeners
 * on hot plugin disable or Zotero shutdown (REQ-25 AC1 zero-leak guarantee).
 */
export function stopUpdateChecker(): void {
  if (
    prefObserverSymbol !== null &&
    typeof Zotero.Prefs?.unregisterObserver === "function"
  ) {
    try {
      Zotero.Prefs.unregisterObserver(prefObserverSymbol);
    } catch {
      // Ignore already unregistered observer
    }
    prefObserverSymbol = null;
  }
  singletonController?.stop();
  singletonController = null;
}

export function getUpdateCheckStatus(): UpdateCheckStatus {
  return ensureController().getStatus();
}

export function onUpdateStatusChange(
  listener: UpdateStatusListener,
): () => void {
  return ensureController().onStatusChange(listener);
}

export function setAutoCheckUpdatesEnabled(enabled: boolean): void {
  ensureController().setEnabled(enabled);
}

export function checkForPluginUpdatesNow(
  trigger: UpdateCheckTrigger = "manual",
): Promise<UpdateCheckStatus> {
  return ensureController().checkNow(trigger);
}

export function installAvailablePluginUpdate(): Promise<UpdateCheckStatus> {
  return ensureController().installAvailableUpdate();
}

export function openReleasesPage(): void {
  const status = ensureController().getStatus();
  const url = status.availableUpdate?.releaseUrl ?? DEFAULT_RELEASES_PAGE_URL;
  try {
    Zotero.launchURL(url);
  } catch (err) {
    ztoolkit.log("Failed to open Prism Notes Releases page", err);
  }
}
