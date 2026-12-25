import { bus, wornNameOf } from '../base.js';
import { net } from '../net.js';
import { renderDOM } from '../edit/field-panels.js';
import { switchAvatar } from '../edit/catalog.js';
import { chooseAvatars } from '../edit/upload.js';
import { getMyAvatarName, getMe, myBodyPrefs, setMyBodyPref } from '../player/my-body.js';
import { BODY_SCALE_MIN, BODY_SCALE_MAX, PLATE_Y_MIN, PLATE_Y_MAX } from '../../../shared/body-scale.js';

const WORN_LS = 'ew-worn';
let worn = [];
try { worn = JSON.parse(localStorage.getItem(WORN_LS) || '[]'); } catch { worn = []; }
if (!Array.isArray(worn)) worn = [];
function noteWorn(v) {
  const name = wornNameOf(v);
  if (!name) return;
  worn = [name, ...worn.filter((n) => n !== name)].slice(0, 24);
  try { localStorage.setItem(WORN_LS, JSON.stringify(worn)); } catch { /* private mode */ }
}
bus.on('avatar-worn', noteWorn);

function fields() {
  const cur = getMyAvatarName();
  const roster = net.avatars ?? [];
  const mine = worn.filter((n) => roster.some((a) => a.name === n) || n === cur);
  return [
    { t: 'info', label: 'Wearing', value: getMe()?.isCapsule ? 'The capsule (no body would load)' : getMe() ? (cur ?? 'None') : 'None' },
    ...thisBodyFields(),
    { t: 'btn', k: 'upload', label: 'Upload…', name: 'Upload an avatar (.vrm or .glb)', deskOnly: true },
    { t: 'info', label: '', value: 'or drag a .vrm onto the page', deskOnly: true },
    { t: 'list', label: 'My avatars', empty: 'Nothing worn yet — try one from World › Avatar',
      rows: mine.map((n) => {
        const a = roster.find((x) => x.name === n);
        const onMe = n === cur && !!getMe() && !getMe()?.isCapsule;
        return { id: n, label: n, sub: a?.height ? `${a.height.toFixed(2)} m` : undefined, active: onMe,
          actions: onMe ? [] : [{ k: 'wear', label: 'Wear' }] };
      }) },
  ];
}
const pct = (x) => Math.round(x * 100);
function thisBodyFields() {
  const me = getMe();
  if (!me || me.isCapsule) return [];
  const name = getMyAvatarName() ?? 'this body';
  const saved = myBodyPrefs(), p = { scale: me.userScale ?? saved.scale, plateY: me.plateY ?? saved.plateY };
  const base = (net.avatars ?? []).find((a) => a.name === name)?.height ?? me._plateRest?.height ?? null;
  const cm = Math.round(p.plateY * 100);
  return [
    { t: 'range', k: 'body-scale', label: 'Size', value: pct(p.scale), min: pct(BODY_SCALE_MIN), max: pct(BODY_SCALE_MAX), step: 1, dp: 0, unit: '%' },
    { t: 'info', label: 'Height', value: base ? `${(base * p.scale).toFixed(2)} m${p.scale !== 1 ? ` (${base.toFixed(2)} m at 100%)` : ''}` : `${pct(p.scale)}% of authored` },
    { t: 'range', k: 'plate-y', label: 'Nameplate', value: cm, min: pct(PLATE_Y_MIN), max: pct(PLATE_Y_MAX), step: 1, dp: 0, unit: ' cm' },
    { t: 'info', label: 'Plate', value: cm === 0 ? 'Auto — over the measured crown' : `Auto ${cm > 0 ? '+' : '−'}${Math.abs(cm)} cm${p.scale !== 1 ? ` (× ${pct(p.scale)}% size)` : ''}` },
    ...(p.scale !== 1 ? [{ t: 'btn', k: 'body-scale-reset', label: 'Size: back to 100%' }] : []),
    ...(cm !== 0 ? [{ t: 'btn', k: 'plate-y-reset', label: 'Nameplate: back to auto' }] : []),
  ];
}
const SAVE_MS = 250;
let pending = null, saveTimer = 0;
function flushBodyPrefs() {
  clearTimeout(saveTimer); saveTimer = 0;
  if (pending) { const p = pending; pending = null; setMyBodyPref(p.patch, p.name); }
}
function liveBodyPref(patch) {
  const me = getMe(), name = getMyAvatarName();
  if (pending && pending.name !== name) flushBodyPrefs();
  if (patch.scale != null) me?.setUserScale?.(patch.scale);
  if (patch.plateY != null) me?.setPlateY?.(patch.plateY);
  pending = { name, patch: { ...pending?.patch, ...patch } };
  clearTimeout(saveTimer); saveTimer = setTimeout(flushBodyPrefs, SAVE_MS);
}
function bodyDispatch(k, v) {
  if (k === 'body-scale' && Number.isFinite(+v)) liveBodyPref({ scale: +v / 100 });
  else if (k === 'plate-y' && Number.isFinite(+v)) liveBodyPref({ plateY: +v / 100 });
  else if (k === 'body-scale-reset') { flushBodyPrefs(); setMyBodyPref({ scale: 1 }); }
  else if (k === 'plate-y-reset') { flushBodyPrefs(); setMyBodyPref({ plateY: 0 }); }
  else return false;
  bus.emit('xr:repaint');
  return true;
}

function dispatch(k, id) {
  if (bodyDispatch(k, id)) { if (/-reset$/.test(k)) repaintAll(); return; }
  if (k === 'upload') { chooseAvatars(); return; }
  if (k !== 'wear' && k !== 'row') return;
  const a = (net.avatars ?? []).find((x) => x.name === id);
  if (a) switchAvatar(a.path, a.name);
}

const repaints = new Set();
const repaintAll = () => { for (const r of repaints) r(); };
export const bodiesFields = fields;
export const bodiesDispatch = dispatch;
export function mountBodies(host) {
  host.classList.add('schema-panel');
  const scroll = document.createElement('div');
  scroll.className = 'schema-scroll';
  host.append(scroll);
  const repaint = () => renderDOM(scroll, fields(), dispatch);
  repaint();
  repaints.add(repaint);
  bus.on('avatars', repaint);
  bus.on('avatar-worn', repaint);
  // a slider fires `input` all the way through a drag (applied live, no repaint — a rebuild would drop the thumb under
  // the pointer); `change` is the release, and that is when the height and plate readouts catch up
  host.addEventListener('change', (e) => { if (e.target?.classList?.contains('sp-range')) { flushBodyPrefs(); repaint(); } });
  return repaint;
}
