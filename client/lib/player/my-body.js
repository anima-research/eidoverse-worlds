import { CONFIG, bus, report, tee } from '../base.js';
import { DEFAULT_BODY } from '../../../shared/avatar-defs.js';
import { releaseBodyGate } from '../render/body-gate.js';
import { armFlightForBody, folded } from './controller.js';
import { makeAvatar } from '../avatar/avatar.js';
import { contributeThumbnail } from '../avatar/avatar-thumbnail.js';
import { setMyAvatarPath, wireAvatarSwitch } from '../edit/catalog.js';
import { toast } from '../ui/ui.js';
import { net } from '../net.js';
import { loadBodyPrefs, saveBodyPrefs } from '../../../shared/body-scale.js';

const want = CONFIG.params.get('avatar') || localStorage.getItem('ew-avatar-name') || 'claude';
let myAvatarName = want.includes('/') ? want.split('/').pop().replace(/\.(?:vrm|glb).*$/, '') : want;
let myAvatarPath = want.includes('/') ? want : null;
if (!myAvatarPath) {
  try {
    const c = JSON.parse(localStorage.getItem('ew-avatar-path') ?? 'null');
    if (c?.name === want && typeof c.path === 'string') myAvatarPath = c.path;
  } catch { }
}
if (myAvatarPath) setMyAvatarPath(myAvatarPath);
export const rosterLazy = () => fetch('/avatars').then((r) => r.json()).catch(() => []);
const rosterEarly = myAvatarPath ? null : rosterLazy();
// Warm boots still REFRESH the stored resolution in the background: the cached
// path carries a frozen ?v= stamp, so a redeployed avatar would otherwise replay
// from HTTP cache forever. The cached path wins this boot; the next reload wears
// the new version.
if (myAvatarPath) {
  rosterLazy().then((list) => {
    const fresh = (list ?? []).find((a) => a.name === myAvatarName)?.path;
    if (fresh && fresh !== myAvatarPath) {
      try { localStorage.setItem('ew-avatar-path', JSON.stringify({ name: myAvatarName, path: fresh })); } catch { /* private mode */ }
      console.log(`[avatar] ${myAvatarName} was updated on the server — reload to wear the new version`);
    }
  });
}
/** The body path: cache, else whichever of (early fetch | snapshot roster)
 *  lands first. Nothing here ever blocked the module graph. */
export async function resolveMyAvatarPath() {
  if (myAvatarPath) return myAvatarPath;
  const fromBus = new Promise((res) => {
    const off = bus.on('avatars', (l) => { off(); res(l); });
    setTimeout(() => { off(); res(null); }, 8000);
  });
  const list = net.avatars ?? await Promise.race([rosterEarly, fromBus]) ?? [];
  myAvatarPath = (list ?? []).find((a) => a.name === want)?.path ?? DEFAULT_BODY;
  try { localStorage.setItem('ew-avatar-path', JSON.stringify({ name: want, path: myAvatarPath })); } catch { /* private mode */ }
  setMyAvatarPath(myAvatarPath);
  return myAvatarPath;
}

/** What the wire announces as my body: the resolved path, or the bare name —
 *  the server resolves names for everyone else's view either way. */
export function getMyAvatarPath() { return myAvatarPath ?? want; }
export function getMyAvatarName() { return myAvatarName; }
export function announceWorn(name, path) { if (name) bus.emit('avatar-worn', { name, path: path ?? null }); }

/** The join screen (and the bad-key re-prompt) hands a choice here. `remember` is the
 *  join screen's cache write; the bad-key path never persisted, and still
 *  doesn't. */
export function chooseAvatar(path, name, { remember = false } = {}) {
  myAvatarPath = path; myAvatarName = name; setMyAvatarPath(path);
  if (remember) {
    try { localStorage.setItem('ew-avatar-path', JSON.stringify({ name, path })); } catch { /* private mode */ }
  }
}

let me = null;
let seenFirstBody = false;
export function getMe() { return me; }
let lsRef = null;
try { lsRef = globalThis.localStorage ?? null; } catch { lsRef = null; }
export function myBodyPrefs() { return loadBodyPrefs(lsRef, getMyAvatarName()); }
function applyMyBodyPrefs(av) {
  if (!av) return;
  const p = myBodyPrefs();
  av.setUserScale?.(p.scale);
  av.setPlateY?.(p.plateY);
}
/** Profile › Avatar writes here: { scale?, plateY? } for the body you have on, saved and worn at once. `name` is for a
 *  write that outlived its body (bodies.js's rest-timer save after a switch): saved under it, worn only if still on. */
export function setMyBodyPref(patch, name = getMyAvatarName()) {
  const p = saveBodyPrefs(lsRef, name, patch);
  if (name !== getMyAvatarName()) return p;
  if (me) { me.setUserScale?.(p.scale); me.setPlateY?.(p.plateY); }
  bus.emit('body-prefs', p);
  return p;
}

export function setMe(av) {
  me = av;
  if (av && av.id !== CONFIG.name) av.setName?.(CONFIG.name);   // the name changed while the body was loading
  applyMyBodyPrefs(av);
  if (me) {
    me.hydrateClips?.();
    releaseBodyGate('body on screen');
    if (!seenFirstBody) { seenFirstBody = true; tee(`[body] on screen +${(performance.now() / 1000).toFixed(1)}s`); }
    else tee(`[body] changed → ${getMyAvatarName()}`);
  }
  bus.emit('avatar-worn', me ? getMyAvatarName() : null);
  if (me) me.wingsFolded = folded();
  armFlightFor(av);
}

function armFlightFor(av) {
  const say = armFlightForBody(av, 'me');
  if (say) toast?.(say);
}

wireAvatarSwitch(async (path, name) => {
  if (path === myAvatarPath && !me?.isCapsule) return;
  toast(`changing into ${name}…`, 'info', 3000);
  try {
    const next = await makeAvatar(CONFIG.name, path, { urgent: true });
    if (net.joined) bus.emit('body-changing');   // the join below, for a hold: said while I still have the limb that held
    me?.dispose();
    myAvatarPath = path;
    myAvatarName = name;
    announceWorn(name, path);
    setMyAvatarPath(path);
    setMe(next);
    localStorage.setItem('ew-avatar-name', name);
    { const u = new URL(location.href); if (u.searchParams.has('avatar')) { u.searchParams.delete('avatar'); history.replaceState(null, '', u); } }   // the link's body is the one I arrived in: a refresh wears this one
    contributeThumbnail(name, next.vrm, CONFIG.token, { path });
    if (net.joined) {
      const { sendJoin } = await import('../net.js');
      sendJoin();
    }
  } catch (e) { report(`avatar switch ${name}`, e); }
});

bus.on('avatar-updated', ({ path, name, fresh }) => {
  if (myAvatarPath?.split('?')[0] === path) {
    toast(`your body "${name}" was updated — refreshing`, 'info');
    myAvatarPath = fresh;
    makeAvatar(CONFIG.name, fresh, { urgent: true }).then((av) => { me?.dispose(); setMe(av); }).catch((e) => report('reload avatar', e));
  }
});
