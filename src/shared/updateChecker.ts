/**
 * Pure, testable automatic update checker for Prism Notes (startup + daily 24h).
 * Validates SemVer ordering, Zotero version compatibility, trusted GitHub `.xpi`
 * download URLs, and SHA-512/SHA-256 update hashes.
 */

export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const STARTUP_UPDATE_DELAY_MS = 8_000;
export const DAILY_HEARTBEAT_INTERVAL_MS = 60 * 60 * 1000;

export const DEFAULT_UPDATE_MANIFEST_URL =
  "https://github.com/lemingshen/Prism-Notes/releases/download/release/update.json";
export const DEFAULT_BETA_UPDATE_MANIFEST_URL =
  "https://github.com/lemingshen/Prism-Notes/releases/download/release/update-beta.json";
export const DEFAULT_GITHUB_LATEST_RELEASE_API_URL =
  "https://api.github.com/repos/lemingshen/Prism-Notes/releases/latest";
export const DEFAULT_RELEASES_PAGE_URL =
  "https://github.com/lemingshen/Prism-Notes/releases";

export type UpdateCheckTrigger = "startup" | "daily" | "manual";

export type UpdateCheckState =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "installing"
  | "installed"
  | "error";

export interface AvailablePluginUpdate {
  version: string;
  updateLink: string;
  updateHash?: string;
  releaseUrl: string;
  releaseNotes?: string;
  publishedAt?: string;
  strictMinVersion?: string;
  strictMaxVersion?: string;
  source: "manifest" | "github-api";
}

export interface UpdateCheckStatus {
  state: UpdateCheckState;
  enabled: boolean;
  currentVersion: string;
  availableUpdate: AvailablePluginUpdate | null;
  lastCheckedAt: number | null;
  lastTrigger: UpdateCheckTrigger | null;
  errorMessage?: string;
}

export type UpdateStatusListener = (status: UpdateCheckStatus) => void;

export interface UpdateCheckerRuntimeAdapter {
  readonly addonId: string;
  readonly currentVersion: string;
  readonly zoteroVersion: string;
  readonly manifestUrl: string;
  readonly githubLatestReleaseUrl: string;
  readonly releasesPageUrl: string;
  isAutoCheckEnabled(): boolean;
  setAutoCheckEnabled(enabled: boolean): void;
  getLastCheckedAt(): number | null;
  setLastCheckedAt(timestampMs: number): void;
  getSkippedVersion(): string;
  setSkippedVersion(version: string): void;
  fetchJsonText(url: string): Promise<{ status: number; text: string } | null>;
  installUpdate(update: AvailablePluginUpdate): Promise<{
    ok: boolean;
    method: "addon-manager" | "browser-download";
    message?: string;
  }>;
  notifyUpdateAvailable(
    update: AvailablePluginUpdate,
    trigger: UpdateCheckTrigger,
  ): void;
  notifyManualCheckResult?(status: UpdateCheckStatus): void;
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
  setIntervalFn?: (
    fn: () => void,
    ms: number,
  ) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (id: ReturnType<typeof setInterval>) => void;
  log?: (message: string, err?: unknown) => void;
}

export interface UpdateCheckerOptions {
  startupDelayMs?: number;
  checkIntervalMs?: number;
  heartbeatIntervalMs?: number;
}

export interface UpdateCheckerController {
  start(): void;
  stop(): void;
  getStatus(): UpdateCheckStatus;
  onStatusChange(listener: UpdateStatusListener): () => void;
  setEnabled(enabled: boolean): void;
  checkNow(trigger?: UpdateCheckTrigger): Promise<UpdateCheckStatus>;
  installAvailableUpdate(): Promise<UpdateCheckStatus>;
  skipVersion(version: string): void;
}

