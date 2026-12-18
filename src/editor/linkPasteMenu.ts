import type { EditorView } from "@codemirror/view";
import { t } from "../shared/i18n";
import { buildFallbackLinkPreview } from "../shared/linkPreviewUtils";
import type { LinkPreviewMetadata } from "../shared/types";
import {
  buildBookmarkSnippet,
  buildEmbedSnippet,
  buildMentionSnippet,
} from "./markdown/linkPaste";

export type LinkPasteAction = "mention" | "embed" | "bookmark" | "url";

export interface LinkPasteMenuOptions {
  requestLinkPreview?: (url: string) => Promise<LinkPreviewMetadata>;
  onOpenChange?: (open: boolean) => void;
}

interface ActivePasteSession {
  view: EditorView;
  url: string;
  from: number;
  to: number;
  preview: LinkPreviewMetadata;
  previewPromise: Promise<LinkPreviewMetadata> | null;
  previewResolved: boolean;
  activeIndex: number;
  options: Array<{ action: LinkPasteAction; label: string }>;
}

/**
 * Notion-style floating `"Paste as"` menu shown when the user directly pastes
 * a standalone URL into the note editor (`Mention` / `Embed video` or `Embed` /
 * `Bookmark` / `URL`). Supports full keyboard navigation (`ArrowUp`/`ArrowDown`,
 * `Enter`, `Escape`) and non-blocking click-away / keep-typing dismissal.
 */
export class LinkPasteMenuController {
  private doc: Document;
  private win: Window;
  private options: LinkPasteMenuOptions;
  private menuEl: HTMLElement | null = null;
  private session: ActivePasteSession | null = null;
  private destroyed = false;

  constructor(doc: Document, win: Window, options: LinkPasteMenuOptions = {}) {
    this.doc = doc;
    this.win = win;
    this.options = options;

    this.doc.addEventListener("mousedown", this.handleDocumentMouseDown, true);
    this.doc.addEventListener("keydown", this.handleDocumentKeyDown, true);
    this.doc.addEventListener("scroll", this.handleDismissEvent, true);
    this.win.addEventListener("resize", this.handleDismissEvent);
  }

  setRequestLinkPreview(
    fetcher?: (url: string) => Promise<LinkPreviewMetadata>,
  ): void {
    this.options.requestLinkPreview = fetcher;
  }

  isOpen(): boolean {
    return this.session !== null && this.menuEl !== null;
  }

  open(view: EditorView, url: string, from: number, to: number): void {
    if (this.destroyed) {
      return;
    }
    this.close();

    const fallback = buildFallbackLinkPreview(url);
    const embedLabel =
      fallback.embedKind === "video"
        ? t("mdnote-link-paste-embed-video", undefined, "Embed video")
        : t("mdnote-link-paste-embed", undefined, "Embed");
    const menuOptions: Array<{ action: LinkPasteAction; label: string }> = [
      { action: "mention", label: "Mention" },
      { action: "embed", label: embedLabel },
      {
        action: "bookmark",
        label: t("mdnote-link-paste-bookmark", undefined, "Bookmark"),
      },
      { action: "url", label: t("mdnote-link-paste-url", undefined, "URL") },
    ];

    const session: ActivePasteSession = {
      view,
      url,
      from,
      to,
      preview: fallback,
      previewPromise: null,
      previewResolved: false,
      activeIndex: 0,
      options: menuOptions,
    };

    if (this.options.requestLinkPreview) {
      session.previewPromise = this.options
        .requestLinkPreview(url)
        .then((fetched) => {
          session.preview = fetched;
          session.previewResolved = true;
          return fetched;
        })
        .catch(() => {
          session.previewResolved = true;
          return fallback;
        });
    } else {
      session.previewResolved = true;
    }

    this.session = session;
    this.renderMenu(session);
    this.positionMenu(view, to);
    this.options.onOpenChange?.(true);
  }

  close(): void {
    const wasOpen = this.session !== null || this.menuEl !== null;
    this.session = null;
    if (this.menuEl) {
      this.menuEl.remove();
      this.menuEl = null;
    }
    if (wasOpen) {
      this.options.onOpenChange?.(false);
    }
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.close();
    this.doc.removeEventListener(
      "mousedown",
      this.handleDocumentMouseDown,
      true,
    );
    this.doc.removeEventListener("keydown", this.handleDocumentKeyDown, true);
    this.doc.removeEventListener("scroll", this.handleDismissEvent, true);
    this.win.removeEventListener("resize", this.handleDismissEvent);
  }

  private renderMenu(session: ActivePasteSession): void {
    const menu = this.doc.createElement("div");
    menu.className = "prism-paste-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Paste link as");

    const title = this.doc.createElement("div");
    title.className = "prism-paste-menu-header";
    title.textContent = "Paste as";
    menu.appendChild(title);

    session.options.forEach((opt, idx) => {
      const btn = this.doc.createElement("button");
      btn.type = "button";
      btn.className = "prism-paste-menu-item";
      btn.dataset.action = opt.action;
      btn.setAttribute("role", "menuitem");
      btn.textContent = opt.label;
      if (idx === session.activeIndex) {
        btn.classList.add("is-active");
      }

      btn.addEventListener("mouseenter", () => {
        if (this.session === session) {
          this.setActiveIndex(idx);
        }
      });
      btn.addEventListener("mousedown", (event) => {
        // Keep CodeMirror focus so replacement & cursor placement stay clean
        event.preventDefault();
        event.stopPropagation();
      });
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.applyAction(opt.action);
      });

