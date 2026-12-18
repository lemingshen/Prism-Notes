import { gunzipSync } from "fflate";
import { IPC_CHANNEL, isIframeToHostMessage } from "../shared/ipc";
import {
  buildStandaloneExportHtml,
  extractMarkdownNoteImageKeys,
  parseImageDataUrl,
  prepareMarkdownExport,
  sanitizeExportFileName,
  type ExportFrontmatterMetadata,
  type MarkdownExportOptions,
  type NoteExportFormat,
  type ResolvedNoteImageBinary,
} from "../shared/noteExport";
import { extractPrismNoteEnvelope } from "../shared/noteEnvelope";
import { getStringWithFallback } from "../utils/locale";
import { getPref, setPref } from "../utils/prefs";
import {
  extractZoteroItemMetadata,
  resolveParentBibliographicItem,
} from "./itemMetadata";
import { readPluginSettings, resolveNoteImageDataUrl } from "./noteBridgeOps";

export interface NoteExportOutcome {
  status: "saved" | "canceled" | "error";
  format: NoteExportFormat;
  filePath?: string;
  fileName?: string;
  assetCount?: number;
  message?: string;
}

interface ZoteroFilePickerInstance {
  modeSave: number;
  returnOK: number;
  returnReplace: number;
  defaultString: string;
  defaultExtension: string;
  file: string;
  init(parentWindow: Window, title: string, mode: number): void;
  appendFilter(title: string, filter: string): void;
  show(): Promise<number>;
}

interface ZoteroFilePickerConstructor {
  new (): ZoteroFilePickerInstance;
}

interface GeckoIOUtils {
  writeUTF8?: (path: string, content: string) => Promise<number>;
  write?: (path: string, data: Uint8Array) => Promise<number>;
  stat?: (path: string) => Promise<{ size?: number }>;
  remove?: (
    path: string,
    options?: { ignoreAbsent?: boolean; recursive?: boolean },
  ) => Promise<void>;
  makeDirectory?: (
    path: string,
    options?: { ignoreExisting?: boolean; createAncestors?: boolean },
  ) => Promise<void>;
}

interface GeckoPathUtils {
  parent?: (path: string) => string;
  join?: (...parts: string[]) => string;
  filename?: (path: string) => string;
  tempDir?: string;
}

let cachedInlinedKatexCss: string | null = null;

export function clearExportServiceCaches(): void {
  cachedInlinedKatexCss = null;
}

export function readMarkdownExportOptions(): MarkdownExportOptions {
  return {
    includeYamlFrontmatter: Boolean(
      getPref("exportIncludeYamlFrontmatter") ?? true,
    ),
    keepZoteroDeepLinks: Boolean(getPref("exportKeepZoteroLinks") ?? true),
  };
}

export function saveMarkdownExportOptions(
  options: Partial<MarkdownExportOptions>,
): MarkdownExportOptions {
  if (typeof options.includeYamlFrontmatter === "boolean") {
    setPref("exportIncludeYamlFrontmatter", options.includeYamlFrontmatter);
  }
  if (typeof options.keepZoteroDeepLinks === "boolean") {
    setPref("exportKeepZoteroLinks", options.keepZoteroDeepLinks);
  }
  return readMarkdownExportOptions();
}

function getIOUtils(win: Window): GeckoIOUtils | undefined {
  return (
    (win as unknown as { IOUtils?: GeckoIOUtils }).IOUtils ??
    (globalThis as unknown as { IOUtils?: GeckoIOUtils }).IOUtils
  );
}

function getPathUtils(win: Window): GeckoPathUtils | undefined {
  return (
    (win as unknown as { PathUtils?: GeckoPathUtils }).PathUtils ??
    (globalThis as unknown as { PathUtils?: GeckoPathUtils }).PathUtils
  );
}

function joinPathSafe(win: Window, ...parts: string[]): string {
  const pathUtils = getPathUtils(win);
  if (typeof pathUtils?.join === "function") {
    return pathUtils.join(...parts);
  }
  const isWinPath = parts[0]?.includes("\\");
  const sep = isWinPath ? "\\" : "/";
  return parts
    .map((part, idx) =>
      idx === 0 ? part.replace(/[\\/]+$/, "") : part.replace(/^[\\/]+/, ""),
    )
    .join(sep);
}

function parentDirSafe(win: Window, filePath: string): string {
  const pathUtils = getPathUtils(win);
  if (typeof pathUtils?.parent === "function") {
    return pathUtils.parent(filePath);
  }
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return idx > 0 ? filePath.slice(0, idx) : ".";
}

function basenameSafe(win: Window, filePath: string): string {
  const pathUtils = getPathUtils(win);
  if (typeof pathUtils?.filename === "function") {
    return pathUtils.filename(filePath);
  }
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

function bytesToBase64(win: Window, bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(
      offset,
      Math.min(offset + chunkSize, bytes.length),
    );
    let chunk = "";
    for (let i = 0; i < slice.length; i += 1) {
      chunk += String.fromCharCode(slice[i]);
    }
    binary += chunk;
  }
  return (win.btoa ?? btoa)(binary);
}

