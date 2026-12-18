import { useDark, withBase } from "@rspress/core/runtime";
import type { JSX } from "react";
import { useState } from "react";
import type { DocLang } from "./DocFlagIcons";
import { DocScreenshot, findAvailableMedia } from "./DocScreenshot";
import { EditorPreviewMock, type MockPreviewKind } from "./EditorPreviewMock";
import { SupportCard } from "./SupportCard";

export type HomeLang = DocLang;

type CategoryIconKind = "write" | "templates" | "workspace" | "workflow";
type FeatureIconKind =
  "markdown" | "templates" | "outline" | "pdf" | "sync" | "export";

interface StageView {
  id: string;
  label: string;
  mediaName: string;
  mockKind: MockPreviewKind;
  title: string;
  desc: string;
  link: string;
}

interface StageCategory {
  id: string;
  icon: CategoryIconKind;
  label: string;
  views: StageView[];
}

interface FeatureItem {
  icon: FeatureIconKind;
  title: string;
  desc: string;
  link: string;
}

interface StepItem {
  num: string;
  title: string;
  desc: string;
}

interface PrincipleItem {
  tag: string;
  title: string;
  desc: string;
}

interface HomeCopy {
  heroShotTitle: string;
  heroShotCaption: string;
  metaTraits: string[];
  enginesLabel: string;
  tourEyebrow: string;
  tourTitle: string;
  tourDesc: string;
  readGuideLabel: string;
  categories: StageCategory[];
  featuresEyebrow: string;
  featuresTitle: string;
  featuresDesc: string;
  features: FeatureItem[];
  quickStartEyebrow: string;
  quickStartTitle: string;
  quickStartDesc: string;
  steps: StepItem[];
  whyEyebrow: string;
  whyTitle: string;
  whyDesc: string;
  principles: PrincipleItem[];
  ctaTitle: string;
  ctaDesc: string;
  ctaPrimary: string;
  ctaSecondary: string;
  guidePrefix: string;
}

const ENGINES = [
  "CodeMirror 6",
  "KaTeX",
  "Mermaid",
  "Highlight.js",
  "DOMPurify",
  "Zotero & WebDAV Sync",
  "Mozilla Fluent (6 Locales)",
] as const;

function buildEnglishCopy(prefix: string, uk = false): HomeCopy {
  const colorWord = uk ? "colour" : "color";
  const organizeWord = uk ? "organise" : "organize";
  const customizeWord = uk ? "customise" : "customize";
  return {
    heroShotTitle: "Prism Notes — Typora-Style Markdown Workspace for Zotero",
    heroShotCaption:
      "Live Markdown rendering with KaTeX math, Mermaid diagrams, outline navigation, and bidirectional PDF highlight citations.",
    metaTraits: [
      "100% Offline",
      "Lossless Zotero & WebDAV Sync",
      "6 Languages Built In",
      "Zero Telemetry",
    ],
    enginesLabel: "POWERED BY LOCAL BUNDLED ENGINES",
    tourEyebrow: "INTERACTIVE TOUR",
    tourTitle: "Every surface crafted for serious academic writing.",
    tourDesc:
      "Switch seamlessly between Zotero's right-hand note sidebar and a full-featured Typora-style standalone window — all backed by lossless HTML + Markdown storage.",
    readGuideLabel: "Read the guide",
    categories: [
      {
        id: "write",
        icon: "write",
        label: "Write & Render",
        views: [
          {
            id: "live",
            label: "Live, Split & Source",
            mediaName: "tour-live-editor",
            mockKind: "live-editor",
            title: "Typora-style Live Markdown with KaTeX, Code & Mermaid",
            desc: "Cycle between Live Render, Split-Pane Preview, and Raw Source with Cmd/Ctrl+/. Click or select rendered prose freely without jarring raw-source flashes.",
            link: `${prefix}/guide/editor-and-rendering`,
          },
          {
            id: "blocks",
            label: "Notion Blocks & Embeds",
            mediaName: "tour-blocks-embeds",
            mockKind: "blocks-embeds",
            title: "Drag-to-reorder block handles, local images & URL cards",
            desc: "Use + and ⋮⋮ handles to insert, duplicate, or move blocks. Paste any URL to choose plain link, rich bookmark card, or sandboxed web/video embed.",
            link: `${prefix}/guide/blocks-media-and-embeds`,
          },
        ],
      },
      {
        id: "templates",
        icon: "templates",
        label: "Templates",
        views: [
          {
            id: "gallery",
            label: "Gallery & Studio",
            mediaName: "tour-template-gallery",
            mockKind: "template-gallery",
            title: "Visual Template Market Gallery & /template Quick Picker",
            desc: `Browse 30 built-in academic & engineering templates, preview them live, ${customizeWord} variables like {{title}} and {{authors}}, or save any existing note as a reusable template.`,
            link: `${prefix}/guide/templates-and-gallery`,
          },
        ],
      },
      {
        id: "workspace",
        icon: "workspace",
        label: "Standalone & PDFs",
        views: [
          {
            id: "standalone",
            label: "Standalone & Outline",
            mediaName: "tour-standalone-outline",
            mockKind: "standalone-outline",
            title:
              "Detached Typora window, live Outline & Focus/Typewriter modes",
            desc: "Pop any note into a dedicated window with a resizable Outline Sidebar, Notion-style hover TOC mini-bars in the main pane, Focus Mode (F8), and Typewriter Mode (F9).",
            link: `${prefix}/guide/standalone-and-outline`,
          },
          {
            id: "pdf",
            label: "PDF Annotations",
            mediaName: "tour-pdf-annotations",
            mockKind: "pdf-annotations",
            title: "Drag PDF highlights & area snapshots, click to jump back",
            desc: `Drop highlights or image crops from Zotero's PDF reader with preserved highlight ${colorWord}s. Click any citation badge to smoothly scroll and blink the exact annotation.`,
            link: `${prefix}/guide/pdf-annotations`,
          },
        ],
      },
      {
        id: "workflow",
        icon: "workflow",
        label: "Sync, Export & i18n",
        views: [
          {
            id: "export",
            label: "Export & Lossless Sync",
            mediaName: "tour-export-sync",
            mockKind: "export-sync",
            title: "Clean Markdown, HTML & vector PDF export + lossless sync",
            desc: "Export clean .md files with YAML frontmatter and adjacent assets/ images, self-contained HTML, or print-ready vector PDF — while syncing losslessly across Zotero & WebDAV.",
            link: `${prefix}/guide/export-and-publishing`,
          },
          {
            id: "find",
            label: "Find, Shortcuts & 6 Languages",
            mediaName: "tour-find-languages",
            mockKind: "find-languages",
            title: "Regex Find & Replace and instant 6-language switching",
            desc: "Search with Match Case, Whole Word, and Regex capture groups with single-undo Replace All, and switch live between 6 languages with vector flags.",
            link: `${prefix}/guide/shortcuts-and-find`,
          },
        ],
      },
    ],
    featuresEyebrow: "CAPABILITIES",
    featuresTitle: "Built for deep reading and manuscript drafting.",
    featuresDesc:
      "Everything you need to capture structured literature notes inside Zotero without leaving your library.",
    features: [
      {
        icon: "markdown",
        title: "Live, Split & Source Markdown",
        desc: "CodeMirror 6 editor with GFM tables, checkboxes, footnotes, KaTeX equations, Highlight.js code blocks, Mermaid diagrams, and Notion-style block handles.",
        link: `${prefix}/guide/editor-and-rendering`,
      },
      {
        icon: "templates",
        title: "Template Gallery & Dynamic Variables",
        desc: `30 curated templates, /template fuzzy picker, Save Note as Template, and Zotero metadata injection ({{title}}, {{authors}}, {{doi}}, {{cursor}}) to ${organizeWord} every reading.`,
        link: `${prefix}/guide/templates-and-gallery`,
      },
      {
        icon: "outline",
        title: "Standalone Window & Writing Modes",
        desc: "Detached Typora-style window with live Outline Sidebar, persistent multi-monitor geometry, real-time multi-window sync, Focus (F8), and Typewriter (F9) modes.",
        link: `${prefix}/guide/standalone-and-outline`,
      },
      {
        icon: "pdf",
        title: "Bidirectional PDF Annotation Linking",
        desc: `Drag text highlights and area snapshots from Zotero's PDF reader with preserved ${colorWord} borders, and click citations to jump back with blinking highlights.`,
        link: `${prefix}/guide/pdf-annotations`,
      },
      {
        icon: "sync",
        title: "Lossless Zotero & WebDAV Sync",
        desc: "Dual-payload HTML + gzip Markdown envelope stays readable on Zotero Mobile/Web while preserving exact source fidelity, WebDAV images, and conflict diffs.",
        link: `${prefix}/guide/sync-and-storage`,
      },
      {
        icon: "export",
        title: "Markdown, HTML & Vector PDF Export",
        desc: "One-click clean .md export (YAML frontmatter + assets/ folder + optional link stripping), standalone offline HTML, and vector PDF with math & diagrams.",
        link: `${prefix}/guide/export-and-publishing`,
      },
    ],
    quickStartEyebrow: "QUICK START",
    quickStartTitle: "From zero to Typora-grade notes in 60 seconds.",
    quickStartDesc:
      "No accounts, no external services, and non-destructive by default — your existing Zotero HTML notes stay completely untouched until you edit.",
    steps: [
      {
        num: "01",
        title: "Install the .xpi in Zotero",
        desc: "Download the latest release from GitHub, open Tools → Plugins → Install Plugin From File…, and restart Zotero if prompted.",
      },
      {
        num: "02",
        title: "Open any note or apply a template",
        desc: "Click any note in the sidebar, double-click to launch the standalone outline window, or type /template to insert a structured paper-reading scaffold.",
      },
      {
        num: "03",
        title: "Link PDFs, sync & export cleanly",
        desc: "Drag highlights directly from Zotero's PDF reader, sync seamlessly via Zotero/WebDAV, and export publication-ready Markdown, HTML, or PDF.",
      },
    ],
    whyEyebrow: "ARCHITECTURE & TRUST",
    whyTitle: "Engineered for security, speed, and zero lock-in.",
    whyDesc:
      "Every architectural choice protects your research library and keeps Zotero fast.",
    principles: [
      {
        tag: "SANDBOXED SECURITY",
        title: "Strict iframe isolation & DOMPurify",
        desc: "All editor UI runs inside an unprivileged sandboxed iframe with strict CSP and DOMPurify sanitization — never exposing XPCOM or Zotero internals to rendered note content.",
      },
      {
        tag: "ZERO LOCK-IN",
        title: "Readable everywhere, even without the plugin",
        desc: "Every note saves standard Zotero HTML alongside a lossless gzipped Markdown envelope. Uninstall anytime and your notes remain intact and readable in native Zotero.",
      },
      {
        tag: "100% OFFLINE",
        title: "All engines & fonts bundled locally",
        desc: "CodeMirror 6, KaTeX fonts, Mermaid, Highlight.js grammars, and all 6 Fluent language packs live inside the .xpi — works identically on flights and air-gapped machines.",
      },
      {
        tag: "6-LANGUAGE NATIVE UI",
        title: "Instant switching with vector flags",
        desc: "Shipped with en-US, en-GB, zh-CN, zh-TW, ja-JP, and ko-KR Mozilla Fluent catalogs. Switch live from Settings or Tools → Prism Notes Language without restarting Zotero.",
      },
    ],
    ctaTitle: "Ready to upgrade your Zotero note-taking workflow?",
    ctaDesc:
      "Explore the complete user guide or install the latest .xpi release in under a minute.",
    ctaPrimary: "Read Getting Started",
    ctaSecondary: "Download Latest .xpi",
    guidePrefix: `${prefix}/guide/getting-started`,
  };
}

