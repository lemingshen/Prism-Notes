import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CodeMirrorEditorAdapter } from "../../src/editor/CodeMirrorEditorAdapter";
import { ExportMenuController } from "../../src/editor/exportMenu";
import { FormatToolbarController } from "../../src/editor/formatToolbar";
import {
  computeReplacementText,
  findMatchIndexFromCursor,
  findMatchesInText,
  stepMatchIndex,
} from "../../src/shared/findReplaceEngine";
import {
  SUPPORTED_LOCALES,
  applyI18nToDom,
  formatFluentPattern,
  getI18nLocale,
  normalizeLocalePreference,
  normalizeSupportedLocale,
  parseFluentFtl,
  resetI18nBundle,
  setI18nBundle,
  t,
} from "../../src/shared/i18n";
import {
  LOCALE_METADATA,
  createLocaleFlagSvg,
  formatLocaleMenuLabel,
} from "../../src/shared/locales";
import {
  IPC_CHANNEL,
  isHostToGalleryMessage,
  isHostToIframeMessage,
  isHostToSaveDialogMessage,
} from "../../src/shared/ipc";

const ROOT_DIR = process.cwd();

// Polyfill Range geometry APIs needed by CodeMirror 6 measure pass in jsdom
if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = (() => ({
    length: 0,
    item: () => null,
    [Symbol.iterator]: function* () {},
  })) as unknown as Range["getClientRects"];
}
if (typeof Range !== "undefined" && !Range.prototype.getBoundingClientRect) {
  Range.prototype.getBoundingClientRect = () =>
    ({
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      toJSON: () => ({}),
    }) as DOMRect;
}

function readWorkspaceFile(relPath: string): string {
  return readFileSync(resolve(ROOT_DIR, relPath), "utf8");
}

function dispatchKey(
  target: EventTarget,
  key: string,
  mods: {
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
  } = {},
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...mods,
  });
  target.dispatchEvent(event);
  return event;
}

