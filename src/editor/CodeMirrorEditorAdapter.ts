import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  redo,
  undo,
} from "@codemirror/commands";
import {
  markdown,
  markdownKeymap,
  markdownLanguage,
} from "@codemirror/lang-markdown";
import {
  HighlightStyle,
  bracketMatching,
  ensureSyntaxTree,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import {
  Compartment,
  EditorState,
  Prec,
  Transaction,
  type Extension,
} from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  dropCursor,
  keymap,
  placeholder,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { onI18nChange, t } from "../shared/i18n";
import { computeMinimalTextChange } from "../shared/multiWindowSync";
import {
  classifyExternalEditorDrag,
  extractDropPayloadBundle,
  findLinkAtSourceColumn,
  formatPdfAnnotationsToMarkdown,
  hasPdfAnnotationDragTypes,
  parsePdfAnnotationDropPayload,
  type ChromeBridgedDragMeta,
  type ChromeBridgedDropData,
  type FormatPdfAnnotationOptions,
} from "../shared/pdfAnnotations";
import { detectTemplateSlashTrigger } from "../shared/templateSearch";
import type {
  AnnotationPayload,
  EditorMountOptions,
  EditorTheme,
  EditorViewMode,
  HeadingNode,
  IMarkdownEditorAdapter,
  LinkPreviewMetadata,
} from "../shared/types";
import { NotionBlockHandlesController } from "./blockHandles";
import { prismBlockKeymap } from "./blockKeymap";
import { FindReplaceController, findHighlightField } from "./findReplace";
import { ImageLightboxController } from "./imageLightbox";
import { LinkPasteMenuController } from "./linkPasteMenu";
import {
  activeEditBlockField,
  closeBlockEditEffect,
  ensureTrailingBlankLineAndFocus,
  isExplicitSourceEditActive,
  livePreviewCallbacksFacet,
  livePreviewEventHandlers,
  livePreviewField,
  preserveHighlightColorFacet,
} from "./livePreview";
import {
  EMPTY_FORMAT_STATE,
  buildMarkdownTableSnippet,
  computeEditorFormatState,
  formatStateEquals,
  insertRichBlockSnippet,
  isSelectionInsideTable,
  toggleHeadingLevel,
  toggleLineBlockPrefix,
  type EditorFormatState,
  type MarkdownFormatAction,
} from "./markdown/formatCommands";
import {
  buildEmbeddedImageMarkdown,
  extractImageFilesFromDataTransfer,
  isImageFileDragEvent,
  prepareImageFileForUpload,
  shouldHandlePasteAsImage,
  type PreparedImagePayload,
} from "./markdown/imageAttachments";
import {
  extractPastedStandaloneUrl,
  shouldTriggerLinkPasteMenu,
} from "./markdown/linkPaste";
import { extractHeadings } from "./markdown/renderer";
import { renderMarkdownToSafeHtml } from "./markdown/sanitizer";
import { toggleTaskListAtLine } from "./markdown/taskList";
import {
  cancelSmoothScroll,
  isSmoothScrolling,
  jumpHighlightField,
  smoothScrollToPos,
  triggerLineHighlight,
} from "./smoothScroll";
import { renderSplitPreview } from "./splitPreview";
import {
  cancelTypewriterScroll,
  centerActiveLineInViewport,
  createFocusModeExtension,
  createTypewriterModeExtension,
} from "./writingModes";

const prismHighlightStyle = HighlightStyle.define([
  { tag: tags.heading, fontWeight: "650" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: tags.link, color: "var(--prism-accent)" },
  { tag: tags.url, color: "var(--prism-fg-muted)" },
  { tag: tags.monospace, color: "var(--prism-code-fg)" },
  { tag: tags.quote, color: "var(--prism-fg-muted)" },
  { tag: tags.meta, color: "var(--prism-syntax)" },
  { tag: tags.processingInstruction, color: "var(--prism-syntax)" },
  { tag: tags.keyword, color: "var(--prism-hljs-keyword)" },
  { tag: tags.string, color: "var(--prism-hljs-string)" },
  { tag: tags.comment, color: "var(--prism-hljs-comment)" },
  { tag: tags.number, color: "var(--prism-hljs-number)" },
]);

const typoraEditorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--prism-bg)",
    color: "var(--prism-fg)",
    fontSize: "var(--prism-font-size)",
  },
  ".cm-scroller": {
    fontFamily: "var(--prism-font-family)",
    lineHeight: "var(--prism-line-height)",
    overflow: "auto",
    paddingInline: "var(--prism-canvas-pad-x)",
  },
  ".cm-content": {
    width: "100%",
    maxWidth: "var(--prism-max-width)",
    minWidth: "0",
    flexShrink: "1",
    minHeight: "100%",
    margin: "0 auto",
    padding: "var(--prism-canvas-pad-top) 0 var(--prism-canvas-pad-bottom) 0",
    caretColor: "var(--prism-accent)",
  },
  ".cm-line": {
    padding: "2px 0",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--prism-accent)",
    borderLeftWidth: "2px",
  },
  ".cm-placeholder": {
    color: "var(--prism-fg-muted)",
    opacity: "0.75",
  },
});

const sourceEditorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--prism-bg)",
    color: "var(--prism-fg)",
    fontSize: "calc(var(--prism-font-size) * 0.92)",
  },
  ".cm-scroller": {
    fontFamily:
      'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace',
    lineHeight: "var(--prism-line-height)",
    overflow: "auto",
    paddingInline: "var(--prism-canvas-pad-x)",
  },
  ".cm-content": {
    width: "100%",
    maxWidth: "var(--prism-max-width)",
    minWidth: "0",
    flexShrink: "1",
    minHeight: "100%",
    margin: "0 auto",
    padding: "var(--prism-canvas-pad-top) 0 var(--prism-canvas-pad-bottom) 0",
    caretColor: "var(--prism-accent)",
  },
  ".cm-line": {
    padding: "1px 0",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--prism-accent)",
    borderLeftWidth: "2px",
  },
  ".cm-placeholder": {
    color: "var(--prism-fg-muted)",
    opacity: "0.75",
  },
});

const prismSelectionTheme = Prec.highest(
  EditorView.theme({
    "& .cm-selectionLayer .cm-selectionBackground": {
      backgroundColor: "var(--prism-selection) !important",
    },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground":
      {
        backgroundColor: "var(--prism-selection) !important",
      },
    ".cm-content .prism-live-block::selection, .cm-content .prism-live-block ::selection":
      {
        backgroundColor: "var(--prism-selection) !important",
      },
    ".cm-content .prism-live-block:focus::selection, .cm-content .prism-live-block:focus ::selection, .cm-content .prism-live-block :focus::selection, .cm-content .prism-live-block :focus ::selection":
      {
        backgroundColor: "var(--prism-selection) !important",
      },
  }),
);