const COPY: Record<HomeLang, HomeCopy> = {
  en: buildEnglishCopy("", false),
  "en-GB": buildEnglishCopy("/en-GB", true),
  "zh-CN": {
    heroShotTitle:
      "Prism Notes — Zotero 的 Typora 风格现代 Markdown 笔记工作区",
    heroShotCaption:
      "实时 Markdown 渲染、KaTeX 公式、Mermaid 图表、独立大纲窗口与 PDF 批注双向跳转。",
    metaTraits: [
      "100% 本地离线",
      "无损 Zotero 与 WebDAV 同步",
      "内置 6 国语言",
      "零遥测零锁死",
    ],
    enginesLabel: "内置全套离线专业渲染引擎",
    tourEyebrow: "交互式功能导览",
    tourTitle: "专为深度学术阅读与论文写作打造的每一处细节。",
    tourDesc:
      "在 Zotero 右侧笔记栏与 Typora 风格独立大纲窗口之间无缝切换，底层采用 HTML + 压缩 Markdown 双载荷无损存储。",
    readGuideLabel: "阅读详细文档",
    categories: [
      {
        id: "write",
        icon: "write",
        label: "编辑与渲染",
        views: [
          {
            id: "live",
            label: "实时 / 分栏 / 源码",
            mediaName: "tour-live-editor",
            mockKind: "live-editor",
            title: "Typora 风格实时渲染，内置 KaTeX、代码高亮与 Mermaid",
            desc: "使用 Cmd/Ctrl+/ 在实时渲染、分栏预览与原始源码之间一键切换；单击或划选正文保持渲染态自由复制，告别跳动闪烁。",
            link: "/zh-CN/guide/editor-and-rendering",
          },
          {
            id: "blocks",
            label: "Notion 块操作与嵌入",
            mediaName: "tour-blocks-embeds",
            mockKind: "blocks-embeds",
            title: "可视化块手柄拖拽、本地图片附件与链接书签卡片",
            desc: "悬停任意块即可通过 + 与 ⋮⋮ 插入、复制或拖拽重排；直接粘贴网址可选普通链接、书签卡片或沙箱网页/视频嵌入。",
            link: "/zh-CN/guide/blocks-media-and-embeds",
          },
        ],
      },
      {
        id: "templates",
        icon: "templates",
        label: "模板系统",
        views: [
          {
            id: "gallery",
            label: "模板市场与快捷选择器",
            mediaName: "tour-template-gallery",
            mockKind: "template-gallery",
            title: "30 内置科研模板、可视化市场与 /template 模糊检索",
            desc: "预览并一键应用文献精读、综述矩阵、康奈尔笔记、技术 RFC 等模板，支持 {{title}}、{{authors}}、{{doi}} 自动注入及任意笔记存为模板。",
            link: "/zh-CN/guide/templates-and-gallery",
          },
        ],
      },
      {
        id: "workspace",
        icon: "workspace",
        label: "独立窗口与 PDF",
        views: [
          {
            id: "standalone",
            label: "独立窗口与大纲",
            mediaName: "tour-standalone-outline",
            mockKind: "standalone-outline",
            title: "Typora 风格独立笔记窗口、实时大纲与专注/打字机模式",
            desc: "将任意笔记弹出为独立窗口，配备可调宽实时大纲栏、主窗口 Notion 悬浮目录条、专注模式（F8）与打字机模式（F9）。",
            link: "/zh-CN/guide/standalone-and-outline",
          },
          {
            id: "pdf",
            label: "PDF 批注双向跳转",
            mediaName: "tour-pdf-annotations",
            mockKind: "pdf-annotations",
            title: "拖入高亮与截图批注，点击引用平滑滚动并闪烁定位",
            desc: "从 Zotero 内置 PDF 阅读器直接拖入文本高亮与区域截图，自动保留高亮色条；点击引用角标即可丝滑跳转回原 PDF 位置。",
            link: "/zh-CN/guide/pdf-annotations",
          },
        ],
      },
      {
        id: "workflow",
        icon: "workflow",
        label: "同步、导出与多语言",
        views: [
          {
            id: "export",
            label: "导出与无损同步",
            mediaName: "tour-export-sync",
            mockKind: "export-sync",
            title: "干净的 Markdown / HTML / 矢量 PDF 导出与全端无损同步",
            desc: "一键导出带 YAML 元数据与 assets/ 图片目录的 .md、自包含离线 HTML 或印刷级矢量 PDF，原生兼容 Zotero 数据与 WebDAV 同步。",
            link: "/zh-CN/guide/export-and-publishing",
          },
          {
            id: "find",
            label: "查找替换与 6 国语言",
            mediaName: "tour-find-languages",
            mockKind: "find-languages",
            title: "正则表达式查找替换与国旗可视化 6 语言即时切换",
            desc: "支持区分大小写、全字匹配、正则捕获组与单步撤销全部替换；支持美式/英式英语、简繁中文、日语、韩语免重启秒切。",
            link: "/zh-CN/guide/shortcuts-and-find",
          },
        ],
      },
    ],
    featuresEyebrow: "核心能力",
    featuresTitle: "一站式覆盖文献精读、笔记整理与论文草稿撰写。",
    featuresDesc:
      "无需离开 Zotero，即可拥有媲美 Typora 与 Notion 的现代写作体验。",
    features: [
      {
        icon: "markdown",
        title: "实时 / 分栏 / 源码三模式",
        desc: "基于 CodeMirror 6，支持 GFM 表格、待办清单、脚注、KaTeX 数学公式、Highlight.js 代码高亮、Mermaid 图表与 Notion 块手柄。",
        link: "/zh-CN/guide/editor-and-rendering",
      },
      {
        icon: "templates",
        title: "模板市场与动态元数据变量",
        desc: "内置 30 科研模板、/template 快捷模糊搜索、任意笔记另存为模板，自动填充 {{title}}、{{authors}}、{{doi}} 与 {{cursor}}。",
        link: "/zh-CN/guide/templates-and-gallery",
      },
      {
        icon: "outline",
        title: "独立大纲窗口与写作模式",
        desc: "支持双击弹出独立窗口、记忆多屏窗口位置、多窗口实时同步、专注模式（F8）、打字机模式（F9）与主窗口悬浮目录条。",
        link: "/zh-CN/guide/standalone-and-outline",
      },
      {
        icon: "pdf",
        title: "PDF 批注拖放与双向跳转",
        desc: "拖放 PDF 高亮与区域截图批注，保留原生高亮颜色条，点击引用平滑滚动并闪烁高亮原 PDF 批注。",
        link: "/zh-CN/guide/pdf-annotations",
      },
      {
        icon: "sync",
        title: "Zotero 与 WebDAV 无损同步",
        desc: "双载荷 HTML + Gzip Markdown 信封兼容 Zotero 手机端与网页端，支持旧笔记无损预览、WebDAV 图片同步与外部冲突差异对比。",
        link: "/zh-CN/guide/sync-and-storage",
      },
      {
        icon: "export",
        title: "Markdown / HTML / PDF 导出",
        desc: "一键导出带 YAML 元数据与本地 assets/ 图片的干净 .md、离线单文件 HTML 与包含矢量数学公式和图表的 PDF。",
        link: "/zh-CN/guide/export-and-publishing",
      },
    ],
    quickStartEyebrow: "快速开始",
    quickStartTitle: "一分钟在 Zotero 中启用现代 Markdown 写作。",
    quickStartDesc:
      "无需注册账号，不依赖任何云服务；默认非破坏性兼容，您原有的 Zotero 笔记在编辑前保持原封不动。",
    steps: [
      {
        num: "01",
        title: "在 Zotero 中安装 .xpi 插件",
        desc: "从 GitHub Releases 下载最新 .xpi 文件，在 Zotero「工具 → 插件 → 从文件安装插件」中导入即可。",
      },
      {
        num: "02",
        title: "打开笔记或套用模板",
        desc: "点击任意笔记立即进入实时渲染模式，双击弹出独立大纲窗口，或输入 /template 快速插入文献阅读模板。",
      },
      {
        num: "03",
        title: "关联 PDF 批注、同步与导出",
        desc: "从 PDF 阅读器直接拖入高亮与截图，经由 Zotero/WebDAV 多端无损同步，随时导出出版级 Markdown、HTML 或 PDF。",
      },
    ],
    whyEyebrow: "架构与安全保障",
    whyTitle: "为数据安全、极致响应与零格式锁死而设计。",
    whyDesc: "每一项底层架构决策都以保护您的科研文献库为第一原则。",
    principles: [
      {
        tag: "沙箱隔离安全",
        title: "严格 iframe 沙箱与 DOMPurify 净化",
        desc: "编辑器全部运行于非特权沙箱 iframe 中并启用严格 CSP 与 DOMPurify 净化，绝不向笔记渲染内容暴露 XPCOM 或 Zotero 内部权限。",
      },
      {
        tag: "零平台锁死",
        title: "卸载插件后所有笔记依然完整可读",
        desc: "每次保存均同时写入标准 Zotero HTML 与无损压缩 Markdown 信封，即使切换回原生编辑器或在移动端查看也排版完好。",
      },
      {
        tag: "100% 离线打包",
        title: "所有字体与渲染引擎全部本地内置",
        desc: "CodeMirror 6、KaTeX 字体、Mermaid、Highlight.js 语法包与 6 国语言包全部打包在 .xpi 内，断网环境下依然 100% 满血运行。",
      },
      {
        tag: "6 国原生语言",
        title: "国旗可视化界面，免重启即时切换",
        desc: "内置美式英语、英式英语、简体中文、繁体中文、日语、韩语 Fluent 语言包，可在设置或菜单栏一键切换并即时生效。",
      },
    ],
    ctaTitle: "准备好升级您的 Zotero 笔记体验了吗？",
    ctaDesc: "浏览完整中文文档，或下载最新 .xpi 安装包立即开始使用。",
    ctaPrimary: "查看快速上手指南",
    ctaSecondary: "下载最新 .xpi",
    guidePrefix: "/zh-CN/guide/getting-started",
  },
  "zh-TW": {
    heroShotTitle:
      "Prism Notes — Zotero 的 Typora 風格現代 Markdown 筆記工作區",
    heroShotCaption:
      "即時 Markdown 算繪、KaTeX 數學公式、Mermaid 圖表、獨立大綱視窗與 PDF 註解雙向跳轉。",
    metaTraits: [
      "100% 本機離線",
      "無損 Zotero 與 WebDAV 同步",
      "內建 6 國語言",
      "零遙測零鎖定",
    ],
    enginesLabel: "內建全套離線專業算繪引擎",
    tourEyebrow: "互動式功能導覽",
    tourTitle: "專為深度學術閱讀與論文寫作打造的每一處細節。",
    tourDesc:
      "在 Zotero 右側筆記欄與 Typora 風格獨立大綱視窗之間無縫切換，底層採用 HTML + 壓縮 Markdown 雙載荷無損儲存。",
    readGuideLabel: "閱讀詳細指南",
    categories: [
      {
        id: "write",
        icon: "write",
        label: "編輯與算繪",
        views: [
          {
            id: "live",
            label: "即時 / 分割 / 原始碼",
            mediaName: "tour-live-editor",
            mockKind: "live-editor",
            title: "Typora 風格即時算繪，內建 KaTeX、程式碼高亮度與 Mermaid",
            desc: "透過 Cmd/Ctrl+/ 在即時算繪、分割預覽與原始碼之間一鍵切換；單擊或選取內文維持算繪態自由複製。",
            link: "/zh-TW/guide/editor-and-rendering",
          },
          {
            id: "blocks",
            label: "Notion 區塊操作與嵌入",
            mediaName: "tour-blocks-embeds",
            mockKind: "blocks-embeds",
            title: "視覺化區塊拖曳手把、本機圖片附件與連結書籤卡片",
            desc: "懸停任意區塊即可透過 + 與 ⋮⋮ 插入、複製或拖曳重排；貼上網址可選擇一般連結、書籤卡片或沙箱網頁/影片嵌入。",
            link: "/zh-TW/guide/blocks-media-and-embeds",
          },
        ],
      },
      {
        id: "templates",
        icon: "templates",
        label: "範本系統",
        views: [
          {
            id: "gallery",
            label: "範本市集與快捷選擇器",
            mediaName: "tour-template-gallery",
            mockKind: "template-gallery",
            title: "30 內建學術範本、視覺化市集與 /template 模糊搜尋",
            desc: "預覽並一鍵套用文獻精讀、文獻綜述矩陣、康乃爾筆記與技術 RFC 範本，支援 {{title}}、{{authors}} 自動帶入與任意筆記另存為範本。",
            link: "/zh-TW/guide/templates-and-gallery",
          },
        ],
      },
      {
        id: "workspace",
        icon: "workspace",
        label: "獨立視窗與 PDF",
        views: [
          {
            id: "standalone",
            label: "獨立視窗與大綱",
            mediaName: "tour-standalone-outline",
            mockKind: "standalone-outline",
            title: "Typora 風格獨立筆記視窗、即時大綱與專注/打字機模式",
            desc: "將任意筆記彈出為獨立視窗，配備可調寬即時大綱欄、主視窗 Notion 懸浮目錄條、專注模式（F8）與打字機模式（F9）。",
            link: "/zh-TW/guide/standalone-and-outline",
          },
          {
            id: "pdf",
            label: "PDF 註解雙向跳轉",
            mediaName: "tour-pdf-annotations",
            mockKind: "pdf-annotations",
            title: "拖入螢光標記與截圖註解，點擊引用平滑捲動並閃爍定位",
            desc: "從 Zotero 內建 PDF 閱讀器直接拖入文字標記與區域截圖，保留螢光色條；點擊引用徽章即可流暢跳回原 PDF 頁碼與標記。",
            link: "/zh-TW/guide/pdf-annotations",
          },
        ],
      },
      {
        id: "workflow",
        icon: "workflow",
        label: "同步、匯出與多語言",
        views: [
          {
            id: "export",
            label: "匯出與無損同步",
            mediaName: "tour-export-sync",
            mockKind: "export-sync",
            title: "乾淨的 Markdown / HTML / 向量 PDF 匯出與全端無損同步",
            desc: "一鍵匯出附帶 YAML 中繼資料與 assets/ 圖片資料夾的 .md、離線單檔 HTML 或印刷級向量 PDF，原生相容 Zotero 與 WebDAV 同步。",
            link: "/zh-TW/guide/export-and-publishing",
          },
          {
            id: "find",
            label: "尋找取代與 6 國語言",
            mediaName: "tour-find-languages",
            mockKind: "find-languages",
            title: "正規表示式尋找取代與國旗視覺化 6 語言即時切換",
            desc: "支援區分大小寫、全字相符、正規擷取群組與單步復原全部取代；支援美式/英式英語、簡繁中文、日語、韓語免重啟秒切。",
            link: "/zh-TW/guide/shortcuts-and-find",
          },
        ],
      },
    ],
    featuresEyebrow: "核心功能",
    featuresTitle: "一站式涵蓋文獻精讀、筆記整理與論文草稿撰寫。",
    featuresDesc:
      "無須離開 Zotero，即可擁有媲美 Typora 與 Notion 的現代寫作體驗。",
    features: [
      {
        icon: "markdown",
        title: "即時 / 分割 / 原始碼三模式",
        desc: "基於 CodeMirror 6，支援 GFM 表格、待辦清單、註腳、KaTeX 公式、Highlight.js 程式碼高亮度、Mermaid 圖表與 Notion 區塊手把。",
        link: "/zh-TW/guide/editor-and-rendering",
      },
      {
        icon: "templates",
        title: "範本市集與動態中繼資料變數",
        desc: "內建 30 學術範本、/template 快捷模糊搜尋、任意筆記另存為範本，自動填入 {{title}}、{{authors}}、{{doi}} 與 {{cursor}}。",
        link: "/zh-TW/guide/templates-and-gallery",
      },
      {
        icon: "outline",
        title: "獨立大綱視窗與寫作模式",
        desc: "支援連按兩下開啟獨立視窗、記憶多螢幕位置、多視窗即時同步、專注模式（F8）、打字機模式（F9）與主視窗懸浮目錄條。",
        link: "/zh-TW/guide/standalone-and-outline",
      },
      {
        icon: "pdf",
        title: "PDF 註解拖放與雙向跳轉",
        desc: "拖放 PDF 螢光標記與區域截圖註解，保留原生顏色條，點擊引用平滑捲動並閃爍標示原 PDF 註解。",
        link: "/zh-TW/guide/pdf-annotations",
      },
      {
        icon: "sync",
        title: "Zotero 與 WebDAV 無損同步",
        desc: "雙載荷 HTML + Gzip Markdown 信封相容 Zotero 行動端與網頁版，支援舊筆記無損檢視、WebDAV 圖片同步與衝突差異比對。",
        link: "/zh-TW/guide/sync-and-storage",
      },
      {
        icon: "export",
        title: "Markdown / HTML / PDF 匯出",
        desc: "一鍵匯出附帶 YAML 中繼資料與本機 assets/ 圖片的乾淨 .md、離線單檔 HTML 與含向量公式和圖表的 PDF。",
        link: "/zh-TW/guide/export-and-publishing",
      },
    ],
    quickStartEyebrow: "快速開始",
    quickStartTitle: "一分鐘在 Zotero 中啟用現代 Markdown 寫作。",
    quickStartDesc:
      "免註冊帳號、不依賴任何雲端服務；預設非破壞性相容，您原有的 Zotero 筆記在編輯前維持原封不動。",
    steps: [
      {
        num: "01",
        title: "在 Zotero 中安裝 .xpi 擴充套件",
        desc: "從 GitHub Releases 下載最新 .xpi 檔案，在 Zotero「工具 → 附加元件 → 從檔案安裝附加元件」匯入即可。",
      },
      {
        num: "02",
        title: "開啟筆記或套用範本",
        desc: "點擊任意筆記立即進入即時算繪模式，連按兩下開啟獨立大綱視窗，或輸入 /template 快速插入文獻閱讀範本。",
      },
      {
        num: "03",
        title: "連結 PDF 註解、同步與匯出",
        desc: "從 PDF 閱讀器直接拖入螢光標記與截圖，透過 Zotero/WebDAV 多裝置無損同步，隨時匯出乾淨 Markdown、HTML 或 PDF。",
      },
    ],
    whyEyebrow: "架構與安全保障",
    whyTitle: "為資料安全、極致流暢與零格式鎖定而生。",
    whyDesc: "每一項架構決策皆以保護您的研究書目庫為首要原則。",
    principles: [
      {
        tag: "沙箱隔離安全",
        title: "嚴格 iframe 沙箱與 DOMPurify 淨化",
        desc: "編輯器全部執行於非特權沙箱 iframe 並啟用嚴格 CSP 與 DOMPurify 淨化，絕不向筆記內容暴露 XPCOM 或 Zotero 內部權限。",
      },
      {
        tag: "零平台鎖定",
        title: "移除外掛後所有筆記依然完整可讀",
        desc: "每次儲存均同時寫入標準 Zotero HTML 與無損壓縮 Markdown 信封，即使切回原生編輯器或在手機查看也排版完好。",
      },
      {
        tag: "100% 離線封裝",
        title: "所有字型與算繪引擎全數本機內建",
        desc: "CodeMirror 6、KaTeX 字型、Mermaid、Highlight.js 語法套件與 6 國語系皆打包於 .xpi 內，斷網環境依然完整運作。",
      },
      {
        tag: "6 國原生語系",
        title: "國旗視覺化介面，免重啟即時切換",
        desc: "內建美式英語、英式英語、簡體中文、繁體中文、日語與韓語 Fluent 語系檔，於設定或選單列一鍵切換立即生效。",
      },
    ],
    ctaTitle: "準備好升級您的 Zotero 筆記工作流程了嗎？",
    ctaDesc: "瀏覽完整繁體中文指南，或下載最新 .xpi 安裝檔立即體驗。",
    ctaPrimary: "閱讀快速上手指南",
    ctaSecondary: "下載最新 .xpi",
    guidePrefix: "/zh-TW/guide/getting-started",
  },
  "ja-JP": {
    heroShotTitle:
      "Prism Notes — Zotero 向け Typora 風モダン Markdown ワークスペース",
    heroShotCaption:
      "ライブ Markdown レンダリング、KaTeX 数式、Mermaid 図表、独立アウトラインウィンドウ、PDF 注釈双方向リンク。",
    metaTraits: [
      "100% オフライン",
      "Zotero・WebDAV ロスレス同期",
      "6 言語ネイティブ対応",
      "テレメトリゼロ",
    ],
    enginesLabel: "すべてローカル同梱の高速レンダリングエンジン",
    tourEyebrow: "インタラクティブツアー",
    tourTitle: "本格的な論文読解と執筆のために磨き上げたワークスペース。",
    tourDesc:
      "Zotero のサイドバーと Typora 風の独立アウトラインウィンドウをシームレスに往復。HTML＋圧縮 Markdown の二重保存でデータを完全保護します。",
    readGuideLabel: "ガイドを読む",
    categories: [
      {
        id: "write",
        icon: "write",
        label: "執筆とレンダリング",
        views: [
          {
            id: "live",
            label: "ライブ / 分割 / ソース",
            mediaName: "tour-live-editor",
            mockKind: "live-editor",
            title: "Typora 風ライブ Markdown（KaTeX・コード・Mermaid 内蔵）",
            desc: "Cmd/Ctrl+/ でライブ・分割・ソースを瞬時に切替。レンダリング済みテキストをクリックや選択しても生の記号に崩れません。",
            link: "/ja-JP/guide/editor-and-rendering",
          },
          {
            id: "blocks",
            label: "Notion ブロック＆埋め込み",
            mediaName: "tour-blocks-embeds",
            mockKind: "blocks-embeds",
            title: "ドラッグ並べ替えハンドル、ローカル画像、URL ブックマーク",
            desc: "+ と ⋮⋮ ハンドルでブロックの追加・複製・並べ替えが自在。URL を貼り付けるだけでブックマークカードや埋め込みを作成できます。",
            link: "/ja-JP/guide/blocks-media-and-embeds",
          },
        ],
      },
      {
        id: "templates",
        icon: "templates",
        label: "テンプレート",
        views: [
          {
            id: "gallery",
            label: "ギャラリー＆スタジオ",
            mediaName: "tour-template-gallery",
            mockKind: "template-gallery",
            title: "18 種類以上の標準テンプレートと /template クイックピッカー",
            desc: "論文読解・比較マトリクス・コーネル式・技術 RFC をプレビューして即適用。{{title}} や {{authors}} を自動展開し、既存ノートもテンプレート化できます。",
            link: "/ja-JP/guide/templates-and-gallery",
          },
        ],
      },
      {
        id: "workspace",
        icon: "workspace",
        label: "独立ウィンドウ＆PDF",
        views: [
          {
            id: "standalone",
            label: "独立ウィンドウ＆アウトライン",
            mediaName: "tour-standalone-outline",
            mockKind: "standalone-outline",
            title:
              "独立ウィンドウ、ライブアウトライン、フォーカス／タイプライター",
            desc: "任意のノートを独立ウィンドウで開き、サイズ変更可能なアウトライン、フローティング目次バー、フォーカス（F8）・タイプライター（F9）を活用できます。",
            link: "/ja-JP/guide/standalone-and-outline",
          },
          {
            id: "pdf",
            label: "PDF 注釈リンク",
            mediaName: "tour-pdf-annotations",
            mockKind: "pdf-annotations",
            title:
              "ハイライト・範囲キャプチャをドロップし、ワンクリックで逆ジャンプ",
            desc: "Zotero PDF リーダーから注釈や図表キャプチャをドラッグ。ハイライト色を保持し、引用バッジをクリックすると該当箇所へ滑らかに点滅スクロールします。",
            link: "/ja-JP/guide/pdf-annotations",
          },
        ],
      },
      {
        id: "workflow",
        icon: "workflow",
        label: "同期・出力・多言語",
        views: [
          {
            id: "export",
            label: "エクスポート＆ロスレス同期",
            mediaName: "tour-export-sync",
            mockKind: "export-sync",
            title: "Markdown・HTML・ベクター PDF 出力と Zotero/WebDAV 完全同期",
            desc: "YAML フロントマターと assets/ 画像付きのクリーンな .md、単一 HTML、数式・図表対応の印刷品質 PDF をワンクリックで出力できます。",
            link: "/ja-JP/guide/export-and-publishing",
          },
          {
            id: "find",
            label: "検索置換＆6 言語切替",
            mediaName: "tour-find-languages",
            mockKind: "find-languages",
            title: "正規表現対応の検索・置換と国旗付き 6 言語ライブ切替",
            desc: "大文字小文字・単語単位・正規表現（$1 キャプチャ）と一括置換の単一 Undo に対応。6 言語を再起動なしで即座に切り替えられます。",
            link: "/ja-JP/guide/shortcuts-and-find",
          },
        ],
      },
    ],
    featuresEyebrow: "主な機能",
    featuresTitle: "論文精読から原稿執筆までを Zotero 内で完結。",
    featuresDesc:
      "Zotero ライブラリを離れることなく、Typora や Notion 並みの執筆環境を。",
    features: [
      {
        icon: "markdown",
        title: "ライブ / 分割 / ソースの 3 モード",
        desc: "CodeMirror 6 を核に、GFM 表・タスクリスト・脚注・KaTeX 数式・コードハイライト・Mermaid 図表・Notion ブロックハンドルを統合。",
        link: "/ja-JP/guide/editor-and-rendering",
      },
      {
        icon: "templates",
        title: "テンプレートギャラリー＆動的変数",
        desc: "18 種類以上の標準テンプレート、/template 曖昧検索、ノートからのテンプレート保存、Zotero 書誌メタデータの自動注入に対応。",
        link: "/ja-JP/guide/templates-and-gallery",
      },
      {
        icon: "outline",
        title: "独立アウトラインウィンドウ＆執筆モード",
        desc: "マルチモニター位置記憶、リアルタイム複数ウィンドウ同期、フォーカスモード（F8）、タイプライターモード（F9）を搭載。",
        link: "/ja-JP/guide/standalone-and-outline",
      },
      {
        icon: "pdf",
        title: "PDF 注釈ドラッグ＆双方向ジャンプ",
        desc: "PDF ハイライトや領域スナップショットを色付きで取り込み、引用クリックで元のページと注釈へ点滅ハイライト付きで移動。",
        link: "/ja-JP/guide/pdf-annotations",
      },
      {
        icon: "sync",
        title: "Zotero・WebDAV ロスレス同期",
        desc: "標準 HTML と Gzip 圧縮 Markdown の二重保存でモバイル版 Zotero とも完全互換。外部編集の視覚的差分ドロワーも装備。",
        link: "/ja-JP/guide/sync-and-storage",
      },
      {
        icon: "export",
        title: "Markdown・HTML・ベクター PDF 出力",
        desc: "YAML フロントマターと assets/ 画像書き出し、オフライン HTML、数式と Mermaid を美しく保つベクター PDF をワンクリック生成。",
        link: "/ja-JP/guide/export-and-publishing",
      },
    ],
    quickStartEyebrow: "クイックスタート",
    quickStartTitle: "60 秒で Zotero のノート体験をアップグレード。",
    quickStartDesc:
      "アカウント不要・外部サーバー不要。既存の Zotero HTML ノートは編集するまで一切変更されません。",
    steps: [
      {
        num: "01",
        title: "Zotero に .xpi をインストール",
        desc: "GitHub Releases から最新 .xpi を取得し、「ツール → プラグイン → ファイルからプラグインをインストール」で導入します。",
      },
      {
        num: "02",
        title: "ノートを開く・テンプレートを適用",
        desc: "サイドバーでノートを開くだけでライブ表示。ダブルクリックで独立ウィンドウ起動、/template で構成を即挿入できます。",
      },
      {
        num: "03",
        title: "PDF と連携し、同期・エクスポート",
        desc: "PDF リーダーから注釈をドロップし、Zotero/WebDAV で全端末に同期。原稿作成時は Markdown / HTML / PDF へ出力します。",
      },
    ],
    whyEyebrow: "アーキテクチャと信頼性",
    whyTitle: "セキュリティ、軽快さ、ロックインゼロを徹底。",
    whyDesc: "大切な研究ライブラリを守るための設計原則です。",
    principles: [
      {
        tag: "サンドボックス設計",
        title: "厳格な iframe 分離と DOMPurify",
        desc: "すべてのエディター UI は非特権 iframe と厳格な CSP・DOMPurify 浄化の下で動作し、Zotero 内部 API を決して公開しません。",
      },
      {
        tag: "ロックインゼロ",
        title: "プラグインを外しても全ノートがそのまま読める",
        desc: "標準 HTML と圧縮 Markdown を同時に保存するため、標準エディターやモバイル版 Zotero でも常に綺麗に閲覧できます。",
      },
      {
        tag: "100% オフライン",
        title: "全フォント・エンジンをローカル同梱",
        desc: "CodeMirror 6、KaTeX フォント、Mermaid、Highlight.js、6 言語パックを .xpi に完全内蔵。機内や閉域環境でも動作します。",
      },
      {
        tag: "6 言語ネイティブ UI",
        title: "国旗付きで再起動なし即時切替",
        desc: "en-US・en-GB・zh-CN・zh-TW・ja-JP・ko-KR の Mozilla Fluent カタログを内蔵し、設定やメニューから即座に切り替えられます。",
      },
    ],
    ctaTitle: "Zotero でのノート執筆を次のレベルへ。",
    ctaDesc:
      "日本語ガイドを確認するか、最新 .xpi をダウンロードして今すぐお試しください。",
    ctaPrimary: "はじめにを読む",
    ctaSecondary: "最新 .xpi をダウンロード",
    guidePrefix: "/ja-JP/guide/getting-started",
  },
  "ko-KR": {
    heroShotTitle:
      "Prism Notes — Zotero를 위한 Typora 스타일 모던 Markdown 워크스페이스",
    heroShotCaption:
      "실시간 Markdown 렌더링, KaTeX 수식, Mermaid 다이어그램, 독립 개요 창 및 양방향 PDF 주석 링크.",
    metaTraits: [
      "100% 오프라인",
      "무손실 Zotero·WebDAV 동기화",
      "6개 언어 기본 내장",
      "텔레메트리 제로",
    ],
    enginesLabel: "로컬에 완전 번들된 전문 렌더링 엔진",
    tourEyebrow: "인터랙티브 둘러보기",
    tourTitle: "깊이 있는 논문 읽기와 원고 작성을 위해 설계된 모든 디테일.",
    tourDesc:
      "Zotero 오른쪽 노트 창과 Typora 스타일 독립 개요 창 사이를 매끄럽게 오가며, HTML + 압축 Markdown 이중 저장으로 데이터를 안전하게 보호합니다.",
    readGuideLabel: "가이드 보기",
    categories: [
      {
        id: "write",
        icon: "write",
        label: "작성 및 렌더링",
        views: [
          {
            id: "live",
            label: "실시간 / 분할 / 소스",
            mediaName: "tour-live-editor",
            mockKind: "live-editor",
            title: "KaTeX·코드·Mermaid를 품은 Typora 스타일 실시간 Markdown",
            desc: "Cmd/Ctrl+/로 실시간, 분할 미리보기, 원본 소스를 즉시 전환합니다. 렌더링된 본문을 클릭하거나 드래그해도 원본 문법으로 풀리지 않습니다.",
            link: "/ko-KR/guide/editor-and-rendering",
          },
          {
            id: "blocks",
            label: "Notion 블록 및 임베드",
            mediaName: "tour-blocks-embeds",
            mockKind: "blocks-embeds",
            title: "드래그 블록 핸들, 로컬 이미지 첨부, URL 북마크 카드",
            desc: "+ 및 ⋮⋮ 핸들로 블록을 추가·복제·재배치하고, URL을 붙여넣으면 일반 링크, 북마크 카드, 샌드박스 웹/동영상 임베드를 선택할 수 있습니다.",
            link: "/ko-KR/guide/blocks-media-and-embeds",
          },
        ],
      },
      {
        id: "templates",
        icon: "templates",
        label: "템플릿",
        views: [
          {
            id: "gallery",
            label: "갤러리 및 스튜디오",
            mediaName: "tour-template-gallery",
            mockKind: "template-gallery",
            title: "18종 이상 기본 학술 템플릿과 /template 빠른 선택기",
            desc: "논문 읽기, 문헌 비교 매트릭스, 코넬 노트, 기술 RFC를 미리 보고 원클릭 적용하세요. {{title}}, {{authors}} 자동 주입과 노트→템플릿 저장을 지원합니다.",
            link: "/ko-KR/guide/templates-and-gallery",
          },
        ],
      },
      {
        id: "workspace",
        icon: "workspace",
        label: "독립 창 및 PDF",
        views: [
          {
            id: "standalone",
            label: "독립 창 및 개요",
            mediaName: "tour-standalone-outline",
            mockKind: "standalone-outline",
            title: "독립 Typora 창, 실시간 개요, 집중·타자기 모드",
            desc: "노트를 별도 창으로 분리해 크기 조절 가능한 개요 사이드바, 메인 창 플로팅 목차 미니바, 집중 모드(F8), 타자기 모드(F9)를 활용하세요.",
            link: "/ko-KR/guide/standalone-and-outline",
          },
          {
            id: "pdf",
            label: "PDF 주석 링크",
            mediaName: "tour-pdf-annotations",
            mockKind: "pdf-annotations",
            title: "PDF 하이라이트·영역 스냅샷 드롭 및 원클릭 역점프",
            desc: "Zotero PDF 리더에서 하이라이트와 그림 캡처를 드래그하면 색상이 유지되며, 인용 배지를 클릭하면 해당 위치로 부드럽게 깜빡이며 이동합니다.",
            link: "/ko-KR/guide/pdf-annotations",
          },
        ],
      },
      {
        id: "workflow",
        icon: "workflow",
        label: "동기화·내보내기·언어",
        views: [
          {
            id: "export",
            label: "내보내기 및 무손실 동기화",
            mediaName: "tour-export-sync",
            mockKind: "export-sync",
            title: "깔끔한 Markdown·HTML·벡터 PDF 내보내기 및 무손실 동기화",
            desc: "YAML 프론트매터와 assets/ 이미지를 포함한 .md, 오프라인 HTML, 인쇄급 벡터 PDF를 내보내고 Zotero·WebDAV로 완벽히 동기화합니다.",
            link: "/ko-KR/guide/export-and-publishing",
          },
          {
            id: "find",
            label: "찾기/바꾸기 및 6개 언어",
            mediaName: "tour-find-languages",
            mockKind: "find-languages",
            title: "정규식 찾기/바꾸기와 국기 아이콘 6개 언어 실시간 전환",
            desc: "대소문자·단어 단위·정규식($1 캡처)과 단일 실행 취소 전체 바꾸기를 지원하며, 6개 언어를 재시작 없이 즉시 전환합니다.",
            link: "/ko-KR/guide/shortcuts-and-find",
          },
        ],
      },
    ],
    featuresEyebrow: "핵심 기능",
    featuresTitle: "논문 정독부터 원고 초안까지 Zotero 안에서 완성.",
    featuresDesc:
      "라이브러리를 벗어나지 않고 Typora와 Notion 수준의 현대적인 노트 환경을 누려보세요.",
    features: [
      {
        icon: "markdown",
        title: "실시간 / 분할 / 소스 3가지 모드",
        desc: "CodeMirror 6 기반으로 GFM 표, 체크리스트, 각주, KaTeX 수식, 코드 하이라이팅, Mermaid 다이어그램, Notion 블록 핸들을 제공합니다.",
        link: "/ko-KR/guide/editor-and-rendering",
      },
      {
        icon: "templates",
        title: "템플릿 갤러리 및 동적 변수",
        desc: "18종 이상 학술 템플릿, /template 퍼지 검색, 노트를 템플릿으로 저장, {{title}}·{{authors}}·{{doi}}·{{cursor}} 자동 채우기를 지원합니다.",
        link: "/ko-KR/guide/templates-and-gallery",
      },
      {
        icon: "outline",
        title: "독립 개요 창 및 글쓰기 모드",
        desc: "다중 모니터 창 위치 기억, 다중 창 실시간 동기화, 집중 모드(F8), 타자기 모드(F9), 메인 창 플로팅 목차를 제공합니다.",
        link: "/ko-KR/guide/standalone-and-outline",
      },
      {
        icon: "pdf",
        title: "양방향 PDF 주석 연결",
        desc: "PDF 하이라이트와 영역 스냅샷을 색상 테두리와 함께 드래그해 넣고, 클릭 한 번으로 원본 PDF 주석으로 깜빡이며 이동합니다.",
        link: "/ko-KR/guide/pdf-annotations",
      },
      {
        icon: "sync",
        title: "Zotero 및 WebDAV 무손실 동기화",
        desc: "표준 HTML + Gzip Markdown 이중 구조로 Zotero 모바일·웹과 완벽 호환되며, 외부 편집 충돌 비교 서랍을 제공합니다.",
        link: "/ko-KR/guide/sync-and-storage",
      },
      {
        icon: "export",
        title: "Markdown·HTML·벡터 PDF 내보내기",
        desc: "YAML 프론트매터와 assets/ 이미지가 정리된 .md, 오프라인 단일 HTML, 수식과 다이어그램이 선명한 벡터 PDF를 원클릭 생성합니다.",
        link: "/ko-KR/guide/export-and-publishing",
      },
    ],
    quickStartEyebrow: "빠른 시작",
    quickStartTitle: "60초 만에 Zotero 노트 환경을 업그레이드하세요.",
    quickStartDesc:
      "계정이나 외부 서버가 필요 없으며, 기존 Zotero HTML 노트는 편집하기 전까지 원본 그대로 안전하게 보존됩니다.",
    steps: [
      {
        num: "01",
        title: "Zotero에 .xpi 플러그인 설치",
        desc: "GitHub Releases에서 최신 .xpi를 다운로드해 도구 → 플러그인 → 파일에서 플러그인 설치로 추가하세요.",
      },
      {
        num: "02",
        title: "노트 열기 또는 템플릿 적용",
        desc: "노트를 클릭하면 즉시 실시간 렌더링이 열리고, 두 번 클릭으로 독립 개요 창을 띄우거나 /template으로 구조를 삽입할 수 있습니다.",
      },
      {
        num: "03",
        title: "PDF 연결, 동기화 및 내보내기",
        desc: "PDF 리더에서 주석을 드래그하고 Zotero/WebDAV로 동기화한 뒤, 필요할 때 Markdown·HTML·PDF로 깔끔하게 내보내세요.",
      },
    ],
    whyEyebrow: "아키텍처 및 신뢰성",
    whyTitle: "보안, 속도, 종속성 제로를 위한 설계.",
    whyDesc:
      "모든 아키텍처 결정은 연구 라이브러리 보호와 쾌적한 속도를 최우선으로 합니다.",
    principles: [
      {
        tag: "샌드박스 보안",
        title: "엄격한 iframe 격리 및 DOMPurify",
        desc: "모든 편집기 UI는 비권한 iframe, 엄격한 CSP, DOMPurify 위생 처리 안에서 실행되어 Zotero 내부 권한이 절대 노출되지 않습니다.",
      },
      {
        tag: "종속성 제로",
        title: "플러그인을 제거해도 모든 노트가 그대로 유지",
        desc: "표준 Zotero HTML과 무손실 압축 Markdown을 함께 저장하므로 기본 편집기나 모바일 앱에서도 언제든 완벽하게 읽을 수 있습니다.",
      },
      {
        tag: "100% 오프라인",
        title: "모든 엔진과 글꼴을 로컬 내장",
        desc: "CodeMirror 6, KaTeX 글꼴, Mermaid, Highlight.js, 6개 언어 팩이 .xpi에 내장되어 인터넷 없는 환경에서도 완벽히 동작합니다.",
      },
      {
        tag: "6개 언어 네이티브 UI",
        title: "국기 카드와 함께 재시작 없이 즉시 전환",
        desc: "en-US, en-GB, zh-CN, zh-TW, ja-JP, ko-KR Fluent 카탈로그를 내장해 설정이나 도구 메뉴에서 즉시 언어를 바꿀 수 있습니다.",
      },
    ],
    ctaTitle: "Zotero 노트 작성 워크플로를 업그레이드할 준비가 되셨나요?",
    ctaDesc:
      "한국어 가이드를 살펴보거나 최신 .xpi 릴리스를 설치해 바로 시작해 보세요.",
    ctaPrimary: "시작하기 가이드 보기",
    ctaSecondary: "최신 .xpi 다운로드",
    guidePrefix: "/ko-KR/guide/getting-started",
  },
};

