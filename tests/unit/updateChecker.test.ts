import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DAILY_HEARTBEAT_INTERVAL_MS,
  DEFAULT_GITHUB_LATEST_RELEASE_API_URL,
  DEFAULT_RELEASES_PAGE_URL,
  DEFAULT_UPDATE_MANIFEST_URL,
  STARTUP_UPDATE_DELAY_MS,
  UPDATE_CHECK_INTERVAL_MS,
  compareSemver,
  createUpdateCheckerController,
  isDailyCheckDue,
  isTrustedUpdateDownloadUrl,
  isValidUpdateHash,
  isZoteroVersionCompatible,
  parseGitHubLatestRelease,
  parseUpdateManifest,
  type AvailablePluginUpdate,
  type UpdateCheckStatus,
  type UpdateCheckerRuntimeAdapter,
} from "../../src/shared/updateChecker";

const ADDON_ID = "prism-notes@lemingshen.github.io";
const SAMPLE_SHA512 = `sha512:${"a".repeat(128)}`;

function buildManifestJson(
  updates: Array<{
    version: string;
    update_link: string;
    update_hash?: string;
    strict_min_version?: string;
    strict_max_version?: string;
  }>,
): string {
  return JSON.stringify({
    addons: {
      [ADDON_ID]: {
        updates: updates.map((u) => ({
          version: u.version,
          update_link: u.update_link,
          ...(u.update_hash ? { update_hash: u.update_hash } : {}),
          applications: {
            zotero: {
              ...(u.strict_min_version
                ? { strict_min_version: u.strict_min_version }
                : {}),
              ...(u.strict_max_version
                ? { strict_max_version: u.strict_max_version }
                : {}),
            },
          },
        })),
      },
    },
  });
}

