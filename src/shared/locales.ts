/**
 * Multi-language catalog metadata, BCP-47 locale normalization, and pure
 * offline vector flag rendering for Prism Notes (en-US, en-GB, zh-CN, zh-TW,
 * ja-JP, ko-KR, plus Auto / Follow Zotero).
 *
 * Uses DOM `createElementNS` exclusively (no `innerHTML`, zero external URLs)
 * so flags render crisply across macOS, Windows (where color flag emojis are
 * missing), Linux, and sandboxed `<iframe type="content">` surfaces.
 */

export const SUPPORTED_LOCALES = [
  "en-US",
  "en-GB",
  "zh-CN",
  "zh-TW",
  "ja-JP",
  "ko-KR",
] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];
export type LocalePreference = "auto" | SupportedLocale;

export interface LocaleMetadata {
  code: SupportedLocale;
  flagEmoji: string;
  nativeName: string;
  englishName: string;
  shortLabel: string;
}

export const LOCALE_METADATA: readonly LocaleMetadata[] = Object.freeze([
  {
    code: "en-US",
    flagEmoji: "🇺🇸",
    nativeName: "English (US)",
    englishName: "English (United States)",
    shortLabel: "EN-US",
  },
  {
    code: "en-GB",
    flagEmoji: "🇬🇧",
    nativeName: "English (UK)",
    englishName: "English (United Kingdom)",
    shortLabel: "EN-GB",
  },
  {
    code: "zh-CN",
    flagEmoji: "🇨🇳",
    nativeName: "简体中文",
    englishName: "Chinese (Simplified)",
    shortLabel: "简中",
  },
  {
    code: "zh-TW",
    flagEmoji: "🇭🇰",
    nativeName: "繁體中文",
    englishName: "Chinese (Traditional)",
    shortLabel: "繁中",
  },
  {
    code: "ja-JP",
    flagEmoji: "🇯🇵",
    nativeName: "日本語",
    englishName: "Japanese",
    shortLabel: "日本語",
  },
  {
    code: "ko-KR",
    flagEmoji: "🇰🇷",
    nativeName: "한국어",
    englishName: "Korean",
    shortLabel: "한국어",
  },
]);

export const AUTO_LOCALE_FLAG_EMOJI = "🌐";

const LOCALE_META_MAP: Readonly<Record<SupportedLocale, LocaleMetadata>> =
  Object.freeze(
    LOCALE_METADATA.reduce(
      (acc, entry) => {
        acc[entry.code] = entry;
        return acc;
      },
      {} as Record<SupportedLocale, LocaleMetadata>,
    ),
  );

export function getLocaleMetadata(code: SupportedLocale): LocaleMetadata {
  return LOCALE_META_MAP[code];
}

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return (
    typeof value === "string" &&
    (SUPPORTED_LOCALES as readonly string[]).includes(value)
  );
}

/**
 * Normalizes any BCP-47 locale tag (`en-US`, `en-GB`, `en-AU`, `zh-CN`,
 * `zh-Hans`, `zh-TW`, `zh-HK`, `zh-Hant`, `ja`, `ja-JP`, `ko`, `ko-KR`, etc.)
 * onto one of Prism Notes' 6 shipped locales.
 */
export function normalizeSupportedLocale(
  rawLocale?: string | null,
): SupportedLocale {
  const normalized = (rawLocale ?? "").trim().toLowerCase().replace(/_/g, "-");
  if (!normalized) {
    return "en-US";
  }

  if (
    normalized === "en-gb" ||
    normalized === "en-uk" ||
    normalized === "en-au" ||
    normalized === "en-nz" ||
    normalized === "en-ie" ||
    normalized === "en-za"
  ) {
    return "en-GB";
  }

  if (
    normalized === "zh-tw" ||
    normalized === "zh-hk" ||
    normalized === "zh-mo" ||
    normalized.startsWith("zh-hant")
  ) {
    return "zh-TW";
  }

  if (normalized === "zh" || normalized.startsWith("zh-")) {
    return "zh-CN";
  }

  if (normalized === "ja" || normalized.startsWith("ja-")) {
    return "ja-JP";
  }

  if (normalized === "ko" || normalized.startsWith("ko-")) {
    return "ko-KR";
  }

  return "en-US";
}

