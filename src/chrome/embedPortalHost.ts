import {
  MAX_EMBED_PORTALS,
  isSafeExternalUrl,
  type EmbedPortalSlot,
} from "../shared/ipc";

interface RemoteWebProgress {
  addProgressListener?: (listener: unknown, notifyMask: number) => void;
  removeProgressListener?: (listener: unknown) => void;
}

interface RemoteBrowserElement extends HTMLElement {
  mInitialized?: boolean;
  isRemoteBrowser?: boolean;
  docShellIsActive?: boolean;
  currentURI?: { spec?: string } | null;
  construct?: () => void;
  destroy?: () => void;
  changeRemoteness?: (options: { remoteType: string }) => void;
  frameLoader?: {
    remoteTab?: unknown;
  } | null;
  webProgress?: RemoteWebProgress | null;
  browsingContext?: {
    webProgress?: RemoteWebProgress | null;
  } | null;
  loadURI?: (
    uri: unknown,
    options?: {
      triggeringPrincipal?: unknown;
      referrerInfo?: unknown;
    },
  ) => void;
}

interface EmbedPortalEntry {
  id: string;
  src: string;
  slotEl: HTMLElement;
  browserEl: RemoteBrowserElement;
  progressListener: unknown | null;
  titleListener: (() => void) | null;
  state: "loading" | "loaded" | "error";
  checkTimerId: number | null;
  slowTimerId: number | null;
  initRafId: number | null;
  disposed: boolean;
}

export interface EmbedPortalStatusEvent {
  id: string;
  state: "loading" | "loaded" | "error";
  message?: string;
}

export const EMBED_LAYER_CLASS = "prismnotes-embed-layer";
const EMBED_SLOT_CLASS = "prismnotes-embed-slot";
const EMBED_BROWSER_CLASS = "prismnotes-embed-browser";
const EMBED_SLOW_LOAD_MS = 12000;
const NS_BINDING_ABORTED = 0x804b0002;
const EMBED_CLIENT_IDENTITY_URL = "https://lemingshen.github.io/Prism-Notes/";

/**
 * Constructs a standard Gecko `nsIReferrerInfo` with `strict-origin-when-cross-origin`
 * identifying Prism Notes as the embedding client (required by YouTube's Embedded
 * Player API Client Identity policy to avoid Error 153, and by Bilibili/Vimeo embeds).
 */
function createEmbedReferrerInfo(io?: {
  newURI?: (spec: string) => unknown;
}): unknown {
  if (typeof Components === "undefined" || typeof io?.newURI !== "function") {
    return undefined;
  }
  try {
    const ReferrerInfoCtor = (
      Components as unknown as {
        Constructor?: (
          contractID: string,
          iface: string,
          initMethod: string,
        ) => new (
          policy: number,
          sendReferrer: boolean,
          originalReferrer: unknown,
        ) => unknown;
      }
    ).Constructor?.("@mozilla.org/referrer-info;1", "nsIReferrerInfo", "init");
    if (!ReferrerInfoCtor) {
      return undefined;
    }
    const refIface = (
      Components.interfaces as unknown as {
        nsIReferrerInfo?: {
          STRICT_ORIGIN_WHEN_CROSS_ORIGIN?: number;
          EMPTY?: number;
        };
      }
    )?.nsIReferrerInfo;
    const policy =
      refIface?.STRICT_ORIGIN_WHEN_CROSS_ORIGIN ?? refIface?.EMPTY ?? 0;
    const refUri = io.newURI(EMBED_CLIENT_IDENTITY_URL);
    return new ReferrerInfoCtor(policy, true, refUri);
  } catch {
    return undefined;
  }
}

