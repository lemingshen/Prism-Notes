import { t } from "../shared/i18n";
import { buildCompactDiffRows, computeLineDiff } from "./markdown/diff";

export interface ConflictUiCallbacks {
  getCurrentMarkdown: () => string;
  onRestorePrevious: (previousMarkdown: string) => void;
  onAcceptSynced?: () => void;
  onDismiss?: () => void;
}

async function copyTextSafe(text: string): Promise<boolean> {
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

/**
 * Manages the non-blocking REQ-05 Conflict Detection Banner & Inline Diff Drawer.
 * All diff DOM nodes are created via safe DOM APIs (`createElement` + `textContent`)
 * to maintain strict NFR-06 XSS isolation.
 */
export class ConflictUiController {
  private bannerEl: HTMLElement | null;
  private diffBtnEl: HTMLButtonElement | null;
  private acceptBtnEl: HTMLButtonElement | null;
  private dismissBtnEl: HTMLButtonElement | null;
  private drawerEl: HTMLElement | null;
  private statsEl: HTMLElement | null;
  private contentEl: HTMLElement | null;
  private copyBtnEl: HTMLButtonElement | null;
  private restoreBtnEl: HTMLButtonElement | null;
  private closeBtnEl: HTMLButtonElement | null;
  private callbacks: ConflictUiCallbacks;

  private previousMarkdown: string | null = null;
  private drawerOpen = false;
  private copyResetTimer: number | null = null;

  constructor(doc: Document, callbacks: ConflictUiCallbacks) {
    this.callbacks = callbacks;
    this.bannerEl = doc.getElementById("prism-conflict-banner");
    this.diffBtnEl = doc.getElementById(
      "prism-conflict-diff-btn",
    ) as HTMLButtonElement | null;
    this.acceptBtnEl = doc.getElementById(
      "prism-conflict-accept-btn",
    ) as HTMLButtonElement | null;
    this.dismissBtnEl = doc.getElementById(
      "prism-conflict-dismiss-btn",
    ) as HTMLButtonElement | null;
    this.drawerEl = doc.getElementById("prism-diff-drawer");
    this.statsEl = doc.getElementById("prism-diff-stats");
    this.contentEl = doc.getElementById("prism-diff-content");
    this.copyBtnEl = doc.getElementById(
      "prism-diff-copy-btn",
    ) as HTMLButtonElement | null;
    this.restoreBtnEl = doc.getElementById(
      "prism-diff-restore-btn",
    ) as HTMLButtonElement | null;
    this.closeBtnEl = doc.getElementById(
      "prism-diff-close-btn",
    ) as HTMLButtonElement | null;

    this.bindEvents();
  }

  private bindEvents(): void {
    this.diffBtnEl?.addEventListener("click", () => {
      this.toggleDiff();
    });

    this.acceptBtnEl?.addEventListener("click", () => {
      if (this.previousMarkdown === null) {
        return;
      }
      this.clear();
      this.callbacks.onAcceptSynced?.();
    });

    this.dismissBtnEl?.addEventListener("click", () => {
      this.clear();
      this.callbacks.onDismiss?.();
    });

    this.closeBtnEl?.addEventListener("click", () => {
      this.setDrawerOpen(false);
    });

    this.drawerEl?.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Escape" && this.drawerOpen) {
        event.preventDefault();
        this.setDrawerOpen(false);
        this.diffBtnEl?.focus();
      }
    });

    this.copyBtnEl?.addEventListener("click", () => {
      if (this.previousMarkdown === null) {
        return;
      }
      void copyTextSafe(this.previousMarkdown).then((ok) => {
        if (!ok || !this.copyBtnEl) {
          return;
        }
        this.copyBtnEl.textContent = t(
          "mdnote-diff-copied",
          undefined,
          "Copied",
        );
        this.copyBtnEl.classList.add("is-done");
        if (this.copyResetTimer !== null) {
          window.clearTimeout(this.copyResetTimer);
        }
        this.copyResetTimer = window.setTimeout(() => {
          this.resetCopyButton();
        }, 1600);
      });
    });

    this.restoreBtnEl?.addEventListener("click", () => {
      if (this.previousMarkdown === null) {
        return;
      }
      const toRestore = this.previousMarkdown;
      this.clear();
      this.callbacks.onRestorePrevious(toRestore);
    });
  }

  private resetCopyButton(): void {
    if (this.copyResetTimer !== null) {
      window.clearTimeout(this.copyResetTimer);
      this.copyResetTimer = null;
    }
    if (this.copyBtnEl) {
      this.copyBtnEl.textContent = t(
        "mdnote-diff-copy",
        undefined,
        "Copy Previous",
      );
      this.copyBtnEl.classList.remove("is-done");
    }
  }

  showConflict(previousRawMarkdown: string, readOnly = false): void {
    this.previousMarkdown = previousRawMarkdown;
    this.drawerOpen = false;
    this.resetCopyButton();
    if (this.bannerEl) {
      this.bannerEl.hidden = false;
    }
    if (this.drawerEl) {
      this.drawerEl.hidden = true;
    }
    if (this.diffBtnEl) {
      this.diffBtnEl.setAttribute("aria-expanded", "false");
      this.diffBtnEl.textContent = t(
        "mdnote-conflict-view-diff",
        undefined,
        "View Diff",
      );
    }
    if (this.acceptBtnEl) {
      this.acceptBtnEl.hidden = readOnly;
    }
    if (this.restoreBtnEl) {
      this.restoreBtnEl.hidden = readOnly;
    }
  }

  clear(): void {
    this.previousMarkdown = null;
    this.drawerOpen = false;
    this.resetCopyButton();
    if (this.bannerEl) {
      this.bannerEl.hidden = true;
    }
    if (this.drawerEl) {
      this.drawerEl.hidden = true;
    }
    if (this.diffBtnEl) {
      this.diffBtnEl.setAttribute("aria-expanded", "false");
      this.diffBtnEl.textContent = t(
        "mdnote-conflict-view-diff",
        undefined,
        "View Diff",
      );
    }
    if (this.contentEl) {
      this.contentEl.textContent = "";
    }
    if (this.statsEl) {
      this.statsEl.textContent = "";
    }
  }

  hasActiveConflict(): boolean {
    return this.previousMarkdown !== null;
  }

  isDrawerOpen(): boolean {
    return this.drawerOpen && this.previousMarkdown !== null;
  }

  getPreviousMarkdown(): string | null {
    return this.previousMarkdown;
  }

  toggleDiff(): void {
    if (this.previousMarkdown === null) {
      return;
    }
    this.setDrawerOpen(!this.drawerOpen);
  }

  refreshIfOpen(): void {
    if (this.drawerOpen && this.previousMarkdown !== null) {
      this.renderDiff(
        this.previousMarkdown,
        this.callbacks.getCurrentMarkdown(),
      );
    }
  }

  private setDrawerOpen(open: boolean): void {
    this.drawerOpen = open;
    if (this.drawerEl) {
      this.drawerEl.hidden = !open;
    }
    if (this.diffBtnEl) {
      this.diffBtnEl.setAttribute("aria-expanded", open ? "true" : "false");
      this.diffBtnEl.textContent = open
        ? t("mdnote-conflict-hide-diff", undefined, "Hide Diff")
        : t("mdnote-conflict-view-diff", undefined, "View Diff");
    }
    if (open && this.previousMarkdown !== null) {
      this.renderDiff(
        this.previousMarkdown,
        this.callbacks.getCurrentMarkdown(),
      );
    }
  }

  private renderDiff(previousText: string, currentText: string): void {
    if (!this.contentEl) {
      return;
    }
    const doc = this.contentEl.ownerDocument;
    const diff = computeLineDiff(previousText, currentText);
    const rows = buildCompactDiffRows(diff.lines, 3);

    if (this.statsEl) {
      this.statsEl.textContent = "";
      const addSpan = doc.createElement("span");
      addSpan.className = "prism-diff-stat-add";
      addSpan.textContent = `+${diff.addedCount}`;
      const delSpan = doc.createElement("span");
      delSpan.className = "prism-diff-stat-del";
      delSpan.textContent = `-${diff.removedCount}`;
      this.statsEl.appendChild(addSpan);
      this.statsEl.appendChild(delSpan);
    }

    this.contentEl.textContent = "";

    if (diff.addedCount === 0 && diff.removedCount === 0) {
      const emptyEl = doc.createElement("div");
      emptyEl.className = "prism-diff-empty";
      emptyEl.textContent =
        "No textual line differences between previous Markdown and current content.";
      this.contentEl.appendChild(emptyEl);
      return;
    }

    const fragment = doc.createDocumentFragment();
    for (const row of rows) {
      if (row.type === "skip") {
        const skipEl = doc.createElement("div");
        skipEl.className = "prism-diff-row-skip";
        skipEl.textContent = `··· ${row.hiddenCount} unchanged ${row.hiddenCount === 1 ? "line" : "lines"} ···`;
        fragment.appendChild(skipEl);
        continue;
      }

      const { line } = row;
      const lineEl = doc.createElement("div");
      lineEl.className = `prism-diff-row prism-diff-row-${line.kind}`;

      const oldLn = doc.createElement("span");
      oldLn.className = "prism-diff-ln";
      oldLn.textContent = line.oldLine !== null ? String(line.oldLine) : "";

      const newLn = doc.createElement("span");
      newLn.className = "prism-diff-ln";
      newLn.textContent = line.newLine !== null ? String(line.newLine) : "";

      const signEl = doc.createElement("span");
      signEl.className = "prism-diff-sign";
      signEl.textContent =
        line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " ";

      const codeEl = doc.createElement("span");
      codeEl.className = "prism-diff-code";
      codeEl.textContent = line.text || " ";

      lineEl.appendChild(oldLn);
      lineEl.appendChild(newLn);
      lineEl.appendChild(signEl);
      lineEl.appendChild(codeEl);
      fragment.appendChild(lineEl);
    }

    this.contentEl.appendChild(fragment);
  }
}
