import { grassAtWrite } from "../../shared/protocol/assetref.js";
import { eidoHex } from "../../shared/eido.js";
import { COMPONENTS, materialize, LIGHT_READS } from "../../shared/protocol/componentspec.js";
import { partSlot } from "../../shared/protocol/names.js";
import { AXES as AXIS_VECTORS } from "../../shared/axes.js";
import { isSocketC } from "../../shared/protocol/authority/sockets.js";
import { lifter, isLegacyParent } from "./sockets.js";
import { emptyState, applyInPlace } from "../../shared/protocol/fold.js";
import { isObj } from "../../shared/protocol/is.js";
export const OLD_LIGHT_DECAY = 1.7;
export const OLD_LIGHT_INTENSITY = 16;
export { AXIS_VECTORS };
export const OLD_READINGS = Object.freeze({ pendulumPeriod: 3.5, pendulumDamp: 0, pendulumMaxAmp: 1.1, wholePendulumPivot: Object.freeze([0, 2, 0]) });
const isMotionKey = (k) => k === "motion" || k.startsWith("motion:");

/** One motion value in today's spelling (or the same object when nothing changes). */
export function repairMotion(m) {
  if (!isObj(m)) return m;
  let out = m; const edit = () => (out === m ? (out = { ...m }) : out);
  if ("amplitude" in out) { edit(); const v = Number(out.amplitude); if (out.amp == null && Number.isFinite(v)) out.amp = v; delete out.amplitude; }
  if (typeof out.axis === "string" && AXIS_VECTORS[out.axis.toLowerCase()]) { edit(); out.axis = AXIS_VECTORS[out.axis.toLowerCase()].slice(); }
  if (out.type === "pendulum") {
    if (out.period === undefined) { edit(); out.period = OLD_READINGS.pendulumPeriod; }
    if (out.damp === undefined) { edit(); out.damp = OLD_READINGS.pendulumDamp; }
    if (out.maxAmp === undefined) { edit(); out.maxAmp = OLD_READINGS.pendulumMaxAmp; }
  }
  return out;
}

/** A thing's components repaired: {c (a new object when anything changed, else the same), set: [keys written], del: [keys
 *  removed]}. Only this family's names are touched; everything else is passed through as it is. `pathOf(address)` → the
 *  library path an old content address names on this host, or null (absent: models are left as they are). */
