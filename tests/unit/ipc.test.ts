import { describe, expect, it } from "vitest";
import { createBuiltinTemplates } from "../../src/shared/builtinTemplates";
import {
  IPC_CHANNEL,
  extractZoteroNoteImageKey,
  isGalleryToHostMessage,
  isHostToGalleryMessage,
  isHostToIframeMessage,
  isHostToSaveDialogMessage,
  isIframeToHostMessage,
  isSafeNoteImageDataUrl,
  isSafeZoteroDeepLink,
  isSafeZoteroPdfUri,
  isSafeZoteroSelectUri,
  isSaveDialogToHostMessage,
} from "../../src/shared/ipc";
import type { PluginSettings } from "../../src/shared/types";

const sampleSettings: PluginSettings = {
  defaultViewMode: "live",
  openStandaloneOnDoubleClick: false,
  defaultNewNoteTemplateId: "builtin-paper-reading",
  syncTemplatesViaZotero: false,
  preserveHighlightColor: true,
  annotationTemplate: "> {{quote}} [({{citation}}, p. {{page}})]({{pdfLink}})",
  editorMaxWidth: 800,
  editorFontSize: 16,
  focusModeDefault: false,
  typewriterModeDefault: false,
};

describe("IPC protocol validation", () => {
  describe("isSafeZoteroPdfUri", () => {
    it("accepts personal library and group library open-pdf URIs", () => {
      expect(
        isSafeZoteroPdfUri(
          "zotero://open-pdf/library/items/ABCD1234?page=3&annotation=XYZ98765",
        ),
      ).toBe(true);
      expect(
        isSafeZoteroPdfUri(
          "zotero://open-pdf/groups/42819/items/ABCD1234?page=12",
        ),
      ).toBe(true);
      expect(
        isSafeZoteroPdfUri("zotero://open-pdf/library/items/ABCD1234"),
      ).toBe(true);
    });

    it("rejects non-Zotero schemes, javascript URIs, and malformed paths", () => {
      expect(isSafeZoteroPdfUri("javascript:alert(1)")).toBe(false);
      expect(isSafeZoteroPdfUri("https://example.com/paper.pdf")).toBe(false);
      expect(isSafeZoteroPdfUri("zotero://select/library/items/ABCD1234")).toBe(
        false,
      );
      expect(
        isSafeZoteroPdfUri("zotero://open-pdf/library/items/../../etc/passwd"),
      ).toBe(false);
      expect(
        isSafeZoteroPdfUri("zotero://open-pdf/groups/abc/items/ABCD1234"),
      ).toBe(false);
    });
  });

  describe("isSafeZoteroSelectUri, isSafeZoteroDeepLink, and note image helpers (REQ-06)", () => {
    it("accepts personal and group zotero://select URIs and rejects unsafe ones", () => {
      expect(
        isSafeZoteroSelectUri("zotero://select/library/items/ABCD1234"),
      ).toBe(true);
      expect(
        isSafeZoteroSelectUri("zotero://select/groups/42819/items/WXYZ5678"),
      ).toBe(true);
      expect(
        isSafeZoteroSelectUri("zotero://open-pdf/library/items/ABCD1234"),
      ).toBe(false);
      expect(isSafeZoteroSelectUri("javascript:alert(1)")).toBe(false);
      expect(
        isSafeZoteroSelectUri("zotero://select/groups/abc/items/ABCD1234"),
      ).toBe(false);

      expect(
        isSafeZoteroDeepLink("zotero://select/library/items/ABCD1234"),
      ).toBe(true);
      expect(
        isSafeZoteroDeepLink(
          "zotero://open-pdf/library/items/ABCD1234?page=4&annotation=ANN1",
        ),
      ).toBe(true);
      expect(isSafeZoteroDeepLink("https://example.com")).toBe(false);
    });

    it("extracts Zotero note image keys and validates safe raster data URLs only", () => {
      expect(extractZoteroNoteImageKey("zotero://note-image/AB12CD34")).toBe(
        "AB12CD34",
      );
      expect(extractZoteroNoteImageKey("zotero://note-image/../../etc")).toBe(
        null,
      );
      expect(extractZoteroNoteImageKey("https://example.com/a.png")).toBe(null);

      expect(isSafeNoteImageDataUrl("data:image/png;base64,iVBORw0KGgo=")).toBe(
        true,
      );
      expect(
        isSafeNoteImageDataUrl("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="),
      ).toBe(false);
      expect(isSafeNoteImageDataUrl("javascript:alert(1)")).toBe(false);
    });
  });

  describe("isHostToIframeMessage", () => {
    it("accepts a valid NOTE_LOAD message for the expected instance", () => {
      const msg = {
        channel: IPC_CHANNEL,
        instanceId: "win-1",
        type: "NOTE_LOAD",
        payload: {
          noteId: 101,
          html: "<p>Hello</p>",
          readOnly: false,
          theme: "dark",
          settings: sampleSettings,
        },
      };
      expect(isHostToIframeMessage(msg, "win-1")).toBe(true);
      expect(isHostToIframeMessage(msg, "win-2")).toBe(false);
    });

    it("rejects messages with wrong channel or unknown type", () => {
      expect(
        isHostToIframeMessage({
          channel: "other-channel",
          instanceId: "win-1",
          type: "TEMPLATE_INSERT",
          payload: { renderedMarkdown: "# Title" },
        }),
      ).toBe(false);

      expect(
        isHostToIframeMessage({
          channel: IPC_CHANNEL,
          instanceId: "win-1",
          type: "EVAL_SCRIPT",
          payload: {},
        }),
      ).toBe(false);
    });
  });

  describe("isIframeToHostMessage", () => {
    it("accepts valid OPEN_PDF_ANNOTATION messages and rejects unsafe URIs", () => {
      const valid = {
        channel: IPC_CHANNEL,
        instanceId: "win-1",
        type: "OPEN_PDF_ANNOTATION",
        payload: {
          uri: "zotero://open-pdf/library/items/ABCD1234?page=2&annotation=ANN1",
          attachmentKey: "ABCD1234",
          annotationKey: "ANN1",
          page: 2,
        },
      };
      expect(isIframeToHostMessage(valid, "win-1")).toBe(true);

      const unsafe = {
        ...valid,
        payload: {
          ...valid.payload,
          uri: "javascript:alert(document.cookie)",
        },
      };
      expect(isIframeToHostMessage(unsafe, "win-1")).toBe(false);
    });

    it("validates STORE_IMAGE_ATTACHMENT & STORE_IMAGE_RESPONSE and rejects SVG/non-image MIME types (REQ-07)", () => {
      const validImg = {
        channel: IPC_CHANNEL,
        instanceId: "win-1",
        type: "STORE_IMAGE_ATTACHMENT",
        payload: {
          requestId: "req-1",
          noteId: 5,
          mimeType: "image/png",
          bytesBase64: "iVBORw0KGgo=",
          fileName: "diagram.png",
        },
      };
      expect(isIframeToHostMessage(validImg, "win-1")).toBe(true);

      const svgPayload = {
        ...validImg,
        payload: {
          ...validImg.payload,
          mimeType: "image/svg+xml",
        },
      };
      expect(isIframeToHostMessage(svgPayload, "win-1")).toBe(false);

      const htmlPayload = {
        ...validImg,
        payload: {
          ...validImg.payload,
          mimeType: "text/html",
        },
      };
      expect(isIframeToHostMessage(htmlPayload, "win-1")).toBe(false);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "STORE_IMAGE_RESPONSE",
            payload: {
              requestId: "req-1",
              ok: true,
              imageSrc: "zotero://note-image/AB12CD34",
              attachmentKey: "AB12CD34",
              savedNoteId: 5,
            },
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "STORE_IMAGE_RESPONSE",
            payload: {
              requestId: "req-1",
              ok: true,
              imageSrc: "javascript:alert(1)",
            },
          },
          "win-1",
        ),
      ).toBe(false);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "STORE_IMAGE_RESPONSE",
            payload: {
              requestId: "req-1",
              ok: false,
              imageSrc: "",
              error: "Read-only note",
            },
          },
          "win-1",
        ),
      ).toBe(true);
    });

    it("validates OPEN_EXTERNAL_URL, SWITCH_TO_NATIVE_EDITOR, and THEME_UPDATE", () => {
      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "THEME_UPDATE",
            payload: { theme: "dark" },
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "OPEN_EXTERNAL_URL",
            payload: { url: "https://www.zotero.org" },
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "OPEN_EXTERNAL_URL",
            payload: { url: "file:///etc/passwd" },
          },
          "win-1",
        ),
      ).toBe(false);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "SWITCH_TO_NATIVE_EDITOR",
            payload: {},
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "NOTE_FLUSH_ACK",
            payload: { noteId: 42, flushed: false },
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "NOTE_FLUSH_ACK",
            payload: { noteId: "bad", flushed: false },
          },
          "win-1",
        ),
      ).toBe(false);
    });

    it("validates EMBED_SYNC and EMBED_STATUS and rejects unsafe embed schemes", () => {
      const validSlot = {
        id: "embed:0:https://www.desmos.com/calculator",
        src: "https://www.desmos.com/calculator",
        visible: true,
        clipLeft: 28,
        clipTop: 40,
        clipWidth: 500,
        clipHeight: 320,
        innerOffsetLeft: 0,
        innerOffsetTop: -12,
        fullWidth: 500,
        fullHeight: 332,
        bottomClipped: false,
      };

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "EMBED_SYNC",
            payload: { embeds: [validSlot] },
          },
          "win-1",
        ),
      ).toBe(true);

      // Unsafe URL schemes must always be rejected at the IPC boundary
      for (const badSrc of [
        "javascript:alert(1)",
        "file:///etc/passwd",
        "chrome://zotero/content/zoteroPane.xhtml",
        "data:text/html,<script>alert(1)</script>",
      ]) {
        expect(
          isIframeToHostMessage(
            {
              channel: IPC_CHANNEL,
              instanceId: "win-1",
              type: "EMBED_SYNC",
              payload: { embeds: [{ ...validSlot, src: badSrc }] },
            },
            "win-1",
          ),
        ).toBe(false);
      }

      // NaN / negative dimensions rejected
      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "EMBED_SYNC",
            payload: { embeds: [{ ...validSlot, clipWidth: -5 }] },
          },
          "win-1",
        ),
      ).toBe(false);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "EMBED_STATUS",
            payload: {
              id: validSlot.id,
              state: "loaded",
            },
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "EMBED_STATUS",
            payload: {
              id: validSlot.id,
              state: "invalid-state",
            },
          },
          "win-1",
        ),
      ).toBe(false);
    });

    it("validates FETCH_LINK_PREVIEW and LINK_PREVIEW_RESPONSE safely", () => {
      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "FETCH_LINK_PREVIEW",
            payload: {
              requestId: "lp-1",
              url: "https://www.youtube.com/embed/mcPn9H9CmjM",
            },
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "FETCH_LINK_PREVIEW",
            payload: {
              requestId: "lp-1",
              url: "file:///etc/passwd",
            },
          },
          "win-1",
        ),
      ).toBe(false);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "LINK_PREVIEW_RESPONSE",
            payload: {
              requestId: "lp-1",
              url: "https://www.youtube.com/embed/mcPn9H9CmjM",
              preview: {
                url: "https://www.youtube.com/embed/mcPn9H9CmjM",
                title: "Video Title",
                description: "Desc",
                image: "https://i.ytimg.com/vi/mcPn9H9CmjM/hqdefault.jpg",
                favicon: "https://www.youtube.com/favicon.ico",
                siteName: "YouTube",
                embedUrl: "https://www.youtube.com/embed/mcPn9H9CmjM",
                embedKind: "video",
              },
            },
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "LINK_PREVIEW_RESPONSE",
            payload: {
              requestId: "lp-1",
              url: "https://example.com",
              preview: {
                url: "https://example.com",
                title: "Bad Image",
                description: "",
                image: "javascript:alert(1)",
                siteName: "example.com",
                embedUrl: "https://example.com",
                embedKind: "embed",
              },
            },
          },
          "win-1",
        ),
      ).toBe(false);
    });

    it("validates OPEN_ZOTERO_URI, RESOLVE_NOTE_IMAGE, and NOTE_IMAGE_RESOLVED (REQ-06)", () => {
      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "OPEN_ZOTERO_URI",
            payload: { uri: "zotero://select/library/items/ABCD1234" },
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "OPEN_ZOTERO_URI",
            payload: {
              uri: "zotero://open-pdf/groups/1234/items/ABCD1234?page=7&annotation=ANN9",
            },
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "OPEN_ZOTERO_URI",
            payload: { uri: "javascript:alert(1)" },
          },
          "win-1",
        ),
      ).toBe(false);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "RESOLVE_NOTE_IMAGE",
            payload: { requestId: "ni-1", attachmentKey: "AB12CD34" },
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "RESOLVE_NOTE_IMAGE",
            payload: { requestId: "ni-1", attachmentKey: "../bad" },
          },
          "win-1",
        ),
      ).toBe(false);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "NOTE_IMAGE_RESOLVED",
            payload: {
              requestId: "ni-1",
              attachmentKey: "AB12CD34",
              dataUrl: "data:image/png;base64,iVBORw0KGgo=",
            },
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "NOTE_IMAGE_RESOLVED",
            payload: {
              requestId: "ni-1",
              attachmentKey: "AB12CD34",
              dataUrl: null,
            },
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "NOTE_IMAGE_RESOLVED",
            payload: {
              requestId: "ni-1",
              attachmentKey: "AB12CD34",
              dataUrl: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
            },
          },
          "win-1",
        ),
      ).toBe(false);
    });

    it("validates REQUEST_TEMPLATE_LIST and TEMPLATE_LIST_RESPONSE schemas (REQ-08)", () => {
      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "REQUEST_TEMPLATE_LIST",
            payload: { requestId: "tpl-1" },
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "REQUEST_TEMPLATE_LIST",
            payload: { requestId: "" },
          },
          "win-1",
        ),
      ).toBe(false);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "TEMPLATE_LIST_RESPONSE",
            payload: {
              requestId: "tpl-1",
              templates: createBuiltinTemplates(),
              defaultNewNoteTemplateId: "builtin-paper-reading",
            },
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "TEMPLATE_LIST_RESPONSE",
            payload: {
              requestId: "tpl-1",
              templates: createBuiltinTemplates(),
              defaultNewNoteTemplateId: 123,
            },
          },
          "win-1",
        ),
      ).toBe(false);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "TEMPLATE_LIST_RESPONSE",
            payload: {
              requestId: "tpl-1",
              templates: [{ id: "", name: "Bad" }],
            },
          },
          "win-1",
        ),
      ).toBe(false);
    });

    it("validates OPEN_TEMPLATE_GALLERY and Gallery window IPC messages", () => {
      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "OPEN_TEMPLATE_GALLERY",
            payload: {},
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isHostToGalleryMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "gallery-1",
            type: "GALLERY_STATE",
            payload: {
              templates: createBuiltinTemplates(),
              defaultNewNoteTemplateId: "builtin-paper-reading",
              mode: "insert",
              canInsert: true,
              theme: "dark",
            },
          },
          "gallery-1",
        ),
      ).toBe(true);

      expect(
        isHostToGalleryMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "gallery-1",
            type: "GALLERY_STATE",
            payload: {
              templates: createBuiltinTemplates(),
              defaultNewNoteTemplateId: "builtin-paper-reading",
              mode: "invalid",
              canInsert: true,
              theme: "dark",
            },
          },
          "gallery-1",
        ),
      ).toBe(false);

      expect(
        isGalleryToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "gallery-1",
            type: "GALLERY_USE_TEMPLATE",
            payload: { templateId: "builtin-cornell-study" },
          },
          "gallery-1",
        ),
      ).toBe(true);

      expect(
        isGalleryToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "gallery-1",
            type: "GALLERY_USE_TEMPLATE",
            payload: { templateId: "" },
          },
          "gallery-1",
        ),
      ).toBe(false);

      expect(
        isGalleryToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "gallery-1",
            type: "GALLERY_CLOSE",
            payload: {},
          },
          "gallery-1",
        ),
      ).toBe(true);

      // REQ-09: Full CRUD & Studio gallery IPC validation
      expect(
        isHostToGalleryMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "gallery-1",
            type: "GALLERY_STATE",
            payload: {
              templates: createBuiltinTemplates(),
              defaultNewNoteTemplateId: "builtin-paper-reading",
              mode: "insert",
              canInsert: true,
              theme: "light",
              initialAction: "create",
              contextItem: {
                title: "Attention Is All You Need",
                authors: "Ashish Vaswani",
                year: "2017",
              },
            },
          },
          "gallery-1",
        ),
      ).toBe(true);

      expect(
        isHostToGalleryMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "gallery-1",
            type: "GALLERY_STATE",
            payload: {
              templates: createBuiltinTemplates(),
              defaultNewNoteTemplateId: "builtin-paper-reading",
              mode: "insert",
              canInsert: true,
              theme: "light",
              contextItem: {
                injectedField: "<script>alert(1)</script>",
              },
            },
          },
          "gallery-1",
        ),
      ).toBe(false);

      expect(
        isHostToGalleryMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "gallery-1",
            type: "GALLERY_STATE",
            payload: {
              templates: createBuiltinTemplates(),
              defaultNewNoteTemplateId: "builtin-paper-reading",
              mode: "insert",
              canInsert: true,
              theme: "light",
              initialAction: "delete",
            },
          },
          "gallery-1",
        ),
      ).toBe(false);

      expect(
        isGalleryToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "gallery-1",
            type: "GALLERY_CREATE_TEMPLATE",
            payload: {
              name: "My Lab Template",
              category: "Academic",
              description: "Quick lab review",
              content: "# {{title}}\n\n{{cursor}}",
              useImmediately: false,
            },
          },
          "gallery-1",
        ),
      ).toBe(true);

      expect(
        isGalleryToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "gallery-1",
            type: "GALLERY_CREATE_TEMPLATE",
            payload: {
              name: "   ",
              category: "Academic",
              description: "",
              content: "",
            },
          },
          "gallery-1",
        ),
      ).toBe(false);

      expect(
        isGalleryToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "gallery-1",
            type: "GALLERY_UPDATE_TEMPLATE",
            payload: {
              templateId: "builtin-paper-reading",
              name: "Updated Paper Note",
              category: "Academic",
              description: "Edited",
              content: "# {{title}}",
              useImmediately: true,
            },
          },
          "gallery-1",
        ),
      ).toBe(true);

      expect(
        isGalleryToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "gallery-1",
            type: "GALLERY_DUPLICATE_TEMPLATE",
            payload: { templateId: "builtin-paper-reading" },
          },
          "gallery-1",
        ),
      ).toBe(true);

      expect(
        isGalleryToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "gallery-1",
            type: "GALLERY_DELETE_TEMPLATE",
            payload: { templateId: "custom-note" },
          },
          "gallery-1",
        ),
      ).toBe(true);

      expect(
        isGalleryToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "gallery-1",
            type: "GALLERY_REORDER_TEMPLATES",
            payload: { orderedIds: ["b", "a"] },
          },
          "gallery-1",
        ),
      ).toBe(true);

      expect(
        isGalleryToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "gallery-1",
            type: "GALLERY_REORDER_TEMPLATES",
            payload: { orderedIds: [] },
          },
          "gallery-1",
        ),
      ).toBe(false);

      expect(
        isGalleryToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "gallery-1",
            type: "GALLERY_RESTORE_ALL_BUILTINS",
            payload: {},
          },
          "gallery-1",
        ),
      ).toBe(true);
    });

    it("validates INSERT_TEMPLATE_BY_ID quick picker messages (REQ-11)", () => {
      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "INSERT_TEMPLATE_BY_ID",
            payload: {
              templateId: "builtin-paper-reading",
              ensureBlockBoundary: true,
            },
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "INSERT_TEMPLATE_BY_ID",
            payload: {
              templateId: "builtin-cornell-notes",
            },
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "INSERT_TEMPLATE_BY_ID",
            payload: {
              templateId: "",
            },
          },
          "win-1",
        ),
      ).toBe(false);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "INSERT_TEMPLATE_BY_ID",
            payload: {
              templateId: "builtin-paper-reading",
              ensureBlockBoundary: "yes",
            },
          },
          "win-1",
        ),
      ).toBe(false);
    });

    it("validates REQ-12 Save-as-Template iframe and dialog IPC messages", () => {
      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "SAVE_NOTE_AS_TEMPLATE",
            payload: {
              requestId: "save-1",
              name: "My Paper Template",
              category: "Academic",
              description: "Extracted structure",
              content: "# {{title}}",
            },
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isIframeToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "SAVE_NOTE_AS_TEMPLATE",
            payload: {
              requestId: "save-1",
              name: "   ",
              category: "Academic",
              description: "",
              content: "# {{title}}",
            },
          },
          "win-1",
        ),
      ).toBe(false);

      expect(
        isHostToIframeMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "win-1",
            type: "SAVE_NOTE_AS_TEMPLATE_RESPONSE",
            payload: {
              requestId: "save-1",
              ok: true,
              template: createBuiltinTemplates()[0],
            },
          },
          "win-1",
        ),
      ).toBe(true);

      expect(
        isHostToSaveDialogMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "dlg-1",
            type: "SAVE_DIALOG_INIT",
            payload: {
              rawHtml: "<p>Hello</p>",
              fallbackTitle: "My Note",
              categories: ["Academic"],
              theme: "dark",
            },
          },
          "dlg-1",
        ),
      ).toBe(true);

      expect(
        isSaveDialogToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "dlg-1",
            type: "SAVE_DIALOG_SUBMIT",
            payload: {
              requestId: "req-1",
              name: "Saved Layout",
              category: "Study",
              description: "",
              content: "## Notes",
            },
          },
          "dlg-1",
        ),
      ).toBe(true);

      expect(
        isSaveDialogToHostMessage(
          {
            channel: IPC_CHANNEL,
            instanceId: "dlg-1",
            type: "SAVE_DIALOG_SUBMIT",
            payload: {
              requestId: "",
              name: "Saved Layout",
              category: "Study",
              description: "",
              content: "## Notes",
            },
          },
          "dlg-1",
        ),
      ).toBe(false);
    });
  });
});