function getWebProgressConstants(): {
  NOTIFY_STATE_DOCUMENT: number;
  NOTIFY_STATE_NETWORK: number;
  NOTIFY_STATE_WINDOW: number;
  NOTIFY_LOCATION: number;
  STATE_STOP: number;
  STATE_IS_NETWORK: number;
  LOCATION_CHANGE_ERROR_PAGE: number;
} {
  const ci =
    typeof Components !== "undefined"
      ? (Components.interfaces as unknown as {
          nsIWebProgress?: {
            NOTIFY_STATE_DOCUMENT?: number;
            NOTIFY_STATE_NETWORK?: number;
            NOTIFY_STATE_WINDOW?: number;
            NOTIFY_LOCATION?: number;
          };
          nsIWebProgressListener?: {
            STATE_STOP?: number;
            STATE_IS_NETWORK?: number;
            LOCATION_CHANGE_ERROR_PAGE?: number;
          };
        })
      : undefined;
  return {
    NOTIFY_STATE_DOCUMENT: ci?.nsIWebProgress?.NOTIFY_STATE_DOCUMENT ?? 0x02,
    NOTIFY_STATE_NETWORK: ci?.nsIWebProgress?.NOTIFY_STATE_NETWORK ?? 0x04,
    NOTIFY_STATE_WINDOW: ci?.nsIWebProgress?.NOTIFY_STATE_WINDOW ?? 0x08,
    NOTIFY_LOCATION: ci?.nsIWebProgress?.NOTIFY_LOCATION ?? 0x80,
    STATE_STOP: ci?.nsIWebProgressListener?.STATE_STOP ?? 0x10,
    STATE_IS_NETWORK: ci?.nsIWebProgressListener?.STATE_IS_NETWORK ?? 0x40000,
    LOCATION_CHANGE_ERROR_PAGE:
      ci?.nsIWebProgressListener?.LOCATION_CHANGE_ERROR_PAGE ?? 0x02,
  };
}

function extractEmbedHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return "embed";
  }
}

function createWebProgressQI(): unknown {
  const cu =
    typeof ChromeUtils !== "undefined"
      ? (ChromeUtils as unknown as {
          generateQI?: (interfaces: string[]) => unknown;
        })
      : (
          globalThis as unknown as {
            ChromeUtils?: {
              generateQI?: (interfaces: string[]) => unknown;
            };
          }
        ).ChromeUtils;
  if (typeof cu?.generateQI === "function") {
    return cu.generateQI([
      "nsIWebProgressListener",
      "nsISupportsWeakReference",
    ]);
  }
  return function QueryInterface(this: unknown) {
    return this;
  };
}

/**
 * Shared Chrome-privileged host for remote `<browser type="content" remote="true">`
 * embed portals (YouTube, Bilibili, Vimeo, Desmos, webpages). Used identically by
 * both embedded Zotero `<note-editor>` panes and detached standalone note windows.
 */
export class ChromeEmbedPortalHost {
  private win: Window;
  private containerEl: HTMLElement;
  private iframeEl: HTMLIFrameElement;
  private onStatus: (status: EmbedPortalStatusEvent) => void;
  private layerEl: HTMLElement;
  private portals = new Map<string, EmbedPortalEntry>();
  private hidden = false;
  private destroyed = false;

  constructor(
    win: Window,
    containerEl: HTMLElement,
    iframeEl: HTMLIFrameElement,
    onStatus: (status: EmbedPortalStatusEvent) => void,
    insertBeforeEl?: Node | null,
  ) {
    this.win = win;
    this.containerEl = containerEl;
    this.iframeEl = iframeEl;
    this.onStatus = onStatus;

    const doc = win.document;
    const layer = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "div",
    ) as unknown as HTMLElement;
    layer.className = EMBED_LAYER_CLASS;
    // Inline fallback styles ensure standalone windows work without external stylesheets
    layer.style.position = "absolute";
    layer.style.inset = "0";
    layer.style.pointerEvents = "none";
    layer.style.overflow = "hidden";
    layer.style.zIndex = "2";