function wrapOrToggleInline(
  view: EditorView,
  before: string,
  after: string = before,
): boolean {
  if (view.state.readOnly) {
    return false;
  }
  const { from, to } = view.state.selection.main;
  const selected = view.state.doc.sliceString(from, to);

  // Toggle off if selection is already wrapped with before/after
  const prevBefore = view.state.doc.sliceString(
    Math.max(0, from - before.length),
    from,
  );
  const nextAfter = view.state.doc.sliceString(
    to,
    Math.min(view.state.doc.length, to + after.length),
  );
  if (prevBefore === before && nextAfter === after) {
    view.dispatch({
      changes: [
        { from: from - before.length, to: from, insert: "" },
        { from: to, to: to + after.length, insert: "" },
      ],
      selection: {
        anchor: from - before.length,
        head: to - before.length,
      },
    });
    return true;
  }

  const insertText = `${before}${selected}${after}`;
  view.dispatch({
    changes: { from, to, insert: insertText },
    selection:
      from === to
        ? { anchor: from + before.length }
        : {
            anchor: from + before.length,
            head: from + before.length + selected.length,
          },
  });
  return true;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

export type { EditorFormatState, MarkdownFormatAction };

export type ImageAttachmentUploader = (
  payload: PreparedImagePayload,
) => Promise<{ imageSrc: string; attachmentKey?: string } | null>;

export interface TemplateSlashTriggerEvent {
  from: number;
  to: number;
  query: string;
  anchorRect: { left: number; right: number; top: number; bottom: number };
}

export class CodeMirrorEditorAdapter implements IMarkdownEditorAdapter {
  private container: HTMLElement | null = null;
  private shellEl: HTMLDivElement | null = null;
  private editorPaneEl: HTMLDivElement | null = null;
  private previewPaneEl: HTMLDivElement | null = null;
  private previewBodyEl: HTMLDivElement | null = null;
  private dropZoneEl: HTMLDivElement | null = null;
  private annotationDropCursorEl: HTMLDivElement | null = null;
  private annotationDropBadgeEl: HTMLSpanElement | null = null;
  private imageToastEl: HTMLDivElement | null = null;
  private imageFileInputEl: HTMLInputElement | null = null;
  private pendingImageInsertPos: number | undefined = undefined;
  private imageDragDepth = 0;
  private internalEditorDrag = false;
  private activeExternalDropKind: "annotation" | "text" | null = null;
  private imageToastTimerId: number | null = null;
  private view: EditorView | null = null;
  private contentResizeObserver: ResizeObserver | null = null;
  private paneResizeObserver: ResizeObserver | null = null;
  private measureRafId: number | null = null;
  private syncScrollRestoreRafId: number | null = null;
  private typewriterInitRafId: number | null = null;
  private splitRenderTimer: number | null = null;
  private scrollSyncRafId: number | null = null;
  private onScrollerScroll: (() => void) | null = null;
  private linkPasteMenu: LinkPasteMenuController | null = null;
  private blockHandles: NotionBlockHandlesController | null = null;
  private imageLightbox: ImageLightboxController | null = null;
  private findReplace: FindReplaceController | null = null;
  private unsubscribeI18n: (() => void) | null = null;
  private linkPreviewFetcher?: (url: string) => Promise<LinkPreviewMetadata>;
  private noteImageResolver?: (attachmentKey: string) => Promise<string | null>;
  private imageUploader?: ImageAttachmentUploader;
  private pdfAnnotationResolver?: (
    annotations: AnnotationPayload[],
  ) => Promise<AnnotationPayload[] | null>;
  private annotationSettings: FormatPdfAnnotationOptions = {
    preserveHighlightColor: true,
  };
  private readOnlyCompartment = new Compartment();
  private viewModeCompartment = new Compartment();
  private focusModeCompartment = new Compartment();
  private typewriterModeCompartment = new Compartment();
  private highlightColorCompartment = new Compartment();
  private placeholderCompartment = new Compartment();
  private viewMode: EditorViewMode = "live";
  private focusMode = false;
  private typewriterMode = false;
  private theme: EditorTheme = "light";
  private readOnly = false;
  private suppressChange = false;

  private changeListeners = new Set<(markdown: string) => void>();
  private activeHeadingListeners = new Set<
    (headingId: string | null) => void
  >();
  private deepLinkListeners = new Set<(uri: string) => void>();
  private externalLinkListeners = new Set<(url: string) => void>();
  private annotationDropListeners = new Set<
    (payload: AnnotationPayload, dropPoint: { x: number; y: number }) => void
  >();
  private sourceEditListeners = new Set<(active: boolean) => void>();
  private viewModeListeners = new Set<(mode: EditorViewMode) => void>();
  private writingModeListeners = new Set<
    (modes: { focusMode: boolean; typewriterMode: boolean }) => void
  >();
  private lightboxListeners = new Set<(open: boolean) => void>();
  private overlayListeners = new Set<(open: boolean) => void>();
  private templateSlashListeners = new Set<
    (event: TemplateSlashTriggerEvent) => void
  >();
  private formatStateListeners = new Set<(state: EditorFormatState) => void>();
  private lastFormatState: EditorFormatState = EMPTY_FORMAT_STATE;
  private cachedHeadings: HeadingNode[] = [];
  private cachedHeadingsDirty = true;
  private lastActiveHeadingId: string | null = null;
  private activeHeadingRafId: number | null = null;
  private lastExplicitSourceEdit = false;

  private buildSourceLinkEventHandlers(): Extension {
    return EditorView.domEventHandlers({
      click(event, view) {
        if (!(event.metaKey || event.ctrlKey) || event.button !== 0) {
          return false;
        }
        let pos: number | null = null;
        try {
          pos = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
        } catch {
          // Ignore layout lookup failures in jsdom
        }
        const effectivePos =
          pos !== null ? pos : view.state.selection.main.head;
        const clamped = Math.max(
          0,
          Math.min(view.state.doc.length, effectivePos),
        );
        const line = view.state.doc.lineAt(clamped);
        const col = clamped - line.from;
        const hit = findLinkAtSourceColumn(line.text, col);
        if (!hit) {
          return false;
        }
        const callbacks = view.state.facet(livePreviewCallbacksFacet);
        if (hit.kind === "zotero-pdf" || hit.kind === "zotero-deep") {
          event.preventDefault();
          callbacks.onDeepLinkClick(hit.href);
          return true;
        }
        if (hit.kind === "external") {
          event.preventDefault();
          callbacks.onExternalLinkClick(hit.href);
          return true;
        }
        return false;
      },
    });
  }

  private buildModeExtensions(mode: EditorViewMode): Extension[] {
    if (mode === "live") {
      return [
        typoraEditorTheme,
        activeEditBlockField,
        livePreviewField,
        jumpHighlightField,
        livePreviewEventHandlers,
      ];
    }
    return [
      sourceEditorTheme,
      jumpHighlightField,
      this.buildSourceLinkEventHandlers(),
    ];
  }

  private buildExtensions(): Extension[] {
    return [
      history(),
      drawSelection(),
      dropCursor(),
      bracketMatching(),
      findHighlightField,
      EditorView.lineWrapping,
      markdown({ base: markdownLanguage, addKeymap: false }),
      syntaxHighlighting(prismHighlightStyle),
      prismSelectionTheme,
      this.placeholderCompartment.of(
        placeholder(
          t("mdnote-placeholder", undefined, "Start writing with Markdown..."),
        ),
      ),
      keymap.of([
        {
          key: "Mod-f",
          run: () => {
            this.openFindReplace(false);
            return true;
          },
        },
        {
          key: "Mod-h",
          run: () => {
            this.openFindReplace(true);
            return true;
          },
        },
        {
          key: "Mod-Alt-f",
          run: () => {
            this.openFindReplace(true);
            return true;
          },
        },
        {
          key: "Mod-g",
          run: () => {
            if (this.findReplace?.isBarOpen()) {
              return this.findReplace.stepMatch(1);
            }
            return false;
          },
        },
        {
          key: "Mod-Shift-g",
          run: () => {
            if (this.findReplace?.isBarOpen()) {
              return this.findReplace.stepMatch(-1);
            }
            return false;
          },
        },
        {
          key: "F3",
          run: () => {
            if (this.findReplace?.isBarOpen()) {
              return this.findReplace.stepMatch(1);
            }
            return false;
          },
        },
        {
          key: "Shift-F3",
          run: () => {
            if (this.findReplace?.isBarOpen()) {
              return this.findReplace.stepMatch(-1);
            }
            return false;
          },
        },
        {
          key: "Mod-z",
          run: undo,
        },
        {
          key: "Mod-Shift-z",
          run: redo,
        },
        {
          key: "Ctrl-y",
          run: redo,
        },
        {
          key: "Mod-/",
          run: () => {
            this.cycleViewMode();
            return true;
          },
        },
        {
          key: "Escape",
          run: (view) => {
            if (this.findReplace?.isBarOpen()) {
              this.findReplace.close(true);
              return true;
            }
            if (view.state.field(activeEditBlockField, false) !== null) {
              const prevScrollTop = view.scrollDOM.scrollTop;
              view.dispatch({ effects: closeBlockEditEffect.of(undefined) });
              view.scrollDOM.scrollTop = prevScrollTop;
              return true;
            }
            return false;
          },
        },
        ...prismBlockKeymap,
        {
          key: "Alt-ArrowUp",
          run: () => this.blockHandles?.moveActiveBlock(-1) ?? false,
        },
        {
          key: "Alt-ArrowDown",
          run: () => this.blockHandles?.moveActiveBlock(1) ?? false,
        },
        {
          key: "Mod-Shift-d",
          run: () => this.blockHandles?.duplicateActiveBlock() ?? false,
        },
        {
          key: "Mod-Shift-b",
          run: () => this.blockHandles?.openMenuForActiveBlock() ?? false,
        },
        {
          key: "Mod-b",
          run: (view) => wrapOrToggleInline(view, "**"),
        },
        {
          key: "Mod-i",
          run: (view) => wrapOrToggleInline(view, "*"),
        },
        {
          key: "Mod-e",
          run: (view) => wrapOrToggleInline(view, "`"),
        },
        {
          key: "Mod-Shift-x",
          run: (view) => wrapOrToggleInline(view, "~~"),
        },
        {
          key: "Mod-Shift-m",
          run: (view) => wrapOrToggleInline(view, "$"),
        },
        {
          key: "Mod-k",
          run: (view) => {
            if (view.state.readOnly) {
              return false;
            }
            const { from, to } = view.state.selection.main;
            if (from === to) {
              return wrapOrToggleInline(view, "[", "](https://)");
            }
            const selected = view.state.doc.sliceString(from, to);
            if (/^https?:\/\/\S+$/i.test(selected.trim())) {
              const url = selected.trim();
              view.dispatch({
                changes: { from, to, insert: `[](${url})` },
                selection: { anchor: from + 1 },
              });
              return true;
            }
            const insertText = `[${selected}](https://)`;
            const urlStart = from + selected.length + 3;
            view.dispatch({
              changes: { from, to, insert: insertText },
              selection: { anchor: urlStart, head: urlStart + 8 },
            });
            return true;
          },
        },
        ...markdownKeymap,
        ...defaultKeymap,
        ...historyKeymap,
        indentWithTab,
      ]),
      EditorView.domEventHandlers({
        mousedown(event, view) {
          if (view.state.readOnly || event.button !== 0) {
            return false;
          }
          // Clicking empty canvas below the last block (blockquote, figure,
          // table, code block, list, heading, or paragraph) always lands on a
          // fresh empty blank line at EOF so users never edit the previous block.
          const target = event.target as HTMLElement | null;
          if (target !== view.contentDOM && target !== view.scrollDOM) {
            return false;
          }
          const lastChild = view.contentDOM.lastElementChild;
          if (!lastChild) {
            return false;
          }
          const lastRect = lastChild.getBoundingClientRect();
          if (event.clientY <= lastRect.bottom) {
            return false;
          }
          if (view.state.doc.length === 0) {
            return false;
          }
          event.preventDefault();
          return ensureTrailingBlankLineAndFocus(view);
        },
        paste: (event, view) => {
          if (view.state.readOnly) {
            return false;
          }
          // REQ-07 AC1: Clipboard image paste (screenshots & copied images)
          if (shouldHandlePasteAsImage(event.clipboardData)) {
            const files = extractImageFilesFromDataTransfer(
              event.clipboardData,
            );
            if (files.length > 0) {
              event.preventDefault();
              void this.handleImageFilesUpload(files);
              return true;
            }
          }
          const rawText = event.clipboardData?.getData("text/plain") ?? "";
          const url = extractPastedStandaloneUrl(rawText);
          if (!url) {
            return false;
          }
          const { from, to } = view.state.selection.main;
          if (!shouldTriggerLinkPasteMenu(view.state, from)) {
            return false;
          }

          // Pasting a URL over selected prose wraps it cleanly as `[selected](url)`
          if (from < to) {
            const selected = view.state.doc.sliceString(from, to);
            if (
              selected.trim().length > 0 &&
              !selected.includes("\n") &&
              !extractPastedStandaloneUrl(selected)
            ) {
              event.preventDefault();
              const linkMd = `[${selected}](${url})`;
              view.dispatch({
                changes: { from, to, insert: linkMd },
                selection: { anchor: from + linkMd.length },
                userEvent: "input.paste",
              });
              return true;
            }
          }

          // Standalone URL paste: insert URL immediately and show Notion-style "Paste as" menu
          event.preventDefault();
          view.dispatch({
            changes: { from, to, insert: url },
            selection: { anchor: from + url.length },
            userEvent: "input.paste",
          });
          this.linkPasteMenu?.open(view, url, from, from + url.length);
          return true;
        },
      }),
      this.readOnlyCompartment.of(EditorState.readOnly.of(this.readOnly)),
      livePreviewCallbacksFacet.of({
        onDeepLinkClick: (uri) => {
          for (const listener of this.deepLinkListeners) {
            listener(uri);
          }
        },
        onExternalLinkClick: (url) => {
          for (const listener of this.externalLinkListeners) {
            listener(url);
          }
        },
        onCopyCode: copyTextToClipboard,
        resolveNoteImage: (attachmentKey) =>
          this.noteImageResolver
            ? this.noteImageResolver(attachmentKey)
            : Promise.resolve(null),
        onImageClick: (info) => {
          this.imageLightbox?.open(info);
        },
      }),
      this.viewModeCompartment.of(this.buildModeExtensions(this.viewMode)),
      this.focusModeCompartment.of(
        this.focusMode ? createFocusModeExtension() : [],
      ),
      this.typewriterModeCompartment.of(
        this.typewriterMode ? createTypewriterModeExtension() : [],
      ),
      this.highlightColorCompartment.of(
        preserveHighlightColorFacet.of(
          this.annotationSettings.preserveHighlightColor !== false,
        ),
      ),
      EditorView.updateListener.of((update) => {
        const explicitEditing =
          this.viewMode === "live" && isExplicitSourceEditActive(update.state);
        if (explicitEditing !== this.lastExplicitSourceEdit) {
          this.lastExplicitSourceEdit = explicitEditing;
          for (const listener of this.sourceEditListeners) {
            listener(explicitEditing);
          }
        }
        if (
          (update.docChanged || update.selectionSet) &&
          this.formatStateListeners.size > 0
        ) {
          this.emitFormatState(update.state);
        }
        if (update.docChanged) {
          this.cachedHeadingsDirty = true;
        }
        if (
          (update.docChanged || update.selectionSet) &&
          this.activeHeadingListeners.size > 0
        ) {
          this.updateActiveHeadingFromCursor(update.state);
        }
        if (!update.docChanged) {
          return;
        }
        const fromTyping = update.transactions.some((tr) =>
          tr.isUserEvent("input.type"),
        );
        this.blockHandles?.notifyDocumentChanged(fromTyping);
        this.findReplace?.handleDocumentChanged();
        if (this.linkPasteMenu?.isOpen()) {
          this.linkPasteMenu.close();
        }
        if (this.viewMode === "split") {
          this.scheduleSplitPreviewRender();
        }
        if (this.suppressChange) {
          return;
        }
        const nextMarkdown = update.state.doc.toString();
        for (const listener of this.changeListeners) {
          listener(nextMarkdown);
        }
        if (
          fromTyping &&
          !this.readOnly &&
          this.templateSlashListeners.size > 0
        ) {
          this.checkTemplateSlashTrigger(update.view);
        }
      }),
    ];
  }

  private renderSplitPreviewNow(): void {
    if (this.splitRenderTimer !== null) {
      window.clearTimeout(this.splitRenderTimer);
      this.splitRenderTimer = null;
    }
    if (
      this.viewMode !== "split" ||
      !this.previewPaneEl ||
      !this.previewBodyEl ||
      !this.view
    ) {
      return;
    }
    const markdownText = this.view.state.doc.toString();
    renderSplitPreview(this.previewPaneEl, this.previewBodyEl, markdownText, {
      readOnly: this.readOnly,
      onToggleTask: (lineIndex) => {
        if (!this.view || this.readOnly) {
          return;
        }
        const toggled = toggleTaskListAtLine(
          this.view.state.doc.toString(),
          lineIndex,
        );
        if (!toggled.changed) {
          return;
        }
        this.view.dispatch({
          changes: {
            from: toggled.from,
            to: toggled.to,
            insert: toggled.replacement,
          },
        });
      },
      onCopyCode: copyTextToClipboard,
      onDeepLinkClick: (uri) => {
        for (const listener of this.deepLinkListeners) {
          listener(uri);
        }
      },
      onExternalLinkClick: (url) => {
        for (const listener of this.externalLinkListeners) {
          listener(url);
        }
      },
      resolveNoteImage: (attachmentKey) =>
        this.noteImageResolver
          ? this.noteImageResolver(attachmentKey)
          : Promise.resolve(null),
      onImageClick: (info) => {
        this.imageLightbox?.open(info);
      },
      preserveHighlightColor:
        this.annotationSettings.preserveHighlightColor !== false,
    });
  }

  private scheduleSplitPreviewRender(): void {
    if (this.splitRenderTimer !== null) {
      window.clearTimeout(this.splitRenderTimer);
    }
    this.splitRenderTimer = window.setTimeout(() => {
      this.splitRenderTimer = null;
      this.renderSplitPreviewNow();
    }, 60);
  }

  private syncSplitPreviewScroll(): void {
    if (this.viewMode !== "split" || !this.view || !this.previewPaneEl) {
      return;
    }
    const scroller = this.view.scrollDOM;
    const maxSrc = scroller.scrollHeight - scroller.clientHeight;
    const ratio = maxSrc > 0 ? scroller.scrollTop / maxSrc : 0;
    const maxPreview = Math.max(
      0,
      this.previewPaneEl.scrollHeight - this.previewPaneEl.clientHeight,
    );
    this.previewPaneEl.scrollTop = ratio * maxPreview;
  }

  async mount(
    container: HTMLElement,
    options: EditorMountOptions,
  ): Promise<void> {
    this.destroy();

    this.container = container;
    this.viewMode = options.mode;
    this.theme = options.theme;

    const shell = document.createElement("div");
    shell.className = "prism-live-editor prism-editor-shell";
    shell.dataset.mode = options.mode;

    const editorPane = document.createElement("div");
    editorPane.className = "prism-editor-pane";

    const divider = document.createElement("div");
    divider.className = "prism-split-divider";
    divider.setAttribute("aria-hidden", "true");

    const previewPane = document.createElement("div");
    previewPane.className = "prism-split-preview";
    previewPane.setAttribute("aria-label", "Markdown Preview");

    const previewBody = document.createElement("div");
    previewBody.className = "prism-preview-body";
    previewPane.appendChild(previewBody);

    shell.append(editorPane, divider, previewPane);
    container.replaceChildren(shell);

    this.shellEl = shell;
    this.editorPaneEl = editorPane;
    this.previewPaneEl = previewPane;
    this.previewBodyEl = previewBody;

    const state = EditorState.create({
      doc: "",
      extensions: this.buildExtensions(),
    });

    this.view = new EditorView({
      state,
      parent: editorPane,
    });

    this.linkPasteMenu = new LinkPasteMenuController(document, window, {
      requestLinkPreview: this.linkPreviewFetcher,
      onOpenChange: () => this.emitOverlayChange(),
    });

    this.imageLightbox = new ImageLightboxController(document, window, {
      onOpenChange: (open) => {
        for (const listener of this.lightboxListeners) {
          listener(open);
        }
      },
    });

    this.findReplace = new FindReplaceController(shell, {
      getView: () => this.view,
      isLiveMode: () => this.viewMode === "live",
      isReadOnly: () => this.readOnly,
      onOpenChange: () => this.emitOverlayChange(),
      onToast: (msg, tone) => this.showToast(msg, tone),
    });

    this.unsubscribeI18n = onI18nChange(() => {
      if (this.view) {
        this.view.dispatch({
          effects: this.placeholderCompartment.reconfigure(
            placeholder(
              t(
                "mdnote-placeholder",
                undefined,
                "Start writing with Markdown...",
              ),
            ),
          ),
        });
      }
    });

    // REQ-07 AC1: Drag-and-drop image overlay & hidden file picker
    const dropZone = document.createElement("div");
    dropZone.className = "prism-image-dropzone";
    dropZone.hidden = true;
    const dropCard = document.createElement("div");
    dropCard.className = "prism-image-dropzone-card";
    const svgNs = "http://www.w3.org/2000/svg";
    const dropIcon = document.createElementNS(svgNs, "svg");
    dropIcon.setAttribute("class", "prism-image-dropzone-icon");
    dropIcon.setAttribute("viewBox", "0 0 24 24");
    dropIcon.setAttribute("width", "26");
    dropIcon.setAttribute("height", "26");
    dropIcon.setAttribute("aria-hidden", "true");
    const frameRect = document.createElementNS(svgNs, "rect");
    frameRect.setAttribute("x", "3");
    frameRect.setAttribute("y", "4");
    frameRect.setAttribute("width", "18");
    frameRect.setAttribute("height", "16");
    frameRect.setAttribute("rx", "2.5");
    frameRect.setAttribute("fill", "none");
    frameRect.setAttribute("stroke", "currentColor");
    frameRect.setAttribute("stroke-width", "1.6");
    const sun = document.createElementNS(svgNs, "circle");
    sun.setAttribute("cx", "8.5");
    sun.setAttribute("cy", "9.5");
    sun.setAttribute("r", "1.5");
    sun.setAttribute("fill", "currentColor");
    const mountain = document.createElementNS(svgNs, "path");
    mountain.setAttribute("d", "M4.5 17.5 10 12l4 4 2.5-2.5 3 4");
    mountain.setAttribute("fill", "none");
    mountain.setAttribute("stroke", "currentColor");
    mountain.setAttribute("stroke-width", "1.6");
    mountain.setAttribute("stroke-linecap", "round");
    mountain.setAttribute("stroke-linejoin", "round");
    dropIcon.append(frameRect, sun, mountain);
    const dropTitle = document.createElement("div");
    dropTitle.className = "prism-image-dropzone-title";
    dropTitle.textContent = "Drop image to embed in note";
    const dropSub = document.createElement("div");
    dropSub.className = "prism-image-dropzone-sub";
    dropSub.textContent = "PNG, JPG, WebP, or GIF · Syncs safely with Zotero";
    dropCard.append(dropIcon, dropTitle, dropSub);
    dropZone.appendChild(dropCard);
    editorPane.appendChild(dropZone);
    this.dropZoneEl = dropZone;

    // REQ-20 AC4: Crisp drop-cursor indicator for PDF annotations & dragged text
    const dropCursorEl = document.createElement("div");
    dropCursorEl.className = "prism-annotation-drop-cursor";
    dropCursorEl.setAttribute("aria-hidden", "true");
    dropCursorEl.hidden = true;
    const dropDot = document.createElement("span");
    dropDot.className = "prism-annotation-drop-dot";
    const dropBeam = document.createElement("span");
    dropBeam.className = "prism-annotation-drop-beam";
    const dropBadge = document.createElement("span");
    dropBadge.className = "prism-annotation-drop-badge";
    dropBadge.textContent = "Drop PDF annotation";
    dropCursorEl.append(dropDot, dropBeam, dropBadge);
    editorPane.appendChild(dropCursorEl);
    this.annotationDropCursorEl = dropCursorEl;
    this.annotationDropBadgeEl = dropBadge;

    const imageToast = document.createElement("div");
    imageToast.className = "prism-image-toast";
    imageToast.setAttribute("role", "status");
    imageToast.setAttribute("aria-live", "polite");
    imageToast.hidden = true;
    shell.appendChild(imageToast);
    this.imageToastEl = imageToast;

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "image/png,image/jpeg,image/webp,image/gif";
    fileInput.multiple = true;
    fileInput.hidden = true;
    fileInput.addEventListener("change", () => {
      const selected = fileInput.files ? Array.from(fileInput.files) : [];
      const insertPos = this.pendingImageInsertPos;
      this.pendingImageInsertPos = undefined;
      fileInput.value = "";
      if (selected.length > 0) {
        void this.handleImageFilesUpload(selected, insertPos);
      }
    });
    editorPane.appendChild(fileInput);
    this.imageFileInputEl = fileInput;

    this.view.contentDOM.addEventListener(
      "dragstart",
      this.handleInternalDragStart,
    );
    window.addEventListener("dragend", this.handleGlobalDragEnd);
    window.addEventListener("blur", this.handleGlobalDragEnd);
    window.addEventListener("keydown", this.handleModKeyChange);
    window.addEventListener("keyup", this.handleModKeyChange);
    editorPane.addEventListener("dragenter", this.handlePaneDragEnter, true);
    editorPane.addEventListener("dragover", this.handlePaneDragOver, true);
    editorPane.addEventListener("dragleave", this.handlePaneDragLeave, true);
    editorPane.addEventListener("drop", this.handlePaneDrop, true);

    this.blockHandles = new NotionBlockHandlesController(
      editorPane,
      this.view,
      {
        onCopyText: copyTextToClipboard,
        onPickImageFile: (afterBlock) => {
          if (this.readOnly || !this.imageFileInputEl || !this.view) {
            return;
          }
          this.pendingImageInsertPos = afterBlock
            ? afterBlock.to
            : this.view.state.doc.length;
          this.imageFileInputEl.click();
        },
        onOverlayChange: () => this.emitOverlayChange(),
      },
    );
    this.blockHandles.setEnabled(this.viewMode === "live" && !this.readOnly);

    // Proportional split-preview sync (REQ-03) + live active-heading scroll-spy
    const handleScroll = (): void => {
      if (this.viewMode === "split" && this.scrollSyncRafId === null) {
        this.scrollSyncRafId = window.requestAnimationFrame(() => {
          this.scrollSyncRafId = null;
          this.syncSplitPreviewScroll();
        });
      }
      if (
        this.activeHeadingListeners.size > 0 &&
        this.activeHeadingRafId === null
      ) {
        this.activeHeadingRafId = window.requestAnimationFrame(() => {
          this.activeHeadingRafId = null;
          this.updateActiveHeadingFromScroll();
        });
      }
    };
    this.onScrollerScroll = handleScroll;
    this.view.scrollDOM.addEventListener("scroll", handleScroll, {
      passive: true,
    });

    // Keep CodeMirror's heightMap in sync when images, SVG diagrams, or
    // KaTeX fonts change rendered heights inside .cm-content asynchronously.
    if (typeof ResizeObserver === "function") {
      let lastWidth = 0;
      let lastHeight = 0;
      this.contentResizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry || !this.view) {
          return;
        }
        const { width, height } = entry.contentRect;
        if (
          Math.abs(width - lastWidth) < 1 &&
          Math.abs(height - lastHeight) < 1
        ) {
          return;
        }
        lastWidth = width;
        lastHeight = height;
        if (this.measureRafId !== null) {
          window.cancelAnimationFrame(this.measureRafId);
        }
        this.measureRafId = window.requestAnimationFrame(() => {
          this.measureRafId = null;
          this.view?.requestMeasure();
        });
      });
      this.contentResizeObserver.observe(this.view.contentDOM);
      this.paneResizeObserver = new ResizeObserver(() => {
        this.syncTypewriterPadding();
      });
      this.paneResizeObserver.observe(editorPane);
    }

    this.shellEl.classList.toggle("is-focus-mode", this.focusMode);
    this.shellEl.classList.toggle("is-typewriter-mode", this.typewriterMode);
    this.syncTypewriterPadding();

    void document.fonts?.ready?.then(() => {
      this.view?.requestMeasure();
    });

    this.setTheme(options.theme);
    if (this.viewMode === "split") {
      this.renderSplitPreviewNow();
    }
  }

  destroy(): void {
    if (this.measureRafId !== null) {
      window.cancelAnimationFrame(this.measureRafId);
      this.measureRafId = null;
    }
    if (this.syncScrollRestoreRafId !== null) {
      window.cancelAnimationFrame(this.syncScrollRestoreRafId);
      this.syncScrollRestoreRafId = null;
    }
    if (this.typewriterInitRafId !== null) {
      window.cancelAnimationFrame(this.typewriterInitRafId);
      this.typewriterInitRafId = null;
    }
    if (this.splitRenderTimer !== null) {
      window.clearTimeout(this.splitRenderTimer);
      this.splitRenderTimer = null;
    }
    if (this.scrollSyncRafId !== null) {
      window.cancelAnimationFrame(this.scrollSyncRafId);
      this.scrollSyncRafId = null;
    }
    if (this.activeHeadingRafId !== null) {
      window.cancelAnimationFrame(this.activeHeadingRafId);
      this.activeHeadingRafId = null;
    }
    if (this.imageToastTimerId !== null) {
      window.clearTimeout(this.imageToastTimerId);
      this.imageToastTimerId = null;
    }
    window.removeEventListener("dragend", this.handleGlobalDragEnd);
    window.removeEventListener("blur", this.handleGlobalDragEnd);
    window.removeEventListener("keydown", this.handleModKeyChange);
    window.removeEventListener("keyup", this.handleModKeyChange);
    if (this.view) {
      this.view.contentDOM.removeEventListener(
        "dragstart",
        this.handleInternalDragStart,
      );
    }
    if (this.editorPaneEl) {
      this.editorPaneEl.removeEventListener(
        "dragenter",
        this.handlePaneDragEnter,
        true,
      );
      this.editorPaneEl.removeEventListener(
        "dragover",
        this.handlePaneDragOver,
        true,
      );
      this.editorPaneEl.removeEventListener(
        "dragleave",
        this.handlePaneDragLeave,
        true,
      );
      this.editorPaneEl.removeEventListener("drop", this.handlePaneDrop, true);
    }
    if (this.view && this.onScrollerScroll) {
      this.view.scrollDOM.removeEventListener("scroll", this.onScrollerScroll);
      this.onScrollerScroll = null;
    }
    this.contentResizeObserver?.disconnect();
    this.contentResizeObserver = null;
    this.paneResizeObserver?.disconnect();
    this.paneResizeObserver = null;
    this.linkPasteMenu?.destroy();
    this.linkPasteMenu = null;
    this.blockHandles?.destroy();
    this.blockHandles = null;
    this.imageLightbox?.destroy();
    this.imageLightbox = null;
    this.findReplace?.destroy();
    this.findReplace = null;
    this.unsubscribeI18n?.();
    this.unsubscribeI18n = null;
    this.dropZoneEl = null;
    this.annotationDropCursorEl = null;
    this.annotationDropBadgeEl = null;
    this.imageToastEl = null;
    this.imageFileInputEl = null;
    this.imageDragDepth = 0;
    this.internalEditorDrag = false;
    this.activeExternalDropKind = null;
    if (this.view) {
      cancelSmoothScroll(this.view);
      cancelTypewriterScroll(this.view);
    }
    this.view?.destroy();
    this.view = null;
    this.shellEl?.remove();
    this.shellEl = null;
    this.editorPaneEl = null;
    this.previewPaneEl = null;
    this.previewBodyEl = null;
    this.container = null;
    this.changeListeners.clear();
    this.activeHeadingListeners.clear();
    this.deepLinkListeners.clear();
    this.externalLinkListeners.clear();
    this.annotationDropListeners.clear();
    this.sourceEditListeners.clear();
    this.viewModeListeners.clear();
    this.writingModeListeners.clear();
    this.lightboxListeners.clear();
    this.overlayListeners.clear();
    this.lastExplicitSourceEdit = false;
    this.cachedHeadings = [];
    this.cachedHeadingsDirty = true;
    this.lastActiveHeadingId = null;
  }

  getViewMode(): EditorViewMode {
    return this.viewMode;
  }

  cycleViewMode(): EditorViewMode {
    const order: EditorViewMode[] = ["live", "split", "source"];
    const next = order[(order.indexOf(this.viewMode) + 1) % order.length];
    this.setViewMode(next);
    return next;
  }

  onViewModeChange(cb: (mode: EditorViewMode) => void): () => void {
    this.viewModeListeners.add(cb);
    return () => {
      this.viewModeListeners.delete(cb);
    };
  }

  private syncTypewriterPadding(): void {
    if (!this.shellEl) {
      return;
    }
    const height =
      this.editorPaneEl?.clientHeight ?? this.view?.scrollDOM.clientHeight ?? 0;
    if (height > 0) {
      const padPx = Math.max(96, Math.round(height * 0.44));
      this.shellEl.style.setProperty("--prism-typewriter-pad", `${padPx}px`);
    }
  }

  private emitWritingModes(): void {
    const state = {
      focusMode: this.focusMode,
      typewriterMode: this.typewriterMode,
    };
    for (const listener of this.writingModeListeners) {
      listener(state);
    }
  }

  isFocusMode(): boolean {
    return this.focusMode;
  }

  isTypewriterMode(): boolean {
    return this.typewriterMode;
  }

  setFocusMode(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.focusMode === next) {
      return;
    }
    this.focusMode = next;
    this.shellEl?.classList.toggle("is-focus-mode", next);
    if (this.view) {
      this.view.dispatch({
        effects: this.focusModeCompartment.reconfigure(
          next ? createFocusModeExtension() : [],
        ),
      });
    }
    this.emitWritingModes();
  }

  toggleFocusMode(): boolean {
    this.setFocusMode(!this.focusMode);
    return this.focusMode;
  }

  setTypewriterMode(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.typewriterMode === next) {
      return;
    }
    this.typewriterMode = next;
    this.shellEl?.classList.toggle("is-typewriter-mode", next);
    this.syncTypewriterPadding();
    if (this.typewriterInitRafId !== null) {
      window.cancelAnimationFrame(this.typewriterInitRafId);
      this.typewriterInitRafId = null;
    }
    if (this.view) {
      if (!next) {
        cancelTypewriterScroll(this.view);
      }
      this.view.dispatch({
        effects: this.typewriterModeCompartment.reconfigure(
          next ? createTypewriterModeExtension() : [],
        ),
      });
      this.view.requestMeasure();
      if (next) {
        this.typewriterInitRafId = window.requestAnimationFrame(() => {
          this.typewriterInitRafId = null;
          if (this.view && this.typewriterMode) {
            centerActiveLineInViewport(this.view);
          }
        });
      }
    }
    this.emitWritingModes();
  }

  toggleTypewriterMode(): boolean {
    this.setTypewriterMode(!this.typewriterMode);
    return this.typewriterMode;
  }

  onWritingModeChange(
    cb: (modes: { focusMode: boolean; typewriterMode: boolean }) => void,
  ): () => void {
    this.writingModeListeners.add(cb);
    return () => {
      this.writingModeListeners.delete(cb);
    };
  }

  /**
   * Requests CodeMirror re-measurement after live typography preference changes
   * (font family, base font size, line height, content max-width).
   */
  requestLayoutMeasure(): void {
    this.syncTypewriterPadding();
    this.view?.requestMeasure();
  }

  onLightboxChange(cb: (open: boolean) => void): () => void {
    this.lightboxListeners.add(cb);
    return () => {
      this.lightboxListeners.delete(cb);
    };
  }

  hasOpenOverlay(): boolean {
    return Boolean(
      this.linkPasteMenu?.isOpen() ||
      this.blockHandles?.hasOpenOverlay() ||
      this.findReplace?.isBarOpen(),
    );
  }

  openFindReplace(withReplace = false): void {
    this.findReplace?.open(withReplace);
  }

  closeFindReplace(focusEditor = false): void {
    this.findReplace?.close(focusEditor);
  }

  isFindReplaceOpen(): boolean {
    return Boolean(this.findReplace?.isBarOpen());
  }

  getFindReplaceController(): FindReplaceController | null {
    return this.findReplace;
  }

  onOverlayOpenChange(cb: (open: boolean) => void): () => void {
    this.overlayListeners.add(cb);
    return () => {
      this.overlayListeners.delete(cb);
    };
  }

  private emitOverlayChange(): void {
    const open = this.hasOpenOverlay();
    for (const listener of this.overlayListeners) {
      listener(open);
    }
  }

  finishSourceEdit(): void {
    if (!this.view) {
      return;
    }
    if (this.view.state.field(activeEditBlockField, false) !== null) {
      const prevScrollTop = this.view.scrollDOM.scrollTop;
      this.view.dispatch({ effects: closeBlockEditEffect.of(undefined) });
      this.view.scrollDOM.scrollTop = prevScrollTop;
    }
    this.view.focus();
  }

  onSourceEditChange(cb: (active: boolean) => void): () => void {
    this.sourceEditListeners.add(cb);
    return () => {
      this.sourceEditListeners.delete(cb);
    };
  }

  focus(): void {
    this.view?.focus();
  }

  getMarkdown(): string {
    return this.view ? this.view.state.doc.toString() : "";
  }

  /**
   * Loads a new note with an isolated undo/redo history so Cmd/Ctrl+Z
   * never undoes into a previously viewed note.
   */
  resetDocument(markdownText: string): void {
    if (!this.view) {
      return;
    }
    if (this.syncScrollRestoreRafId !== null) {
      window.cancelAnimationFrame(this.syncScrollRestoreRafId);
      this.syncScrollRestoreRafId = null;
    }
    if (this.typewriterInitRafId !== null) {
      window.cancelAnimationFrame(this.typewriterInitRafId);
      this.typewriterInitRafId = null;
    }
    this.linkPasteMenu?.close();
    this.imageLightbox?.close();
    this.findReplace?.close(false);
    this.blockHandles?.notifyDocumentChanged(false);
    const freshState = EditorState.create({
      doc: markdownText,
      extensions: this.buildExtensions(),
    });
    this.view.setState(freshState);
    this.cachedHeadingsDirty = true;
    this.lastActiveHeadingId = null;
    this.view.scrollDOM.scrollTop = 0;
    if (this.previewPaneEl) {
      this.previewPaneEl.scrollTop = 0;
    }
    if (this.viewMode === "split") {
      this.renderSplitPreviewNow();
    }
    if (this.lastExplicitSourceEdit) {
      this.lastExplicitSourceEdit = false;
      for (const listener of this.sourceEditListeners) {
        listener(false);
      }
    }
    if (this.formatStateListeners.size > 0) {
      this.emitFormatState(freshState, true);
    }
  }

  setMarkdown(
    markdownText: string,
    preserveScroll = false,
    options?: { addToHistory?: boolean },
  ): void {
    if (!this.view) {
      return;
    }
    const prevText = this.view.state.doc.toString();
    const change = computeMinimalTextChange(prevText, markdownText);
    if (!change) {
      return;
    }

    if (this.syncScrollRestoreRafId !== null) {
      window.cancelAnimationFrame(this.syncScrollRestoreRafId);
      this.syncScrollRestoreRafId = null;
    }
    if (this.typewriterInitRafId !== null) {
      window.cancelAnimationFrame(this.typewriterInitRafId);
      this.typewriterInitRafId = null;
    }

    const prevScroll = preserveScroll ? this.view.scrollDOM.scrollTop : 0;
    const prevPreviewScroll =
      preserveScroll && this.previewPaneEl ? this.previewPaneEl.scrollTop : 0;
    const wasFocused = this.view.hasFocus;

    const annotations = [Transaction.remote.of(true)];
    if (options?.addToHistory === false) {
      annotations.push(Transaction.addToHistory.of(false));
    }

    this.suppressChange = true;
    try {
      this.view.dispatch({
        changes: change,
        annotations,
        scrollIntoView: false,
      });
    } finally {
      this.suppressChange = false;
      this.cachedHeadingsDirty = true;
    }

    if (preserveScroll) {
      this.view.scrollDOM.scrollTop = prevScroll;
      this.syncScrollRestoreRafId = window.requestAnimationFrame(() => {
        this.syncScrollRestoreRafId = null;
        if (!this.view) {
          return;
        }
        if (!wasFocused || !this.view.hasFocus) {
          this.view.scrollDOM.scrollTop = prevScroll;
        }
        if (this.viewMode === "split" && this.previewPaneEl && !wasFocused) {
          this.previewPaneEl.scrollTop = prevPreviewScroll;
        }
      });
    }
    if (this.viewMode === "split") {
      this.renderSplitPreviewNow();
      if (preserveScroll && this.previewPaneEl) {
        this.previewPaneEl.scrollTop = prevPreviewScroll;
      } else {
        this.syncSplitPreviewScroll();
      }
    }
  }

  setReadOnly(readOnly: boolean): void {
    this.readOnly = readOnly;
    if (readOnly) {
      this.linkPasteMenu?.close();
    }
    this.findReplace?.setReadOnly();
    this.blockHandles?.setEnabled(this.viewMode === "live" && !readOnly);
    if (this.view) {
      this.view.dispatch({
        effects: this.readOnlyCompartment.reconfigure(
          EditorState.readOnly.of(readOnly),
        ),
      });
    }
    if (this.viewMode === "split") {
      this.renderSplitPreviewNow();
    }
  }

  insertAtCursor(
    markdownSnippet: string,
    cursorOffset?: number,
    options?: {
      ensureBlockBoundary?: boolean;
      preserveExistingContent?: boolean;
    },
  ): void {
    if (!this.view || this.readOnly) {
      return;
    }
    const doc = this.view.state.doc;
    const sel = this.view.state.selection.main;
    // When inserting a template snippet (REQ-11 AC3), never overwrite selected
    // prose — collapse non-empty selections to their end so existing content stays intact.
    const from =
      options?.preserveExistingContent && sel.from !== sel.to
        ? sel.to
        : sel.from;
    const to = sel.to;
    let prefix = "";
    let suffix = "";
    if (options?.ensureBlockBoundary) {
      if (from > 0) {
        const prevChar = doc.sliceString(from - 1, from);
        if (prevChar !== "\n") {
          prefix = "\n\n";
        } else if (from > 1 && doc.sliceString(from - 2, from - 1) !== "\n") {
          prefix = "\n";
        }
      }
      if (
        to < doc.length &&
        doc.sliceString(to, to + 1) !== "\n" &&
        !markdownSnippet.endsWith("\n")
      ) {
        suffix = "\n";
      }
    }
    const clampedOffset =
      typeof cursorOffset === "number" && Number.isFinite(cursorOffset)
        ? Math.max(
            0,
            Math.min(Math.floor(cursorOffset), markdownSnippet.length),
          )
        : markdownSnippet.length;
    const insertText = `${prefix}${markdownSnippet}${suffix}`;
    const canMeasureRanges =
      typeof Range !== "undefined" &&
      typeof Range.prototype.getClientRects === "function";
    this.view.dispatch({
      changes: { from, to, insert: insertText },
      selection: { anchor: from + prefix.length + clampedOffset },
      userEvent: "input.paste",
      scrollIntoView: canMeasureRanges,
    });
    this.view.focus();
  }

  deleteRange(from: number, to: number): void {
    if (!this.view || this.readOnly) {
      return;
    }
    const docLen = this.view.state.doc.length;
    const clampedFrom = Math.max(0, Math.min(from, docLen));
    const clampedTo = Math.max(clampedFrom, Math.min(to, docLen));
    if (clampedFrom === clampedTo) {
      return;
    }
    this.view.dispatch({
      changes: { from: clampedFrom, to: clampedTo, insert: "" },
      selection: { anchor: clampedFrom },
      userEvent: "delete.templateSlash",
    });
  }

  private checkTemplateSlashTrigger(view: EditorView): void {
    const sel = view.state.selection.main;
    if (!sel.empty) {
      return;
    }
    const head = sel.head;
    const line = view.state.doc.lineAt(head);
    const trigger = detectTemplateSlashTrigger(line.text, head - line.from);
    if (!trigger) {
      return;
    }

    // Do not open the template quick picker inside fenced/indented/inline code
    const tree =
      ensureSyntaxTree(
        view.state,
        Math.min(view.state.doc.length, head + 1),
        30,
      ) ?? syntaxTree(view.state);
    let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(
      head,
      -1,
    );
    while (node) {
      if (
        node.name === "FencedCode" ||
        node.name === "CodeBlock" ||
        node.name === "InlineCode" ||
        node.name === "CodeText"
      ) {
        return;
      }
      node = node.parent;
    }

    const from = line.from + trigger.fromOffsetInLine;
    const to = line.from + trigger.toOffsetInLine;
    const canMeasureRanges =
      typeof Range !== "undefined" &&
      typeof Range.prototype.getClientRects === "function";
    let anchorRect: TemplateSlashTriggerEvent["anchorRect"];
    try {
      const coords = canMeasureRanges
        ? (view.coordsAtPos(to) ?? view.coordsAtPos(from))
        : null;
      if (coords) {
        anchorRect = {
          left: coords.left,
          right: coords.right,
          top: coords.top,
          bottom: coords.bottom,
        };
      } else {
        const rect = view.dom.getBoundingClientRect();
        anchorRect = {
          left: rect.left + 20,
          right: rect.left + 20,
          top: rect.top + 28,
          bottom: rect.top + 48,
        };
      }
    } catch {
      const rect = view.dom.getBoundingClientRect();
      anchorRect = {
        left: rect.left + 20,
        right: rect.left + 20,
        top: rect.top + 28,
        bottom: rect.top + 48,
      };
    }

    const payload: TemplateSlashTriggerEvent = {
      from,
      to,
      query: trigger.query,
      anchorRect,
    };
    for (const listener of this.templateSlashListeners) {
      listener(payload);
    }
  }

  setViewMode(mode: EditorViewMode): void {
    if (this.viewMode === mode) {
      return;
    }
    this.linkPasteMenu?.close();
    const view = this.view;
    let anchorPos = 0;
    let prevRatio = 0;
    if (view) {
      const scroller = view.scrollDOM;
      const maxSrc = scroller.scrollHeight - scroller.clientHeight;
      prevRatio = maxSrc > 0 ? scroller.scrollTop / maxSrc : 0;
      try {
        anchorPos = view.lineBlockAtHeight(scroller.scrollTop).from;
      } catch {
        anchorPos = view.state.selection.main.head;
      }
    }

    this.viewMode = mode;
    if (this.shellEl) {
      this.shellEl.dataset.mode = mode;
    }
    this.blockHandles?.setEnabled(mode === "live" && !this.readOnly);

    if (this.lastExplicitSourceEdit && mode !== "live") {
      this.lastExplicitSourceEdit = false;
      for (const listener of this.sourceEditListeners) {
        listener(false);
      }
    }

    if (view) {
      // Reconfigure compartment on the SAME EditorState so undo/redo history stays intact
      view.dispatch({
        effects: this.viewModeCompartment.reconfigure(
          this.buildModeExtensions(mode),
        ),
      });
    }

    if (mode === "split") {
      this.renderSplitPreviewNow();
    }

    if (view) {
      window.requestAnimationFrame(() => {
        if (!this.view) {
          return;
        }
        const scroller = this.view.scrollDOM;
        const clampedPos = Math.max(
          0,
          Math.min(anchorPos, this.view.state.doc.length),
        );
        const maxSrc = Math.max(
          0,
          scroller.scrollHeight - scroller.clientHeight,
        );
        try {
          const targetBlock = this.view.lineBlockAt(clampedPos);
          scroller.scrollTop = Math.max(0, Math.min(targetBlock.top, maxSrc));
        } catch {
          scroller.scrollTop = prevRatio * maxSrc;
        }
        if (this.viewMode === "split") {
          if (maxSrc > 0) {
            this.syncSplitPreviewScroll();
          } else if (this.previewPaneEl) {
            const maxPrev = Math.max(
              0,
              this.previewPaneEl.scrollHeight - this.previewPaneEl.clientHeight,
            );
            this.previewPaneEl.scrollTop = prevRatio * maxPrev;
          }
        }
      });
    }

    for (const listener of this.viewModeListeners) {
      listener(mode);
    }
  }

  setTheme(theme: EditorTheme): void {
    this.theme = theme;
    document.documentElement.dataset.theme = theme;
  }

  getHeadings(): HeadingNode[] {
    if (this.cachedHeadingsDirty) {
      this.cachedHeadings = extractHeadings(this.getMarkdown());
      this.cachedHeadingsDirty = false;
    }
    return this.cachedHeadings;
  }

  private resolveActiveHeadingForLine(zeroBasedLine: number): string | null {
    const headings = this.getHeadings();
    if (headings.length === 0) {
      return null;
    }
    let matched: HeadingNode = headings[0];
    for (const heading of headings) {
      if (heading.line <= zeroBasedLine) {
        matched = heading;
      } else {
        break;
      }
    }
    return matched.id;
  }

  private emitActiveHeading(nextId: string | null, force = false): void {
    if (!force && nextId === this.lastActiveHeadingId) {
      return;
    }
    this.lastActiveHeadingId = nextId;
    for (const listener of this.activeHeadingListeners) {
      listener(nextId);
    }
  }

  private updateActiveHeadingFromCursor(state: EditorState): void {
    try {
      const head = state.selection.main.head;
      const lineIdx = state.doc.lineAt(head).number - 1;
      this.emitActiveHeading(this.resolveActiveHeadingForLine(lineIdx));
    } catch {
      // Ignore transient state errors during teardown
    }
  }

  private updateActiveHeadingFromScroll(): void {
    if (!this.view || isSmoothScrolling(this.view)) {
      return;
    }
    const headings = this.getHeadings();
    if (headings.length === 0) {
      this.emitActiveHeading(null);
      return;
    }
    try {
      const scroller = this.view.scrollDOM;
      const scrollTop = scroller.scrollTop;
      const maxScroll = scroller.scrollHeight - scroller.clientHeight;
      if (scrollTop <= 4) {
        this.emitActiveHeading(headings[0].id);
        return;
      }
      if (maxScroll > 16 && scrollTop >= maxScroll - 6) {
        this.emitActiveHeading(headings[headings.length - 1].id);
        return;
      }
      const block = this.view.lineBlockAtHeight(scrollTop + 48);
      const topLine = this.view.state.doc.lineAt(block.from).number - 1;
      this.emitActiveHeading(this.resolveActiveHeadingForLine(topLine));
    } catch {
      // jsdom does not compute layout heights for lineBlockAtHeight
    }
  }

  scrollToHeading(headingId: string): void {
    if (!this.view) {
      return;
    }
    const heading = this.getHeadings().find((h) => h.id === headingId);
    if (!heading) {
      return;
    }
    this.emitActiveHeading(heading.id);
    const lineNum = Math.min(heading.line + 1, this.view.state.doc.lines);
    const line = this.view.state.doc.line(lineNum);
    // In Live Render Mode the ATX `# ` prefix is visually hidden; land the
    // caret at the start of the visible heading text so typing never breaks `#`.
    let targetPos = line.from;
    if (this.viewMode === "live") {
      const atxPrefix = /^(#{1,6}[ \t]+)/.exec(line.text);
      if (atxPrefix && atxPrefix[1].length < line.text.length) {
        targetPos = line.from + atxPrefix[1].length;
      }
    }
    smoothScrollToPos(this.view, targetPos, {
      topOffset: 28,
      highlight: true,
      select: true,
      focus: true,
    });
    if (this.viewMode === "split" && this.previewBodyEl) {
      const escaped =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(heading.id)
          : heading.id.replace(/["\\]/g, "\\$&");
      const targetEl = this.previewBodyEl.querySelector<HTMLElement>(
        `[id="${escaped}"]`,
      );
      targetEl?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }
  }

  onChange(cb: (markdown: string) => void): () => void {
    this.changeListeners.add(cb);
    return () => {
      this.changeListeners.delete(cb);
    };
  }

  onActiveHeadingChange(cb: (headingId: string | null) => void): () => void {
    this.activeHeadingListeners.add(cb);
    return () => {
      this.activeHeadingListeners.delete(cb);
    };
  }

  onDeepLinkClick(cb: (uri: string) => void): () => void {
    this.deepLinkListeners.add(cb);
    return () => {
      this.deepLinkListeners.delete(cb);
    };
  }

  onExternalLinkClick(cb: (url: string) => void): () => void {
    this.externalLinkListeners.add(cb);
    return () => {
      this.externalLinkListeners.delete(cb);
    };
  }

  onAnnotationDrop(
    cb: (
      payload: AnnotationPayload,
      dropPoint: { x: number; y: number },
    ) => void,
  ): () => void {
    this.annotationDropListeners.add(cb);
    return () => {
      this.annotationDropListeners.delete(cb);
    };
  }

  onTemplateSlashTrigger(
    cb: (event: TemplateSlashTriggerEvent) => void,
  ): () => void {
    this.templateSlashListeners.add(cb);
    return () => {
      this.templateSlashListeners.delete(cb);
    };
  }

  onFormatStateChange(cb: (state: EditorFormatState) => void): () => void {
    this.formatStateListeners.add(cb);
    if (this.view) {
      cb(computeEditorFormatState(this.view.state));
    }
    return () => {
      this.formatStateListeners.delete(cb);
    };
  }

  getFormatState(): EditorFormatState {
    if (!this.view) {
      return EMPTY_FORMAT_STATE;
    }
    return computeEditorFormatState(this.view.state);
  }

  private emitFormatState(state: EditorState, force = false): void {
    const next = computeEditorFormatState(state);
    if (!force && formatStateEquals(next, this.lastFormatState)) {
      return;
    }
    this.lastFormatState = next;
    for (const listener of this.formatStateListeners) {
      listener(next);
    }
  }

  openImagePicker(): boolean {
    if (this.readOnly || !this.imageFileInputEl || !this.view) {
      return false;
    }
    this.pendingImageInsertPos = this.view.state.selection.main.to;
    this.imageFileInputEl.click();
    return true;
  }

  insertMarkdownTable(rows: number, cols: number): boolean {
    if (!this.view || this.readOnly) {
      return false;
    }
    const { markdown, selectionStart, selectionEnd } =
      buildMarkdownTableSnippet(rows, cols);
    return insertRichBlockSnippet(
      this.view,
      markdown,
      selectionStart,
      selectionEnd,
      this.viewMode === "live",
    );
  }

  executeFormatAction(action: MarkdownFormatAction): boolean {
    if (!this.view || this.readOnly) {
      return false;
    }
    const view = this.view;
    const isLive = this.viewMode === "live";

    switch (action) {
      case "undo": {
        const ok = undo(view);
        view.focus();
        return ok;
      }
      case "redo": {
        const ok = redo(view);
        view.focus();
        return ok;
      }
      case "paragraph":
        return toggleHeadingLevel(view, 0);
      case "h1":
        return toggleHeadingLevel(view, 1);
      case "h2":
        return toggleHeadingLevel(view, 2);
      case "h3":
        return toggleHeadingLevel(view, 3);
      case "h4":
        return toggleHeadingLevel(view, 4);
      case "h5":
        return toggleHeadingLevel(view, 5);
      case "h6":
        return toggleHeadingLevel(view, 6);
      case "bold": {
        const ok = wrapOrToggleInline(view, "**");
        view.focus();
        return ok;
      }
      case "italic": {
        const ok = wrapOrToggleInline(view, "*");
        view.focus();
        return ok;
      }
      case "strikethrough": {
        const ok = wrapOrToggleInline(view, "~~");
        view.focus();
        return ok;
      }
      case "inlineCode": {
        const ok = wrapOrToggleInline(view, "`");
        view.focus();
        return ok;
      }
      case "highlight": {
        const ok = wrapOrToggleInline(view, "<mark>", "</mark>");
        view.focus();
        return ok;
      }
      case "link": {
        const { from, to } = view.state.selection.main;
        if (from === to) {
          const ok = wrapOrToggleInline(view, "[", "](https://)");
          view.focus();
          return ok;
        }
        const selected = view.state.doc.sliceString(from, to);
        const insertText = `[${selected}](https://)`;
        const urlStart = from + selected.length + 3;
        view.dispatch({
          changes: { from, to, insert: insertText },
          selection: { anchor: urlStart, head: urlStart + 8 },
          userEvent: "input.format",
        });
        view.focus();
        return true;
      }
      case "bulletList":
      case "orderedList":
      case "taskList":
      case "blockquote":
        return toggleLineBlockPrefix(view, action);
      case "codeBlock": {
        const sel = view.state.selection.main;
        const selected = isSelectionInsideTable(view.state)
          ? ""
          : view.state.doc.sliceString(sel.from, sel.to);
        if (selected.includes("\n")) {
          const snippet = `\`\`\`\n${selected}\n\`\`\``;
          return insertRichBlockSnippet(view, snippet, 3, 3, isLive);
        }
        const body = selected || "";
        const snippet = `\`\`\`typescript\n${body}\n\`\`\``;
        const langStart = 3;
        const langEnd = 3 + "typescript".length;
        return insertRichBlockSnippet(
          view,
          snippet,
          langStart,
          langEnd,
          isLive,
        );
      }
      case "inlineMath": {
        const ok = wrapOrToggleInline(view, "$");
        view.focus();
        return ok;
      }
      case "mathBlock": {
        const sel = view.state.selection.main;
        const selected = isSelectionInsideTable(view.state)
          ? ""
          : view.state.doc.sliceString(sel.from, sel.to).trim();
        const body = selected || "E = mc^2";
        const snippet = `$$\n${body}\n$$`;
        return insertRichBlockSnippet(
          view,
          snippet,
          3,
          3 + body.length,
          isLive,
        );
      }
      case "smartMath": {
        const sel = view.state.selection.main;
        const line = view.state.doc.lineAt(sel.head);
        const isBlankLine = sel.empty && line.text.trim().length === 0;
        if (isBlankLine) {
          const body = "E = mc^2";
          const snippet = `$$\n${body}\n$$`;
          return insertRichBlockSnippet(
            view,
            snippet,
            3,
            3 + body.length,
            isLive,
          );
        }
        const ok = wrapOrToggleInline(view, "$");
        view.focus();
        return ok;
      }
      case "mermaid": {
        const snippet =
          "```mermaid\ngraph LR\n  A[Idea] --> B[Method] --> C[Result]\n```";
        const start = "```mermaid\n".length;
        const end = snippet.length - "\n```".length;
        return insertRichBlockSnippet(view, snippet, start, end, isLive);
      }
      case "image":
        return this.openImagePicker();
      case "hr":
        return insertRichBlockSnippet(view, "---", 3, 3, false);
      case "details": {
        const snippet =
          "<details>\n<summary>Details title</summary>\n\nHidden notes here...\n\n</details>";
        const start = "<details>\n<summary>".length;
        const end = start + "Details title".length;
        return insertRichBlockSnippet(view, snippet, start, end, isLive);
      }
      case "toc":
        return insertRichBlockSnippet(view, "[TOC]", 5, 5, false);
    }
  }

  setLinkPreviewFetcher(
    fetcher?: (url: string) => Promise<LinkPreviewMetadata>,
  ): void {
    this.linkPreviewFetcher = fetcher;
    this.linkPasteMenu?.setRequestLinkPreview(fetcher);
  }

  setNoteImageResolver(
    resolver?: (attachmentKey: string) => Promise<string | null>,
  ): void {
    this.noteImageResolver = resolver;
  }

  setImageUploader(uploader?: ImageAttachmentUploader): void {
    this.imageUploader = uploader;
  }

  setPdfAnnotationResolver(
    resolver?: (
      annotations: AnnotationPayload[],
    ) => Promise<AnnotationPayload[] | null>,
  ): void {
    this.pdfAnnotationResolver = resolver;
  }

  setAnnotationSettings(settings: FormatPdfAnnotationOptions): void {
    const prevPreserve =
      this.annotationSettings.preserveHighlightColor !== false;
    this.annotationSettings = { ...settings };
    const nextPreserve =
      this.annotationSettings.preserveHighlightColor !== false;
    if (prevPreserve !== nextPreserve) {
      if (this.view) {
        this.view.dispatch({
          effects: this.highlightColorCompartment.reconfigure(
            preserveHighlightColorFacet.of(nextPreserve),
          ),
        });
      }
      if (this.viewMode === "split") {
        this.renderSplitPreviewNow();
      }
    }
  }

  showToast(
    message: string,
    tone: "info" | "warning" | "error" = "info",
    autoHideMs = 3600,
  ): void {
    if (!this.imageToastEl) {
      return;
    }
    if (this.imageToastTimerId !== null) {
      window.clearTimeout(this.imageToastTimerId);
      this.imageToastTimerId = null;
    }
    this.imageToastEl.textContent = message;
    this.imageToastEl.classList.toggle("is-warning", tone === "warning");
    this.imageToastEl.classList.toggle("is-error", tone === "error");
    this.imageToastEl.hidden = false;
    if (autoHideMs > 0) {
      this.imageToastTimerId = window.setTimeout(() => {
        this.imageToastTimerId = null;
        if (this.imageToastEl) {
          this.imageToastEl.hidden = true;
        }
      }, autoHideMs);
    }
  }

  private showImageToast(
    message: string,
    isError = false,
    autoHideMs = 2000,
  ): void {
    this.showToast(message, isError ? "error" : "info", autoHideMs);
  }

  private setDropZoneVisible(visible: boolean): void {
    if (this.dropZoneEl) {
      this.dropZoneEl.hidden = !visible;
    }
  }

  private readBridgedDragMeta(): ChromeBridgedDragMeta | null {
    const win = window as unknown as {
      __prismDragMeta?: ChromeBridgedDragMeta | null;
    };
    return win.__prismDragMeta ?? null;
  }

  private consumeBridgedDropData(): ChromeBridgedDropData | null {
    const win = window as unknown as {
      __prismDroppedData?: ChromeBridgedDropData | null;
      __prismDragMeta?: ChromeBridgedDragMeta | null;
    };
    const data = win.__prismDroppedData ?? null;
    win.__prismDroppedData = null;
    win.__prismDragMeta = null;
    return data;
  }

  private hideAnnotationDropCursor(): void {
    this.activeExternalDropKind = null;
    if (this.annotationDropCursorEl) {
      this.annotationDropCursorEl.hidden = true;
      delete this.annotationDropCursorEl.dataset.dropKind;
      delete this.annotationDropCursorEl.dataset.dropPos;
    }
  }

  private resolveDropTargetPos(clientX: number, clientY: number): number {
    if (!this.view) {
      return 0;
    }
    try {
      const directPos = this.view.posAtCoords(
        { x: clientX, y: clientY },
        false,
      );
      if (directPos !== null) {
        return directPos;
      }
      const contentRect = this.view.contentDOM.getBoundingClientRect();
      if (contentRect.width > 0 || contentRect.height > 0) {
        if (clientY <= contentRect.top + 4) {
          return 0;
        }
        if (clientY >= contentRect.bottom - 4) {
          return this.view.state.doc.length;
        }
        const clampedX = Math.max(
          contentRect.left + 8,
          Math.min(contentRect.right - 8, clientX),
        );
        const clampedPos = this.view.posAtCoords(
          { x: clampedX, y: clientY },
          false,
        );
        if (clampedPos !== null) {
          return clampedPos;
        }
      }
    } catch {
      // Ignore layout measurement failures in headless/jsdom tests
    }
    return this.view.state.selection.main.head;
  }

  private resolveAnnotationBlockDropTarget(
    clientX: number,
    clientY: number,
  ): {
    insertPos: number;
    placement: "before" | "after" | "empty";
    linePos: number;
  } {
    if (!this.view) {
      return { insertPos: 0, placement: "empty", linePos: 0 };
    }
    const rawPos = this.resolveDropTargetPos(clientX, clientY);
    const doc = this.view.state.doc;
    const clampedPos = Math.max(0, Math.min(doc.length, rawPos));
    const line = doc.lineAt(clampedPos);
    if (line.text.trim().length === 0) {
      return { insertPos: line.from, placement: "empty", linePos: line.from };
    }

    // Use real viewport coordinates when available to snap cleanly above or below
    // the hovered line so structured block annotations never split a word in half.
    try {
      const coords = this.view.coordsAtPos(clampedPos);
      if (coords && coords.bottom > coords.top) {
        const midY = (coords.top + coords.bottom) / 2;
        if (clientY < midY) {
          return {
            insertPos: line.from,
            placement: "before",
            linePos: line.from,
          };
        }
        return { insertPos: line.to, placement: "after", linePos: line.to };
      }
    } catch {
      // Fall back cleanly in jsdom/headless environments
    }

    // Without layout coords (e.g. jsdom), snap to nearest line boundary
    const distToStart = clampedPos - line.from;
    const distToEnd = line.to - clampedPos;
    if (distToStart < distToEnd) {
      return { insertPos: line.from, placement: "before", linePos: line.from };
    }
    return { insertPos: line.to, placement: "after", linePos: line.to };
  }

  private updateAnnotationDropCursor(
    clientX: number,
    clientY: number,
    kind: "annotation" | "text",
  ): void {
    if (!this.view || !this.editorPaneEl || !this.annotationDropCursorEl) {
      return;
    }
    this.activeExternalDropKind = kind;
    const blockTarget =
      kind === "annotation"
        ? this.resolveAnnotationBlockDropTarget(clientX, clientY)
        : null;
    const dropPos =
      blockTarget !== null
        ? blockTarget.insertPos
        : this.resolveDropTargetPos(clientX, clientY);
    this.annotationDropCursorEl.dataset.dropKind = kind;
    this.annotationDropCursorEl.dataset.dropPos = String(dropPos);
    if (this.annotationDropBadgeEl) {
      this.annotationDropBadgeEl.textContent =
        kind === "annotation" ? "Drop PDF annotation" : "Drop text";
    }

    const paneRect = this.editorPaneEl.getBoundingClientRect();
    const contentRect = this.view.contentDOM.getBoundingClientRect();

    let coords: {
      left: number;
      right: number;
      top: number;
      bottom: number;
    } | null = null;
    try {
      coords = this.view.coordsAtPos(dropPos);
    } catch {
      // Ignore layout errors in headless/jsdom environments
    }

    if (kind === "text" && coords && paneRect.height > 0) {
      const xInPane = Math.max(
        10,
        Math.min(paneRect.width - 10, coords.left - paneRect.left),
      );
      const yInPane = Math.max(
        6,
        Math.min(paneRect.height - 22, coords.top - paneRect.top),
      );
      const caretHeight = Math.max(
        18,
        Math.min(34, Math.round(coords.bottom - coords.top) || 22),
      );
      this.annotationDropCursorEl.classList.add("is-caret");
      this.annotationDropCursorEl.classList.remove("is-line");
      this.annotationDropCursorEl.classList.toggle(
        "is-badge-below",
        yInPane < 30,
      );
      this.annotationDropCursorEl.style.left = `${Math.round(xInPane)}px`;
      this.annotationDropCursorEl.style.top = `${Math.round(yInPane)}px`;
      this.annotationDropCursorEl.style.width = "2px";
      this.annotationDropCursorEl.style.height = `${caretHeight}px`;
      this.annotationDropCursorEl.hidden = false;
      return;
    }

    // Horizontal insertion beam aligned to the exact line boundary & content column
    this.annotationDropCursorEl.classList.add("is-line");
    this.annotationDropCursorEl.classList.remove("is-caret");

    const leftEdge =
      contentRect.width > 0 && paneRect.width > 0
        ? Math.max(12, contentRect.left - paneRect.left)
        : 24;
    const beamWidth =
      contentRect.width > 0 && paneRect.width > 0
        ? Math.max(
            120,
            Math.min(paneRect.width - leftEdge - 12, contentRect.width),
          )
        : Math.max(160, paneRect.width - 48);

    let topInPane = 18;
    if (coords && paneRect.height > 0) {
      const targetY =
        blockTarget?.placement === "after" ||
        (dropPos >= this.view.state.doc.length &&
          this.view.state.doc.length > 0)
          ? coords.bottom + 2
          : coords.top - 1;
      topInPane = Math.max(
        8,
        Math.min(paneRect.height - 10, targetY - paneRect.top),
      );
    } else if (paneRect.height > 0 && clientY > 0) {
      topInPane = Math.max(
        8,
        Math.min(paneRect.height - 10, clientY - paneRect.top),
      );
    }

    this.annotationDropCursorEl.classList.toggle(
      "is-badge-below",
      topInPane < 30,
    );
    this.annotationDropCursorEl.style.left = `${Math.round(leftEdge)}px`;
    this.annotationDropCursorEl.style.top = `${Math.round(topInPane)}px`;
    this.annotationDropCursorEl.style.width = `${Math.round(beamWidth)}px`;
    this.annotationDropCursorEl.style.height = "2px";
    this.annotationDropCursorEl.hidden = false;
  }

  private handleInternalDragStart = (): void => {
    this.internalEditorDrag = true;
    this.hideAnnotationDropCursor();
  };

  private handleModKeyChange = (event: KeyboardEvent): void => {
    if (!this.editorPaneEl) {
      return;
    }
    const modHeld =
      this.viewMode !== "live" && (event.metaKey || event.ctrlKey);
    this.editorPaneEl.classList.toggle("is-mod-key-held", modHeld);
  };

  private handleGlobalDragEnd = (): void => {
    this.internalEditorDrag = false;
    this.imageDragDepth = 0;
    this.setDropZoneVisible(false);
    this.hideAnnotationDropCursor();
    this.editorPaneEl?.classList.remove("is-mod-key-held");
  };

  private handlePaneDragEnter = (event: DragEvent): void => {
    if (
      this.readOnly ||
      this.internalEditorDrag ||
      this.blockHandles?.isDraggingBlock()
    ) {
      return;
    }
    const dragMeta = this.readBridgedDragMeta();
    const isPdfAnnotation = hasPdfAnnotationDragTypes(
      event.dataTransfer,
      dragMeta,
    );
    if (!isPdfAnnotation && isImageFileDragEvent(event.dataTransfer)) {
      this.hideAnnotationDropCursor();
      event.preventDefault();
      this.imageDragDepth += 1;
      this.setDropZoneVisible(true);
      return;
    }
    const dropKind = classifyExternalEditorDrag(event.dataTransfer, dragMeta);
    if (dropKind) {
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "copy";
      }
      this.updateAnnotationDropCursor(event.clientX, event.clientY, dropKind);
    }
  };

  private handlePaneDragOver = (event: DragEvent): void => {
    if (
      this.readOnly ||
      this.internalEditorDrag ||
      this.blockHandles?.isDraggingBlock()
    ) {
      return;
    }
    const dragMeta = this.readBridgedDragMeta();
    const isPdfAnnotation = hasPdfAnnotationDragTypes(
      event.dataTransfer,
      dragMeta,
    );
    if (!isPdfAnnotation && isImageFileDragEvent(event.dataTransfer)) {
      this.hideAnnotationDropCursor();
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "copy";
      }
      this.setDropZoneVisible(true);
      return;
    }
    const dropKind = classifyExternalEditorDrag(event.dataTransfer, dragMeta);
    if (dropKind) {
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "copy";
      }
      this.updateAnnotationDropCursor(event.clientX, event.clientY, dropKind);
    }
  };

  private handlePaneDragLeave = (event: DragEvent): void => {
    if (this.imageDragDepth > 0) {
      this.imageDragDepth -= 1;
    }
    if (this.imageDragDepth <= 0) {
      this.imageDragDepth = 0;
      this.setDropZoneVisible(false);
    }
    if (this.activeExternalDropKind && this.editorPaneEl) {
      const related = event.relatedTarget as Node | null;
      if (!related || !this.editorPaneEl.contains(related)) {
        this.hideAnnotationDropCursor();
      }
    }
  };

  private handlePaneDrop = (event: DragEvent): void => {
    this.imageDragDepth = 0;
    this.setDropZoneVisible(false);
    this.hideAnnotationDropCursor();

    if (this.internalEditorDrag) {
      this.internalEditorDrag = false;
      return;
    }
    if (this.readOnly || this.blockHandles?.isDraggingBlock() || !this.view) {
      return;
    }

    const bridgedData = this.consumeBridgedDropData();
    const dropBundle = extractDropPayloadBundle(
      event.dataTransfer,
      bridgedData,
    );
    const parsedDrop = parsePdfAnnotationDropPayload(dropBundle);
    const dropPos = this.resolveDropTargetPos(event.clientX, event.clientY);
    const dropPoint = { x: event.clientX, y: event.clientY };

    // 1. Structured Zotero PDF annotations always take highest priority
    if (parsedDrop.kind === "annotations") {
      event.preventDefault();
      event.stopPropagation();
      const blockTarget = this.resolveAnnotationBlockDropTarget(
        event.clientX,
        event.clientY,
      );
      void this.handlePdfAnnotationDrop(
        parsedDrop.annotations,
        blockTarget.insertPos,
        dropPoint,
      );
      return;
    }

    // 2. OS / desktop image file drops (REQ-07)
    const files = extractImageFilesFromDataTransfer(event.dataTransfer);
    if (files.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      void this.handleImageFilesUpload(files, dropPos);
      return;
    }
    const rawFiles = event.dataTransfer?.files;
    if (rawFiles && rawFiles.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      this.showImageToast(
        "Only PNG, JPG, WebP, and GIF images can be embedded.",
        true,
        2800,
      );
      return;
    }

    // 3. Raw text dragged from PDF canvas or external application (REQ-20 AC1c & AC4)
    if (parsedDrop.kind === "raw-text") {
      event.preventDefault();
      event.stopPropagation();
      this.insertDroppedRawText(parsedDrop.text, dropPos);
    }
  };

  private insertDroppedRawText(text: string, dropPos: number): void {
    if (!this.view || this.readOnly) {
      return;
    }
    const docLen = this.view.state.doc.length;
    const pos = Math.max(0, Math.min(docLen, dropPos));
    const canMeasureRanges =
      typeof Range !== "undefined" &&
      typeof Range.prototype.getClientRects === "function";
    this.view.dispatch({
      changes: { from: pos, to: pos, insert: text },
      selection: { anchor: pos + text.length },
      userEvent: "input.drop",
      scrollIntoView: canMeasureRanges,
    });
    this.view.focus();
  }

  private async handlePdfAnnotationDrop(
    rawAnnotations: AnnotationPayload[],
    dropPos: number,
    dropPoint: { x: number; y: number },
  ): Promise<void> {
    if (!this.view || this.readOnly || rawAnnotations.length === 0) {
      return;
    }

    const needsChromeResolution =
      typeof this.pdfAnnotationResolver === "function" &&
      rawAnnotations.some(
        (ann) =>
          !ann.attachmentKey ||
          !ann.citationLabel ||
          (ann.type === "image" && !ann.imageSrc),
      );

    if (needsChromeResolution) {
      this.showImageToast(
        rawAnnotations.length === 1
          ? "Importing PDF annotation…"
          : `Importing ${rawAnnotations.length} PDF annotations…`,
        false,
        0,
      );
    }

    let resolvedAnnotations = rawAnnotations;
    if (needsChromeResolution && this.pdfAnnotationResolver) {
      try {
        const enriched = await this.pdfAnnotationResolver(rawAnnotations);
        if (enriched === null) {
          // Canceled because the active note changed before resolution completed
          if (this.imageToastEl) {
            this.imageToastEl.hidden = true;
          }
          return;
        }
        if (Array.isArray(enriched) && enriched.length > 0) {
          resolvedAnnotations = enriched;
        }
      } catch {
        // Fall back gracefully to parsed client-side annotation data
      }
    }

    if (!this.view || this.readOnly) {
      return;
    }

    for (const ann of resolvedAnnotations) {
      for (const listener of this.annotationDropListeners) {
        listener(ann, dropPoint);
      }
    }

    const markdown = formatPdfAnnotationsToMarkdown(
      resolvedAnnotations,
      this.annotationSettings,
    );
    if (!markdown.trim()) {
      return;
    }

    const doc = this.view.state.doc;
    const insertPos = Math.max(0, Math.min(doc.length, dropPos));
    const before2 =
      insertPos >= 2 ? doc.sliceString(insertPos - 2, insertPos) : "";
    const before1 =
      insertPos >= 1 ? doc.sliceString(insertPos - 1, insertPos) : "";
    const after2 =
      insertPos + 2 <= doc.length
        ? doc.sliceString(insertPos, insertPos + 2)
        : "";
    const after1 =
      insertPos + 1 <= doc.length
        ? doc.sliceString(insertPos, insertPos + 1)
        : "";

    const prefix =
      insertPos === 0 || before2 === "\n\n"
        ? ""
        : before1 === "\n"
          ? "\n"
          : "\n\n";
    const isEofDrop = insertPos === doc.length;
    const suffix = isEofDrop
      ? "\n\n"
      : after2 === "\n\n"
        ? ""
        : after1 === "\n"
          ? "\n"
          : "\n\n";

    const fullInsert = `${prefix}${markdown}${suffix}`;
    const caretPos = isEofDrop
      ? insertPos + fullInsert.length
      : insertPos + prefix.length + markdown.length;
    const canMeasureRanges =
      typeof Range !== "undefined" &&
      typeof Range.prototype.getClientRects === "function";

    this.view.dispatch({
      changes: { from: insertPos, to: insertPos, insert: fullInsert },
      selection: { anchor: caretPos },
      userEvent: "input.drop",
      scrollIntoView: canMeasureRanges,
    });
    this.view.focus();
    if (canMeasureRanges) {
      triggerLineHighlight(this.view, insertPos + prefix.length);
      this.view.requestMeasure();
    }

    if (resolvedAnnotations.length === 1) {
      const kindLabel: Record<AnnotationPayload["type"], string> = {
        highlight: "PDF highlight",
        underline: "PDF underline",
        note: "PDF sticky note",
        image: "PDF area snapshot",
      };
      this.showImageToast(
        `Inserted ${kindLabel[resolvedAnnotations[0].type]}`,
        false,
        2000,
      );
    } else {
      this.showImageToast(
        `Inserted ${resolvedAnnotations.length} PDF annotations`,
        false,
        2200,
      );
    }
  }

  async handleImageFilesUpload(
    files: File[],
    insertAtPos?: number,
  ): Promise<boolean> {
    if (this.readOnly || !this.view || files.length === 0) {
      return false;
    }
    if (!this.imageUploader) {
      this.showImageToast("Image upload unavailable in this view", true);
      return false;
    }

    const total = files.length;
    this.showImageToast(
      total === 1 ? "Embedding image…" : `Embedding ${total} images…`,
      false,
      0,
    );

    const embedded: Array<{ altText: string; imageSrc: string }> = [];
    let lastError = "";

    for (const file of files) {
      try {
        const prepared = await prepareImageFileForUpload(file);
        const result = await this.imageUploader(prepared);
        if (result && result.imageSrc) {
          embedded.push({
            altText: prepared.altText,
            imageSrc: result.imageSrc,
          });
        } else {
          lastError = "Failed to save image attachment in Zotero.";
        }
      } catch (err) {
        lastError =
          err instanceof Error ? err.message : "Failed to import image.";
      }
    }

    if (embedded.length === 0 || !this.view) {
      this.showImageToast(lastError || "Could not embed image.", true, 3000);
      return false;
    }

    const doc = this.view.state.doc;
    const rawPos =
      insertAtPos !== undefined
        ? Math.max(0, Math.min(insertAtPos, doc.length))
        : this.view.state.selection.main.from;
    const replaceTo =
      insertAtPos !== undefined ? rawPos : this.view.state.selection.main.to;

    const lineAtInsert = doc.lineAt(rawPos);
    const hasTextBeforeOnLine =
      doc.sliceString(lineAtInsert.from, rawPos).trim().length > 0;
    const hasTextAfterOnLine =
      doc.sliceString(replaceTo, lineAtInsert.to).trim().length > 0;

    const mdBody = buildEmbeddedImageMarkdown(embedded);
    const isEofUpload = replaceTo === doc.length;
    const prefix = hasTextBeforeOnLine ? "\n\n" : "";
    const suffix = hasTextAfterOnLine || isEofUpload ? "\n\n" : "";
    const insertText = `${prefix}${mdBody}${suffix}`;

    this.view.dispatch({
      changes: { from: rawPos, to: replaceTo, insert: insertText },
      selection: {
        anchor: isEofUpload
          ? rawPos + insertText.length
          : rawPos + prefix.length + mdBody.length,
      },
      userEvent: "input.paste",
    });
    this.view.focus();

    this.showImageToast(
      embedded.length === 1
        ? "Image embedded"
        : `${embedded.length} images embedded`,
      false,
      1600,
    );
    return true;
  }

  getRenderedSafeHtml(): string {
    return renderMarkdownToSafeHtml(this.getMarkdown());
  }
}