interface ParsedSemver {
  core: number[];
  prerelease: string[];
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^v/i, "");
  if (!cleaned) {
    return null;
  }
  const withoutBuild = cleaned.split("+")[0] ?? "";
  const hyphenIdx = withoutBuild.indexOf("-");
  const corePart =
    hyphenIdx === -1 ? withoutBuild : withoutBuild.slice(0, hyphenIdx);
  const prePart = hyphenIdx === -1 ? "" : withoutBuild.slice(hyphenIdx + 1);

  if (!/^\d+(?:\.\d+)*$/.test(corePart)) {
    return null;
  }
  const core = corePart.split(".").map((n) => Number.parseInt(n, 10));
  if (core.some((n) => !Number.isFinite(n))) {
    return null;
  }
  const prerelease = prePart
    ? prePart
        .split(".")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  return { core, prerelease };
}

/**
 * Compares two SemVer / Zotero version strings (`a` vs `b`).
 * Returns `1` if `a > b`, `-1` if `a < b`, or `0` if equal.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa && !pb) {
    return 0;
  }
  if (!pa) {
    return -1;
  }
  if (!pb) {
    return 1;
  }

  const maxLen = Math.max(pa.core.length, pb.core.length);
  for (let i = 0; i < maxLen; i += 1) {
    const va = pa.core[i] ?? 0;
    const vb = pb.core[i] ?? 0;
    if (va !== vb) {
      return va > vb ? 1 : -1;
    }
  }

  // Stable release > prerelease of the same core version
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) {
    return 0;
  }
  if (pa.prerelease.length === 0) {
    return 1;
  }
  if (pb.prerelease.length === 0) {
    return -1;
  }

  const preLen = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < preLen; i += 1) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === undefined) {
      return -1;
    }
    if (ib === undefined) {
      return 1;
    }
    const numA = /^\d+$/.test(ia) ? Number.parseInt(ia, 10) : null;
    const numB = /^\d+$/.test(ib) ? Number.parseInt(ib, 10) : null;
    if (numA !== null && numB !== null) {
      if (numA !== numB) {
        return numA > numB ? 1 : -1;
      }
    } else if (numA !== null) {
      return -1;
    } else if (numB !== null) {
      return 1;
    } else if (ia !== ib) {
      return ia > ib ? 1 : -1;
    }
  }
  return 0;
}

function compareWildcardMaxVersion(
  zoteroVersion: string,
  strictMax: string,
): boolean {
  const trimmedMax = strictMax.trim();
  if (!trimmedMax || trimmedMax === "*") {
    return true;
  }
  const zParsed = parseSemver(zoteroVersion);
  if (!zParsed) {
    return true;
  }
  const maxParts = trimmedMax.replace(/^v/i, "").split(".");
  for (let i = 0; i < maxParts.length; i += 1) {
    const part = maxParts[i];
    if (part === "*") {
      return true;
    }
    const maxNum = Number.parseInt(part, 10);
    if (!Number.isFinite(maxNum)) {
      return true;
    }
    const zNum = zParsed.core[i] ?? 0;
    if (zNum < maxNum) {
      return true;
    }
    if (zNum > maxNum) {
      return false;
    }
  }
  return true;
}

/**
 * Checks whether the running Zotero version satisfies `strict_min_version` and
 * `strict_max_version` (supporting wildcards such as `11.*` or `*`).
 */
export function isZoteroVersionCompatible(
  zoteroVersion: string,
  strictMin?: string,
  strictMax?: string,
): boolean {
  const zVer = zoteroVersion.trim();
  if (!zVer) {
    return true;
  }
  if (strictMin && strictMin.trim() && strictMin.trim() !== "*") {
    if (compareSemver(zVer, strictMin.trim()) < 0) {
      return false;
    }
  }
  if (strictMax && strictMax.trim() && strictMax.trim() !== "*") {
    if (!compareWildcardMaxVersion(zVer, strictMax.trim())) {
      return false;
    }
  }
  return true;
}

const TRUSTED_DOWNLOAD_HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "github-releases.githubusercontent.com",
]);

/**
 * Ensures an update download URL points strictly over HTTPS to Prism Notes'
 * official GitHub Releases `.xpi` asset (preventing untrusted redirect/scheme attacks).
 */
export function isTrustedUpdateDownloadUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return false;
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return false;
    }
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (!TRUSTED_DOWNLOAD_HOSTS.has(host)) {
      return false;
    }
    if (host === "github.com") {
      if (
        !/^\/lemingshen\/Prism-Notes\/releases\/download\/[^/]+\/[^/]+\.xpi$/i.test(
          parsed.pathname,
        )
      ) {
        return false;
      }
    } else if (!parsed.pathname.toLowerCase().endsWith(".xpi")) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function isValidUpdateHash(hash?: string): boolean {
  if (!hash) {
    return false;
  }
  return /^(?:sha512:[0-9a-f]{128}|sha256:[0-9a-f]{64})$/i.test(hash.trim());
}

export function buildReleaseTagUrl(
  version: string,
  releasesPageUrl = DEFAULT_RELEASES_PAGE_URL,
): string {
  const clean = version.trim().replace(/^v/i, "");
  const base = releasesPageUrl.replace(/\/+$/, "");
  return clean ? `${base}/tag/v${encodeURIComponent(clean)}` : base;
}

interface ManifestUpdateEntry {
  version?: unknown;
  update_link?: unknown;
  update_hash?: unknown;
  applications?: {
    zotero?: {
      strict_min_version?: unknown;
      strict_max_version?: unknown;
    };
  };
}

/**
 * Parses Zotero's `update.json` manifest and returns the highest compatible
 * version newer than `currentVersion`, or `null` if already up to date.
 */
export function parseUpdateManifest(
  rawJson: string,
  addonId: string,
  currentVersion: string,
  zoteroVersion = "",
  releasesPageUrl = DEFAULT_RELEASES_PAGE_URL,
): AvailablePluginUpdate | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") {
    return null;
  }
  const addonsMap = (parsed as { addons?: Record<string, unknown> }).addons;
  if (!addonsMap || typeof addonsMap !== "object") {
    return null;
  }
  const addonEntry = addonsMap[addonId] as { updates?: unknown[] } | undefined;
  if (!addonEntry || !Array.isArray(addonEntry.updates)) {
    return null;
  }

  let best: AvailablePluginUpdate | null = null;
  for (const rawEntry of addonEntry.updates) {
    if (!rawEntry || typeof rawEntry !== "object") {
      continue;
    }
    const entry = rawEntry as ManifestUpdateEntry;
    if (
      typeof entry.version !== "string" ||
      typeof entry.update_link !== "string"
    ) {
      continue;
    }
    const version = entry.version.trim().replace(/^v/i, "");
    if (!parseSemver(version)) {
      continue;
    }
    if (compareSemver(version, currentVersion) <= 0) {
      continue;
    }
    if (!isTrustedUpdateDownloadUrl(entry.update_link)) {
      continue;
    }
    const zoteroApp = entry.applications?.zotero;
    const strictMin =
      typeof zoteroApp?.strict_min_version === "string"
        ? zoteroApp.strict_min_version.trim()
        : undefined;
    const strictMax =
      typeof zoteroApp?.strict_max_version === "string"
        ? zoteroApp.strict_max_version.trim()
        : undefined;
    if (!isZoteroVersionCompatible(zoteroVersion, strictMin, strictMax)) {
      continue;
    }
    const rawHash =
      typeof entry.update_hash === "string" ? entry.update_hash.trim() : "";
    const updateHash = isValidUpdateHash(rawHash) ? rawHash : undefined;

    if (!best || compareSemver(version, best.version) > 0) {
      best = {
        version,
        updateLink: entry.update_link.trim(),
        updateHash,
        releaseUrl: buildReleaseTagUrl(version, releasesPageUrl),
        strictMinVersion: strictMin,
        strictMaxVersion: strictMax,
        source: "manifest",
      };
    }
  }

  return best;
}

/**
 * Fallback parser for GitHub's `/releases/latest` JSON payload when
 * `update.json` is not yet published or temporarily unreachable.
 */