    if (insertBeforeEl && insertBeforeEl.parentNode === containerEl) {
      containerEl.insertBefore(layer, insertBeforeEl);
    } else {
      containerEl.appendChild(layer);
    }
    this.layerEl = layer;
  }

  isSupported(): boolean {
    const doc = this.win.document as unknown as {
      createXULElement?: (tag: string) => Element;
    };
    return typeof doc.createXULElement === "function";
  }

  setVisible(visible: boolean): void {
    this.hidden = !visible;
    this.layerEl.style.display = visible ? "" : "none";
    if (!visible) {
      this.clear();
    }
  }

  clear(): void {
    if (this.portals.size === 0) {
      return;
    }
    for (const entry of this.portals.values()) {
      this.destroyEntry(entry);
    }
    this.portals.clear();
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.clear();
    this.layerEl.remove();
  }

  sync(embeds: EmbedPortalSlot[]): void {
    if (this.destroyed || this.hidden || !this.isSupported()) {
      return;
    }

    const activeIds = new Set<string>();
    const containerRect = this.containerEl.getBoundingClientRect();
    const iframeRect = this.iframeEl.getBoundingClientRect();
    const offsetLeft = iframeRect.left - containerRect.left;
    const offsetTop = iframeRect.top - containerRect.top;

    for (const slot of embeds.slice(0, MAX_EMBED_PORTALS)) {
      if (!isSafeExternalUrl(slot.src)) {
        continue;
      }
      activeIds.add(slot.id);

      let entry = this.portals.get(slot.id);
      if (entry && entry.src !== slot.src) {
        this.destroyEntry(entry);
        this.portals.delete(slot.id);
        entry = undefined;
      }

      if (!slot.visible) {
        if (entry) {
          entry.slotEl.style.display = "none";
        }
        continue;
      }

      if (!entry) {
        const created = this.createEntry(slot, offsetLeft, offsetTop);
        if (!created) {
          continue;
        }
        entry = created;
        this.portals.set(slot.id, entry);
      } else {
        this.applyGeometry(entry, slot, offsetLeft, offsetTop);
      }
    }

    for (const [id, entry] of Array.from(this.portals.entries())) {
      if (!activeIds.has(id)) {
        this.destroyEntry(entry);
        this.portals.delete(id);
      }
    }
  }

  private destroyEntry(entry: EmbedPortalEntry): void {
    entry.disposed = true;
    if (entry.initRafId !== null) {
      this.win.cancelAnimationFrame(entry.initRafId);
      entry.initRafId = null;
    }
    if (entry.checkTimerId !== null) {
      this.win.clearTimeout(entry.checkTimerId);
      entry.checkTimerId = null;
    }
    if (entry.slowTimerId !== null) {
      this.win.clearTimeout(entry.slowTimerId);
      entry.slowTimerId = null;
    }
    try {
      const wp =
        entry.browserEl.webProgress ??
        entry.browserEl.browsingContext?.webProgress;
      if (wp && entry.progressListener) {
        wp.removeProgressListener?.(entry.progressListener);
      }
    } catch {
      // Ignore listener teardown errors on dead browsers
    }
    entry.progressListener = null;
    if (entry.titleListener) {
      entry.browserEl.removeEventListener(
        "pagetitlechanged",
        entry.titleListener,
      );
      entry.titleListener = null;
    }
    try {
      entry.browserEl.destroy?.();
    } catch {
      // Ignore destroy errors during teardown
    }
    entry.slotEl.remove();
  }

  private applyGeometry(
    entry: EmbedPortalEntry,
    slot: EmbedPortalSlot,
    offsetLeft: number,
    offsetTop: number,
  ): void {
    entry.slotEl.style.display = "block";
    entry.slotEl.style.left = `${offsetLeft + slot.clipLeft}px`;
    entry.slotEl.style.top = `${offsetTop + slot.clipTop}px`;
    entry.slotEl.style.width = `${slot.clipWidth}px`;
    entry.slotEl.style.height = `${slot.clipHeight}px`;
    entry.slotEl.style.borderRadius = slot.bottomClipped ? "0" : "0 0 7px 7px";

    entry.browserEl.style.left = `${slot.innerOffsetLeft}px`;
    entry.browserEl.style.top = `${slot.innerOffsetTop}px`;
    entry.browserEl.style.width = `${slot.fullWidth}px`;
    entry.browserEl.style.height = `${slot.fullHeight}px`;
    entry.browserEl.style.minWidth = `${slot.fullWidth}px`;
    entry.browserEl.style.minHeight = `${slot.fullHeight}px`;
    entry.browserEl.style.maxWidth = `${slot.fullWidth}px`;
    entry.browserEl.style.maxHeight = `${slot.fullHeight}px`;
  }

  private createEntry(
    slot: EmbedPortalSlot,
    offsetLeft: number,
    offsetTop: number,
  ): EmbedPortalEntry | null {
    if (!isSafeExternalUrl(slot.src)) {
      return null;
    }
    const doc = this.win.document as unknown as Document & {
      createXULElement?: (tag: string) => Element;
    };
    if (typeof doc.createXULElement !== "function") {
      return null;
    }

    const slotEl = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "div",
    ) as unknown as HTMLElement;
    slotEl.className = EMBED_SLOT_CLASS;
    slotEl.dataset.embedId = slot.id;
    slotEl.style.position = "absolute";
    slotEl.style.overflow = "hidden";
    slotEl.style.pointerEvents = "none";
    slotEl.style.boxSizing = "border-box";

    const browserEl = doc.createXULElement(
      "browser",
    ) as unknown as RemoteBrowserElement;
    browserEl.className = EMBED_BROWSER_CLASS;
    browserEl.setAttribute("type", "content");
    browserEl.setAttribute("remote", "true");
    browserEl.setAttribute("maychangeremoteness", "true");
    browserEl.setAttribute("disableglobalhistory", "true");
    browserEl.style.position = "absolute";
    browserEl.style.display = "block";
    browserEl.style.border = "0";
    browserEl.style.margin = "0";
    browserEl.style.padding = "0";
    browserEl.style.opacity = "0";
    browserEl.style.pointerEvents = "none";
    browserEl.style.transition = "opacity 160ms ease";

    const hostLabel = extractEmbedHost(slot.src);
    const entry: EmbedPortalEntry = {
      id: slot.id,
      src: slot.src,
      slotEl,
      browserEl,
      progressListener: null,
      titleListener: null,
      state: "loading",
      checkTimerId: null,
      slowTimerId: null,
      initRafId: null,
      disposed: false,
    };

    this.applyGeometry(entry, slot, offsetLeft, offsetTop);

    slotEl.appendChild(browserEl);
    this.layerEl.appendChild(slotEl);

    // Flush layout synchronously so Gecko constructs `frameLoader.remoteTab`
    void browserEl.getBoundingClientRect();

    const markLoaded = () => {
      if (this.destroyed || entry.disposed || entry.state === "loaded") {
        return;
      }
      entry.state = "loaded";
      if (entry.checkTimerId !== null) {
        this.win.clearTimeout(entry.checkTimerId);
        entry.checkTimerId = null;
      }
      if (entry.slowTimerId !== null) {
        this.win.clearTimeout(entry.slowTimerId);
        entry.slowTimerId = null;
      }
      try {
        browserEl.docShellIsActive = true;
      } catch {
        // Ignore if docShellIsActive is read-only/unavailable
      }
      entry.slotEl.classList.add("is-loaded");
      entry.slotEl.classList.remove("is-error");
      entry.slotEl.style.pointerEvents = "auto";
      entry.browserEl.style.opacity = "1";
      entry.browserEl.style.pointerEvents = "auto";
      this.onStatus({ id: entry.id, state: "loaded" });
    };

    const markError = (message?: string) => {
      if (this.destroyed || entry.disposed) {
        return;
      }
      entry.state = "error";
      if (entry.checkTimerId !== null) {
        this.win.clearTimeout(entry.checkTimerId);
        entry.checkTimerId = null;
      }
      if (entry.slowTimerId !== null) {
        this.win.clearTimeout(entry.slowTimerId);
        entry.slowTimerId = null;
      }
      entry.slotEl.classList.remove("is-loaded");
      entry.slotEl.classList.add("is-error");
      entry.slotEl.style.pointerEvents = "none";
      entry.browserEl.style.opacity = "0";
      entry.browserEl.style.pointerEvents = "none";
      this.onStatus({
        id: entry.id,
        state: "error",
        message:
          message ||
          `Could not load ${hostLabel} inside note — click Open above.`,
      });
    };

    const onTitleChanged = () => {
      const curSpec = browserEl.currentURI?.spec ?? "";
      if (/^https?:\/\//i.test(curSpec)) {
        markLoaded();
      }
    };
    entry.titleListener = onTitleChanged;
    browserEl.addEventListener("pagetitlechanged", onTitleChanged);

    const startNavigation = (attempt: number): void => {
      if (this.destroyed || entry.disposed) {
        return;
      }
      try {
        if (
          !browserEl.mInitialized &&
          typeof browserEl.construct === "function"
        ) {
          browserEl.construct();
        }
      } catch (err) {
        ztoolkit.log("Failed to construct remote embed browser", err);
      }

      if (
        browserEl.isRemoteBrowser &&
        (!browserEl.frameLoader || !browserEl.frameLoader.remoteTab) &&
        attempt < 15
      ) {
        if (attempt === 1 && typeof browserEl.changeRemoteness === "function") {
          try {
            browserEl.changeRemoteness({ remoteType: "web" });
            browserEl.construct?.();
          } catch (err) {
            ztoolkit.log("Failed to initialize remoteType for embed", err);
          }
        }
        entry.initRafId = this.win.requestAnimationFrame(() => {
          entry.initRafId = null;
          startNavigation(attempt + 1);
        });
        return;
      }

      try {
        browserEl.docShellIsActive = true;
      } catch {
        // Ignore if docShellIsActive is unavailable
      }

      const wpConst = getWebProgressConstants();
      const wp =
        browserEl.webProgress ?? browserEl.browsingContext?.webProgress;
      if (wp && typeof wp.addProgressListener === "function") {
        const listener = {
          onLocationChange(
            progress: { isTopLevel?: boolean },
            _request: unknown,
            location: { spec?: string } | null,
            flags?: number,
          ) {
            if (!progress?.isTopLevel || !location?.spec) {
              return;
            }
            const spec = location.spec;
            if (spec === "about:blank") {
              return;
            }
            if (
              ((flags ?? 0) & wpConst.LOCATION_CHANGE_ERROR_PAGE) !== 0 ||
              spec.startsWith("about:neterror") ||
              spec.startsWith("about:certerror")
            ) {
              markError();
              return;
            }
            if (/^https?:\/\//i.test(spec)) {
              markLoaded();
            }
          },
          onStateChange(
            progress: { isTopLevel?: boolean },
            request: {
              name?: string;
              URI?: { spec?: string };
              originalURI?: { spec?: string };
            } | null,
            stateFlags: number,
            status: number,
          ) {
            if (!progress?.isTopLevel) {
              return;
            }
            if ((stateFlags & wpConst.STATE_STOP) === 0) {
              return;
            }
            const resolvedSpec =
              browserEl.currentURI?.spec ||
              request?.URI?.spec ||
              request?.originalURI?.spec ||
              request?.name ||
              "";
            if (resolvedSpec === "about:blank") {
              return;
            }
            if (
              resolvedSpec.startsWith("about:neterror") ||
              resolvedSpec.startsWith("about:certerror")
            ) {
              markError();
              return;
            }
            if (status === 0) {
              if (
                entry.state !== "error" &&
                (resolvedSpec === "" || /^https?:\/\//i.test(resolvedSpec))
              ) {
                markLoaded();
              }
              return;
            }
            if (
              (stateFlags & wpConst.STATE_IS_NETWORK) !== 0 &&
              status !== NS_BINDING_ABORTED &&
              entry.state !== "loaded"
            ) {
              markError();
            }
          },
          QueryInterface: createWebProgressQI(),
        };
        try {
          wp.addProgressListener(
            listener,
            wpConst.NOTIFY_STATE_DOCUMENT |
              wpConst.NOTIFY_STATE_NETWORK |
              wpConst.NOTIFY_STATE_WINDOW |
              wpConst.NOTIFY_LOCATION,
          );
          entry.progressListener = listener;
        } catch (err) {
          ztoolkit.log("Failed to attach webProgress listener to embed", err);
          markLoaded();
        }
      } else {
        markLoaded();
      }

      entry.checkTimerId = this.win.setTimeout(() => {
        entry.checkTimerId = null;
        if (!this.destroyed && !entry.disposed && entry.state === "loading") {
          const curSpec = browserEl.currentURI?.spec ?? "";
          if (
            curSpec.startsWith("about:neterror") ||
            curSpec.startsWith("about:certerror")
          ) {
            markError();
          } else if (/^https?:\/\//i.test(curSpec)) {
            markLoaded();
          }
        }
      }, 2500);

      entry.slowTimerId = this.win.setTimeout(() => {
        entry.slowTimerId = null;
        if (!this.destroyed && !entry.disposed && entry.state === "loading") {
          const curSpec = browserEl.currentURI?.spec ?? "";
          if (/^https?:\/\//i.test(curSpec)) {
            markLoaded();
            return;
          }
          ztoolkit.log(
            `Embed slow load (${slot.src}): currentURI=${curSpec || "(none)"}, remote=${Boolean(browserEl.isRemoteBrowser)}, hasRemoteTab=${Boolean(browserEl.frameLoader?.remoteTab)}`,
          );
          this.onStatus({
            id: entry.id,
            state: "loading",
            message: `Still connecting to ${hostLabel} (site may be slow or blocked by network) — click Open above.`,
          });
        }
      }, EMBED_SLOW_LOAD_MS);

      try {
        const svc =
          typeof Services !== "undefined"
            ? (Services as unknown as {
                io?: { newURI?: (spec: string) => unknown };
                scriptSecurityManager?: {
                  createNullPrincipal?: (
                    attrs: Record<string, never>,
                  ) => unknown;
                };
              })
            : undefined;
        const uriObj = svc?.io?.newURI?.(slot.src) ?? slot.src;
        const triggeringPrincipal =
          svc?.scriptSecurityManager?.createNullPrincipal?.({});
        const referrerInfo = createEmbedReferrerInfo(svc?.io);
        if (typeof browserEl.loadURI === "function") {
          const loadOptions: {
            triggeringPrincipal?: unknown;
            referrerInfo?: unknown;
          } = {};
          if (triggeringPrincipal) {
            loadOptions.triggeringPrincipal = triggeringPrincipal;
          }
          if (referrerInfo) {
            loadOptions.referrerInfo = referrerInfo;
          }
          browserEl.loadURI(uriObj, loadOptions);
        } else {
          browserEl.setAttribute("src", slot.src);
        }
      } catch (err) {
        ztoolkit.log("Failed to navigate remote embed browser", err);
        markError();
      }
    };

    startNavigation(0);

    return entry;
  }
}
