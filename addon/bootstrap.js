/**
 * Bootstrapped plugin lifecycle entry for Zotero 7+ / 8+ / 10+.
 * Registers chrome & content-accessible resource:// URIs, loads the bundled
 * plugin sandbox script, and delegates lifecycle events to Zotero.__addonInstance__.hooks.
 */

var chromeHandle = null;

function registerResourceProtocol(rootURI) {
  var resProto = Services.io
    .getProtocolHandler("resource")
    .QueryInterface(Components.interfaces.nsIResProtocolHandler);
  var baseURI = Services.io.newURI(rootURI + "content/");
  if (typeof resProto.setSubstitutionWithFlags === "function") {
    resProto.setSubstitutionWithFlags(
      "__addonRef__",
      baseURI,
      resProto.ALLOW_CONTENT_ACCESS || 1,
    );
  } else {
    resProto.setSubstitution("__addonRef__", baseURI);
  }
}

function unregisterResourceProtocol() {
  try {
    var resProto = Services.io
      .getProtocolHandler("resource")
      .QueryInterface(Components.interfaces.nsIResProtocolHandler);
    resProto.setSubstitution("__addonRef__", null);
  } catch (_err) {
    // Ignore cleanup errors during shutdown
  }
}

function destructChromeHandle() {
  if (chromeHandle) {
    try {
      chromeHandle.destruct();
    } catch (_err) {
      // Ignore cleanup errors during shutdown
    }
    chromeHandle = null;
  }
}

function install(_data, _reason) {}

async function startup({ id, version, rootURI }, _reason) {
  // Guard against repeated startup calls without leaking prior chrome handles
  destructChromeHandle();

  var aomStartup = Components.classes[
    "@mozilla.org/addons/addon-manager-startup;1"
  ].getService(Components.interfaces.amIAddonManagerStartup);
  var manifestURI = Services.io.newURI(rootURI + "manifest.json");
  chromeHandle = aomStartup.registerChrome(manifestURI, [
    ["content", "__addonRef__", rootURI + "content/"],
  ]);
  registerResourceProtocol(rootURI);

  const ctx = { id, version, rootURI };
  ctx._globalThis = ctx;

  const scriptURI = `${rootURI}content/scripts/__addonRef__.js`;
  try {
    if (typeof Services.scriptloader.loadSubScriptWithOptions === "function") {
      Services.scriptloader.loadSubScriptWithOptions(scriptURI, {
        target: ctx,
        ignoreCache: true,
      });
    } else {
      Services.scriptloader.loadSubScript(scriptURI, ctx);
    }
    await Zotero.__addonInstance__?.hooks.onStartup();
  } catch (err) {
    unregisterResourceProtocol();
    destructChromeHandle();
    throw err;
  }
}

async function onMainWindowLoad({ window }, _reason) {
  await Zotero.__addonInstance__?.hooks.onMainWindowLoad(window);
}

async function onMainWindowUnload({ window }, _reason) {
  await Zotero.__addonInstance__?.hooks.onMainWindowUnload(window);
}

async function shutdown(_data, reason) {
  const isAppShutdown =
    typeof APP_SHUTDOWN !== "undefined" && reason === APP_SHUTDOWN;
  if (isAppShutdown) {
    // Flush all open embedded and standalone note editors synchronously while
    // Zotero's SQLite database is still open, without leaking addShutdownListener closures.
    await Zotero.__addonInstance__?.hooks.onAppShutdown?.();
    return;
  }

  try {
    await Zotero.__addonInstance__?.hooks.onShutdown?.();
  } finally {
    unregisterResourceProtocol();
    destructChromeHandle();
  }
}

async function uninstall(_data, _reason) {}