/**
 * Parses a stored `pluginLocale` preference string safely into `"auto"` or a
 * validated `SupportedLocale`.
 */
export function normalizeLocalePreference(
  raw?: string | null,
): LocalePreference {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || trimmed.toLowerCase() === "auto") {
    return "auto";
  }
  const lower = trimmed.toLowerCase().replace(/_/g, "-");
  for (const code of SUPPORTED_LOCALES) {
    if (code.toLowerCase() === lower) {
      return code;
    }
  }
  return "auto";
}

/**
 * Formats a locale choice with its flag emoji for native XUL menus or plain text.
 */
export function formatLocaleMenuLabel(code: SupportedLocale): string {
  const meta = getLocaleMetadata(code);
  return `${meta.flagEmoji} ${meta.nativeName}`;
}

const SVG_NS = "http://www.w3.org/2000/svg";
let flagClipSeq = 0;

function svgEl(
  doc: Document,
  tag: string,
  attrs: Record<string, string>,
): Element {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

function appendChildren(parent: Element, children: readonly Element[]): void {
  for (const child of children) {
    parent.appendChild(child);
  }
}

function buildFivePointStarPoints(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
): string {
  const pts: string[] = [];
  for (let i = 0; i < 10; i += 1) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? outerR : innerR;
    pts.push(
      `${(cx + Math.cos(angle) * r).toFixed(2)},${(cy + Math.sin(angle) * r).toFixed(2)}`,
    );
  }
  return pts.join(" ");
}

/**
 * Renders a crisp offline vector flag SVG (`28x20` viewBox, rounded corners,
 * hairline frame) for any of the 6 supported locales or `"auto"` (globe icon).
 */