export function repairComps(c0, { pathOf = null } = {}) {
  if (!isObj(c0)) return { c: c0, set: [], del: [] };
  const c = { ...c0 }; const set = new Set(), del = new Set();
  const put = (k, v) => { c[k] = v; set.add(k); del.delete(k); };
  const drop = (k) => { delete c[k]; del.add(k); set.delete(k); };
  for (const k of Object.keys(c)) if (k.startsWith("motion:") && isObj(c[k]) && !(typeof c[k].node === "string" && c[k].node)) put(k, { ...c[k], node: k.slice(7) });
  if (isObj(c.motion) && typeof c.motion.part === "string" && c.motion.part) {
    const { part, ...rest } = c.motion; const key = `motion:${partSlot(part)}`;
    const onIt = Object.keys(c).some((k) => k.startsWith("motion:") && isObj(c[k]) && c[k].node === part);
    if (!onIt && !isObj(c[key])) put(key, { ...rest, node: part });
    drop("motion");
  } else if (isObj(c.motion) && "part" in c.motion) { const { part: _p, ...rest } = c.motion; put("motion", rest); }
  for (const k of Object.keys(c)) if (isMotionKey(k) && isObj(c[k])) { const r = repairMotion(c[k]); if (r !== c[k]) put(k, r); }
  if (isObj(c.motion) && "pivot" in c.motion) {
    const { pivot, ...rest } = c.motion; put("motion", rest);
    if (!isObj(c.pivot) && Array.isArray(pivot) && pivot.length === 3 && pivot.every(Number.isFinite)) put("pivot", { pos: pivot.slice() });
  }
  if (isObj(c.motion) && c.motion.type === "pendulum" && !isObj(c.pivot)) put("pivot", { pos: OLD_READINGS.wholePendulumPivot.slice() });
  if (isObj(c.collider) && c.collider.shape === "exact") put("collider", { ...c.collider, shape: "mesh" });
  if (isObj(c.physics)) { let p = c.physics; const edit = () => (p === c.physics ? (p = { ...c.physics }) : p);
    if (p.kind === undefined) { edit(); p.kind = "dynamic"; }
    if ("material" in p) { edit(); if (p.surface === undefined) p.surface = p.material; delete p.material; }
    for (const k of ["layers", "mask", "ccd"]) if (k in p) { edit(); delete p[k]; }
    if (p !== c.physics) put("physics", p); }
  if (isObj(c.light) && c.light.kind === "directional") {   // a sun reads its colour and intensity only (componentspec LIGHT_READS, @54)
    const L = Object.fromEntries(Object.entries(c.light).filter(([k]) => (k in COMPONENTS.light.fields ? LIGHT_READS.directional.includes(k) : !(k in COMPONENTS.light.dropped))));
    if (Object.keys(L).length !== Object.keys(c.light).length) put("light", L); }
  else if (isObj(c.light)) { let L = c.light; const edit = () => (L === c.light ? (L = { ...c.light }) : L);
    if (L.decay === undefined) { edit(); L.decay = OLD_LIGHT_DECAY; if (L.intensity === undefined) L.intensity = OLD_LIGHT_INTENSITY; }
    if ("day" in L) { edit(); if (L.daytime === undefined && typeof L.day === "boolean") L.daytime = L.day ? "dim" : "full"; delete L.day; }
    if (L.daytime === undefined) { edit(); L.daytime = "dim"; }
    if ("shadows" in L) { edit(); delete L.shadows; }
    if (L !== c.light) put("light", L); }
  const hex = typeof pathOf === "function" ? eidoHex(c.model) : null;
  if (hex) { let p = null; try { p = pathOf(c.model); } catch { p = null; }
    if (typeof p === "string" && p && !eidoHex(p)) { put("model", p); if (c["model-hash"] === undefined) put("model-hash", `sha256:${hex}`); } }
  return set.size || del.size ? { c, set: [...set], del: [...del] } : { c: c0, set: [], del: [] };
}

const HEXC = /^#[0-9a-f]{6}$/i;
const hexInt = (x) => (typeof x === "string" && HEXC.test(x) ? parseInt(x.slice(1), 16) : x);
/** One stored sky in today's spelling (or the same object). */
export function repairSky(sky) {
  if (!isObj(sky)) return sky;
  let out = sky; const edit = () => (out === sky ? (out = { ...sky }) : out);
  if ("clock" in out || "dormantRated" in out) { edit();
    if (out.clock === "real") { if (typeof out.tz !== "string" || !out.tz) out.tz = "America/Los_Angeles";
      const d = out.dormantRated; if (isObj(d)) { if (Number.isFinite(d.hours)) out.hours = d.hours; if (Number.isFinite(d.rate)) out.rate = d.rate; if (Number.isFinite(d.ts)) out.ts = d.ts; } }
    else delete out.tz;
    delete out.clock; delete out.dormantRated; }
  if (typeof out.azimuth === "number" && Number.isFinite(out.azimuth)) { edit(); out.azimuth = (out.azimuth % 360) * Math.PI / 180; }
  if ("weatherSeconds" in out) { edit(); const ws = out.weatherSeconds; if (out.transition === undefined && Number.isFinite(ws) && ws > 0 && ws <= 600) out.transition = ws; delete out.weatherSeconds; }
  if (isObj(out.forecast) && ("dwellSec" in out.forecast || "transitionSec" in out.forecast)) { edit(); const f = { ...out.forecast };
    if ("dwellSec" in f) { if (f.dwell === undefined) f.dwell = f.dwellSec; delete f.dwellSec; }
    if ("transitionSec" in f) { if (f.transition === undefined) f.transition = f.transitionSec; delete f.transitionSec; }
    out.forecast = f; }
  for (const k of ["world"]) if (k in out) { edit(); delete out[k]; }
  return out;
}
/** @world's components repaired: {c, set, del}, as repairComps. Only the world's look is touched. NOT idempotent on a sky:
 *  its azimuth is converted from degrees every time it is handed one, so a translation hands it a stored value once. */