export function parseGitHubLatestRelease(
  rawJson: string,
  currentVersion: string,
  releasesPageUrl = DEFAULT_RELEASES_PAGE_URL,
): AvailablePluginUpdate | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") {
    return null;
  }
  const rel = parsed as {
    draft?: unknown;
    prerelease?: unknown;
    tag_name?: unknown;
    html_url?: unknown;
    body?: unknown;
    published_at?: unknown;
    assets?: unknown[];
  };
  if (rel.draft === true || rel.prerelease === true) {
    return null;
  }
  if (typeof rel.tag_name !== "string") {
    return null;
  }
  const version = rel.tag_name.trim().replace(/^v/i, "");
  if (!parseSemver(version) || compareSemver(version, currentVersion) <= 0) {
    return null;
  }

  let updateLink = "";
  if (Array.isArray(rel.assets)) {
    for (const rawAsset of rel.assets) {
      if (!rawAsset || typeof rawAsset !== "object") {
        continue;
      }
      const asset = rawAsset as {
        name?: unknown;
        browser_download_url?: unknown;
      };
      if (
        typeof asset.name === "string" &&
        asset.name.toLowerCase().endsWith(".xpi") &&
        typeof asset.browser_download_url === "string" &&
        isTrustedUpdateDownloadUrl(asset.browser_download_url)
      ) {
        updateLink = asset.browser_download_url.trim();
        break;
      }
    }
  }
  if (!updateLink) {
    return null;
  }

  const releaseUrl =
    typeof rel.html_url === "string" &&
    /^https:\/\/github\.com\/lemingshen\/Prism-Notes\/releases\//i.test(
      rel.html_url.trim(),
    )
      ? rel.html_url.trim()
      : buildReleaseTagUrl(version, releasesPageUrl);

  return {
    version,
    updateLink,
    releaseUrl,
    releaseNotes:
      typeof rel.body === "string" && rel.body.trim()
        ? rel.body.trim().slice(0, 1200)
        : undefined,
    publishedAt:
      typeof rel.published_at === "string" ? rel.published_at : undefined,
    source: "github-api",
  };
}

export function isDailyCheckDue(
  lastCheckedAt: number | null,
  nowMs: number,
  intervalMs = UPDATE_CHECK_INTERVAL_MS,
): boolean {
  if (
    lastCheckedAt === null ||
    !Number.isFinite(lastCheckedAt) ||
    lastCheckedAt <= 0
  ) {
    return true;
  }
  return nowMs - lastCheckedAt >= intervalMs;
}

/**
 * Creates a zero-leak automatic update controller that:
 * 1. Checks once shortly after Zotero opens (`startupDelayMs`, default 8 s)
 * 2. Checks automatically once every 24 hours via a sleep-resilient heartbeat
 * 3. Supports manual on-demand checks, version skipping, and one-click install
 */