export function createLocaleFlagSvg(
  doc: Document,
  locale: LocalePreference,
  width = 22,
  height = 16,
): Element {
  const svg = svgEl(doc, "svg", {
    viewBox: "0 0 28 20",
    width: String(width),
    height: String(height),
    "aria-hidden": "true",
    class: `prism-locale-flag prism-locale-flag-${locale}`,
  });

  if (locale === "auto") {
    appendChildren(svg, [
      svgEl(doc, "rect", {
        x: "0.75",
        y: "0.75",
        width: "26.5",
        height: "18.5",
        rx: "3",
        fill: "currentColor",
        "fill-opacity": "0.08",
        stroke: "currentColor",
        "stroke-opacity": "0.28",
        "stroke-width": "1",
      }),
      svgEl(doc, "circle", {
        cx: "14",
        cy: "10",
        r: "6.4",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "1.35",
      }),
      svgEl(doc, "ellipse", {
        cx: "14",
        cy: "10",
        rx: "3.1",
        ry: "6.4",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "1.2",
      }),
      svgEl(doc, "line", {
        x1: "7.8",
        y1: "10",
        x2: "20.2",
        y2: "10",
        stroke: "currentColor",
        "stroke-width": "1.2",
      }),
      svgEl(doc, "path", {
        d: "M9.1 6.7c1.4.8 3.1 1.2 4.9 1.2s3.5-.4 4.9-1.2M9.1 13.3c1.4-.8 3.1-1.2 4.9-1.2s3.5.4 4.9 1.2",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "1.05",
      }),
    ]);
    return svg;
  }

  flagClipSeq += 1;
  const clipId = `prism-flag-clip-${locale}-${flagClipSeq}`;
  const defs = svgEl(doc, "defs", {});
  const clipPath = svgEl(doc, "clipPath", { id: clipId });
  clipPath.appendChild(
    svgEl(doc, "rect", {
      x: "0",
      y: "0",
      width: "28",
      height: "20",
      rx: "2.6",
    }),
  );
  defs.appendChild(clipPath);
  svg.appendChild(defs);

  const g = svgEl(doc, "g", { "clip-path": `url(#${clipId})` });

  switch (locale) {
    case "en-US": {
      g.appendChild(
        svgEl(doc, "rect", {
          x: "0",
          y: "0",
          width: "28",
          height: "20",
          fill: "#FFFFFF",
        }),
      );
      const stripeH = 20 / 13;
      for (let i = 0; i < 13; i += 2) {
        g.appendChild(
          svgEl(doc, "rect", {
            x: "0",
            y: (i * stripeH).toFixed(2),
            width: "28",
            height: (stripeH + 0.05).toFixed(2),
            fill: "#B22234",
          }),
        );
      }
      g.appendChild(
        svgEl(doc, "rect", {
          x: "0",
          y: "0",
          width: "12.4",
          height: (7 * stripeH).toFixed(2),
          fill: "#3C3B6E",
        }),
      );
      // Clean staggered star dots
      for (let row = 0; row < 4; row += 1) {
        const y = 1.9 + row * 2.3;
        const cols = row % 2 === 0 ? 4 : 3;
        const startX = row % 2 === 0 ? 1.8 : 3.2;
        for (let col = 0; col < cols; col += 1) {
          g.appendChild(
            svgEl(doc, "circle", {
              cx: (startX + col * 2.9).toFixed(2),
              cy: y.toFixed(2),
              r: "0.62",
              fill: "#FFFFFF",
            }),
          );
        }
      }
      break;
    }

    case "en-GB": {
      appendChildren(g, [
        svgEl(doc, "rect", {
          x: "0",
          y: "0",
          width: "28",
          height: "20",
          fill: "#012169",
        }),
        // White diagonal saltires
        svgEl(doc, "path", {
          d: "M0,0 L28,20 M28,0 L0,20",
          stroke: "#FFFFFF",
          "stroke-width": "3.8",
        }),
        // Red diagonal saltires
        svgEl(doc, "path", {
          d: "M0,0 L28,20 M28,0 L0,20",
          stroke: "#C8102E",
          "stroke-width": "1.6",
        }),
        // White cross of St George
        svgEl(doc, "path", {
          d: "M14,0 L14,20 M0,10 L28,10",
          stroke: "#FFFFFF",
          "stroke-width": "6",
        }),
        // Red cross of St George
        svgEl(doc, "path", {
          d: "M14,0 L14,20 M0,10 L28,10",
          stroke: "#C8102E",
          "stroke-width": "3.4",
        }),
      ]);
      break;
    }

    case "zh-CN": {
      appendChildren(g, [
        svgEl(doc, "rect", {
          x: "0",
          y: "0",
          width: "28",
          height: "20",
          fill: "#DE2910",
        }),
        svgEl(doc, "polygon", {
          points: buildFivePointStarPoints(5.6, 5.4, 2.9, 1.15),
          fill: "#FFDE00",
        }),
        svgEl(doc, "polygon", {
          points: buildFivePointStarPoints(10.6, 2.3, 1.0, 0.42),
          fill: "#FFDE00",
        }),
        svgEl(doc, "polygon", {
          points: buildFivePointStarPoints(12.2, 4.4, 1.0, 0.42),
          fill: "#FFDE00",
        }),
        svgEl(doc, "polygon", {
          points: buildFivePointStarPoints(12.2, 7.1, 1.0, 0.42),
          fill: "#FFDE00",
        }),
        svgEl(doc, "polygon", {
          points: buildFivePointStarPoints(10.5, 9.2, 1.0, 0.42),
          fill: "#FFDE00",
        }),
      ]);
      break;
    }

    case "zh-TW": {
      // Hong Kong SAR flag (crimson field with stylized 5-petal white Bauhinia)
      g.appendChild(
        svgEl(doc, "rect", {
          x: "0",
          y: "0",
          width: "28",
          height: "20",
          fill: "#DE2910",
        }),
      );
      for (let i = 0; i < 5; i += 1) {
        const petalGroup = svgEl(doc, "g", {
          transform: `rotate(${i * 72} 14 10)`,
        });
        appendChildren(petalGroup, [
          svgEl(doc, "path", {
            d: "M 14 10 C 11.7 8.1 11.9 4.7 14.35 3.6 C 16.4 4.65 16.1 8.05 14 10 Z",
            fill: "#FFFFFF",
          }),
          svgEl(doc, "path", {
            d: "M 14 9.5 Q 13.5 7.4 14.15 6.0",
            fill: "none",
            stroke: "#DE2910",
            "stroke-width": "0.42",
            "stroke-linecap": "round",
          }),
          svgEl(doc, "circle", {
            cx: "14.18",
            cy: "5.75",
            r: "0.52",
            fill: "#DE2910",
          }),
        ]);
        g.appendChild(petalGroup);
      }
      g.appendChild(
        svgEl(doc, "circle", {
          cx: "14",
          cy: "10",
          r: "0.48",
          fill: "#DE2910",
        }),
      );
      break;
    }

    case "ja-JP": {
      appendChildren(g, [
        svgEl(doc, "rect", {
          x: "0",
          y: "0",
          width: "28",
          height: "20",
          fill: "#FFFFFF",
        }),
        svgEl(doc, "circle", {
          cx: "14",
          cy: "10",
          r: "5.2",
          fill: "#BC002D",
        }),
      ]);
      break;
    }

    case "ko-KR": {
      const trigrams = svgEl(doc, "g", {
        stroke: "#111111",
        "stroke-width": "1.05",
        "stroke-linecap": "butt",
      });
      // Top-left (Geon: 3 solid)
      appendChildren(trigrams, [
        svgEl(doc, "line", { x1: "4.2", y1: "5.2", x2: "7.2", y2: "2.6" }),
        svgEl(doc, "line", { x1: "5.2", y1: "6.3", x2: "8.2", y2: "3.7" }),
        svgEl(doc, "line", { x1: "6.2", y1: "7.4", x2: "9.2", y2: "4.8" }),
        // Bottom-right (Gon: 3 broken)
        svgEl(doc, "line", {
          x1: "18.8",
          y1: "15.2",
          x2: "21.8",
          y2: "12.6",
          "stroke-dasharray": "1.7 0.7",
        }),
        svgEl(doc, "line", {
          x1: "19.8",
          y1: "16.3",
          x2: "22.8",
          y2: "13.7",
          "stroke-dasharray": "1.7 0.7",
        }),
        svgEl(doc, "line", {
          x1: "20.8",
          y1: "17.4",
          x2: "23.8",
          y2: "14.8",
          "stroke-dasharray": "1.7 0.7",
        }),
        // Top-right (Gam)
        svgEl(doc, "line", {
          x1: "20.8",
          y1: "2.6",
          x2: "23.8",
          y2: "5.2",
          "stroke-dasharray": "1.7 0.7",
        }),
        svgEl(doc, "line", { x1: "19.8", y1: "3.7", x2: "22.8", y2: "6.3" }),
        svgEl(doc, "line", {
          x1: "18.8",
          y1: "4.8",
          x2: "21.8",
          y2: "7.4",
          "stroke-dasharray": "1.7 0.7",
        }),
        // Bottom-left (Ri)
        svgEl(doc, "line", { x1: "6.2", y1: "12.6", x2: "9.2", y2: "15.2" }),
        svgEl(doc, "line", {
          x1: "5.2",
          y1: "13.7",
          x2: "8.2",
          y2: "16.3",
          "stroke-dasharray": "1.7 0.7",
        }),
        svgEl(doc, "line", { x1: "4.2", y1: "14.8", x2: "7.2", y2: "17.4" }),
      ]);
      appendChildren(g, [
        svgEl(doc, "rect", {
          x: "0",
          y: "0",
          width: "28",
          height: "20",
          fill: "#FFFFFF",
        }),
        // Taegeuk red/blue yin-yang circle
        svgEl(doc, "circle", { cx: "14", cy: "10", r: "4.6", fill: "#0047A0" }),
        svgEl(doc, "path", {
          d: "M 9.4 10 A 4.6 4.6 0 0 1 18.6 10 A 2.3 2.3 0 0 1 14 10 A 2.3 2.3 0 0 0 9.4 10 Z",
          fill: "#CD2E3A",
        }),
        trigrams,
      ]);
      break;
    }
  }

  svg.appendChild(g);
  // Subtle hairline frame so light-colored flags (Japan / Korea) have crisp edges on Light theme
  svg.appendChild(
    svgEl(doc, "rect", {
      x: "0.4",
      y: "0.4",
      width: "27.2",
      height: "19.2",
      rx: "2.4",
      fill: "none",
      stroke: "currentColor",
      "stroke-opacity": "0.18",
      "stroke-width": "0.8",
    }),
  );

  return svg;
}
