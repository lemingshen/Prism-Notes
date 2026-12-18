import type { JSX } from "react";

export type DocLang = "en" | "en-GB" | "zh-CN" | "zh-TW" | "ja-JP" | "ko-KR";

export interface DocLocaleMeta {
  lang: DocLang;
  label: string;
  shortLabel: string;
  path: string;
}

export const DOC_LOCALES: readonly DocLocaleMeta[] = [
  { lang: "en", label: "English (US)", shortLabel: "EN-US", path: "/" },
  {
    lang: "en-GB",
    label: "English (UK)",
    shortLabel: "EN-GB",
    path: "/en-GB/",
  },
  { lang: "zh-CN", label: "简体中文", shortLabel: "简中", path: "/zh-CN/" },
  { lang: "zh-TW", label: "繁體中文", shortLabel: "繁中", path: "/zh-TW/" },
  { lang: "ja-JP", label: "日本語", shortLabel: "日本語", path: "/ja-JP/" },
  { lang: "ko-KR", label: "한국어", shortLabel: "한국어", path: "/ko-KR/" },
];

/**
 * Crisp inline SVG flags for all 6 Prism Notes languages so every flag renders
 * identically across macOS, Windows, and Linux in both Light and Dark themes.
 */
export function DocFlagIcon({
  lang,
  width = 18,
  height = 12,
}: {
  lang: DocLang;
  width?: number;
  height?: number;
}): JSX.Element {
  switch (lang) {
    case "en":
      return (
        <svg
          className="prism-flag-svg"
          width={width}
          height={height}
          viewBox="0 0 18 12"
          aria-hidden="true"
        >
          <rect width="18" height="12" rx="2" fill="#ffffff" />
          <rect y="0" width="18" height="1.09" fill="#b22234" />
          <rect y="2.18" width="18" height="1.09" fill="#b22234" />
          <rect y="4.36" width="18" height="1.09" fill="#b22234" />
          <rect y="6.55" width="18" height="1.09" fill="#b22234" />
          <rect y="8.73" width="18" height="1.09" fill="#b22234" />
          <rect y="10.91" width="18" height="1.09" fill="#b22234" />
          <rect width="8.2" height="6.55" rx="0.5" fill="#3c3b6e" />
          <g fill="#ffffff">
            <circle cx="1.6" cy="1.35" r="0.48" />
            <circle cx="3.3" cy="1.35" r="0.48" />
            <circle cx="5.0" cy="1.35" r="0.48" />
            <circle cx="6.7" cy="1.35" r="0.48" />
            <circle cx="2.45" cy="2.65" r="0.48" />
            <circle cx="4.15" cy="2.65" r="0.48" />
            <circle cx="5.85" cy="2.65" r="0.48" />
            <circle cx="1.6" cy="3.95" r="0.48" />
            <circle cx="3.3" cy="3.95" r="0.48" />
            <circle cx="5.0" cy="3.95" r="0.48" />
            <circle cx="6.7" cy="3.95" r="0.48" />
            <circle cx="2.45" cy="5.25" r="0.48" />
            <circle cx="4.15" cy="5.25" r="0.48" />
            <circle cx="5.85" cy="5.25" r="0.48" />
          </g>
        </svg>
      );

    case "en-GB":
      return (
        <svg
          className="prism-flag-svg"
          width={width}
          height={height}
          viewBox="0 0 18 12"
          aria-hidden="true"
        >
          <rect width="18" height="12" rx="2" fill="#012169" />
          <path
            d="M0,0 L18,12 M18,0 L0,12"
            stroke="#ffffff"
            strokeWidth="2.4"
          />
          <path
            d="M0,0 L18,12 M18,0 L0,12"
            stroke="#c8102e"
            strokeWidth="1.05"
          />
          <path d="M9,0 L9,12 M0,6 L18,6" stroke="#ffffff" strokeWidth="3.8" />
          <path d="M9,0 L9,12 M0,6 L18,6" stroke="#c8102e" strokeWidth="2.1" />
        </svg>
      );

    case "zh-CN":
      return (
        <svg
          className="prism-flag-svg"
          width={width}
          height={height}
          viewBox="0 0 18 12"
          aria-hidden="true"
        >
          <rect width="18" height="12" rx="2" fill="#de2910" />
          <polygon
            fill="#ffde00"
            points="3.4,1.65 3.85,3.05 5.3,3.05 4.12,3.9 4.57,5.3 3.4,4.45 2.23,5.3 2.68,3.9 1.5,3.05 2.95,3.05"
          />
          <g fill="#ffde00">
            <circle cx="6.5" cy="1.8" r="0.52" />
            <circle cx="7.45" cy="3.05" r="0.52" />
            <circle cx="7.45" cy="4.65" r="0.52" />
            <circle cx="6.5" cy="5.85" r="0.52" />
          </g>
        </svg>
      );

    case "zh-TW":
      return (
        <svg
          className="prism-flag-svg"
          width={width}
          height={height}
          viewBox="0 0 18 12"
          aria-hidden="true"
        >
          <rect width="18" height="12" rx="2" fill="#de2910" />
          {[0, 72, 144, 216, 288].map((deg) => (
            <g key={deg} transform={`rotate(${deg} 9 6)`}>
              <path
                d="M9 6 C7.65 4.85 7.8 2.8 9.22 2.15 C10.48 2.78 10.28 4.85 9 6 Z"
                fill="#ffffff"
              />
              <circle cx="9.08" cy="3.55" r="0.34" fill="#de2910" />
            </g>
          ))}
          <circle cx="9" cy="6" r="0.32" fill="#de2910" />
        </svg>
      );

    case "ja-JP":
      return (
        <svg
          className="prism-flag-svg"
          width={width}
          height={height}
          viewBox="0 0 18 12"
          aria-hidden="true"
        >
          <rect width="18" height="12" rx="2" fill="#ffffff" />
          <circle cx="9" cy="6" r="3.4" fill="#bc002d" />
        </svg>
      );

    case "ko-KR":
      return (
        <svg
          className="prism-flag-svg"
          width={width}
          height={height}
          viewBox="0 0 18 12"
          aria-hidden="true"
        >
          <rect width="18" height="12" rx="2" fill="#ffffff" />
          <g stroke="#111111" strokeWidth="0.65">
            <line x1="2.4" y1="3.4" x2="4.4" y2="1.7" />
            <line x1="3.0" y1="4.1" x2="5.0" y2="2.4" />
            <line x1="13.6" y1="1.7" x2="15.6" y2="3.4" />
            <line x1="13.0" y1="2.4" x2="15.0" y2="4.1" />
            <line x1="2.4" y1="8.6" x2="4.4" y2="10.3" />
            <line x1="3.0" y1="7.9" x2="5.0" y2="9.6" />
            <line x1="13.6" y1="10.3" x2="15.6" y2="8.6" />
            <line x1="13.0" y1="9.6" x2="15.0" y2="7.9" />
          </g>
          <circle cx="9" cy="6" r="2.75" fill="#cd2e3a" />
          <path
            d="M6.25,6 A2.75,2.75 0 0,0 11.75,6 A1.375,1.375 0 0,1 9,6 A1.375,1.375 0 0,0 6.25,6 Z"
            fill="#0047a0"
          />
        </svg>
      );
  }
}
