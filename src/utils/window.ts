export function isWindowAlive(win?: Window): win is Window {
  return Boolean(win && !Components.utils.isDeadWrapper(win) && !win.closed);
}
