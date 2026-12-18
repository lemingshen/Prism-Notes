import {
  createMultiWindowNoteSyncHub,
  type MultiWindowNoteSyncHub,
  type NoteDeletionReason,
  type NoteSyncParticipant,
  type PeerNoteUpdate,
} from "../shared/multiWindowSync";

export type { NoteDeletionReason, NoteSyncParticipant, PeerNoteUpdate };

let hub: MultiWindowNoteSyncHub | null = null;
let notifierId: string | null = null;

function ensureHub(): MultiWindowNoteSyncHub {
  if (!hub) {
    hub = createMultiWindowNoteSyncHub();
  }
  return hub;
}

function readFreshZoteroNote(
  noteId: number,
): { deleted: boolean; html: string } | null {
  try {
    const item = Zotero.Items.get(noteId);
    if (!item || !item.isNote?.()) {
      return null;
    }
    return {
      deleted: Boolean(item.deleted),
      html: item.getNote?.() ?? "",
    };
  } catch {
    return null;
  }
}

function ensureNotifierRegistered(): void {
  if (
    notifierId !== null ||
    typeof Zotero.Notifier?.registerObserver !== "function"
  ) {
    return;
  }
  try {
    notifierId = Zotero.Notifier.registerObserver(
      {
        notify(event, type, ids) {
          if (type !== "item") {
            return;
          }
          if (
            event !== "modify" &&
            event !== "refresh" &&
            event !== "trash" &&
            event !== "delete"
          ) {
            return;
          }
          const activeHub = hub;
          if (!activeHub || activeHub.getParticipantCount() === 0) {
            return;
          }
          for (const rawId of ids) {
            const noteId = Number(rawId);
            if (!Number.isFinite(noteId) || noteId <= 0) {
              continue;
            }
            activeHub.handleNotifierEvent(event, noteId, () =>
              readFreshZoteroNote(noteId),
            );
          }
        },
      },
      ["item"],
      "prismnotes-multiwindow-sync",
    );
  } catch (err) {
    ztoolkit.log("Failed to register multi-window note sync observer", err);
  }
}

export function startNoteSyncBus(): void {
  ensureHub();
  ensureNotifierRegistered();
}

export function stopNoteSyncBus(): void {
  if (
    notifierId !== null &&
    typeof Zotero.Notifier?.unregisterObserver === "function"
  ) {
    try {
      Zotero.Notifier.unregisterObserver(notifierId);
    } catch {
      // Ignore already unregistered errors
    }
    notifierId = null;
  }
  hub?.clear();
  hub = null;
}

export function registerNoteSyncParticipant(
  participant: NoteSyncParticipant,
): () => void {
  ensureNotifierRegistered();
  return ensureHub().register(participant);
}

export function beginNoteSyncSave(
  noteId: number,
  originInstanceId: string,
  html: string,
  rawHash: string,
): void {
  ensureHub().beginSave(noteId, originInstanceId, html, rawHash);
}

export function endNoteSyncSave(
  noteId: number,
  originInstanceId: string,
  ok: boolean,
): void {
  ensureHub().endSave(noteId, originInstanceId, ok);
}

export function publishLocalNoteEdit(event: {
  noteId: number;
  html: string;
  rawHash: string;
  originInstanceId: string;
  kind: "draft" | "saved";
}): void {
  ensureHub().publishLocalEdit(event);
}

function sanitizeExportFileName(rawTitle: string): string {
  const withoutControls = Array.from(rawTitle)
    .map((ch) => (ch.charCodeAt(0) < 32 ? "-" : ch))
    .join("");
  const cleaned = withoutControls
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || "prism-note";
}

export type ExportMarkdownResult = "saved" | "canceled" | "error";

interface ZoteroFilePickerInstance {
  init(parent: Window, title: string, mode: number): void;
  appendFilter(title: string, filter: string): void;
  defaultString: string;
  defaultExtension: string;
  file: string;
  modeSave: number;
  returnOK: number;
  returnReplace: number;
  show(): Promise<number>;
}

