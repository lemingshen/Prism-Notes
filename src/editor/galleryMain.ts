import {
  BUILTIN_TEMPLATE_IDS,
  createBuiltinTemplates,
  isBuiltinTemplateModified,
} from "../shared/builtinTemplates";
import { applyI18nToDom, setI18nBundle } from "../shared/i18n";
import {
  IPC_CHANNEL,
  isHostToGalleryMessage,
  type GalleryMode,
  type GalleryToHostMessage,
  type HostToGalleryMessage,
} from "../shared/ipc";
import { createTemplateIconElement } from "../shared/templateIcons";
import {
  renderTemplate,
  type ItemMetadataContext,
} from "../shared/templateEngine";
import {
  hasAnyModifiedOrMissingBuiltin,
  moveTemplateRelativeInPool,
  prepareTemplateForQuickInsert,
  TEMPLATE_POOL_SCHEMA_VERSION,
} from "../shared/templatePool";
import {
  DEFAULT_TEMPLATE_CATEGORIES,
  TEMPLATE_VARIABLES,
  TEMPLATE_VARIABLE_GROUPS,
  type TemplateVariableDescriptor,
} from "../shared/templateVariables";
import type {
  EditorTheme,
  EditorViewMode,
  NoteTemplate,
  SurfaceColors,
  TemplatePool,
} from "../shared/types";
import { CodeMirrorEditorAdapter } from "./CodeMirrorEditorAdapter";
import { enhanceRenderedHtmlTree } from "./markdown/htmlBlocks";
import { renderMarkdownToSafeHtml } from "./markdown/sanitizer";

const SVG_NS = "http://www.w3.org/2000/svg";
const SAFE_CSS_COLOR_REGEX =
  /^(?:#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/]+\))$/i;

const NEW_TEMPLATE_STARTER_CONTENT = [
  "# {{title}}",
  "",
  "- **Date:** {{today}}",
  "{{#authors}}- **Authors:** {{authors}}{{#year}} ({{year}}){{/year}}{{/authors}}",
  "",
  "## Key Notes",
  "",
  "{{cursor}}",
  "",
].join("\n");

const params = new URLSearchParams(window.location.search);
const instanceId = params.get("instanceId") || "default";

type PreviewFormat = "rendered" | "markdown";
type GalleryScreen = "browse" | "studio";
type StudioIntent = "create" | "edit";

interface ConfirmDialogOptions {
  title: string;
  message: string;
  confirmLabel: string;
  variant: "danger" | "warn" | "primary";
  onConfirm: () => void;
}

let galleryMounted = false;
const queuedHostMessages: HostToGalleryMessage[] = [];

let allTemplates: NoteTemplate[] = createBuiltinTemplates();
let defaultTemplateId: string = BUILTIN_TEMPLATE_IDS.PAPER_READING;
let galleryMode: GalleryMode = "insert";
let currentTheme: EditorTheme = "light";
let contextItem: ItemMetadataContext | null = null;
let activeCategory = "All";
let searchQuery = "";
let selectedTemplateId: string | null = BUILTIN_TEMPLATE_IDS.PAPER_READING;
let previewFormat: PreviewFormat = "rendered";
let activeScreen: GalleryScreen = "browse";

// Drag-and-drop reorder state
let draggingTemplateId: string | null = null;
let activeDropCard: HTMLElement | null = null;
let activeDropPosition: "before" | "after" = "before";

// Studio editor state (REQ-09 AC2)
let studioAdapter: CodeMirrorEditorAdapter | null = null;
let studioAdapterMounted = false;
let studioMountPromise: Promise<void> | null = null;
let studioIntent: StudioIntent = "create";
let studioEditingId: string | null = null;
let studioViewMode: EditorViewMode = "live";
let studioInitialSnapshot = {
  name: "",
  category: "General",
  description: "",
  content: "",
};
let studioVarFilter = "";
let varFeedbackTimer: number | null = null;

// Confirmation dialog state
let activeConfirmAction: (() => void) | null = null;
let confirmReturnFocusEl: HTMLElement | null = null;
let pendingPostDeleteSelectId: string | null = null;
let revealIncomingSelection = false;

// Register host message listener at module top-level so early GALLERY_STATE
// messages posted on iframe `load` are never dropped (Gecko `source === null`).
window.addEventListener("message", (event: MessageEvent) => {
  if (
    event.source !== null &&
    event.source !== window &&
    event.source !== window.parent
  ) {
    return;
  }
  if (!isHostToGalleryMessage(event.data, instanceId)) {
    return;
  }
  if (!galleryMounted) {
    queuedHostMessages.push(event.data);
    return;
  }
  handleHostMessage(event.data);
});

function postToHost(message: GalleryToHostMessage): void {
  const targetWindow =
    window.parent && window.parent !== window ? window.parent : window;
  targetWindow.postMessage(message, "*");
}

function getPoolSnapshot(): TemplatePool {
  return {
    schemaVersion: TEMPLATE_POOL_SCHEMA_VERSION,
    defaultNewNoteTemplateId: defaultTemplateId,
    syncViaZotero: false,
    templates: allTemplates,
  };
}

function applyTheme(theme: EditorTheme, surfaceColors?: SurfaceColors): void {
  currentTheme = theme;
  document.documentElement.dataset.theme = theme;
  const rootStyle = document.documentElement.style;
  if (surfaceColors?.bg && SAFE_CSS_COLOR_REGEX.test(surfaceColors.bg)) {
    rootStyle.setProperty("--prism-bg", surfaceColors.bg);
  } else {
    rootStyle.removeProperty("--prism-bg");
  }
  if (
    surfaceColors?.subtleBg &&
    SAFE_CSS_COLOR_REGEX.test(surfaceColors.subtleBg)
  ) {
    rootStyle.setProperty("--prism-bg-subtle", surfaceColors.subtleBg);
  } else {
    rootStyle.removeProperty("--prism-bg-subtle");
  }
  if (
    surfaceColors?.border &&
    SAFE_CSS_COLOR_REGEX.test(surfaceColors.border)
  ) {
    rootStyle.setProperty("--prism-border", surfaceColors.border);
  } else {
    rootStyle.removeProperty("--prism-border");
  }
  studioAdapter?.setTheme(theme);
}

function createTemplateSvg(templateId: string, size = 14): Element {
  return createTemplateIconElement(document, templateId, size);
}

function createCheckmarkSvg(): SVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("width", "11");
  svg.setAttribute("height", "11");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M2.3 6.2 4.8 8.7 9.7 3.4");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.7");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.appendChild(path);
  return svg;
}

function createDragGripSvg(): SVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("width", "11");
  svg.setAttribute("height", "11");
  svg.setAttribute("aria-hidden", "true");
  const dots: Array<[string, string]> = [
    ["4", "3"],
    ["8", "3"],
    ["4", "6"],
    ["8", "6"],
    ["4", "9"],
    ["8", "9"],
  ];
  for (const [cx, cy] of dots) {
    const circle = document.createElementNS(SVG_NS, "circle");
    circle.setAttribute("cx", cx);
    circle.setAttribute("cy", cy);
    circle.setAttribute("r", "0.95");
    circle.setAttribute("fill", "currentColor");
    svg.appendChild(circle);
  }
  return svg;
}