describe("Automatic Startup & Daily Update Checker (REQ-25)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("compares SemVer versions accurately including prereleases and leading v", () => {
    expect(compareSemver("0.1.0", "0.1.0")).toBe(0);
    expect(compareSemver("v0.1.1", "0.1.0")).toBe(1);
    expect(compareSemver("0.2.0", "0.1.9")).toBe(1);
    expect(compareSemver("1.0.0", "0.99.99")).toBe(1);
    expect(compareSemver("0.2.0-beta.1", "0.2.0")).toBe(-1);
    expect(compareSemver("0.2.0-beta.2", "0.2.0-beta.1")).toBe(1);
    expect(compareSemver("0.2.0-beta.1", "0.1.9")).toBe(1);
  });

  it("enforces Zotero version compatibility bounds with wildcard support", () => {
    expect(isZoteroVersionCompatible("7.0.15", "7.0", "11.*")).toBe(true);
    expect(isZoteroVersionCompatible("8.0-beta.12", "7.0", "11.*")).toBe(true);
    expect(isZoteroVersionCompatible("11.9.0", "7.0", "11.*")).toBe(true);
    expect(isZoteroVersionCompatible("6.0.36", "7.0", "11.*")).toBe(false);
    expect(isZoteroVersionCompatible("12.0.0", "7.0", "11.*")).toBe(false);
  });

  it("validates trusted GitHub .xpi download URLs and SHA-512/SHA-256 hashes", () => {
    expect(
      isTrustedUpdateDownloadUrl(
        "https://github.com/lemingshen/Prism-Notes/releases/download/v0.2.0/prism-notes.xpi",
      ),
    ).toBe(true);
    expect(
      isTrustedUpdateDownloadUrl(
        "https://objects.githubusercontent.com/github-production-release-asset/prism-notes.xpi",
      ),
    ).toBe(true);
    // Reject HTTP, untrusted hosts, javascript:, non-.xpi, and control chars
    expect(
      isTrustedUpdateDownloadUrl(
        "http://github.com/lemingshen/Prism-Notes/releases/download/v0.2.0/prism-notes.xpi",
      ),
    ).toBe(false);
    expect(
      isTrustedUpdateDownloadUrl("https://evil.example/prism-notes.xpi"),
    ).toBe(false);
    expect(
      isTrustedUpdateDownloadUrl(
        "https://github.com/other/repo/releases/download/v0.2.0/prism-notes.xpi",
      ),
    ).toBe(false);
    expect(
      isTrustedUpdateDownloadUrl(
        "https://github.com/lemingshen/Prism-Notes/releases/download/v0.2.0/not-an-xpi.exe",
      ),
    ).toBe(false);
    expect(isTrustedUpdateDownloadUrl("javascript:alert(1)")).toBe(false);

    expect(isValidUpdateHash(SAMPLE_SHA512)).toBe(true);
    expect(isValidUpdateHash(`sha256:${"f".repeat(64)}`)).toBe(true);
    expect(isValidUpdateHash("md5:123456")).toBe(false);
  });

  it("parses update.json manifests, filters incompatible/untrusted entries, and falls back to GitHub Releases API", () => {
    const manifest = buildManifestJson([
      {
        version: "0.1.0",
        update_link:
          "https://github.com/lemingshen/Prism-Notes/releases/download/v0.1.0/prism-notes.xpi",
        strict_min_version: "7.0",
        strict_max_version: "11.*",
      },
      {
        version: "0.2.0",
        update_link:
          "https://github.com/lemingshen/Prism-Notes/releases/download/v0.2.0/prism-notes.xpi",
        update_hash: SAMPLE_SHA512,
        strict_min_version: "7.0",
        strict_max_version: "11.*",
      },
      {
        version: "0.9.0",
        update_link:
          "https://github.com/lemingshen/Prism-Notes/releases/download/v0.9.0/prism-notes.xpi",
        strict_min_version: "12.0",
        strict_max_version: "13.*",
      },
      {
        version: "9.9.9",
        update_link: "https://evil.example/malware.xpi",
        strict_min_version: "7.0",
        strict_max_version: "11.*",
      },
    ]);

    const found = parseUpdateManifest(manifest, ADDON_ID, "0.1.0", "8.0.1");
    expect(found).not.toBeNull();
    expect(found?.version).toBe("0.2.0");
    expect(found?.updateHash).toBe(SAMPLE_SHA512);
    expect(found?.releaseUrl).toBe(
      "https://github.com/lemingshen/Prism-Notes/releases/tag/v0.2.0",
    );

    // Already on 0.2.0 -> no update
    expect(
      parseUpdateManifest(manifest, ADDON_ID, "0.2.0", "8.0.1"),
    ).toBeNull();

    // GitHub API fallback parsing
    const ghPayload = JSON.stringify({
      tag_name: "v0.3.0",
      draft: false,
      prerelease: false,
      html_url: "https://github.com/lemingshen/Prism-Notes/releases/tag/v0.3.0",
      body: "New features & fixes",
      published_at: "2026-12-19T00:00:00Z",
      assets: [
        {
          name: "prism-notes.xpi",
          browser_download_url:
            "https://github.com/lemingshen/Prism-Notes/releases/download/v0.3.0/prism-notes.xpi",
        },
      ],
    });
    const ghFound = parseGitHubLatestRelease(ghPayload, "0.1.0");
    expect(ghFound?.version).toBe("0.3.0");
    expect(ghFound?.source).toBe("github-api");
    expect(ghFound?.releaseNotes).toBe("New features & fixes");
  });

  it("checks once automatically when Zotero opens and again every 24 hours via sleep-resilient heartbeat", async () => {
    let fakeNow = Date.parse("2026-12-18T10:00:00Z");
    let enabled = true;
    let lastCheckedAt: number | null = fakeNow - 1000; // Even if checked 1s ago, startup still checks once!
    let skippedVersion = "";

    let remoteManifest = buildManifestJson([
      {
        version: "0.1.0",
        update_link:
          "https://github.com/lemingshen/Prism-Notes/releases/download/v0.1.0/prism-notes.xpi",
        strict_min_version: "7.0",
        strict_max_version: "11.*",
      },
    ]);

    const fetchJsonText = vi.fn(async (url: string) => {
      if (url === DEFAULT_UPDATE_MANIFEST_URL) {
        return { status: 200, text: remoteManifest };
      }
      return { status: 404, text: "" };
    });
    const notifyUpdateAvailable = vi.fn();
    const notifyManualCheckResult = vi.fn();
    const installUpdate = vi.fn(async () => ({
      ok: true,
      method: "addon-manager" as const,
    }));

    const adapter: UpdateCheckerRuntimeAdapter = {
      addonId: ADDON_ID,
      currentVersion: "0.1.0",
      zoteroVersion: "8.0.0",
      manifestUrl: DEFAULT_UPDATE_MANIFEST_URL,
      githubLatestReleaseUrl: DEFAULT_GITHUB_LATEST_RELEASE_API_URL,
      releasesPageUrl: DEFAULT_RELEASES_PAGE_URL,
      isAutoCheckEnabled: () => enabled,
      setAutoCheckEnabled: (v) => {
        enabled = v;
      },
      getLastCheckedAt: () => lastCheckedAt,
      setLastCheckedAt: (ts) => {
        lastCheckedAt = ts;
      },
      getSkippedVersion: () => skippedVersion,
      setSkippedVersion: (v) => {
        skippedVersion = v;
      },
      fetchJsonText,
      installUpdate,
      notifyUpdateAvailable,
      notifyManualCheckResult,
      now: () => fakeNow,
    };

    const controller = createUpdateCheckerController(adapter);
    controller.start();

    // 1. Startup check fires once after STARTUP_UPDATE_DELAY_MS
    expect(fetchJsonText).not.toHaveBeenCalled();
    fakeNow += STARTUP_UPDATE_DELAY_MS;
    await vi.advanceTimersByTimeAsync(STARTUP_UPDATE_DELAY_MS);
    expect(fetchJsonText).toHaveBeenCalledTimes(1);
    expect(controller.getStatus().state).toBe("up-to-date");
    expect(controller.getStatus().lastTrigger).toBe("startup");
    expect(notifyUpdateAvailable).not.toHaveBeenCalled();

    // 2. Publish a new version remotely; 23 hours later -> NOT due yet
    remoteManifest = buildManifestJson([
      {
        version: "0.2.0",
        update_link:
          "https://github.com/lemingshen/Prism-Notes/releases/download/v0.2.0/prism-notes.xpi",
        update_hash: SAMPLE_SHA512,
        strict_min_version: "7.0",
        strict_max_version: "11.*",
      },
    ]);
    const twentyThreeHours = 23 * 60 * 60 * 1000;
    fakeNow += twentyThreeHours;
    await vi.advanceTimersByTimeAsync(twentyThreeHours);
    expect(fetchJsonText).toHaveBeenCalledTimes(1);
    expect(notifyUpdateAvailable).not.toHaveBeenCalled();

    // 3. One more hour (24h elapsed) -> daily check fires automatically & notifies!
    expect(
      isDailyCheckDue(lastCheckedAt, fakeNow + DAILY_HEARTBEAT_INTERVAL_MS),
    ).toBe(true);
    fakeNow += DAILY_HEARTBEAT_INTERVAL_MS;
    await vi.advanceTimersByTimeAsync(DAILY_HEARTBEAT_INTERVAL_MS);
    expect(fetchJsonText).toHaveBeenCalledTimes(2);
    expect(controller.getStatus().state).toBe("available");
    expect(controller.getStatus().lastTrigger).toBe("daily");
    expect(controller.getStatus().availableUpdate?.version).toBe("0.2.0");
    expect(notifyUpdateAvailable).toHaveBeenCalledTimes(1);
    expect(notifyUpdateAvailable).toHaveBeenCalledWith(
      expect.objectContaining({ version: "0.2.0" }),
      "daily",
    );

    // 4. Skipping version prevents repeated automatic reminders for v0.2.0
    controller.skipVersion("0.2.0");
    fakeNow += UPDATE_CHECK_INTERVAL_MS;
    await vi.advanceTimersByTimeAsync(UPDATE_CHECK_INTERVAL_MS);
    expect(fetchJsonText).toHaveBeenCalledTimes(3);
    expect(notifyUpdateAvailable).toHaveBeenCalledTimes(1);

    // 5. Manual check still notifies and one-click install delegates to AddonManager
    const manualStatus = await controller.checkNow("manual");
    expect(manualStatus.state).toBe("available");
    expect(notifyManualCheckResult).toHaveBeenCalledTimes(1);

    const installedStatus = await controller.installAvailableUpdate();
    expect(installUpdate).toHaveBeenCalledTimes(1);
    expect(installedStatus.state).toBe("installed");

    // 6. stop() clears all timers and listeners (zero leaks on plugin disable)
    const statusSpy = vi.fn<(s: UpdateCheckStatus) => void>();
    controller.onStatusChange(statusSpy);
    controller.stop();
    fakeNow += UPDATE_CHECK_INTERVAL_MS * 2;
    await vi.advanceTimersByTimeAsync(UPDATE_CHECK_INTERVAL_MS * 2);
    expect(fetchJsonText).toHaveBeenCalledTimes(4);
    expect(statusSpy).not.toHaveBeenCalled();
  });

  it("stays silent on automatic network errors and falls back to GitHub Releases API", async () => {
    const notifications: AvailablePluginUpdate[] = [];
    const fetchJsonText = vi.fn(async (url: string) => {
      if (url === DEFAULT_UPDATE_MANIFEST_URL) {
        return { status: 404, text: "Not Found" };
      }
      return {
        status: 200,
        text: JSON.stringify({
          tag_name: "v0.1.5",
          draft: false,
          prerelease: false,
          html_url:
            "https://github.com/lemingshen/Prism-Notes/releases/tag/v0.1.5",
          assets: [
            {
              name: "prism-notes.xpi",
              browser_download_url:
                "https://github.com/lemingshen/Prism-Notes/releases/download/v0.1.5/prism-notes.xpi",
            },
          ],
        }),
      };
    });

    const controller = createUpdateCheckerController({
      addonId: ADDON_ID,
      currentVersion: "0.1.0",
      zoteroVersion: "8.0.0",
      manifestUrl: DEFAULT_UPDATE_MANIFEST_URL,
      githubLatestReleaseUrl: DEFAULT_GITHUB_LATEST_RELEASE_API_URL,
      releasesPageUrl: DEFAULT_RELEASES_PAGE_URL,
      isAutoCheckEnabled: () => true,
      setAutoCheckEnabled: () => undefined,
      getLastCheckedAt: () => null,
      setLastCheckedAt: () => undefined,
      getSkippedVersion: () => "",
      setSkippedVersion: () => undefined,
      fetchJsonText,
      installUpdate: async () => ({ ok: true, method: "addon-manager" }),
      notifyUpdateAvailable: (u) => {
        notifications.push(u);
      },
    });

    const res = await controller.checkNow("startup");
    expect(res.state).toBe("available");
    expect(res.availableUpdate?.version).toBe("0.1.5");
    expect(res.availableUpdate?.source).toBe("github-api");
    expect(notifications).toHaveLength(1);
    controller.stop();
  });

  it("reports error instead of false up-to-date when endpoints return captive-portal HTML", async () => {
    const fetchJsonText = vi.fn(async () => ({
      status: 200,
      text: "<html><body>Sign in to Wi-Fi</body></html>",
    }));

    const controller = createUpdateCheckerController({
      addonId: ADDON_ID,
      currentVersion: "0.1.1",
      zoteroVersion: "8.0.0",
      manifestUrl: DEFAULT_UPDATE_MANIFEST_URL,
      githubLatestReleaseUrl: DEFAULT_GITHUB_LATEST_RELEASE_API_URL,
      releasesPageUrl: DEFAULT_RELEASES_PAGE_URL,
      isAutoCheckEnabled: () => true,
      setAutoCheckEnabled: () => undefined,
      getLastCheckedAt: () => null,
      setLastCheckedAt: () => undefined,
      getSkippedVersion: () => "",
      setSkippedVersion: () => undefined,
      fetchJsonText,
      installUpdate: async () => ({ ok: true, method: "addon-manager" }),
      notifyUpdateAvailable: () => undefined,
    });

    const res = await controller.checkNow("manual");
    expect(res.state).toBe("error");
    expect(res.errorMessage).toContain("Invalid update manifest");
    expect(fetchJsonText).toHaveBeenCalledTimes(2);
    controller.stop();
  });
});