function decodeBase64ToBytes(encoded: string): Uint8Array | null {
  try {
    const binary = atob(encoded.trim());
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function extractCanonicalMarkdownFromPrismHtml(rawHtml: string): {
  markdown: string;
  title?: string;
} | null {
  const envelope = extractPrismNoteEnvelope(rawHtml);
  if (!envelope) {
    return null;
  }
  const rawBytes = decodeBase64ToBytes(envelope.dataRaw);
  if (!rawBytes) {
    return null;
  }
  try {
    const isGzip =
      rawBytes.length >= 2 && rawBytes[0] === 0x1f && rawBytes[1] === 0x8b;
    const textBytes =
      envelope.encoding === "gzip-base64" || isGzip
        ? gunzipSync(rawBytes)
        : rawBytes;
    const markdown = new TextDecoder().decode(textBytes);
    return {
      markdown,
      title: envelope.title,
    };
  } catch (err) {
    ztoolkit.log("Failed to decompress Prism Notes data-raw for export", err);
    return null;
  }
}

function loadZoteroFilePickerCtor(): ZoteroFilePickerConstructor | null {
  try {
    const cu =
      typeof ChromeUtils !== "undefined"
        ? (ChromeUtils as unknown as {
            importESModule?: (uri: string) => {
              FilePicker?: ZoteroFilePickerConstructor;
            };
          })
        : undefined;
    const mod = cu?.importESModule?.(
      "chrome://zotero/content/modules/filePicker.mjs",
    );
    if (mod?.FilePicker) {
      return mod.FilePicker;
    }
  } catch {
    // Fall through to XPCOM nsIFilePicker
  }
  return null;
}

async function pickExportTargetPath(
  win: Window,
  format: NoteExportFormat,
  title: string,
): Promise<string | null> {
  const spec =
    format === "markdown"
      ? {
          dialogTitle: getStringWithFallback(
            "mdnote-export-dialog-md",
            "Export Note as Markdown",
          ),
          filterLabel: "Markdown",
          filterPattern: "*.md",
          ext: "md",
        }
      : format === "html"
        ? {
            dialogTitle: getStringWithFallback(
              "mdnote-export-dialog-html",
              "Export Note as HTML",
            ),
            filterLabel: getStringWithFallback(
              "mdnote-export-html-label",
              "HTML Document",
            ),
            filterPattern: "*.html",
            ext: "html",
          }
        : {
            dialogTitle: getStringWithFallback(
              "mdnote-export-dialog-pdf",
              "Export Note as PDF",
            ),
            filterLabel: getStringWithFallback(
              "mdnote-export-pdf-label",
              "PDF Document",
            ),
            filterPattern: "*.pdf",
            ext: "pdf",
          };

  const defaultName = `${sanitizeExportFileName(title)}.${spec.ext}`;

  const FilePickerCtor = loadZoteroFilePickerCtor();
  if (FilePickerCtor) {
    const fp = new FilePickerCtor();
    fp.init(win, spec.dialogTitle, fp.modeSave);
    fp.appendFilter(spec.filterLabel, spec.filterPattern);
    fp.defaultExtension = spec.ext;
    fp.defaultString = defaultName;
    const res = await fp.show();
    if (res !== fp.returnOK && res !== fp.returnReplace) {
      return null;
    }
    return fp.file || null;
  }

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
      fp.init(parentContext, spec.dialogTitle, fpIface.modeSave);
      fp.appendFilter(spec.filterLabel, spec.filterPattern);
      fp.defaultExtension = spec.ext;
      fp.defaultString = defaultName;
      const result = await new Promise<number>((resolve) => {
        fp.open(resolve);
      });
      if (result !== fpIface.returnOK && result !== fpIface.returnReplace) {
        return null;
      }
      return fp.file?.path || null;
    }
  }

  return null;
}

async function writeUtf8File(
  win: Window,
  targetPath: string,
  content: string,
): Promise<boolean> {
  const ioUtils = getIOUtils(win);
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

async function writeBinaryFile(
  win: Window,
  targetPath: string,
  bytes: Uint8Array,
): Promise<boolean> {
  const ioUtils = getIOUtils(win);
  if (typeof ioUtils?.write === "function") {
    await ioUtils.write(targetPath, bytes);
    return true;
  }
  if (typeof Zotero.File?.putContentsAsync === "function") {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]);
    }
    await Zotero.File.putContentsAsync(targetPath, binary);
    return true;
  }
  return false;
}

async function ensureDirectory(win: Window, dirPath: string): Promise<void> {
  const ioUtils = getIOUtils(win);
  if (typeof ioUtils?.makeDirectory === "function") {
    await ioUtils.makeDirectory(dirPath, {
      ignoreExisting: true,
      createAncestors: true,
    });
    return;
  }
  if (typeof Zotero.File?.pathToFile === "function") {
    const dirFile = Zotero.File.pathToFile(dirPath);
    if (!dirFile.exists()) {
      dirFile.create(Components.interfaces.nsIFile.DIRECTORY_TYPE ?? 1, 0o755);
    }
  }
}

function showExportProgressToast(
  headline: string,
  description: string,
  durationMs = 4200,
): void {
  try {
    const ProgressWindowCtor = (
      Zotero as unknown as {
        ProgressWindow?: new (opts?: { closeOnClick?: boolean }) => {
          changeHeadline?: (title: string, icon?: string) => void;
          addDescription?: (text: string) => void;
          show?: () => void;
          startCloseTimer?: (ms: number) => void;
        };
      }
    ).ProgressWindow;
    if (typeof ProgressWindowCtor !== "function") {
      return;
    }
    const pw = new ProgressWindowCtor({ closeOnClick: true });
    const icon = `chrome://${addon.data.config.addonRef}/content/icons/favicon.png`;
    pw.changeHeadline?.(headline, icon);
    pw.addDescription?.(description);
    pw.show?.();
    pw.startCloseTimer?.(durationMs);
  } catch (err) {
    ztoolkit.log("Failed to show export notification toast", err);
  }
}

/**
 * Extracts parent bibliographic item metadata + note tags for REQ-27 AC2
 * YAML frontmatter and HTML/PDF export headers.
 */
export function extractExportMetadataForNote(
  noteItem: Zotero.Item | null | undefined,
): ExportFrontmatterMetadata | null {
  if (!noteItem) {
    return null;
  }
  const parent = resolveParentBibliographicItem(noteItem);
  const metaCtx = parent ? extractZoteroItemMetadata(parent) : null;

  const authors: string[] = [];
  if (parent) {
    try {
      const creators = parent.getCreators?.() ?? [];
      const authorCreators = creators.filter((c) => {
        const direct = (c as unknown as { creatorType?: string }).creatorType;
        if (direct) {
          return direct === "author";
        }
        if (
          typeof c.creatorTypeID === "number" &&
          typeof Zotero.CreatorTypes?.getName === "function"
        ) {
          return Zotero.CreatorTypes.getName(c.creatorTypeID) === "author";
        }
        return true;
      });
      const sourceCreators =
        authorCreators.length > 0 ? authorCreators : creators;
      for (const c of sourceCreators) {
        const singleName = (c as unknown as { name?: string }).name?.trim();
        const first = (c.firstName ?? "").trim();
        const last = (c.lastName ?? "").trim();
        const formatted =
          singleName || (first && last ? `${first} ${last}` : last || first);
        if (formatted) {
          authors.push(formatted);
        }
      }
    } catch {
      // Fall back to metaCtx.authors if getCreators fails
    }
  }
  if (authors.length === 0 && metaCtx?.authors) {
    for (const part of metaCtx.authors.split(/\s*;\s*/)) {
      if (part.trim()) {
        authors.push(part.trim());
      }
    }
  }

  const tagSet = new Set<string>();
  const collectTags = (target: Zotero.Item | null): void => {
    if (!target) {
      return;
    }
    try {
      for (const entry of target.getTags?.() ?? []) {
        const t = typeof entry?.tag === "string" ? entry.tag.trim() : "";
        if (t && !t.startsWith("_prism-notes-")) {
          tagSet.add(t);
        }
      }
    } catch {
      // Ignore tag lookup failures
    }
  };
  collectTags(parent);
  collectTags(noteItem);

  const title = (metaCtx?.title ?? "").trim() || undefined;
  const year = (metaCtx?.year ?? "").trim() || undefined;
  const doi = (metaCtx?.doi ?? "").trim() || undefined;
  const tags = Array.from(tagSet);

  if (!title && authors.length === 0 && !year && !doi && tags.length === 0) {
    return null;
  }

  return {
    title,
    authors: authors.length > 0 ? authors : undefined,
    year,
    doi,
    tags: tags.length > 0 ? tags : undefined,
  };
}

