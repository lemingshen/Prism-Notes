import { formatFluentPattern } from "../shared/i18n";
import {
  LOCALE_METADATA,
  createLocaleFlagSvg,
  getLocaleMetadata,
  type LocalePreference,
} from "../shared/locales";
import { isBuiltinTemplateModified } from "../shared/builtinTemplates";
import {
  ANNOTATION_TEMPLATE_PRESETS,
  ANNOTATION_TEMPLATE_VARIABLES,
  DEFAULT_ANNOTATION_TEMPLATE,
  ZOTERO_ANNOTATION_COLORS,
  extractHighlightColorFromPdfUri,
  renderAnnotationTemplatePreview,
} from "../shared/pdfAnnotations";
import {
  FACTORY_RESET_PREFERENCES,
  PRISM_PREFERENCE_PANE_HELP_URL,
  buildPreferencePaneRegistrationOptions,
  filterTemplatesForPreferences,
  getPreferencePaneId,
} from "../shared/preferencesPane";
import { createTemplateIconElement } from "../shared/templateIcons";
import { hasAnyModifiedOrMissingBuiltin } from "../shared/templatePool";
import {
  DEFAULT_TYPOGRAPHY,
  clampEditorFontSize,
  clampEditorLineHeight,
  clampEditorMaxWidth,
  isTypographyFontPresetId,
  resolveEditorFontFamilyCss,
  sanitizeFontFamilyPreference,
} from "../shared/typography";
import type { NoteTemplate, TemplatePool } from "../shared/types";
import {
  getDetectedZoteroLocaleTag,
  getPluginLocalePreference,
  getPreferencesI18nBundle,
  getString,
  onLocaleChange,
  setPluginLocalePreference,
} from "../utils/locale";
import { getPref, setPref } from "../utils/prefs";
import {
  applyTemplateToActiveOrNewNote,
  getActiveContextItemMetadata,
} from "./EmbeddedNoteHost";
import { observeAppearanceSettingsChanges } from "./noteBridgeOps";
import { openTemplateGalleryWindow } from "./templateGalleryWindow";
import {
  deleteTemplate,
  duplicateTemplate,
  getTemplatePool,
  moveTemplateRelative,
  onTemplatePoolChange,
  restoreAllBuiltinTemplates,
  restoreBuiltinTemplate,
  setDefaultNewNoteTemplateId,
} from "./templateStore";
import {
  getTemplateSyncStatus,
  onTemplateSyncStatusChange,
  setTemplateSyncEnabled,
  syncTemplatePoolNow,
  type TemplateSyncStatus,
} from "./templateSync";
import {
  checkForPluginUpdatesNow,
  getUpdateCheckStatus,
  installAvailablePluginUpdate,
  onUpdateStatusChange,
  openReleasesPage,
  setAutoCheckUpdatesEnabled,
  type UpdateCheckStatus,
} from "./updateService";

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const cleanupByWindow = new WeakMap<Window, () => void>();
const refreshByWindow = new WeakMap<Window, () => void>();
let registeredPaneId: string | null = null;
let registerPending = false;

interface XulMenulistElement extends HTMLElement {
  value: string;
  selectedItem?: Element | null;
  menupopup?: Element | null;
}

function createHtmlEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
): HTMLElementTagNameMap[K] {
  return doc.createElementNS(XHTML_NS, tag) as HTMLElementTagNameMap[K];
}

function createTemplateSvgIcon(doc: Document, templateId: string): Element {
  return createTemplateIconElement(doc, templateId, 14);
}

function confirmChromeAction(
  win: Window,
  title: string,
  message: string,
): boolean {
  try {
    if (typeof Services?.prompt?.confirm === "function") {
      return Services.prompt.confirm(
        win as unknown as mozIDOMWindowProxy,
        title,
        message,
      );
    }
  } catch {
    // Fall back to window.confirm below
  }
  return typeof win.confirm === "function" ? win.confirm(message) : true;
}

function openManagerWindow(
  win: Window,
  options: {
    selectedTemplateId?: string;
    initialAction?: "create" | "edit";
  } = {},
): void {
  const mainWin =
    (Zotero.getMainWindow?.() as Window | null | undefined) ?? win;
  openTemplateGalleryWindow({
    parentWindow: mainWin,
    mode: "insert",
    selectedTemplateId: options.selectedTemplateId,
    initialAction: options.initialAction,
    contextItem: getActiveContextItemMetadata(),
    onUseTemplate: async (tpl) => {
      await applyTemplateToActiveOrNewNote(tpl);
    },
  });
}

export function getRegisteredPreferencePaneId(): string {
  return registeredPaneId ?? getPreferencePaneId(addon.data.config.addonRef);
}

/**
 * Opens Zotero Settings directly to the Prism Notes preferences pane
 * (optionally scrolling to a specific section selector).
 */
export function openPrismPreferences(scrollTo?: string): void {
  const paneId = getRegisteredPreferencePaneId();
  try {
    const openPrefs = (
      Zotero as unknown as {
        Utilities?: {
          Internal?: {
            openPreferences?: (
              id?: string,
              options?: { scrollTo?: string; action?: string },
            ) => void;
          };
        };
      }
    )?.Utilities?.Internal?.openPreferences;
    if (typeof openPrefs === "function") {
      openPrefs(paneId, scrollTo ? { scrollTo } : {});
      return;
    }
    const mainWin = Zotero.getMainWindow?.() as
      | (Window & {
          ZoteroPane?: { openPreferences?: (id?: string) => void };
        })
      | null
      | undefined;
    mainWin?.ZoteroPane?.openPreferences?.(paneId);
  } catch (err) {
    ztoolkit.log("Failed to open Prism Notes preference pane", err);
  }
}

export function registerPreferencePane(): void {
  if (registeredPaneId || registerPending) {
    return;
  }
  const paneOptions = buildPreferencePaneRegistrationOptions({
    addonID: addon.data.config.addonID,
    addonRef: addon.data.config.addonRef,
    rootURI,
    label: getString("prefs-title"),
  });
  registerPending = true;
  const result = Zotero.PreferencePanes.register(paneOptions);
  void Promise.resolve(result)
    .then((paneId) => {
      registerPending = false;
      const resolvedId =
        typeof paneId === "string" && paneId ? paneId : paneOptions.id;
      if (!addon.data.alive) {
        Zotero.PreferencePanes.unregister?.(resolvedId);
        return;
      }
      registeredPaneId = resolvedId;
    })
    .catch((err) => {
      registerPending = false;
      ztoolkit.log("Failed to register Prism Notes preference pane", err);
    });
}

/**
 * Unregisters the Prism Notes preferences pane and detaches any active
 * listeners on an open Zotero Preferences window during plugin shutdown (REQ-25 AC1 / REQ-26 AC1).
 */
export function unregisterPreferencePane(): void {
  const openPrefsWin = addon.data.prefsWindow;
  if (openPrefsWin) {
    teardownPrefsScripts(openPrefsWin);
  }

  const paneIdToUnregister =
    registeredPaneId ?? getPreferencePaneId(addon.data.config.addonRef);
  if (
    paneIdToUnregister &&
    typeof Zotero.PreferencePanes?.unregister === "function"
  ) {
    try {
      Zotero.PreferencePanes.unregister(paneIdToUnregister);
    } catch {
      // Ignore if Zotero already auto-unregistered the pane
    }
  }
  registeredPaneId = null;
  registerPending = false;
}

export function refreshPrefsScripts(win: Window): void {
  refreshByWindow.get(win)?.();
}

export function teardownPrefsScripts(win: Window): void {
  try {
    cleanupByWindow.get(win)?.();
  } catch {
    // Ignore cleanup errors on closing preferences window
  }
  cleanupByWindow.delete(win);
  refreshByWindow.delete(win);
  if (addon.data.prefsWindow === win) {
    addon.data.prefsWindow = undefined;
  }
}

