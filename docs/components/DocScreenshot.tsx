import { useDark, withBase } from "@rspress/core/runtime";
import type { JSX, ReactNode } from "react";

declare const __PRISM_NOTES_DOC_MEDIA__: string[];

const VIDEO_EXTS = ["mp4", "webm", "mov"] as const;
const IMAGE_EXTS = ["png", "webp", "jpg", "jpeg", "gif", "avif"] as const;
const MEDIA_DIRS = ["/videos", "/images"] as const;

interface ResolvedMedia {
  kind: "video" | "image";
  src: string;
  poster?: string;
}

function findPath(
  fileSet: Set<string>,
  baseName: string,
  exts: readonly string[],
): string | null {
  for (const dir of MEDIA_DIRS) {
    for (const ext of exts) {
      const candidate = `${dir}/${baseName}.${ext}`;
      if (fileSet.has(candidate)) return candidate;
    }
  }
  return null;
}

export function findAvailableMedia(
  name: string,
  dark: boolean,
): ResolvedMedia | null {
  const files =
    typeof __PRISM_NOTES_DOC_MEDIA__ !== "undefined"
      ? __PRISM_NOTES_DOC_MEDIA__
      : [];
  if (!Array.isArray(files) || files.length === 0) return null;
  const fileSet = new Set(files);

  const poster =
    (dark ? findPath(fileSet, `${name}-dark`, IMAGE_EXTS) : null) ??
    findPath(fileSet, name, IMAGE_EXTS) ??
    undefined;

  const video =
    (dark ? findPath(fileSet, `${name}-dark`, VIDEO_EXTS) : null) ??
    findPath(fileSet, name, VIDEO_EXTS);
  if (video) {
    return { kind: "video", src: video, poster };
  }

  if (poster) {
    return { kind: "image", src: poster };
  }

  return null;
}

export interface DocScreenshotProps {
  /** Base filename inside `docs/docs/public/images/` or `docs/docs/public/videos/` without extension. */
  name: string;
  /** Short title shown in the window chrome. */
  title: string;
  /** Descriptive caption shown below the frame and used as alt/aria text. */
  caption: string;
  /** Helpful guidance describing what to capture if using placeholder mode. */
  hint?: string;
  /** Set true on the homepage hero preview for taller elevation. */
  hero?: boolean;
  /** Set true to indicate this slot supports video demos too. */
  allowVideo?: boolean;
  /** Hide caption underneath when embedded inside a split card. */
  compact?: boolean;
  /** Optional rich interactive UI mockup rendered whenever no real screenshot file is present yet. */
  fallbackVisual?: ReactNode;
}

export function DocScreenshot({
  name,
  title,
  caption,
  hint,
  hero = false,
  allowVideo = false,
  compact = false,
  fallbackVisual,
}: DocScreenshotProps): JSX.Element {
  const dark = useDark();
  const resolved = findAvailableMedia(name, dark);

  return (
    <figure
      className={`prism-shot-figure${hero ? " is-hero" : ""}${compact ? " is-compact" : ""}`}
    >
      <div className="prism-shot-frame">
        <div className="prism-shot-chrome" aria-hidden="true">
          <span className="prism-shot-dots">
            <span className="prism-shot-dot" />
            <span className="prism-shot-dot" />
            <span className="prism-shot-dot" />
          </span>
          <span className="prism-shot-chrome-title">{title}</span>
          <span className="prism-shot-chrome-spacer" />
        </div>

        {resolved?.kind === "video" ? (
          <video
            className="prism-shot-video"
            src={withBase(resolved.src)}
            poster={resolved.poster ? withBase(resolved.poster) : undefined}
            autoPlay
            muted
            loop
            playsInline
            disablePictureInPicture
            disableRemotePlayback
            aria-label={caption}
          />
        ) : resolved?.kind === "image" ? (
          <img
            className="prism-shot-img"
            src={withBase(resolved.src)}
            alt={caption}
            loading={hero ? "eager" : "lazy"}
          />
        ) : fallbackVisual ? (
          <div
            className="prism-shot-mockup-host"
            role="img"
            aria-label={caption}
          >
            {fallbackVisual}
          </div>
        ) : (
          <div
            className="prism-shot-placeholder"
            role="img"
            aria-label={caption}
          >
            <div className="prism-shot-ph-icon" aria-hidden="true">
              {allowVideo ? (
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                  <rect
                    x="3"
                    y="4.5"
                    width="18"
                    height="15"
                    rx="2.5"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  />
                  <path
                    d="M10.2 9.2L15.2 12L10.2 14.8V9.2Z"
                    fill="currentColor"
                  />
                </svg>
              ) : (
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                  <rect
                    x="3"
                    y="4.5"
                    width="18"
                    height="15"
                    rx="2.5"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  />
                  <circle cx="8.5" cy="9.5" r="1.5" fill="currentColor" />
                  <path
                    d="M5 17l4.5-4.5 3.2 3.2 2.4-2.4L19 17"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </div>
            <div className="prism-shot-ph-title">{title}</div>
            {hint ? <div className="prism-shot-ph-hint">{hint}</div> : null}
            <div className="prism-shot-ph-path">
              docs/docs/public/images/{name}.png
            </div>
          </div>
        )}
      </div>
      {!compact && caption ? (
        <figcaption className="prism-shot-caption">{caption}</figcaption>
      ) : null}
    </figure>
  );
}
