import { LAYERS, LAYER_KEY, defaultLayer } from './layers.js';
import * as OP from './requests.js';
import { decalOf } from './decal.js';
import { normalizePicture, PICTURE_LIT, PICTURE_DESCRIPTION_MAX, DESCRIPTION_HINT } from './picture.js';
import { normalizeSound, SOUND_DESCRIPTION_MAX, SOUND_DESCRIPTION_HINT, SOUND_MAX_RADIUS } from './sound.js';
import { normalizeVideo, admittedSources, VIDEO_DESCRIPTION_MAX, VIDEO_DESCRIPTION_HINT, VIDEO_MAX_RADIUS } from './video.js';
import { mediaTier, tierWords } from './media-src.js';
import { graphemes } from './text.js';
import { AXES, POSITIVE_AXES } from './axes.js';
import { ESSENTIAL_NAMES, instanceOf, effectFor, effectBlobName, modernize, instanceProblem, paramShown, essentialNameOf, angleParam, unchangedStoredAt } from './particle-effects.js';
import { readOut, readLine } from './a11y.js';
import { COMPONENTS as SPEC, registered, outOfRange, rangeWords, statusOf, LIGHT_READS, lightReaders, lightDefault } from './protocol/component-spec.js';
import { isObj } from './protocol/is.js';
import { schemaRefusal } from './protocol/schema-check.js';
import { componentsOf, addable, RECORDS, compRefusal, LIGHT_DEFAULTS, MESH_SHAPES, lightOf } from './components.js';
import { draftsRead, readsDraft, isTrusted, toggleTrusted, TRUSTED, UNPROVEN_HINT } from './drafts.js';
import { compileShader } from './shader-lang.js';
import { INSTANCES, countInstances, describeInstances } from './instances.js';
import { socketsIn } from './socket-body.js';
import { grabOf, checkGrabbable, DEFAULTS as GRAB_DEFAULTS, WHO as GRAB_WHO, HOLDS as GRAB_HOLDS, HOLD_POSES as GRAB_HOLD_POSES, RELEASES as GRAB_RELEASES } from './grab.js';
import { eulerFromQ, qFromEuler, rotOrderOf, ROT_MODES, QUAT_MODE, R2D } from './euler.js';
import { qNorm, qHeading, qFromYaw, qWithHeading, qRotate } from './rot.js';
import { scale3, scaleWire, entScale } from './scale3.js';
import { localOf, parentOps, childrenOf, worldPose } from './hierarchy.js';
import { recordOf } from './protocol/view.js';
import { ROOM_BOX } from './zone.js';
import { moves, movesWhole } from './gi-bake.js';
import { partSlot, motionNode, rateOf } from './protocol/names.js';
import { modelWord } from './eido.js';
import { isBase } from './protocol/roles.js';
import { DESCRIPTORS, fieldOf, claimOf, CLAIMED_KEYS, editorDefault, toWire } from './descriptors.js';

import { recordComponents } from './protocol/view.js';
export { AXES };
/** Which channels a whole-entity motion moves: { t: Set of translate axes, r: Set of rotate axes }. */
export function motionChannels(m) {
  const all = new Set(['x', 'y', 'z']), none = () => new Set();
  const letter = (axis, dflt) => { const v = typeof axis === 'string' ? AXES[axis.toLowerCase()] : Array.isArray(axis) ? axis : AXES[dflt];
    if (!v) return all; const nz = [0, 1, 2].filter((i) => Math.abs(v[i]) > 1e-9); return nz.length === 1 ? new Set(['xyz'[nz[0]]]) : all; };
  const pivoted = Array.isArray(m?.pivot) && m.pivot.some((n) => Math.abs(n) > 1e-9);
  switch (m?.type) {
    case 'spin': return { t: pivoted ? all : none(), r: letter(m.axis, 'y') };
    case 'pendulum': return { t: pivoted ? all : none(), r: letter(m.axis, 'x') };
    case 'oscillate': return { t: letter(m.axis, 'y'), r: none() };
    case 'orbit': return { t: new Set(['x', 'z']), r: m.face === false ? none() : new Set(['y']) };
    case 'path': return { t: all, r: m.rot === false ? none() : new Set(['y']) };
    default: return { t: all, r: all };
  }
}
export const MOTION_TYPES = ['pendulum', 'spin', 'orbit', 'oscillate', 'path'];
/** A motion's type → its card's name (the type is the card). */
export const MOTION_CARD = Object.freeze({ pendulum: 'Pendulum', spin: 'Spin', orbit: 'Orbit', oscillate: 'Oscillate', path: 'Path' });
export const PARTICLE_PRESETS = ESSENTIAL_NAMES;
const round = (v, dp = 3) => +(+v).toFixed(dp);
/** A row's hard limits ({min?, max?}) and unit from the registry (componentspec ranges / units): the one place a field's
 *  limits are written. A card's own channel rows (a vec3's x/y/z, a physics number typed as text) read them through this. */
export function limitsOf(comp, field) {
  const r = SPEC[comp]?.ranges?.[field]; const u = SPEC[comp]?.units?.[field];
  const out = {};
  if (r && r.maxLen === undefined && r.maxItems === undefined) { if (r.min !== undefined) out.min = r.min; else if (r.gt !== undefined) out.min = r.gt; if (r.max !== undefined) out.max = r.max; }
  if (typeof u === 'string') out.unit = u;
  return out;
}

const NUMBER_RE = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const DEG_SUFFIX = /\s*(°|deg|degrees?)$/i, RAD_SUFFIX = /\s*(rad|radians?)$/i;
/** Typed entry → number, with Maya's relative operators ("+=1", "-=0.5", "*=-1", "/=2", "+=10%"). null = not a number.
 *  The whole entry is read: trailing text is refused, never dropped ("90abc" and "0x10" are not numbers).
 *  An angle field (deg: true, or unit '°') is typed in degrees: "90", "90°" and "90deg" are the same, and a value may say
 *  it is radians by name, "1.5708rad" (Blender's unit suffix), only as a whole value, not with relative math. Nothing
 *  ever reads a unit from how big the number is. Any other field may carry its own unit ("2m" where unit is 'm'). */
export function parseEntry(text, current, { deg = false, unit } = {}) {
  if (typeof text === 'number') return Number.isFinite(text) ? text : null;
  let t = String(text).trim();
  const angle = deg || unit === '°';
  let rad = false;
  if (angle && RAD_SUFFIX.test(t)) { rad = true; t = t.replace(RAD_SUFFIX, ''); }
  else if (angle && DEG_SUFFIX.test(t)) t = t.replace(DEG_SUFFIX, '');
  else if (unit && unit !== '°' && t.endsWith(unit)) t = t.slice(0, -unit.length).trimEnd();
  const m = /^([+\-*/])=\s*(\S+?)\s*(%?)$/.exec(t);
  if (m) {
    if (rad || !NUMBER_RE.test(m[2])) return null;
    let n = +m[2];
    if (m[3]) n = current * n / 100;
    const r = m[1] === '+' ? current + n : m[1] === '-' ? current - n : m[1] === '*' ? current * n : n ? current / n : NaN;
    return Number.isFinite(r) ? r : null;
  }
  if (!NUMBER_RE.test(t)) return null;
  const v = +t;
  return Number.isFinite(v) ? (rad ? v * R2D : v) : null;
}

function axisName(m, def, letters = AXES) {
  const a = m.axis;
  if (typeof a === 'string' && AXES[a.toLowerCase()]) return a.toLowerCase();
  if (Array.isArray(a) && a.length === 3) {
    for (const [k, v] of Object.entries(letters)) if (v.every((c, i) => c === a[i])) return k;
    return JSON.stringify(a);
  }
  return def;
}
function axisWrite(raw) {
  if (typeof raw === 'string' && raw.startsWith('[')) { let v; try { v = JSON.parse(raw); } catch {} return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? v : null; }
  return AXES[String(raw).toLowerCase()] ? String(raw).toLowerCase() : null;
}
function rowOf(card, k, bag, over = {}) {
  const f = fieldOf(card, k); const { def: offersDef, absent, sparse: _s, clears: _c, own: _o, wdp: _w, ...widget } = f?.ui ?? {};
  const t = over.t ?? widget.t;
  const def = f ? editorDefault(card, k) : undefined;
  let value = f && f.path != null ? (f.wire ? f.wire.from(bag?.[f.path], bag) : bag?.[f.path]) : undefined;
  if (t === 'check') value = def ? value !== false : value === true;
  else value = value ?? absent ?? def;
  return { ...widget, t, k, value, ...(def !== undefined && offersDef !== false && t !== 'check' ? { def } : {}), ...(f?.doc && over.hint === undefined ? { hint: f.doc } : {}), ...over };
}
const compLight = (ent) => isObj(ent?.light);
const lightReads = (kind, k) => Object.hasOwn(LIGHT_READS, kind) && LIGHT_READS[kind].includes(k);
const compMesh = (ent) => isObj(ent?.mesh) && ent.model == null && MESH_SHAPES.includes(ent.mesh.shape);
const uprightHint = (ent) => (ent?.q && Math.abs(ent.q[0]) < 1e-12 && Math.abs(ent.q[2]) < 1e-12 ? [0, ent.yaw ?? 0, 0] : null);
const motionKeys = (ent) => Object.keys(recordComponents(ent)).filter((k) => (k === 'motion' || k.startsWith('motion:')) && ent[k] && typeof ent[k] === 'object' && MOTION_TYPES.includes(ent[k]?.type));

const socketsOf = (id, live) => (live?.world ? socketsIn(live.world, id, { all: true }) : []);
const SHADER_KEY = 'antra/shader';
const INSTANCES_NOTHING = 'this draws no copies: give at: [[x, y, z], …] (copies placed by hand) or scatter: {count, shape, radius} (copies from a seed)';
const draftTrustButton = (name, live) => (isTrusted(name, live.trusted)
  ? { t: 'btn', k: 'trust', label: 'stop trusting it in this world', hint: `Takes ${name} off this world's trusted list: back to a draft (amber), offered under "drafts". Nothing stored changes.` }
  : { t: 'btn', k: 'trust', label: 'trust this in this world', hint: "Not engine-official, but used and trusted in this world: the owner's word (@world.trusted-components). It moves into the main Add Component list with a blue chip. The engine still doesn't read it." });
