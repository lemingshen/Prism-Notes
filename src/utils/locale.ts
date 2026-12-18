import { config } from "../../package.json";
import {
  formatFluentPattern,
  normalizeLocalePreference,
  normalizeSupportedLocale,
  parseFluentFtl,
  type I18nArgs,
  type I18nBundle,
  type LocalePreference,
  type SupportedLocale,
} from "../shared/i18n";
import type { FluentMessageId } from "../../typings/i10n";
import { getPref, setPref } from "./prefs";

export {
  initLocale,
  getString,
  getStringWithFallback,
  getLocaleID,
  getDetectedZoteroLocaleTag,
  getPluginLocalePreference,
  setPluginLocalePreference,
  getActiveLocaleTag,
  getEditorI18nBundle,
  getPreferencesI18nBundle,
  getMainWindowI18nBundle,
  onLocaleChange,
  clearLocaleCaches,
};

type FtlFileName =
  "addon.ftl" | "mainWindow.ftl" | "preferences.ftl" | "editor.ftl";

type LocaleChangeListener = (
  activeLocale: SupportedLocale,
  preference: LocalePreference,
) => void;

const catalogCache = new Map<string, Record<string, string>>();
const mergedBundleCache = new Map<string, I18nBundle>();
const localeChangeListeners = new Set<LocaleChangeListener>();

function initLocale(): void {
  const LocalizationCtor =
    typeof Localization === "undefined"
      ? ztoolkit.getGlobal("Localization")
      : Localization;
  const l10n = new LocalizationCtor(
    [
      `${config.addonRef}-addon.ftl`,
      `${config.addonRef}-mainWindow.ftl`,
      `${config.addonRef}-preferences.ftl`,
      `${config.addonRef}-editor.ftl`,
    ],
    true,
  );
  addon.data.locale = {
    current: l10n,
    resolveMessage: (
      id: string,
      args?: Record<string, string | number | null>,
    ) => resolveMessageById(id, args),
  };
  clearLocaleCaches();
}

function clearLocaleCaches(): void {
  catalogCache.clear();
  mergedBundleCache.clear();
}

/**
 * Detects Zotero's own application UI locale mapped onto one of Prism Notes'
 * 6 shipped locales (`en-US`, `en-GB`, `zh-CN`, `zh-TW`, `ja-JP`, `ko-KR`).
 */
function getDetectedZoteroLocaleTag(): SupportedLocale {
  try {
    const servicesLocale = Services?.locale as unknown as {
      appLocaleAsBCP47?: string;
      appLocalesAsBCP47?: string[];
    };
    const appLocale =
      servicesLocale?.appLocaleAsBCP47 ||
      servicesLocale?.appLocalesAsBCP47?.[0];
    if (appLocale) {
      return normalizeSupportedLocale(appLocale);
    }
    const zoteroLocale = (Zotero as unknown as { locale?: string })?.locale;
    if (zoteroLocale) {
      return normalizeSupportedLocale(zoteroLocale);
    }
  } catch {
    // Fall back to en-US
  }
  return "en-US";
}

function getPluginLocalePreference(): LocalePreference {
  try {
    return normalizeLocalePreference(getPref("pluginLocale"));
  } catch {
    return "auto";
  }
}

function getActiveLocaleTag(): SupportedLocale {
  const pref = getPluginLocalePreference();
  if (pref !== "auto") {
    return pref;
  }
  return getDetectedZoteroLocaleTag();
}

function setPluginLocalePreference(nextPref: LocalePreference): void {
  const normalized = normalizeLocalePreference(nextPref);
  const current = getPluginLocalePreference();
  if (normalized !== current) {
    setPref("pluginLocale", normalized);
  }
  clearLocaleCaches();
  const active = getActiveLocaleTag();
  for (const listener of Array.from(localeChangeListeners)) {
    try {
      listener(active, normalized);
    } catch (err) {
      ztoolkit.log("Locale change listener threw", err);
    }
  }
}

function onLocaleChange(listener: LocaleChangeListener): () => void {
  localeChangeListeners.add(listener);
  return () => {
    localeChangeListeners.delete(listener);
  };
}

function readBundledFtl(
  locale: SupportedLocale,
  fileName: FtlFileName,
): string {
  try {
    if (typeof rootURI === "string" && rootURI) {
      const base = rootURI.endsWith("/") ? rootURI : `${rootURI}/`;
      const url = `${base}locale/${locale}/${config.addonRef}-${fileName}`;
      if (typeof Zotero.File?.getContentsFromURL === "function") {
        return Zotero.File.getContentsFromURL(url) || "";
      }
    }
  } catch {
    // Ignore missing locale file errors
  }
  return "";
}

