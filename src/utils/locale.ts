import { config } from "../../package.json";
import type { FluentMessageId } from "../../typings/i10n";

export { initLocale, getString, getLocaleID };

function initLocale(): void {
  const LocalizationCtor =
    typeof Localization === "undefined"
      ? ztoolkit.getGlobal("Localization")
      : Localization;
  const l10n = new LocalizationCtor([`${config.addonRef}-addon.ftl`], true);
  addon.data.locale = {
    current: l10n,
  };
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
  const localStringWithPrefix = `${config.addonRef}-${localeString}`;
  const { branch, args } = options;
  const pattern = addon.data.locale?.current.formatMessagesSync([
    { id: localStringWithPrefix, args },
  ])[0];

  if (!pattern) {
    return localStringWithPrefix;
  }
  if (branch && pattern.attributes) {
    return (
      pattern.attributes.find((attr) => attr.name === branch)?.value ||
      localStringWithPrefix
    );
  }
  return pattern.value || localStringWithPrefix;
}

function getLocaleID(id: FluentMessageId): string {
  return `${config.addonRef}-${id}`;
}
