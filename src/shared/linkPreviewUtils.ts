import { isSafeExternalUrl } from "./ipc";
import type { LinkPreviewMetadata } from "./types";

export interface ClassifiedUrlInfo {
  url: string;
  embedUrl: string;
  metadataFetchUrl: string;
  oembedUrl?: string;
  embedKind: "video" | "embed";
  siteName: string;
  fallbackTitle: string;
  fallbackImage?: string;
  defaultFavicon?: string;
}

const YOUTUBE_ID_REGEX = /^[A-Za-z0-9_-]{6,20}$/;
const BILIBILI_BVID_REGEX = /BV[0-9A-Za-z]{8,14}/;
const VIMEO_ID_REGEX = /^\/(?:video\/)?(\d{5,15})(?:\/|$)/;
const LOOM_ID_REGEX = /^\/(?:share|embed)\/([a-zA-Z0-9]{12,40})(?:\/|$)/;

function parseYouTubeTimestampSeconds(raw: string | null): number | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed);
  }
  const hms = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/i.exec(trimmed);
  if (!hms) {
    return null;
  }
  const total =
    Number(hms[1] ?? 0) * 3600 + Number(hms[2] ?? 0) * 60 + Number(hms[3] ?? 0);
  return total > 0 ? total : null;
}

function buildFallbackTitleFromUrl(parsed: URL, siteName: string): string {
  const segments = parsed.pathname
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length === 0) {
    return siteName;
  }
  try {
    const last = decodeURIComponent(segments[segments.length - 1]);
    const clean = last.replace(/[-_]+/g, " ").trim();
    if (clean.length >= 2 && clean.length <= 90) {
      return `${clean} · ${siteName}`;
    }
  } catch {
    // Fall back to siteName
  }
  return siteName;
}

/**
 * Classifies any http(s) URL into canonical embed metadata (YouTube, Bilibili,
 * Vimeo, Loom, or general web embed), providing instant offline defaults and
 * the best page URL for OpenGraph metadata scraping.
 */
export function classifyUrlForEmbed(rawUrl: string): ClassifiedUrlInfo {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      url: trimmed,
      embedUrl: trimmed,
      metadataFetchUrl: trimmed,
      embedKind: "embed",
      siteName: "Web",
      fallbackTitle: trimmed,
    };
  }

  const host = parsed.hostname.toLowerCase();
  const bareHost = host.replace(/^www\./, "");
  const originFavicon = `${parsed.origin}/favicon.ico`;

  // 1. YouTube (watch, youtu.be, embed, shorts, live)
  if (
    bareHost === "youtube.com" ||
    bareHost === "m.youtube.com" ||
    bareHost === "music.youtube.com" ||
    bareHost === "youtube-nocookie.com" ||
    bareHost === "youtu.be"
  ) {
    let videoId: string | null = null;
    if (bareHost === "youtu.be") {
      videoId = parsed.pathname.split("/").filter(Boolean)[0] ?? null;
    } else if (parsed.pathname === "/watch") {
      videoId = parsed.searchParams.get("v");
    } else {
      const m = /^\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{6,20})/.exec(
        parsed.pathname,
      );
      if (m) {
        videoId = m[1];
      }
    }

    if (videoId && YOUTUBE_ID_REGEX.test(videoId)) {
      const embedParams = new URLSearchParams();
      const si = parsed.searchParams.get("si");
      if (si && /^[A-Za-z0-9_-]{4,64}$/.test(si)) {
        embedParams.set("si", si);
      }
      const startSec =
        parseYouTubeTimestampSeconds(parsed.searchParams.get("start")) ??
        parseYouTubeTimestampSeconds(parsed.searchParams.get("t"));
      if (startSec !== null && startSec > 0) {
        embedParams.set("start", String(startSec));
      }
      const query = embedParams.toString();
      const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
      return {
        url: parsed.href,
        embedUrl: `https://www.youtube.com/embed/${videoId}${query ? `?${query}` : ""}`,
        metadataFetchUrl: watchUrl,
        oembedUrl: `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`,
        embedKind: "video",
        siteName: "YouTube",
        fallbackTitle: `YouTube Video (${videoId})`,
        fallbackImage: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        defaultFavicon: "https://www.youtube.com/favicon.ico",
      };
    }
  }

  // 2. Bilibili
  if (bareHost === "bilibili.com" || bareHost === "player.bilibili.com") {
    const bvid =
      parsed.searchParams.get("bvid") ??
      BILIBILI_BVID_REGEX.exec(parsed.pathname)?.[0] ??
      null;
    if (bvid && /^BV[0-9A-Za-z]{8,14}$/.test(bvid)) {
      return {
        url: parsed.href,
        embedUrl: `https://player.bilibili.com/player.html?bvid=${bvid}&high_quality=1&autoplay=0`,
        metadataFetchUrl: `https://www.bilibili.com/video/${bvid}`,
        embedKind: "video",
        siteName: "Bilibili",
        fallbackTitle: `Bilibili Video (${bvid})`,
        defaultFavicon: "https://www.bilibili.com/favicon.ico",
      };
    }
  }

  // 3. Vimeo
  if (bareHost === "vimeo.com" || bareHost === "player.vimeo.com") {
    const m = VIMEO_ID_REGEX.exec(parsed.pathname);
    if (m) {
      const id = m[1];
      return {
        url: parsed.href,
        embedUrl: `https://player.vimeo.com/video/${id}`,
        metadataFetchUrl: `https://vimeo.com/${id}`,
        embedKind: "video",
        siteName: "Vimeo",
        fallbackTitle: `Vimeo Video (${id})`,
        defaultFavicon: "https://vimeo.com/favicon.ico",
      };
    }
  }

  // 4. Loom
  if (bareHost === "loom.com") {
    const m = LOOM_ID_REGEX.exec(parsed.pathname);
    if (m) {
      const id = m[1];
      return {
        url: parsed.href,
        embedUrl: `https://www.loom.com/embed/${id}`,
        metadataFetchUrl: `https://www.loom.com/share/${id}`,
        embedKind: "video",
        siteName: "Loom",
        fallbackTitle: "Loom Video",
        defaultFavicon: "https://www.loom.com/favicon.ico",
      };
    }
  }

  return {
    url: parsed.href,
    embedUrl: parsed.href,
    metadataFetchUrl: parsed.href,
    embedKind: "embed",
    siteName: bareHost,
    fallbackTitle: buildFallbackTitleFromUrl(parsed, bareHost),
    defaultFavicon: originFavicon,
  };
}