      menu.appendChild(btn);
    });

    this.doc.body.appendChild(menu);
    this.menuEl = menu;
  }

  private setActiveIndex(nextIndex: number): void {
    const session = this.session;
    if (!session || !this.menuEl) {
      return;
    }
    const count = session.options.length;
    session.activeIndex = ((nextIndex % count) + count) % count;
    const buttons = this.menuEl.querySelectorAll<HTMLButtonElement>(
      ".prism-paste-menu-item",
    );
    buttons.forEach((btn, idx) => {
      btn.classList.toggle("is-active", idx === session.activeIndex);
    });
  }

  private positionMenu(view: EditorView, anchorPos: number): void {
    if (!this.menuEl) {
      return;
    }
    const winW = this.win.innerWidth || 640;
    const winH = this.win.innerHeight || 480;
    const pad = 10;

    let left = 24;
    let top = 64;
    try {
      const coords = view.coordsAtPos(anchorPos);
      if (coords) {
        left = coords.left;
        top = coords.bottom + 6;
      }
    } catch {
      // jsdom or unmeasured fallback
    }

    const menuRect = this.menuEl.getBoundingClientRect();
    const menuW = menuRect.width || 184;
    const menuH = menuRect.height || 176;

    if (left + menuW + pad > winW) {
      left = Math.max(pad, winW - menuW - pad);
    }
    if (left < pad) {
      left = pad;
    }
    if (top + menuH + pad > winH) {
      try {
        const coords = view.coordsAtPos(anchorPos);
        if (coords && coords.top - menuH - 6 >= pad) {
          top = coords.top - menuH - 6;
        } else {
          top = Math.max(pad, winH - menuH - pad);
        }
      } catch {
        top = Math.max(pad, winH - menuH - pad);
      }
    }

    this.menuEl.style.left = `${Math.round(left)}px`;
    this.menuEl.style.top = `${Math.round(top)}px`;
  }

  private buildReplacementForAction(
    action: LinkPasteAction,
    preview: LinkPreviewMetadata,
    needsLeadingBreak: boolean,
    needsTrailingBreak: boolean,
  ): string {
    if (action === "mention") {
      return buildMentionSnippet(preview);
    }
    const blockBody =
      action === "embed"
        ? buildEmbedSnippet(preview)
        : buildBookmarkSnippet(preview);
    const prefix = needsLeadingBreak ? "\n\n" : "";
    const suffix = needsTrailingBreak ? "\n\n" : "";
    return `${prefix}${blockBody}${suffix}`;
  }

  private applyAction(action: LinkPasteAction): void {
    const session = this.session;
    this.close();
    if (!session || action === "url") {
      return;
    }

    const { view, from, to, url } = session;
    const docLen = view.state.doc.length;
    if (from < 0 || to > docLen) {
      return;
    }
    // Verify the pasted URL is still intact at [from, to]
    if (view.state.doc.sliceString(from, to) !== url) {
      return;
    }

    const line = view.state.doc.lineAt(from);
    const beforeOnLine = line.text.slice(0, from - line.from).trim();
    const afterOnLine = line.text.slice(to - line.from).trim();
    const needsLeadingBreak = beforeOnLine.length > 0;
    const needsTrailingBreak = afterOnLine.length > 0;

    const initialInsert = this.buildReplacementForAction(
      action,
      session.preview,
      needsLeadingBreak,
      needsTrailingBreak,
    );

    view.dispatch({
      changes: { from, to, insert: initialInsert },
      selection: { anchor: from + initialInsert.length },
      userEvent: "input.paste",
    });
    view.focus();

    // If metadata fetch was still in-flight when user clicked, smoothly upgrade
    // the inserted snippet in-place once metadata arrives (if untouched).
    if (!session.previewResolved && session.previewPromise) {
      const expectedEnd = from + initialInsert.length;
      void session.previewPromise.then((resolvedPreview) => {
        if (this.destroyed || !view.dom.isConnected) {
          return;
        }
        const upgradedInsert = this.buildReplacementForAction(
          action,
          resolvedPreview,
          needsLeadingBreak,
          needsTrailingBreak,
        );
        if (upgradedInsert === initialInsert) {
          return;
        }
        if (
          expectedEnd <= view.state.doc.length &&
          view.state.doc.sliceString(from, expectedEnd) === initialInsert
        ) {
          view.dispatch({
            changes: {
              from,
              to: expectedEnd,
              insert: upgradedInsert,
            },
            userEvent: "input.paste",
          });
        }
      });
    }
  }

  private handleDocumentMouseDown = (event: MouseEvent): void => {
    if (!this.isOpen() || !this.menuEl) {
      return;
    }
    const target = event.target as Node | null;
    if (target && this.menuEl.contains(target)) {
      return;
    }
    this.close();
  };

  private handleDocumentKeyDown = (event: KeyboardEvent): void => {
    const session = this.session;
    if (!session || !this.menuEl) {
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      this.setActiveIndex(session.activeIndex + 1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      this.setActiveIndex(session.activeIndex - 1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      const chosen = session.options[session.activeIndex];
      if (chosen) {
        this.applyAction(chosen.action);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      session.view.focus();
      return;
    }
    // Any non-modifier typing dismisses the menu cleanly so user can keep typing
    if (
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      event.key !== "Shift"
    ) {
      this.close();
    }
  };

  private handleDismissEvent = (): void => {
    if (this.isOpen()) {
      this.close();
    }
  };
}
