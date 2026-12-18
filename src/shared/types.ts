export type EditorViewMode = "live" | "split" | "source";

export type EditorTheme = "light" | "dark";

export interface SurfaceColors {
  bg?: string;
  subtleBg?: string;
  border?: string;
}

export interface LinkPreviewMetadata {
  url: string;
  title: string;
  description: string;
  image?: string;
  favicon?: string;
  siteName: string;
  embedUrl: string;
  embedKind: "video" | "embed";
}

export interface HeadingNode {
  id: string;
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  line: number;
}

export interface AnnotationPayload {
  type: "highlight" | "underline" | "note" | "image";
  libraryType: "library" | "group";
  groupId?: number;
  attachmentItemId?: number;
  attachmentUri?: string;
  attachmentKey: string;
  annotationKey: string;
  pageIndex: number;
  pageLabel: string;
  quote?: string;
  comment?: string;
  color?: string;
  tags?: string[];
  citationLabel?: string;
  imageDataUrl?: string;
  imageSrc?: string;
}

export interface EditorMountOptions {
  mode: EditorViewMode;
  theme: EditorTheme;
}

export interface IMarkdownEditorAdapter {
  mount(container: HTMLElement, options: EditorMountOptions): Promise<void>;
  destroy(): void;
  getMarkdown(): string;
  setMarkdown(
    markdown: string,
    preserveScroll?: boolean,
    options?: { addToHistory?: boolean },
  ): void;
  insertAtCursor(
    markdownSnippet: string,
    cursorOffset?: number,
    options?: {
      ensureBlockBoundary?: boolean;
      preserveExistingContent?: boolean;
    },
  ): void;
  setViewMode(mode: EditorViewMode): void;
  setTheme(theme: EditorTheme): void;
  getHeadings(): HeadingNode[];
  scrollToHeading(headingId: string): void;
  onChange(cb: (markdown: string) => void): () => void;
  onActiveHeadingChange(cb: (headingId: string | null) => void): () => void;
  onDeepLinkClick(cb: (uri: string) => void): () => void;
  onAnnotationDrop(
    cb: (
      payload: AnnotationPayload,
      dropPoint: { x: number; y: number },
    ) => void,
  ): () => void;
}

export interface NoteTemplate {
  id: string;
  name: string;
  category: string;
  isBuiltin: boolean;
  order: number;
  description: string;
  content: string;
  updatedAt: string;
}

export interface TemplatePool {
  schemaVersion: "1.0";
  defaultNewNoteTemplateId: string;
  syncViaZotero: boolean;
  seededBuiltinIds?: string[];
  /** Tombstones (`templateId -> deletedAt ISO`) for conflict-free Zotero multi-device sync (REQ-13). */
  deletedTemplateIds?: Record<string, string>;
  /** ISO timestamp when `defaultNewNoteTemplateId` was last updated. */
  defaultUpdatedAt?: string;
  /** ISO timestamp when template ordering was last updated. */
  orderUpdatedAt?: string;
  /** ISO timestamp of the latest local or synced pool mutation. */
  poolUpdatedAt?: string;
  templates: NoteTemplate[];
}

export interface PluginSettings {
  defaultViewMode: EditorViewMode;
  openStandaloneOnDoubleClick: boolean;
  defaultNewNoteTemplateId: string;
  syncTemplatesViaZotero: boolean;
  preserveHighlightColor: boolean;
  annotationTemplate: string;
  editorMaxWidth: number;
  editorFontFamily?: string;
  editorFontSize: number;
  editorLineHeight?: number;
  focusModeDefault: boolean;
  typewriterModeDefault: boolean;
  exportIncludeYamlFrontmatter?: boolean;
  exportKeepZoteroLinks?: boolean;
}