/** What a model's material is where the page can't say: glTF's own defaults, and three's. */
const MAT_BARE = { roughness: 1, metalness: 0, opacity: 1, emissiveStrength: 1 };
const HAND = {
  Transform: { read: 'inspectSchema: the pos and rot groups', write: 'editOps: case pos, case rot, and the compose after the loop' },
  Sockets: {
    read(socks, world) {
      const rows = socks.map((x) => { const L = localOf(world[x.id] ?? {}, world); const st = x.station;
        const anim = typeof st?.anim === 'string' ? st.anim : st?.anim ? 'a blend' : null;
        return { id: x.id, label: x.name, sub: `(${(L.pos ?? [0, 0, 0]).map((v) => (+v).toFixed(2)).join(', ')})${x.sock.part ? ` · rides ${x.sock.part}` : ''} · ${st ? `${st.action ?? 'sit'}${anim ? ` (${anim})` : ''}` : 'things attach'}`, actions: [{ k: 'del', label: '✕', danger: true }] }; });
      return { group: 'sockets', label: 'sockets', fields: [
        { t: 'list', k: 'slots', empty: 'no sockets yet', rows },
        { t: 'info', k: 'kids', label: 'socket children', value: `${socks.map((x) => `${x.name} (${x.id})`).join(', ')}: each a thing of its own (its pos, rot, socket and station)` },
        { t: 'btn', k: 'add', label: '+ socket here', hint: 'click the spot on the thing where a body (or a thing) attaches', client: true }] };
    },
    write({ id, k, raw, socks, ops, errors }) {
      if (k !== 'del') { errors.push(`sockets.${k}: a socket is a thing of its own: edit its id (pos.*, rot.*, comp.socket, comp.station)`); return; }
      const x = socks.find((s) => s.id === raw || s.name === raw);
      if (!x) { errors.push(`sockets.del: ${id} has no socket ${JSON.stringify(raw)}`); return; }
      ops.push(OP.remove(x.id));
    },
  },
  Shader: {
    keys: (c) => Object.keys(c).filter((k) => (k === SHADER_KEY || k.startsWith(`${SHADER_KEY}:`)) && c[k] && typeof c[k] === 'object' && !Array.isArray(c[k])),
    read(c, live) {
      const fields = [];
      for (const key of HAND.Shader.keys(c)) {
        const slot = key === SHADER_KEY ? null : key.slice(SHADER_KEY.length + 1); const pre = slot ? `slot|${slot}|` : '';
        const code = typeof c[key].code === 'string' ? c[key].code : ''; const r = compileShader(code);
        const zeros = (u) => (u.type === 'float' ? '0' : `[${Array(+u.type.slice(3)).fill(0).join(', ')}]`);
        if (slot) fields.push({ t: 'info', k: `${pre}head`, label: '', value: `${slot} only` });
        fields.push({ t: 'text', k: `${pre}code`, label: 'code', value: code, multiline: true, placeholder: 'color = baseColor;',
            hint: 'What it looks like, as code: assign color, emissive, roughness, metalness, opacity, position or normal. It may read position, normal, uv, time, baseColor and more, and call sin, mix, noise, fbm… (docs/guide/SHADERS.md).' },
          r.ok ? { t: 'info', k: `${pre}says`, label: 'writes', value: [...Object.keys(r.outputs), ...(r.discard !== null ? ['discard'] : [])].join(', ') }
            : { t: 'info', k: `${pre}says`, label: 'problem', value: `line ${r.error.line}, column ${r.error.col}: ${r.error.message}` },
          { t: 'text', k: `${pre}params`, label: 'params', value: c[key].params && typeof c[key].params === 'object' ? JSON.stringify(c[key].params) : '',
            placeholder: r.ok && r.uniforms.length ? `{${r.uniforms.map((u) => `"${u.name}": ${zeros(u)}`).join(', ')}}` : 'its uniforms, as JSON',
            hint: `The code's uniforms by name, as JSON: a number, or a list for a vec. ${r.ok && r.uniforms.length ? `This code declares ${r.uniforms.map((u) => `${u.name} (${u.type})`).join(', ')}.` : 'This code declares none (uniform float speed;).'} One left out reads the thing's own params, else 0.` });
      }
      if (live.mayTrust === true) fields.push(draftTrustButton(SHADER_KEY, live));
      return { group: 'ashader', label: 'Shader', types: HAND.Shader.keys(c), fields };
    },
    write({ k, raw, c, comps, errors, ops = [], live = {} }) {
      if (k === 'trust') { ops.push(trustOp(SHADER_KEY, live)); return; }
      const m = /^slot\|([^|]+)\|(.+)$/.exec(k); const ck = m ? `${SHADER_KEY}:${m[1]}` : SHADER_KEY; const fk = m ? m[2] : k;
      const next = { ...(comps.get(ck) ?? (c[ck] && typeof c[ck] === 'object' ? c[ck] : {})) };
      if (fk === 'code') {
        const code = String(raw ?? ''); const r = compileShader(code);
        if (!r.ok) { errors.push(`ashader.${k}: line ${r.error.line}, column ${r.error.col}: ${r.error.message}`); return; }
        next.code = code;
      } else if (fk === 'params') {
        const t = typeof raw === 'string' ? raw.trim() : raw;
        if (t === '' || t == null) delete next.params;
        else { let v = t; if (typeof t === 'string') { try { v = JSON.parse(t); } catch (e) { errors.push(`ashader.${k}: not valid JSON (${e.message})`); return; } }
          const bad = !v || typeof v !== 'object' || Array.isArray(v) ? 'an object, {"name": number}' : Object.entries(v).find(([, x]) => !(Number.isFinite(x) || (Array.isArray(x) && x.length >= 2 && x.length <= 4 && x.every(Number.isFinite))))?.[0];
          if (bad) { errors.push(`ashader.${k}: ${bad.startsWith('an ') ? bad : `'${bad}' must be a number, or a list of 2 to 4 numbers`}`); return; }
          next.params = v; }
      } else { errors.push(`ashader.${k}: no such field`); return; }
      comps.set(ck, next);
    },
  },
  Instances: {
    read(c, id, live) {
      const says = describeInstances(c[INSTANCES]);
      const fields = [{ t: 'info', k: 'says', label: says ? 'draws' : 'problem', value: says ?? INSTANCES_NOTHING,
        hint: 'at: [[x, y, z, yaw?, scale?], …] places copies by hand, in the thing\'s own frame. scatter: {count, shape: disc | ring | box | grid | line | sphere, radius, inner, size, to, seed, scale: [min, max], yaw: random | out | in | radians, tilt, jitter}. ground: true stands each copy on the ground. original: false draws only the copies. Copies are drawn, never solid (docs/guide/INSTANCES.md).' }];
      if (live.mayTrust === true) fields.push(draftTrustButton(INSTANCES, live));
      return { group: 'ainst', label: 'Instances', types: [INSTANCES], fields };
    },
    write({ k, errors, ops = [], live = {} }) {
      if (k === 'trust') { ops.push(trustOp(INSTANCES, live)); return; }
      errors.push(`instances.${k}: no such field (the value is comp.${INSTANCES})`);
    },
  },
  Material: {
    read(c, live) {
      const MATK = 'hesperus/material'; const ov = c[MATK] && typeof c[MATK] === 'object' ? c[MATK] : null;
      const own = Array.isArray(live.materials) ? live.materials : [];
      const label = (m, i) => matLabel(m?.name, i);
      const fields = own.slice(0, 12).map((m, i) => ({ t: 'color', k: `own|${m.slot}`, label: label(m, i), value: m.color ?? 0xffffff, disabled: true,
        hint: `The model's own material "${m.name}": roughness ${m.roughness ?? '—'}, metalness ${m.metalness ?? '—'}.` }));
      if (!own.length) fields.push({ t: 'info', k: 'own|none', label: 'model', value: 'its materials show once the model has loaded' });
      const block = (pre, o, base, title, every = false) => {
        const num = (k, lab, hint, hi = 1) => ({ t: 'num', k: `${pre}${k}`, label: lab, value: o[k] ?? base?.[k] ?? MAT_BARE[k], ...(base && !every ? { def: base[k] ?? MAT_BARE[k] } : {}), min: 0, max: hi, step: 0.05, dp: 2,
          hint: `${hint} 0 to ${hi}. ${typeof o[k] === 'number' ? "Set back to the model's own, it follows the model again" : "This is the model's own until you change it"}.` });
        if (title) fields.push({ t: 'info', k: `${pre}head`, label: '', value: title });
        fields.push({ t: 'color', k: `${pre}color`, label: 'colour', value: Number.isInteger(o.color) ? o.color : (base?.color ?? 0xffffff), hint: "Its base colour." },
          num('roughness', 'roughness', '0 is mirror-smooth, 1 is matte:'),
          num('metalness', 'metalness', '0 is plastic, wood, paint; 1 is bare metal:'),
          { t: 'color', k: `${pre}emissive`, label: 'glow', value: Number.isInteger(o.emissive) ? o.emissive : 0x000000, hint: 'The colour it glows with, lit or not. Black is no glow.' },
          num('emissiveStrength', 'glow amount', 'How bright the glow is:', 20),
          num('opacity', 'opacity', '1 is solid, 0 is invisible:'),
          { t: 'btn', k: `${pre}reset`, label: "back to the model's own", hint: 'Removes this override.' }); };
      if (ov) block('', ov, own[0], own.length > 1 ? 'every material' : null, own.length > 1);
      const slotKeys = Object.keys(c).filter((k) => k.startsWith(`${MATK}:`) && c[k] && typeof c[k] === 'object');
      for (const k of slotKeys) { const slot = k.slice(MATK.length + 1); const at = own.findIndex((m) => m.slot === slot);
        if (own.length && at < 0) fields.push({ t: 'info', k: `slot|${slot}|gone`, label: slot.slice(0, 18), value: "this model has no such material any more: the override does nothing", hint: `hesperus/material:${slot}` },
          { t: 'btn', k: `slot|${slot}|reset`, label: 'remove it', hint: 'Removes the override for a material this model no longer has.' });
        else block(`slot|${slot}|`, c[k], own[at], `${label(own[at], at)} only`); }
      if (!ov) fields.push({ t: 'btn', k: 'override', label: own.length > 1 ? 'change every material…' : 'override its look…', hint: "Change its colour, roughness, metalness, glow or opacity. What you don't change stays the model's own." });
      if (own.length > 1) for (const [i, m] of own.slice(0, 12).entries()) if (!slotKeys.includes(`${MATK}:${m.slot}`))
        fields.push({ t: 'btn', k: `slot|${m.slot}|add`, label: `change ${label(m, i)} only…`, hint: `Override just the model's material "${m.name}".` });
      if (live.mayTrust === true) fields.push(isTrusted(MATK, live.trusted)
        ? { t: 'btn', k: 'trust', label: 'stop trusting it in this world', hint: 'Takes hesperus/material off this world\'s trusted list: back to a draft (amber), offered under "drafts". Nothing stored changes.' }
        : { t: 'btn', k: 'trust', label: 'trust this in this world', hint: 'Not engine-official, but used and trusted in this world: the owner\'s word (@world.trusted-components). It moves into the main Add Component list with a blue chip. The engine still doesn\'t read it.' });
      return { group: 'hmat', label: 'Material', types: [...(ov ? [MATK] : []), ...slotKeys], fields };
    },
    write({ k, raw, c, comps, errors, ops = [], live = {} }) {
      const MATK = 'hesperus/material';
      const m = /^slot\|([^|]+)\|(.+)$/.exec(k); const ck = m ? `${MATK}:${m[1]}` : MATK; const fk = m ? m[2] : k;
      if (m && !/^[a-z][a-z0-9-]{0,47}$/.test(m[1])) { errors.push(`material: '${m[1]}' isn't a slot name`); return; }
      if (fk === 'override' || fk === 'add') { if (c[ck] == null) comps.set(ck, {}); return; }
      if (fk === 'reset') { comps.set(ck, null); return; }
      if (fk === 'trust') { ops.push(trustOp(MATK, live)); return; }
      const next = comps.get(ck) ?? JSON.parse(JSON.stringify(c[ck] ?? {}));
      if (fk === 'color' || fk === 'emissive') { const n = typeof raw === 'number' ? raw : parseInt(String(raw ?? '').replace(/^#/, ''), 16);
        if (raw === null || raw === '') delete next[fk]; else if (Number.isInteger(n) && n >= 0 && n <= 0xffffff) next[fk] = n; else { errors.push(`material.${fk}: a colour`); return; } }
      else if (['roughness', 'metalness', 'opacity', 'emissiveStrength'].includes(fk)) {
        const t = String(raw ?? '').trim(); const hi = fk === 'emissiveStrength' ? 20 : 1;
        const own = live.materials ?? [], base = m ? own.find((x) => x.slot === m[1]) : own.length === 1 ? own[0] : null;
        if (!t || (base && Number(t) === (base[fk] ?? MAT_BARE[fk]))) delete next[fk]; else { const n = Number(t); if (!Number.isFinite(n) || n < 0 || n > hi) { errors.push(`material.${fk}: a number from 0 to ${hi}, or blank`); return; } next[fk] = round(n, 3); } }
      else { errors.push(`material.${fk}: no such field`); return; }
      comps.set(ck, next);
    },
  },
  Grabbable: {
    read(c) {
      const g = grabOf({ grabbable: c.grabbable }) ?? grabOf({ grabbable: {} }); const raw = c.grabbable;
      const G = (k, over) => rowOf('Grabbable', k, g, over);
      const opts = (list) => list.map((v) => ({ v, label: v }));
      const grips = Object.keys(g.grips);
      return { group: 'grabbable', label: 'grabbable', types: ['grabbable'], fields: [
        G('enabled', { label: 'can be picked up', hint: 'Off: nobody can pick it up for now. (A loose ball can still be punted.)' }),
        G('who', { label: 'who may', options: GRAB_WHO.map((v) => ({ v, label: isBase(v) ? 'anyone' : `${v}s` })) }),
        G('steal', { label: 'can be taken from a hand', hint: 'On: someone else can grab it out of your hands. Off: it stays with whoever holds it until they let go (a world owner can still take it).' }),
        G('range', { label: 'reach', hint: 'How far away your hand can pick it up from. Arm\'s reach is 1.5 m; set it further and the thing flies to your hand when grabbed.' }),
        G('priority', { label: 'priority', hint: 'When several things are in reach, the one with the highest number is picked up first. Give small things on big things a higher number: the key, not the table it sits on.' }),
        G('hold', { label: 'hold', options: [['auto', 'auto: while gripping in VR, sticky on desktop'], ['press', 'only while gripping'], ['toggle', 'sticky everywhere (a tool)']].map(([v, label]) => ({ v, label })) }),
        { t: 'enum', k: 'anim', label: 'held as', value: raw.anim ?? (raw.pose !== 'two-hand' ? raw.pose : null) ?? 'by size', def: 'by size', options: opts([...new Set(['by size', ...GRAB_HOLD_POSES, ...(typeof raw.anim === 'string' ? [raw.anim] : [])])]), hint: 'How a body without tracked hands holds it: a pose by name (built in: in one hand, carried in both arms, like a torch, like a pistol, on the shoulder; any other name a body knows). "by size" picks one hand for small things and both arms for big ones; a name the body doesn\'t know is held by size too. Two hands: switch on two-handed.' },
        G('twoHanded', { label: 'two-handed', hint: 'On: it can be held in both hands at once, like a rifle or a broom. The first hand carries it and the second hand aims it. Off: only one hand holds it, so grabbing it with your other hand moves it to that hand.' }),
        { t: 'check', k: 'carries', label: 'can carry other entities', value: g.carries, hint: 'On: picking it up brings along whatever is resting on it, like a tray of food. Off: only it comes up, and what was on it falls off, like taking a book out of a pile.' },
        G('throw', { label: 'throw', hint: 'How hard it flies when thrown: 1 is normal, 2 is twice as fast, 0 means it can only be dropped.' }),
        G('release', { label: 'let go', options: [['drop', 'it falls, or is set down'], ['stay', 'it stays where you let go'], ['return', 'it goes home']].map(([v, label]) => ({ v, label })) }),
        G('returnAfter', { label: 'goes home after', hint: 'Left lying around for this many seconds, it returns to its home spot. 0 = it never returns on its own.' }),
        { t: 'text', k: 'fits', label: 'fits sockets', value: g.fits.join(', '), placeholder: 'key, sword…', hint: 'Words that say what it is (key, sword…). Let go near a socket that accepts one of these words and it snaps into the socket.' },
        { t: 'text', k: 'use', label: 'use while held', value: g.use ? [g.use.down ?? '', g.use.up ?? ''].filter((x, i) => x || i === 0).join(' / ') : '', placeholder: 'action, or down / up', hint: 'What happens when you press the use button while holding it: the name of one of this thing\'s actions. Two names as "down / up" run one on press and the other on release.' },
        { t: 'text', k: 'prompt', label: 'hover text', value: g.prompt ?? '', placeholder: 'Pick up…', hint: 'The words shown when you point at it, in place of "pick up …". Up to 40 characters.' },
        { t: 'btn', k: 'gripedit', label: grips.length ? `edit grips (${grips.length}): ${grips.join(', ')}` : 'add grips…', hint: 'Where the hand takes hold of it, and how. Opens a see-through hand you drag into place; mirror it for the other hand, then try it.' },
      ] };
    },
    write({ k, key, f, raw, c, comps, errors, writeField }) {
      const next = comps.get('grabbable') ?? JSON.parse(JSON.stringify(c.grabbable ?? {}));
      if (k === 'carries') next.carries = typeof raw === 'string' ? !/^(false|0|no|off)$/i.test(raw) : !!raw;
      else if (k === 'anim') { delete next.pose; if (raw === 'by size' || raw == null || raw === '') delete next.anim; else next.anim = String(raw); }
      else if (k === 'fits') { const w = String(raw ?? '').split(/[,\s]+/).map((x) => x.trim()).filter(Boolean); if (w.length) next.fits = w; else delete next.fits; }
      else if (k === 'use') { const [d, u] = String(raw ?? '').split('/').map((x) => x.trim()); if (!d && !u) delete next.use; else next.use = u ? { ...(d ? { down: d } : {}), up: u } : d; }
      else if (k === 'prompt') { const v = String(raw ?? '').trim(); if (v) next.prompt = v; else delete next.prompt; }
      else if (!writeField('Grabbable', k, key, f, raw, next)) next[k] = raw;
      const bad = checkGrabbable(next);
      if (bad) { errors.push(`grabbable.${k}: ${bad.reason}${bad.fix ? ` — ${bad.fix}` : ''}`); return; }
      comps.set('grabbable', next);
    },
  },
};

/** @param ent   the fold record (shared/protocol/fold.js `c`) — or, through recordOf, the view record (view.js viewOf) — or null
 *  @param id    its id
 *  @param live  optional viewer extras: { world? (the records: parents, children, sockets), casting?: boolean,
 *               parts?: string[] (the model's named mesh parts: part cards are titled by them, and '+ socket…' is
 *               offered), box?, materials?, effects?, euler?, rotOrder?, trusted?, mayTrust?, untrusted?, mutedForMe? }
 *               Who may change it is the authority's to decide (it refuses, saying why). */
export function inspectSchema(ent, id, live = {}) {
  if (!ent) return { id, groups: [] };
  ent = recordOf(ent, id); const socks = socketsOf(id, live);
  const c = recordComponents(ent);
  const mounted = !!ent.parent;
  const locked = !!c.lock;
  // a lock doesn't make the pose read-only here: the authority refuses the move, and anyone who may lift the lock
  // is asked "This is locked. Move anyway?" — or answers it with throughLock (PROTOCOL §7 Locks). Same for every surface.
  // the pose the channel box shows and edits: a child's is LOCAL to its parent
  // — the mount's offset and relative q, as the renderer realizes
  // it — never the fold's pre-mount pos, which nothing draws while it rides
  const L = localOf(ent, live.world ?? null);
  const pv = L.mounted ? { ...ent, pos: L.pos, q: L.q ?? undefined, yaw: L.yaw } : ent;
  const groups = [];

  const partRide = mounted && L.part;
  const tf = { disabled: !!partRide, hint: partRide ? `rides ${ent.parent.to}'s moving part ${L.part} — its pose is set where it mounted; unparent and parent it again to move it` : locked ? 'locked — moving it asks first' : undefined };
  const pos = pv.pos ?? [0, 0, 0];
  const transform = [
    { t: 'num', k: 'x', label: 'translate x', value: round(pos[0]), def: 0, step: 0.1, dp: 2, unit: 'm', ...tf },
    { t: 'num', k: 'y', label: 'translate y', value: round(pos[1]), def: 0, step: 0.1, dp: 2, unit: 'm', ...tf },
    { t: 'num', k: 'z', label: 'translate z', value: round(pos[2]), def: 0, step: 0.1, dp: 2, unit: 'm', ...tf },
  ];
  const rotation = [];
  let gimbal = false;
  {
    transform.push({ t: 'num', k: 'yaw', label: 'heading', value: round(pv.yaw ?? 0, 12), step: 5, deg: true, alias: 'rot', ...tf,
      hint: tf.hint ?? `turn about ${L.mounted ? 'its parent\'s' : 'world'} up to this heading, keeping any tilt (the Rotate channels are the full orientation)` });
    const S = scale3(entScale(ent));
    transform.push({ t: 'num', k: 'scale', label: 'scale', value: round(S[1]), def: 1, step: 0.05, dp: 2, min: 0.01, softMax: 12, ...tf,
      alias: 'scale', hint: tf.hint ?? 'sets all three axes to one number (the channels are scale x / y / z)' });
    ['x', 'y', 'z'].forEach((a, i) => transform.push({ t: 'num', k: `s${a}`, label: `scale ${a}`, value: round(S[i]), def: 1, step: 0.05, dp: 2, min: 0.01, softMax: 12, ...tf }));
    const order = rotOrderOf(live);
    const q = pv.q ?? qFromYaw(pv.yaw ?? 0);
    rotation.push({ t: 'enum', k: 'order', label: 'rotate order', value: order, def: 'XYZ', options: ROT_MODES.map((v) => ({ v, label: v === QUAT_MODE ? 'quaternion' : v })),
      hint: 'your view: how YOUR Rotate channels read the orientation (Maya\'s rotateOrder: XYZ applies X first). Kept on this device, never sent, never moves the thing, so neither a lock nor a mount stops it' });
    if (order !== QUAT_MODE) {
      let e;
      if (!pv.q) e = [0, pv.yaw ?? 0, 0];
      else { const r = eulerFromQ(pv.q, order, live.euler ?? uprightHint(pv)); e = r.e; gimbal = r.locked; }
      ['x', 'y', 'z'].forEach((k, i) => rotation.push({ t: 'num', k, label: `rotate ${k}`, value: round(e[i], 12), def: 0, step: 5, deg: true, ...tf }));
    }
    ['x', 'y', 'z', 'w'].forEach((a, i) => rotation.push({ t: 'num', k: `q${a}`, label: `quat ${a}`, value: round(q[i], 6), step: 0.01, dp: 4, min: -1, max: 1, row: 'quat', ...tf,
      hint: tf.hint ?? 'the stored orientation (unit quaternion x y z w); normalized on commit' }));
  }
  const driven = c.motion?.type && !c.motion.part ? 'motion' : null;
  if (driven) { const ch = motionChannels(c.motion);
    for (const f of [...transform, ...rotation]) { if (f.t !== 'num') continue; const lb = String(f.label ?? '');
      const hit = /^translate ([xyz])$/.test(lb) ? ch.t.has(lb.slice(-1)) : /^rotate ([xyz])$/.test(lb) ? ch.r.has(lb.slice(-1)) : /^quat /.test(lb) ? ch.r.size > 0 : lb === 'heading' ? ch.r.has('y') : false;
      if (hit) { f.driven = driven; f.drivenBy = String(c.motion?.type).replace(/^./, (x) => x.toUpperCase()); } } }
  if (L.mounted) transform.unshift({ t: 'info', label: 'frame', value: `local to its parent, ${ent.parent.to} — translate and rotate write its mount; scale is its own (the parent's multiplies it)` });
  groups.push({ group: 'pos', label: 'Transform', verb: L.mounted ? 'mount' : 'place', fields: transform, ...(L.mounted ? { local: ent.parent.to } : {}) });
  if (rotation.length) groups.push({ group: 'rot', label: 'Rotate', verb: L.mounted ? 'mount' : 'place', fields: rotation, ...(gimbal ? { gimbal: true } : {}) });

  const kids = live.world ? childrenOf(live.world, id) : null;
  groups.push({ group: 'parent', label: 'Parent', fields: [
    { t: 'ref', k: 'to', label: 'parent', value: mounted ? ent.parent.to : null,
      hint: 'pick its new parent — a row, or the thing itself in the world; it stays where it stands. Clear it to make it a root' },
    ...(kids ? [{ t: 'info', k: 'children', label: 'children', value: kids.length ? kids.join(', ') : 'none' }] : []),
    ...(mounted ? [{ t: 'btn', k: 'unparent', label: 'unparent', ...({ hint: 'make it a root, where it stands' }) }] : []),
  ] });

  const flags = [];
  groups.push({ group: 'flags', label: 'Flags', fields: [...flags,
    { t: 'check', k: 'lock', label: 'locked in place', value: locked, hint: 'nail it down: nobody\'s drags, edits or scripts change it (server-enforced); sitting on it and using it (doors, handlers) stay open, and a builder who may lift the lock edits through it. Not a door\'s lock (that is Openable\'s "door locked")' },
    { t: 'check', k: 'hidden', label: 'hidden', value: c.hidden === true, hint: 'not drawn, still there — a comp every client honours' },
    { t: 'check', k: 'clickthrough', label: 'clicks go through', value: c.clickthrough === true, hint: 'a pointer click passes through it to what is behind; it is still drawn, collides, and a hand or a tool can still take it' },
    { t: 'check', k: 'disabled', label: 'switched off', value: c.disabled === true, hint: 'switched off: kept in the record and the Hierarchy, but nobody downloads, sees or touches it, and it has no physics; what hangs under it goes with it. Switch it on again to bring it back' },
    { t: 'enum', k: 'layer', label: 'layer', value: LAYERS.includes(c[LAYER_KEY]) ? c[LAYER_KEY] : 'auto', options: [{ v: 'auto', label: `auto (${defaultLayer(ent)})` }, ...LAYERS.map((v) => ({ v, label: v }))],
      hint: 'which selection layer it is on: each person chooses in Select ▾ which layers their clicks can land on (the Hierarchy selects anything). auto = by kind; anything riding an avatar is on people' },
    { t: 'text', k: 'label', label: 'name', value: typeof c.label === 'string' ? c.label : '', placeholder: 'give it a name', hint: 'what people see; rename it freely — its id never changes' },
    { t: 'text', k: 'description', label: 'description', value: typeof c.description === 'string' ? c.description : '', multiline: true, placeholder: 'what it is and looks like, for people who can\'t see it and for agents',
      hint: `${graphemes(typeof c.description === 'string' ? c.description : '')} / ${SPEC.description.maxLen}. Don't list what it does: that is read from its components. A visible nameplate is a child thing with a sign (Text, billboard yaw)` },
    { t: 'info', k: 'reads', label: 'reads as', value: (() => { const r = readOut(c, { name: typeof c.label === 'string' ? c.label : null, sockets: live.world ? socketsIn(live.world, id) : null }); return [r.name ? `«${r.name}»` : '(no name)', readLine(r, { max: 120 })].filter(Boolean).join(': ') || '—'; })() },
  ] });

  if (isObj(c.pivot) && Array.isArray(c.pivot.pos)) {
    const pp = c.pivot.pos; const box = live.box;
    groups.push({ group: 'pivot', label: 'pivot', types: ['pivot'], fields: [
      ...['x', 'y', 'z'].map((a, i) => ({ t: 'num', k: a, label: `pivot ${a}`, value: round(+pp[i] || 0), step: 0.05, dp: 2, unit: 'm', ...tf,
        hint: tf.hint ?? 'in its own frame, before scale: 0 is its origin. Moving the pivot never moves the thing' })),
      { t: 'btn', k: 'centre', label: 'centre', disabled: !box || !!tf.disabled, hint: box ? 'the middle of its model' : 'its model is still loading' },
      { t: 'btn', k: 'base', label: 'base', disabled: !box || !!tf.disabled, hint: box ? 'the middle of its bottom face (where it stands)' : 'its model is still loading' },
      { t: 'btn', k: 'reset', label: 'origin', disabled: !!tf.disabled, hint: 'back to the origin its author left (removes the pivot)' },
    ] });
  }

  const laKeys = Object.keys(c).filter((k) => (k === 'look-at' || k.startsWith('look-at:')) && isObj(c[k]));
  if (laKeys.length) {
    const AX = ['z', 'x', 'y'];
    const axOf = (f, dflt) => (typeof f === 'string' ? f : Array.isArray(f) ? axisName({ axis: f }, dflt, POSITIVE_AXES) : dflt);
    const fwdOf = (f) => axOf(f, 'z');
    const axOpts = (cur, front) => [...AX, ...(AX.includes(cur) ? [] : [cur])].map((v) => ({ v, label: front && v === 'z' ? '+z (its front)' : v }));
    const fields = [];
    for (const key of laKeys) {
      const la = c[key]; const pre = key === 'look-at' ? '' : `${key.slice(8)}|`; const nm = key === 'look-at' ? '' : `${key.slice(8)} `;
      const T = typeof la.target === 'string' ? la.target : null;
      const LA = (p, over = {}) => rowOf('LookAt', p, la, { ...over, k: `${pre}${p}`, label: `${nm}${over.label ?? p}` });
      fields.push(LA('target', { label: 'faces', value: T && !T.startsWith('@') && !/^u-/.test(T) ? T : null, words: { '@viewer': 'the viewer', '@nearest': 'nearest person' }, word: T?.startsWith('@') || /^u-/.test(T ?? '') ? T : null,
          hint: 'what it turns to face: pick a thing (a row, or the thing in the world), or "the viewer" (each viewer sees it face them) or "nearest person"' }),
        { t: 'enum', k: `${pre}target@`, label: `${nm}or`, value: T?.startsWith('@') ? T : '', options: [{ v: '', label: '(a thing)' }, { v: '@viewer', label: 'the viewer' }, { v: '@nearest', label: 'nearest person' }] },
        LA('mode', { label: 'turns', value: la.mode === 'aim' ? 'aim' : 'yaw', options: [{ v: 'yaw', label: 'around its up (stays upright)' }, { v: 'aim', label: 'fully (tilts too)' }] }),
        LA('forward', { label: 'front', value: fwdOf(la.forward), options: axOpts(fwdOf(la.forward), true), hint: 'which of its own axes points at the target' }),
        LA('up', { label: 'up', value: axOf(la.up, 'y'), options: axOpts(axOf(la.up, 'y'), false), hint: 'which of its own axes stays up as it turns' }),
        LA('speed', { hint: '0 = turns at once' }),
        LA('range', { hint: 'a person further than this: it turns back to rest' }));
    }
    groups.push({ group: 'look-at', label: 'look at', types: laKeys, fields });
  }

  if (compLight(ent)) {
    const src = c.light, lit = lightOf(ent); const L = (k, over) => rowOf('Light', k, src, over); const drawn = (k) => (lit ? { value: lit[k] } : {});
    // a row per field the kind reads, as Unity's Light (Godot splits Omni/Spot/DirectionalLight3D): spot alone has a cone, a sun no reach
    // a row per field the kind reads (componentspec LIGHT_READS), as Unity's Light; the brightness resets to the kind's own default
    const kind = SPEC.light.enums.kind.includes(lit?.kind) ? lit.kind : 'point', sunKind = kind === 'directional';
    const ROWS = {
      kind: () => L('kind', { label: 'kind', value: kind, options: SPEC.light.enums.kind.map((v) => ({ v, label: v })) }),
      color: () => L('color', { label: 'color' }),
      intensity: () => L('intensity', { label: 'brightness', t: 'range', softMax: sunKind ? 8 : 64, step: sunKind ? 0.1 : 1, dp: sunKind ? 1 : 0, def: lightDefault(kind).intensity, ...drawn('intensity') }),
      range: () => L('range', { label: 'range', t: 'range', softMax: 40, step: 1, dp: 0 }),
      decay: () => L('decay', { label: 'falloff', hint: 'how fast it dims with distance (2 is physical; absent, 1.7)', ...drawn('decay') }),
      angle: () => L('angle', { label: 'cone half-angle', hint: 'the cone\'s half-angle, in degrees, up to 90. It is measured from the light\'s -Z axis. Scale the light unevenly in X and Y for an oval beam: this is then its wider side', ...drawn('angle') }),
      inner: () => L('inner', { label: 'inner angle', hint: 'the angle where the edge starts to soften, in degrees from the axis. It must be smaller than the cone\'s half-angle', ...drawn('inner') }),
      cookie: () => { const t = src.cookie ? mediaTier(src.cookie, 'image') : null; return L('cookie', { label: 'cookie', value: src.cookie ?? '', placeholder: 'none: upload, or store/images/…, or an https link',
        hint: `A picture the light shines through, like leaves or a window frame. White lets light through, black or transparent stops it, a colour tints it. ${t ? (t.tier === 'bad' ? 'It needs a file in the store, or an https link' : tierWords(t, 'image')) : 'Clear it to shine plain'}` }); },
      shadows: () => L('shadows', { label: 'shadows' }),
      size: () => L('size', { label: 'size', unit: 'm', hint: `The lamp's radius. A lamp with a size throws shadows that are sharp where they touch and softer further away. 0 gives every shadow the same edge.${src.shadows === true ? '' : ' Turn shadows on to see it.'} People on low quality, or on the WebGL 2 renderer, see the plain edge` }),
      angularDistance: () => L('angularDistance', { label: 'sun width', hint: 'How wide the sun looks, in degrees. Its shadows get softer the further they fall. The real sun is 0.5, and 0 gives every shadow the same edge. People on low quality, or on the WebGL 2 renderer, see the plain edge' }),
      important: () => L('important', { label: 'important', hint: 'first claim on a light slot (more such lights than slots: the nearest cast)' }),
      daytime: () => L('daytime', { label: 'burns at noon', hint: 'on: daytime full (opts out of the day cycle); off: daytime dim' }),
      bakeMode: () => (movesWhole(c) || moves(live.world, c.parent?.to) ? { t: 'info', label: 'mode', value: 'Realtime: it moves', hint: 'Only a light that stays still can be baked' }
        // Unity's words for Godot's three: the stored ones are Godot's
        : L('bakeMode', { label: 'mode', value: lit?.bakeMode ?? 'dynamic', options: [{ v: 'disabled', label: 'Realtime' }, { v: 'dynamic', label: 'Mixed' }, { v: 'static', label: 'Baked' }],
          hint: 'What Bake does with this light. Realtime: nothing, it shines live and has no bounce; for a light that flickers or changes. Mixed: it shines live, and its bounce off the walls is baked. Baked: all of it is baked, shadows too, so it costs almost nothing to draw; change it and you need to bake again. A Baked light gives no shine on metal, and shines live until it is baked' })),
      skyMode: () => L('skyMode', { label: 'sky', value: lit?.skyMode ?? 'light-only', options: [{ v: 'light-only', label: 'Light only' }, { v: 'light-and-sky', label: 'Light, and a sun in the sky' }, { v: 'sky-only', label: 'A sun in the sky only' }],
        hint: 'Should the sun in the sky be where this light comes from? With Light only, the sky\'s sun follows the time of day' }),
      atmosphere: () => (lit?.skyMode === 'light-and-sky' ? L('atmosphere', { label: 'colour from the sky', hint: 'The air colours the light, as it does the sky: orange when the sun is low, gone when it has set. The colour above is then the light of a high sun' }) : null),
    };
    const fields = LIGHT_READS[kind].map((k) => ROWS[k]()).filter(Boolean);
    if (kind === 'spot') fields.splice(fields.findIndex((x) => x.k === 'cookie') + 1, 0, { t: 'btn', k: 'upload', label: 'upload cookie…', client: true, hint: 'PNG, JPEG or WebP into this server\'s store. It is stretched to a square. Make sure you own the rights to it before you upload it' });
    if (sunKind) fields.push({ t: 'info', label: 'sun', value: 'Works like sunlight: only its direction matters, and roofs block it', hint: 'Where it stands makes no difference. For a light inside a room, use a spot or a point. A world uses one directional light at a time, in place of the sky\'s own sunlight: the first that also puts a sun in the sky, or else the first. The sky\'s own is about 2.6 at noon' });
    const over = !sunKind && typeof live.giOver === 'function' ? live.giOver() : null;
    if (over) { const said = bakeSaid(over), [short, why] = said[0].split(': '); fields.push({ t: 'info', k: 'status', label: 'baked light', value: short, hint: `${why ? `Because ${why}. ` : ''}${said[1] ?? ''}` },
      { t: 'btn', k: 'store', label: 'Bake', client: true, disabled: over.is === 'baking', hint: 'Bakes the GI volume this light is in, as the room is now, and stores it for everyone. A volume takes in every lamp whose light reaches into its box' }); }
    if (live.casting === false) fields.push({ t: 'info', label: '', value: 'not lit on your screen right now: it casts shadows, and lamps nearer you have all the places for one. Come closer, or raise Shadowed lamps in Video' });
    groups.push({ group: 'light', label: 'light', types: ['light'], fields });
  }

  if (compMesh(ent)) {
    const m = c.mesh; const size = Array.isArray(m.size) && m.size.length === 3 ? m.size : [1, 1, 1];
    const meaning = { sphere: ['diameter', '(unused)', '(unused)'], cylinder: ['diameter', 'height', '(unused)'], capsule: ['diameter', 'height, at least the diameter', '(unused)'], plane: ['width', '(unused)', 'depth'], box: ['width', 'height', 'depth'] }[MESH_SHAPES.includes(m.shape) ? m.shape : 'box'];
    const fields = [
      rowOf('Mesh', 'shape', m, { label: 'shape', options: MESH_SHAPES.map((v) => ({ v, label: v })), hint: 'box, sphere, cylinder, plane (flat on the ground, drawn on both sides) or capsule; it stands on its own origin' }),
      ...['x', 'y', 'z'].map((ax, i) => ({ t: 'num', k: `size.${ax}`, label: `size ${ax}`, axis: ax, value: +(+size[i]).toFixed(2), def: 1, step: 0.1, dp: 2, ...limitsOf('mesh', 'size'), hint: `${meaning[i]}, in metres (${SPEC.mesh.ranges.size.min} to ${SPEC.mesh.ranges.size.max})` })),
    ];
    groups.push({ group: 'mesh', label: 'mesh', types: ['mesh'], fields });
  }

  if (isObj(c.zone)) {
    const z = c.zone, shape = ZONE_SHAPES.includes(z.shape) ? z.shape : null, size = Array.isArray(z.size) && z.size.length === 3 ? z.size : null;
    const Z = (k, over) => rowOf('Zone', k, z, over);
    const fields = [
      Z('shape', { label: 'shape', options: zoneShapes(c).map((v) => ({ v, label: v })), value: z.shape ?? 'box' }),
      ...(shape === 'box' || !shape ? ['x', 'y', 'z'].map((ax, i) => ({ t: 'num', k: `size.${ax}`, label: `size ${ax}`, axis: ax, value: size ? +(+size[i]).toFixed(2) : ROOM_BOX[i], step: 0.1, dp: 2, unit: 'm', ...limitsOf('zone', 'size'),
        hint: `${['width', 'height', 'depth'][i]} of the box, in metres, before the thing's scale (the scale tool resizes it too)` })) : []),
      ...(shape && shape !== 'box' ? [Z('radius', { label: 'radius' })] : []),
      ...(shape === 'capsule' || shape === 'cylinder' ? [Z('height', { label: 'height' })] : []),
      Z('blend', { label: 'blend' }), Z('weight', { label: 'weight' }), Z('priority', { label: 'priority' }), Z('global', { label: 'global' }),
    ];
    groups.push({ group: 'zone', label: 'zone', types: ['zone'], fields });
  }

  if (isObj(c['gi-volume'])) {
    const g = c['gi-volume'], V = (k, over) => rowOf('GiVolume', k, g, over);
    const fields = [V('spacing', { label: 'probe spacing' }), V('energy', { label: 'energy' }), V('bounces', { label: 'bounces' })];
    const why = !(isObj(c.zone) && c.zone.shape === 'box' && c.zone.global !== true) ? '⚠ it reads a box zone: give this thing a box Zone (its extent)' : null;
    if (why) fields.unshift({ t: 'info', label: '', value: why });
    else {
      const b = typeof live.gi === 'function' ? live.gi(id) : g.bake ? null : { is: 'none' };   // render/gi.js bakeStatus; an agent's own (mcpl/tools.ts)
      const said = bakeSaid(b);
      fields.push({ t: 'info', k: 'status', label: 'bake', value: said[0], hint: said[1] });
      if (b?.unseen) fields.push({ t: 'info', k: 'unseen', label: 'you see it', value: `no: ${b.unseen}`, hint: 'The Global illumination setting is under Video. Other people see the bake if theirs is on' });
      fields.push({ t: 'btn', k: 'store', label: 'Bake GI volume', client: true, disabled: b?.is === 'baking', hint: 'Bakes the bounce light of this room as it is now, and stores it for everyone. Things that move are left out, and so are lights whose bake mode is disabled' });
    }
    groups.push({ group: 'gi', label: 'GI volume', types: ['gi-volume'], fields });
  }

  if (isObj(c['reflection-probe'])) {
    const boxed = isObj(c.zone) && c.zone.shape === 'box' && c.zone.global !== true;
    groups.push({ group: 'reflection', label: 'reflection probe', types: ['reflection-probe'], fields: [{ t: 'info', k: 'reflects', label: '', value: boxed ? 'inside its zone, metal and glass reflect the room' : '⚠ it reads a box zone: give this thing a box Zone (its extent)',
      hint: 'The picture is taken from the middle of the box, and again when the room, its lamps or the hour change. Fit the box to the room and keep its middle clear. What moves is not in the picture' }] });
  }

  if (isObj(c.mirror)) {
    const flat = isObj(c.mesh) && c.mesh.shape === 'plane';
    groups.push({ group: 'mirror', label: 'mirror', types: ['mirror'], fields: [{ t: 'info', k: 'mirrors', label: '', value: flat ? 'its upper face is a mirror' : '⚠ a mirror is flat: give this thing a plane mesh',
      hint: 'The arrow that points up out of the plane is the way the mirror looks. Everyone sees themselves in it. Each viewer chooses under Video how mirrors are drawn for them, and sees at most the two nearest working at once' }] });
  }

  // the collider component (PROTOCOL §4), or the spawn verb's
  // legacy `collide` it overrides. Editing writes the component either way:
  // `collide` has no verb but spawn, and re-spawning would re-author the thing.
  if (isObj(c.collider) || ent.collide != null) {
    const shape = isObj(c.collider) ? c.collider.shape : ent.collide;
    const opts = ['mesh', 'box', 'sphere'];
    groups.push({ group: 'collider', label: 'collider', ...(isObj(c.collider) ? { types: ['collider'] } : {}), fields: [
      rowOf('Collider', 'shape', isObj(c.collider) ? c.collider : { shape }, { label: 'shape', options: (opts.includes(shape) ? opts : [...opts, String(shape)]).map((v) => ({ v, label: v })),
        hint: isObj(c.collider) ? 'mesh = its triangles, box = its bounding box, sphere = a ball (rolls, under an engine that carries spheres); remove the component to let its size decide'
          : 'set by its spawn; changing it here writes a collider component, which takes precedence' }),
      ...(isObj(c.collider) ? [
        rowOf('Collider', 'layer', c.collider, { label: 'layer', value: (c.collider.layer ?? []).join(', '), placeholder: '1', hint: 'The collision layers it is in: numbers 1 to 32 or names, with commas between. What moves bumps into it only if its mask has one of them. Empty means 1' }),
        rowOf('Collider', 'mask', c.collider, { label: 'mask', value: (c.collider.mask ?? []).join(', '), placeholder: '1', hint: 'For a vehicle: the collision layers it bumps into as it drives, numbers 1 to 32 or names, with commas between. People and loose things always bump into 1. Empty means 1' }),
      ] : []),
    ] });
  }

  const mk = motionKeys(ent);
  if (mk.length) {
    const fields = [];
    for (const key of mk) {
      const m = c[key];
      const P = key === 'motion' ? '' : `${motionNode(key, m)} · `;
      const k = (p) => (key === 'motion' ? p : `${key.slice(7)}|${p}`);
      const ty = m?.type;
      const types = MOTION_TYPES.includes(ty) ? MOTION_TYPES : [...MOTION_TYPES, ty ?? '?'];
      fields.push({ t: 'enum', k: k('type'), label: `${P}type`, value: ty, options: types.map((v) => ({ v, label: v })) });
      if (['pendulum', 'spin', 'oscillate'].includes(ty)) {
        const ax = axisName(m, ty === 'pendulum' ? 'x' : 'y');
        const opts = ['x', 'y', 'z'].map((v) => ({ v, label: v }));
        fields.push({ t: 'enum', k: k('axis'), label: `${P}axis`, value: ax, options: opts.some((o) => o.v === ax) ? opts : [...opts, { v: ax, label: ax }] });
      }
      const card = MOTION_CARD[ty];
      const M = (p, over = {}) => rowOf(card, p, m, { ...over, k: k(p), label: `${P}${over.label ?? p}` });
      switch (ty) {
        case 'pendulum':
          fields.push(M('amp'));
          fields.push(M('period'), M('phase'), M('damp', { hint: '0 swings forever' }));
          break;
        case 'spin':
          fields.push(M('degPerSec', { label: 'rate' }), M('phase'));
          break;
        case 'orbit':
          fields.push(M('radius'), M('degPerSec', { label: 'rate', hint: 'degrees a second (a lap of 30 s is 12°/s)' }), M('phase'), M('face', { label: 'face along' }));
          break;
        case 'oscillate':
          fields.push(M('amp'), M('period'), M('phase'));
          break;
        case 'path':
          fields.push({ t: 'info', label: `${P}points`, value: `${Array.isArray(m.points) ? m.points.length : 0} points — edit as JSON (comp.${key})` });
          if (m.duration != null && m.speed == null) fields.push(M('duration'));
          else fields.push(M('speed'));
          fields.push(M('loop', { options: ['loop', 'pingpong', 'once'].map((v) => ({ v, label: v })) }), M('face', { label: 'face along' }));
          break;
      }
      fields.push({ t: 'btn', k: k('rest'), label: P ? `${P.trim()} come to rest` : 'come to rest', danger: true });
    }
    groups.push({ group: 'motion', label: 'motion', types: mk, fields });
  }

  if (socks.length) groups.push(HAND.Sockets.read(socks, live.world));

  if (isObj(c.openable)) {
    const o = c.openable; const slides = Array.isArray(o.slide); const box = live.box; const O = (p, over) => rowOf('Openable', p, o, over);
    const fields = [
      O('open', { label: 'open', hint: 'its state now; anyone using it flips this (its reactions)' }),
      O('locked', { label: 'door locked', hint: "bars opening while on (an open handler with unless: 'locked'): the door's own lock, for the people using it. Pinning it in place is the Lock component's" }),
      { t: 'enum', k: 'by', label: 'opens by', value: slides ? 'slide' : 'turn', def: 'turn', options: [['turn', 'turning about its pivot (a hinge)'], ['slide', 'sliding']].map(([v, label]) => ({ v, label })) },
    ];
    if (slides) ['x', 'y', 'z'].forEach((a, i) => fields.push({ t: 'num', k: `slide|${i}`, label: `slide ${a}`, value: +o.slide[i] || 0, def: 0, step: 0.05, dp: 2, ...limitsOf('openable', 'slide'), hint: SPEC.openable.docs.slide }));
    else {
      fields.push(O('angle', { label: 'turns', value: Number.isFinite(o.angle) ? o.angle : Math.PI / 2, hint: 'how far it turns when open; negative turns the other way' }));
      const hx = axisName(o, 'y', POSITIVE_AXES), hopts = ['x', 'y', 'z'].map((v) => ({ v, label: v }));
      fields.push(O('axis', { label: 'hinge axis', value: hx, options: hopts.some((p) => p.v === hx) ? hopts : [...hopts, { v: hx, label: hx }], hint: 'y: an upright hinge (a door); x: a lid or a hatch' }));
      if (Array.isArray(box) && !o.part) {
        fields.push({ t: 'btn', k: 'hingeL', label: 'hinge on its left edge', hint: 'puts its pivot on the -x edge of its box (it turns about the pivot)' });
        fields.push({ t: 'btn', k: 'hingeR', label: 'hinge on its right edge', hint: 'puts its pivot on the +x edge of its box' });
      }
    }
    fields.push(O('time', { label: 'takes', value: Number.isFinite(o.time) ? o.time : 1, hint: 'seconds to open or close' }));
    if (o.part) fields.push({ t: 'info', label: 'moves', value: `the part ${o.part} (about the part's own origin)` });
    groups.push({ group: 'openable', label: 'openable', types: ['openable'], fields });
  }

  if (c.grabbable && typeof c.grabbable === 'object') {
    groups.push(HAND.Grabbable.read(c));
  }

  if (c.physics && typeof c.physics === 'object') {
    const ph = c.physics; const opt = (v) => (typeof v === 'number' ? String(v) : '');
    const sh = ph.shape; const box = Array.isArray(sh) && sh.length === 2 && sh.every((p) => Array.isArray(p) && p.length === 3) ? sh[1].map((v, i) => Math.abs(v - sh[0][i])) : null;
    const shapeWords = box ? `a box ${box.map((v) => v.toFixed(2)).join(' × ')} m` : sh == null ? 'none yet: measured when its model loads' : (typeof sh === 'object' && sh.kind ? `${sh.kind}` : 'measured');
    groups.push({ group: 'physics', label: 'physics', types: ['physics'], fields: [
      { t: 'enum', k: 'kind', label: 'body', value: ph.kind ?? 'dynamic', def: 'dynamic', options: SPEC.physics.enums.kind.map((v) => ({ v, label: v })), hint: SPEC.physics.docs.kind },
      ...((ph.kind ?? 'dynamic') === 'dynamic' ? [{ t: 'enum', k: 'who', label: 'pushed by', value: ph.who ?? 'basic', def: 'basic', options: [['basic', 'anyone'], ['builder', 'builders'], ['owner', 'owners']].map(([v, label]) => ({ v, label })), hint: SPEC.physics.docs.who }] : []),
      { t: 'text', k: 'mass', label: `mass (${SPEC.physics.units.mass})`, value: opt(ph.mass), placeholder: 'from its size', hint: SPEC.physics.docs.mass },
      { t: 'info', label: 'friction, bounce', value: 'the engine\'s own', hint: `reserved: ${SPEC.physics.reservedFields.join(', ')} are named but no engine here reads them yet, so none can be written` },
      { t: 'info', label: 'shape', value: shapeWords, hint: `${SPEC.physics.docs.shape}. To change how it bumps into things, use a Collider component` },
    ] });
  }

  if (c.home && typeof c.home === 'object' && Array.isArray(c.home.pos)) {
    const h = c.home, q = Array.isArray(h.q) && h.q.length === 4 ? h.q : [0, 0, 0, 1];
    const yaw = Math.atan2(2 * (q[3] * q[1] + q[0] * q[2]), 1 - 2 * (q[1] * q[1] + q[2] * q[2])) * 180 / Math.PI;
    const level = Math.abs(q[0]) < 1e-4 && Math.abs(q[2]) < 1e-4;
    const sc = h.scale == null ? null : Array.isArray(h.scale) ? h.scale : [h.scale, h.scale, h.scale];
    const fields = [
      ...['x', 'y', 'z'].map((ax, i) => ({ t: 'num', k: `pos.${ax}`, label: `position ${ax}`, axis: ax, value: round(h.pos[i] ?? 0), def: 0, step: 0.05, dp: 3, ...limitsOf('home', 'pos'), compact: true, hint: `Where the reset puts it back, along ${ax}${h.parent ? ` (in ${h.parent}'s frame)` : ''}.` })),
      { t: 'num', k: 'turn', label: 'turn', value: round(yaw, 1), def: 0, step: 5, dp: 1, unit: '°', compact: true, hint: level ? 'Which way it faces when it goes home, turned about up.' : 'Which way it faces when it goes home. Its home is tilted too: editing this sets a level turn.' },
      ...(sc ? (sc[0] === sc[1] && sc[1] === sc[2] ? [{ t: 'num', k: 'scale', label: 'size', value: round(sc[0]), def: 1, step: 0.05, dp: 3, compact: true, hint: 'Its size at home (1 is the model as made).' }]
        : ['x', 'y', 'z'].map((ax, i) => ({ t: 'num', k: `scale.${ax}`, label: `size ${ax}`, axis: ax, value: round(sc[i]), def: 1, step: 0.05, dp: 3, compact: true }))) : []),
      { t: 'info', label: 'under', value: h.parent ? String(h.parent) : 'nothing: the world', hint: 'What it hangs under at home; set by "set home here".' },
      { t: 'btn', k: 'sethere', label: 'set home to where it is now', client: true, hint: 'Records its current place, turn, size and parent as home (Edit ▸ set home here does the same).' },
    ];
    groups.push({ group: 'home', label: 'Home', types: ['home'], fields });
  }

  if (ent.model || compMesh(ent)) groups.push(HAND.Material.read(c, live));
  if (HAND.Shader.keys(c).length) groups.push(HAND.Shader.read(c, live));
  if (c[INSTANCES] != null) groups.push(HAND.Instances.read(c, id, live));

  if (c.particles && typeof c.particles === 'object') {
    const inst0 = instanceOf(c.particles) ?? {}; const inst = essentialNameOf(inst0.effect) ? { ...inst0, effect: essentialNameOf(inst0.effect) } : inst0;
    const doc = effectFor(inst.effect, live.effects ?? (() => null));
    const effects = ESSENTIAL_NAMES.includes(inst.effect) ? ESSENTIAL_NAMES : [...ESSENTIAL_NAMES, inst.effect ?? '?'];
    const params = Object.entries(doc?.params ?? {}).flatMap(([name, p]) => { const v = inst.params?.[name] ?? paramShown(doc, name); const k = `param|${name}`, hint = p.help;
      if (p.type === 'number') return [{ t: 'num', k, label: name, value: v, step: angleParam(p) ? 5 : (p.max ?? 10) - (p.min ?? 0) > 20 ? 10 : 0.05, dp: Number.isInteger(v) && (p.max ?? 0) > 20 ? 0 : 2, min: p.min, max: p.max, hint, ...(angleParam(p) ? { deg: true, ...(p.to.every((b) => /\.rotation\.velocity$/.test(String(b.path))) ? { rate: true } : {}) } : {}) }];
      if (p.type === 'area') return [{ t: 'num', k, label: name, value: Array.isArray(v) ? v[0] : v, step: 0.05, dp: 2, min: p.min, max: p.max, unit: 'm', hint: `${hint ?? ''}${Array.isArray(v) ? ' (per-axis [x, y, z] in the JSON below)' : ''}` }];
      if (p.type === 'enum') return [{ t: 'enum', k, label: name, value: v ?? p.values[0], options: p.values.map((x) => ({ v: x, label: x })), hint }];
      if (p.type === 'bool') return [{ t: 'check', k, label: name, value: v === true, hint }];
      if (p.type === 'color') return [{ t: 'color', k, label: name, value: v ?? 0xffffff, hint }];
      return [{ t: 'text', k, label: name, value: v ?? '', placeholder: p.type === 'texture' ? 'eidoverse/assets/particle_textures/….png' : '', hint }]; });
    const PA = (p, over) => rowOf('Particles', p, inst, over);
    groups.push({ group: 'particles', label: 'particles', types: ['particles'], fields: [
      PA('effect', { label: 'effect', options: effects.map((v) => ({ v, label: v.startsWith('sha256:') || v.startsWith('eido:') ? `${doc?.name ?? 'stored'} (${v.slice(0, 15)}…)` : v })), hint: 'an Essential, or a stored effect document (upload {effect})' }),
      PA('playing', { label: 'playing', hint: 'off: no new particles; the living finish' }),
      PA('scale', { label: 'scale' }),
      PA('part', { label: 'part', value: inst.part ?? '', placeholder: 'a node of its model (optional)', hint: 'emit from one part of its model' }),
      ...params,
      { t: 'btn', k: 'out', label: 'put it out', danger: true },
    ] });
  }

  if (c.picture && typeof c.picture === 'object') {
    const p = c.picture;
    const tier = mediaTier(p.src, 'image');
    const PI = (k, over) => rowOf('Picture', k, p, over);
    const fields = [
      PI('src', { label: 'image', value: p.src ?? '', placeholder: 'upload, or store/images/…, or an https link', hint: tier.tier === 'bad' ? 'a file in the store, or an https link' : tierWords(tier, 'image') }),
      ...(tier.tier === 'link' && live.untrusted === false ? [{ t: 'info', label: '', value: '🛡 you don\'t see this: it links to a site that isn\'t trusted (Settings › 🛡 safety)' }] : []),
      { t: 'btn', k: 'upload', label: 'upload image…', client: true, hint: 'PNG, JPEG or WebP into this server\'s store; the path fills in. Make sure you own the rights to it before you upload it' },
      PI('width', { label: 'width', hint: 'its height follows the image' }),
      PI('description', { label: 'description', value: p.description ?? '', placeholder: 'what it shows, in words', hint: `${DESCRIPTION_HINT} (≤${PICTURE_DESCRIPTION_MAX})` }),
      PI('lit', { label: 'lit', value: p.lit === 'self' ? 'self' : 'scene', options: Object.entries(PICTURE_LIT).map(([v, label]) => ({ v, label })) }),
    ];
    const n = normalizePicture(p, { clip: true });
    if (!n.ok) fields.unshift({ t: 'info', label: '', value: `⚠ not shown: ${n.why}` });
    else if (n.notes.length) fields.push({ t: 'info', label: '', value: n.notes.join(' · ') });
    fields.push({ t: 'btn', k: 'down', label: 'take down', danger: true });
    groups.push({ group: 'picture', label: 'picture', types: ['picture'], fields });
  }

  if (isObj(c.decal)) {
    const d = c.decal, tier = mediaTier(d.texture, 'image'), size = decalOf({ ...d, texture: 'store/images/x.png' }).size;
    const DE = (k, over) => rowOf('Decal', k, d, over);
    groups.push({ group: 'decal', label: 'decal', types: ['decal'], fields: [
      ...(tier.tier === 'bad' ? [{ t: 'info', k: 'why', label: '', value: `⚠ not shown: ${tier.why}` }] : []),
      DE('texture', { label: 'image', value: d.texture ?? '', placeholder: 'upload, or store/images/…, or an https link', hint: tier.tier === 'bad' ? 'a file in the store, or an https link' : `${tierWords(tier, 'image')}. Its transparent parts leave the surface as it is` }),
      ...(tier.tier === 'link' && live.untrusted === false ? [{ t: 'info', label: '', value: '🛡 you don\'t see this: it links to a site that isn\'t trusted (Settings › 🛡 safety)' }] : []),
      { t: 'btn', k: 'upload', label: 'upload image…', client: true, hint: 'PNG, JPEG or WebP into this server\'s store; the path fills in. Make sure you own the rights to it before you upload it' },
      ...['x', 'y', 'z'].map((ax, i) => ({ t: 'num', k: `size.${ax}`, label: ['width', 'depth', 'length'][i], axis: ax, value: +size[i].toFixed(3), step: 0.1, dp: 2, unit: 'm', ...limitsOf('decal', 'size'),
        hint: [`The picture's width, along the thing's X`, `How deep it reaches through the surface, along the thing's Y, half of it each way. Deep enough for a curve or a step, shallow enough to miss what is behind`, `The picture's height, along the thing's Z`][i] })),
      DE('modulate', { label: 'tint', value: Number.isInteger(d.modulate) ? d.modulate : 0xffffff, hint: 'The picture\'s colours are multiplied by it. White leaves them as they are' }),
      DE('opacity', { label: 'opacity', hint: '1 is as solid as the picture, 0 can\'t be seen' }),
      DE('description', { label: 'description', value: d.description ?? '', placeholder: 'what it shows, in words', hint: `${DESCRIPTION_HINT} (≤${PICTURE_DESCRIPTION_MAX})` }),
      { t: 'info', k: 'on', label: 'lies on', value: 'the solid things inside its box that face its +Y. Never people, water or glass' },
    ] });
  }

  if (c.sound && typeof c.sound === 'object') {
    const d = c.sound; const playing = d.playing !== false;
    const tier = mediaTier(d.src, 'audio');
    const rings = isObj(c.reactions) && Object.values(c.reactions).some((h) => h?.kind === 'play');
    const SO = (k, over) => rowOf('Sound', k, d, over);
    const fields = [
      { t: 'info', label: 'state', value: playing ? (d.loop === false ? '▶ played (one-shot)' : '▶ playing') : '⏸ paused' },
      SO('src', { label: 'file', value: d.src ?? '', placeholder: 'upload, or store/audio/…, or an https link', hint: tier.tier === 'bad' ? 'a file in the store, or an https link' : tierWords(tier, 'audio') }),
      { t: 'btn', k: 'upload', label: 'upload audio…', client: true, hint: 'MP3, Ogg, WAV, WebM or M4A into this server\'s store; the path fills in. Make sure you own the rights to it before you upload it' },
      SO('description', { label: 'description', value: d.description ?? '', placeholder: 'what is playing, in words', hint: `${SOUND_DESCRIPTION_HINT} (≤${SOUND_DESCRIPTION_MAX})` }),
      SO('volume', { label: 'volume' }),
      SO('pitch', { label: 'pitch', hint: 'playback rate: 2 = an octave up and twice as fast' }),
      SO('near', { label: 'full volume within', max: SOUND_MAX_RADIUS, hint: 'clamped to 95% of radius; the outer 5% fades smoothly to silence' }),
      SO('radius', { label: 'silent beyond', max: SOUND_MAX_RADIUS, hint: 'nobody further than this hears it at all' }),
      SO('spatial', { label: 'positional', hint: 'off: heard evenly everywhere inside its radius (room tone, music in a hall)' }),
      SO('loop', { label: 'loop' }),
      ...(live.mutedForMe !== undefined ? [{ t: 'check', k: 'mute', label: 'mute for me', value: !!live.mutedForMe, client: true, hint: 'only you stop hearing it; nobody else is affected, and nothing is recorded' }] : []),
      ...(tier.tier === 'link' && live.untrusted === false ? [{ t: 'info', label: '', value: '🛡 you don\'t hear this: it links to a site that isn\'t trusted (Settings › 🛡 safety)' }] : []),
      { t: 'check', k: 'rings', label: 'plays when used', value: rings, hint: 'using it plays it again from the top (a doorbell): adds a reaction {ring: {kind: "play"}}' },
    ];
    const n = normalizeSound(d, { clip: true });
    if (!n.ok) fields.unshift({ t: 'info', label: '', value: `⚠ not heard: ${n.why}` });
    fields.push(playing ? { t: 'btn', k: 'pause', label: 'pause' } : { t: 'btn', k: 'play', label: '▶ play', hint: 'starts it for everyone at the same moment' });
    if (playing) fields.push({ t: 'btn', k: 'play', label: 'restart', hint: 'back to the top, for everyone at once' });
    fields.push({ t: 'btn', k: 'silence', label: 'silence', danger: true });
    groups.push({ group: 'sound', label: 'sound', types: ['sound'], fields });
  }

  if (isObj(c.video)) {
    const d = c.video;
    const VI = (k, over) => rowOf('Video', k, d, over);
    const fields = [
      ...(live.videoState ? [{ t: 'info', label: 'on your screen', value: live.videoState }] : []),
      VI('source', { label: 'source', value: d.source ?? '', placeholder: 'an id this server admits, like solstice', hint: 'a stream this server\'s operator admitted: its id, never a URL' }),
      VI('description', { label: 'description', value: d.description ?? '', placeholder: 'what the screen is for, in words', hint: `${VIDEO_DESCRIPTION_HINT} (≤${VIDEO_DESCRIPTION_MAX})` }),
      VI('width', { label: 'width' }),
      VI('lit', { label: 'light' }),
      VI('volume', { label: 'volume' }),
      VI('near', { label: 'full volume within', max: VIDEO_MAX_RADIUS, hint: 'clamped to 95% of radius; the outer 5% fades smoothly to silence' }),
      VI('radius', { label: 'silent beyond', max: VIDEO_MAX_RADIUS, hint: 'nobody further than this hears it at all' }),
      VI('spatial', { label: 'positional', hint: 'off: heard evenly everywhere inside its radius' }),
      ...(live.mutedForMe !== undefined ? [{ t: 'check', k: 'mute', label: 'mute for me', value: !!live.mutedForMe, client: true, hint: 'only you stop hearing it; nobody else is affected, and nothing is recorded' }] : []),
    ];
    const n = normalizeVideo(d, { clip: true });
    if (!n.ok) fields.unshift({ t: 'info', label: '', value: `⚠ not shown: ${n.why}` });
    fields.push({ t: 'btn', k: 'off', label: 'take down', danger: true });
    groups.push({ group: 'video', label: 'video', types: ['video'], fields });
  }

  if (isObj(c.story)) {
    const st = c.story;
    const ST = (k, over) => rowOf('Story', k, st, over);
    groups.push({ group: 'story', label: 'story', types: ['story'], fields: [
      ST('title', { label: 'title', value: st.title ?? '', placeholder: 'its headline', hint: `≤${SPEC.story.ranges.title.maxLen} characters (${graphemes(st.title ?? '')} now)` }),
      ST('text', { label: 'text', value: st.text ?? '', multiline: true, placeholder: 'why it is here', hint: `plain text, a blank line between paragraphs; ${graphemes(st.text ?? '')} / ${SPEC.story.ranges.text.maxLen}` }),
      ST('marks', { label: 'marks', value: Array.isArray(st.marks) ? st.marks.join(', ') : '', placeholder: 'ids, comma-separated', hint: 'what it marks or commemorates (up to 8 things)' }),
    ] });
  }

  if (isObj(c.text)) {
    const tx = c.text; const D = SPEC.text.defaults;
    const lumaInt = (c) => (0.2126 * ((c >> 16) & 255) + 0.7152 * ((c >> 8) & 255) + 0.0722 * (c & 255)) / 255;
    const TX = (k, over) => rowOf('Text', k, tx, over);
    const edge = lumaInt(Number.isInteger(tx.color) ? tx.color : D.color) > 0.5 ? 0x000000 : 0xffffff;
    groups.push({ group: 'text', label: 'text', types: ['text'], fields: [
      TX('text', { label: 'says', value: tx.text ?? '', multiline: true, hint: `${graphemes(tx.text ?? '')} / ${SPEC.text.ranges.text.maxLen} characters, ≤ 16 lines` }),
      TX('size', { label: 'size', hint: 'the height of a line' }),
      TX('width', { label: 'width', hint: 'where lines wrap' }),
      TX('align', { label: 'align', options: ['left', 'center', 'right'].map((v) => ({ v, label: v })) }),
      TX('color', { label: 'colour', value: Number.isInteger(tx.color) ? tx.color : D.color }),
      TX('outline', { label: 'outline', hint: 'an edge around the letters, so they read on any background' }),
      ...(tx.outline !== false ? [TX('outlineColor', { label: 'outline colour', value: Number.isInteger(tx.outlineColor) ? tx.outlineColor : edge, def: edge, hint: 'left alone, the one that contrasts with the text colour' })] : []),
      { t: 'check', k: 'plate', label: 'plate', value: Number.isInteger(tx.background), hint: 'a plate behind the words' },
      ...(Number.isInteger(tx.background) ? [TX('background', { label: 'plate colour' })] : []),
      TX('billboard', { label: 'faces', options: [{ v: 'off', label: 'flat (readable from both sides)' }, { v: 'yaw', label: 'turns to face you' }, { v: 'full', label: 'always faces you' }] }),
      TX('lit', { label: 'lit', options: [{ v: 'self', label: 'glows (unlit)' }, { v: 'scene', label: 'takes the scene\'s light' }] }),
    ] });
  }

  const scriptKeys = Object.keys(c).filter((k) => k.startsWith('script:') && isObj(c[k]));
  if (scriptKeys.length) groups.push({ group: 'script', label: 'scripts', types: scriptKeys,
    fields: scriptKeys.map((k) => ({ t: 'check', k: k.slice(7), label: 'paused', value: c[k].paused === true,
      hint: 'stop this script without changing it (its source, scope and sponsor stay as they are); History and the world\'s scripts list say who paused it' })) });
  for (const g of groups) {
    if (!g.types?.length || g.group === 'flags') continue;
    for (const type of g.types) if (c[type] != null) g.fields.push({ t: 'json', k: `json|${type}`, label: g.types.length > 1 ? type : '', value: JSON.stringify(c[type], null, 2), collapsed: true, commit: `comp.${type}`, hint: `the whole ${type} component — a saved edit replaces it wholesale` });
  }

  const claimed = new Set([...CLAIMED_KEYS.filter((k) => !(k === 'light' && !compLight(ent)) && !(k === 'mesh' && !compMesh(ent)) && !(k === 'collider' && !isObj(c.collider)) && !(k === 'motion' && !motionKeys(ent).includes('motion'))), 'disabled', 'clickthrough', ...(c.home && typeof c.home === 'object' && Array.isArray(c.home.pos) ? ['home'] : []), 'hesperus/material', LAYER_KEY, ...Object.keys(c).filter((k) => k.startsWith('hesperus/material:')), ...(c.physics && typeof c.physics === 'object' ? ['physics'] : []), ...laKeys, ...mk, ...scriptKeys]);
  const rest = Object.keys(c).filter((t) => !claimed.has(t) && t !== 'model' && t !== 'parent');
  const fields = rest.map((type) => ({ t: 'json', k: type, label: type, value: JSON.stringify(c[type], null, 2), hint: 'raw JSON — a saved edit replaces this type\'s data wholesale' }));
  if (!c.picture) fields.push({ t: 'btn', k: 'add:picture', label: '+ picture…', client: true, hint: 'upload an image and hang it on this thing (make sure you own the rights to it)' });
  if (!c.decal) fields.push({ t: 'btn', k: 'add:decal', label: '+ decal…', client: true, hint: 'upload an image and lay it on the surfaces round this thing (make sure you own the rights to it)' });
  if (!c.sound) fields.push({ t: 'btn', k: 'add:sound', label: '+ sound…', client: true, hint: 'upload audio and put it on this thing (make sure you own the rights to it)' });
  if (!socks.length && live.parts) fields.push({ t: 'btn', k: 'add:seat', label: '+ socket…', client: true, hint: 'click the spot on the thing where a body (or a thing) attaches' });
  fields.push({ t: 'text', k: '+', label: '+ component', value: '', placeholder: 'type (local/recipe, example.org/notice…) ⏎', hint: 'attach a component — any type folds, evaluators give known ones behavior' });
  groups.push({ group: 'comp', label: `Components (${rest.length})`, fields });

  return { id, groups, sections: componentSections(ent, groups, live, id) };
}

const WIRE_BLOCKED = {
  Model: () => 'swap the model from the Library',
  Structure: () => 'start a building from Create ▸ Structure',
  Parent: () => 'give it a parent: drag its row onto another in the Hierarchy, or pick one in this card',
  LookAt: (_have, ent) => { const m = ent?.motion; if (m && ['pendulum', 'spin'].includes(m.type)) return `it already turns by its ${m.type}; one thing turns at a time — remove that first, or add LookAt to a part`;
    return ent?.physics?.kind === 'dynamic' ? 'physics turns it (it is dynamic): make it static, or add LookAt to a part' : null; },
};
const MOTION_GROUP = { Pendulum: 1, Spin: 1, Orbit: 1, Oscillate: 1, Path: 1 };
const NOT_OFFERED = new Set();
/** What a card says of a component that isn't there: "none" where nothing stands in for it, else "default". */
export const absentWord = (type) => ['Parent', 'Sky', 'Grass'].includes(type) ? 'none' : 'default';
/** The words people search Add Component with that aren't in a component's name or summary ("seat" is Sockets).
 *  Shared so an agent's surface can use the same words. */
export const ADD_WORDS = Object.freeze({
  Sockets: ['seat', 'chair', 'sit', 'bench', 'stool', 'saddle', 'swing'], Reactions: ['button', 'switch', 'lever', 'trigger', 'press'],
  Text: ['sign', 'label', 'words', 'caption', 'write'], Picture: ['image', 'poster', 'photo', 'painting'], Decal: ['stain', 'sticker', 'projector', 'poster', 'image', 'graffiti', 'paint'],
  Sound: ['music', 'audio', 'speaker', 'song'], Video: ['screen', 'stream', 'projector', 'movie', 'tv', 'livestream'], Openable: ['door', 'gate', 'lid', 'hatch'], Grabbable: ['pick up', 'carry', 'hold', 'item', 'pickup'],
  Light: ['lamp', 'bulb', 'torch', 'glow'], LookAt: ['face', 'turn to', 'track', 'follow', 'watch'], Collider: ['solid', 'collide', 'walk on'],
  Particles: ['fire', 'smoke', 'sparks', 'fx', 'effect'], Spin: ['rotate', 'turn'], Oscillate: ['float', 'hover', 'bob', 'back and forth', 'piston', 'sine'], Story: ['description', 'info', 'plaque'],
  Lock: ['pin', 'nail down', 'freeze'], Pivot: ['hinge', 'origin'],
});
/** A library path as the inspector header shows it: the file stem, first three words. */
export const libLabel = (lib) => modelWord(lib).split('_').slice(0, 3).join(' ');
const MACHINE_PART = [/^(tripo_)?(part|mesh|node|object|geometry|group|primitive|submesh)([_.\- ]?(fused|merged))?[_.\- ]?\d+$/i,
  /^(cube|sphere|cylinder|plane|mesh|object|node|empty)[._]?\d+$/i, /^\d+$/, /^[0-9a-f]{8}-?[0-9a-f]{4}/i];
/** A model material's name for a person: generator names ("Material.020", "material_3", "lambert2") become "material N"
 *  by its place on the model; real words ("Wood", "Brass_trim") stay. */
export function matLabel(name, i = 0) {
  const n = String(name ?? '').trim();
  if (!n || /^(material|mat|lambert|phong|blinn|standard(surface)?|default(material)?|initialshadinggroup|tripo[_a-z]*|mesh|node)([_.\- ]?\d+)*$/i.test(n) || MACHINE_PART.some((re) => re.test(n))) return `material ${i + 1}`;
  return n.replace(/[_]+/g, ' ').replace(/\.\d+$/, '').trim().slice(0, 24);
}
/** A part's name for a card title: the modeller's word when it is one
 *  ("seat plank"), else its place in the model ("part 2": its index in the
 *  model's named parts when the viewer knows them, else the name's own
 *  trailing number + 1, else its order among this entity's part motions). */
export function partLabel(name, parts = null, ordinal = 1) {
  const n = String(name);
  if (!MACHINE_PART.some((re) => re.test(n))) return n.replace(/[_]+/g, ' ').trim();
  const at = parts?.indexOf(n) ?? -1;
  if (at >= 0) return `part ${at + 1}`;
  const tail = /(\d+)$/.exec(n);
  return `part ${tail ? +tail[1] + 1 : ordinal}`;
}
function componentSections(ent, groups, live = {}, id = '?') {
  const { components } = componentsOf(ent);
  const have = new Set(components.map((c) => c.type));
  const g = (name) => groups.find((x) => x.group === name);
  const refs = (group, pred = () => true) => (g(group)?.fields ?? []).filter((f) => f.k != null && pred(f)).map((f) => `${group}.${f.k}`);
  const claims = (card, group, pred = () => true) => refs(group, (f) => pred(f) && (['btn', 'info', 'json'].includes(f.t) || !!claimOf(card, f.k)));
  const out = [];
  let partOrdinal = 0;
  for (const inst of components) {
    const rec = RECORDS[inst.type];
    const sec = { type: inst.type, key: inst.key ?? null, title: String(inst.type).charAt(0).toUpperCase() + String(inst.type).slice(1), hash: rec.hash, category: rec.category, summary: rec.summary, fields: [], removable: false };
    { const st = statusOf(String(inst.key ?? inst.type).toLowerCase()); if (st) sec.status = st; }
    switch (inst.type) {
      case 'Transform': {
        const rot = g('rot');
        const isS = (f) => f.k === 'scale' || /^s[xyz]$/.test(f.k);
        sec.fields = [...refs('pos', (f) => !isS(f)), ...refs('rot', (f) => f.row !== 'quat'), ...refs('pos', isS), ...refs('rot', (f) => f.row === 'quat')];
        if (rot) sec.quatOpen = rot.fields.find((f) => f.k === 'order')?.value === QUAT_MODE;
        if (g('pos')?.local) sec.info = [['frame', `local to its parent, ${g('pos').local}`]];
        if (rot?.gimbal) sec.info = [...(sec.info ?? []), ['gimbal lock', 'the middle axis is at ±90°, so the first and last axes turn about the same line — a turn on either shows on the last; the Quaternion row is exact']];
        break;
      }
      case 'Model': sec.info = [['model', String(ent.model)]]; break;
      case 'Collider':
        if (inst.key != null || !isObj(ent?.collider)) sec.fields = claims('Collider', 'collider');
        else sec.info = [['shape', `${String(ent.collide)} (overridden by the collider component)`]];
        sec.removable = inst.key != null;
        break;
      case 'Physics': sec.title = 'Physics'; sec.fields = refs('physics'); sec.removable = true; break;
      case 'Parent': { const on = live.world?.[ent.parent?.to]; const sk = on?.c?.socket ?? on?.socket;
        sec.info = sk && typeof sk === 'object' ? [['socket', `${String(sk.name)} on ${String(on.parent?.to ?? on.c?.parent?.to ?? '?')}`]] : []; }
        sec.fields = refs('parent', (f) => f.k !== 'children'); break;
      case 'Light':
        if (inst.key == null || compLight(ent)) sec.fields = claims('Light', 'light');
        else sec.fields = [`comp.${inst.key}`];
        sec.removable = inst.key != null;
        break;
      case 'Label': case 'Hidden': case 'Description': continue;
      case 'Lock': sec.fields = refs('flags', (f) => f.k === inst.key); sec.removable = true; break;
      case 'Grabbable': sec.fields = claims('Grabbable', 'grabbable'); sec.removable = true; break;
      case 'Openable': sec.fields = claims('Openable', 'openable'); sec.removable = true; break;
      case 'Particles': sec.fields = claims('Particles', 'particles', (f) => f.k !== 'out'); sec.removable = true; break;
      case 'Picture': sec.fields = claims('Picture', 'picture', (f) => f.k !== 'down'); sec.removable = true; break;
      case 'Decal': sec.fields = claims('Decal', 'decal'); sec.removable = true; break;
      case 'Sound': sec.fields = claims('Sound', 'sound', (f) => f.k !== 'silence'); sec.removable = true; break;
      case 'Video': sec.fields = claims('Video', 'video', (f) => f.k !== 'off'); sec.removable = true; break;
      case 'LookAt': { const pre = inst.key === 'look-at' ? '' : `${inst.key.slice(8)}|`;
        sec.fields = claims('LookAt', 'look-at', (f) => f.t !== 'json' ? (pre ? f.k.startsWith(pre) : !f.k.includes('|')) : f.k === `json|${inst.key}`); sec.removable = true;
        if (pre) sec.title = `LookAt · ${partLabel(inst.key.slice(8), live.parts)}`; break; }
      case 'Story': sec.fields = claims('Story', 'story'); sec.removable = true; break;
      case 'Text': sec.fields = claims('Text', 'text'); sec.removable = true; break;
      case 'Pivot': sec.fields = claims('Pivot', 'pivot'); sec.removable = true; break;
      case 'Mesh': sec.fields = claims('Mesh', 'mesh'); sec.removable = true; break;
      case 'Zone': sec.fields = claims('Zone', 'zone'); sec.removable = true; break;
      case 'GiVolume': sec.title = 'GI Volume'; sec.fields = claims('GiVolume', 'gi'); sec.removable = true; break;
      case 'Mirror': sec.title = 'Mirror'; sec.fields = claims('Mirror', 'mirror'); sec.removable = true; break;
      case 'ReflectionProbe': sec.title = 'Reflection Probe'; sec.fields = claims('ReflectionProbe', 'reflection'); sec.removable = true; break;
      default:
        if (MOTION_GROUP[inst.type]) {
          const part = inst.params.part ?? motionNode(inst.key, null);
          if (part) { sec.title = `${inst.type} · ${partLabel(part, live.parts, ++partOrdinal)}`; sec.part = part; }
          const own = (f) => (inst.key === 'motion' ? !f.k.includes('|') : f.k.startsWith(`${inst.key.slice(7)}|`));
          sec.fields = claims(inst.type, 'motion', (f) => own(f) && !/(^|\|)(type|rest)$/.test(f.k));
          sec.removable = true;
        } else if (inst.type === 'Annotation' && inst.key.startsWith('script:') && g('script')) {
          const name = inst.key.slice(7);
          sec.title = `Script · ${name}`; sec.fields = [`script.${name}`, `script.json|${inst.key}`]; sec.removable = true;
        } else if (String(inst.key ?? '').startsWith('hesperus/material:') && g('hmat')) {
          continue;
        } else if (inst.key === 'hesperus/material' && g('hmat')) {
          sec.title = 'Material'; sec.fields = refs('hmat'); sec.removable = true; sec.draft = true;
          if (isTrusted(inst.key, live.trusted)) sec.trusted = true;
        } else if (String(inst.key ?? '').startsWith(`${SHADER_KEY}:`) && g('ashader')) {
          if (components.some((x) => x.key === SHADER_KEY)) continue;
          if (components.find((x) => String(x.key ?? '').startsWith(`${SHADER_KEY}:`)) !== inst) continue;
          sec.title = 'Shader'; sec.fields = refs('ashader'); sec.removable = false; sec.draft = true;
          if (isTrusted(SHADER_KEY, live.trusted)) sec.trusted = true;
        } else if (inst.key === SHADER_KEY && g('ashader')) {
          sec.title = 'Shader'; sec.fields = refs('ashader'); sec.removable = true; sec.draft = true;
          if (isTrusted(SHADER_KEY, live.trusted)) sec.trusted = true;
        } else if (inst.key === INSTANCES && g('ainst')) {
          sec.title = 'Instances'; sec.fields = refs('ainst'); sec.removable = true; sec.draft = true;
          if (isTrusted(INSTANCES, live.trusted)) sec.trusted = true;
        } else if (inst.key === 'physics' && g('physics')) {
          sec.title = 'Physics'; sec.fields = refs('physics'); sec.removable = true;
        } else if (inst.key === 'home' && g('home')) {
          sec.title = 'Home'; sec.fields = refs('home'); sec.removable = true;
        } else {
          sec.fields = [`comp.${inst.key}`];
          sec.removable = inst.type !== 'Captions';
          if (inst.type === 'Annotation') sec.title = inst.key;
        }
    }
    if (typeof sec.title === 'string' && sec.title) sec.title = sec.title.charAt(0).toUpperCase() + sec.title.slice(1);
    out.push(sec);
  }
  if (g('sockets')) { const rec = RECORDS.Sockets; out.push({ type: 'Sockets', key: null, title: 'Sockets', hash: rec.hash, category: rec.category, summary: rec.summary, fields: refs('sockets'), removable: true }); }
  if (g('hmat') && !components.some((x) => x.key === 'hesperus/material')) {
    const anySlot = Object.keys(recordComponents(ent)).some((k) => k.startsWith('hesperus/material:'));
    out.push({ type: 'Material', key: null, title: 'Material', hash: null, category: 'Look', summary: "its model's own materials, and an override", fields: refs('hmat'), removable: false, present: anySlot, draft: true, ...(isTrusted('hesperus/material', live.trusted) ? { trusted: true } : {}) });
  }
  if (!have.has('Parent') && g('parent')) {
    const rec = RECORDS.Parent;
    out.push({ type: 'Parent', key: null, title: 'Parent', hash: rec.hash, category: rec.category, summary: rec.summary, fields: refs('parent', (f) => f.k === 'to'), removable: false, present: false });
  }
  const add = addable(components, { unmet: true, met: (n) => needMet(n, ent) }).filter((a) => a.name !== 'Label' && a.name !== 'Hidden' && a.name !== 'Description' && !NOT_OFFERED.has(a.name))
    .map((a) => {
      const plan = a.unmet ? planNeeds(ent, id, a.name) : null;
      const needsWhy = plan?.choice && !plan.choice.options.length ? plan.choice.prompt : null;
      const noSource = a.name === 'Video' && !admittedSources(live.videoStates).length ? 'this server admits no video sources yet: its operator lists them in VIDEO_SOURCES' : null;
      const blocked = needsWhy ?? WIRE_BLOCKED[a.name]?.(have, ent) ?? noSource;
      return { ...a, blocked, ...(plan?.brings ? { brings: plan.brings } : {}), ...(plan?.choice?.options.length ? { asks: plan.choice.need } : a.name === 'Video' && !noSource ? { asks: 'source' } : {}) };
    });
  for (const name of ['Model', 'Structure', 'Parent']) if (!have.has(name) && !add.some((a) => a.name === name) && WIRE_BLOCKED[name])
    add.push({ name, category: RECORDS[name].category, summary: RECORDS[name].summary, hash: RECORDS[name].hash, blocked: WIRE_BLOCKED[name](have, ent) });
  for (const d of draftsRead()) {
    if (ent?.[d.name] != null || !d.applies(ent)) continue;
    const trusted = isTrusted(d.name, live.trusted);
    add.push({ name: d.name, label: d.title, category: trusted ? d.category : 'drafts', summary: d.summary, hash: null, draft: true, chip: trusted ? 'blue' : 'amber',
      ...(trusted ? { trusted: true } : { hint: UNPROVEN_HINT }) });
  }
  const model = components.find((c) => c.type === 'Model')?.params.lib;
  const lib = model != null ? String(model) : null;
  return { header: refs('flags', (f) => f.k === 'label' || f.k === 'hidden' || f.k === 'disabled' || f.k === 'description' || f.k === 'reads'), list: out, add,
    model: lib, libLabel: lib != null ? libLabel(lib) : isObj(ent?.mesh) && MESH_SHAPES.includes(ent.mesh.shape) ? ent.mesh.shape : ent?.light ? 'light' : 'empty' };
}

/** The one request the "trust this in this world" button sends: @world.trusted-components with `name` toggled; an emptied list
 *  removes the component. The authority gates it (owner), and refuses a malformed list (shared/drafts.js trustRefusal). */
export function trustOp(name, live = {}) {
  const next = toggleTrusted(Array.isArray(live.trusted) ? live.trusted : [], name);
  return next.length ? OP.set('@world', TRUSTED, { components: next }) : OP.unset('@world', TRUSTED);
}

const article = (w) => (/^[aeiou]/i.test(w) ? 'an' : 'a');
const ZONE_SHAPES = ['box', 'sphere', 'capsule', 'cylinder'];
/** Where a GI volume's bake stands (render/gi.js bakeStatus), said on its card and on the cards of the lamps in it: [what, why]. */
function bakeSaid(b) {
  return { none: ['not baked', 'Nobody sees bounce light here yet. Press the button to bake it'], baking: [`baking… ${Math.round((b?.done ?? 0) * 100)}%`, 'It takes from a few seconds to a minute'],
        baked: ['baked', 'It is up to date'], stale: [`out of date: ${b?.why}`, 'People still see the old bounce light. Bake again to renew it'], refused: [`not shown: ${b?.why}`, 'Nobody sees this bake. Bake again to renew it'] }[b?.is] ?? ['checking…'];
}
/** The shapes a thing's zone may take: a box only while an effect on it reads a box (gi-volume, reflection-probe, physics-volume: authority zoneRules). */
const zoneShapes = (c) => (c?.['gi-volume'] !== undefined || c?.['reflection-probe'] !== undefined || c?.['physics-volume'] !== undefined ? ['box'] : ZONE_SHAPES);
/** A mirror a person sees all of themselves in, lying as a plane lies: x wide, z tall once it is stood up. */
export const MIRROR_SIZE = Object.freeze([1.2, 0.05, 2]);
const NEEDS = {
  Zone: {
    met: (ent) => isObj(ent?.zone) && ent.zone.shape === 'box' && ent.zone.global !== true,
    plan: (ent, id, name) => {
      const box = { shape: 'box', size: [...ROOM_BOX] };
      if (!isObj(ent?.zone)) return { ops: [OP.set(id, 'zone', box)], brings: `a ${ROOM_BOX.join(' × ')} m box zone (its extent)` };
      return { choice: { need: 'Zone', prompt: `${name === 'GiVolume' ? 'a GI volume' : name === 'ReflectionProbe' ? 'a reflection probe' : `${article(name)} ${name}`} reads a box zone, and ${id}'s zone is ${ent.zone.global === true ? 'global' : `a ${ent.zone.shape}`} — make it a ${ROOM_BOX.join(' × ')} m box?`,
        options: [{ v: 'box', label: `make its zone a ${ROOM_BOX.join(' × ')} m box`, ops: [OP.set(id, 'zone', box)] }] } };
    },
  },
  Mesh: {   // a mirror's: the one component that needs a mesh, and it reads a plane
    met: (ent) => isObj(ent?.mesh) && ent.mesh.shape === 'plane',
    plan: (ent, id) => {
      const s = ent?.mesh?.size, ops = [OP.set(id, 'mesh', { shape: 'plane', size: Array.isArray(s) ? [s[0], 0.05, s[2]] : [...MIRROR_SIZE] })];
      if (!isObj(ent?.mesh)) return { ops, brings: `a ${MIRROR_SIZE[0]} × ${MIRROR_SIZE[2]} m plane (its glass)` };
      return { choice: { need: 'Mesh', prompt: `a mirror is flat, and ${id}'s mesh is a ${ent.mesh.shape}`, options: [{ v: 'plane', label: 'make its mesh a plane', ops }] } };
    },
  },
  Model: {
    met: (ent) => ent?.model != null || compMesh(ent),
    plan: (ent, id, name) => ({ choice: { need: 'Model', options: [],
      prompt: `${article(name)} ${name.toLowerCase()} needs a model to act on (${id} has none) — place a model from the Library and add the ${name} to it, or put ${id} under one` } }),
  },
  Pendulum: {
    met: (ent) => ent?.motion?.type === 'pendulum',
    plan: (ent, id, name) => {
      const m = ent?.motion;
      const ops = [OP.set(id, 'motion', { type: 'pendulum', amp: 0 })];
      if (!m) return { ops, brings: 'a Pendulum at rest, for it to push' };
      return { choice: { need: 'Pendulum', prompt: `${name} pushes a pendulum, and ${id} already moves as a whole (${m.type ?? 'a motion'}) — replace that with a Pendulum?`,
        options: [{ v: 'replace', label: `replace its ${m.type ?? 'motion'} with a Pendulum`, ops }] } };
    },
  },
};
/** Is `need` met on this entity? The NEEDS table's reading, else a component of that type. */
export function needMet(need, ent) {
  ent = recordOf(ent);
  return NEEDS[need] ? NEEDS[need].met(ent) : componentsOf(ent).components.some((c) => c.type === need);
}
/** Plan the needs of adding `name`: { ops } to prepend, `brings` (what is
 *  added for you), or a `choice` (unresolved). `value` resolves a choice when
 *  it names one of its options ("replace", or {choose: "replace"}). */
export function planNeeds(ent, id, name, value) {
  ent = recordOf(ent, id);
  const ops = []; const brings = [];
  const pick = typeof value === 'string' ? value : value?.choose;
  for (const need of RECORDS[name]?.needs ?? []) {
    if (needMet(need, ent)) continue;
    const p = NEEDS[need]?.plan(ent, id, name) ?? { choice: { need, options: [], prompt: `${article(name)} ${name} needs ${article(need)} ${need} first` } };
    if (p.choice) {
      const opt = p.choice.options.find((o) => o.v === pick);
      if (!opt) return { ops: [], choice: { component: name, ...p.choice, options: p.choice.options.map(({ v, label }) => ({ v, label })) } };
      ops.push(...opt.ops); brings.push(opt.label);
      continue;
    }
    ops.push(...p.ops); brings.push(p.brings);
  }
  return { ops, ...(brings.length ? { brings: brings.join('; ') } : {}) };
}

/** What adding a component writes, in today's ops, needs included (one
 *  call = one undo step on every surface). `value` is the part name for a
 *  part motion, the type name for an Annotation, or a need's choice. Returns
 *  { ops, errors, choice? } — a `choice` sends nothing and asks. */
export function addOps(ent, id, name, value, live = {}) {
  ent = recordOf(ent, id);
  if (readsDraft(name)) { if (ent?.[name] != null) return { ops: [], errors: [`${id} already has ${name}`] }; return { ops: [OP.set(id, name, draftsRead().find((d) => d.name === name).blank)], errors: [] }; }
  const np = planNeeds(ent, id, name, value);
  if (np.choice) return { ops: [], errors: np.choice.options.length ? [] : [np.choice.prompt], choice: np.choice };
  const own = addOwnOps(ent, id, name, np.ops.length ? undefined : value, live);
  if (own.errors.length || own.choice) return own;
  return { ops: [...np.ops, ...own.ops], errors: [], ...(np.brings ? { brings: np.brings } : {}) };
}
const pathPoints = (ent) => { const p0 = (Array.isArray(ent?.pos) ? ent.pos : [0, 0, 0]).map((v) => round(+v || 0, 4));
  return [p0, [p0[0], p0[1], round(p0[2] + 2, 4)]]; };
export function mediaWrite(type, data) {
  const why = schemaRefusal(type, data);
  if (why) return { ok: false, why };
  if (type === 'decal') return { ok: true, value: data, notes: [] };   // nothing in it is coerced
  const n = type === 'picture' ? normalizePicture(data) : type === 'video' ? normalizeVideo(data) : normalizeSound(data);
  if (!n.ok) return { ok: false, why: n.why };
  return { ok: true, value: type === 'picture' ? n.picture : type === 'video' ? n.video : n.sound, notes: n.notes };
}

function addOwnOps(ent, id, name, value, live = {}) {
  const c = recordComponents(ent);
  const motion = { Pendulum: { type: 'pendulum', amp: 0.26 }, Spin: { type: 'spin', degPerSec: 36 }, Orbit: { type: 'orbit', radius: 1, degPerSec: 12 }, Oscillate: { type: 'oscillate', amp: 0.3, period: 4 }, Path: { type: 'path', points: pathPoints(ent), speed: 1 } };
  if (motion[name]) {
    const part = typeof value === 'string' && value.trim() ? value.trim() : null;
    if (part) { if (Object.keys(c).some((k) => k.startsWith('motion:') && motionNode(k, c[k]) === part)) return { ops: [], errors: [`${id} already has a motion on ${part}`] };
      const key = `motion:${partSlot(part)}`; if (c[key]) return { ops: [], errors: [`${id} already has ${key}`] };
      return { ops: [OP.set(id, key, { ...motion[name], node: part })], errors: [] }; }
    if (c.motion) return { ops: [], errors: [`${id} already moves as a whole (${c.motion.type}) — remove it first, or add this one to a part`] };
    return { ops: [OP.set(id, 'motion', motion[name])], errors: [] };
  }
  const simple = { Zone: ['zone', { shape: 'box', size: [...ROOM_BOX] }], GiVolume: ['gi-volume', {}], ReflectionProbe: ['reflection-probe', {}], Mirror: ['mirror', {}], Pivot: ['pivot', { pos: Array.isArray(value) && value.length === 3 && value.every(Number.isFinite) ? value : [0, 0, 0] }], Lock: ['lock', true], Hidden: ['hidden', true], Label: ['label', typeof value === 'string' && value.trim() ? value.trim().slice(0, 80) : 'unnamed'],
    Particles: ['particles', { effect: typeof value === 'string' && value ? value : 'fire' }], LookAt: ['look-at', { target: '@viewer' }], Story: ['story', { title: 'Untitled', text: 'Why is this here?' }], Text: ['text', { text: 'Hello' }], Reactions: ['reactions', {}], Stage: ['stage', {}] };
  if (simple[name]) { const [type, data] = simple[name]; if (c[type] != null) return { ops: [], errors: [`${id} already has ${name}`] }; return { ops: [OP.set(id, type, data)], errors: [] }; }
  if (name === 'Light') {
    if (c.light != null) return { ops: [], errors: [`${id} already has a light`] };
    const top = compMesh(ent) ? (c.mesh.shape === 'plane' ? 0.05 : c.mesh.shape === 'sphere' ? +c.mesh.size?.[0] || 1 : c.mesh.shape === 'capsule' ? Math.max(+c.mesh.size?.[0] || 1, +c.mesh.size?.[1] || 1) : +c.mesh.size?.[1] || 1) : null;
    if (c.model != null || ent?.model != null || c.mesh != null) return { ops: [OP.create('$light', { transform: { pos: [0, top == null ? 1 : round(top + 0.5, 3), 0] }, components: { label: 'light', parent: { to: id }, light: { ...LIGHT_DEFAULTS } } })], errors: [] };
    return { ops: [OP.set(id, 'light', { ...LIGHT_DEFAULTS })], errors: [] };
  }
  if (name === 'Mesh') {
    if (c.mesh != null) return { ops: [], errors: [`${id} already has a mesh`] };
    const why = compRefusal('mesh', { shape: 'box', size: [1, 1, 1] }, ent); if (why) return { ops: [], errors: [why] };
    const shape = MESH_SHAPES.includes(value) ? value : 'box';
    return { ops: [OP.set(id, 'mesh', { shape, size: [1, 1, 1] })], errors: [] };
  }
  if (name === 'Collider') {
    if (ent?.model == null && !compMesh(ent)) return { ops: [], errors: [`a collider needs a model or a mesh to collide as (${id} has none)`] };
    if (c.collider != null) return { ops: [], errors: [`${id} already has a collider`] };
    const shape = value === 'box' || value === 'sphere' ? value : value == null || value === '' || value === 'mesh' || value === 'exact' ? 'mesh' : null;
    if (!shape) return { ops: [], errors: ['a collider shape is "mesh", "box" or "sphere"'] };
    return { ops: [OP.set(id, 'collider', { shape })], errors: [] };
  }
  if (name === 'Physics') {
    if (c.physics != null) return { ops: [], errors: [`${id} already has physics`] };
    const kind = SPEC.physics.enums.kind.includes(value) ? value : 'dynamic';
    return { ops: [OP.set(id, 'physics', { kind })], errors: [] };
  }
  if (name === 'Grabbable') {
    if (c.grabbable != null) return { ops: [], errors: [`${id} already has grabbable`] };
    const spec = Object.fromEntries(Object.entries(GRAB_DEFAULTS).filter(([, v]) => v !== null && !(Array.isArray(v) && !v.length) && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)));
    return { ops: [OP.set(id, 'grabbable', spec)], errors: [] };
  }
  if (name === 'Openable') {
    if (c.openable != null) return { ops: [], errors: [`${id} already opens`] };
    const rx = isObj(c.reactions) ? c.reactions : {};
    return { ops: [OP.set(id, 'openable', { open: false, locked: false, angle: round(Math.PI / 2, 6), time: 1 }),
      ...(rx.open ? [] : [OP.set(id, 'reactions', { ...rx, open: { kind: 'toggle', unless: 'locked' } })])], errors: [] };
  }
  if (name === 'Video') {
    if (c.video != null) return { ops: [], errors: [`${id} already has a video`] };
    const bag = typeof value === 'string' ? { source: value.trim() } : isObj(value) ? value : null;
    if (!bag) { const ids = admittedSources(live.videoStates);
      if (!ids.length) return { ops: [], errors: ['this server admits no video sources yet: its operator lists them in VIDEO_SOURCES'] };
      return { ops: [], errors: [], choice: { component: 'Video', need: 'source', prompt: 'Which stream should it show?', options: ids.map((v) => ({ v, label: v })) } }; }
    const m = mediaWrite('video', bag); if (!m.ok) return { ops: [], errors: [m.why] };
    return { ops: [OP.set(id, 'video', m.value)], errors: [] };
  }
  if (name === 'Annotation') { const type = String(value ?? '').trim(); if (!type) return { ops: [], errors: ['an annotation needs a type name'] }; if (c[type] != null) return { ops: [], errors: [`${id} already has ${type}`] };
    if (!type.split(':')[0].includes('/') && !registered(type.split(':')[0])) return { ops: [], errors: [type === 'physics-area' ? "'physics-area' is called physics-volume" : `'${type}' isn't a registered component: a component of your own carries a namespace, e.g. local/${type}`] };
    return { ops: [OP.set(id, type, {})], errors: [] }; }
  return { ops: [], errors: [`${name}: added by a gesture, not a value (${WIRE_BLOCKED[name]?.(new Set()) ?? 'see its card'})`] };
}

/** What removing one component instance writes. When another component
 *  needs it (NEEDS) nothing is sent: the result names the dependants in a
 *  `confirm`, and removing again with value "both" removes them too, in the
 *  same step. */
export function removeOps(ent, id, key, value) {
  ent = recordOf(ent, id);
  const c = recordComponents(ent);
  if (c[key] != null) {
    const after = Object.fromEntries(Object.entries(ent).filter(([k]) => k !== key));
    const deps = componentsOf(ent).components.filter((inst) => inst.key != null && inst.key !== key
      && (RECORDS[inst.type]?.needs ?? []).some((n) => needMet(n, ent) && !needMet(n, after)));
    if (deps.length) {
      const what = componentsOf(ent).components.find((inst) => inst.key === key)?.type ?? key;
      if (value !== 'both') return { ops: [], errors: [], confirm: { key, type: what, dependants: deps.map((d) => ({ type: d.type, key: d.key })),
        prompt: `${deps.map((d) => d.type).join(' and ')} need${deps.length > 1 ? '' : 's'} this ${what} — remove ${deps.length > 1 ? 'them' : 'both'}?`, both: 'both' } };
      const ops = [];
      for (const d of deps) { const r = removeOwnOps(ent, id, d.key); if (r.errors.length) return r; ops.push(...r.ops); }
      const own = removeOwnOps(ent, id, key);
      return own.errors.length ? own : { ops: [...ops, ...own.ops], errors: [] };
    }
  }
  return removeOwnOps(ent, id, key);
}
function removeOwnOps(ent, id, key) {
  const c = recordComponents(ent);
  if (key === 'motion' && c.motion) return { ops: [OP.unset(id, 'motion')], errors: [] };
  if (key === 'openable' && c.openable != null && isObj(c.reactions)) {
    const keep = Object.fromEntries(Object.entries(c.reactions).filter(([, h]) => !((h?.kind === 'toggle' && (h.component ?? 'openable') === 'openable') || (h?.kind === 'set' && h.component === 'openable'))));
    const rx = Object.keys(keep).length === Object.keys(c.reactions).length ? [] : [Object.keys(keep).length ? OP.set(id, 'reactions', keep) : OP.unset(id, 'reactions')];
    return { ops: [...rx, OP.unset(id, 'openable')], errors: [] };
  }
  if (key === 'captions') return { ops: [], errors: ['captions are written by the caption verb only'] };
  if (c[key] != null) return { ops: [OP.unset(id, key)], errors: [] };
  return { ops: [], errors: [`${id} has no component at ${key}`] };
}

/** What a viewport gesture (the gizmo) commits, as edits for editOps: the
 *  realized object's pose → the fields this thing HAS. mode 'move' sends the
 *  position, 'scale' the scale, 'rotate' the orientation: a full q
 *  (rot.qx…qw, normalized by editOps) — except a pure turn about +Y on a
 *  yaw-only thing, which stays a heading (pos.yaw, degrees) so its history
 *  keeps its bytes. */
export function poseEdits(ent, id, mode, { pos, q, scale } = {}, live = {}) {
  ent = recordOf(ent, id);
  const sc = inspectSchema(ent, id, live);
  const out = {};
  if (mode === 'move' && pos) ['x', 'y', 'z'].forEach((k, i) => { if (fieldAt(sc, `pos.${k}`)) out[`pos.${k}`] = +(+pos[i]).toFixed(3); });
  if (mode === 'scale' && scale != null && fieldAt(sc, 'pos.sx')) scale3(scale).forEach((v, i) => { out[`pos.s${'xyz'[i]}`] = +(+v).toFixed(3); });
  else if (mode === 'scale' && scale != null && fieldAt(sc, 'pos.scale')) out['pos.scale'] = +(+scale3(scale)[1]).toFixed(3);
  if (mode === 'rotate' && q && fieldAt(sc, 'rot.qw')) {
    const n = qNorm(q);
    if (n && !ent.q && Math.abs(n[0]) < 1e-9 && Math.abs(n[2]) < 1e-9) out['pos.yaw'] = qHeading(n) * R2D;
    else if (n) ['x', 'y', 'z', 'w'].forEach((a, i) => { out[`rot.q${a}`] = n[i]; });
  }
  return out;
}

/** The channel box: every num in the schema, flat, with dotted addresses. */
export function channels(schema) {
  const out = [];
  for (const g of schema.groups) for (const f of g.fields) if (f.t === 'num') out.push({ ...f, key: `${g.group}.${f.k}`, group: g.group });
  return out;
}

export function fieldAt(schema, key) {
  const dot = key.indexOf('.');
  if (dot < 0) return null;
  const g = schema.groups.find((x) => x.group === key.slice(0, dot));
  return g ? (g.fields.find((f) => f.k === key.slice(dot + 1)) ?? null) : null;
}

/** Turn edits into the fewest authority ops that commit them (one gesture = one batch = one act). Numbers may be
 *  relative expressions; a number is written as typed, or refused (nothing written) where the authority's range refuses it:
 *  a row's min/max bound its slider, never the value. Disabled fields refuse. Pure: never sends, never mutates `ent`. */
// a view record as the fold holds it, for shared/protocol/objects.js originPlan: its local transform and its components
const foldish = (v, world) => { const L = localOf(v, world); const s = Array.isArray(v.scale3) ? v.scale3 : [v.scale ?? 1, v.scale ?? 1, v.scale ?? 1];
  return { ...recordComponents(v), ...(v.model ? { model: v.model } : {}), transform: { pos: L.pos, q: L.q ?? qFromYaw(L.yaw), scale: s }, ...(v.parent ? { parent: v.parent } : {}) }; };
export function editOps(ent, id, edits, live = {}) {
  ent = recordOf(ent, id); const socks = socketsOf(id, live);
  const schema = inspectSchema(ent, id, live);
  const errors = [];
  const ops = [];
  const c = recordComponents(ent);
  let place = null;
  let viewOrder;
  const L = localOf(ent, live.world ?? null);
  const pv = L.mounted ? { ...ent, pos: L.pos, q: L.q ?? undefined, yaw: L.yaw } : ent;
  let moved = false;
  let posTyped = false;
  let parented = null;
  const basePlace = () => (place ??= { id, pos: [...(pv.pos ?? [0, 0, 0])],
    ...(pv.q ? { q: [...pv.q] } : {}), yaw: pv.yaw ?? 0, scale: entScale(ent) ?? 1 });
  const rotSet = {};
  const quatSet = {};
  let headingSet = false;
  let euler = null;
  const asks = [];
  const comps = new Map();
  const motions = new Map();
  const flagsComp = (type, data) => comps.set(type, data);
  const bags = new Map();
  const bag = (type, fresh) => {
    if (!bags.has(type)) {
      const next = c[type] && typeof c[type] === 'object' ? { ...c[type] } : fresh();
      for (const k of Object.keys(SPEC[type]?.dropped ?? {})) delete next[k];
      bags.set(type, next);
    }
    return bags.get(type);
  };

  const num = (f, v) => {
    const cur = +f.value;
    let n = parseEntry(v, f.deg ? cur * R2D : cur, { deg: !!f.deg, unit: f.unit });
    if (n == null) { errors.push(f.deg ? `${f.label ?? f.k}: ${JSON.stringify(v)} is not a number of degrees. Type 90, "90°" or "+=15". To give radians, name them: "1.5708rad".`
      : `${f.label ?? f.k}: not a number (${JSON.stringify(v)})`); return null; }
    if (f.deg) n = n / R2D;
    return n;
  };
  const refuseOutOfRange = (comp, path, x, key, deg = false) => {
    const r = SPEC[comp]?.ranges?.[path]; if (!r || r.maxLen !== undefined || r.maxItems !== undefined) return false;
    const bad = Array.isArray(x) ? x.some((n) => typeof n === 'number' && outOfRange(r, n)) : typeof x === 'number' && outOfRange(r, x);
    if (!bad) return false;
    const fmt = deg ? (b) => `${+(b * R2D).toFixed(2)}°` : undefined; const shown = deg && typeof x === 'number' ? `${+(x * R2D).toFixed(2)}°` : JSON.stringify(x);
    errors.push(`${key} is ${shown}; ${Array.isArray(x) ? 'each' : 'it'} must be ${rangeWords(r, fmt)}`);
    return true;
  };
  const bool = (v) => (typeof v === 'string' ? !/^(false|0|no|off)$/i.test(v) : !!v);
  const writeField = (card, k, key, f, raw, next) => {
    const d = fieldOf(card, k); const ui = d?.ui; if (!d || d.path == null || !ui || ui.own || !['num', 'check', 'color', 'enum'].includes(ui.t)) return false;
    let v;
    if (ui.t === 'num') { if (!f) return false; const n = num(f, raw); if (n == null) return true; const dp = ui.wdp ?? DESCRIPTORS[card].writeDp; v = dp == null ? n : round(n, dp); }
    else if (ui.t === 'check') v = bool(raw);
    else if (ui.t === 'color') { const n = typeof raw === 'string' ? parseInt(raw.replace(/^#|^0x/i, ''), 16) : +raw; if (!Number.isInteger(n) || n < 0 || n > 0xffffff) { errors.push(`${key}: a colour 0xRRGGBB`); return true; } v = n; }
    else { if (raw === '' || raw == null) return false; v = String(raw);
      if (ui.closed && f?.options && !f.options.some((o) => o.v === v)) { errors.push(`${key}: one of ${f.options.map((o) => o.v).join(', ')} (got ${JSON.stringify(v)})`); return true; } }
    const w = toWire(card, k, v);
    if (ui.t === 'num' && refuseOutOfRange(DESCRIPTORS[card].key, d.path, w, key, !!ui.deg)) return true;
    if (ui.sparse && v === editorDefault(card, k)) delete next[d.path]; else next[d.path] = w;
    for (const old of ui.clears ?? []) delete next[old];
    return true;
  };

  const plans = [comps, motions, bags];
  const keep = () => ({ errs: errors.length, ops: ops.length, place: structuredClone(place), maps: plans.map((m) => structuredClone([...m])) });
  const undoKey = (was) => {
    ops.length = was.ops; place = was.place;
    plans.forEach((m, i) => { m.clear(); for (const [k, v] of was.maps[i]) m.set(k, v); });
  };
  for (const [key, raw] of Object.entries(edits ?? {})) {
    const was = keep();
    editKey(key, raw);
    if (errors.length > was.errs) undoKey(was);
  }
  function editKey(key, raw) {
    const f = fieldAt(schema, key);
    const dot = key.indexOf('.'); const group = key.slice(0, dot); const k = key.slice(dot + 1);
    if (group === 'remove' && k === 'sockets') { ops.push(...socks.map((x) => OP.remove(x.id))); return; }
    if (group === 'add' || group === 'remove') {
      const r = group === 'add' ? addOps(ent, id, k, raw, live) : removeOps(ent, id, k, raw);
      errors.push(...r.errors); ops.push(...r.ops);
      if (r.choice) asks.push({ kind: 'choice', ...r.choice, key });
      if (r.confirm) asks.push({ kind: 'confirm', ...r.confirm, comp: r.confirm.key, key });
      return;
    }
    const known = f || group === 'parent' || (group === 'pivot' && ['x', 'y', 'z', 'centre', 'base', 'reset'].includes(k)) || (group === 'comp' && k) || (group === 'sockets' && (k === 'del' || k.includes('|')))
      || ((group === 'picture' || group === 'decal' || group === 'sound' || group === 'video') && !['upload'].includes(k)) || (group === 'light' && isObj(c.light) && !!fieldOf('Light', k));
    if (key === 'flags.guard') { errors.push('flags.guard: the guard flag no longer exists: when an old world is translated, each guard is merged into `lock`. To protect a thing now, set flags.lock (PROTOCOL §7 Locks)'); return; }
    if (!known) { errors.push(`${key}: no such field on ${id}`); return; }
    if (f?.disabled) { errors.push(`${key}: ${f.hint ?? 'read-only'}`); return; }
    if (f?.client) { errors.push(`${key}: a viewport gesture, not a value — set the fields it would have set`); return; }
    switch (group) {
      case 'pos': {
        basePlace();
        const n = num(f, raw); if (n == null) break;
        // a bare heading: the fold turns the thing about +Y keeping its tilt
        // (PROTOCOL §9.1) — so it must travel WITHOUT q, which would win
        if (k === 'yaw') { place.yaw = round(n, 4); delete place.q; headingSet = true; moved = true; }
        else if (k === 'scale') place.scale = round(n);
        else if (k === 'sx' || k === 'sy' || k === 'sz') { const v = [...scale3(place.scale)]; v['xyz'.indexOf(k[1])] = round(n); place.scale = scaleWire(v); }
        else { place.pos['xyz'.indexOf(k)] = round(n); moved = true; posTyped = true; }
        break;
      }
      case 'parent': {
        if (k !== 'to' && k !== 'unparent') { errors.push(`${key}: no such field`); break; }
        if (!live.world) { errors.push(`${key}: parenting needs the world's records (live.world)`); break; }
        if (parented) { errors.push(`${key}: one parent edit at a time`); break; }
        const r = parentOps(live.world, id, k === 'unparent' ? null : raw);
        errors.push(...r.errors);
        if (!r.errors.length) parented = r;
        break;
      }
      case 'rot': {
        if (k === 'order') {
          if (!ROT_MODES.includes(raw)) { errors.push(`rot.order: one of ${ROT_MODES.join(' ')}`); break; }
          if (raw !== rotOrderOf(live)) viewOrder = raw;
          break;
        }
        const n = num(f, raw); if (n == null) break;
        if (k.startsWith('q')) quatSet['xyzw'.indexOf(k[1])] = n;
        else rotSet['xyz'.indexOf(k)] = n;
        moved = true;
        break;
      }
      case 'flags': {
        if (k === 'lock') flagsComp('lock', bool(raw) ? true : null);
        else if (k === 'hidden') flagsComp('hidden', bool(raw) ? true : null);
        else if (k === 'clickthrough') flagsComp('clickthrough', bool(raw) ? true : null);
        else if (k === 'disabled') flagsComp('disabled', bool(raw) ? true : null);
        else if (k === 'layer') { const v = String(raw ?? 'auto'); if (v !== 'auto' && !LAYERS.includes(v)) { errors.push(`flags.layer: one of auto, ${LAYERS.join(', ')}`); break; } flagsComp(LAYER_KEY, v === 'auto' ? null : v); }
        else if (k === 'label') { const s = String(raw ?? '').trim(); if (graphemes(s) > SPEC.label.maxLen) errors.push(`label: ${graphemes(s)} characters; at most ${SPEC.label.maxLen}`); else flagsComp('label', s || null); }
        else if (k === 'description') { const s = String(raw ?? '').trim(); if (graphemes(s) > SPEC.description.maxLen) errors.push(`description: ${graphemes(s)} characters; at most ${SPEC.description.maxLen}`); else flagsComp('description', s || null); }
        break;
      }
      case 'light': {
        const b = bag('light', () => ({}));
        // a field the kind after this edit reads, though the kind now doesn't show it (angle with kind: spot in one edit), is written
        // from its own row; one it doesn't read is refused, never written silently
        const was = lightOf({ light: c.light })?.kind ?? 'point', after = String(edits?.['light.kind'] ?? was);
        if (!f && fieldOf('Light', k) && Object.hasOwn(LIGHT_READS, after) && !lightReads(after, k)) { errors.push(`${key}: a ${after} light doesn't use ${k}. Only a ${lightReaders(k)} light does. To change the kind of light, set light.kind in the same edit`); break; }
        if (k === 'cookie') { const v = String(raw ?? '').trim(); if (v) b.cookie = v; else delete b.cookie; const bad = v ? compRefusal('light', b, ent) : null; if (bad) errors.push(`${key}: ${bad}`); break; }
        if (!writeField('Light', k, key, f ?? (isObj(c.light) && fieldOf('Light', k) ? rowOf('Light', k, b) : null), raw, b)) { errors.push(`${key}: no such field`); break; }
        // a light that takes the sky's sun starts coloured by the sky; an older one's colour was picked with the sun where it stands, and is left
        if (k === 'skyMode' && b.skyMode === 'light-and-sky' && b.atmosphere === undefined && lightOf({ light: c.light })?.skyMode !== 'light-and-sky') b.atmosphere = true;
        // a new kind takes its own default brightness (a lamp's 25.93 cd would be ten noon suns), unless this edit sets one
        if (k === 'kind' && b.kind !== was && !('light.intensity' in (edits ?? {}))) b.intensity = lightDefault(b.kind).intensity;
        break;
      }
      case 'zone': {
        const b = bag('zone', () => ({ shape: 'box', size: [...ROOM_BOX] }));
        if (/^size\.[xyz]$/.test(k)) { const n = num(f, raw); if (n == null || refuseOutOfRange('zone', 'size', +n.toFixed(3), key)) break;
          b.size = [...(Array.isArray(b.size) && b.size.length === 3 ? b.size : ROOM_BOX)]; b.size['xyz'.indexOf(k.slice(-1))] = +n.toFixed(3); break; }
        if (k === 'shape') { const ok = zoneShapes(c); if (!ok.includes(raw)) { errors.push(`zone.shape: one of ${ok.join(', ')}${ok.length === 1 ? ' (an effect on it reads a box)' : ''}`); break; }
          b.shape = raw;
          if (raw === 'box') { delete b.radius; delete b.height; if (!Array.isArray(b.size)) b.size = [...ROOM_BOX]; }
          else { delete b.size; if (!(b.radius > 0)) b.radius = 1; if (raw === 'sphere') delete b.height; else if (!(b.height > 0)) b.height = 2; }
          break; }
        if (!writeField('Zone', k, key, f, raw, b)) errors.push(`${key}: no such field`);
        break;
      }
      case 'gi': {
        const b = bag('gi-volume', () => ({}));
        if (k === 'bounces') { const n = num(f, raw); if (n == null || refuseOutOfRange('gi-volume', 'bounces', n, key)) break; b.bounces = Math.round(n); break; }
        if (!writeField('GiVolume', k, key, f, raw, b)) errors.push(`${key}: no such field`);
        break;
      }
      case 'mesh': {
        if (k === 'shape') { if (!MESH_SHAPES.includes(raw)) { errors.push(`mesh.shape: one of ${MESH_SHAPES.join(', ')}`); break; } writeField('Mesh', k, key, f, raw, bag('mesh', () => ({ shape: 'box', size: [1, 1, 1] }))); }
        else if (/^size\.[xyz]$/.test(k)) { const n = num(f, raw); if (n == null || refuseOutOfRange('mesh', 'size', +n.toFixed(3), key)) break; const b = bag('mesh', () => ({ shape: 'box', size: [1, 1, 1] })); b.size = [...(Array.isArray(b.size) && b.size.length === 3 ? b.size : [1, 1, 1])]; b.size['xyz'.indexOf(k.slice(5))] = +n.toFixed(3); }
        break;
      }
      case 'motion': {
        const bar = k.indexOf('|');
        const mkey = bar < 0 ? 'motion' : `motion:${k.slice(0, bar)}`;
        const param = bar < 0 ? k : k.slice(bar + 1);
        const prev = c[mkey]; if (!prev) { errors.push(`${key}: no ${mkey} on ${id}`); break; }
        if (param === 'rest') { motions.set(mkey, null); break; }
        const next = motions.get(mkey) ?? { ...prev };
        if (param === 'axis') { const a = axisWrite(raw); if (a == null) { errors.push(`${key}: axis must be one of ${Object.keys(AXES).join(' ')} or [x, y, z]`); break; } next.axis = a; }
        else if (param === 'type') {
          if (!MOTION_TYPES.includes(raw)) { errors.push(`${key}: type must be one of ${MOTION_TYPES.join(' ')}`); break; }
          if (next.type === raw) break;
          for (const p of Object.keys(next)) if (!['type', 'axis', 'pivot', 'phase', 't0', 'part', 'node'].includes(p)) delete next[p];
          next.type = raw;
          if (raw === 'path') { delete next.t0; if (!Array.isArray(next.points) && motionNode(mkey, next) == null) next.points = pathPoints(ent); }
        }
        else if (!writeField(MOTION_CARD[prev?.type] ?? 'Spin', param, key, f, raw, next)) { errors.push(`${key}: no such field`); break; }
        motions.set(mkey, next);
        break;
      }
      case 'sockets': HAND.Sockets.write({ id, k, raw, socks, ops, errors }); break;
      case 'openable': {
        const next = comps.get('openable') ?? JSON.parse(JSON.stringify(c.openable ?? {}));
        if (k === 'hingeL' || k === 'hingeR') { const box = live.box; if (!Array.isArray(box)) { errors.push(`${key}: its box isn't known yet`); break; }
          const at = [round(k === 'hingeL' ? box[0][0] : box[1][0], 4), round(box[0][1], 4), round((box[0][2] + box[1][2]) / 2, 4)];
          const W = live.world ?? {}, o = live.objects ? OP.setOrigin(id, foldish(ent, W), Object.keys(W).filter((x) => W[x]?.parent?.to === id).map((x) => [x, foldish(W[x], W)]), at) : {};
          if (o.request) ops.push(o.request); else comps.set('pivot', { pos: at });   // a world without objects, or what the origin can't carry yet, keeps a pivot
          break; }
        if (k === 'by') { if (raw === 'slide') { delete next.angle; delete next.axis; next.slide = Array.isArray(next.slide) ? next.slide : [0.9, 0, 0]; } else if (raw === 'turn') { delete next.slide; next.angle = Number.isFinite(next.angle) ? next.angle : round(Math.PI / 2, 6); } else { errors.push(`${key}: turn or slide`); break; } }
        else if (k === 'axis') { const a = axisWrite(raw); if (a == null || (typeof a === 'string' && !POSITIVE_AXES[a])) { errors.push(`${key}: axis must be x, y, z or [x, y, z]`); break; } next.axis = a; }
        else if (k.startsWith('slide|')) { const n = num(f, raw); if (n == null) break; next.slide = [...(Array.isArray(next.slide) ? next.slide : [0, 0, 0])]; next.slide[+k.slice(6)] = round(n, 4); }
        else if (!writeField('Openable', k, key, f, raw, next)) { errors.push(`${key}: no such field`); break; }
        comps.set('openable', next);
        break;
      }
      case 'hmat': HAND.Material.write({ k, raw, c, comps, errors, ops, live }); break;
      case 'ashader': HAND.Shader.write({ k, raw, c, comps, errors, ops, live }); break;
      case 'ainst': HAND.Instances.write({ k, errors, ops, live }); break;
      case 'home': {
        const next = comps.get('home') ?? JSON.parse(JSON.stringify(c.home ?? {}));
        const n = num(f, raw); if (n == null) break;
        if (k.startsWith('pos.')) { next.pos = [...(next.pos ?? [0, 0, 0])]; next.pos['xyz'.indexOf(k[4])] = round(n, 4); }
        else if (k === 'turn') { const a = n * Math.PI / 360; next.q = [0, round(Math.sin(a), 6), 0, round(Math.cos(a), 6)]; }
        else if (k === 'scale') next.scale = [n, n, n].map((x) => round(x, 4));   // the registry's: three numbers
        else if (k.startsWith('scale.')) { const s3 = Array.isArray(next.scale) ? [...next.scale] : [next.scale ?? 1, next.scale ?? 1, next.scale ?? 1]; s3['xyz'.indexOf(k[6])] = round(n, 4); next.scale = s3; }
        else { errors.push(`${key}: no such field`); break; }
        comps.set('home', next);
        break;
      }
      case 'physics': {
        const next = comps.get('physics') ?? JSON.parse(JSON.stringify(c.physics ?? {}));
        if (k === 'kind' || k === 'who') next[k] = String(raw);
        else if (k === 'mass' || k === 'density') {
          const t = String(raw ?? '').trim(); if (!t) { delete next[k]; }
          else { const n = Number(t); const r = SPEC.physics.ranges[k];
            if (!Number.isFinite(n) || outOfRange(r, n)) { errors.push(`physics.${k}: a number ${rangeWords(r)}, or blank`); break; }
            next[k] = round(n, 4); } }
        else if (SPEC.physics.reservedFields.includes(k)) { errors.push(`physics.${k} is reserved: no engine here reads it yet`); break; }
        else { errors.push(`${key}: no such field`); break; }
        comps.set('physics', next);
        break;
      }
      case 'grabbable': HAND.Grabbable.write({ k, key, f, raw, c, comps, errors, writeField }); break;
      case 'particles': {
        if (k === 'out') { comps.set('particles', null); break; }
        const next = modernize(comps.get('particles') ?? { ...c.particles });
        if (k.startsWith('param|')) { const name = k.slice(6); const v = f?.t === 'num' ? num(f, raw) : f?.t === 'check' ? bool(raw) : f?.t === 'color' ? (typeof raw === 'string' ? parseInt(raw.replace(/^#|^0x/i, ''), 16) : +raw) : String(raw ?? '').trim();
          if (v == null || v === '') { const { [name]: _, ...rest } = next.params ?? {}; if (Object.keys(rest).length) next.params = rest; else delete next.params; }
          else next.params = { ...(next.params ?? {}), [name]: f?.t === 'num' ? round(v) : v }; }
        else if (k === 'part') { const v = String(raw ?? '').trim(); if (v) next.part = v; else delete next.part; }
        else if (k === 'effect') { if (String(raw) !== next.effect && String(raw) !== essentialNameOf(next.effect)) { next.effect = String(raw); delete next.params; } }
        else if (!writeField('Particles', k, key, f, raw, next)) { errors.push(`${key}: no such field`); break; }
        const doc = effectFor(next.effect, live.effects ?? (() => null)); const bad = doc || ESSENTIAL_NAMES.includes(next.effect) || !effectBlobName(next.effect) ? instanceProblem(next, doc, { allowAt: unchangedStoredAt(next, c.particles) }) : null;
        if (bad) { errors.push(`particles.${k}: ${bad}`); break; }
        comps.set('particles', next);
        break;
      }
      case 'picture': {
        if (k === 'down') { bags.set('picture', null); break; }
        const b = bag('picture', () => ({})); if (!b) { errors.push('picture: taken down in this same edit'); break; }
        if (!['src', 'description', 'lit', 'width'].includes(k)) { errors.push(`${key}: no such field`); break; }
        if (writeField('Picture', k, key, f, raw, b)) break;
        if (k === 'width') { const n = num({ value: b.width ?? 1 }, raw); if (n == null || refuseOutOfRange('picture', 'width', round(n), key)) break; b.width = round(n); }
        else { const v = String(raw ?? '').trim(); if (v) b[k] = v; else if (k === 'description') delete b[k]; else b[k] = v; }
        break;
      }
      case 'decal': {
        const b = bag('decal', () => ({}));
        if (/^size\.[xyz]$/.test(k)) { const n = num(f, raw); if (n == null || refuseOutOfRange('decal', 'size', +n.toFixed(3), key)) break; b.size = decalOf({ ...b, texture: 'store/images/x.png' }).size; b.size['xyz'.indexOf(k.slice(5))] = +n.toFixed(3); break; }
        if (writeField('Decal', k, key, f, raw, b)) break;
        if (k !== 'texture' && k !== 'description') { errors.push(`${key}: no such field`); break; }
        const v = String(raw ?? '').trim(); if (v || k === 'texture') b[k] = v; else delete b[k];
        break;
      }
      case 'sound': {
        if (k === 'silence') { bags.set('sound', null); break; }
        if (k === 'rings') {
          const rx = { ...(comps.get('reactions') ?? (isObj(c.reactions) ? c.reactions : {})) };
          if (bool(raw)) { if (!Object.values(rx).some((h) => h?.kind === 'play')) rx[rx.ring ? 'play' : 'ring'] = { kind: 'play' }; }
          else for (const [a, h] of Object.entries(rx)) if (h?.kind === 'play') delete rx[a];
          comps.set('reactions', Object.keys(rx).length ? rx : null); break; }
        const b = bag('sound', () => ({ playing: true, loop: true, volume: 0.8, radius: 12 })); if (!b) { errors.push('sound: silenced in this same edit'); break; }
        if (k === 'play') { b.playing = true; delete b.t0; }
        else if (k === 'pause') { b.playing = false; }
        else if (writeField('Sound', k, key, f, raw, b)) { }
        else if (['volume', 'radius', 'near', 'pitch'].includes(k)) { const was = { volume: 0.8, radius: 12, near: 1.5, pitch: 1 }[k];
          const n = num({ value: b[k] ?? was }, raw); if (n == null || refuseOutOfRange('sound', k, round(n), key)) break; b[k] = round(n); }
        else if (k === 'src' || k === 'description') { const v = String(raw ?? '').trim(); if (v) b[k] = v; else if (k === 'description') delete b.description; else b[k] = v; }
        else errors.push(`${key}: no such field`);
        break;
      }
      case 'video': {
        if (k === 'off') { bags.set('video', null); break; }
        const b = bag('video', () => ({})); if (!b) { errors.push('video: taken down in this same edit'); break; }
        if (writeField('Video', k, key, f, raw, b)) { /* written */ }
        else if (['volume', 'radius', 'near', 'width'].includes(k)) { const was = { volume: 0.8, radius: 12, near: 1.5, width: 4 }[k];
          const n = num({ value: b[k] ?? was }, raw); if (n == null || refuseOutOfRange('video', k, round(n), key)) break; b[k] = round(n); }
        else if (k === 'source' || k === 'description' || k === 'lit') { const v = String(raw ?? '').trim(); if (v) b[k] = v; else if (k === 'description') delete b.description; else b[k] = v; }
        else errors.push(`${key}: no such field`);
        break;
      }
      case 'collider': {
        if (!['shape', 'layer', 'mask'].includes(k)) { errors.push(`${key}: no such field`); break; }
        const why = k === 'shape' ? compRefusal('collider', { shape: raw }) : null;
        if (why) { errors.push(`collider: ${why}`); break; }
        const v = k === 'shape' ? raw : (Array.isArray(raw) ? raw : String(raw ?? '').split(/[\s,]+/).filter(Boolean)).map((x) => (/^\d+$/.test(x) ? +x : x));
        const next = { ...(comps.get('collider') ?? (isObj(c.collider) ? c.collider : {})), [k]: v };
        if (k !== 'shape' && !v.length) delete next[k];
        comps.set('collider', next);
        break;
      }
      case 'pivot': {
        const cur = [...((comps.get('pivot') ?? c.pivot)?.pos ?? [0, 0, 0])];
        const box = live.box;
        if (k === 'reset') { comps.set('pivot', null); break; }
        if (k === 'centre' || k === 'base') {
          if (!box) { errors.push(`${key}: its model hasn't been measured yet`); break; }
          const mid = [0, 1, 2].map((i) => round((box[0][i] + box[1][i]) / 2, 4));
          comps.set('pivot', { pos: k === 'base' ? [mid[0], round(box[0][1], 4), mid[2]] : mid }); break;
        }
        const n = f ? num(f, raw) : (Number.isFinite(+raw) ? +raw : (errors.push(`${key}: not a number (${JSON.stringify(raw)})`), null)); if (n == null) break;
        cur['xyz'.indexOf(k)] = round(n, 4); comps.set('pivot', { pos: cur }); break;
      }
      case 'look-at': {
        const bar = k.lastIndexOf('|'); const part = bar >= 0 ? k.slice(0, bar) : null; const fk = bar >= 0 ? k.slice(bar + 1) : k;
        const ck = part ? `look-at:${part}` : 'look-at';
        const next = { ...(comps.get(ck) ?? (isObj(c[ck]) ? c[ck] : {})) };
        if (fk === 'target' || fk === 'target@') { if (raw == null || raw === '') { if (fk === 'target') { comps.set(ck, null); break; } else break; } next.target = String(raw); }
        else if ((fk === 'forward' || fk === 'up') && typeof raw === 'string' && raw.startsWith('[')) { let v; try { v = JSON.parse(raw); } catch {} if (!Array.isArray(v)) { errors.push(`${key}: x, y, z or [x, y, z]`); break; } next[fk] = v; }
        else if (writeField('LookAt', fk, key, f, raw, next)) { }
        else if (fk === 'up') next.up = String(raw);
        else if (fk === 'speed' || fk === 'range') { const n = num({ value: next[fk] ?? (fk === 'speed' ? 240 : 12) }, raw); if (n == null || refuseOutOfRange('look-at', fk, round(n), key)) break; next[fk] = round(n); }
        else { errors.push(`${key}: no such field`); break; }
        comps.set(ck, next); break;
      }
      case 'story': case 'text': {
        const next = { ...(comps.get(group) ?? (isObj(c[group]) ? c[group] : {})) };
        if (group === 'story' && k === 'marks') { const ids = String(raw ?? '').split(/[\s,]+/).filter(Boolean); if (ids.length) next.marks = ids; else delete next.marks; }
        else if (k === 'title' || k === 'text') next[k] = String(raw ?? '');
        else if (group === 'text' && k === 'plate') { if (bool(raw)) next.background = Number.isInteger(next.background) ? next.background : 0x202020; else delete next.background; }
        else if (group === 'text' && writeField('Text', k, key, f, raw, next)) { }
        else { errors.push(`${key}: no such field`); break; }
        const lim = SPEC[group].ranges; for (const [fk, r] of Object.entries(lim)) if (typeof next[fk] === 'string' && r.maxLen && graphemes(next[fk]) > r.maxLen) errors.push(`${group}.${fk}: ${graphemes(next[fk])} characters; at most ${r.maxLen}`);
        comps.set(group, next); break;
      }
      case 'script': {
        if (!isObj(c[`script:${k}`])) { errors.push(`${key}: no script:${k} on ${id}`); break; }
        ops.push(OP.set(id, `script:${k}`, { paused: bool(raw) }, { merge: true }));
        break;
      }
      case 'comp': {
        if (k === '+') { const type = String(raw ?? '').trim(); if (!type) break;
          const rec = Object.keys(RECORDS).find((n) => n.toLowerCase() === type.toLowerCase().replace(/[-_ ]/g, ''));
          if (rec && !RECORDS[rec].world && !RECORDS[rec].readOnly) { const r = addOps(ent, id, rec, undefined, live); errors.push(...r.errors); ops.push(...r.ops); if (r.choice) asks.push({ kind: 'choice', ...r.choice, key: `add.${rec}` }); break; }
          if (!/^([a-z0-9.-]+\/)?[a-z][a-z0-9-]*$/.test(type)) { errors.push(`comp.+: '${type}' isn't a component name (lowercase a–z, 0–9 and '-'; one of your own carries a namespace, e.g. 'example.org/${type.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}'); Add Component's names are ${Object.keys(RECORDS).filter((n) => !RECORDS[n].world).join(', ')}`); break; }
          if (c[type] != null) { errors.push(`${id} already has ${type}`); break; } comps.set(type, {}); break; }
        if (raw == null || raw === '') { comps.set(k, null); break; }
        let data = raw;
        if (typeof raw === 'string') { try { data = JSON.parse(raw); } catch (e) { errors.push(`comp.${k}: not valid JSON (${e.message})`); break; } }
        if ((k === 'light' || k === 'collider') && compRefusal(k, data, ent)) { errors.push(`comp.${k}: ${compRefusal(k, data, ent)}`); break; }
        if (k === 'grabbable' && data != null) { const bad = checkGrabbable(data); if (bad) { errors.push(`comp.grabbable: ${bad.reason}`); break; } }
        if (k === INSTANCES && data != null && !countInstances(data)) { errors.push(`comp.${k}: ${INSTANCES_NOTHING}`); break; }
        if ((k === SHADER_KEY || k.startsWith(`${SHADER_KEY}:`)) && data != null) { const r = compileShader(data?.code); if (!r.ok) { errors.push(`comp.${k}: its code: line ${r.error.line}, column ${r.error.col}: ${r.error.message}`); break; } }
        if ((k === 'picture' || k === 'sound' || k === 'video') && data != null) {
          const m = mediaWrite(k, data);
          if (!m.ok) { errors.push(m.why); break; }
          data = m.value;
        }
        comps.set(k, data);
        break;
      }
      default: errors.push(`${key}: no such group`);
    }
  }
  if (Object.keys(quatSet).length || Object.keys(rotSet).length) {
    basePlace();
    const q0 = headingSet ? qWithHeading(pv.q ?? qFromYaw(pv.yaw ?? 0), place.yaw) : (pv.q ?? qFromYaw(pv.yaw ?? 0));
    const order = rotOrderOf(live);
    if (Object.keys(quatSet).length) {
      const qn = qNorm(q0.map((v, i) => (quatSet[i] ?? v)));
      if (!qn) { errors.push('rot: a quaternion of zero length is no orientation'); place = null; }
      else { place.q = qn; place.yaw = qHeading(qn); }
    } else if (!pv.q && !headingSet) {
      const e = [0, pv.yaw ?? 0, 0];
      for (const [i, v] of Object.entries(rotSet)) e[+i] = v;
      if (e[0] === 0 && e[2] === 0) place.yaw = round(e[1], 4);
      else { const q = qFromEuler(e, order); place.q = q; place.yaw = qHeading(q); euler = { order, e, q }; }
    } else {
      const { e } = eulerFromQ(place.q ?? q0, order, headingSet ? uprightHint({ q: q0, yaw: place.yaw }) : live.euler ?? uprightHint(pv));
      for (const [i, v] of Object.entries(rotSet)) e[+i] = v;
      const q = qFromEuler(e, order);
      place.q = q; place.yaw = qHeading(q); euler = { order, e, q };
    }
  }
  for (const [type, b] of bags) {
    if (b === null) { comps.set(type, null); continue; }
    if (type === 'light') { const why = compRefusal('light', b, ent); if (why) errors.push(`light: ${why}`); else comps.set('light', b); continue; }   // the door's resolve drops what the kind doesn't read
    if (type === 'mesh') { const why = compRefusal('mesh', b, ent); if (why) errors.push(`mesh: ${why}`); else comps.set('mesh', b); continue; }
    if (type === 'zone' || type === 'gi-volume') { comps.set(type, b); continue; }
    const m = mediaWrite(type, b);
    if (!m.ok) { errors.push(m.why); continue; }
    comps.set(type, m.value);
  }
  const pivp = Array.isArray(c.pivot?.pos) && c.pivot.pos.length === 3 ? c.pivot.pos : null;
  if (place && pivp && !posTyped) {
    const q0 = qNorm(pv.q) ?? qFromYaw(pv.yaw ?? 0); const q1 = qNorm(place.q) ?? (headingSet && pv.q ? qWithHeading(pv.q, place.yaw) : qFromYaw(place.yaw ?? 0));
    const s0 = scale3(entScale(ent) ?? 1), s1 = scale3(place.scale ?? 1);
    const before = qRotate(q0, pivp.map((v, i) => v * s0[i])), after = qRotate(q1, pivp.map((v, i) => v * s1[i]));
    const d = before.map((v, i) => v - after[i]);
    if (d.some((v) => Math.abs(v) > 1e-9)) { place.pos = place.pos.map((v, i) => round(v + d[i])); moved = true; }
  }
  if (parented && place) { errors.push('parent: a parent edit goes alone — move it before or after, not in the same edit'); place = null; parented = null; }
  if (parented) ops.push(...parented.ops);
  if (place) ops.push(OP.set(id, 'transform', OP.transformOf(pv, { pos: place.pos, ...(place.q ? { q: place.q } : place.yaw != null ? { yaw: place.yaw } : {}), scale: place.scale })));
  for (const [mkey, next] of motions) ops.push(next ? OP.set(id, mkey, next) : OP.unset(id, mkey));
  for (const [type, data] of comps) {
    if (data == null) { if (c[type] != null) ops.push(OP.unset(id, type)); } else ops.push(OP.set(id, type, type === 'lock' ? true : data)); }
  return { ops, errors, ...(euler ? { euler } : {}), ...(asks.length ? { asks } : {}), ...(viewOrder ? { rotOrder: viewOrder } : {}) };
}

/** The schema as it is read and typed: a degree row's (deg: true) numbers are radians inside the schema, as the wire keeps
 *  them, and here they are degrees, with unit '°' ('°/s' for a rate; its step already is). What the inspect tool's json shows, so a value
 *  read from it can be written back with edit unchanged. */
export function faceSchema(schema) {
  const face = (f) => {
    if (!f?.deg) return f;
    const o = { ...f, unit: f.rate ? '°/s' : '°' };
    for (const k of ['value', 'def', 'min', 'max', 'softMin', 'softMax']) if (typeof f[k] === 'number') o[k] = +(f[k] * R2D).toFixed(9);
    return o;
  };
  return { ...schema, groups: schema.groups.map((g) => ({ ...g, fields: g.fields.map(face) })) };
}

export function describeSchema(schema, { verbsHint = true } = {}) {
  const L = [];
  for (const g of schema.groups) {
    if (!g.fields.length) continue;
    L.push(`${g.label ?? g.group} (${g.group}.* → set ${g.types?.join(', ') ?? ({ pos: 'transform', rot: 'transform', parent: 'parent + transform', flags: 'lock / hidden / label', comp: 'the named component' })[g.group] ?? g.group})`);
    for (const f of g.fields) {
      if (f.t === 'btn' || f.t === 'list' || (f.t === 'json' && f.commit)) continue;
      if (f.t === 'info') { if (f.value) L.push(`  ${f.label ? `${f.label}: ` : ''}${f.value}`); continue; }
      const deg = f.rate ? '°/s' : '°';   // a rad/s row reads in degrees per second
      const val = f.t === 'num' || f.t === 'range' ? (f.deg ? `${+(f.value * R2D).toFixed(2)}${deg}` : `${+(+f.value).toFixed(f.dp ?? 2)}${f.unit ? ' ' + f.unit : ''}`)
        : f.t === 'color' ? '0x' + (f.value ?? 0).toString(16).padStart(6, '0')
        : f.t === 'enum' ? `${f.value}  [${f.options.map((o) => o.v).join('|')}]`
        : f.t === 'check' ? (f.value ? 'yes' : 'no')
        : f.t === 'text' ? (f.value === '' ? '—' : String(f.value).slice(0, 120))
        : f.t === 'json' ? String(f.value).replace(/\s+/g, ' ').slice(0, 120)
        : f.t === 'ref' ? (f.value == null ? '— (none)' : String(f.value)) : String(f.value);
      const lv = (x) => (x == null ? '' : f.deg ? `${+(x * R2D).toFixed(2)}${deg}` : x);
      const lim = f.t === 'num' && (f.min != null || f.max != null || f.softMax != null) ? `  (${lv(f.min)}…${lv(f.max ?? f.softMax)}${f.max == null && f.softMax != null ? ' soft' : ''})` : '';
      const ro = f.disabled ? '  [read-only: ' + (f.hint ?? '') + ']' : f.driven ? `  [rest pose — driven by ${f.driven}]` : '';
      L.push(`  ${g.group}.${f.k} = ${val}${lim}${ro}`);
    }
    for (const f of g.fields) if (f.t === 'btn' && !f.client) L.push(`  ${g.group}.${f.k}: action — "${f.label}" (edit with any value)`);
  }
  if (verbsHint) L.push(`edit {id, set: {"pos.x": "+=1", "light.intensity": 24, "flags.lock": true, "comp.recipe": "{...}"}} — relative math (+= -= *= /= and %) works on every number.`);
  return L.join('\n');
}