async function resolveEmbeddedImagesForMarkdown(
  win: Window,
  noteItem: Zotero.Item | null,
  markdown: string,
): Promise<Map<string, ResolvedNoteImageBinary>> {
  const resolved = new Map<string, ResolvedNoteImageBinary>();
  if (!noteItem) {
    return resolved;
  }
  const keys = extractMarkdownNoteImageKeys(markdown);
  for (const key of keys) {
    const dataUrl = await resolveNoteImageDataUrl(win, noteItem, key);
    if (!dataUrl) {
      continue;
    }
    const parsed = parseImageDataUrl(dataUrl);
    if (parsed) {
      resolved.set(key, parsed);
    }
  }
  return resolved;
}

async function inlineZoteroNoteImagesInHtml(
  win: Window,
  noteItem: Zotero.Item | null,
  renderedHtml: string,
): Promise<string> {
  if (
    !noteItem ||
    (!renderedHtml.includes("zotero://note-image/") &&
      !renderedHtml.includes("data-attachment-key"))
  ) {
    return renderedHtml;
  }
  const keySet = new Set<string>();
  for (const m of renderedHtml.matchAll(
    /zotero:\/\/note-image\/([A-Za-z0-9]{4,32})/gi,
  )) {
    keySet.add(m[1]);
  }
  for (const m of renderedHtml.matchAll(
    /data-attachment-key\s*=\s*["']([A-Za-z0-9]{4,32})["']/gi,
  )) {
    keySet.add(m[1]);
  }
  const resolvedByKey = new Map<string, string>();
  for (const key of keySet) {
    const dataUrl = await resolveNoteImageDataUrl(win, noteItem, key);
    if (dataUrl) {
      resolvedByKey.set(key, dataUrl);
    }
  }
  if (resolvedByKey.size === 0) {
    return renderedHtml;
  }

  let output = renderedHtml;
  for (const [key, dataUrl] of resolvedByKey.entries()) {
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    output = output.replace(
      new RegExp(`zotero://note-image/${escapedKey}`, "gi"),
      dataUrl,
    );
    output = output.replace(
      new RegExp(
        `<img\\b([^>]*?)\\bdata-attachment-key\\s*=\\s*(?:"${escapedKey}"|'${escapedKey}')([^>]*)>`,
        "gi",
      ),
      (_full, before: string, after: string) => {
        const merged = `${before}${after}`;
        if (/\bsrc\s*=/i.test(merged)) {
          return `<img${merged}>`;
        }
        return `<img${before}src="${dataUrl}"${after}>`;
      },
    );
  }
  return output;
}

async function readLocalAddonBinary(
  win: Window,
  addonRelativePath: string,
): Promise<Uint8Array | null> {
  const url = `${rootURI}${addonRelativePath.replace(/^\/+/, "")}`;
  try {
    if (typeof win.fetch === "function") {
      const resp = await win.fetch(url);
      if (resp.ok) {
        const buf = await resp.arrayBuffer();
        return new Uint8Array(buf);
      }
    }
  } catch {
    // Fall back to Zotero.File.getBinaryContentsAsync below
  }
  try {
    if (typeof Zotero.File?.getBinaryContentsAsync === "function") {
      const binStr = await Zotero.File.getBinaryContentsAsync(url);
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i += 1) {
        bytes[i] = binStr.charCodeAt(i) & 0xff;
      }
      return bytes;
    }
  } catch {
    // Ignore read errors
  }
  return null;
}

/**
 * Loads our locally bundled `katex.css` and base64-inlines referenced `.woff2`
 * fonts so exported standalone `.html` and `.pdf` files render math 100%
 * offline with zero CDN dependencies (NFR-09).
 */