export function registerPrefsScripts(
  win: Window,
  detachBootstrap?: () => void,
): void {
  teardownPrefsScripts(win);
  addon.data.prefsWindow = win;
  const doc = win.document;
  const ref = addon.data.config.addonRef;
  const prefL10n = (key: string): string => `${ref}-${key}`;

  const sectionNav = doc.getElementById(`zotero-prefpane-${ref}-sectionNav`);
  const openDocsBtn = doc.getElementById(
    `zotero-prefpane-${ref}-openDocsBtn`,
  ) as HTMLButtonElement | null;
  const paneRootEl = doc.getElementById(`zotero-prefpane-${ref}-root`);
  const languageAutoBtn = doc.getElementById(
    `zotero-prefpane-${ref}-languageAutoBtn`,
  ) as HTMLButtonElement | null;
  const languageGridEl = doc.getElementById(
    `zotero-prefpane-${ref}-languageGrid`,
  );
  const defaultViewModeSelect = doc.getElementById(
    `zotero-prefpane-${ref}-defaultViewMode`,
  ) as XulMenulistElement | null;
  const defaultSelect = doc.getElementById(
    `zotero-prefpane-${ref}-defaultNewNoteTemplateId`,
  ) as XulMenulistElement | null;
  const countBadge = doc.getElementById(`zotero-prefpane-${ref}-templateCount`);
  const newTemplateBtn = doc.getElementById(
    `zotero-prefpane-${ref}-newTemplate`,
  ) as HTMLButtonElement | null;
  const openGalleryBtn = doc.getElementById(
    `zotero-prefpane-${ref}-openTemplateGallery`,
  ) as HTMLButtonElement | null;
  const restoreAllBtn = doc.getElementById(
    `zotero-prefpane-${ref}-restoreAllBuiltins`,
  ) as HTMLButtonElement | null;
  const syncCheckbox = doc.getElementById(
    `zotero-prefpane-${ref}-syncTemplatesViaZotero`,
  ) as (HTMLElement & { checked?: boolean }) | null;
  const syncStatusCard = doc.getElementById(
    `zotero-prefpane-${ref}-syncStatusCard`,
  );
  const syncStatusText = doc.getElementById(
    `zotero-prefpane-${ref}-syncStatusText`,
  );
  const syncNowBtn = doc.getElementById(
    `zotero-prefpane-${ref}-syncTemplatesNow`,
  ) as HTMLButtonElement | null;
  const autoUpdatesCheckbox = doc.getElementById(
    `zotero-prefpane-${ref}-autoCheckUpdates`,
  ) as (HTMLElement & { checked?: boolean }) | null;
  const updateStatusCard = doc.getElementById(
    `zotero-prefpane-${ref}-updateStatusCard`,
  );
  const updateStatusText = doc.getElementById(
    `zotero-prefpane-${ref}-updateStatusText`,
  );
  const updateStatusSub = doc.getElementById(
    `zotero-prefpane-${ref}-updateStatusSub`,
  );
  const checkUpdatesBtn = doc.getElementById(
    `zotero-prefpane-${ref}-checkUpdatesNow`,
  ) as HTMLButtonElement | null;
  const installUpdateBtn = doc.getElementById(
    `zotero-prefpane-${ref}-installUpdateBtn`,
  ) as HTMLButtonElement | null;
  const releaseNotesBtn = doc.getElementById(
    `zotero-prefpane-${ref}-releaseNotesBtn`,
  ) as HTMLButtonElement | null;
  const listContainer = doc.getElementById(
    `zotero-prefpane-${ref}-templateList`,
  );
  const templateFilterInput = doc.getElementById(
    `zotero-prefpane-${ref}-templateFilter`,
  ) as HTMLInputElement | null;
  const resetAllPrefsBtn = doc.getElementById(
    `zotero-prefpane-${ref}-resetAllPrefs`,
  ) as HTMLButtonElement | null;
  const fontFamilyPresetSelect = doc.getElementById(
    `zotero-prefpane-${ref}-editorFontFamilyPreset`,
  ) as XulMenulistElement | null;
  const customFontRow = doc.getElementById(
    `zotero-prefpane-${ref}-editorFontFamilyCustomRow`,
  ) as HTMLElement | null;
  const customFontInput = doc.getElementById(
    `zotero-prefpane-${ref}-editorFontFamilyCustom`,
  ) as HTMLInputElement | null;
  const fontSizeInput = doc.getElementById(
    `zotero-prefpane-${ref}-editorFontSize`,
  ) as HTMLInputElement | null;
  const lineHeightInput = doc.getElementById(
    `zotero-prefpane-${ref}-editorLineHeight`,
  ) as HTMLInputElement | null;
  const maxWidthInput = doc.getElementById(
    `zotero-prefpane-${ref}-editorMaxWidth`,
  ) as HTMLInputElement | null;
  const typoMetricsEl = doc.getElementById(
    `zotero-prefpane-${ref}-typoMetrics`,
  );
  const typoSampleEl = doc.getElementById(
    `zotero-prefpane-${ref}-typoSample`,
  ) as HTMLElement | null;
  const resetTypoBtn = doc.getElementById(
    `zotero-prefpane-${ref}-resetTypography`,
  ) as HTMLButtonElement | null;
  const preserveHighlightCheckbox = doc.getElementById(
    `zotero-prefpane-${ref}-preserveHighlightColor`,
  ) as (HTMLElement & { checked?: boolean }) | null;
  const annotationTemplateTextarea = doc.getElementById(
    `zotero-prefpane-${ref}-annotationTemplate`,
  ) as HTMLTextAreaElement | null;
  const annotationPresetBar = doc.getElementById(
    `zotero-prefpane-${ref}-annotationPresetBar`,
  );
  const resetAnnotationTemplateBtn = doc.getElementById(
    `zotero-prefpane-${ref}-resetAnnotationTemplate`,
  ) as HTMLButtonElement | null;
  const annotationVarChips = doc.getElementById(
    `zotero-prefpane-${ref}-annotationVarChips`,
  );
  const annotationColorSwatches = doc.getElementById(
    `zotero-prefpane-${ref}-annotationColorSwatches`,
  );
  const annotationRenderedPreview = doc.getElementById(
    `zotero-prefpane-${ref}-annotationRenderedPreview`,
  );
  const annotationMarkdownPreview = doc.getElementById(
    `zotero-prefpane-${ref}-annotationMarkdownPreview`,
  );

  if (
    !listContainer &&
    !defaultSelect &&
    !restoreAllBtn &&
    !fontFamilyPresetSelect &&
    !annotationTemplateTextarea &&
    !checkUpdatesBtn
  ) {
    return;
  }

  const populateDefaultSelector = (pool: TemplatePool): void => {
    if (!defaultSelect) {
      return;
    }
    const popup =
      defaultSelect.menupopup ?? defaultSelect.querySelector("menupopup");
    if (!popup) {
      return;
    }
    popup.textContent = "";
    const createXul = (
      doc as unknown as { createXULElement?: (tag: string) => Element }
    ).createXULElement;
    let selectedMenuItem: Element | null = null;
    for (const tpl of pool.templates) {
      const item =
        typeof createXul === "function"
          ? createXul.call(doc, "menuitem")
          : doc.createElement("menuitem");
      item.setAttribute("value", tpl.id);
      item.setAttribute("label", tpl.name);
      if (tpl.id === pool.defaultNewNoteTemplateId) {
        item.setAttribute("selected", "true");
        selectedMenuItem = item;
      }
      popup.appendChild(item);
    }
    defaultSelect.value = pool.defaultNewNoteTemplateId;
    defaultSelect.setAttribute("value", pool.defaultNewNoteTemplateId);
    if (selectedMenuItem && "selectedItem" in defaultSelect) {
      try {
        defaultSelect.selectedItem = selectedMenuItem;
      } catch {
        // Ignore if XUL custom element has not upgraded selectedItem yet
      }
    }
  };

  const renderTemplateCard = (
    tpl: NoteTemplate,
    idx: number,
    pool: TemplatePool,
    isFiltered: boolean,
  ): HTMLElement => {
    const isDefault = tpl.id === pool.defaultNewNoteTemplateId;
    const total = pool.templates.length;
    const prevTpl = idx > 0 ? pool.templates[idx - 1] : null;
    const nextTpl = idx < total - 1 ? pool.templates[idx + 1] : null;

    const card = createHtmlEl(doc, "div");
    card.className = "prism-pref-template-card";
    card.dataset.templateId = tpl.id;

    const row = createHtmlEl(doc, "div");
    row.className = "prism-pref-template-row";

    const lead = createHtmlEl(doc, "div");
    lead.className = "prism-pref-template-lead";

    const iconWrap = createHtmlEl(doc, "span");
    iconWrap.className = "prism-pref-template-icon";
    iconWrap.appendChild(createTemplateSvgIcon(doc, tpl.id));
    lead.appendChild(iconWrap);

    const info = createHtmlEl(doc, "div");
    info.className = "prism-pref-template-info";

    const titleLine = createHtmlEl(doc, "div");
    titleLine.className = "prism-pref-template-title-line";

    const nameEl = createHtmlEl(doc, "span");
    nameEl.className = "prism-pref-template-name";
    nameEl.textContent = tpl.name;
    titleLine.appendChild(nameEl);

    if (tpl.category) {
      const catPill = createHtmlEl(doc, "span");
      catPill.className = "prism-pref-template-pill";
      catPill.textContent = tpl.category;
      titleLine.appendChild(catPill);
    }

    const modified = tpl.isBuiltin && isBuiltinTemplateModified(tpl);
    const originPill = createHtmlEl(doc, "span");
    if (tpl.isBuiltin) {
      originPill.className = modified
        ? "prism-pref-template-pill is-modified"
        : "prism-pref-template-pill is-builtin";
      originPill.setAttribute(
        "data-l10n-id",
        prefL10n(
          modified
            ? "pref-template-badge-customized"
            : "pref-template-badge-builtin",
        ),
      );
      originPill.textContent = modified ? "Customized" : "Built-in";
    } else {
      originPill.className = "prism-pref-template-pill";
      originPill.setAttribute(
        "data-l10n-id",
        prefL10n("pref-template-badge-custom"),
      );
      originPill.textContent = "Custom";
    }
    titleLine.appendChild(originPill);

    if (isDefault) {
      const defaultPill = createHtmlEl(doc, "span");
      defaultPill.className = "prism-pref-template-pill is-default";
      defaultPill.setAttribute(
        "data-l10n-id",
        prefL10n("pref-template-badge-default"),
      );
      defaultPill.textContent = "Default";
      titleLine.appendChild(defaultPill);
    }

    info.appendChild(titleLine);

    if (tpl.description) {
      const descEl = createHtmlEl(doc, "div");
      descEl.className = "prism-pref-template-desc";
      descEl.textContent = tpl.description;
      info.appendChild(descEl);
    }

    lead.appendChild(info);

    const actions = createHtmlEl(doc, "div");
    actions.className = "prism-pref-template-actions";

    const editBtn = createHtmlEl(doc, "button");
    editBtn.type = "button";
    editBtn.className = "prism-pref-btn";
    editBtn.setAttribute("data-l10n-id", prefL10n("pref-template-edit-studio"));
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", () => {
      openManagerWindow(win, {
        selectedTemplateId: tpl.id,
        initialAction: "edit",
      });
    });
    actions.appendChild(editBtn);

    const dupBtn = createHtmlEl(doc, "button");
    dupBtn.type = "button";
    dupBtn.className = "prism-pref-btn";
    dupBtn.setAttribute("data-l10n-id", prefL10n("pref-template-duplicate"));
    dupBtn.textContent = "Duplicate";
    dupBtn.addEventListener("click", () => {
      duplicateTemplate(tpl.id);
    });
    actions.appendChild(dupBtn);

    const reorderGroup = createHtmlEl(doc, "div");
    reorderGroup.className = "prism-pref-reorder-group";

    const upBtn = createHtmlEl(doc, "button");
    upBtn.type = "button";
    upBtn.className = "prism-pref-btn prism-pref-btn-icon";
    upBtn.textContent = "↑";
    upBtn.title = isFiltered ? "Clear filter to reorder templates" : "Move Up";
    upBtn.disabled = isFiltered || !prevTpl;
    upBtn.addEventListener("click", () => {
      if (!isFiltered && prevTpl) {
        moveTemplateRelative(tpl.id, prevTpl.id, "before");
      }
    });
    reorderGroup.appendChild(upBtn);

    const downBtn = createHtmlEl(doc, "button");
    downBtn.type = "button";
    downBtn.className = "prism-pref-btn prism-pref-btn-icon";
    downBtn.textContent = "↓";
    downBtn.title = isFiltered
      ? "Clear filter to reorder templates"
      : "Move Down";
    downBtn.disabled = isFiltered || !nextTpl;
    downBtn.addEventListener("click", () => {
      if (!isFiltered && nextTpl) {
        moveTemplateRelative(tpl.id, nextTpl.id, "after");
      }
    });
    reorderGroup.appendChild(downBtn);
    actions.appendChild(reorderGroup);

    if (tpl.isBuiltin && modified) {
      const restoreBtn = createHtmlEl(doc, "button");
      restoreBtn.type = "button";
      restoreBtn.className = "prism-pref-btn";
      restoreBtn.setAttribute(
        "data-l10n-id",
        prefL10n("pref-template-restore-default"),
      );
      restoreBtn.textContent = "Restore Default";
      restoreBtn.addEventListener("click", () => {
        restoreBuiltinTemplate(tpl.id);
      });
      actions.appendChild(restoreBtn);
    }

    const deleteBtn = createHtmlEl(doc, "button");
    deleteBtn.type = "button";
    deleteBtn.className = "prism-pref-btn prism-pref-btn-danger";
    deleteBtn.setAttribute("data-l10n-id", prefL10n("pref-template-delete"));
    deleteBtn.textContent = "Delete";
    deleteBtn.disabled = total <= 1;
    deleteBtn.addEventListener("click", () => {
      if (total <= 1) {
        return;
      }
      const message = tpl.isBuiltin
        ? `Remove built-in template "${tpl.name}" from your pool? You can restore it anytime via Restore All Built-in Defaults.`
        : `Permanently delete custom template "${tpl.name}"? This action cannot be undone.`;
      if (confirmChromeAction(win, "Delete Template", message)) {
        deleteTemplate(tpl.id);
      }
    });
    actions.appendChild(deleteBtn);

    row.appendChild(lead);
    row.appendChild(actions);
    card.appendChild(row);
    return card;
  };

  const renderPool = (pool: TemplatePool): void => {
    populateDefaultSelector(pool);
    const rawQuery = templateFilterInput?.value ?? "";
    const query = rawQuery.trim();
    const matchedEntries = filterTemplatesForPreferences(
      pool.templates,
      rawQuery,
    );
    if (countBadge) {
      countBadge.textContent = query
        ? `${matchedEntries.length} / ${pool.templates.length}`
        : String(pool.templates.length);
    }
    if (restoreAllBtn) {
      restoreAllBtn.disabled = !hasAnyModifiedOrMissingBuiltin(pool);
    }
    if (listContainer) {
      listContainer.textContent = "";
      if (matchedEntries.length === 0) {
        const empty = createHtmlEl(doc, "div");
        empty.className = "prism-pref-template-empty";
        empty.textContent = query
          ? `No templates match "${templateFilterInput?.value.trim() ?? ""}".`
          : "No templates available.";
        listContainer.appendChild(empty);
      } else {
        const isFiltered = query.length > 0;
        for (const { tpl, idx } of matchedEntries) {
          listContainer.appendChild(
            renderTemplateCard(tpl, idx, pool, isFiltered),
          );
        }
      }
      const docL10n = (
        doc as unknown as {
          l10n?: { translateFragment?: (el: Element) => Promise<void> };
        }
      ).l10n;
      void docL10n?.translateFragment?.(listContainer);
    }
  };

  const renderSyncStatus = (status: TemplateSyncStatus): void => {
    if (syncStatusCard) {
      syncStatusCard.setAttribute("data-state", status.state);
    }
    if (syncNowBtn) {
      syncNowBtn.disabled = !status.enabled || status.state === "syncing";
    }
    if (!syncStatusText) {
      return;
    }
    const countLabel = `${status.templateCount} ${status.templateCount === 1 ? "template" : "templates"}`;
    if (!status.enabled || status.state === "disabled") {
      syncStatusText.textContent = `Local only (${countLabel}) — enable to sync across devices via Zotero`;
    } else if (status.state === "syncing") {
      syncStatusText.textContent = "Syncing template pool with Zotero…";
    } else if (status.state === "error") {
      syncStatusText.textContent =
        status.errorMessage || "Template sync error — click Sync Now to retry";
    } else if (status.lastSyncedAt) {
      let timeStr: string;
      try {
        timeStr = new Date(status.lastSyncedAt).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        });
      } catch {
        timeStr = status.lastSyncedAt;
      }
      syncStatusText.textContent = `Synced via Zotero · ${countLabel} · ${timeStr}`;
    } else {
      syncStatusText.textContent = `Zotero Sync enabled · ${countLabel}`;
    }
  };

  const renderUpdateStatus = (status: UpdateCheckStatus): void => {
    if (updateStatusCard) {
      updateStatusCard.setAttribute("data-state", status.state);
    }
    if (autoUpdatesCheckbox) {
      autoUpdatesCheckbox.checked = status.enabled;
    }
    if (checkUpdatesBtn) {
      checkUpdatesBtn.disabled =
        status.state === "checking" || status.state === "installing";
    }
    const hasUpdate = Boolean(status.availableUpdate);
    if (installUpdateBtn) {
      installUpdateBtn.hidden = !hasUpdate || status.state === "installed";
      installUpdateBtn.disabled = status.state === "installing";
    }
    if (releaseNotesBtn) {
      releaseNotesBtn.hidden = !hasUpdate;
    }
    if (updateStatusText) {
      if (status.state === "checking") {
        updateStatusText.textContent = "Checking GitHub Releases for updates…";
      } else if (status.state === "installing" && status.availableUpdate) {
        updateStatusText.textContent = `Installing Prism Notes v${status.availableUpdate.version}…`;
      } else if (status.state === "installed" && status.availableUpdate) {
        updateStatusText.textContent = `Updated to v${status.availableUpdate.version}`;
      } else if (status.state === "available" && status.availableUpdate) {
        updateStatusText.textContent = `Update available: v${status.availableUpdate.version} (current: v${status.currentVersion})`;
      } else if (status.state === "up-to-date") {
        updateStatusText.textContent = `Prism Notes v${status.currentVersion} · Up to date`;
      } else if (status.state === "error") {
        updateStatusText.textContent =
          status.errorMessage ||
          "Update check failed — click Check for Updates to retry";
      } else {
        updateStatusText.textContent = `Prism Notes v${status.currentVersion}`;
      }
    }
    if (updateStatusSub) {
      const scheduleLabel = status.enabled
        ? "Checks on Zotero startup & daily (every 24h)"
        : "Automatic checks paused";
      if (status.lastCheckedAt) {
        updateStatusSub.removeAttribute("data-l10n-id");
        let checkedStr: string;
        try {
          checkedStr = new Date(status.lastCheckedAt).toLocaleString([], {
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          });
        } catch {
          checkedStr = String(status.lastCheckedAt);
        }
        updateStatusSub.textContent = `Last checked: ${checkedStr} · ${scheduleLabel}`;
      } else if (!status.enabled) {
        updateStatusSub.removeAttribute("data-l10n-id");
        updateStatusSub.textContent = scheduleLabel;
      } else {
        updateStatusSub.setAttribute(
          "data-l10n-id",
          prefL10n("pref-updates-schedule-note"),
        );
        updateStatusSub.textContent = scheduleLabel;
      }
    }
  };

  const renderTypographyPreview = (): void => {
    const familyPref = sanitizeFontFamilyPreference(
      getPref("editorFontFamily"),
    );
    const fontSize = clampEditorFontSize(
      fontSizeInput?.value ?? getPref("editorFontSize"),
    );
    const lineHeight = clampEditorLineHeight(
      lineHeightInput?.value ?? getPref("editorLineHeight"),
    );
    const maxWidth = clampEditorMaxWidth(
      maxWidthInput?.value ?? getPref("editorMaxWidth"),
    );
    if (typoMetricsEl) {
      typoMetricsEl.textContent = `${fontSize} px · ${lineHeight.toFixed(2).replace(/0$/, "")}× · ${maxWidth} px max`;
    }
    if (typoSampleEl) {
      typoSampleEl.style.fontFamily = resolveEditorFontFamilyCss(familyPref);
      typoSampleEl.style.fontSize = `${fontSize}px`;
      typoSampleEl.style.lineHeight = String(lineHeight);
    }
    if (resetTypoBtn) {
      const isDefault =
        familyPref === DEFAULT_TYPOGRAPHY.editorFontFamily &&
        fontSize === DEFAULT_TYPOGRAPHY.editorFontSize &&
        Math.abs(lineHeight - DEFAULT_TYPOGRAPHY.editorLineHeight) < 0.005 &&
        maxWidth === DEFAULT_TYPOGRAPHY.editorMaxWidth;
      resetTypoBtn.disabled = isDefault;
    }
  };

  const syncTypographyControlsFromPrefs = (): void => {
    const familyPref = sanitizeFontFamilyPreference(
      getPref("editorFontFamily"),
    );
    const isPreset = isTypographyFontPresetId(familyPref);
    const selectVal = isPreset ? familyPref : "custom";
    if (fontFamilyPresetSelect) {
      fontFamilyPresetSelect.value = selectVal;
      fontFamilyPresetSelect.setAttribute("value", selectVal);
      const popup =
        fontFamilyPresetSelect.menupopup ??
        fontFamilyPresetSelect.querySelector("menupopup");
      const matchedItem = popup?.querySelector(
        `menuitem[value="${selectVal}"]`,
      );
      if (matchedItem && "selectedItem" in fontFamilyPresetSelect) {
        try {
          fontFamilyPresetSelect.selectedItem = matchedItem;
        } catch {
          // Ignore if XUL custom element has not upgraded selectedItem yet
        }
      }
    }
    if (customFontRow) {
      customFontRow.hidden = isPreset;
    }
    if (customFontInput && !isPreset) {
      customFontInput.value = familyPref;
    }
    if (lineHeightInput) {
      lineHeightInput.value = String(
        clampEditorLineHeight(getPref("editorLineHeight")),
      );
    }
    if (fontSizeInput) {
      fontSizeInput.value = String(
        clampEditorFontSize(getPref("editorFontSize")),
      );
    }
    if (maxWidthInput) {
      maxWidthInput.value = String(
        clampEditorMaxWidth(getPref("editorMaxWidth")),
      );
    }
    renderTypographyPreview();
  };

  const handleFontPresetChange = (): void => {
    const val = fontFamilyPresetSelect?.value ?? "system";
    if (val === "custom") {
      if (customFontRow) {
        customFontRow.hidden = false;
      }
      const existingCustom = customFontInput?.value.trim() ?? "";
      if (existingCustom) {
        setPref(
          "editorFontFamily",
          sanitizeFontFamilyPreference(existingCustom),
        );
      }
      customFontInput?.focus();
    } else {
      if (customFontRow) {
        customFontRow.hidden = true;
      }
      setPref("editorFontFamily", sanitizeFontFamilyPreference(val));
    }
    renderTypographyPreview();
  };

  const handleCustomFontChange = (): void => {
    const raw = customFontInput?.value ?? "";
    const sanitized = sanitizeFontFamilyPreference(raw);
    setPref("editorFontFamily", sanitized);
    renderTypographyPreview();
  };

  const handleLineHeightInput = (): void => {
    const raw = Number(lineHeightInput?.value);
    if (Number.isFinite(raw) && raw >= 1.2 && raw <= 2.6) {
      setPref("editorLineHeight", String(clampEditorLineHeight(raw)));
    }
    renderTypographyPreview();
  };

  const handleLineHeightBlur = (): void => {
    const clamped = clampEditorLineHeight(lineHeightInput?.value);
    if (lineHeightInput) {
      lineHeightInput.value = String(clamped);
    }
    setPref("editorLineHeight", String(clamped));
    renderTypographyPreview();
  };

  const handleFontSizeInput = (): void => {
    const raw = Number(fontSizeInput?.value);
    if (Number.isFinite(raw) && raw >= 12 && raw <= 28) {
      setPref("editorFontSize", clampEditorFontSize(raw));
    }
    renderTypographyPreview();
  };

  const handleFontSizeBlur = (): void => {
    const clamped = clampEditorFontSize(fontSizeInput?.value);
    if (fontSizeInput) {
      fontSizeInput.value = String(clamped);
    }
    setPref("editorFontSize", clamped);
    renderTypographyPreview();
  };

  const handleMaxWidthInput = (): void => {
    const raw = Number(maxWidthInput?.value);
    if (Number.isFinite(raw) && raw >= 480 && raw <= 1600) {
      setPref("editorMaxWidth", clampEditorMaxWidth(raw));
    }
    renderTypographyPreview();
  };

  const handleMaxWidthBlur = (): void => {
    const clamped = clampEditorMaxWidth(maxWidthInput?.value);
    if (maxWidthInput) {
      maxWidthInput.value = String(clamped);
    }
    setPref("editorMaxWidth", clamped);
    renderTypographyPreview();
  };

  const handleResetTypographyClick = (): void => {
    setPref("editorFontFamily", DEFAULT_TYPOGRAPHY.editorFontFamily);
    setPref("editorFontSize", DEFAULT_TYPOGRAPHY.editorFontSize);
    setPref("editorLineHeight", String(DEFAULT_TYPOGRAPHY.editorLineHeight));
    setPref("editorMaxWidth", DEFAULT_TYPOGRAPHY.editorMaxWidth);
    if (customFontInput) {
      customFontInput.value = "";
    }
    syncTypographyControlsFromPrefs();
  };

  // ── REQ-23: Customizable Annotation Insertion Template & Highlight Color Preview ──
  let activePreviewColor = ZOTERO_ANNOTATION_COLORS[0].hex;
  const presetButtonById = new Map<string, HTMLButtonElement>();
  const swatchButtonByHex = new Map<string, HTMLButtonElement>();

  const appendFormattedPreviewInline = (
    parent: HTMLElement,
    lineText: string,
    preserveColor: boolean,
  ): void => {
    const tokenRegex =
      /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[[^\]]+\]\(zotero:\/\/open-pdf\/[^\s)]+\)|(?:^|\s)#[A-Za-z0-9_-]+)/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = tokenRegex.exec(lineText)) !== null) {
      if (match.index > lastIndex) {
        parent.appendChild(
          doc.createTextNode(lineText.slice(lastIndex, match.index)),
        );
      }
      const token = match[0];
      if (token.startsWith("**") && token.endsWith("**")) {
        const strong = createHtmlEl(doc, "strong");
        strong.textContent = token.slice(2, -2);
        parent.appendChild(strong);
      } else if (token.startsWith("*") && token.endsWith("*")) {
        const em = createHtmlEl(doc, "em");
        em.textContent = token.slice(1, -1);
        parent.appendChild(em);
      } else if (token.startsWith("`") && token.endsWith("`")) {
        const code = createHtmlEl(doc, "code");
        code.className = "prism-pref-ann-code";
        code.textContent = token.slice(1, -1);
        parent.appendChild(code);
      } else if (token.trimStart().startsWith("#")) {
        const leadingSpace = token.slice(0, token.indexOf("#"));
        if (leadingSpace) {
          parent.appendChild(doc.createTextNode(leadingSpace));
        }
        const tag = createHtmlEl(doc, "span");
        tag.className = "prism-pref-ann-tag";
        tag.textContent = token.trimStart();
        parent.appendChild(tag);
      } else {
        const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
        if (linkMatch) {
          const badge = createHtmlEl(doc, "span");
          const hrefColor = preserveColor
            ? extractHighlightColorFromPdfUri(linkMatch[2])
            : null;
          badge.className = hrefColor
            ? "prism-pref-ann-badge is-colored"
            : "prism-pref-ann-badge";
          if (hrefColor) {
            badge.style.setProperty("--prism-preview-hl", hrefColor);
            const dot = createHtmlEl(doc, "span");
            dot.className = "prism-pref-ann-badge-dot";
            dot.style.backgroundColor = hrefColor;
            badge.appendChild(dot);
          }
          badge.appendChild(doc.createTextNode(linkMatch[1]));
          parent.appendChild(badge);
        } else {
          parent.appendChild(doc.createTextNode(token));
        }
      }
      lastIndex = match.index + token.length;
    }
    if (lastIndex < lineText.length) {
      parent.appendChild(doc.createTextNode(lineText.slice(lastIndex)));
    }
  };

  const renderAnnotationPreview = (): void => {
    const templateVal =
      annotationTemplateTextarea?.value || DEFAULT_ANNOTATION_TEMPLATE;
    const preserveColor =
      preserveHighlightCheckbox !== null
        ? Boolean(preserveHighlightCheckbox.checked)
        : Boolean(getPref("preserveHighlightColor") ?? true);

    for (const preset of ANNOTATION_TEMPLATE_PRESETS) {
      const btn = presetButtonById.get(preset.id);
      if (btn) {
        btn.classList.toggle(
          "is-active",
          templateVal.trim() === preset.template.trim(),
        );
      }
    }
    for (const [hex, btn] of swatchButtonByHex.entries()) {
      btn.classList.toggle("is-active", hex === activePreviewColor);
      btn.setAttribute(
        "aria-pressed",
        hex === activePreviewColor ? "true" : "false",
      );
    }

    const previewMd = renderAnnotationTemplatePreview(templateVal, {
      preserveHighlightColor: preserveColor,
      sampleColor: activePreviewColor,
    });

    if (annotationMarkdownPreview) {
      annotationMarkdownPreview.textContent = previewMd;
    }
    if (!annotationRenderedPreview) {
      return;
    }
    annotationRenderedPreview.textContent = "";

    const blocks = previewMd.split(/\n{2,}/).filter((b) => b.trim().length > 0);
    for (const block of blocks) {
      const lines = block.split("\n");
      const isBq = lines.every((l) => /^\s*>/.test(l));
      if (isBq) {
        const callout = createHtmlEl(doc, "div");
        callout.className = preserveColor
          ? "prism-pref-ann-callout is-colored"
          : "prism-pref-ann-callout";
        if (preserveColor) {
          callout.style.setProperty("--prism-preview-hl", activePreviewColor);
        }
        lines.forEach((rawLine, idx) => {
          if (idx > 0) {
            callout.appendChild(createHtmlEl(doc, "br"));
          }
          const stripped = rawLine.replace(/^\s*>\s?/, "");
          appendFormattedPreviewInline(callout, stripped, preserveColor);
        });
        annotationRenderedPreview.appendChild(callout);
      } else {
        const plain = createHtmlEl(doc, "div");
        plain.className = "prism-pref-ann-plain";
        lines.forEach((rawLine, idx) => {
          if (idx > 0) {
            plain.appendChild(createHtmlEl(doc, "br"));
          }
          appendFormattedPreviewInline(plain, rawLine, preserveColor);
        });
        annotationRenderedPreview.appendChild(plain);
      }
    }
  };

  const syncAnnotationControlsFromPrefs = (): void => {
    const savedTpl = String(getPref("annotationTemplate") ?? "");
    if (annotationTemplateTextarea) {
      annotationTemplateTextarea.value =
        savedTpl.trim() || DEFAULT_ANNOTATION_TEMPLATE;
    }
    if (preserveHighlightCheckbox) {
      preserveHighlightCheckbox.checked = Boolean(
        getPref("preserveHighlightColor") ?? true,
      );
    }
    renderAnnotationPreview();
  };

  const commitAnnotationTemplate = (nextValue: string): void => {
    setPref("annotationTemplate", nextValue);
    renderAnnotationPreview();
  };

  const handleAnnotationTemplateInput = (): void => {
    if (!annotationTemplateTextarea) {
      return;
    }
    commitAnnotationTemplate(annotationTemplateTextarea.value);
  };

  const handleAnnotationTemplateBlur = (): void => {
    if (!annotationTemplateTextarea) {
      return;
    }
    if (!annotationTemplateTextarea.value.trim()) {
      annotationTemplateTextarea.value = DEFAULT_ANNOTATION_TEMPLATE;
      commitAnnotationTemplate(DEFAULT_ANNOTATION_TEMPLATE);
    }
  };

  const handlePreserveHighlightCommand = (): void => {
    const checked = Boolean(preserveHighlightCheckbox?.checked);
    setPref("preserveHighlightColor", checked);
    renderAnnotationPreview();
  };

  const handleResetAnnotationTemplateClick = (): void => {
    if (annotationTemplateTextarea) {
      annotationTemplateTextarea.value = DEFAULT_ANNOTATION_TEMPLATE;
    }
    commitAnnotationTemplate(DEFAULT_ANNOTATION_TEMPLATE);
  };

  if (annotationPresetBar) {
    annotationPresetBar.textContent = "";
    for (const preset of ANNOTATION_TEMPLATE_PRESETS) {
      const btn = createHtmlEl(doc, "button");
      btn.type = "button";
      btn.className = "prism-pref-ann-preset-btn";
      btn.textContent = preset.label;
      btn.title = preset.template;
      btn.addEventListener("click", () => {
        if (annotationTemplateTextarea) {
          annotationTemplateTextarea.value = preset.template;
        }
        commitAnnotationTemplate(preset.template);
      });
      presetButtonById.set(preset.id, btn);
      annotationPresetBar.appendChild(btn);
    }
  }

  if (annotationVarChips) {
    annotationVarChips.textContent = "";
    for (const variable of ANNOTATION_TEMPLATE_VARIABLES) {
      const chip = createHtmlEl(doc, "button");
      chip.type = "button";
      chip.className = "prism-pref-var-chip";
      chip.textContent = variable.token;
      chip.title = variable.description;
      chip.addEventListener("click", () => {
        if (!annotationTemplateTextarea) {
          return;
        }
        const cur = annotationTemplateTextarea.value;
        const start = annotationTemplateTextarea.selectionStart ?? cur.length;
        const end = annotationTemplateTextarea.selectionEnd ?? cur.length;
        const nextVal = `${cur.slice(0, start)}${variable.token}${cur.slice(end)}`;
        annotationTemplateTextarea.value = nextVal;
        const caret = start + variable.token.length;
        annotationTemplateTextarea.focus();
        annotationTemplateTextarea.setSelectionRange(caret, caret);
        commitAnnotationTemplate(nextVal);
      });
      annotationVarChips.appendChild(chip);
    }
  }

  if (annotationColorSwatches) {
    annotationColorSwatches.textContent = "";
    for (const swatch of ZOTERO_ANNOTATION_COLORS) {
      const btn = createHtmlEl(doc, "button");
      btn.type = "button";
      btn.className = "prism-pref-ann-swatch";
      btn.style.backgroundColor = swatch.hex;
      btn.title = `Preview ${swatch.name} (${swatch.hex})`;
      btn.setAttribute("aria-label", `Preview ${swatch.name} highlight color`);
      btn.addEventListener("click", () => {
        activePreviewColor = swatch.hex;
        renderAnnotationPreview();
      });
      swatchButtonByHex.set(swatch.hex, btn);
      annotationColorSwatches.appendChild(btn);
    }
  }

  const handleDefaultChange = (): void => {
    if (defaultSelect?.value) {
      setDefaultNewNoteTemplateId(defaultSelect.value);
    }
  };
  const handleSyncToggleCommand = (): void => {
    const checked = Boolean(syncCheckbox?.checked);
    void setTemplateSyncEnabled(checked);
  };
  const handleSyncNowClick = (): void => {
    void syncTemplatePoolNow({ triggerZoteroSync: true });
  };
  const handleAutoUpdatesCommand = (): void => {
    setAutoCheckUpdatesEnabled(Boolean(autoUpdatesCheckbox?.checked));
  };
  const handleCheckUpdatesClick = (): void => {
    void checkForPluginUpdatesNow("manual");
  };
  const handleInstallUpdateClick = (): void => {
    void installAvailablePluginUpdate();
  };
  const handleReleaseNotesClick = (): void => {
    openReleasesPage();
  };
  const handleNewTemplateClick = (): void => {
    openManagerWindow(win, { initialAction: "create" });
  };
  const handleOpenGalleryClick = (): void => {
    openManagerWindow(win);
  };
  const handleRestoreAllClick = (): void => {
    if (
      confirmChromeAction(
        win,
        "Restore All Built-in Defaults",
        "Reset all built-in templates back to their factory defaults and re-add any removed built-ins? Your custom templates will be preserved.",
      )
    ) {
      restoreAllBuiltinTemplates();
    }
  };
  const handleTemplateFilterInput = (): void => {
    renderPool(getTemplatePool());
  };
  const handleTemplateFilterKeydown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && templateFilterInput?.value) {
      event.preventDefault();
      event.stopPropagation();
      templateFilterInput.value = "";
      renderPool(getTemplatePool());
    }
  };
  const handleOpenDocsClick = (): void => {
    const { locale } = getPreferencesI18nBundle();
    const base = PRISM_PREFERENCE_PANE_HELP_URL.replace(/\/+$/, "");
    const docsUrl = locale === "en-US" ? `${base}/` : `${base}/${locale}/`;
    try {
      if (typeof Zotero.launchURL === "function") {
        Zotero.launchURL(docsUrl);
        return;
      }
    } catch {
      // Fall back to releases/open below
    }
    try {
      win.open?.(docsUrl, "_blank", "noopener,noreferrer");
    } catch {
      // Ignore if popup blocked in preferences chrome
    }
  };
  const setActiveNavSection = (sectionId: string): void => {
    if (!sectionNav) {
      return;
    }
    const buttons = Array.from(
      sectionNav.querySelectorAll(".prism-pref-jump-btn"),
    ) as Element[];
    for (const item of buttons) {
      item.classList.toggle(
        "is-active",
        item.getAttribute("data-section-target") === sectionId,
      );
    }
  };
  const handleSectionNavClick = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    const btn = target?.closest?.(
      ".prism-pref-jump-btn",
    ) as HTMLButtonElement | null;
    if (!btn) {
      return;
    }
    const sectionId = btn.getAttribute("data-section-target");
    if (!sectionId) {
      return;
    }
    const sectionEl = doc.getElementById(sectionId);
    if (sectionEl) {
      sectionEl.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    setActiveNavSection(sectionId);
  };
  let sectionObserver: IntersectionObserver | null = null;
  const IntersectionObserverCtor = (
    win as unknown as {
      IntersectionObserver?: typeof IntersectionObserver;
    }
  ).IntersectionObserver;
  if (sectionNav && typeof IntersectionObserverCtor === "function") {
    const sectionEls = [
      `zotero-prefpane-${ref}-section-general`,
      `zotero-prefpane-${ref}-section-templates`,
      `zotero-prefpane-${ref}-section-annotations`,
      `zotero-prefpane-${ref}-section-appearance`,
    ]
      .map((id) => doc.getElementById(id))
      .filter((el): el is HTMLElement => Boolean(el));
    if (sectionEls.length > 0) {
      try {
        const observer = new IntersectionObserverCtor(
          (entries: IntersectionObserverEntry[]) => {
            const visible = entries
              .filter(
                (entry: IntersectionObserverEntry) => entry.isIntersecting,
              )
              .sort(
                (a: IntersectionObserverEntry, b: IntersectionObserverEntry) =>
                  a.boundingClientRect.top - b.boundingClientRect.top,
              );
            if (visible[0]?.target?.id) {
              setActiveNavSection(visible[0].target.id);
            }
          },
          { rootMargin: "-15% 0px -65% 0px", threshold: 0 },
        );
        for (const el of sectionEls) {
          observer.observe(el);
        }
        sectionObserver = observer;
      } catch {
        sectionObserver = null;
      }
    }
  }
  const handleResetAllPrefsClick = (): void => {
    if (
      !confirmChromeAction(
        win,
        "Reset All Prism Notes Settings",
        "Reset General, Annotation, and Appearance settings back to their defaults? Your custom templates and notes will not be affected.",
      )
    ) {
      return;
    }
    setPref("defaultViewMode", FACTORY_RESET_PREFERENCES.defaultViewMode);
    if (defaultViewModeSelect) {
      defaultViewModeSelect.value = FACTORY_RESET_PREFERENCES.defaultViewMode;
      const popup =
        defaultViewModeSelect.menupopup ??
        defaultViewModeSelect.querySelector("menupopup");
      const matched = popup?.querySelector(
        `menuitem[value="${FACTORY_RESET_PREFERENCES.defaultViewMode}"]`,
      );
      if (matched && "selectedItem" in defaultViewModeSelect) {
        try {
          defaultViewModeSelect.selectedItem = matched;
        } catch {
          // Ignore if XUL custom element has not upgraded yet
        }
      }
    }
    setPluginLocalePreference(FACTORY_RESET_PREFERENCES.pluginLocale);
    setPref(
      "openStandaloneOnDoubleClick",
      FACTORY_RESET_PREFERENCES.openStandaloneOnDoubleClick,
    );
    setAutoCheckUpdatesEnabled(FACTORY_RESET_PREFERENCES.autoCheckUpdates);
    setPref(
      "applyDefaultTemplateOnNewNote",
      FACTORY_RESET_PREFERENCES.applyDefaultTemplateOnNewNote,
    );
    setPref(
      "standaloneVariableFallback",
      FACTORY_RESET_PREFERENCES.standaloneVariableFallback,
    );
    setPref(
      "preserveHighlightColor",
      FACTORY_RESET_PREFERENCES.preserveHighlightColor,
    );
    setPref("annotationTemplate", FACTORY_RESET_PREFERENCES.annotationTemplate);
    setPref("editorFontFamily", FACTORY_RESET_PREFERENCES.editorFontFamily);
    setPref("editorFontSize", FACTORY_RESET_PREFERENCES.editorFontSize);
    setPref("editorLineHeight", FACTORY_RESET_PREFERENCES.editorLineHeight);
    setPref("editorMaxWidth", FACTORY_RESET_PREFERENCES.editorMaxWidth);
    setPref("focusModeDefault", FACTORY_RESET_PREFERENCES.focusModeDefault);
    setPref(
      "typewriterModeDefault",
      FACTORY_RESET_PREFERENCES.typewriterModeDefault,
    );
    if (customFontInput) {
      customFontInput.value = "";
    }
    refreshAllControls();
  };

  const applyPreferencesPaneLocale = (): void => {
    if (!paneRootEl) {
      return;
    }
    const pref = getPluginLocalePreference();
    const { messages } = getPreferencesI18nBundle();
    const prefix = `${ref}-`;
    const nodes = Array.from(
      paneRootEl.querySelectorAll("[data-l10n-id], [data-prism-l10n-id]"),
    ) as Element[];

    for (const el of nodes) {
      let rawId = el.getAttribute("data-prism-l10n-id");
      if (!rawId) {
        rawId = el.getAttribute("data-l10n-id");
        if (rawId) {
          el.setAttribute("data-prism-l10n-id", rawId);
        }
      }
      if (!rawId) {
        continue;
      }

      if (pref === "auto") {
        if (!el.getAttribute("data-l10n-id")) {
          el.setAttribute("data-l10n-id", rawId);
        }
      } else {
        // Detach native Gecko l10n mutation observer while user override is active
        el.removeAttribute("data-l10n-id");
      }

      const key = rawId.startsWith(prefix) ? rawId.slice(prefix.length) : rawId;
      let args: Record<string, string | number | null> | undefined;
      const argsRaw = el.getAttribute("data-l10n-args");
      if (argsRaw) {
        try {
          args = JSON.parse(argsRaw) as Record<string, string | number | null>;
        } catch {
          args = undefined;
        }
      }

      const labelPattern = messages[`${key}.label`];
      if (labelPattern !== undefined) {
        el.setAttribute("label", formatFluentPattern(labelPattern, args));
      }
      const placeholderPattern = messages[`${key}.placeholder`];
      if (placeholderPattern !== undefined) {
        el.setAttribute(
          "placeholder",
          formatFluentPattern(placeholderPattern, args),
        );
      }
      const valuePattern = messages[key];
      if (valuePattern !== undefined && labelPattern === undefined) {
        el.textContent = formatFluentPattern(valuePattern, args);
      }
    }

    // Refresh XUL <menulist> visible labels after updating child <menuitem> labels
    for (const ml of Array.from(
      paneRootEl.querySelectorAll("menulist"),
    ) as unknown as XulMenulistElement[]) {
      const selLabel = ml.selectedItem?.getAttribute("label");
      if (selLabel) {
        ml.setAttribute("label", selLabel);
      }
    }
  };

  const renderLanguageSelector = (): void => {
    const currentPref = getPluginLocalePreference();
    const detected = getDetectedZoteroLocaleTag();
    const detectedMeta = getLocaleMetadata(detected);
    const { messages } = getPreferencesI18nBundle();

    if (languageAutoBtn) {
      const isAuto = currentPref === "auto";
      languageAutoBtn.classList.toggle("is-active", isAuto);
      languageAutoBtn.setAttribute("aria-pressed", isAuto ? "true" : "false");
      languageAutoBtn.textContent = "";
      languageAutoBtn.appendChild(createLocaleFlagSvg(doc, "auto", 18, 13));
      const labelSpan = createHtmlEl(doc, "span");
      const autoLabel = isAuto
        ? formatFluentPattern(
            messages["pref-language-auto-detected"] ??
              "Following Zotero ({ $locale })",
            { locale: `${detectedMeta.flagEmoji} ${detectedMeta.nativeName}` },
          )
        : (messages["pref-language-auto"] ?? "Auto (Follow Zotero)");
      labelSpan.textContent = autoLabel;
      languageAutoBtn.appendChild(labelSpan);
    }

    if (languageGridEl) {
      languageGridEl.textContent = "";
      for (const meta of LOCALE_METADATA) {
        const isSelected = currentPref === meta.code;
        const card = createHtmlEl(doc, "button");
        card.type = "button";
        card.className = isSelected
          ? "prism-pref-lang-card is-active"
          : "prism-pref-lang-card";
        card.dataset.localeCode = meta.code;
        card.setAttribute("role", "radio");
        card.setAttribute("aria-checked", isSelected ? "true" : "false");
        card.title = `${meta.nativeName} — ${meta.englishName} (${meta.code})`;

        const flagWrap = createHtmlEl(doc, "span");
        flagWrap.className = "prism-pref-lang-flag";
        flagWrap.appendChild(createLocaleFlagSvg(doc, meta.code, 26, 18));

        const copy = createHtmlEl(doc, "span");
        copy.className = "prism-pref-lang-copy";

        const nativeEl = createHtmlEl(doc, "span");
        nativeEl.className = "prism-pref-lang-native";
        nativeEl.textContent = meta.nativeName;

        const subEl = createHtmlEl(doc, "span");
        subEl.className = "prism-pref-lang-sub";
        subEl.textContent = meta.englishName;

        copy.appendChild(nativeEl);
        copy.appendChild(subEl);

        const checkEl = createHtmlEl(doc, "span");
        checkEl.className = "prism-pref-lang-check";
        checkEl.setAttribute("aria-hidden", "true");
        checkEl.textContent = "✓";

        card.appendChild(flagWrap);
        card.appendChild(copy);
        card.appendChild(checkEl);
        card.addEventListener("click", () => {
          setPluginLocalePreference(meta.code as LocalePreference);
        });
        languageGridEl.appendChild(card);
      }
    }
  };

  const handleLanguageAutoClick = (): void => {
    setPluginLocalePreference("auto");
  };

  const refreshAllControls = (): void => {
    renderLanguageSelector();
    renderPool(getTemplatePool());
    renderSyncStatus(getTemplateSyncStatus());
    renderUpdateStatus(getUpdateCheckStatus());
    syncTypographyControlsFromPrefs();
    syncAnnotationControlsFromPrefs();
    applyPreferencesPaneLocale();
  };

  openDocsBtn?.addEventListener("click", handleOpenDocsClick);
  sectionNav?.addEventListener("click", handleSectionNavClick);
  languageAutoBtn?.addEventListener("click", handleLanguageAutoClick);
  defaultSelect?.addEventListener("command", handleDefaultChange);
  syncCheckbox?.addEventListener("command", handleSyncToggleCommand);
  syncNowBtn?.addEventListener("click", handleSyncNowClick);
  autoUpdatesCheckbox?.addEventListener("command", handleAutoUpdatesCommand);
  checkUpdatesBtn?.addEventListener("click", handleCheckUpdatesClick);
  installUpdateBtn?.addEventListener("click", handleInstallUpdateClick);
  releaseNotesBtn?.addEventListener("click", handleReleaseNotesClick);
  newTemplateBtn?.addEventListener("click", handleNewTemplateClick);
  openGalleryBtn?.addEventListener("click", handleOpenGalleryClick);
  restoreAllBtn?.addEventListener("click", handleRestoreAllClick);
  templateFilterInput?.addEventListener("input", handleTemplateFilterInput);
  templateFilterInput?.addEventListener("keydown", handleTemplateFilterKeydown);
  resetAllPrefsBtn?.addEventListener("click", handleResetAllPrefsClick);
  fontFamilyPresetSelect?.addEventListener("command", handleFontPresetChange);
  customFontInput?.addEventListener("input", handleCustomFontChange);
  customFontInput?.addEventListener("change", handleCustomFontChange);
  lineHeightInput?.addEventListener("input", handleLineHeightInput);
  lineHeightInput?.addEventListener("change", handleLineHeightBlur);
  lineHeightInput?.addEventListener("blur", handleLineHeightBlur);
  fontSizeInput?.addEventListener("input", handleFontSizeInput);
  fontSizeInput?.addEventListener("change", handleFontSizeBlur);
  fontSizeInput?.addEventListener("blur", handleFontSizeBlur);
  maxWidthInput?.addEventListener("input", handleMaxWidthInput);
  maxWidthInput?.addEventListener("change", handleMaxWidthBlur);
  maxWidthInput?.addEventListener("blur", handleMaxWidthBlur);
  resetTypoBtn?.addEventListener("click", handleResetTypographyClick);
  preserveHighlightCheckbox?.addEventListener(
    "command",
    handlePreserveHighlightCommand,
  );
  annotationTemplateTextarea?.addEventListener(
    "input",
    handleAnnotationTemplateInput,
  );
  annotationTemplateTextarea?.addEventListener(
    "change",
    handleAnnotationTemplateBlur,
  );
  resetAnnotationTemplateBtn?.addEventListener(
    "click",
    handleResetAnnotationTemplateClick,
  );

  const unsubscribe = onTemplatePoolChange((updatedPool) => {
    renderPool(updatedPool);
    applyPreferencesPaneLocale();
  });
  const unsubscribeSyncStatus = onTemplateSyncStatusChange((status) => {
    renderSyncStatus(status);
  });
  const unsubscribeUpdateStatus = onUpdateStatusChange((status) => {
    renderUpdateStatus(status);
  });
  const unsubscribeLocale = onLocaleChange(() => {
    refreshAllControls();
  });
  const unsubscribeAppearancePrefs = observeAppearanceSettingsChanges(() => {
    const active = doc.activeElement;
    if (
      active !== fontSizeInput &&
      active !== lineHeightInput &&
      active !== maxWidthInput &&
      active !== customFontInput
    ) {
      syncTypographyControlsFromPrefs();
    }
    if (active !== annotationTemplateTextarea) {
      syncAnnotationControlsFromPrefs();
    }
  });

  const cleanup = (): void => {
    unsubscribe();
    unsubscribeSyncStatus();
    unsubscribeUpdateStatus();
    unsubscribeLocale();
    unsubscribeAppearancePrefs();
    sectionObserver?.disconnect();
    sectionObserver = null;
    openDocsBtn?.removeEventListener("click", handleOpenDocsClick);
    sectionNav?.removeEventListener("click", handleSectionNavClick);
    languageAutoBtn?.removeEventListener("click", handleLanguageAutoClick);
    defaultSelect?.removeEventListener("command", handleDefaultChange);
    syncCheckbox?.removeEventListener("command", handleSyncToggleCommand);
    syncNowBtn?.removeEventListener("click", handleSyncNowClick);
    autoUpdatesCheckbox?.removeEventListener(
      "command",
      handleAutoUpdatesCommand,
    );
    checkUpdatesBtn?.removeEventListener("click", handleCheckUpdatesClick);
    installUpdateBtn?.removeEventListener("click", handleInstallUpdateClick);
    releaseNotesBtn?.removeEventListener("click", handleReleaseNotesClick);
    newTemplateBtn?.removeEventListener("click", handleNewTemplateClick);
    openGalleryBtn?.removeEventListener("click", handleOpenGalleryClick);
    restoreAllBtn?.removeEventListener("click", handleRestoreAllClick);
    templateFilterInput?.removeEventListener(
      "input",
      handleTemplateFilterInput,
    );
    templateFilterInput?.removeEventListener(
      "keydown",
      handleTemplateFilterKeydown,
    );
    resetAllPrefsBtn?.removeEventListener("click", handleResetAllPrefsClick);
    fontFamilyPresetSelect?.removeEventListener(
      "command",
      handleFontPresetChange,
    );
    customFontInput?.removeEventListener("input", handleCustomFontChange);
    customFontInput?.removeEventListener("change", handleCustomFontChange);
    lineHeightInput?.removeEventListener("input", handleLineHeightInput);
    lineHeightInput?.removeEventListener("change", handleLineHeightBlur);
    lineHeightInput?.removeEventListener("blur", handleLineHeightBlur);
    fontSizeInput?.removeEventListener("input", handleFontSizeInput);
    fontSizeInput?.removeEventListener("change", handleFontSizeBlur);
    fontSizeInput?.removeEventListener("blur", handleFontSizeBlur);
    maxWidthInput?.removeEventListener("input", handleMaxWidthInput);
    maxWidthInput?.removeEventListener("change", handleMaxWidthBlur);
    maxWidthInput?.removeEventListener("blur", handleMaxWidthBlur);
    resetTypoBtn?.removeEventListener("click", handleResetTypographyClick);
    preserveHighlightCheckbox?.removeEventListener(
      "command",
      handlePreserveHighlightCommand,
    );
    annotationTemplateTextarea?.removeEventListener(
      "input",
      handleAnnotationTemplateInput,
    );
    annotationTemplateTextarea?.removeEventListener(
      "change",
      handleAnnotationTemplateBlur,
    );
    resetAnnotationTemplateBtn?.removeEventListener(
      "click",
      handleResetAnnotationTemplateClick,
    );
    presetButtonById.clear();
    swatchButtonByHex.clear();
    detachBootstrap?.();
    win.removeEventListener("unload", cleanup);
    cleanupByWindow.delete(win);
    refreshByWindow.delete(win);
    if (addon.data.prefsWindow === win) {
      addon.data.prefsWindow = undefined;
    }
  };

  cleanupByWindow.set(win, cleanup);
  refreshByWindow.set(win, refreshAllControls);
  win.addEventListener("unload", cleanup, { once: true });

  refreshAllControls();
}
