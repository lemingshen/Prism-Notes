import {
  BasicTool,
  ClipboardHelper,
  DialogHelper,
  FilePickerHelper,
  KeyboardManager,
  makeHelperTool,
  ProgressWindowHelper,
  ReaderTool,
  UITool,
  unregister,
} from "zotero-plugin-toolkit";
import { config } from "../../package.json";

export { createZToolkit };

function createZToolkit() {
  const _ztoolkit = new ZoteroToolkit();
  initZToolkit(_ztoolkit);
  return _ztoolkit;
}

function initZToolkit(_ztoolkit: ZoteroToolkit) {
  const env = __env__;
  _ztoolkit.basicOptions.log.prefix = `[${config.addonName}]`;
  _ztoolkit.basicOptions.log.disableConsole = env === "production";
  _ztoolkit.UI.basicOptions.ui.enableElementJSONLog = env === "development";
  _ztoolkit.UI.basicOptions.ui.enableElementDOMLog = env === "development";
  _ztoolkit.basicOptions.api.pluginID = config.addonID;
  _ztoolkit.ProgressWindow.setIconURI(
    "default",
    `chrome://${config.addonRef}/content/icons/favicon.png`,
  );
}

/**
 * On-demand toolkit bundling only the helpers Prism Notes uses.
 */
class ZoteroToolkit extends BasicTool {
  UI: UITool;
  Keyboard: KeyboardManager;
  Reader: ReaderTool;
  Clipboard: typeof ClipboardHelper;
  FilePicker: typeof FilePickerHelper;
  ProgressWindow: typeof ProgressWindowHelper;
  Dialog: typeof DialogHelper;

  constructor() {
    super();
    this.UI = new UITool(this);
    this.Keyboard = new KeyboardManager(this);
    this.Reader = new ReaderTool(this);
    this.Clipboard = makeHelperTool(ClipboardHelper, this);
    this.FilePicker = makeHelperTool(FilePickerHelper, this);
    this.ProgressWindow = makeHelperTool(ProgressWindowHelper, this);
    this.Dialog = makeHelperTool(DialogHelper, this);
  }

  unregisterAll() {
    unregister(this);
  }
}