function getCategoryAccentKey(category: string): string {
  const lower = category.trim().toLowerCase();
  if (lower.includes("academic") || lower.includes("paper")) return "academic";
  if (lower.includes("synth") || lower.includes("matrix")) return "synthesis";
  if (lower.includes("study") || lower.includes("cornell")) return "study";
  if (lower.includes("engineer") || lower.includes("exp")) return "engineering";
  if (lower.includes("writ") || lower.includes("thesis")) return "writing";
  if (lower.includes("plan") || lower.includes("meet")) return "planning";
  return "general";
}

function detectTemplateFeatures(tpl: NoteTemplate): string[] {
  const features: string[] = [];
  const src = tpl.content;
  if (/^\s*\|.+\|\s*$/m.test(src)) {
    features.push("Table");
  }
  if (/^\s*[-*+]\s+\[[ xX]\]/m.test(src)) {
    features.push("Checklist");
  }
  if (/```(?:mermaid|flow|flowchart|seq|sequence)\b/i.test(src)) {
    features.push("Diagram");
  }
  if (
    /```(?!\s*(?:mermaid|flow|flowchart|seq|sequence|math|katex|latex)\b)/i.test(
      src,
    )
  ) {
    features.push("Code");
  }
  if (/\$\$|\$[^$\n]+\$/.test(src)) {
    features.push("Math");
  }
  if (/\{\{(?!cursor\}\})[a-zA-Z0-9_#/]+\}\}/.test(src)) {
    features.push("Variables");
  }
  return features;
}

function renderSafeMarkdownInto(target: HTMLElement, markdown: string): void {
  // Always passes through DOMPurify inside `renderMarkdownToSafeHtml`
  const safeHtml = renderMarkdownToSafeHtml(markdown);
  const parsed = new DOMParser().parseFromString(safeHtml, "text/html");
  target.replaceChildren(...Array.from(parsed.body.childNodes));

  // Hydrate offline KaTeX math formulas and offline Mermaid/Flow/Seq SVG diagrams
  enhanceRenderedHtmlTree(target, {
    onExternalLinkClick: () => undefined,
    onDeepLinkClick: () => undefined,
    onAnchorClick: () => undefined,
  });

  // Preview checkboxes and links are non-interactive in gallery previews
  target
    .querySelectorAll<HTMLInputElement>("input[type='checkbox']")
    .forEach((cb) => {
      cb.disabled = true;
    });
  target.querySelectorAll<HTMLAnchorElement>("a").forEach((anchor) => {
    anchor.addEventListener("click", (event) => {
      event.preventDefault();
    });
  });
}

function renderHighlightedSourceInto(
  target: HTMLElement,
  source: string,
): void {
  target.textContent = "";
  const regex = /(\{\{[#/]?[a-zA-Z0-9_]+\}\})/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    if (match.index > lastIndex) {
      target.appendChild(
        document.createTextNode(source.slice(lastIndex, match.index)),
      );
    }
    const tokenEl = document.createElement("span");
    tokenEl.className =
      match[1] === "{{cursor}}"
        ? "prism-var-token is-cursor"
        : "prism-var-token";
    tokenEl.textContent = match[1];
    target.appendChild(tokenEl);
    lastIndex = match.index + match[1].length;
  }
  if (lastIndex < source.length) {
    target.appendChild(document.createTextNode(source.slice(lastIndex)));
  }
}

function getFilteredTemplates(): NoteTemplate[] {
  const q = searchQuery.trim().toLowerCase();
  return allTemplates.filter((tpl) => {
    if (activeCategory !== "All" && tpl.category !== activeCategory) {
      return false;
    }
    if (!q) {
      return true;
    }
    const haystack =
      `${tpl.name}\n${tpl.category}\n${tpl.description}\n${tpl.content}`.toLowerCase();
    return haystack.includes(q);
  });
}

function getSelectedTemplate(filtered: NoteTemplate[]): NoteTemplate | null {
  if (selectedTemplateId) {
    const exact = filtered.find((t) => t.id === selectedTemplateId);
    if (exact) {
      return exact;
    }
  }
  return filtered[0] ?? null;
}

function appendTemplateBadges(container: HTMLElement, tpl: NoteTemplate): void {
  container.textContent = "";
  if (tpl.category) {
    const catPill = document.createElement("span");
    catPill.className = "prism-pill";
    catPill.textContent = tpl.category;
    container.appendChild(catPill);
  }
  if (tpl.isBuiltin) {
    const modified = isBuiltinTemplateModified(tpl);
    const originPill = document.createElement("span");
    originPill.className = modified
      ? "prism-pill is-modified"
      : "prism-pill is-builtin";
    originPill.textContent = modified ? "Customized" : "Built-in";
    container.appendChild(originPill);
  } else {
    const customPill = document.createElement("span");
    customPill.className = "prism-pill";
    customPill.textContent = "Custom";
    container.appendChild(customPill);
  }
  if (tpl.id === defaultTemplateId) {
    const defPill = document.createElement("span");
    defPill.className = "prism-pill is-default";
    defPill.textContent = "Default";
    container.appendChild(defPill);
  }
}

function renderCategories(): void {
  const nav = document.getElementById("prism-gallery-categories");
  if (!nav) {
    return;
  }
  const counts = new Map<string, number>();
  for (const tpl of allTemplates) {
    const cat = tpl.category || "General";
    counts.set(cat, (counts.get(cat) ?? 0) + 1);
  }

  const orderedCategories = ["All", ...Array.from(counts.keys())];
  if (!orderedCategories.includes(activeCategory)) {
    activeCategory = "All";
  }

  nav.textContent = "";
  for (const cat of orderedCategories) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "prism-cat-pill";
    btn.dataset.category = cat;
    btn.setAttribute("aria-pressed", cat === activeCategory ? "true" : "false");

    const label = document.createElement("span");
    label.textContent = cat;
    const count = document.createElement("span");
    count.className = "prism-cat-pill-count";
    count.textContent = String(
      cat === "All" ? allTemplates.length : (counts.get(cat) ?? 0),
    );
    btn.appendChild(label);
    btn.appendChild(count);

    btn.addEventListener("click", () => {
      activeCategory = cat;
      renderAll();
    });
    nav.appendChild(btn);
  }
}

function clearDropIndicators(): void {
  if (activeDropCard) {
    activeDropCard.classList.remove("is-drop-before", "is-drop-after");
    activeDropCard = null;
  }
}

function commitRelativeReorder(
  sourceId: string,
  targetId: string,
  position: "before" | "after",
): void {
  if (sourceId === targetId) {
    return;
  }
  const reorderedPool = moveTemplateRelativeInPool(
    getPoolSnapshot(),
    sourceId,
    targetId,
    position,
  );
  const orderedIds = reorderedPool.templates.map((t) => t.id);
  const unchanged =
    orderedIds.length === allTemplates.length &&
    orderedIds.every((id, idx) => allTemplates[idx]?.id === id);
  if (unchanged) {
    return;
  }
  // Optimistically update local order for immediate visual feedback, then persist via host
  allTemplates = reorderedPool.templates;
  selectedTemplateId = sourceId;
  renderAll();
  postToHost({
    channel: IPC_CHANNEL,
    instanceId,
    type: "GALLERY_REORDER_TEMPLATES",
    payload: { orderedIds },
  });
}

function moveSelectedTemplateBy(delta: -1 | 1): void {
  const filtered = getFilteredTemplates();
  const selected = getSelectedTemplate(filtered);
  if (!selected) {
    return;
  }
  const idx = filtered.findIndex((t) => t.id === selected.id);
  const neighbor = filtered[idx + delta];
  if (!neighbor) {
    return;
  }
  commitRelativeReorder(
    selected.id,
    neighbor.id,
    delta < 0 ? "before" : "after",
  );
}

function renderInspector(
  tpl: NoteTemplate | null,
  filtered: NoteTemplate[],
): void {
  const iconEl = document.getElementById("prism-inspector-icon");
  const titleEl = document.getElementById("prism-inspector-title");
  const badgesEl = document.getElementById("prism-inspector-badges");
  const descEl = document.getElementById("prism-inspector-desc");
  const featuresEl = document.getElementById("prism-inspector-features");
  const contextEl = document.getElementById("prism-inspector-context");
  const renderedEl = document.getElementById("prism-inspector-rendered");
  const sourcePreEl = document.getElementById("prism-inspector-source");
  const sourceCodeEl = document.getElementById("prism-inspector-source-code");
  const editBtn = document.getElementById(
    "prism-gallery-edit-btn",
  ) as HTMLButtonElement | null;
  const duplicateBtn = document.getElementById(
    "prism-gallery-duplicate-btn",
  ) as HTMLButtonElement | null;
  const moveUpBtn = document.getElementById(
    "prism-gallery-move-up-btn",
  ) as HTMLButtonElement | null;
  const moveDownBtn = document.getElementById(
    "prism-gallery-move-down-btn",
  ) as HTMLButtonElement | null;
  const deleteBtn = document.getElementById(
    "prism-gallery-delete-btn",
  ) as HTMLButtonElement | null;
  const defaultBtn = document.getElementById(
    "prism-gallery-default-btn",
  ) as HTMLButtonElement | null;
  const restoreBtn = document.getElementById(
    "prism-gallery-restore-btn",
  ) as HTMLButtonElement | null;
  const useBtn = document.getElementById(
    "prism-gallery-use-btn",
  ) as HTMLButtonElement | null;

  if (!tpl) {
    if (iconEl) iconEl.textContent = "";
    if (titleEl) titleEl.textContent = "No template selected";
    if (badgesEl) badgesEl.textContent = "";
    if (descEl) {
      descEl.textContent =
        "Adjust your search or category filter, or create a new template.";
    }
    if (featuresEl) featuresEl.textContent = "";
    if (contextEl) {
      contextEl.hidden = true;
      contextEl.textContent = "";
    }
    if (renderedEl) renderedEl.textContent = "";
    if (sourceCodeEl) sourceCodeEl.textContent = "";
    if (editBtn) editBtn.disabled = true;
    if (duplicateBtn) duplicateBtn.disabled = true;
    if (moveUpBtn) moveUpBtn.disabled = true;
    if (moveDownBtn) moveDownBtn.disabled = true;
    if (deleteBtn) deleteBtn.disabled = true;
    if (defaultBtn) defaultBtn.disabled = true;
    if (restoreBtn) restoreBtn.hidden = true;
    if (useBtn) useBtn.disabled = true;
    return;
  }

  if (iconEl) {
    iconEl.textContent = "";
    iconEl.appendChild(createTemplateSvg(tpl.id, 17));
  }
  if (titleEl) {
    titleEl.textContent = tpl.name;
  }
  if (badgesEl) {
    appendTemplateBadges(badgesEl, tpl);
  }
  if (descEl) {
    descEl.textContent = tpl.description;
  }
  if (featuresEl) {
    featuresEl.textContent = "";
    for (const feature of detectTemplateFeatures(tpl)) {
      const chip = document.createElement("span");
      chip.className = "prism-feature-chip";
      chip.textContent = feature;
      featuresEl.appendChild(chip);
    }
  }

  if (contextEl) {
    const ctxTitle = contextItem?.title?.trim();
    if (ctxTitle) {
      contextEl.hidden = false;
      contextEl.textContent = "";
      const dot = document.createElement("span");
      dot.className = "prism-inspector-context-dot";
      dot.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.className = "prism-inspector-context-label";
      label.textContent = `Auto-filling metadata from: ${ctxTitle}`;
      contextEl.appendChild(dot);
      contextEl.appendChild(label);
      contextEl.title = `Template variables will auto-fill from "${ctxTitle}"`;
    } else {
      contextEl.hidden = true;
      contextEl.textContent = "";
    }
  }

  const prepared = contextItem
    ? renderTemplate(tpl, { item: contextItem })
    : prepareTemplateForQuickInsert(tpl);
  if (renderedEl) {
    renderedEl.hidden = previewFormat !== "rendered";
    renderSafeMarkdownInto(renderedEl, prepared.markdown);
  }
  if (sourcePreEl && sourceCodeEl) {
    sourcePreEl.hidden = previewFormat !== "markdown";
    renderHighlightedSourceInto(sourceCodeEl, tpl.content);
  }

  document
    .querySelectorAll<HTMLButtonElement>(".prism-preview-toggle-btn")
    .forEach((btn) => {
      const pressed = btn.dataset.previewMode === previewFormat;
      btn.setAttribute("aria-pressed", pressed ? "true" : "false");
    });

  const filteredIdx = filtered.findIndex((t) => t.id === tpl.id);
  const canDelete = allTemplates.length > 1;
  const isDefault = tpl.id === defaultTemplateId;
  const modified = tpl.isBuiltin && isBuiltinTemplateModified(tpl);

  if (editBtn) editBtn.disabled = false;
  if (duplicateBtn) duplicateBtn.disabled = false;
  if (moveUpBtn) moveUpBtn.disabled = filteredIdx <= 0;
  if (moveDownBtn) {
    moveDownBtn.disabled =
      filteredIdx === -1 || filteredIdx >= filtered.length - 1;
  }
  if (deleteBtn) {
    deleteBtn.disabled = !canDelete;
    deleteBtn.title = canDelete
      ? "Delete template"
      : "At least one template must remain in the pool";
  }

  if (defaultBtn) {
    defaultBtn.hidden = false;
    defaultBtn.disabled = isDefault;
    defaultBtn.textContent = isDefault ? "Default Template" : "Set as Default";
  }
  if (restoreBtn) {
    restoreBtn.hidden = !(tpl.isBuiltin && modified);
  }
  if (useBtn) {
    useBtn.disabled = false;
    const labelSpan = useBtn.querySelector("span");
    const kbdEl = useBtn.querySelector<HTMLElement>(".prism-btn-kbd");
    if (labelSpan) {
      labelSpan.textContent = "Use this template";
    }
    if (kbdEl) {
      kbdEl.hidden = false;
    }
    useBtn.title = "Apply this template directly to your note (Enter)";
  }
}

function renderGrid(
  filtered: NoteTemplate[],
  selected: NoteTemplate | null,
): void {
  const grid = document.getElementById("prism-gallery-grid");
  const emptyEl = document.getElementById("prism-gallery-empty");
  const countEl = document.getElementById("prism-gallery-count");
  const subtitleEl = document.getElementById("prism-gallery-subtitle");
  const restoreAllBtn = document.getElementById(
    "prism-gallery-restore-all-btn",
  ) as HTMLButtonElement | null;

  if (countEl) {
    countEl.textContent = String(filtered.length);
  }
  if (subtitleEl) {
    subtitleEl.textContent =
      "Preview, create, reorder, and apply Markdown templates";
  }
  if (restoreAllBtn) {
    restoreAllBtn.hidden = !hasAnyModifiedOrMissingBuiltin(getPoolSnapshot());
  }
  if (!grid || !emptyEl) {
    return;
  }

  grid.textContent = "";
  if (filtered.length === 0) {
    emptyEl.hidden = false;
    return;
  }
  emptyEl.hidden = true;

  for (const tpl of filtered) {
    const isSelected = selected?.id === tpl.id;
    const card = document.createElement("div");
    card.className = "prism-gallery-card";
    card.setAttribute("role", "option");
    card.setAttribute("tabindex", isSelected ? "0" : "-1");
    card.setAttribute("aria-selected", isSelected ? "true" : "false");
    card.dataset.templateId = tpl.id;
    card.draggable = true;

    // Visual real-rendered miniature page thumbnail
    const thumb = document.createElement("div");
    thumb.className = "prism-card-thumb";
    thumb.dataset.accent = getCategoryAccentKey(tpl.category);
    thumb.setAttribute("aria-hidden", "true");

    const sheet = document.createElement("div");
    sheet.className = "prism-card-thumb-sheet";

    const scaled = document.createElement("div");
    scaled.className = "prism-card-thumb-scale prism-preview-body";
    const prepared = prepareTemplateForQuickInsert(tpl);
    renderSafeMarkdownInto(scaled, prepared.markdown);
    sheet.appendChild(scaled);

    const fade = document.createElement("div");
    fade.className = "prism-card-thumb-fade";
    sheet.appendChild(fade);

    const dragHandle = document.createElement("span");
    dragHandle.className = "prism-card-drag-handle";
    dragHandle.title = "Drag to reorder template";
    dragHandle.appendChild(createDragGripSvg());

    const check = document.createElement("span");
    check.className = "prism-card-thumb-selected-check";
    check.appendChild(createCheckmarkSvg());

    thumb.appendChild(sheet);
    thumb.appendChild(dragHandle);
    thumb.appendChild(check);
    card.appendChild(thumb);

    // Card Metadata Body
    const body = document.createElement("div");
    body.className = "prism-card-body";

    const head = document.createElement("div");
    head.className = "prism-card-head";

    const iconWrap = document.createElement("span");
    iconWrap.className = "prism-card-icon";
    iconWrap.appendChild(createTemplateSvg(tpl.id, 13));

    const titleEl = document.createElement("span");
    titleEl.className = "prism-card-title";
    titleEl.textContent = tpl.name;

    head.appendChild(iconWrap);
    head.appendChild(titleEl);
    body.appendChild(head);

    const badges = document.createElement("div");
    badges.className = "prism-card-badges";
    appendTemplateBadges(badges, tpl);
    body.appendChild(badges);

    if (tpl.description) {
      const desc = document.createElement("p");
      desc.className = "prism-card-desc";
      desc.textContent = tpl.description;
      body.appendChild(desc);
    }

    const features = detectTemplateFeatures(tpl);
    if (features.length > 0) {
      const featRow = document.createElement("div");
      featRow.className = "prism-card-features";
      for (const f of features.slice(0, 4)) {
        const chip = document.createElement("span");
        chip.className = "prism-feature-chip";
        chip.textContent = f;
        featRow.appendChild(chip);
      }
      body.appendChild(featRow);
    }

    card.appendChild(body);

    card.addEventListener("click", () => {
      if (selectedTemplateId !== tpl.id) {
        selectTemplateInPlace(tpl.id);
      }
    });

    card.addEventListener("dblclick", () => {
      selectedTemplateId = tpl.id;
      triggerPrimaryAction(tpl);
    });

    // Drag-and-drop card reordering (REQ-09 AC1)
    card.addEventListener("dragstart", (event: DragEvent) => {
      draggingTemplateId = tpl.id;
      card.classList.add("is-dragging");
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", tpl.id);
      }
    });

    card.addEventListener("dragover", (event: DragEvent) => {
      if (!draggingTemplateId || draggingTemplateId === tpl.id) {
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "move";
      }
      const rect = card.getBoundingClientRect();
      const midX = rect.left + rect.width / 2;
      const nextPos: "before" | "after" =
        event.clientX <= midX ? "before" : "after";
      if (activeDropCard !== card || activeDropPosition !== nextPos) {
        clearDropIndicators();
        activeDropCard = card;
        activeDropPosition = nextPos;
        card.classList.add(
          nextPos === "before" ? "is-drop-before" : "is-drop-after",
        );
      }
    });

    card.addEventListener("dragleave", () => {
      if (activeDropCard === card) {
        clearDropIndicators();
      }
    });

    card.addEventListener("drop", (event: DragEvent) => {
      event.preventDefault();
      const sourceId =
        draggingTemplateId || event.dataTransfer?.getData("text/plain") || null;
      const dropPos = activeDropPosition;
      clearDropIndicators();
      draggingTemplateId = null;
      if (sourceId && sourceId !== tpl.id) {
        commitRelativeReorder(sourceId, tpl.id, dropPos);
      }
    });

    card.addEventListener("dragend", () => {
      card.classList.remove("is-dragging");
      clearDropIndicators();
      draggingTemplateId = null;
    });

    grid.appendChild(card);
  }
}

function selectTemplateInPlace(nextTemplateId: string): void {
  selectedTemplateId = nextTemplateId;
  const filtered = getFilteredTemplates();
  const selected = getSelectedTemplate(filtered);
  selectedTemplateId = selected?.id ?? null;

  const grid = document.getElementById("prism-gallery-grid");
  if (grid) {
    grid
      .querySelectorAll<HTMLElement>(".prism-gallery-card")
      .forEach((card) => {
        const isSelected = card.dataset.templateId === selectedTemplateId;
        card.setAttribute("aria-selected", isSelected ? "true" : "false");
        card.setAttribute("tabindex", isSelected ? "0" : "-1");
      });
  }
  renderInspector(selected, filtered);
}

function scrollSelectedCardIntoView(): void {
  if (!selectedTemplateId) {
    return;
  }
  const escapedId =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(selectedTemplateId)
      : selectedTemplateId.replace(/["\\]/g, "\\$&");
  const selectedCard = document.querySelector<HTMLElement>(
    `.prism-gallery-card[data-template-id="${escapedId}"]`,
  );
  selectedCard?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
}

function renderAll(): void {
  renderCategories();
  const filtered = getFilteredTemplates();
  const selected = getSelectedTemplate(filtered);
  selectedTemplateId = selected?.id ?? null;
  renderGrid(filtered, selected);
  renderInspector(selected, filtered);
}

function triggerPrimaryAction(tpl: NoteTemplate | null): void {
  if (!tpl) {
    return;
  }
  postToHost({
    channel: IPC_CHANNEL,
    instanceId,
    type: "GALLERY_USE_TEMPLATE",
    payload: { templateId: tpl.id },
  });
}

// ── Confirmation Modal Dialog (REQ-09 AC3) ──────────────────────────────────

function openConfirmDialog(options: ConfirmDialogOptions): void {
  const backdrop = document.getElementById("prism-gallery-confirm-backdrop");
  const titleEl = document.getElementById("prism-confirm-title");
  const messageEl = document.getElementById("prism-confirm-message");
  const okBtn = document.getElementById(
    "prism-confirm-ok",
  ) as HTMLButtonElement | null;
  const cancelBtn = document.getElementById(
    "prism-confirm-cancel",
  ) as HTMLButtonElement | null;

  if (!backdrop || !titleEl || !messageEl || !okBtn) {
    options.onConfirm();
    return;
  }

  titleEl.textContent = options.title;
  messageEl.textContent = options.message;
  okBtn.textContent = options.confirmLabel;
  okBtn.classList.remove(
    "prism-gallery-btn-danger",
    "prism-gallery-btn-warn",
    "prism-gallery-btn-primary",
  );
  if (options.variant === "danger") {
    okBtn.classList.add("prism-gallery-btn-danger");
  } else if (options.variant === "warn") {
    okBtn.classList.add("prism-gallery-btn-warn");
  } else {
    okBtn.classList.add("prism-gallery-btn-primary");
  }

  confirmReturnFocusEl =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  activeConfirmAction = options.onConfirm;
  backdrop.hidden = false;
  (options.variant === "danger" ? cancelBtn : okBtn)?.focus();
}

function closeConfirmDialog(): void {
  const backdrop = document.getElementById("prism-gallery-confirm-backdrop");
  if (backdrop) {
    backdrop.hidden = true;
  }
  activeConfirmAction = null;
  const returnTarget = confirmReturnFocusEl;
  confirmReturnFocusEl = null;
  if (returnTarget && returnTarget.isConnected) {
    returnTarget.focus();
  }
}

function isConfirmDialogOpen(): boolean {
  const backdrop = document.getElementById("prism-gallery-confirm-backdrop");
  return Boolean(backdrop && !backdrop.hidden);
}

function promptDeleteTemplate(tpl: NoteTemplate): void {
  if (allTemplates.length <= 1) {
    return;
  }
  const filtered = getFilteredTemplates();
  const idx = filtered.findIndex((t) => t.id === tpl.id);
  const nextNeighbor = filtered[idx + 1]?.id ?? filtered[idx - 1]?.id ?? null;
  const message = tpl.isBuiltin
    ? `Remove built-in template "${tpl.name}" from your pool? You can restore it anytime using Restore Built-ins without affecting your custom templates.`
    : `Permanently delete custom template "${tpl.name}"? This action cannot be undone.`;

  openConfirmDialog({
    title: "Delete Template",
    message,
    confirmLabel: "Delete",
    variant: "danger",
    onConfirm: () => {
      pendingPostDeleteSelectId = nextNeighbor;
      postToHost({
        channel: IPC_CHANNEL,
        instanceId,
        type: "GALLERY_DELETE_TEMPLATE",
        payload: { templateId: tpl.id },
      });
    },
  });
}

function promptRestoreAllBuiltins(): void {
  openConfirmDialog({
    title: "Restore All Built-in Defaults",
    message:
      "Reset all built-in templates back to their factory defaults and re-add any removed built-ins? Your user-created custom templates will remain untouched.",
    confirmLabel: "Restore Built-ins",
    variant: "primary",
    onConfirm: () => {
      postToHost({
        channel: IPC_CHANNEL,
        instanceId,
        type: "GALLERY_RESTORE_ALL_BUILTINS",
        payload: {},
      });
    },
  });
}

// ── Template Markdown Editor Studio (REQ-09 AC2) ────────────────────────────

function populateCategorySuggestions(): void {
  const datalist = document.getElementById("prism-studio-category-list");
  if (!datalist) {
    return;
  }
  const seen = new Set<string>(DEFAULT_TEMPLATE_CATEGORIES);
  for (const tpl of allTemplates) {
    if (tpl.category.trim()) {
      seen.add(tpl.category.trim());
    }
  }
  datalist.textContent = "";
  for (const cat of seen) {
    const opt = document.createElement("option");
    opt.value = cat;
    datalist.appendChild(opt);
  }
}

function getStudioCurrentValues(): {
  name: string;
  category: string;
  description: string;
  content: string;
} {
  const nameInput = document.getElementById(
    "prism-studio-name",
  ) as HTMLInputElement | null;
  const catInput = document.getElementById(
    "prism-studio-category",
  ) as HTMLInputElement | null;
  const descInput = document.getElementById(
    "prism-studio-desc",
  ) as HTMLInputElement | null;
  return {
    name: nameInput?.value ?? "",
    category: catInput?.value ?? "",
    description: descInput?.value ?? "",
    content: studioAdapter?.getMarkdown() ?? studioInitialSnapshot.content,
  };
}

function isStudioDirty(): boolean {
  const cur = getStudioCurrentValues();
  return (
    cur.name !== studioInitialSnapshot.name ||
    cur.category !== studioInitialSnapshot.category ||
    cur.description !== studioInitialSnapshot.description ||
    cur.content !== studioInitialSnapshot.content
  );
}

function updateStudioStatsAndDirty(): void {
  const statsEl = document.getElementById("prism-studio-stats");
  const dirtyEl = document.getElementById("prism-studio-dirty-pill");
  const md = studioAdapter?.getMarkdown() ?? "";
  const lines = md.length === 0 ? 0 : md.split("\n").length;
  const words = md.trim() ? md.trim().split(/\s+/).length : 0;
  if (statsEl) {
    statsEl.textContent = `${lines} ${lines === 1 ? "line" : "lines"} · ${words} ${words === 1 ? "word" : "words"}`;
  }
  if (dirtyEl) {
    dirtyEl.hidden = !isStudioDirty();
  }
}

function syncStudioModeButtons(mode: EditorViewMode): void {
  studioViewMode = mode;
  document
    .querySelectorAll<HTMLButtonElement>(".prism-studio-mode-btn")
    .forEach((btn) => {
      const pressed = btn.dataset.studioMode === mode;
      btn.setAttribute("aria-pressed", pressed ? "true" : "false");
    });
}

async function ensureStudioAdapterMounted(): Promise<CodeMirrorEditorAdapter | null> {
  if (studioAdapterMounted && studioAdapter) {
    return studioAdapter;
  }
  if (studioMountPromise) {
    await studioMountPromise;
    return studioAdapter;
  }
  const mountEl = document.getElementById("prism-studio-editor-mount");
  if (!mountEl) {
    return null;
  }
  const adapter = new CodeMirrorEditorAdapter();
  studioAdapter = adapter;
  studioMountPromise = adapter
    .mount(mountEl, {
      mode: studioViewMode,
      theme: currentTheme,
    })
    .then(() => {
      studioAdapterMounted = true;
      adapter.onChange(() => {
        updateStudioStatsAndDirty();
      });
      adapter.onViewModeChange((mode) => {
        syncStudioModeButtons(mode);
      });
    });
  await studioMountPromise;
  return studioAdapter;
}

function insertVariablePlaceholder(variable: TemplateVariableDescriptor): void {
  const feedbackEl = document.getElementById("prism-studio-var-feedback");
  if (!studioAdapter || !studioAdapterMounted) {
    return;
  }
  studioAdapter.insertAtCursor(
    variable.insertText,
    variable.cursorOffsetInSnippet,
  );
  studioAdapter.focus();
  updateStudioStatsAndDirty();

  if (feedbackEl) {
    feedbackEl.textContent = `Inserted ${variable.token}`;
    if (varFeedbackTimer !== null) {
      window.clearTimeout(varFeedbackTimer);
    }
    varFeedbackTimer = window.setTimeout(() => {
      varFeedbackTimer = null;
      if (feedbackEl) {
        feedbackEl.textContent = "";
      }
    }, 1500);
  }
}

function renderVariableSidePanel(): void {
  const container = document.getElementById("prism-studio-vars-list");
  if (!container) {
    return;
  }
  const q = studioVarFilter.trim().toLowerCase();
  container.textContent = "";

  for (const group of TEMPLATE_VARIABLE_GROUPS) {
    const items = TEMPLATE_VARIABLES.filter((v) => {
      if (v.group !== group.id) {
        return false;
      }
      if (!q) {
        return true;
      }
      return `${v.token} ${v.label} ${v.description}`.toLowerCase().includes(q);
    });
    if (items.length === 0) {
      continue;
    }

    const section = document.createElement("div");
    section.className = "prism-var-group";

    const heading = document.createElement("h3");
    heading.className = "prism-var-group-title";
    heading.textContent = group.title;
    section.appendChild(heading);

    for (const variable of items) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "prism-var-item";
      btn.dataset.variableToken = variable.token;
      btn.title = `Insert ${variable.insertText}`;

      const top = document.createElement("div");
      top.className = "prism-var-item-top";

      const chip = document.createElement("code");
      chip.className =
        variable.token === "{{cursor}}"
          ? "prism-var-chip is-cursor"
          : "prism-var-chip";
      chip.textContent = variable.token;

      const label = document.createElement("span");
      label.className = "prism-var-label";
      label.textContent = variable.label;

      top.appendChild(chip);
      top.appendChild(label);

      const desc = document.createElement("span");
      desc.className = "prism-var-desc";
      desc.textContent = variable.description;

      btn.appendChild(top);
      btn.appendChild(desc);

      // Prevent blurring CodeMirror before `click` so the caret remains active
      btn.addEventListener("mousedown", (event) => {
        event.preventDefault();
      });
      btn.addEventListener("click", () => {
        insertVariablePlaceholder(variable);
      });

      section.appendChild(btn);
    }

    container.appendChild(section);
  }
}

function setActiveScreen(screen: GalleryScreen): void {
  activeScreen = screen;
  const browseEl = document.getElementById("prism-gallery-browse-view");
  const studioEl = document.getElementById("prism-gallery-studio-view");
  if (browseEl) {
    browseEl.hidden = screen !== "browse";
  }
  if (studioEl) {
    studioEl.hidden = screen !== "studio";
  }
}

async function openTemplateStudio(
  intent: StudioIntent,
  template?: NoteTemplate | null,
): Promise<void> {
  studioIntent = intent;
  studioEditingId = intent === "edit" && template ? template.id : null;

  const headingEl = document.getElementById("prism-studio-heading");
  const nameInput = document.getElementById(
    "prism-studio-name",
  ) as HTMLInputElement | null;
  const catInput = document.getElementById(
    "prism-studio-category",
  ) as HTMLInputElement | null;
  const descInput = document.getElementById(
    "prism-studio-desc",
  ) as HTMLInputElement | null;
  const varSearchInput = document.getElementById(
    "prism-studio-var-search",
  ) as HTMLInputElement | null;

  populateCategorySuggestions();

  const initialName = intent === "edit" && template ? template.name : "";
  const initialCategory =
    intent === "edit" && template
      ? template.category
      : activeCategory !== "All"
        ? activeCategory
        : "Academic";
  const initialDesc = intent === "edit" && template ? template.description : "";
  const initialContent =
    intent === "edit" && template
      ? template.content
      : NEW_TEMPLATE_STARTER_CONTENT;

  studioInitialSnapshot = {
    name: initialName,
    category: initialCategory,
    description: initialDesc,
    content: initialContent,
  };

  if (headingEl) {
    if (intent === "create") {
      headingEl.textContent = "New Template";
    } else if (template?.isBuiltin) {
      headingEl.textContent = "Edit Built-in Template";
    } else {
      headingEl.textContent = "Edit Custom Template";
    }
  }
  if (nameInput) {
    nameInput.value = initialName;
    nameInput.classList.remove("is-invalid");
  }
  if (catInput) {
    catInput.value = initialCategory;
  }
  if (descInput) {
    descInput.value = initialDesc;
  }
  if (varSearchInput) {
    varSearchInput.value = "";
  }
  studioVarFilter = "";
  renderVariableSidePanel();

  setActiveScreen("studio");

  const adapter = await ensureStudioAdapterMounted();
  if (adapter) {
    adapter.setTheme(currentTheme);
    adapter.setViewMode(studioViewMode);
    syncStudioModeButtons(studioViewMode);
    // Reset document state so each opened template starts with a clean undo stack
    adapter.resetDocument(initialContent);
  }
  updateStudioStatsAndDirty();

  if (intent === "create" && nameInput) {
    nameInput.focus();
  } else {
    adapter?.focus();
  }
}

function closeTemplateStudio(force = false): void {
  if (!force && isStudioDirty()) {
    openConfirmDialog({
      title: "Discard Unsaved Changes?",
      message:
        "You have unsaved edits in this template. Discard your changes and return to the gallery?",
      confirmLabel: "Discard",
      variant: "danger",
      onConfirm: () => {
        setActiveScreen("browse");
      },
    });
    return;
  }
  setActiveScreen("browse");
}

function saveTemplateFromStudio(useImmediately: boolean): void {
  const nameInput = document.getElementById(
    "prism-studio-name",
  ) as HTMLInputElement | null;
  const current = getStudioCurrentValues();
  const trimmedName = current.name.trim();
  if (!trimmedName) {
    nameInput?.classList.add("is-invalid");
    nameInput?.focus();
    return;
  }
  nameInput?.classList.remove("is-invalid");

  const trimmedCategory = current.category.trim() || "General";
  const trimmedDescription = current.description.trim();

  if (studioIntent === "edit" && studioEditingId) {
    postToHost({
      channel: IPC_CHANNEL,
      instanceId,
      type: "GALLERY_UPDATE_TEMPLATE",
      payload: {
        templateId: studioEditingId,
        name: trimmedName,
        category: trimmedCategory,
        description: trimmedDescription,
        content: current.content,
        useImmediately,
      },
    });
  } else {
    postToHost({
      channel: IPC_CHANNEL,
      instanceId,
      type: "GALLERY_CREATE_TEMPLATE",
      payload: {
        name: trimmedName,
        category: trimmedCategory,
        description: trimmedDescription,
        content: current.content,
        useImmediately,
      },
    });
  }

  studioInitialSnapshot = {
    name: trimmedName,
    category: trimmedCategory,
    description: trimmedDescription,
    content: current.content,
  };
  updateStudioStatsAndDirty();

  if (!useImmediately) {
    revealIncomingSelection = true;
    setActiveScreen("browse");
  }
}

function ensureTemplateVisibleInFilter(targetId: string): void {
  const target = allTemplates.find((t) => t.id === targetId);
  if (!target) {
    return;
  }
  if (activeCategory !== "All" && target.category !== activeCategory) {
    activeCategory = "All";
  }
  const q = searchQuery.trim().toLowerCase();
  if (q) {
    const haystack =
      `${target.name}\n${target.category}\n${target.description}\n${target.content}`.toLowerCase();
    if (!haystack.includes(q)) {
      searchQuery = "";
      const searchInput = document.getElementById(
        "prism-gallery-search",
      ) as HTMLInputElement | null;
      const searchClear = document.getElementById(
        "prism-gallery-search-clear",
      ) as HTMLButtonElement | null;
      if (searchInput) {
        searchInput.value = "";
      }
      if (searchClear) {
        searchClear.hidden = true;
      }
    }
  }
}

function handleHostMessage(message: HostToGalleryMessage): void {
  switch (message.type) {
    case "GALLERY_STATE": {
      if (message.payload.i18n) {
        setI18nBundle(message.payload.locale ?? "en-US", message.payload.i18n);
        applyI18nToDom(document);
      }
      allTemplates = message.payload.templates;
      defaultTemplateId = message.payload.defaultNewNoteTemplateId;
      galleryMode = message.payload.mode;
      contextItem = message.payload.contextItem ?? null;
      applyTheme(message.payload.theme, message.payload.surfaceColors);
      if (message.payload.selectedTemplateId) {
        selectedTemplateId = message.payload.selectedTemplateId;
      } else if (
        pendingPostDeleteSelectId &&
        allTemplates.some((t) => t.id === pendingPostDeleteSelectId)
      ) {
        selectedTemplateId = pendingPostDeleteSelectId;
      }
      pendingPostDeleteSelectId = null;

      if (revealIncomingSelection && selectedTemplateId) {
        ensureTemplateVisibleInFilter(selectedTemplateId);
      }
      const shouldScrollToSelected = revealIncomingSelection;
      revealIncomingSelection = false;

      document.documentElement.dataset.galleryMode = galleryMode;
      renderAll();
      if (shouldScrollToSelected) {
        scrollSelectedCardIntoView();
      }

      if (message.payload.initialAction === "create") {
        void openTemplateStudio("create");
      } else if (message.payload.initialAction === "edit") {
        const target =
          allTemplates.find((t) => t.id === selectedTemplateId) ??
          allTemplates[0] ??
          null;
        if (target) {
          void openTemplateStudio("edit", target);
        }
      }
      break;
    }
    case "GALLERY_THEME_UPDATE": {
      applyTheme(message.payload.theme, message.payload.surfaceColors);
      if (message.payload.i18n) {
        setI18nBundle(message.payload.locale ?? "en-US", message.payload.i18n);
        applyI18nToDom(document);
        renderAll();
      }
      break;
    }
  }
}

function wireControls(): void {
  const searchInput = document.getElementById(
    "prism-gallery-search",
  ) as HTMLInputElement | null;
  const searchClear = document.getElementById(
    "prism-gallery-search-clear",
  ) as HTMLButtonElement | null;
  const resetBtn = document.getElementById(
    "prism-gallery-reset-filters",
  ) as HTMLButtonElement | null;
  const newBtn = document.getElementById(
    "prism-gallery-new-btn",
  ) as HTMLButtonElement | null;
  const emptyNewBtn = document.getElementById(
    "prism-gallery-empty-new-btn",
  ) as HTMLButtonElement | null;
  const restoreAllBtn = document.getElementById(
    "prism-gallery-restore-all-btn",
  ) as HTMLButtonElement | null;
  const editBtn = document.getElementById(
    "prism-gallery-edit-btn",
  ) as HTMLButtonElement | null;
  const duplicateBtn = document.getElementById(
    "prism-gallery-duplicate-btn",
  ) as HTMLButtonElement | null;
  const moveUpBtn = document.getElementById(
    "prism-gallery-move-up-btn",
  ) as HTMLButtonElement | null;
  const moveDownBtn = document.getElementById(
    "prism-gallery-move-down-btn",
  ) as HTMLButtonElement | null;
  const deleteBtn = document.getElementById(
    "prism-gallery-delete-btn",
  ) as HTMLButtonElement | null;
  const defaultBtn = document.getElementById(
    "prism-gallery-default-btn",
  ) as HTMLButtonElement | null;
  const restoreBtn = document.getElementById(
    "prism-gallery-restore-btn",
  ) as HTMLButtonElement | null;
  const useBtn = document.getElementById(
    "prism-gallery-use-btn",
  ) as HTMLButtonElement | null;

  // Studio controls
  const studioBackBtn = document.getElementById(
    "prism-studio-back-btn",
  ) as HTMLButtonElement | null;
  const studioCancelBtn = document.getElementById(
    "prism-studio-cancel-btn",
  ) as HTMLButtonElement | null;
  const studioSaveBtn = document.getElementById(
    "prism-studio-save-btn",
  ) as HTMLButtonElement | null;
  const studioSaveUseBtn = document.getElementById(
    "prism-studio-save-use-btn",
  ) as HTMLButtonElement | null;
  const studioNameInput = document.getElementById(
    "prism-studio-name",
  ) as HTMLInputElement | null;
  const studioCatInput = document.getElementById(
    "prism-studio-category",
  ) as HTMLInputElement | null;
  const studioDescInput = document.getElementById(
    "prism-studio-desc",
  ) as HTMLInputElement | null;
  const studioVarSearch = document.getElementById(
    "prism-studio-var-search",
  ) as HTMLInputElement | null;

  // Confirm dialog controls
  const confirmBackdrop = document.getElementById(
    "prism-gallery-confirm-backdrop",
  );
  const confirmCancelBtn = document.getElementById(
    "prism-confirm-cancel",
  ) as HTMLButtonElement | null;
  const confirmOkBtn = document.getElementById(
    "prism-confirm-ok",
  ) as HTMLButtonElement | null;

  const syncClearBtn = (): void => {
    if (searchClear) {
      searchClear.hidden = searchQuery.length === 0;
    }
  };

  searchInput?.addEventListener("input", () => {
    searchQuery = searchInput.value;
    syncClearBtn();
    renderAll();
  });

  searchClear?.addEventListener("click", () => {
    if (searchInput) {
      searchInput.value = "";
      searchInput.focus();
    }
    searchQuery = "";
    syncClearBtn();
    renderAll();
  });

  resetBtn?.addEventListener("click", () => {
    activeCategory = "All";
    searchQuery = "";
    if (searchInput) {
      searchInput.value = "";
    }
    syncClearBtn();
    renderAll();
  });

  newBtn?.addEventListener("click", () => {
    void openTemplateStudio("create");
  });

  emptyNewBtn?.addEventListener("click", () => {
    void openTemplateStudio("create");
  });

  restoreAllBtn?.addEventListener("click", () => {
    promptRestoreAllBuiltins();
  });

  editBtn?.addEventListener("click", () => {
    const selected = getSelectedTemplate(getFilteredTemplates());
    if (selected) {
      void openTemplateStudio("edit", selected);
    }
  });

  duplicateBtn?.addEventListener("click", () => {
    const selected = getSelectedTemplate(getFilteredTemplates());
    if (selected) {
      revealIncomingSelection = true;
      postToHost({
        channel: IPC_CHANNEL,
        instanceId,
        type: "GALLERY_DUPLICATE_TEMPLATE",
        payload: { templateId: selected.id },
      });
    }
  });

  moveUpBtn?.addEventListener("click", () => {
    moveSelectedTemplateBy(-1);
  });

  moveDownBtn?.addEventListener("click", () => {
    moveSelectedTemplateBy(1);
  });

  deleteBtn?.addEventListener("click", () => {
    const selected = getSelectedTemplate(getFilteredTemplates());
    if (selected) {
      promptDeleteTemplate(selected);
    }
  });

  document
    .querySelectorAll<HTMLButtonElement>(".prism-preview-toggle-btn")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.previewMode;
        if (mode === "rendered" || mode === "markdown") {
          previewFormat = mode;
          const filtered = getFilteredTemplates();
          renderInspector(getSelectedTemplate(filtered), filtered);
        }
      });
    });

  defaultBtn?.addEventListener("click", () => {
    const selected = getSelectedTemplate(getFilteredTemplates());
    if (selected && selected.id !== defaultTemplateId) {
      postToHost({
        channel: IPC_CHANNEL,
        instanceId,
        type: "GALLERY_SET_DEFAULT",
        payload: { templateId: selected.id },
      });
    }
  });

  restoreBtn?.addEventListener("click", () => {
    const selected = getSelectedTemplate(getFilteredTemplates());
    if (selected?.isBuiltin) {
      postToHost({
        channel: IPC_CHANNEL,
        instanceId,
        type: "GALLERY_RESTORE_DEFAULT",
        payload: { templateId: selected.id },
      });
    }
  });

  useBtn?.addEventListener("click", () => {
    triggerPrimaryAction(getSelectedTemplate(getFilteredTemplates()));
  });

  // Studio wiring
  studioBackBtn?.addEventListener("click", () => {
    closeTemplateStudio(false);
  });
  studioCancelBtn?.addEventListener("click", () => {
    closeTemplateStudio(false);
  });
  studioSaveBtn?.addEventListener("click", () => {
    saveTemplateFromStudio(false);
  });
  studioSaveUseBtn?.addEventListener("click", () => {
    saveTemplateFromStudio(true);
  });

  studioNameInput?.addEventListener("input", () => {
    studioNameInput.classList.remove("is-invalid");
    updateStudioStatsAndDirty();
  });
  studioCatInput?.addEventListener("input", () => {
    updateStudioStatsAndDirty();
  });
  studioDescInput?.addEventListener("input", () => {
    updateStudioStatsAndDirty();
  });
  studioVarSearch?.addEventListener("input", () => {
    studioVarFilter = studioVarSearch.value;
    renderVariableSidePanel();
  });

  document
    .querySelectorAll<HTMLButtonElement>(".prism-studio-mode-btn")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextMode = btn.dataset.studioMode as EditorViewMode | undefined;
        if (
          nextMode === "live" ||
          nextMode === "split" ||
          nextMode === "source"
        ) {
          syncStudioModeButtons(nextMode);
          studioAdapter?.setViewMode(nextMode);
        }
      });
    });

  // Confirm modal wiring
  confirmCancelBtn?.addEventListener("click", () => {
    closeConfirmDialog();
  });
  confirmOkBtn?.addEventListener("click", () => {
    const action = activeConfirmAction;
    closeConfirmDialog();
    action?.();
  });
  confirmBackdrop?.addEventListener("click", (event) => {
    if (event.target === confirmBackdrop) {
      closeConfirmDialog();
    }
  });

  window.addEventListener("keydown", (event: KeyboardEvent) => {
    // 1. Confirmation dialog always takes keyboard precedence + traps Tab focus (NFR-08)
    if (isConfirmDialogOpen()) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeConfirmDialog();
      } else if (event.key === "Tab" && confirmCancelBtn && confirmOkBtn) {
        event.preventDefault();
        if (document.activeElement === confirmCancelBtn) {
          confirmOkBtn.focus();
        } else {
          confirmCancelBtn.focus();
        }
      }
      return;
    }

    // 2. Studio view shortcuts
    if (activeScreen === "studio") {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        saveTemplateFromStudio(false);
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        saveTemplateFromStudio(true);
        return;
      }
      if (
        !event.defaultPrevented &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key === "/"
      ) {
        event.preventDefault();
        studioAdapter?.cycleViewMode();
        return;
      }
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        closeTemplateStudio(false);
      }
      return;
    }

    // 3. Browse & Organize view shortcuts
    const activeEl = document.activeElement;
    const inSearch = activeEl === searchInput;

    if (event.key === "Escape") {
      if (inSearch && searchQuery.length > 0 && searchInput) {
        event.preventDefault();
        searchInput.value = "";
        searchQuery = "";
        syncClearBtn();
        renderAll();
        return;
      }
      event.preventDefault();
      postToHost({
        channel: IPC_CHANNEL,
        instanceId,
        type: "GALLERY_CLOSE",
        payload: {},
      });
      return;
    }

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "n") {
      event.preventDefault();
      void openTemplateStudio("create");
      return;
    }

    if (event.key === "/" && !inSearch && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      searchInput?.focus();
      return;
    }

    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      triggerPrimaryAction(getSelectedTemplate(getFilteredTemplates()));
      return;
    }

    if (inSearch) {
      if (event.key === "Enter") {
        event.preventDefault();
        triggerPrimaryAction(getSelectedTemplate(getFilteredTemplates()));
      }
      return;
    }

    if (
      event.altKey &&
      (event.key === "ArrowUp" || event.key === "ArrowLeft")
    ) {
      event.preventDefault();
      moveSelectedTemplateBy(-1);
      return;
    }
    if (
      event.altKey &&
      (event.key === "ArrowDown" || event.key === "ArrowRight")
    ) {
      event.preventDefault();
      moveSelectedTemplateBy(1);
      return;
    }

    if (
      event.key === "ArrowRight" ||
      event.key === "ArrowDown" ||
      event.key === "ArrowLeft" ||
      event.key === "ArrowUp"
    ) {
      const filtered = getFilteredTemplates();
      if (filtered.length === 0) {
        return;
      }
      event.preventDefault();
      const idx = filtered.findIndex((t) => t.id === selectedTemplateId);
      const delta =
        event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
      const nextIdx =
        idx === -1 ? 0 : (idx + delta + filtered.length) % filtered.length;
      selectTemplateInPlace(filtered[nextIdx].id);
      scrollSelectedCardIntoView();
      return;
    }

    if (
      event.key === "Enter" &&
      !(activeEl instanceof HTMLButtonElement) &&
      !(activeEl instanceof HTMLInputElement)
    ) {
      event.preventDefault();
      triggerPrimaryAction(getSelectedTemplate(getFilteredTemplates()));
    }
  });

  window.addEventListener("unload", () => {
    if (varFeedbackTimer !== null) {
      window.clearTimeout(varFeedbackTimer);
      varFeedbackTimer = null;
    }
    studioAdapter?.destroy();
    studioAdapter = null;
    studioAdapterMounted = false;
  });
}

function bootstrapGallery(): void {
  const initialTheme: EditorTheme = window.matchMedia?.(
    "(prefers-color-scheme: dark)",
  ).matches
    ? "dark"
    : "light";
  applyTheme(initialTheme);
  wireControls();
  renderAll();
  galleryMounted = true;

  while (queuedHostMessages.length > 0) {
    const queued = queuedHostMessages.shift();
    if (queued) {
      handleHostMessage(queued);
    }
  }

  postToHost({
    channel: IPC_CHANNEL,
    instanceId,
    type: "GALLERY_READY",
    payload: {},
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrapGallery, {
    once: true,
  });
} else {
  bootstrapGallery();
}