async function loadOfflineInlinedKatexCss(win: Window): Promise<string> {
  if (cachedInlinedKatexCss !== null) {
    return cachedInlinedKatexCss;
  }
  try {
    const cssUrl = `${rootURI}content/editor/katex.css`;
    let cssText = "";
    if (typeof Zotero.File?.getContentsFromURL === "function") {
      cssText = Zotero.File.getContentsFromURL(cssUrl);
    } else if (typeof win.fetch === "function") {
      const resp = await win.fetch(cssUrl);
      if (resp.ok) {
        cssText = await resp.text();
      }
    }
    if (!cssText) {
      return "";
    }

    const fontRegex = /url\((["']?)\.?\/?(katex-fonts\/[^)"']+\.woff2)\1\)/gi;
    const matches = Array.from(cssText.matchAll(fontRegex));
    const replacements = new Map<string, string>();
    for (const match of matches) {
      const relFontPath = match[2];
      if (replacements.has(relFontPath)) {
        continue;
      }
      const bytes = await readLocalAddonBinary(
        win,
        `content/editor/${relFontPath}`,
      );
      if (bytes && bytes.byteLength > 0) {
        const b64 = bytesToBase64(win, bytes);
        replacements.set(relFontPath, `url("data:font/woff2;base64,${b64}")`);
      }
    }

    const inlined = cssText.replace(
      fontRegex,
      (full, _q, relFontPath: string) => replacements.get(relFontPath) ?? full,
    );
    cachedInlinedKatexCss = inlined;
    return inlined;
  } catch (err) {
    ztoolkit.log("Failed to load offline KaTeX CSS for export", err);
    return "";
  }
}

interface PrintableBrowsingContext {
  print?: (settings: unknown) => Promise<void>;
}

interface HiddenBrowserInstance {
  _createdPromise?: Promise<void>;
  browsingContext?: PrintableBrowsingContext;
  load(source: string, options?: Record<string, unknown>): Promise<boolean>;
  waitForDocument?(options?: {
    allowInteractiveAfter?: number | false;
  }): Promise<void>;
  destroy(): void;
}

type HiddenBrowserConstructor = new (
  options?: Record<string, unknown>,
) => HiddenBrowserInstance;

interface PdfPrintResult {
  ok: boolean;
  error?: string;
}

function loadHiddenBrowserCtor(): HiddenBrowserConstructor | null {
  try {
    const cu =
      typeof ChromeUtils !== "undefined"
        ? (ChromeUtils as unknown as {
            importESModule?: (uri: string) => {
              HiddenBrowser?: HiddenBrowserConstructor;
            };
          })
        : undefined;
    const mod = cu?.importESModule?.(
      "chrome://zotero/content/HiddenBrowser.mjs",
    );
    if (typeof mod?.HiddenBrowser === "function") {
      return mod.HiddenBrowser;
    }
  } catch (err) {
    ztoolkit.log("HiddenBrowser.mjs import unavailable for PDF export", err);
  }
  return null;
}

function closeStrayPrintCloneWindow(): void {
  try {
    const strayWin = Services?.wm?.getMostRecentWindow?.(
      "navigator:browser",
    ) as (Window & { close?: () => void }) | null | undefined;
    if (strayWin?.document?.getElementById?.("statuspanel")) {
      strayWin.close?.();
    }
  } catch {
    // Ignore if no transient print-clone browser window exists
  }
}

function createGeckoPdfPrintSettings(
  pssvc: { createNewPrintSettings: () => Record<string, unknown> },
  psIface: {
    kOutputFormatPDF: number;
    kPaperSizeInches?: number;
  },
): Record<string, unknown> {
  const settings = pssvc.createNewPrintSettings();
  // Required by Gecko nsPrintJob for Mozilla Save to PDF / headless PDF output
  // (see toolkit print.js & chrome/remote/content/shared/PDF.sys.mjs).
  settings.isInitializedFromPrinter = true;
  settings.isInitializedFromPrefs = true;
  settings.outputFormat = psIface.kOutputFormatPDF;
  settings.printerName = "Mozilla Save to PDF";
  settings.printSilent = true;

  // Per Mozilla PDF.sys.mjs, kPaperSizeMillimeters fails on macOS; always
  // supply paper dimensions in inches (A4: 210mm x 297mm).
  settings.paperSizeUnit = psIface.kPaperSizeInches ?? 0;
  settings.paperWidth = 21.0 / 2.54;
  settings.paperHeight = 29.7 / 2.54;
  settings.usePageRuleSizeAsPaperSize = true;

  // Clear OS-specific unwriteable margins so CSS @page margins apply cleanly
  settings.unwriteableMarginTop = 0;
  settings.unwriteableMarginLeft = 0;
  settings.unwriteableMarginBottom = 0;
  settings.unwriteableMarginRight = 0;

  settings.marginTop = 0.59;
  settings.marginBottom = 0.59;
  settings.marginLeft = 0.63;
  settings.marginRight = 0.63;

  settings.printBGColors = true;
  settings.printBGImages = true;
  settings.scaling = 1.0;
  settings.shrinkToFit = true;

  settings.headerStrLeft = "";
  settings.headerStrCenter = "";
  settings.headerStrRight = "";
  settings.footerStrLeft = "";
  settings.footerStrCenter = "";
  settings.footerStrRight = "";

  return settings;
}

function isValidPdfBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 // F
  );
}

async function verifyNonEmptyFile(
  win: Window,
  filePath: string,
): Promise<boolean> {
  try {
    const ioUtils = getIOUtils(win);
    if (typeof ioUtils?.stat === "function") {
      const info = await ioUtils.stat(filePath);
      return typeof info?.size === "number" && info.size > 0;
    }
  } catch {
    // Fall through to nsIFile check
  }
  try {
    if (typeof Zotero.File?.pathToFile === "function") {
      const nsFile = Zotero.File.pathToFile(filePath);
      return Boolean(nsFile.exists() && nsFile.fileSize > 0);
    }
  } catch {
    // Ignore stat errors
  }
  return false;
}

function isMacOSPlatform(win: Window): boolean {
  try {
    if (typeof (Zotero as unknown as { isMac?: boolean }).isMac === "boolean") {
      return Boolean((Zotero as unknown as { isMac?: boolean }).isMac);
    }
  } catch {
    // Fall through to navigator check
  }
  const platform = win.navigator?.platform ?? "";
  return /mac/i.test(platform);
}

function withTimeout<T>(
  win: Window,
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = win.setTimeout(() => {
      reject(new Error(timeoutMessage));
    }, timeoutMs);
    promise.then(
      (value) => {
        win.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        win.clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Invokes `browsingContext.print(settings)` to produce a vector PDF at
 * `targetPdfPath`.
 *
 * Uses Gecko's canonical `kOutputDestinationFile` (`settings.toFileName`)
 * first across macOS, Windows, and Linux — matching Firefox's built-in
 * "Save to PDF" backend (`print.js`).
 *
 * IMPORTANT (macOS / Zotero.app): NEVER use `kOutputDestinationStream` on
 * macOS. `Zotero.app` ships without `InfoPlist.strings`, so
 * `NSBundle.mainBundle.localizedInfoDictionary` is `nil`, causing Gecko's
 * `PrintTargetCG::CreatePrintToStreamContext` to throw an uncaught Objective-C
 * `NSInvalidArgumentException` that leaves `browsingContext.print()` hung
 * forever. `kOutputDestinationFile` routes through CorePrinting's
 * `PMSessionBeginCGDocumentNoDialog` directly to `NSPrintJobSavingURL`,
 * completely bypassing that bug. On non-macOS platforms, we keep
 * `kOutputDestinationStream` as a secondary fallback if direct-file output fails.
 */
async function printBrowsingContextToPdfFile(
  win: Window,
  bc: PrintableBrowsingContext,
  targetPdfPath: string,
): Promise<PdfPrintResult> {
  if (typeof bc.print !== "function") {
    return {
      ok: false,
      error: "Gecko BrowsingContext.print() is unavailable.",
    };
  }

  const cc = Components.classes as unknown as Record<
    string,
    {
      getService?: (iface: unknown) => {
        createNewPrintSettings: () => Record<string, unknown>;
      };
      createInstance?: (iface: unknown) => Record<string, unknown>;
    }
  >;
  const ci = Components.interfaces as unknown as {
    nsIPrintSettingsService?: unknown;
    nsIPrintSettings?: {
      kOutputDestinationFile: number;
      kOutputDestinationStream?: number;
      kOutputFormatPDF: number;
      kPaperSizeInches?: number;
    };
    nsIStorageStream?: unknown;
    nsIBinaryInputStream?: unknown;
  };

  const pssvc = cc["@mozilla.org/gfx/printsettings-service;1"]?.getService?.(
    ci.nsIPrintSettingsService,
  );
  const psIface = ci.nsIPrintSettings;
  if (!pssvc || !psIface) {
    return {
      ok: false,
      error: "Gecko nsIPrintSettingsService is unavailable.",
    };
  }

  let fileError: string | undefined;

  // Primary path (all platforms): print directly to targetPdfPath via kOutputDestinationFile
  try {
    const settings = createGeckoPdfPrintSettings(pssvc, psIface);
    settings.outputDestination = psIface.kOutputDestinationFile;
    settings.toFileName = targetPdfPath;

    const printPromise = bc.print(settings);
    closeStrayPrintCloneWindow();
    await withTimeout(
      win,
      printPromise,
      25_000,
      "Timed out while generating PDF document.",
    );

    const nonEmpty = await verifyNonEmptyFile(win, targetPdfPath);
    if (nonEmpty) {
      return { ok: true };
    }
    fileError =
      "Gecko completed printing without creating a non-empty PDF file.";
  } catch (err) {
    fileError = err instanceof Error ? err.message : String(err);
    ztoolkit.log("Direct-file Gecko PDF print failed", err);
  }

  // Secondary fallback (Windows/Linux only — unsafe on macOS Zotero.app due to
  // Gecko PrintTargetCG CreatePrintToStreamContext localizedInfoDictionary nil crash)
  if (
    !isMacOSPlatform(win) &&
    typeof psIface.kOutputDestinationStream === "number" &&
    ci.nsIStorageStream &&
    ci.nsIBinaryInputStream
  ) {
    interface GeckoStorageStream {
      init(segmentSize: number, maxSize: number): void;
      getOutputStream(startPosition: number): unknown;
      newInputStream(startPosition: number): unknown;
      close(): void;
    }
    interface GeckoBinaryInputStream {
      setInputStream(stream: unknown): void;
      available(): number;
      readBytes(count: number): string;
      close(): void;
    }

    let storageStream: GeckoStorageStream | null = null;
    try {
      const rawStorage = cc["@mozilla.org/storagestream;1"]?.createInstance?.(
        ci.nsIStorageStream,
      );
      storageStream = (rawStorage as unknown as GeckoStorageStream) ?? null;
      const binaryStream = cc[
        "@mozilla.org/binaryinputstream;1"
      ]?.createInstance?.(ci.nsIBinaryInputStream) as unknown as
        GeckoBinaryInputStream | undefined;

      if (storageStream && binaryStream) {
        storageStream.init(4096, 0xffffffff);
        const settings = createGeckoPdfPrintSettings(pssvc, psIface);
        settings.outputDestination = psIface.kOutputDestinationStream;
        settings.outputStream = storageStream.getOutputStream(0);

        const printPromise = bc.print(settings);
        closeStrayPrintCloneWindow();
        await withTimeout(
          win,
          printPromise,
          25_000,
          "Timed out while streaming PDF document.",
        );

        binaryStream.setInputStream(storageStream.newInputStream(0));
        const chunks: string[] = [];
        let totalLength = 0;
        let available = binaryStream.available();
        while (available > 0) {
          const chunk = binaryStream.readBytes(available);
          chunks.push(chunk);
          totalLength += chunk.length;
          available = binaryStream.available();
        }
        try {
          binaryStream.close();
        } catch {
          // Ignore close errors
        }

        const pdfBytes = new Uint8Array(totalLength);
        let offset = 0;
        for (const chunk of chunks) {
          for (let i = 0; i < chunk.length; i += 1) {
            pdfBytes[offset + i] = chunk.charCodeAt(i) & 0xff;
          }
          offset += chunk.length;
        }

        if (!isValidPdfBytes(pdfBytes)) {
          throw new Error(
            `Gecko returned invalid PDF stream (${pdfBytes.byteLength} bytes).`,
          );
        }

        const wrote = await writeBinaryFile(win, targetPdfPath, pdfBytes);
        if (!wrote) {
          throw new Error("Unable to write generated PDF bytes to disk.");
        }
        return { ok: true };
      }
    } catch (err) {
      const streamError = err instanceof Error ? err.message : String(err);
      ztoolkit.log("Stream-based PDF print fallback also failed", err);
      return {
        ok: false,
        error: fileError
          ? `${fileError} (stream fallback: ${streamError})`
          : streamError,
      };
    } finally {
      try {
        storageStream?.close();
      } catch {
        // Ignore stream cleanup errors
      }
    }
  }

  return {
    ok: false,
    error: fileError || "Gecko PDF generation failed.",
  };
}

/**
 * Fallback remote `<xul:browser type="content" remote="true">` loader used
 * only if Zotero's `chrome://zotero/content/HiddenBrowser.mjs` module is
 * unavailable.
 */
async function printViaDirectRemoteBrowser(
  win: Window,
  loadUri: string,
  targetPdfPath: string,
): Promise<PdfPrintResult> {
  const hostWin = (Zotero.getMainWindow?.() as Window | null) ?? win;
  const doc = hostWin.document;
  const hostRoot = doc?.documentElement;
  if (!hostRoot) {
    return { ok: false, error: "Zotero window document unavailable." };
  }

  const createXul = (
    doc as unknown as { createXULElement?: (tag: string) => HTMLElement }
  ).createXULElement;
  if (typeof createXul !== "function") {
    return { ok: false, error: "XUL browser element unavailable." };
  }

  const browser = createXul.call(doc, "browser") as HTMLElement & {
    browsingContext?: PrintableBrowsingContext;
    webProgress?: {
      addProgressListener(listener: unknown, flags: number): void;
      removeProgressListener(listener: unknown): void;
    };
    loadURI?(uri: unknown, params: { triggeringPrincipal: unknown }): void;
  };
  browser.setAttribute("type", "content");
  browser.setAttribute("remote", "true");
  browser.setAttribute("maychangeremoteness", "true");
  browser.setAttribute("disableglobalhistory", "true");
  browser.style.display = "none";

  let progressListener: Record<string, unknown> | null = null;
  try {
    hostRoot.appendChild(browser);

    const wpFlags = (
      Components.interfaces as unknown as {
        nsIWebProgress?: { NOTIFY_STATE_DOCUMENT?: number };
        nsIWebProgressListener?: {
          STATE_STOP?: number;
          STATE_IS_DOCUMENT?: number;
        };
      }
    ).nsIWebProgress;
    const wplFlags = (
      Components.interfaces as unknown as {
        nsIWebProgressListener?: {
          STATE_STOP?: number;
          STATE_IS_DOCUMENT?: number;
        };
      }
    ).nsIWebProgressListener;

    const loadDone = new Promise<void>((resolve, reject) => {
      const timer = hostWin.setTimeout(() => {
        reject(new Error("Timed out loading PDF print browser."));
      }, 15_000);

      const qi =
        typeof ChromeUtils !== "undefined"
          ? (
              ChromeUtils as unknown as {
                generateQI?: (ifaces: string[]) => unknown;
              }
            ).generateQI?.([
              "nsIWebProgressListener",
              "nsISupportsWeakReference",
            ])
          : undefined;

      progressListener = {
        onStateChange(
          progress: { isTopLevel?: boolean },
          request: { name?: string } | null,
          stateFlags: number,
        ): void {
          if (!progress?.isTopLevel) {
            return;
          }
          const stopMask =
            (wplFlags?.STATE_STOP ?? 0x10) |
            (wplFlags?.STATE_IS_DOCUMENT ?? 0x20000);
          if ((stateFlags & stopMask) !== stopMask) {
            return;
          }
          const reqName = request?.name ?? "";
          if (!reqName || reqName.startsWith("about:")) {
            return;
          }
          hostWin.clearTimeout(timer);
          resolve();
        },
        ...(qi ? { QueryInterface: qi } : {}),
      };

      browser.webProgress?.addProgressListener(
        progressListener,
        wpFlags?.NOTIFY_STATE_DOCUMENT ?? 0x2,
      );
      browser.loadURI?.(Services.io.newURI(loadUri), {
        triggeringPrincipal:
          Services.scriptSecurityManager.getSystemPrincipal(),
      });
    });

    await loadDone;
    await new Promise<void>((resolve) => hostWin.setTimeout(resolve, 120));

    if (!browser.browsingContext) {
      return {
        ok: false,
        error: "Remote print browser has no browsingContext.",
      };
    }
    return await printBrowsingContextToPdfFile(
      hostWin,
      browser.browsingContext,
      targetPdfPath,
    );
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (progressListener) {
      try {
        browser.webProgress?.removeProgressListener(progressListener);
      } catch {
        // Ignore progress listener cleanup errors
      }
    }
    try {
      browser.remove();
    } catch {
      // Ignore cleanup errors
    }
  }
}

/**
 * Prints a self-contained HTML document directly to a vector PDF file using
 * Zotero's `HiddenBrowser({ useHiddenFrame: false })` (remote `<xul:browser>`)
 * and Gecko's built-in PDF print backend (`browsingContext.print`).
 *
 * Writes a short-lived temp `.html` file in the OS temp directory (handling
 * large notes with inlined base64 KaTeX fonts and images without URI length
 * limits or system-principal blob risks), waits for `waitForDocument()` +
 * font decode settle, prints to PDF, and removes both browser and temp file
 * unconditionally in `finally`.
 */
async function printHtmlDocumentToPdf(
  win: Window,
  htmlDoc: string,
  targetPdfPath: string,
): Promise<PdfPrintResult> {
  const hostWin = (Zotero.getMainWindow?.() as Window | null) ?? win;
  let tempHtmlPath: string | null = null;
  let fileUri = "";
  let hiddenBrowser: HiddenBrowserInstance | null = null;

  try {
    const tempDir =
      getPathUtils(hostWin)?.tempDir ??
      (
        Services?.dirsvc as unknown as {
          get?: (key: string, iface: unknown) => { path?: string };
        }
      )?.get?.("TmpD", Components?.interfaces?.nsIFile)?.path;

    if (tempDir) {
      tempHtmlPath = joinPathSafe(
        hostWin,
        tempDir,
        `prism-notes-export-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.html`,
      );
      const wroteTemp = await writeUtf8File(hostWin, tempHtmlPath, htmlDoc);
      if (wroteTemp && typeof Zotero.File?.pathToFile === "function") {
        const nsFile = Zotero.File.pathToFile(tempHtmlPath);
        fileUri = Services.io.newFileURI(nsFile).spec;
      }
    }

    const dataUriFallback =
      htmlDoc.length <= 16 * 1024 * 1024
        ? `data:text/html;charset=utf-8,${encodeURIComponent(htmlDoc)}`
        : "";
    const primaryUri = fileUri || dataUriFallback;
    if (!primaryUri) {
      return {
        ok: false,
        error: "Could not prepare temporary HTML document for PDF printing.",
      };
    }

    const HiddenBrowserCtor = loadHiddenBrowserCtor();
    if (HiddenBrowserCtor && Zotero.getMainWindow?.()?.document) {
      hiddenBrowser = new HiddenBrowserCtor({ useHiddenFrame: false });
      let loaded = false;
      try {
        loaded = await withTimeout(
          hostWin,
          hiddenBrowser.load(primaryUri),
          12_000,
          "Timed out loading exported HTML into HiddenBrowser.",
        );
      } catch (err) {
        ztoolkit.log("HiddenBrowser primary load failed", err);
      }
      if (!loaded && fileUri && dataUriFallback) {
        // Retry with data: URI (matching Zotero's fileInterface.js) if file:
        // remote-process switch timed out on cold start.
        loaded = await withTimeout(
          hostWin,
          hiddenBrowser.load(dataUriFallback),
          12_000,
          "Timed out loading exported HTML fallback into HiddenBrowser.",
        );
      }
      if (!loaded) {
        return {
          ok: false,
          error: "HiddenBrowser failed to load exported note HTML.",
        };
      }

      if (typeof hiddenBrowser.waitForDocument === "function") {
        try {
          await Promise.race([
            hiddenBrowser.waitForDocument(),
            new Promise<void>((resolve) => hostWin.setTimeout(resolve, 6000)),
          ]);
        } catch (err) {
          ztoolkit.log(
            "HiddenBrowser.waitForDocument warning before PDF print",
            err,
          );
        }
      }

      // Allow base64 @font-face (KaTeX) and SVG paint flush before snapshot
      await new Promise<void>((resolve) => hostWin.setTimeout(resolve, 120));

      const bc = hiddenBrowser.browsingContext;
      if (!bc) {
        return {
          ok: false,
          error: "HiddenBrowser browsingContext unavailable for PDF export.",
        };
      }
      return await printBrowsingContextToPdfFile(hostWin, bc, targetPdfPath);
    }

    // Fallback when HiddenBrowser.mjs is unavailable
    return await printViaDirectRemoteBrowser(
      hostWin,
      primaryUri,
      targetPdfPath,
    );
  } catch (err) {
    ztoolkit.log("Gecko PDF export failed", err);
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (hiddenBrowser) {
      try {
        hiddenBrowser.destroy();
      } catch {
        // Ignore cleanup errors
      }
    }
    if (tempHtmlPath) {
      try {
        const ioUtils = getIOUtils(hostWin);
        if (typeof ioUtils?.remove === "function") {
          await ioUtils.remove(tempHtmlPath, { ignoreAbsent: true });
        } else if (typeof Zotero.File?.pathToFile === "function") {
          const nsFile = Zotero.File.pathToFile(tempHtmlPath);
          if (nsFile.exists()) {
            nsFile.remove(false);
          }
        }
      } catch {
        // Ignore temp file cleanup errors
      }
    }
  }
}

/**
 * Renders a stored Zotero note HTML payload inside a short-lived, CSP-sandboxed
 * `<iframe type="content">` worker (`editor/index.html?exportWorker=1`) so
 * context-menu exports produce the exact same DOMPurify-sanitized KaTeX,
 * highlight.js, and Mermaid/Flowchart/Sequence SVG output without bundling
 * heavy rendering libraries into Zotero's startup chrome bundle (NFR-03 & NFR-06).
 *
 * Attaches the message listener to `iframe.contentWindow` (matching Gecko's
 * `<iframe type="content">` self-targeted `window.postMessage` bridge) with a
 * `load` fallback so context-menu HTML/PDF exports complete reliably.
 */
async function renderRawNoteViaSandboxedWorker(
  win: Window,
  rawHtml: string,
  preserveHighlightColor: boolean,
  keepZoteroDeepLinks: boolean,
  forPdf: boolean,
): Promise<{
  markdown: string;
  title?: string;
  renderedHtml: string;
  hasMath: boolean;
} | null> {
  const doc = win.document;
  const hostRoot = doc.documentElement;
  if (!hostRoot) {
    return null;
  }

  const instanceId = `prism-export-worker-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const requestId = `export-req-${Date.now()}`;

  const createXul = (
    doc as unknown as { createXULElement?: (tag: string) => HTMLElement }
  ).createXULElement;
  const iframe = (
    typeof createXul === "function"
      ? createXul.call(doc, "iframe")
      : doc.createElement("iframe")
  ) as HTMLIFrameElement;

  iframe.setAttribute("type", "content");
  iframe.style.position = "fixed";
  iframe.style.left = "-99999px";
  iframe.style.top = "0";
  iframe.style.width = "800px";
  iframe.style.height = "600px";
  iframe.style.opacity = "0";
  iframe.style.pointerEvents = "none";
  iframe.style.border = "0";

  const src = `chrome://${addon.data.config.addonRef}/content/editor/index.html?instanceId=${encodeURIComponent(instanceId)}&exportWorker=1`;

  let onMessage: ((event: MessageEvent) => void) | null = null;
  let onDomReady: (() => void) | null = null;
  let onIframeLoad: (() => void) | null = null;
  const listenerState: { contentWin: Window | null } = { contentWin: null };

  try {
    const resultPromise = new Promise<{
      markdown: string;
      title?: string;
      renderedHtml: string;
      hasMath: boolean;
    } | null>((resolve) => {
      let settled = false;
      let requestDispatched = false;
      const finish = (
        value: {
          markdown: string;
          title?: string;
          renderedHtml: string;
          hasMath: boolean;
        } | null,
      ): void => {
        if (settled) {
          return;
        }
        settled = true;
        win.clearTimeout(timer);
        resolve(value);
      };

      const timer = win.setTimeout(() => {
        finish(null);
      }, 15_000);

      const dispatchExportRequest = (): void => {
        if (requestDispatched || settled) {
          return;
        }
        const contentWin = iframe.contentWindow;
        if (!contentWin) {
          return;
        }
        requestDispatched = true;
        contentWin.postMessage(
          {
            channel: IPC_CHANNEL,
            instanceId,
            type: "RENDER_EXPORT_REQUEST",
            payload: {
              requestId,
              rawHtml,
              preserveHighlightColor,
              keepZoteroDeepLinks,
              forPdf,
              theme: "light",
            },
          },
          "*",
        );
      };

      onMessage = (event: MessageEvent): void => {
        const contentWin = iframe.contentWindow;
        if (!contentWin || event.source !== contentWin) {
          return;
        }
        const msg = event.data;
        if (!isIframeToHostMessage(msg, instanceId)) {
          return;
        }
        if (msg.type === "EDITOR_READY") {
          dispatchExportRequest();
          return;
        }
        if (
          msg.type === "RENDER_EXPORT_RESPONSE" &&
          msg.payload.requestId === requestId
        ) {
          finish({
            markdown: msg.payload.markdown,
            title: msg.payload.title,
            renderedHtml: msg.payload.renderedHtml,
            hasMath: msg.payload.hasMath,
          });
        }
      };

      const attachContentWindowListener = (): void => {
        const contentWin = iframe.contentWindow;
        if (!contentWin || !onMessage) {
          return;
        }
        if (
          listenerState.contentWin &&
          listenerState.contentWin !== contentWin
        ) {
          try {
            listenerState.contentWin.removeEventListener("message", onMessage);
          } catch {
            // Ignore detach errors
          }
        }
        listenerState.contentWin = contentWin;
        contentWin.removeEventListener("message", onMessage);
        contentWin.addEventListener("message", onMessage);
      };

      onDomReady = (): void => {
        attachContentWindowListener();
      };

      onIframeLoad = (): void => {
        const href = iframe.contentWindow?.location?.href ?? "";
        if (!href || href.startsWith("about:")) {
          return;
        }
        attachContentWindowListener();
        dispatchExportRequest();
      };

      win.addEventListener("message", onMessage);
      iframe.addEventListener("DOMContentLoaded", onDomReady, true);
      iframe.addEventListener("load", onIframeLoad, true);
      hostRoot.appendChild(iframe);
      iframe.setAttribute("src", src);
    });

    return await resultPromise;
  } finally {
    if (onMessage) {
      win.removeEventListener("message", onMessage);
      if (listenerState.contentWin) {
        try {
          listenerState.contentWin.removeEventListener("message", onMessage);
        } catch {
          // Ignore cleanup errors
        }
      }
    }
    if (onDomReady) {
      try {
        iframe.removeEventListener("DOMContentLoaded", onDomReady, true);
      } catch {
        // Ignore cleanup errors
      }
    }
    if (onIframeLoad) {
      try {
        iframe.removeEventListener("load", onIframeLoad, true);
      } catch {
        // Ignore cleanup errors
      }
    }
    try {
      iframe.remove();
    } catch {
      // Ignore cleanup errors
    }
  }
}

/**
 * Executes a REQ-27 note export (`.md`, `.html`, or `.pdf`) from either the
 * editor toolbar IPC or Zotero's library item context menu.
 */
export async function executeNoteExport(params: {
  win: Window;
  noteItem: Zotero.Item | null;
  format: NoteExportFormat;
  title: string;
  markdown: string;
  renderedHtml?: string;
  hasMath?: boolean;
  options?: Partial<MarkdownExportOptions>;
  showToast?: boolean;
}): Promise<NoteExportOutcome> {
  const { win, noteItem, format, showToast = true } = params;
  const effectiveOptions: MarkdownExportOptions = {
    ...readMarkdownExportOptions(),
    ...(params.options ?? {}),
  };
  const metadata = extractExportMetadataForNote(noteItem);
  const effectiveTitle = (
    params.title ||
    noteItem?.getNoteTitle?.() ||
    metadata?.title ||
    "Untitled Note"
  ).trim();

  try {
    const targetPath = await pickExportTargetPath(win, format, effectiveTitle);
    if (!targetPath) {
      return { status: "canceled", format };
    }
    const fileName = basenameSafe(win, targetPath);

    if (format === "markdown") {
      const resolvedImages = await resolveEmbeddedImagesForMarkdown(
        win,
        noteItem,
        params.markdown,
      );
      const prepared = prepareMarkdownExport({
        markdown: params.markdown,
        noteTitle: effectiveTitle,
        metadata,
        options: effectiveOptions,
        resolvedImages,
      });

      if (prepared.assets.length > 0) {
        const assetsDir = joinPathSafe(
          win,
          parentDirSafe(win, targetPath),
          "assets",
        );
        await ensureDirectory(win, assetsDir);
        for (const asset of prepared.assets) {
          const assetPath = joinPathSafe(win, assetsDir, asset.assetFileName);
          const ok = await writeBinaryFile(win, assetPath, asset.bytes);
          if (!ok) {
            throw new Error(`Failed to write asset ${asset.assetFileName}`);
          }
        }
      }

      const wrote = await writeUtf8File(win, targetPath, prepared.markdown);
      if (!wrote) {
        return {
          status: "error",
          format,
          message: "Unable to write Markdown file.",
        };
      }

      if (showToast) {
        const desc =
          prepared.assets.length > 0
            ? getStringWithFallback(
                "mdnote-export-toast-saved-assets",
                `Saved ${fileName} (${prepared.assets.length} in assets/)`,
                { fileName, count: prepared.assets.length },
              )
            : getStringWithFallback(
                "mdnote-export-toast-saved",
                `Saved ${fileName}`,
                { fileName },
              );
        showExportProgressToast(
          getStringWithFallback(
            "mdnote-export-toast-md-title",
            "Exported Note to Markdown",
          ),
          desc,
        );
      }

      return {
        status: "saved",
        format,
        filePath: targetPath,
        fileName,
        assetCount: prepared.assets.length,
      };
    }

    // HTML or PDF export
    const bodyHtmlRaw = params.renderedHtml ?? "";
    const inlinedBodyHtml = await inlineZoteroNoteImagesInHtml(
      win,
      noteItem,
      bodyHtmlRaw,
    );
    const hasMath =
      Boolean(params.hasMath) || inlinedBodyHtml.includes('class="katex');
    const katexCss = hasMath ? await loadOfflineInlinedKatexCss(win) : "";
    const settings = readPluginSettings();

    const fullHtml = buildStandaloneExportHtml({
      title: effectiveTitle,
      renderedBodyHtml: inlinedBodyHtml,
      metadata,
      includeMetadataHeader: effectiveOptions.includeYamlFrontmatter,
      mode: format,
      katexCss,
      typography: {
        fontFamily: settings.editorFontFamily,
        fontSize: settings.editorFontSize,
        lineHeight: settings.editorLineHeight,
        maxWidth: settings.editorMaxWidth,
      },
    });

    if (format === "html") {
      const wrote = await writeUtf8File(win, targetPath, fullHtml);
      if (!wrote) {
        return {
          status: "error",
          format,
          message: "Unable to write HTML file.",
        };
      }
      if (showToast) {
        showExportProgressToast(
          getStringWithFallback(
            "mdnote-export-toast-html-title",
            "Exported Note to HTML",
          ),
          getStringWithFallback(
            "mdnote-export-toast-saved",
            `Saved ${fileName}`,
            { fileName },
          ),
        );
      }
      return {
        status: "saved",
        format,
        filePath: targetPath,
        fileName,
      };
    }

    // PDF export
    const printResult = await printHtmlDocumentToPdf(win, fullHtml, targetPath);
    if (!printResult.ok) {
      const detail = printResult.error
        ? `PDF generation failed: ${printResult.error}`
        : "PDF generation failed.";
      ztoolkit.log("PDF export failed", detail);
      if (showToast) {
        showExportProgressToast(
          getStringWithFallback(
            "mdnote-export-toast-pdf-failed-title",
            "PDF Export Failed",
          ),
          printResult.error
            ? `${printResult.error} — You can also export as HTML and print from your browser.`
            : "Could not generate PDF file. Try exporting as HTML and printing from your browser.",
          6000,
        );
      }
      return {
        status: "error",
        format,
        message: detail,
      };
    }

    if (showToast) {
      showExportProgressToast(
        getStringWithFallback(
          "mdnote-export-toast-pdf-title",
          "Exported Note to PDF",
        ),
        getStringWithFallback(
          "mdnote-export-toast-saved",
          `Saved ${fileName}`,
          { fileName },
        ),
      );
    }
    return {
      status: "saved",
      format,
      filePath: targetPath,
      fileName,
    };
  } catch (err) {
    ztoolkit.log(`Failed to export note as ${format}`, err);
    if (showToast) {
      showExportProgressToast(
        getStringWithFallback(
          "mdnote-export-toast-failed-title",
          "Note Export Failed",
        ),
        err instanceof Error ? err.message : "Unable to save exported file.",
        5000,
      );
    }
    return {
      status: "error",
      format,
      message: err instanceof Error ? err.message : "Export failed.",
    };
  }
}

/**
 * Exports any Zotero note directly from the Library Item context menu
 * (`Export Note -> Markdown (.md) / HTML / PDF`) even if the note is not
 * currently open in an editor pane (REQ-27 AC1).
 */
export async function exportNoteItemFromContextMenu(
  noteItem: Zotero.Item,
  format: NoteExportFormat,
  rawHtmlOverride?: string,
): Promise<NoteExportOutcome> {
  const mainWin = Zotero.getMainWindow?.() as Window | null | undefined;
  if (!mainWin) {
    return {
      status: "error",
      format,
      message: "Zotero main window unavailable.",
    };
  }

  const rawHtml = rawHtmlOverride ?? noteItem.getNote?.() ?? "";
  const fallbackTitle = (noteItem.getNoteTitle?.() ?? "").trim();

  // Fast path: Markdown export of a Prism Notes lossless payload needs zero iframe!
  if (format === "markdown") {
    const extracted = extractCanonicalMarkdownFromPrismHtml(rawHtml);
    if (extracted) {
      return executeNoteExport({
        win: mainWin,
        noteItem,
        format: "markdown",
        title: extracted.title || fallbackTitle || "Untitled Note",
        markdown: extracted.markdown,
      });
    }
  }

  // Sandboxed render path: HTML, PDF, or legacy Zotero HTML -> Markdown
  const settings = readPluginSettings();
  const exportOpts = readMarkdownExportOptions();
  const workerResult = await renderRawNoteViaSandboxedWorker(
    mainWin,
    rawHtml,
    settings.preserveHighlightColor,
    exportOpts.keepZoteroDeepLinks,
    format === "pdf",
  );
  if (!workerResult) {
    showExportProgressToast(
      getStringWithFallback(
        "mdnote-export-toast-failed-title",
        "Note Export Failed",
      ),
      getStringWithFallback(
        "mdnote-export-toast-render-failed",
        "Could not render note content for export.",
      ),
      4500,
    );
    return {
      status: "error",
      format,
      message: "Failed to render note content.",
    };
  }

  return executeNoteExport({
    win: mainWin,
    noteItem,
    format,
    title: workerResult.title || fallbackTitle || "Untitled Note",
    markdown: workerResult.markdown,
    renderedHtml: workerResult.renderedHtml,
    hasMath: workerResult.hasMath,
  });
}