function loadZoteroFilePickerCtor():
  (new () => ZoteroFilePickerInstance) | null {
  try {
    const cu =
      typeof ChromeUtils !== "undefined"
        ? (ChromeUtils as unknown as {
            importESModule?: (uri: string) => {
              FilePicker?: new () => ZoteroFilePickerInstance;
            };
          })
        : (
            globalThis as unknown as {
              ChromeUtils?: {
                importESModule?: (uri: string) => {
                  FilePicker?: new () => ZoteroFilePickerInstance;
                };
              };
            }
          ).ChromeUtils;
    if (typeof cu?.importESModule === "function") {
      const mod = cu.importESModule(
        "chrome://zotero/content/modules/filePicker.mjs",
      );
      if (typeof mod?.FilePicker === "function") {
        return mod.FilePicker;
      }
    }
  } catch (err) {
    ztoolkit.log("Failed to import Zotero filePicker.mjs module", err);
  }
  const legacyCtor = (
    Zotero as unknown as {
      FilePicker?: new () => ZoteroFilePickerInstance;
    }
  ).FilePicker;
  return typeof legacyCtor === "function" ? legacyCtor : null;
}

async function writeUtf8File(
  win: Window,
  targetPath: string,
  content: string,
): Promise<boolean> {
  const ioUtils =
    (
      win as unknown as {
        IOUtils?: {
          writeUTF8?: (path: string, data: string) => Promise<number>;
        };
      }
    ).IOUtils ??
    (
      globalThis as unknown as {
        IOUtils?: {
          writeUTF8?: (path: string, data: string) => Promise<number>;
        };
      }
    ).IOUtils;
  if (typeof ioUtils?.writeUTF8 === "function") {
    await ioUtils.writeUTF8(targetPath, content);
    return true;
  }
  if (typeof Zotero.File?.putContentsAsync === "function") {
    await Zotero.File.putContentsAsync(targetPath, content);
    return true;
  }
  return false;
}

/**
 * Exports Markdown text via Zotero's native Save FilePicker (`filePicker.mjs`
 * with Gecko 115+ `browsingContext` XPCOM fallback) so users can safely back
 * up a trashed/deleted note before closing its window (REQ-17 AC3).
 */
export async function exportMarkdownWithFilePicker(
  win: Window,
  title: string,
  markdown: string,
): Promise<ExportMarkdownResult> {
  try {
    const FilePickerCtor = loadZoteroFilePickerCtor();
    if (FilePickerCtor) {
      const fp = new FilePickerCtor();
      fp.init(win, "Save Note as Markdown", fp.modeSave);
      fp.appendFilter("Markdown", "*.md");
      fp.defaultExtension = "md";
      fp.defaultString = `${sanitizeExportFileName(title)}.md`;
      const res = await fp.show();
      if (res !== fp.returnOK && res !== fp.returnReplace) {
        return "canceled";
      }
      if (fp.file) {
        const wrote = await writeUtf8File(win, fp.file, markdown);
        return wrote ? "saved" : "error";
      }
      return "canceled";
    }

    // Fallback to XPCOM nsIFilePicker (Gecko 115+ expects `win.browsingContext`)
    if (typeof Components !== "undefined") {
      const ci = Components.interfaces as unknown as {
        nsIFilePicker?: {
          modeSave: number;
          returnOK: number;
          returnReplace: number;
        };
      };
      const cc = Components.classes as unknown as Record<
        string,
        {
          createInstance?: (iface: unknown) => {
            init(parent: unknown, title: string, mode: number): void;
            appendFilter(title: string, filter: string): void;
            defaultString: string;
            defaultExtension: string;
            file?: { path?: string };
            open(cb: (result: number) => void): void;
          };
        }
      >;
      const fpIface = ci.nsIFilePicker;
      const fp = cc["@mozilla.org/filepicker;1"]?.createInstance?.(fpIface);
      if (fp && fpIface) {
        const parentContext =
          (win as unknown as { browsingContext?: unknown }).browsingContext ??
          win;
        fp.init(parentContext, "Save Note as Markdown", fpIface.modeSave);
        fp.appendFilter("Markdown", "*.md");
        fp.defaultExtension = "md";
        fp.defaultString = `${sanitizeExportFileName(title)}.md`;
        const result = await new Promise<number>((resolve) => {
          fp.open(resolve);
        });
        if (result !== fpIface.returnOK && result !== fpIface.returnReplace) {
          return "canceled";
        }
        const targetPath = fp.file?.path;
        if (targetPath) {
          const wrote = await writeUtf8File(win, targetPath, markdown);
          return wrote ? "saved" : "error";
        }
        return "canceled";
      }
    }
  } catch (err) {
    ztoolkit.log("Failed to export deleted note Markdown", err);
  }
  return "error";
}