function CategoryGlyph({ kind }: { kind: CategoryIconKind }): JSX.Element {
  switch (kind) {
    case "write":
      return (
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5Z"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "templates":
      return (
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <rect
            x="3.5"
            y="3.5"
            width="7"
            height="7"
            rx="1.6"
            stroke="currentColor"
            strokeWidth="1.7"
          />
          <rect
            x="13.5"
            y="3.5"
            width="7"
            height="7"
            rx="1.6"
            stroke="currentColor"
            strokeWidth="1.7"
          />
          <rect
            x="3.5"
            y="13.5"
            width="7"
            height="7"
            rx="1.6"
            stroke="currentColor"
            strokeWidth="1.7"
          />
          <rect
            x="13.5"
            y="13.5"
            width="7"
            height="7"
            rx="1.6"
            stroke="currentColor"
            strokeWidth="1.7"
          />
        </svg>
      );
    case "workspace":
      return (
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <rect
            x="3"
            y="4"
            width="18"
            height="16"
            rx="2.5"
            stroke="currentColor"
            strokeWidth="1.7"
          />
          <line
            x1="9"
            y1="4"
            x2="9"
            y2="20"
            stroke="currentColor"
            strokeWidth="1.7"
          />
        </svg>
      );
    case "workflow":
      return (
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M4 12a8 8 0 0 1 13.7-5.6L20 8.5M20 4v4.5h-4.5M20 12a8 8 0 0 1-13.7 5.6L4 15.5M4 20v-4.5h4.5"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
  }
}

function FeatureGlyph({ kind }: { kind: FeatureIconKind }): JSX.Element {
  switch (kind) {
    case "markdown":
      return (
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <rect
            x="2.5"
            y="5"
            width="19"
            height="14"
            rx="2.5"
            stroke="currentColor"
            strokeWidth="1.7"
          />
          <path
            d="M6.5 15V9l2.7 3.2L12 9v6M17.5 9v6m0 0-2-2m2 2 2-2"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "templates":
      return (
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <rect
            x="3.5"
            y="3.5"
            width="7"
            height="7"
            rx="1.5"
            stroke="currentColor"
            strokeWidth="1.7"
          />
          <rect
            x="13.5"
            y="3.5"
            width="7"
            height="7"
            rx="1.5"
            stroke="currentColor"
            strokeWidth="1.7"
          />
          <rect
            x="3.5"
            y="13.5"
            width="17"
            height="7"
            rx="1.5"
            stroke="currentColor"
            strokeWidth="1.7"
          />
        </svg>
      );
    case "outline":
      return (
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <rect
            x="3"
            y="4"
            width="18"
            height="16"
            rx="2.4"
            stroke="currentColor"
            strokeWidth="1.7"
          />
          <line
            x1="9"
            y1="4"
            x2="9"
            y2="20"
            stroke="currentColor"
            strokeWidth="1.7"
          />
          <path
            d="M5.2 8.5h1.8M5.2 12h1.8M5.2 15.5h1.8"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      );
    case "pdf":
      return (
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <path
            d="M14 3v5h5M8.5 13h7M8.5 16.5h4.5"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
        </svg>
      );
    case "sync":
      return (
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M7 18a4.5 4.5 0 0 1-.8-8.9A5.5 5.5 0 0 1 17 8a4 4 0 0 1 1 7.8M9 16l3-3 3 3m-3-3v7"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "export":
      return (
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
  }
}

function StageMediaViewport({
  view,
  dark,
}: {
  view: StageView;
  dark: boolean;
}): JSX.Element {
  const media = findAvailableMedia(view.mediaName, dark);
  return (
    <div className="prism-stage-viewport">
      <div className="prism-stage-frame" key={view.id}>
        {media?.kind === "video" ? (
          <video
            className="prism-stage-media"
            src={withBase(media.src)}
            poster={media.poster ? withBase(media.poster) : undefined}
            autoPlay
            muted
            loop
            playsInline
            disablePictureInPicture
            disableRemotePlayback
            aria-label={view.title}
          />
        ) : media?.kind === "image" ? (
          <img
            className="prism-stage-media"
            src={withBase(media.src)}
            alt={view.title}
            loading="lazy"
          />
        ) : (
          <EditorPreviewMock kind={view.mockKind} />
        )}
      </div>
    </div>
  );
}

export function HomeShowcase({
  lang = "en",
}: {
  lang?: HomeLang;
}): JSX.Element {
  const c = COPY[lang] ?? COPY.en;
  const dark = useDark();
  const [activeTabIdx, setActiveTabIdx] = useState(0);
  const [activeViewIdx, setActiveViewIdx] = useState(0);

  const safeTabIdx = activeTabIdx < c.categories.length ? activeTabIdx : 0;
  const activeCategory = c.categories[safeTabIdx];
  const safeViewIdx =
    activeViewIdx < activeCategory.views.length ? activeViewIdx : 0;
  const activeView = activeCategory.views[safeViewIdx];

  const handleSelectTab = (idx: number): void => {
    setActiveTabIdx(idx);
    setActiveViewIdx(0);
  };

  return (
    <div className="prism-home-wrap">
      {/* Elevated Hero Product Preview */}
      <div className="prism-hero-stage">
        <DocScreenshot
          name="hero-showcase"
          title={c.heroShotTitle}
          caption={c.heroShotCaption}
          hero
          allowVideo
          fallbackVisual={<EditorPreviewMock kind="hero" />}
        />
      </div>

      {/* Quiet Traits & Built-in Engines Strip */}
      <div className="prism-providers-bar">
        <div className="prism-traits-row">
          {c.metaTraits.map((trait, idx) => (
            <span key={trait} className="prism-trait-item">
              {trait}
              {idx < c.metaTraits.length - 1 ? (
                <span className="prism-provider-sep" aria-hidden="true">
                  ·
                </span>
              ) : null}
            </span>
          ))}
        </div>
        <span className="prism-providers-label">{c.enginesLabel}</span>
        <div className="prism-providers-list">
          {ENGINES.map((name, idx) => (
            <span key={name} className="prism-provider-word">
              {name}
              {idx < ENGINES.length - 1 ? (
                <span className="prism-provider-sep" aria-hidden="true">
                  ·
                </span>
              ) : null}
            </span>
          ))}
        </div>
      </div>

      {/* Interactive Editorial Product Tour */}
      <section className="prism-home-section">
        <div className="prism-home-section-head">
          <span className="prism-home-eyebrow">{c.tourEyebrow}</span>
          <h2 className="prism-home-section-title">{c.tourTitle}</h2>
          <p className="prism-home-section-desc">{c.tourDesc}</p>
        </div>

        <div className="prism-tour-tabs-wrap">
          <div
            className="prism-tour-tabs"
            role="tablist"
            aria-label={c.tourTitle}
          >
            {c.categories.map((cat, idx) => {
              const isSelected = idx === safeTabIdx;
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={`prism-tour-tab${isSelected ? " is-active" : ""}`}
                  onClick={() => handleSelectTab(idx)}
                >
                  <CategoryGlyph kind={cat.icon} />
                  <span>{cat.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div
          className="prism-stage-card"
          role="tabpanel"
          aria-label={activeCategory.label}
        >
          <div className="prism-stage-top">
            <div
              className="prism-stage-pills"
              role="tablist"
              aria-label={activeCategory.label}
            >
              {activeCategory.views.map((view, vIdx) => {
                const isSelected = vIdx === safeViewIdx;
                return (
                  <button
                    key={view.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    className={`prism-stage-pill${isSelected ? " is-active" : ""}`}
                    onClick={() => setActiveViewIdx(vIdx)}
                  >
                    {view.label}
                  </button>
                );
              })}
            </div>

            <a
              className="prism-stage-guide-link"
              href={withBase(activeView.link)}
            >
              <span>{c.readGuideLabel}</span>
              <span aria-hidden="true">→</span>
            </a>
          </div>

          <div className="prism-stage-copy">
            <h3 className="prism-stage-title">{activeView.title}</h3>
            <p className="prism-stage-desc">{activeView.desc}</p>
          </div>

          <StageMediaViewport view={activeView} dark={dark} />
        </div>
      </section>

      {/* Minimalist 3x2 Hairline Capabilities Grid */}
      <section className="prism-home-section">
        <div className="prism-home-section-head">
          <span className="prism-home-eyebrow">{c.featuresEyebrow}</span>
          <h2 className="prism-home-section-title">{c.featuresTitle}</h2>
          <p className="prism-home-section-desc">{c.featuresDesc}</p>
        </div>

        <div className="prism-hairline-grid">
          {c.features.map((feat) => (
            <a
              key={feat.title}
              className="prism-hairline-cell"
              href={withBase(feat.link)}
            >
              <div className="prism-hairline-top">
                <span className="prism-hairline-icon">
                  <FeatureGlyph kind={feat.icon} />
                </span>
                <span className="prism-hairline-arrow" aria-hidden="true">
                  →
                </span>
              </div>
              <h3 className="prism-hairline-title">{feat.title}</h3>
              <p className="prism-hairline-desc">{feat.desc}</p>
            </a>
          ))}
        </div>
      </section>

      {/* Airy 3-Step Horizontal Rules */}
      <section className="prism-home-section">
        <div className="prism-home-section-head">
          <span className="prism-home-eyebrow">{c.quickStartEyebrow}</span>
          <h2 className="prism-home-section-title">{c.quickStartTitle}</h2>
          <p className="prism-home-section-desc">{c.quickStartDesc}</p>
        </div>

        <div className="prism-steps-minimal">
          {c.steps.map((step) => (
            <div key={step.num} className="prism-step-col">
              <span className="prism-step-index">{step.num}</span>
              <h3 className="prism-step-title">{step.title}</h3>
              <p className="prism-step-desc">{step.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Quiet 2x2 Architecture & Privacy Pillars */}
      <section className="prism-home-section">
        <div className="prism-home-section-head">
          <span className="prism-home-eyebrow">{c.whyEyebrow}</span>
          <h2 className="prism-home-section-title">{c.whyTitle}</h2>
          <p className="prism-home-section-desc">{c.whyDesc}</p>
        </div>

        <div className="prism-bento-minimal">
          {c.principles.map((item) => (
            <div key={item.title} className="prism-bento-cell">
              <span className="prism-bento-eyebrow">{item.tag}</span>
              <h3 className="prism-bento-title">{item.title}</h3>
              <p className="prism-bento-desc">{item.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Support Card */}
      <section className="prism-home-section">
        <SupportCard lang={lang} />
      </section>

      {/* Understated Editorial CTA */}
      <section className="prism-home-cta">
        <h2 className="prism-home-cta-title">{c.ctaTitle}</h2>
        <p className="prism-home-cta-desc">{c.ctaDesc}</p>
        <div className="prism-home-cta-actions">
          <a
            className="prism-cta-btn prism-cta-btn-primary"
            href={withBase(c.guidePrefix)}
          >
            {c.ctaPrimary}
          </a>
          <a
            className="prism-cta-btn prism-cta-btn-secondary"
            href="https://github.com/lemingshen/Prism-Notes/releases/latest"
            target="_blank"
            rel="noreferrer"
          >
            {c.ctaSecondary}
          </a>
        </div>
      </section>
    </div>
  );
}