describe("REQ-28: Keyboard Shortcuts, Undo/Redo, Find-and-Replace & Fluent Localization", () => {
  afterEach(() => {
    resetI18nBundle();
    document.body.textContent = "";
    document.documentElement.lang = "en";
  });

  describe("AC1: Pure Find & Replace Engine", () => {
    it("supports literal, case-sensitive, whole-word, regex, capture groups, and zero-length safety", () => {
      const text = "Alpha alpha ALPHA alphabetical\nval=42 key=7";

      // Case-insensitive literal
      const ci = findMatchesInText(text, "alpha", {
        caseSensitive: false,
        useRegex: false,
      });
      expect(ci.error).toBeNull();
      expect(ci.matches).toHaveLength(4);

      // Case-sensitive literal
      const cs = findMatchesInText(text, "alpha", {
        caseSensitive: true,
        useRegex: false,
      });
      expect(cs.matches).toHaveLength(2);

      // Whole word
      const ww = findMatchesInText(text, "alpha", {
        caseSensitive: false,
        useRegex: false,
        wholeWord: true,
      });
      expect(ww.matches).toHaveLength(3);

      // Regex with capture group replacement
      const rx = findMatchesInText(text, "(\\w+)=(\\d+)", {
        caseSensitive: false,
        useRegex: true,
      });
      expect(rx.error).toBeNull();
      expect(rx.matches).toHaveLength(2);
      const firstSlice = text.slice(rx.matches[0].from, rx.matches[0].to);
      expect(
        computeReplacementText(firstSlice, "$2:$1", "(\\w+)=(\\d+)", {
          caseSensitive: false,
          useRegex: true,
        }),
      ).toBe("42:val");

      // Literal replacement preserves `$1` verbatim
      expect(
        computeReplacementText("alpha", "$1-price", "alpha", {
          caseSensitive: false,
          useRegex: false,
        }),
      ).toBe("$1-price");

      // Invalid regex reports readable error without throwing
      const bad = findMatchesInText(text, "[unclosed", {
        caseSensitive: false,
        useRegex: true,
      });
      expect(bad.matches).toHaveLength(0);
      expect(bad.error).toBeTruthy();

      // Zero-width regex never infinite-loops
      const zeroWidth = findMatchesInText("abc", "a*", {
        caseSensitive: false,
        useRegex: true,
      });
      expect(zeroWidth.error).toBeNull();
      expect(zeroWidth.matches).toEqual([{ from: 0, to: 1 }]);

      // Cursor stepping & wrap-around
      expect(findMatchIndexFromCursor(ww.matches, 0, 1)).toBe(0);
      expect(findMatchIndexFromCursor(ww.matches, 7, 1)).toBe(2);
      expect(stepMatchIndex(ww.matches, 2, 1)).toBe(0);
      expect(stepMatchIndex(ww.matches, 0, -1)).toBe(2);
    });
  });

  describe("AC1: Editor Formatting Shortcuts, Undo/Redo & Floating Find & Replace Bar", () => {
    it("handles Ctrl/Cmd+B/I/K/E, Ctrl/Cmd+1..6, and Undo/Redo cleanly in CodeMirror", async () => {
      const mountEl = document.createElement("div");
      document.body.appendChild(mountEl);

      const adapter = new CodeMirrorEditorAdapter();
      await adapter.mount(mountEl, { mode: "source", theme: "light" });
      adapter.resetDocument("hello world");

      // Select "hello" and apply Bold (Ctrl+B)
      const view = (
        adapter as unknown as {
          view: import("@codemirror/view").EditorView;
        }
      ).view;
      view.dispatch({ selection: { anchor: 0, head: 5 } });
      dispatchKey(view.contentDOM, "b", { ctrlKey: true });
      expect(adapter.getMarkdown()).toBe("**hello** world");

      // Undo via Ctrl+Z, Redo via Ctrl+Shift+Z
      dispatchKey(view.contentDOM, "z", { ctrlKey: true });
      expect(adapter.getMarkdown()).toBe("hello world");
      dispatchKey(view.contentDOM, "z", { ctrlKey: true, shiftKey: true });
      expect(adapter.getMarkdown()).toBe("**hello** world");

      // Italic (Ctrl+I) on "world"
      const worldStart = adapter.getMarkdown().indexOf("world");
      view.dispatch({
        selection: { anchor: worldStart, head: worldStart + 5 },
      });
      dispatchKey(view.contentDOM, "i", { ctrlKey: true });
      expect(adapter.getMarkdown()).toBe("**hello** *world*");

      // Inline code (Ctrl+E)
      adapter.resetDocument("code");
      view.dispatch({ selection: { anchor: 0, head: 4 } });
      dispatchKey(view.contentDOM, "e", { ctrlKey: true });
      expect(adapter.getMarkdown()).toBe("`code`");

      // Smart Link (Ctrl+K) for text and URL selections
      adapter.resetDocument("docs");
      view.dispatch({ selection: { anchor: 0, head: 4 } });
      dispatchKey(view.contentDOM, "k", { ctrlKey: true });
      expect(adapter.getMarkdown()).toBe("[docs](https://)");

      adapter.resetDocument("https://zotero.org");
      view.dispatch({ selection: { anchor: 0, head: 18 } });
      dispatchKey(view.contentDOM, "k", { ctrlKey: true });
      expect(adapter.getMarkdown()).toBe("[](https://zotero.org)");

      // Headings Ctrl+1 .. Ctrl+6 and Ctrl+0 reset
      adapter.resetDocument("Title Line");
      view.dispatch({ selection: { anchor: 0 } });
      dispatchKey(view.contentDOM, "1", { ctrlKey: true });
      expect(adapter.getMarkdown()).toBe("# Title Line");
      dispatchKey(view.contentDOM, "3", { ctrlKey: true });
      expect(adapter.getMarkdown()).toBe("### Title Line");
      dispatchKey(view.contentDOM, "6", { ctrlKey: true });
      expect(adapter.getMarkdown()).toBe("###### Title Line");
      dispatchKey(view.contentDOM, "0", { ctrlKey: true });
      expect(adapter.getMarkdown()).toBe("Title Line");

      adapter.destroy();
    });

    it("drives in-note Find & Replace with regex/case toggles, live unfolding, read-only guard, and single-undo Replace All", async () => {
      const mountEl = document.createElement("div");
      document.body.appendChild(mountEl);

      const adapter = new CodeMirrorEditorAdapter();
      await adapter.mount(mountEl, { mode: "live", theme: "light" });
      adapter.resetDocument(
        "Intro alpha note\n\n```ts\nconst ALPHA = 1;\n```\n\nClosing alpha line",
      );

      const view = (
        adapter as unknown as {
          view: import("@codemirror/view").EditorView;
        }
      ).view;

      // Open Find bar via Ctrl+F
      dispatchKey(view.contentDOM, "f", { ctrlKey: true });
      expect(adapter.isFindReplaceOpen()).toBe(true);
      const findCtrl = adapter.getFindReplaceController()!;
      expect(findCtrl.isReplaceOpen()).toBe(false);

      const findInput = document.getElementById(
        "prism-find-input",
      ) as HTMLInputElement;
      const countEl = document.getElementById(
        "prism-find-count",
      ) as HTMLSpanElement;
      const caseBtn = document.getElementById(
        "prism-find-case-btn",
      ) as HTMLButtonElement;
      const regexBtn = document.getElementById(
        "prism-find-regex-btn",
      ) as HTMLButtonElement;

      findInput.value = "alpha";
      findInput.dispatchEvent(new Event("input"));
      expect(findCtrl.getMatchCount()).toBe(3);
      expect(countEl.textContent).toBe("1 / 3");

      // Navigate into fenced code block match (2 / 3)
      findCtrl.stepMatch(1);
      expect(countEl.textContent).toBe("2 / 3");

      // Toggle Case Sensitivity -> only 2 lowercase matches; advances from caret inside ALPHA to the next match ("Closing alpha")
      caseBtn.click();
      expect(findCtrl.getMatchCount()).toBe(2);
      expect(countEl.textContent).toBe("2 / 2");

      // Toggle Regex with invalid pattern -> shows error cleanly
      regexBtn.click();
      findInput.value = "[bad";
      findInput.dispatchEvent(new Event("input"));
      expect(countEl.classList.contains("is-error")).toBe(true);
      expect(findCtrl.getMatchCount()).toBe(0);

      // Valid regex Replace All via Ctrl+H with capture group
      dispatchKey(view.contentDOM, "h", { ctrlKey: true });
      expect(findCtrl.isReplaceOpen()).toBe(true);
      caseBtn.click(); // disable case sensitivity
      findInput.value = "(alpha)";
      findInput.dispatchEvent(new Event("input"));
      expect(findCtrl.getMatchCount()).toBe(3);

      // Re-opening Find & Replace while active match is selected must NOT clobber the regex query
      adapter.openFindReplace(true);
      expect(findInput.value).toBe("(alpha)");
      expect(findCtrl.isReplaceOpen()).toBe(true);

      // Ctrl+G / Ctrl+Shift+G / F3 step forward and backward across matches cleanly
      const startIndex = findCtrl.getActiveMatchIndex();
      dispatchKey(findInput, "g", { ctrlKey: true });
      expect(findCtrl.getActiveMatchIndex()).toBe((startIndex + 1) % 3);
      dispatchKey(findInput, "g", { ctrlKey: true, shiftKey: true });
      expect(findCtrl.getActiveMatchIndex()).toBe(startIndex);
      dispatchKey(findInput, "F3");
      expect(findCtrl.getActiveMatchIndex()).toBe((startIndex + 1) % 3);

      const replaceInput = document.getElementById(
        "prism-replace-input",
      ) as HTMLInputElement;
      replaceInput.value = "[$1]";
      const replacedCount = findCtrl.replaceAll();
      expect(replacedCount).toBe(3);
      expect(adapter.getMarkdown()).toContain("Intro [alpha] note");
      expect(adapter.getMarkdown()).toContain("const [ALPHA] = 1;");
      expect(adapter.getMarkdown()).toContain("Closing [alpha] line");

      // Single Undo reverts the entire atomic Replace All!
      adapter.executeFormatAction("undo");
      expect(adapter.getMarkdown()).toContain("Intro alpha note");
      expect(adapter.getMarkdown()).toContain("const ALPHA = 1;");

      // Read-only disables replace while keeping find active
      adapter.setReadOnly(true);
      const replaceBtn = document.getElementById(
        "prism-find-replace-btn",
      ) as HTMLButtonElement;
      expect(replaceBtn.disabled).toBe(true);
      expect(findCtrl.replaceAll()).toBe(0);

      // Escape closes Find bar cleanly
      dispatchKey(findInput, "Escape");
      expect(adapter.isFindReplaceOpen()).toBe(false);

      adapter.destroy();
    });
  });

  describe("AC2: Mozilla Fluent (.ftl) Multi-Language Localization (6 Locales & Flags)", () => {
    it("maintains strict 1:1 key parity across all 6 locales and all .ftl files and enforces mdnote-* IDs in editor.ftl", () => {
      const ftlFiles = [
        "addon.ftl",
        "mainWindow.ftl",
        "preferences.ftl",
        "editor.ftl",
      ];

      expect(SUPPORTED_LOCALES).toEqual([
        "en-US",
        "en-GB",
        "zh-CN",
        "zh-TW",
        "ja-JP",
        "ko-KR",
      ]);

      for (const file of ftlFiles) {
        const enMap = parseFluentFtl(
          readWorkspaceFile(`addon/locale/en-US/${file}`),
        );
        const enKeys = Object.keys(enMap).sort();
        expect(enKeys.length).toBeGreaterThan(0);

        for (const locale of SUPPORTED_LOCALES) {
          const locMap = parseFluentFtl(
            readWorkspaceFile(`addon/locale/${locale}/${file}`),
          );
          const locKeys = Object.keys(locMap).sort();

          expect(locKeys, `${locale}/${file} key parity`).toEqual(enKeys);

          for (const key of enKeys) {
            expect(
              locMap[key].trim().length,
              `${locale} ${file}:${key}`,
            ).toBeGreaterThan(0);
          }

          if (file === "editor.ftl") {
            for (const key of locKeys) {
              expect(key.startsWith("mdnote-")).toBe(true);
            }
          }
        }
      }

      // Verify authentic regional variants across all 6 locales
      const enGbPrefs = parseFluentFtl(
        readWorkspaceFile("addon/locale/en-GB/preferences.ftl"),
      );
      expect(enGbPrefs["pref-preserve-highlight-color.label"]).toContain(
        "colour",
      );
      expect(enGbPrefs["pref-template-customize"]).toBe("Customise");

      const zhTwEditor = parseFluentFtl(
        readWorkspaceFile("addon/locale/zh-TW/editor.ftl"),
      );
      expect(zhTwEditor["mdnote-templates-label"]).toBe("範本");
      expect(zhTwEditor["mdnote-deleted-title-trashed"]).toContain("垃圾桶");

      const jaEditor = parseFluentFtl(
        readWorkspaceFile("addon/locale/ja-JP/editor.ftl"),
      );
      expect(jaEditor["mdnote-fmt-find"]).toBe("検索と置換");
      expect(jaEditor["mdnote-templates-label"]).toBe("テンプレート");

      const koEditor = parseFluentFtl(
        readWorkspaceFile("addon/locale/ko-KR/editor.ftl"),
      );
      expect(koEditor["mdnote-fmt-find"]).toBe("찾기 및 바꾸기");
      expect(koEditor["mdnote-templates-label"]).toBe("템플릿");
    });

    it("provides flag metadata and offline vector SVG flags for Auto and all 6 locales", () => {
      expect(LOCALE_METADATA.map((m) => m.code)).toEqual([
        ...SUPPORTED_LOCALES,
      ]);
      expect(LOCALE_METADATA.map((m) => m.flagEmoji)).toEqual([
        "🇺🇸",
        "🇬🇧",
        "🇨🇳",
        "🇹🇼",
        "🇯🇵",
        "🇰🇷",
      ]);
      expect(formatLocaleMenuLabel("ja-JP")).toBe("🇯🇵 日本語");
      expect(formatLocaleMenuLabel("ko-KR")).toBe("🇰🇷 한국어");
      expect(formatLocaleMenuLabel("en-GB")).toBe("🇬🇧 English (UK)");

      for (const target of ["auto", ...SUPPORTED_LOCALES] as const) {
        const svg = createLocaleFlagSvg(document, target, 24, 17);
        expect(svg.tagName.toLowerCase()).toBe("svg");
        expect(svg.getAttribute("width")).toBe("24");
        expect(svg.getAttribute("height")).toBe("17");
        expect(svg.childNodes.length).toBeGreaterThan(0);
      }

      expect(normalizeLocalePreference("auto")).toBe("auto");
      expect(normalizeLocalePreference("ja-JP")).toBe("ja-JP");
      expect(normalizeLocalePreference("zh_tw")).toBe("zh-TW");
      expect(normalizeLocalePreference("en-gb")).toBe("en-GB");
      expect(normalizeLocalePreference("ko-KR")).toBe("ko-KR");
      expect(normalizeLocalePreference("unknown")).toBe("auto");
    });

    it("strips build prefixes, interpolates Fluent variables, normalizes all 6 locales, and switches editor UIs live", async () => {
      expect(normalizeSupportedLocale("en-US")).toBe("en-US");
      expect(normalizeSupportedLocale("en-GB")).toBe("en-GB");
      expect(normalizeSupportedLocale("en-AU")).toBe("en-GB");
      expect(normalizeSupportedLocale("zh-CN")).toBe("zh-CN");
      expect(normalizeSupportedLocale("zh-Hans")).toBe("zh-CN");
      expect(normalizeSupportedLocale("zh_TW")).toBe("zh-TW");
      expect(normalizeSupportedLocale("zh-HK")).toBe("zh-TW");
      expect(normalizeSupportedLocale("zh-Hant")).toBe("zh-TW");
      expect(normalizeSupportedLocale("ja")).toBe("ja-JP");
      expect(normalizeSupportedLocale("ja-JP")).toBe("ja-JP");
      expect(normalizeSupportedLocale("ko")).toBe("ko-KR");
      expect(normalizeSupportedLocale("ko-KR")).toBe("ko-KR");
      expect(normalizeSupportedLocale("fr-FR")).toBe("en-US");

      const builtSample =
        "prismnotes-mdnote-find-count = { $current } / { $total }\nprismnotes-mdnote-mode-live = 实时";
      const parsed = parseFluentFtl(builtSample, "prismnotes-");
      expect(parsed["mdnote-find-count"]).toBe("{ $current } / { $total }");
      expect(
        formatFluentPattern(parsed["mdnote-find-count"], {
          current: 2,
          total: 9,
        }),
      ).toBe("2 / 9");

      // Load full zh-CN editor.ftl bundle and verify live DOM & widget localization
      const zhCatalog = parseFluentFtl(
        readWorkspaceFile("addon/locale/zh-CN/editor.ftl"),
      );
      setI18nBundle("zh-CN", zhCatalog);
      expect(getI18nLocale()).toBe("zh-CN");
      expect(t("mdnote-find-replaced-many", { count: 4 })).toBe(
        "已替换 4 处匹配",
      );

      // Static data-i18n DOM translation
      const host = document.createElement("div");
      host.innerHTML = `<button data-i18n="mdnote-mode-live" data-i18n-title="mdnote-mode-switcher-title">Live</button><input data-i18n-placeholder="mdnote-title-placeholder" />`;
      document.body.appendChild(host);
      applyI18nToDom(document);
      expect(document.documentElement.lang).toBe("zh-CN");
      expect(host.querySelector("button")?.textContent).toBe("实时");
      expect(host.querySelector("button")?.title).toContain("切换视图模式");
      expect(host.querySelector("input")?.placeholder).toBe("无标题笔记");

      // Export popover & FormatToolbar pick up zh-CN reactively
      const expTrigger = document.createElement("button");
      document.body.appendChild(expTrigger);
      const exportMenu = new ExportMenuController(expTrigger, {
        onExport: () => undefined,
      });
      expect(
        document.querySelector(".prism-export-popover-header")?.textContent,
      ).toBe("导出笔记");
      expect(
        document.querySelector(
          '[data-export-format="pdf"] .prism-export-item-title',
        )?.textContent,
      ).toBe("PDF 文档");
      exportMenu.destroy();

      const fmtBar = document.createElement("div");
      document.body.appendChild(fmtBar);
      let openedFind = false;
      const fmtToolbar = new FormatToolbarController(document, fmtBar, {
        onAction: () => undefined,
        onInsertTable: () => undefined,
        onOpenFindReplace: () => {
          openedFind = true;
        },
      });
      const findToolbarBtn = document.getElementById(
        "prism-fmt-find-btn",
      ) as HTMLButtonElement;
      expect(findToolbarBtn).not.toBeNull();
      expect(findToolbarBtn.getAttribute("aria-label")).toBe("查找与替换");
      fmtToolbar.setFindOpen(true);
      expect(findToolbarBtn.classList.contains("is-active")).toBe(true);
      expect(findToolbarBtn.getAttribute("aria-pressed")).toBe("true");
      findToolbarBtn.click();
      expect(openedFind).toBe(true);
      expect(fmtBar.querySelector(".prism-fmt-hints-label")?.textContent).toBe(
        "语法提示",
      );
      fmtToolbar.destroy();

      // Verify Live Preview widgets render localized zh-CN labels (Edit, Copy, TOC)
      const liveHost = document.createElement("div");
      document.body.appendChild(liveHost);
      const liveAdapter = new CodeMirrorEditorAdapter();
      await liveAdapter.mount(liveHost, { mode: "live", theme: "light" });
      liveAdapter.resetDocument("[TOC]\n\n```ts\nconst x = 1;\n```\n");
      expect(liveHost.querySelector(".prism-toc-title")?.textContent).toBe(
        "目录",
      );
      expect(liveHost.querySelector(".prism-code-copy")?.textContent).toBe(
        "复制",
      );
      expect(liveHost.querySelector(".prism-block-edit-btn")?.textContent).toBe(
        "编辑",
      );

      // Live switch to Japanese (ja-JP) & Korean (ko-KR) updates live widgets reactively
      const jaCatalog = parseFluentFtl(
        readWorkspaceFile("addon/locale/ja-JP/editor.ftl"),
      );
      setI18nBundle("ja-JP", jaCatalog);
      applyI18nToDom(document);
      expect(document.documentElement.lang).toBe("ja-JP");
      expect(liveHost.querySelector(".prism-toc-title")?.textContent).toBe(
        "目次",
      );
      expect(liveHost.querySelector(".prism-code-copy")?.textContent).toBe(
        "コピー",
      );
      expect(liveHost.querySelector(".prism-block-edit-btn")?.textContent).toBe(
        "編集",
      );

      const koCatalog = parseFluentFtl(
        readWorkspaceFile("addon/locale/ko-KR/editor.ftl"),
      );
      setI18nBundle("ko-KR", koCatalog);
      applyI18nToDom(document);
      expect(document.documentElement.lang).toBe("ko-KR");
      expect(liveHost.querySelector(".prism-toc-title")?.textContent).toBe(
        "목차",
      );
      expect(liveHost.querySelector(".prism-code-copy")?.textContent).toBe(
        "복사",
      );
      expect(liveHost.querySelector(".prism-block-edit-btn")?.textContent).toBe(
        "편집",
      );
      liveAdapter.destroy();
    });

    it("validates optional locale and i18n maps on IPC init messages", () => {
      const validNoteLoad = {
        channel: IPC_CHANNEL,
        instanceId: "inst-1",
        type: "NOTE_LOAD",
        payload: {
          noteId: 1,
          html: "<p>hi</p>",
          readOnly: false,
          theme: "light",
          settings: {},
          locale: "zh-CN",
          i18n: { "mdnote-mode-live": "实时" },
        },
      };
      expect(isHostToIframeMessage(validNoteLoad, "inst-1")).toBe(true);

      const invalidNoteLoad = {
        ...validNoteLoad,
        payload: { ...validNoteLoad.payload, i18n: { bad: 123 } },
      };
      expect(isHostToIframeMessage(invalidNoteLoad, "inst-1")).toBe(false);

      expect(
        isHostToGalleryMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "gal-1",
            type: "GALLERY_STATE",
            payload: {
              templates: [],
              defaultNewNoteTemplateId: "blank",
              mode: "browse",
              canInsert: false,
              theme: "dark",
              locale: "zh-CN",
              i18n: { "mdnote-gallery-title": "模板市场与管理器" },
            },
          },
          "gal-1",
        ),
      ).toBe(true);

      expect(
        isHostToSaveDialogMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "save-1",
            type: "SAVE_DIALOG_INIT",
            payload: {
              categories: ["Academic"],
              theme: "light",
              locale: "zh-CN",
              i18n: { "mdnote-save-tpl-title": "将笔记另存为模板" },
            },
          },
          "save-1",
        ),
      ).toBe(true);
    });
  });
});
