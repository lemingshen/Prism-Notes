import {
  ALLOWED_EMBEDDED_IMAGE_MIMES,
  type AllowedEmbeddedImageMime,
} from "../../shared/ipc";

export const MAX_IMAGE_FILE_BYTES = 15 * 1024 * 1024;

export interface PreparedImagePayload {
  mimeType: AllowedEmbeddedImageMime;
  bytesBase64: string;
  dataUrl: string;
  altText: string;
  fileName: string;
  sizeBytes: number;
}

const EXT_TO_MIME: Record<string, AllowedEmbeddedImageMime> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/**
 * Resolves a file's MIME type strictly against the REQ-07 raster whitelist
 * (`image/png`, `image/jpeg`, `image/webp`, `image/gif`). Rejects SVG & non-images.
 */
export function resolveAllowedImageMime(
  mimeType: string | undefined,
  fileName?: string,
): AllowedEmbeddedImageMime | null {
  const normalized = (mimeType ?? "").trim().toLowerCase();
  if (normalized === "image/jpg") {
    return "image/jpeg";
  }
  if (ALLOWED_EMBEDDED_IMAGE_MIMES.has(normalized)) {
    return normalized as AllowedEmbeddedImageMime;
  }
  if (normalized && normalized !== "application/octet-stream") {
    return null;
  }
  const lowerName = (fileName ?? "").trim().toLowerCase();
  for (const [ext, mime] of Object.entries(EXT_TO_MIME)) {
    if (lowerName.endsWith(ext)) {
      return mime;
    }
  }
  return null;
}

export function deriveImageAltText(fileName?: string): string {
  const raw = (fileName ?? "").trim();
  if (!raw) {
    return "Image";
  }
  const base = raw
    .replace(/^.*[\\/]/, "")
    .replace(/\.(?:png|jpe?g|webp|gif)$/i, "")
    .replace(/[\r\n[\]]+/g, " ")
    .trim();
  if (!base || /^image$/i.test(base)) {
    return "Image";
  }
  return base.slice(0, 80);
}

/**
 * Extracts supported raster image files from a `ClipboardEvent.clipboardData`
 * or `DragEvent.dataTransfer` object, deduplicating across `.items` and `.files`.
 */
export function extractImageFilesFromDataTransfer(
  dt: DataTransfer | null | undefined,
): File[] {
  if (!dt) {
    return [];
  }
  const collected: File[] = [];
  const seen = new Set<string>();

  const pushIfValid = (file: File | null | undefined): void => {
    if (!file) {
      return;
    }
    const mime = resolveAllowedImageMime(file.type, file.name);
    if (!mime) {
      return;
    }
    const key = `${file.name}:${file.size}:${file.lastModified}:${mime}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    collected.push(file);
  };

  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i += 1) {
      const item = dt.items[i];
      if (item && item.kind === "file") {
        pushIfValid(item.getAsFile());
      }
    }
  }

  if (collected.length === 0 && dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i += 1) {
      pushIfValid(dt.files[i]);
    }
  }

  return collected;
}

/**
 * Checks whether a DragEvent appears to carry local image files (used during
 * `dragover` where browsers hide `dataTransfer.files` contents for security).
 */
export function isImageFileDragEvent(
  dt: DataTransfer | null | undefined,
): boolean {
  if (!dt) {
    return false;
  }
  if (dt.items && dt.items.length > 0) {
    let sawFileItem = false;
    for (let i = 0; i < dt.items.length; i += 1) {
      const item = dt.items[i];
      if (item.kind !== "file") {
        continue;
      }
      sawFileItem = true;
      if (resolveAllowedImageMime(item.type)) {
        return true;
      }
      // Some OS file drags leave `item.type === ""` during dragover
      if (!item.type) {
        return true;
      }
    }
    if (sawFileItem) {
      return false;
    }
  }
  if (dt.files && dt.files.length > 0) {
    return extractImageFilesFromDataTransfer(dt).length > 0;
  }
  return Array.from(dt.types ?? []).includes("Files");
}

/**
 * Determines whether a paste event should be handled as an image upload
 * (true for pure screenshots / image copies / Finder image copies; false when
 * rich spreadsheet/document text is being pasted alongside a preview bitmap).
 */
export function shouldHandlePasteAsImage(
  dt: DataTransfer | null | undefined,
): boolean {
  if (!dt) {
    return false;
  }
  const files = extractImageFilesFromDataTransfer(dt);
  if (files.length === 0) {
    return false;
  }
  const plainText = (dt.getData("text/plain") ?? "").trim();
  if (!plainText) {
    return true;
  }
  // Copying an image file from Finder/Explorer sometimes puts the filename in text/plain
  if (
    files.length === 1 &&
    files[0].name &&
    plainText.toLowerCase() === files[0].name.trim().toLowerCase()
  ) {
    return true;
  }
  // Copying an image from a browser sometimes sets text/html to a lone <img> tag
  const html = (dt.getData("text/html") ?? "").trim();
  if (html && /^<(?:meta[^>]*>\s*)?<img\b[^>]*>$/i.test(html)) {
    return true;
  }
  return false;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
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
  return btoa(binary);
}

/**
 * Reads a `File` / `Blob` into validated base64 + immediate preview data URL.
 */
export async function prepareImageFileForUpload(
  file: File,
): Promise<PreparedImagePayload> {
  const mimeType = resolveAllowedImageMime(file.type, file.name);
  if (!mimeType) {
    throw new Error(
      "Unsupported image format. Only PNG, JPEG, WebP, and GIF images are supported.",
    );
  }
  if (file.size === 0) {
    throw new Error("Image file is empty.");
  }
  if (file.size > MAX_IMAGE_FILE_BYTES) {
    throw new Error("Image exceeds the 15 MB size limit.");
  }

  let bytes: Uint8Array;
  if (typeof file.arrayBuffer === "function") {
    bytes = new Uint8Array(await file.arrayBuffer());
  } else {
    bytes = await new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (reader.result instanceof ArrayBuffer) {
          resolve(new Uint8Array(reader.result));
        } else {
          reject(new Error("Failed to read image bytes."));
        }
      };
      reader.onerror = () => reject(new Error("Failed to read image file."));
      reader.readAsArrayBuffer(file);
    });
  }

  if (bytes.byteLength === 0) {
    throw new Error("Image file is empty.");
  }
  if (bytes.byteLength > MAX_IMAGE_FILE_BYTES) {
    throw new Error("Image exceeds the 15 MB size limit.");
  }

  const bytesBase64 = uint8ArrayToBase64(bytes);
  const altText = deriveImageAltText(file.name);
  const ext =
    mimeType === "image/png"
      ? "png"
      : mimeType === "image/jpeg"
        ? "jpg"
        : mimeType === "image/webp"
          ? "webp"
          : "gif";
  const fileName = file.name?.trim() || `image.${ext}`;

  return {
    mimeType,
    bytesBase64,
    dataUrl: `data:${mimeType};base64,${bytesBase64}`,
    altText,
    fileName,
    sizeBytes: bytes.byteLength,
  };
}

/**
 * Formats one or more embedded image references as clean Markdown.
 */
export function buildEmbeddedImageMarkdown(
  entries: Array<{ altText: string; imageSrc: string }>,
): string {
  return entries
    .map(({ altText, imageSrc }) => {
      const safeAlt = altText.replace(/([[\]])/g, "\\$1");
      return `![${safeAlt}](${imageSrc})`;
    })
    .join("\n\n");
}

export { extractReferencedNoteImageKeys } from "../../shared/ipc";
