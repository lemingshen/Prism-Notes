import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@rspress/core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isProd = process.env.NODE_ENV === "production";
const base = process.env.RSPRESS_BASE ?? (isProd ? "/Prism-Notes/" : "/");

const rootPkgPath = path.resolve(__dirname, "..", "package.json");
const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, "utf8")) as {
  version?: string;
};
const prismNotesVersion = String(rootPkg.version ?? "1.0.0").trim();

const imagesDir = path.join(__dirname, "docs", "public", "images");
const videosDir = path.join(__dirname, "docs", "public", "videos");
const MEDIA_EXT_RE = /\.(png|jpe?g|webp|gif|avif|mp4|webm|mov)$/i;

function scanPublicMedia(dir: string, urlPrefix: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => MEDIA_EXT_RE.test(name))
    .sort()
    .map((name) => `${urlPrefix}/${name}`);
}

const availableMedia = [
  ...scanPublicMedia(videosDir, "/videos"),
  ...scanPublicMedia(imagesDir, "/images"),
];

export default defineConfig({
  root: path.join(__dirname, "docs"),
  base,
  lang: "en",
  title: "Prism Notes",
  description:
    "Enhanced Markdown note editor, template pool, Typora-style standalone window, and bidirectional PDF annotation linking for Zotero 7–10.",
  icon: "/favicon.svg",
  logo: "/logo.svg",
  logoText: "Prism Notes",
  themeDir: path.join(__dirname, "theme"),
  globalStyles: path.join(__dirname, "styles", "custom.css"),
  mediumZoom: true,
  sitemap: {
    siteUrl: "https://lemingshen.github.io/Prism-Notes",
  },
  head: [
    ["meta", { name: "theme-color", content: "#4072E5" }],
    [
      "meta",
      {
        property: "og:title",
        content: "Prism Notes — Modern Markdown Workspace for Zotero",
      },
    ],
    [
      "meta",
      {
        property: "og:description",
        content:
          "Typora-style Live Markdown editor, Notion-like block handles, template gallery, detached outline window, bidirectional PDF annotation linking, clean Markdown/HTML/PDF export, and 100% lossless Zotero & WebDAV sync.",
      },
    ],
  ],
  locales: [
    {
      lang: "en",
      label: "English (US)",
      title: "Prism Notes",
      description:
        "Modern Markdown workspace, template pool, standalone outline window, and PDF annotation linking for Zotero 7–10.",
    },
    {
      lang: "en-GB",
      label: "English (UK)",
      title: "Prism Notes",
      description:
        "Modern Markdown workspace, template pool, standalone outline window, and PDF annotation linking for Zotero 7–10.",
    },
    {
      lang: "zh-CN",
      label: "简体中文",
      title: "Prism Notes",
      description:
        "适用于 Zotero 7–10 的 Typora 风格实时 Markdown 笔记编辑器、模板市场、独立大纲窗口与 PDF 批注双向跳转插件。",
    },
    {
      lang: "zh-TW",
      label: "繁體中文",
      title: "Prism Notes",
      description:
        "適用於 Zotero 7–10 的 Typora 風格即時 Markdown 筆記編輯器、範本市集、獨立大綱視窗與 PDF 註解雙向跳轉外掛。",
    },
    {
      lang: "ja-JP",
      label: "日本語",
      title: "Prism Notes",
      description:
        "Zotero 7–10 向けの Typora 風ライブ Markdown エディター、テンプレートギャラリー、独立アウトラインウィンドウ、PDF 注釈双方向リンク。",
    },
    {
      lang: "ko-KR",
      label: "한국어",
      title: "Prism Notes",
      description:
        "Zotero 7–10을 위한 Typora 스타일 실시간 Markdown 편집기, 템플릿 갤러리, 독립 개요 창 및 양방향 PDF 주석 링크.",
    },
  ],
  themeConfig: {
    darkMode: true,
    enableContentAnimation: true,
    enableAppearanceAnimation: true,
    enableScrollToTop: true,
    socialLinks: [
      {
        icon: "github",
        mode: "link",
        content: "https://github.com/lemingshen/Prism-Notes",
      },
    ],
    footer: {
      message:
        'MIT Licensed · Built for Zotero 7–10 Researchers · <a href="https://github.com/lemingshen/Prism-Notes" target="_blank" rel="noreferrer">GitHub</a> · <a href="https://buymeacoffee.com/lemingshen" target="_blank" rel="noreferrer">Buy Me a Coffee</a> · <a href="https://afdian.com/a/jamesleming?utm_source=copylink&utm_medium=link" target="_blank" rel="noreferrer">Aifadian (爱发电)</a>',
    },
    editLink: {
      docRepoBaseUrl:
        "https://github.com/lemingshen/Prism-Notes/tree/main/docs/docs",
    },
  },
  builderConfig: {
    source: {
      define: {
        __PRISM_NOTES_VERSION__: JSON.stringify(prismNotesVersion),
        __PRISM_NOTES_DOC_MEDIA__: JSON.stringify(availableMedia),
      },
    },
  },
});
