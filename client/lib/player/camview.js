// camview — a refresh keeps the camera: its angle and distance are left in this tab's storage as the page goes, and put back when
// the same world is reloaded and my body is back where it stood. Any other arrival gets the camera behind the body (restore.js).
const KEY = 'ew-cam-view';
const reloaded = () => { try { return performance.getEntriesByType('navigation')[0]?.type === 'reload'; } catch { return false; } };

export function keepCamView({ world, camView, win = globalThis }) {
  win.addEventListener('pagehide', () => { try { win.sessionStorage.setItem(KEY, JSON.stringify({ world: world(), ...camView() })); } catch { /* private mode */ } });
}
/** The kept view for `world` if this page is a reload, once; else null. */
export function takeCamView({ world, win = globalThis, isReload = reloaded }) {
  let v = null;
  try { v = JSON.parse(win.sessionStorage.getItem(KEY) ?? 'null'); win.sessionStorage.removeItem(KEY); } catch { return null; }
  return isReload() && v?.world === world && [v.yaw, v.pitch, v.dist].every(Number.isFinite) ? v : null;
}
