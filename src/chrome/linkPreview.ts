import { isSafeExternalUrl } from "../shared/ipc";
import {
  buildFallbackLinkPreview,
  classifyUrlForEmbed,
  parseHtmlLinkPreview,
} from "../shared/linkPreviewUtils";
import type { LinkPreviewMetadata } from "../shared/types";

const PREVIEW_CACHE_LIMIT = 64;
const PREVIEW_TIMEOUT_MS = 6000;

const previewCache = new Map<string, LinkPreviewMetadata>();

/** Clears the in-memory link preview metadata cache on plugin shutdown. */
export function clearLinkPreviewCache(): void {
  previewCache.clear();
}

function setCachedPreview(url: string, preview: LinkPreviewMetadata): void {
  if (previewCache.has(url)) {
    previewCache.delete(url);
  } else if (previewCache.size >= PREVIEW_CACHE_LIMIT) {
    const oldestKey = previewCache.keys().next().value;
    if (oldestKey !== undefined) {
      previewCache.delete(oldestKey);
    }
  }
  previewCache.set(url, preview);
}

async function fetchTextSafe(
  url: string,
  accept: string,
): Promise<{ text: string; contentType: string; finalUrl: string } | null> {
  if (!isSafeExternalUrl(url)) {
    return null;
  }
  try {
    const http = (
      Zotero as unknown as {
        HTTP?: {
          request?: (
            method: string,
            targetUrl: string,
            options?: Record<string, unknown>,
          ) => Promise<XMLHttpRequest>;
        };
      }
    )?.HTTP;
    if (typeof http?.request === "function") {
      const xhr = await http.request("GET", url, {
        timeout: PREVIEW_TIMEOUT_MS,
        errorDelayMax: 0,
        noRetryOnThrottle: true,
        headers: {
          Accept: accept,
        },
      });
      const contentType = (
        xhr.getResponseHeader?.("content-type") ?? ""
      ).toLowerCase();
      const text = typeof xhr.responseText === "string" ? xhr.responseText : "";
      const finalUrl = xhr.responseURL || url;
      return { text, contentType, finalUrl };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Fetches OpenGraph / HTML title / description / thumbnail / favicon metadata
 * for a pasted URL from Zotero's privileged Chrome context (avoiding iframe CSP
 * and CORS limitations). Gracefully degrades to instant local URL metadata when
 * offline or unreachable.
 */
export async function fetchLinkPreview(
  rawUrl: string,
): Promise<LinkPreviewMetadata> {
  const fallback = buildFallbackLinkPreview(rawUrl);
  if (!isSafeExternalUrl(fallback.url)) {
    return fallback;
  }

  const cached = previewCache.get(fallback.url);
  if (cached) {
    return cached;
  }

  const classified = classifyUrlForEmbed(fallback.url);
  let resolved: LinkPreviewMetadata = fallback;

  // 1. Primary HTML metadata fetch (for YouTube /embed/, fetches /watch?v= to get description too)
  const htmlResult = await fetchTextSafe(
    classified.metadataFetchUrl,
    "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
  );
  if (
    htmlResult &&
    htmlResult.text &&
    (htmlResult.contentType === "" ||
      htmlResult.contentType.includes("text/html") ||
      htmlResult.contentType.includes("application/xhtml+xml"))
  ) {
    resolved = parseHtmlLinkPreview(
      fallback.url,
      htmlResult.text,
      htmlResult.finalUrl,
    );
  }

  // 2. YouTube oEmbed fallback if HTML scrape returned generic title (e.g. consent wall)
  if (
    classified.oembedUrl &&
    (resolved.title === fallback.title ||
      resolved.title.toLowerCase() === "youtube")
  ) {
    const oembedRes = await fetchTextSafe(
      classified.oembedUrl,
      "application/json",
    );
    if (oembedRes?.text) {
      try {
        const parsed = JSON.parse(oembedRes.text) as {
          title?: unknown;
          author_name?: unknown;
          thumbnail_url?: unknown;
        };
        if (typeof parsed.title === "string" && parsed.title.trim()) {
          resolved = {
            ...resolved,
            title: parsed.title.trim().slice(0, 180),
            description:
              resolved.description ||
              (typeof parsed.author_name === "string"
                ? parsed.author_name.trim()
                : ""),
            image:
              resolved.image ||
              (typeof parsed.thumbnail_url === "string" &&
              isSafeExternalUrl(parsed.thumbnail_url)
                ? parsed.thumbnail_url
                : undefined),
          };
        }
      } catch {
        // Ignore malformed oEmbed JSON
      }
    }
  }

  setCachedPreview(fallback.url, resolved);
  return resolved;
}