export function createUpdateCheckerController(
  adapter: UpdateCheckerRuntimeAdapter,
  options: UpdateCheckerOptions = {},
): UpdateCheckerController {
  const startupDelayMs = options.startupDelayMs ?? STARTUP_UPDATE_DELAY_MS;
  const checkIntervalMs = options.checkIntervalMs ?? UPDATE_CHECK_INTERVAL_MS;
  const heartbeatIntervalMs =
    options.heartbeatIntervalMs ?? DAILY_HEARTBEAT_INTERVAL_MS;

  const now = adapter.now ?? (() => Date.now());
  const scheduleTimeout =
    adapter.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
  const cancelTimeout = adapter.clearTimeoutFn ?? ((id) => clearTimeout(id));
  const scheduleInterval =
    adapter.setIntervalFn ?? ((fn, ms) => setInterval(fn, ms));
  const cancelInterval = adapter.clearIntervalFn ?? ((id) => clearInterval(id));

  const listeners = new Set<UpdateStatusListener>();
  let started = false;
  let stopped = false;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let inFlightCheck: Promise<UpdateCheckStatus> | null = null;
  let lastNotifiedVersion = "";

  let status: UpdateCheckStatus = {
    state: "idle",
    enabled: adapter.isAutoCheckEnabled(),
    currentVersion: adapter.currentVersion,
    availableUpdate: null,
    lastCheckedAt: adapter.getLastCheckedAt(),
    lastTrigger: null,
  };

  const emit = (): void => {
    const snapshot: UpdateCheckStatus = {
      ...status,
      availableUpdate: status.availableUpdate
        ? { ...status.availableUpdate }
        : null,
    };
    for (const listener of Array.from(listeners)) {
      try {
        listener(snapshot);
      } catch (err) {
        adapter.log?.("Update status listener threw", err);
      }
    }
  };

  const updateStatus = (patch: Partial<UpdateCheckStatus>): void => {
    status = { ...status, ...patch };
    emit();
  };

  const clearTimers = (): void => {
    if (startupTimer !== null) {
      cancelTimeout(startupTimer);
      startupTimer = null;
    }
    if (heartbeatTimer !== null) {
      cancelInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const armAutomaticSchedule = (includeStartupCheck: boolean): void => {
    clearTimers();
    if (stopped || !status.enabled) {
      return;
    }
    if (includeStartupCheck) {
      startupTimer = scheduleTimeout(() => {
        startupTimer = null;
        if (!stopped && status.enabled) {
          void checkNow("startup");
        }
      }, startupDelayMs);
    }
    heartbeatTimer = scheduleInterval(() => {
      if (stopped || !status.enabled) {
        return;
      }
      const last = status.lastCheckedAt ?? adapter.getLastCheckedAt();
      if (isDailyCheckDue(last, now(), checkIntervalMs)) {
        void checkNow("daily");
      }
    }, heartbeatIntervalMs);
  };

  const fetchAvailableUpdate = async (): Promise<{
    ok: boolean;
    update: AvailablePluginUpdate | null;
    errorMessage?: string;
  }> => {
    // 1. Primary source: Zotero-native `update.json` (includes SHA-512 hash & version bounds)
    let manifestError: string | undefined;
    try {
      const res = await adapter.fetchJsonText(adapter.manifestUrl);
      if (res && res.status >= 200 && res.status < 300 && res.text.trim()) {
        let parsedManifest: unknown = null;
        try {
          parsedManifest = JSON.parse(res.text);
        } catch {
          parsedManifest = null;
        }
        const addonsMap =
          parsedManifest && typeof parsedManifest === "object"
            ? (parsedManifest as { addons?: Record<string, unknown> }).addons
            : undefined;
        const addonEntry =
          addonsMap && typeof addonsMap === "object"
            ? (addonsMap[adapter.addonId] as
                { updates?: unknown[] } | undefined)
            : undefined;
        if (addonEntry && Array.isArray(addonEntry.updates)) {
          const found = parseUpdateManifest(
            res.text,
            adapter.addonId,
            adapter.currentVersion,
            adapter.zoteroVersion,
            adapter.releasesPageUrl,
          );
          return { ok: true, update: found };
        }
        manifestError = "Invalid update manifest payload";
      } else {
        manifestError = res
          ? `Update manifest returned HTTP ${res.status}`
          : "Unable to reach GitHub update manifest";
      }
    } catch (err) {
      manifestError =
        err instanceof Error ? err.message : "Failed to fetch update manifest";
    }

    // 2. Fallback source: GitHub Releases API `/releases/latest`
    try {
      const ghRes = await adapter.fetchJsonText(adapter.githubLatestReleaseUrl);
      if (
        ghRes &&
        ghRes.status >= 200 &&
        ghRes.status < 300 &&
        ghRes.text.trim()
      ) {
        let parsedRelease: unknown = null;
        try {
          parsedRelease = JSON.parse(ghRes.text);
        } catch {
          parsedRelease = null;
        }
        if (
          parsedRelease &&
          typeof parsedRelease === "object" &&
          typeof (parsedRelease as { tag_name?: unknown }).tag_name === "string"
        ) {
          const found = parseGitHubLatestRelease(
            ghRes.text,
            adapter.currentVersion,
            adapter.releasesPageUrl,
          );
          return { ok: true, update: found };
        }
      }
    } catch (err) {
      adapter.log?.("GitHub Releases fallback check failed", err);
    }

    return {
      ok: false,
      update: null,
      errorMessage:
        manifestError || "Could not check for updates (offline or unreachable)",
    };
  };

  const checkNow = (
    trigger: UpdateCheckTrigger = "manual",
  ): Promise<UpdateCheckStatus> => {
    if (stopped) {
      return Promise.resolve({ ...status });
    }
    if (inFlightCheck) {
      return inFlightCheck;
    }

    const run = (async (): Promise<UpdateCheckStatus> => {
      updateStatus({
        state: "checking",
        lastTrigger: trigger,
        errorMessage: undefined,
      });

      const result = await fetchAvailableUpdate();
      if (stopped) {
        return { ...status };
      }

      if (!result.ok) {
        updateStatus({
          state: "error",
          lastTrigger: trigger,
          errorMessage: result.errorMessage,
        });
        if (trigger === "manual") {
          adapter.notifyManualCheckResult?.({ ...status });
        }
        return { ...status };
      }

      const checkedAt = now();
      adapter.setLastCheckedAt(checkedAt);

      if (result.update) {
        const available = result.update;
        if (trigger === "manual") {
          adapter.setSkippedVersion("");
        }
        updateStatus({
          state: "available",
          availableUpdate: available,
          lastCheckedAt: checkedAt,
          lastTrigger: trigger,
          errorMessage: undefined,
        });

        if (trigger === "manual") {
          adapter.notifyManualCheckResult?.({ ...status });
        } else {
          const skipped = adapter.getSkippedVersion().trim();
          const isSkipped =
            skipped.length > 0 &&
            compareSemver(available.version, skipped) <= 0;
          if (!isSkipped && lastNotifiedVersion !== available.version) {
            lastNotifiedVersion = available.version;
            adapter.notifyUpdateAvailable(available, trigger);
          }
        }
      } else {
        updateStatus({
          state: "up-to-date",
          availableUpdate: null,
          lastCheckedAt: checkedAt,
          lastTrigger: trigger,
          errorMessage: undefined,
        });
        if (trigger === "manual") {
          adapter.notifyManualCheckResult?.({ ...status });
        }
      }

      return { ...status };
    })();

    inFlightCheck = run.finally(() => {
      inFlightCheck = null;
    });
    return inFlightCheck;
  };

  const installAvailableUpdate = async (): Promise<UpdateCheckStatus> => {
    const update = status.availableUpdate;
    if (stopped || !update) {
      return { ...status };
    }
    updateStatus({
      state: "installing",
      errorMessage: undefined,
    });
    try {
      const res = await adapter.installUpdate(update);
      if (stopped) {
        return { ...status };
      }
      if (res.ok) {
        updateStatus({
          state: res.method === "addon-manager" ? "installed" : "available",
          errorMessage: res.message,
        });
      } else {
        updateStatus({
          state: "error",
          errorMessage: res.message || "Update installation failed",
        });
      }
    } catch (err) {
      if (!stopped) {
        updateStatus({
          state: "error",
          errorMessage:
            err instanceof Error ? err.message : "Update installation failed",
        });
      }
    }
    return { ...status };
  };

  return {
    start() {
      if (started && !stopped) {
        return;
      }
      stopped = false;
      started = true;
      status = {
        ...status,
        enabled: adapter.isAutoCheckEnabled(),
        lastCheckedAt: adapter.getLastCheckedAt(),
      };
      emit();
      armAutomaticSchedule(true);
    },
    stop() {
      stopped = true;
      started = false;
      clearTimers();
      listeners.clear();
      inFlightCheck = null;
    },
    getStatus() {
      return {
        ...status,
        availableUpdate: status.availableUpdate
          ? { ...status.availableUpdate }
          : null,
      };
    },
    onStatusChange(listener: UpdateStatusListener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setEnabled(enabled: boolean) {
      const next = Boolean(enabled);
      adapter.setAutoCheckEnabled(next);
      updateStatus({ enabled: next });
      if (next && started && !stopped) {
        armAutomaticSchedule(false);
      } else {
        clearTimers();
      }
    },
    checkNow,
    installAvailableUpdate,
    skipVersion(version: string) {
      const clean = version.trim().replace(/^v/i, "");
      if (clean) {
        adapter.setSkippedVersion(clean);
        lastNotifiedVersion = clean;
      }
    },
  };
}