export function repairWorld(c0) {
  if (!isObj(c0)) return { c: c0, set: [], del: [] };
  const c = { ...c0 }; const set = new Set(), del = new Set();
  const put = (k, v) => { c[k] = v; set.add(k); del.delete(k); };
  if (isObj(c.sky)) { const sky = withSkyDefaults(repairSky(c.sky)); if (JSON.stringify(sky) !== JSON.stringify(c.sky)) put("sky", sky); }
  // main's sky.exposure and sky.fog (× its fog curve, 0.018 per metre at 1) are the world's environment now: moved once,
  // here, so a translated world keeps its look; the engine reads neither old name. A value at main's default (1) is left
  // out, since absent is the same look
  if (isObj(c.sky) && ("exposure" in c.sky || "fog" in c.sky)) { const { exposure, fog, ...sky } = c.sky; const env = isObj(c.environment) ? { ...c.environment } : {};
    if (Number.isFinite(exposure) && exposure !== 1 && env.tonemapExposure === undefined) env.tonemapExposure = Math.min(16, Math.max(0, exposure));
    if (Number.isFinite(fog) && fog !== 1 && env.fogDensity === undefined) env.fogDensity = Math.min(1, Math.max(0, Math.round(fog * 0.018 * 1e9) / 1e9));
    put("sky", sky); if (Object.keys(env).length) put("environment", env); }
  if (isObj(c.terrain)) { let t = c.terrain; const edit = () => (t === c.terrain ? (t = { ...c.terrain }) : t);
    if (Array.isArray(t.layers) && t.layers.some((l) => isObj(l) && typeof l.color === "string" && HEXC.test(l.color))) { edit(); t.layers = t.layers.map((l) => (isObj(l) ? { ...l, color: hexInt(l.color) } : l)); }
    if (t.kind === undefined || t.kind === "noise") for (const [k, v] of Object.entries(materialize("terrain", { kind: "noise" }).value)) if (t[k] === undefined) { edit(); t[k] = v; }
    if ("water" in t) { edit(); const w = t.water; delete t.water;
      if (isObj(w) && !isObj(c.water)) put("water", Object.fromEntries(Object.entries(w).map(([k, v]) => [k, k === "color" ? hexInt(v) : v]))); }
    if (t !== c.terrain) put("terrain", t); }
  if (isObj(c.grass)) { let g = c.grass; try { g = grassAtWrite(c.grass).value; } catch { g = c.grass; }
    if (g !== c.grass) put("grass", g); }
  return set.size || del.size ? { c, set: [...set], del: [...del] } : { c: c0, set: [], del: [] };
}
const withSkyDefaults = (sky) => { const out = { ...sky }; for (const [k, v] of Object.entries(COMPONENTS.sky.defaults)) if (out[k] === undefined) out[k] = v; return out; };

const legacyHome = (v) => isObj(v) && isLegacyParent(v.parent);
/** The hosts a projection holds in the first spelling of attachment points, in id order: one that stores a `sockets` map;
 *  one a parent or a home names a slot of; one whose socket child still holds a body block. */
export function legacyHosts(st) {
  const hosts = new Set();
  for (const [k, e] of Object.entries(st.entities)) { const c = e.c;
    if (isObj(c.sockets)) hosts.add(k);
    if (isLegacyParent(c.parent) && st.entities[c.parent.to]) hosts.add(c.parent.to);
    if (legacyHome(c.home) && st.entities[c.home.parent.to]) hosts.add(c.home.parent.to);
    if (isSocketC(c) && c.socket.body !== undefined && st.entities[c.parent?.to]) hosts.add(c.parent.to); }
  return [...hosts].sort();
}
/** One host's lift: {ops, made: {slot: child id}, moved: [ids]}: its map's slots made socket children (each body block a
 *  station), what sat at a slot moved into its child where it was. `ever`: every id the world made (never reused). */