export function buildFallbackLinkPreview(rawUrl: string): LinkPreviewMetadata {
  const info = classifyUrlForEmbed(rawUrl);
  return {
    url: info.url,
    title: info.fallbackTitle,
    description: "",
    image: info.fallbackImage,
    favicon: info.defaultFavicon,
    siteName: info.siteName,
    embedUrl: info.embedUrl,
    embedKind: info.embedKind,
  };
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, "—")
    .replace(/&ndash;/gi, "–")
    .replace(/&hellip;/gi, "…")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    });
}

function cleanText(raw: string | undefined, maxLen: number): string {
  if (!raw) {
    return "";
  }
  const normalized = decodeHtmlEntities(raw).replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) {
    return normalized;
  }
  return `${normalized.slice(0, maxLen - 1).trimEnd()}…`;
}

function parseTagAttributes(tagText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe =
    /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(tagText)) !== null) {
    const key = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? "";
    attrs[key] = val;
  }
  return attrs;
}

function resolveSafeResourceUrl(
  candidate: string | undefined,
  baseUrl: string,
): string | undefined {
  if (!candidate) {
    return undefined;
  }
  const decoded = decodeHtmlEntities(candidate).trim();
  if (!decoded) {
    return undefined;
  }
  try {
    const resolved = new URL(decoded, baseUrl).href;
    return isSafeExternalUrl(resolved) ? resolved : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Pure, script-free HTML head metadata extractor for Notion-style link previews.
 * Never executes scripts or mounts untrusted DOM; scans only the first 128 KB.
 */
export function parseHtmlLinkPreview(
  rawUrl: string,
  html: string,
  baseUrl?: string,
): LinkPreviewMetadata {
  const fallback = buildFallbackLinkPreview(rawUrl);
  const effectiveBase = baseUrl || fallback.url;
  // Cap scan window to 128 KB so huge HTML documents stay instant
  const sample = html.slice(0, 131072);

  const metaByKey = new Map<string, string>();
  const metaRe = /<meta\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = metaRe.exec(sample)) !== null) {
    const attrs = parseTagAttributes(m[0]);
    const key = (attrs.property || attrs.name || "").trim().toLowerCase();
    const content = attrs.content;
    if (key && content && !metaByKey.has(key)) {
      metaByKey.set(key, content);
    }
  }

  const titleTagMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(sample);
  const rawTitle =
    metaByKey.get("og:title") ||
    metaByKey.get("twitter:title") ||
    titleTagMatch?.[1];

  const rawDesc =
    metaByKey.get("og:description") ||
    metaByKey.get("twitter:description") ||
    metaByKey.get("description");

  const rawSiteName = metaByKey.get("og:site_name");

  const rawImage =
    metaByKey.get("og:image:secure_url") ||
    metaByKey.get("og:image") ||
    metaByKey.get("twitter:image") ||
    metaByKey.get("twitter:image:src");

  let bestIcon: string | undefined;
  const linkRe = /<link\b[^>]*>/gi;
  while ((m = linkRe.exec(sample)) !== null) {
    const attrs = parseTagAttributes(m[0]);
    const rel = (attrs.rel || "").toLowerCase();
    if (
      attrs.href &&
      (/\bicon\b/.test(rel) || rel.includes("apple-touch-icon"))
    ) {
      const resolved = resolveSafeResourceUrl(attrs.href, effectiveBase);
      if (resolved) {
        bestIcon = resolved;
        if (rel === "icon" || rel === "shortcut icon") {
          break;
        }
      }
    }
  }

  const resolvedTitle = cleanText(rawTitle, 180) || fallback.title;
  const resolvedDesc = cleanText(rawDesc, 280);
  const resolvedSiteName = cleanText(rawSiteName, 60) || fallback.siteName;
  const resolvedImage =
    resolveSafeResourceUrl(rawImage, effectiveBase) || fallback.image;
  const resolvedFavicon = bestIcon || fallback.favicon;

  return {
    url: fallback.url,
    title: resolvedTitle,
    description: resolvedDesc,
    image: resolvedImage,
    favicon: resolvedFavicon,
    siteName: resolvedSiteName,
    embedUrl: fallback.embedUrl,
    embedKind: fallback.embedKind,
  };
}