function getCatalogForLocale(
  locale: SupportedLocale,
  fileName: FtlFileName,
): Record<string, string> {
  const cacheKey = `${locale}:${fileName}`;
  const cached = catalogCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const raw = readBundledFtl(locale, fileName);
  const parsed = raw ? parseFluentFtl(raw, `${config.addonRef}-`) : {};
  catalogCache.set(cacheKey, parsed);
  return parsed;
}

function getMergedI18nBundle(fileName: FtlFileName): I18nBundle {
  const locale = getActiveLocaleTag();
  const cacheKey = `${locale}:${fileName}`;
  const cached = mergedBundleCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const enMessages = getCatalogForLocale("en-US", fileName);
  const merged =
    locale === "en-US"
      ? enMessages
      : { ...enMessages, ...getCatalogForLocale(locale, fileName) };

  const bundle: I18nBundle = {
    locale,
    messages: merged,
  };
  mergedBundleCache.set(cacheKey, bundle);
  return bundle;
}

/**
 * Loads the active Mozilla Fluent (`editor.ftl`) bundle from the offline XPI
 * package (falling back per-key to `en-US`) so sandboxed `<iframe type="content">`
 * UIs stay 100% isolated from Zotero/XPCOM while sharing the exact `.ftl`
 * catalog as the single source of truth (REQ-28 AC2, NFR-06, NFR-09).
 */
function getEditorI18nBundle(): I18nBundle {
  return getMergedI18nBundle("editor.ftl");
}

function getPreferencesI18nBundle(): I18nBundle {
  return getMergedI18nBundle("preferences.ftl");
}

function getMainWindowI18nBundle(): I18nBundle {
  return getMergedI18nBundle("mainWindow.ftl");
}

function lookupBundledMessage(
  id: string,
  branch?: string,
  args?: I18nArgs,
): string | null {
  const lookupKey = branch ? `${id}.${branch}` : id;
  const files: FtlFileName[] = [
    "editor.ftl",
    "mainWindow.ftl",
    "preferences.ftl",
    "addon.ftl",
  ];
  for (const file of files) {
    const bundle = getMergedI18nBundle(file);
    const pattern = bundle.messages[lookupKey];
    if (pattern !== undefined) {
      return formatFluentPattern(pattern, args);
    }
  }
  return null;
}

function resolveMessageById(
  localeString: string,
  args?: Record<string, string | number | null>,
  branch?: string,
): string | null {
  // Always honor an explicit plugin language override immediately across Chrome & toasts
  if (getPluginLocalePreference() !== "auto") {
    const overridden = lookupBundledMessage(localeString, branch, args);
    if (overridden !== null) {
      return overridden;
    }
  }

  const localStringWithPrefix = `${config.addonRef}-${localeString}`;
  const pattern = addon.data.locale?.current.formatMessagesSync([
    { id: localStringWithPrefix, args },
  ])[0];

  if (pattern) {
    if (branch && pattern.attributes) {
      const val = pattern.attributes.find(
        (attr) => attr.name === branch,
      )?.value;
      if (val) {
        return val;
      }
    }
    if (pattern.value) {
      return pattern.value;
    }
  }

  // Fallback to bundled offline FTL reader if Gecko's Localization doesn't include the locale
  return lookupBundledMessage(localeString, branch, args);
}

function getString(localeString: FluentMessageId): string;
function getString(localeString: FluentMessageId, branch: string): string;
function getString(
  localeString: FluentMessageId,
  options: { branch?: string; args?: Record<string, string | number | null> },
): string;
function getString(
  localeString: FluentMessageId,
  branchOrOptions?:
    string | { branch?: string; args?: Record<string, string | number | null> },
): string {
  if (typeof branchOrOptions === "string") {
    return _getString(localeString, { branch: branchOrOptions });
  }
  return _getString(localeString, branchOrOptions);
}

function _getString(
  localeString: FluentMessageId,
  options: {
    branch?: string;
    args?: Record<string, string | number | null>;
  } = {},
): string {
  const { branch, args } = options;
  const resolved = resolveMessageById(localeString, args, branch);
  if (resolved !== null) {
    return resolved;
  }
  return `${config.addonRef}-${localeString}`;
}

function getStringWithFallback(
  localeString: FluentMessageId,
  fallback: string,
  args?: Record<string, string | number | null>,
): string {
  try {
    const resolved = resolveMessageById(localeString, args);
    if (resolved) {
      return resolved;
    }
  } catch {
    // Fall back gracefully when Localization is not initialized
  }
  return fallback;
}

function getLocaleID(id: FluentMessageId): string {
  return `${config.addonRef}-${id}`;
}