export function liftHostOps(st, ever, h) {
  const L = lifter(st, ever); const c = L.s.entities[h].c; L.stored(true);
  const made = isObj(c.sockets) ? L.liftStored(h) : L.liftHost(h, {}, { stored: false });
  L.liftBodies(h);
  const mine = new Set([h, ...Object.values(made)]);
  return { ops: L.out, made, moved: [...new Set(L.out.map((o) => o.id).filter((id) => !mine.has(id)))] };
}
/** A projection ({id: components}) with every host lifted, in legacyHosts' order: what the translation's tail lifts make of
 *  it. `ever`: the ids its log made before the lifts. */
export function liftProjection(P, ever0) {
  const st = emptyState(); delete st.entities["@world"]; const ever = new Set(ever0);
  for (const [id, c] of Object.entries(P)) st.entities[id] = { born: 0, c: Object.assign(Object.create(null), JSON.parse(JSON.stringify(c))) };
  const hosts = legacyHosts(st);
  for (const h of hosts) { if (!st.entities[h]) continue; const { ops } = liftHostOps(st, ever, h); for (const o of ops) if (o.op === "create") ever.add(o.id); applyInPlace(st, ops, 1); }
  return { lifted: Object.fromEntries(Object.entries(st.entities).map(([id, e]) => [id, JSON.parse(JSON.stringify(e.c))])), hosts };
}

export const RENAMED_FIELDS = Object.freeze({ grabbable: Object.freeze({ pose: "anim", "grips.*.fingers": "grasp" }), station: Object.freeze({ pose: "anim" }),
  motion: Object.freeze({ "type=bob": "type=oscillate" }), picture: Object.freeze({ alt: "description", look: "description" }), sound: Object.freeze({ alt: "description", look: "description" }) });
export const motionType = (m) => (m?.type === "bob" ? "oscillate" : m?.type);
export const renamedFieldsKey = (comp) => (typeof comp === "string" && comp.startsWith("motion:") ? "motion" : comp);
export function renameFields(comp0, v) {
  const comp = renamedFieldsKey(comp0);
  if (!isObj(v) || !Object.hasOwn(RENAMED_FIELDS, comp)) return { value: v, renamed: [] };
  if (comp === "motion") { const t = motionType(v); return t === v.type ? { value: v, renamed: [] } : { value: { ...v, type: t }, renamed: [{ field: "type", from: v.type, to: t }] }; }
  let out = v; const renamed = []; const edit = () => (out === v ? (out = { ...v }) : out);
  if (comp === "picture" || comp === "sound") for (const f of ["alt", "look"]) if (f in out) { edit(); const a = out[f]; delete out[f];
    if (a !== null && out.description === undefined) out.description = a; renamed.push({ field: f, to: a === null ? null : "description" }); }
  if ("pose" in out) { edit(); const p = out.pose; delete out.pose;
    if (comp === "grabbable" && p === "two-hand") { if (out.twoHanded === undefined) out.twoHanded = true; renamed.push({ field: "pose", from: p, to: { twoHanded: out.twoHanded } }); }
    else if (p === null) renamed.push({ field: "pose", to: null });
    else { if (out.anim === undefined) out.anim = p; renamed.push({ field: "pose", to: "anim" }); } }
  if (comp === "grabbable" && isObj(out.grips) && Object.values(out.grips).some((g) => isObj(g) && "fingers" in g)) { edit();
    out.grips = Object.fromEntries(Object.entries(out.grips).map(([k, g]) => { if (!isObj(g) || !("fingers" in g)) return [k, g];
      const { fingers, ...r } = g; renamed.push({ field: `grips.${k}.fingers`, to: fingers === null ? null : "grasp" });
      return [k, { ...r, ...(r.grasp === undefined && fingers !== null ? { grasp: fingers } : {}) }]; })); }
  return { value: out, renamed };
}
