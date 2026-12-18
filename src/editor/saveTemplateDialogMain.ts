import { applyI18nToDom, setI18nBundle } from "../shared/i18n";
import {
  IPC_CHANNEL,
  isHostToSaveDialogMessage,
  type HostToSaveDialogMessage,
  type SaveDialogToHostMessage,
} from "../shared/ipc";
import type { EditorTheme, SurfaceColors } from "../shared/types";
import { decodeNoteHtml } from "./markdown/notePayload";
import { renderMarkdownToSafeHtml } from "./markdown/sanitizer";
import { SaveTemplateModalController } from "./saveTemplateModal";

const params = new URLSearchParams(window.location.search);
const instanceId = params.get("instanceId") || "save-template";

let dialogReady = false;
let modal: SaveTemplateModalController | null = null;
let submitSeq = 0;
let pendingSubmitId: string | null = null;
const queuedMessages: HostToSaveDialogMessage[] = [];

function postToHost(message: SaveDialogToHostMessage): void {
  window.postMessage(message, "*");
}

function applyAppearance(
  theme: EditorTheme,
  surfaceColors?: SurfaceColors,
): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  if (!surfaceColors) {
    return;
  }
  const setOrRemove = (prop: string, value?: string): void => {
    if (value && value.trim()) {
      root.style.setProperty(prop, value);
    } else {
      root.style.removeProperty(prop);
    }
  };
  setOrRemove("--prism-bg", surfaceColors.bg);
  setOrRemove("--prism-bg-subtle", surfaceColors.subtleBg);
  setOrRemove("--prism-border", surfaceColors.border);
}

function handleHostMessage(message: HostToSaveDialogMessage): void {
  switch (message.type) {
    case "SAVE_DIALOG_INIT": {
      if (message.payload.i18n) {
        setI18nBundle(message.payload.locale ?? "en-US", message.payload.i18n);
        applyI18nToDom(document);
      }
      if (message.payload.i18n) {
        setI18nBundle(message.payload.locale ?? "en-US", message.payload.i18n);
        applyI18nToDom(document);
      }
      applyAppearance(message.payload.theme, message.payload.surfaceColors);
      const markdown =
        typeof message.payload.markdown === "string"
          ? message.payload.markdown
          : typeof message.payload.rawHtml === "string"
            ? decodeNoteHtml(message.payload.rawHtml).markdown
            : "";
      pendingSubmitId = null;
      modal?.open({
        markdown,
        fallbackTitle: message.payload.fallbackTitle,
        categories: message.payload.categories,
        mode: "standalone",
      });
      break;
    }
    case "SAVE_DIALOG_THEME_UPDATE": {
      applyAppearance(message.payload.theme, message.payload.surfaceColors);
      if (message.payload.i18n) {
        setI18nBundle(message.payload.locale ?? "en-US", message.payload.i18n);
        applyI18nToDom(document);
      }
      break;
    }
    case "SAVE_DIALOG_SUBMIT_RESULT": {
      if (
        pendingSubmitId !== null &&
        message.payload.requestId !== pendingSubmitId
      ) {
        break;
      }
      pendingSubmitId = null;
      if (message.payload.ok) {
        const savedTemplate = message.payload.template;
        if (savedTemplate && modal) {
          modal.showSavedConfirmation(savedTemplate, {
            onDone: () => {
              postToHost({
                channel: IPC_CHANNEL,
                instanceId,
                type: "SAVE_DIALOG_CLOSE",
                payload: {},
              });
            },
            onOpenGallery: () => {
              postToHost({
                channel: IPC_CHANNEL,
                instanceId,
                type: "SAVE_DIALOG_OPEN_GALLERY",
                payload: { selectedTemplateId: savedTemplate.id },
              });
            },
          });
        } else {
          modal?.close("saved");
          postToHost({
            channel: IPC_CHANNEL,
            instanceId,
            type: "SAVE_DIALOG_CLOSE",
            payload: {},
          });
        }
      } else {
        modal?.setSubmitting(false);
        modal?.setError(message.payload.error || "Failed to save template.");
      }
      break;
    }
  }
}

// Register listener immediately so early SAVE_DIALOG_INIT messages are never dropped
window.addEventListener("message", (event: MessageEvent) => {
  if (
    event.source !== null &&
    event.source !== window &&
    event.source !== window.parent
  ) {
    return;
  }
  if (!isHostToSaveDialogMessage(event.data, instanceId)) {
    return;
  }
  if (!dialogReady) {
    queuedMessages.push(event.data);
    return;
  }
  handleHostMessage(event.data);
});

function bootstrapSaveDialog(): void {
  const mountEl =
    document.getElementById("prism-save-template-app") ?? document.body;

  const initialTheme: EditorTheme = window.matchMedia(
    "(prefers-color-scheme: dark)",
  ).matches
    ? "dark"
    : "light";
  applyAppearance(initialTheme);

  modal = new SaveTemplateModalController(
    document,
    {
      renderPreviewHtml: renderMarkdownToSafeHtml,
      onSubmit: (submission) => {
        submitSeq += 1;
        const requestId = `save-dlg-${submitSeq}`;
        pendingSubmitId = requestId;
        postToHost({
          channel: IPC_CHANNEL,
          instanceId,
          type: "SAVE_DIALOG_SUBMIT",
          payload: {
            requestId,
            name: submission.name,
            category: submission.category,
            description: submission.description,
            content: submission.content,
          },
        });
      },
      onClose: (reason) => {
        pendingSubmitId = null;
        if (reason === "cancel" || reason === "escape") {
          postToHost({
            channel: IPC_CHANNEL,
            instanceId,
            type: "SAVE_DIALOG_CLOSE",
            payload: {},
          });
        }
      },
    },
    mountEl,
  );

  dialogReady = true;
  for (const queued of queuedMessages) {
    handleHostMessage(queued);
  }
  queuedMessages.length = 0;

  window.addEventListener("unload", () => {
    modal?.destroy();
  });

  postToHost({
    channel: IPC_CHANNEL,
    instanceId,
    type: "SAVE_DIALOG_READY",
    payload: {},
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrapSaveDialog, {
    once: true,
  });
} else {
  bootstrapSaveDialog();
}
