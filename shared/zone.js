import { worldPose, offChain } from "./protocol/sim-layer.js";
import { composePose, qRotate, qConj } from "./rot.js";
import { scale3 } from "./scale3.js";
import { evalWholeMotion, openPose } from "./motion-eval.js";
import { lightDefault } from "./protocol/component-spec.js";
import { waterParams, mediumAt, waveHeight, inBox, inZoneShape, excludes, MAX_WATER, MAX_AIR } from "./water.js";
import { TAPER_START } from "./sound.js";
export { inZoneShape };

const fin = Number.isFinite;
const v3 = (x) => Array.isArray(x) && x.length === 3 && x.every(fin);
const q4 = (x) => Array.isArray(x) && x.length === 4 && x.every(fin);
const cmp = (a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Whether `id` or any ancestor has active whole-entity `motion` (not a part-only `motion`). */
export function hasWholeMotion(st, id) {
  for (let k = id, n = 0; k && n < 34; k = st?.entities?.[k]?.c?.parent?.to, n++) {
    const m = st?.entities?.[k]?.c?.motion;
    if (m && typeof m === "object" && typeof m.type === "string" && typeof m.part !== "string" && m.paused !== true) return true;
  }
  return false;
}

/** Live world pose for `id` at `now` (epoch ms), composing whole-entity `motion` (when `now` is given) and open `openable` down the parent chain. */
export function worldPoseAt(st, id, now = null) {
  if (!st?.entities?.[id]) return null;
  const chain = [];
  for (let k = id; ;) {
    const e = st.entities[k], t = e.c?.transform ?? {};
    let pos = v3(t.pos) ? t.pos : [0, 0, 0];
    let q = q4(t.q) ? t.q : [0, 0, 0, 1];
    const s3 = scale3(t.scale ?? [1, 1, 1]);
    const m = e.c?.motion;
    const pv = v3(e.c?.pivot?.pos) ? e.c.pivot.pos : null;
    if (now != null && m && typeof m === "object" && typeof m.type === "string" && typeof m.part !== "string" && m.paused !== true) {
      const r = evalWholeMotion({ pos, q, ...(pv ? { pivot: pv.map((v, i) => v * s3[i]) } : {}) }, m, now);
      if (r.ok) { pos = r.pos; q = r.quat; }
    } else {
      const o = e.c?.openable;
      if (o && typeof o === "object" && !Array.isArray(o) && o.open === true && !o.part) {
        const op = openPose({ pos, q }, o, 1, pv ?? [0, 0, 0], s3);
        if (v3(op.pos) && q4(op.q)) { pos = op.pos; q = op.q; }
      }
    }
    chain.unshift({ pos, q, scale: s3 });
    const p = e.c?.parent?.to;
    if (!p || chain.length > 33 || !st.entities[p]) break;
    k = p;
  }
  return composePose(chain);
}

/** Thing `id`'s box zone as it stands in world space: {center, q, size (along its own axes), scale, toLocal(p)}. Null when it has no box, or
 *  a global one, or is switched off, itself or by what it hangs under. Kept for static box-only effects (gi-volume, reflection-probe, plot). */
export function boxZoneOf(st, id, poseOf = (x) => worldPose(st, x)) {
  const z = st.entities[id]?.c?.zone; if (id === "@world" || z?.shape !== "box" || z.global === true || !v3(z.size) || offChain(st, id)) return null;
  const pose = poseOf(id); if (!pose) return null;
  const scale = v3(pose.scale) ? pose.scale.map(Math.abs) : [1, 1, 1], q = q4(pose.q) ? [...pose.q] : [0, 0, 0, 1], center = [...pose.pos];
  return { shape: "box", center, q, size: z.size.map((x, i) => Math.abs(x) * scale[i]), scale, toLocal: (p) => qRotate(qConj(q), [p[0] - center[0], p[1] - center[1], p[2] - center[2]]) };
}

/** Thing `id`'s zone (box, sphere, capsule or cylinder) in world space: {shape, center, q, size (bounding local box), radius?, height?, scale, toLocal(p)}.
 *  Defaults `poseOf` to live `worldPoseAt(st, x)` (evaluating `motion-eval.js` at `now`). */
export function shapeZoneOf(st, id, poseOf = (x) => worldPoseAt(st, x)) {
  const z = st.entities[id]?.c?.zone;
  if (id === "@world" || !z || z.global === true || offChain(st, id)) return null;
  const shape = z.shape;
  if (shape === "box") { if (!v3(z.size)) return null; }
  else if (shape === "sphere") { if (!(fin(z.radius) && z.radius > 0)) return null; }
  else if (shape === "capsule" || shape === "cylinder") { if (!(fin(z.radius) && z.radius > 0 && fin(z.height) && z.height > 0)) return null; }
  else return null;
  const pose = poseOf(id); if (!pose) return null;
  const scale = v3(pose.scale) ? pose.scale.map(Math.abs) : [1, 1, 1];
  const q = q4(pose.q) ? [...pose.q] : [0, 0, 0, 1], center = [...pose.pos];
  const toLocal = (p) => qRotate(qConj(q), [p[0] - center[0], p[1] - center[1], p[2] - center[2]]);
  if (shape === "box") return { shape, center, q, size: z.size.map((x, i) => Math.abs(x) * scale[i]), scale, toLocal };
  if (shape === "sphere") {
    const radius = z.radius * Math.max(scale[0], scale[1], scale[2]);
    return { shape, center, q, size: [radius * 2, radius * 2, radius * 2], radius, scale, toLocal };
  }
  const radius = z.radius * Math.max(scale[0], scale[2]);
  const height = shape === "capsule" ? Math.max(2 * radius, z.height * scale[1]) : z.height * scale[1];
  return { shape, center, q, size: [radius * 2, height, radius * 2], radius, height, scale, toLocal };
}

/** {bodies, exclusions} in the order they apply (priority ascending, then id: the last one a point is in wins, mediumAt's rule).
 *  A body is {id, global, priority, water, shape, center, size, radius?, height?, q, toLocal, top, bottom}; @world's level is the one global body
 *  ({id: '@world', global: true, priority: -Infinity, water, top}). `poseOf(id)` → {pos, q, scale} in world space (a renderer
 *  passes its live one); absent, live `worldPoseAt(st, id, now)`. A switched-off thing, or one under one, holds nothing. */
export function zonesOf(st, { poseOf, now = null } = {}) {
  const pose = poseOf ?? ((id) => worldPoseAt(st, id, now));
  const bodies = [], exclusions = [];
  let hasMoving = false;
  for (const id of Object.keys(st?.entities ?? {})) {
    const c = st.entities[id]?.c ?? {};
    if (id === "@world") { if (c.water && fin(c.water.level)) bodies.push({ id, global: true, priority: -Infinity, water: c.water, top: c.water.level, moving: false }); continue; }
    const wet = c.water && typeof c.water === "object", dry = c["water-exclusion"] && typeof c["water-exclusion"] === "object";
    const shape = wet || dry ? shapeZoneOf(st, id, pose) : null; if (!shape) continue;
    const { center, size, q, scale, toLocal, radius, height } = shape;
    const priority = Number.isInteger(c.zone.priority) ? c.zone.priority : 0;
    const moving = hasWholeMotion(st, id);
    if (moving) hasMoving = true;
    if (wet) {
      const zoneTop = center[1] + size[1] / 2, bottom = center[1] - size[1] / 2;
      const top = fin(c.water.level) ? Math.max(bottom, Math.min(zoneTop, center[1] + c.water.level * scale[1])) : zoneTop;
      bodies.push({ id, global: false, priority, moving, water: c.water, shape: shape.shape, center, size, ...(radius != null ? { radius } : {}), ...(height != null ? { height } : {}), q, toLocal, top, bottom });
    } else {
      const ids = c["water-exclusion"].bodies;
      exclusions.push({ id, priority, moving, shape: shape.shape, center, size, ...(radius != null ? { radius } : {}), ...(height != null ? { height } : {}), q, toLocal, bodies: Array.isArray(ids) ? [...ids] : null });
    }
  }
  return { bodies: bodies.sort(cmp), exclusions: exclusions.sort(cmp), hasMoving };
}

/** Re-evaluate only the moving bodies/exclusions in a cached `zonesOf(st)` result at `now` (O(1) no-op when nothing moves). */
export function zonesAt(st, cached, now) {
  if (!cached?.hasMoving || now == null) return cached;
  const pose = (id) => worldPoseAt(st, id, now);
  const bodies = cached.bodies.map((b) => {
    if (!b.moving) return b;
    const sh = shapeZoneOf(st, b.id, pose); if (!sh) return b;
    const { center, size, q, scale, toLocal, radius, height } = sh;
    const zoneTop = center[1] + size[1] / 2, bottom = center[1] - size[1] / 2;
    const top = fin(b.water.level) ? Math.max(bottom, Math.min(zoneTop, center[1] + b.water.level * scale[1])) : zoneTop;
    return { ...b, center, size, q, toLocal, top, bottom, ...(radius != null ? { radius } : {}), ...(height != null ? { height } : {}) };
  });
  const exclusions = cached.exclusions.map((x) => {
    if (!x.moving) return x;
    const sh = shapeZoneOf(st, x.id, pose); if (!sh) return x;
    const { center, size, q, toLocal, radius, height } = sh;
    return { ...x, center, size, q, toLocal, ...(radius != null ? { radius } : {}), ...(height != null ? { height } : {}) };
  });
  return { bodies, exclusions, hasMoving: true };
}

/** The physics volumes (componentspec physics-volume on a 4-shape or global zone; Godot Area3D's overrides) in world space, in the
 *  order they apply (cmp: the last one a point is in wins): [{id, global, priority, kind, factor, modes, shape?, toLocal?, size?, radius?, height?}]
 *  (a global one has no toLocal or size; modes null = every mode). */
export function physicsVolumesOf(st, { poseOf, now = null } = {}) {
  const pose = poseOf ?? ((id) => worldPoseAt(st, id, now));
  const out = [];
  let hasMoving = false;
  for (const id of Object.keys(st?.entities ?? {})) {
    const c = st.entities[id]?.c ?? {}, a = c["physics-volume"];
    if (id === "@world" || !a || typeof a !== "object" || !c.zone || offChain(st, id)) continue;
    const priority = Number.isInteger(c.zone.priority) ? c.zone.priority : 0, factor = fin(a.factor) && a.factor > 0 ? a.factor : 1;
    const modes = Array.isArray(a.modes) && a.modes.length ? a.modes : null;
    if (c.zone.global === true) { out.push({ id, global: true, priority, moving: false, kind: a.kind, factor, modes }); continue; }
    const sh = shapeZoneOf(st, id, pose);
    if (!sh) continue;
    const moving = hasWholeMotion(st, id);
    if (moving) hasMoving = true;
    out.push({ id, global: false, priority, moving, kind: a.kind, factor, modes, shape: sh.shape, size: sh.size, ...(sh.radius != null ? { radius: sh.radius } : {}), ...(sh.height != null ? { height: sh.height } : {}), toLocal: sh.toLocal });
  }
  out.sort(cmp);
  out.hasMoving = hasMoving;
  return out;
}

/** Re-evaluate only the moving physics volumes at `now` (O(1) no-op when none move). */
export function physicsVolumesAt(st, cached, now) {
  if (!cached?.hasMoving || now == null) return cached;
  const pose = (id) => worldPoseAt(st, id, now);
  return cached.map((v) => {
    if (!v.moving) return v;
    const sh = shapeZoneOf(st, v.id, pose);
    return sh ? { ...v, shape: sh.shape, size: sh.size, ...(sh.radius != null ? { radius: sh.radius } : {}), ...(sh.height != null ? { height: sh.height } : {}), toLocal: sh.toLocal } : v;
  });
}
/** The reflection probes (componentspec reflection-probe on a box zone) in world space, in the order they win where they overlap:
 *  the higher zone priority, then the smaller box (Unreal's and Unity's rule: the cupboard inside the hall), then the later id
 *  (every zone's rule). Read from the world alone, so it is the same for every viewer. [{id, center, q, size, blend, weight, priority}] */
export function reflectionProbesOf(st, { poseOf = (id) => worldPose(st, id) } = {}) {
  const out = [];
  for (const id of Object.keys(st?.entities ?? {})) {
    const c = st.entities[id]?.c ?? {}, z = c.zone;
    const box = c["reflection-probe"] && typeof c["reflection-probe"] === "object" ? boxZoneOf(st, id, poseOf) : null;
    if (!box || !v3(box.center) || !box.size.every((x) => x > 0)) continue;
    out.push({ id, center: box.center, q: box.q, size: box.size, priority: Number.isInteger(z.priority) ? z.priority : 0, blend: fin(z.blend) && z.blend > 0 ? z.blend : 0, weight: fin(z.weight) ? Math.max(0, Math.min(1, z.weight)) : 1 });
  }
  const vol = (p) => p.size[0] * p.size[1] * p.size[2];
  return out.sort((a, b) => b.priority - a.priority || vol(a) - vol(b) || (a.id < b.id ? 1 : -1));
}
/** physics-volume.modes' words (componentspec): the movement modes a volume may name */
/** A room-sized box [x, y, z] m: what the editor places as a GI volume's zone (Create ▸ GI volume, Add Component). */
export const ROOM_BOX = Object.freeze([6, 3, 6]);
export const VOLUME_MODES = Object.freeze(["walk", "swim", "fly", "climb"]);
/** × a body's own speed at p (physics-volume kind speed) in movement `mode` (absent: any): the highest-priority speed volume
 *  holding p that touches that mode decides; none: 1. */
export function speedFactorAt(volumes, p, mode) {
  for (let i = (volumes?.length ?? 0) - 1; i >= 0; i--) { const a = volumes[i]; if (a.kind !== "speed" || (mode && a.modes && !a.modes.includes(mode))) continue;
    if (a.global || inZoneShape(p, a)) return a.factor; }
  return 1;
}

/** KHR_materials_volume's attenuation as the per-metre absorption σ shared/water.js reads: σ = −ln(c) / d (absent → undefined). */
export function absorptionOf(w) {
  if (w?.attenuationColor === undefined && w?.attenuationDistance === undefined) return undefined;
  const c = v3(w.attenuationColor) ? w.attenuationColor : [1, 1, 1], d = fin(w.attenuationDistance) && w.attenuationDistance > 0 ? w.attenuationDistance : Infinity;
  return c.map((x) => -Math.log(Math.max(1e-6, Math.min(1, x))) / d);
}

/** The waters and airs shared/water.js reads, from zonesOf: the bodies' (globals left to the level's own readers) as waterParams
 *  plus {toLocal, zoneToLocal, zoneCenter, shape, radius?, height?, id, priority, top, bottom, q, color, opacity, kind, flow, density, splashes, ripples};
 *  the exclusions as oriented shapes with toLocal, priority and bodies. */
export function waterVolumes({ bodies = [], exclusions = [] } = {}) {
  const waters = bodies.filter((b) => !b.global).map((b) => {
    const w = b.water, h = b.top - b.bottom;
    const p = waterParams({ center: [b.center[0], b.bottom + h / 2, b.center[2]], size: [b.size[0], h, b.size[2]], waves: w.waves, absorption: absorptionOf(w), scatter: w.scatterColor });
    const c = p.center, qi = qConj(b.q ?? [0, 0, 0, 1]), toLocal = (x) => qRotate(qi, [x[0] - c[0], x[1] - c[1], x[2] - c[2]]);
    return { ...p, toLocal, zoneToLocal: b.toLocal, zoneCenter: b.center, shape: b.shape ?? "box", ...(b.radius != null ? { radius: b.radius } : {}), ...(b.height != null ? { height: b.height } : {}),
      id: b.id, priority: b.priority, top: b.top, bottom: b.bottom, q: b.q, color: w.color, opacity: w.opacity, kind: w.kind, flow: w.flow, density: fin(w.density) ? w.density : 1000,
      splashes: w.splashes, ripples: w.ripples };
  });
  const airs = exclusions.map((x) => ({ id: x.id, priority: x.priority, bodies: x.bodies, shape: x.shape ?? "box", center: x.center, size: x.size, ...(x.radius != null ? { radius: x.radius } : {}), ...(x.height != null ? { height: x.height } : {}), q: x.q, toLocal: x.toLocal }));
  return { waters, airs };
}

/** A water's world AABB (its oriented box's corners, surface at its top): what the GPU fog's slots approximate it by. */
export function waterBox(w) {
  const q = w.q ?? [0, 0, 0, 1], h = [0, 1, 2].map((i) => [0, 1, 2].reduce((a, j) => a + Math.abs(qRotate(q, [0, 1, 2].map((k) => (k === j ? 1 : 0)))[i]) * w.size[j] / 2, 0));
  return { min: w.center.map((v, i) => v - h[i]), max: w.center.map((v, i) => v + h[i]) };
}

/** A water's heading (rad about +Y): the surface mesh turns by it (client/lib/realize/water-volumes.js), its waves stay in world space. */
export const headingOf = (q) => { const x = qRotate(q ?? [0, 0, 0, 1], [1, 0, 0]); return Math.atan2(-x[2], x[0]); };

const AT_WORLD = { id: "@world", priority: -Infinity };
const worldFlow = (f, q) => (!Array.isArray(f) || !f.every(fin) ? null : f.length === 2 ? (q ? qRotate(q, [f[0], 0, f[1]]) : [f[0], 0, f[1]]) : f.length === 3 ? (q ? qRotate(q, f) : [...f]) : null);
/** The one reader of the combine law (the highest-priority body containing p decides, @world's level lowest of all; a pocket
 *  beats every body at or below its priority, @world's included): {medium: "water" | "air", level, flow, body, priority} at p.
 *  level is the surface's world y there (its waves at `time`), flow world-frame m/s; in air, everything but medium is null. */
export function mediumOf(p, zones, { time = 0, volumes = waterVolumes(zones) } = {}) {
  const w = mediumAt(p, volumes.waters, volumes.airs, time);
  if (w) return { medium: "water", level: waveHeight(w, p[0], p[2], time), flow: worldFlow(w.flow, w.q), body: w.id, priority: w.priority };
  const g = zones.bodies.find((b) => b.global);
  if (g && p[1] <= g.top && !volumes.airs.some((a) => inZoneShape(p, a) && excludes(a, AT_WORLD))) return { medium: "water", level: g.top, flow: worldFlow(g.water.flow, null), body: g.id, priority: g.priority };
  return { medium: "air", level: null, flow: null, body: null, priority: null };
}

/** @world's level at p as the client's walk and level dive read it: `level`, or null where the point (lowered to the
 *  surface if above it) is in a pocket that keeps @world's water out. No pockets, no change. */
export function worldLevelAt(p, zones, level, { volumes = waterVolumes(zones) } = {}) {
  if (!fin(level)) return null;
  const q = [p[0], Math.min(p[1], level), p[2]];
  return volumes.airs.some((a) => inZoneShape(q, a) && excludes(a, AT_WORLD)) ? null : level;
}

/** What the GPU fog reads (client/lib/realize/water-volumes.js): the highest `maxWater` bodies (slots 1.., slot 0 @world's level), the
 *  last `maxAir` pockets, and each pocket's mask of the slots it clears (bit 0 the level, bit i+1 waters[i]): excludes(). */
export function fogSlots({ waters = [], airs = [] } = {}, { maxWater = MAX_WATER, maxAir = MAX_AIR } = {}) {
  const ws = waters.slice(-maxWater), as = airs.slice(-maxAir);
  const masks = as.map((a) => [AT_WORLD, ...ws].reduce((m, w, i) => (excludes(a, w) ? m | (1 << i) : m), 0));
  return { waters: ws, airs: as, masks };
}

/** The audio volumes (componentspec audio-volume on a non-global box/sphere/capsule/cylinder zone; Unreal Audio Volume /
 *  Mozilla Hubs Audio Zone) in world space, sorted priority ascending then id (last containing volume wins for room params). */
export function audioVolumesOf(st, { poseOf, now = null } = {}) {
  const pose = poseOf ?? ((id) => worldPoseAt(st, id, now));
  const out = [];
  let hasMoving = false;
  for (const id of Object.keys(st?.entities ?? {})) {
    const c = st.entities[id]?.c ?? {}, a = c["audio-volume"], z = c.zone;
    if (id === "@world" || !a || typeof a !== "object" || !z || z.global === true || offChain(st, id)) continue;
    const sh = shapeZoneOf(st, id, pose); if (!sh) continue;
    const priority = Number.isInteger(z.priority) ? z.priority : 0;
    const label = (typeof a.label === "string" && a.label.trim()) || (typeof c.name === "string" && c.name.trim()) || id;
    const inOut = fin(a.inOut) ? a.inOut : 1;
    const outIn = fin(a.outIn) ? a.outIn : 1;
    const audioRadius = fin(a.radius) && a.radius > 0 ? a.radius : null;
    const audioNear = fin(a.near) && a.near > 0 ? (audioRadius != null ? Math.min(a.near, TAPER_START * audioRadius) : a.near) : null;
    const moving = hasWholeMotion(st, id);
    if (moving) hasMoving = true;
    out.push({ id, priority, moving, label, inOut, outIn, audioNear, audioRadius, shape: sh.shape, center: sh.center, q: sh.q, size: sh.size, ...(sh.radius != null ? { radius: sh.radius } : {}), ...(sh.height != null ? { height: sh.height } : {}), toLocal: sh.toLocal });
  }
  out.sort(cmp);
  out.hasMoving = hasMoving;
  return out;
}

/** Re-evaluate only the moving audio volumes at `now` (O(1) no-op when none move). */
export function audioVolumesNow(st, cached, now) {
  if (!cached?.hasMoving || now == null) return cached;
  const pose = (id) => worldPoseAt(st, id, now);
  return cached.map((v) => {
    if (!v.moving) return v;
    const sh = shapeZoneOf(st, v.id, pose);
    return sh ? { ...v, shape: sh.shape, center: sh.center, q: sh.q, size: sh.size, ...(sh.radius != null ? { radius: sh.radius } : {}), ...(sh.height != null ? { height: sh.height } : {}), toLocal: sh.toLocal } : v;
  });
}

/** All audio-volumes containing world point `p`, highest-priority first. */
export function audioVolumesAt(volumes, p) {
  if (!volumes?.length || !p) return [];
  const hit = [];
  for (let i = volumes.length - 1; i >= 0; i--) {
    const v = volumes[i];
    if (inZoneShape(p, v)) hit.push(v);
  }
  return hit;
}

/** The highest-priority audio-volume containing world point `p`, or null. */
export function audioVolumeAt(volumes, p) {
  return audioVolumesAt(volumes, p)[0] ?? null;
}

const READS = new Set(["zone", "water", "water-exclusion", "physics-volume", "audio-volume", "disabled", "motion", "openable"]);
/** Does a world change touch what zonesOf read? `entities`: the view's (state.st.entities); `owners`: the ids that held a body
 *  or an exclusion at the last build (a removed one still counts). */
export function zoneChangeTouches(ev, entities, owners) {
  if (ev?.type === "hydrated" || ev?.type === "reset") return true;
  if (ev?.type === "world") return ev.key === "water" || ev.key === "speech";
  if (ev?.type !== "change") return false;
  const { what, comp: name } = ev; if (what === "comp" && !READS.has(name)) return false;
  const id = ev.id; if (owners.has(id)) return true;
  const c = entities?.[id]; if (c && (c.zone || c.water || c["water-exclusion"] || c["physics-volume"] || c["audio-volume"])) return true;
  for (const v of owners) for (let p = entities?.[v]?.parent?.to, n = 0; p && n < 33; p = entities?.[p]?.parent?.to, n++) if (p === id) return true;
  return false;
}

/** The view (view.js viewState) as the fold shape zonesOf reads: each record's transform, parent and components, and @world's water/speech. */
export function foldOfView(view) {
  const entities = {};
  for (const [id, r] of Object.entries(view?.entities ?? {})) {
    const { pos, q, scale, scale3, yaw, parent, born, ...rest } = r;
    entities[id] = { c: { ...rest, transform: { pos: pos ?? [0, 0, 0], q: q ?? [0, 0, 0, 1], scale: scale3 ?? (fin(scale) ? [scale, scale, scale] : [1, 1, 1]) }, ...(parent?.to ? { parent: { to: parent.to } } : {}) } };
  }
  if (view?.water || view?.speech) entities["@world"] = { c: { ...(view.water ? { water: view.water } : {}), ...(view.speech ? { speech: view.speech } : {}) } };
  return { entities };
}

/** The authored look: {sun | null, skySun | null}.
 *  sun: the one lit sun, {id, color, intensity, toward (unit, world: its +Z), angularDistance?, atmosphere?}: of the directional light things (componentspec
 *  light.skyMode; absent: light-only), the first by id that is light-and-sky, else the first that is light-only. skySun: the light
 *  the sky draws its sun at, {id, toward}: the first by id that is light-and-sky or sky-only. A light switched off (or under
 *  something switched off) is neither, so the next takes its place, and with none the sky keeps its clock. */
export function lookOf(st, { poseOf = (id) => worldPose(st, id) } = {}) {
  const suns = [];
  for (const id of Object.keys(st?.entities ?? {}).sort()) { const L = st.entities[id].c.light;
    if (id === "@world" || L?.kind !== "directional" || offChain(st, id)) continue;
    const pose = poseOf(id); if (!pose) continue;
    suns.push({ id, L, mode: L.skyMode === "light-and-sky" || L.skyMode === "sky-only" ? L.skyMode : "light-only", toward: qRotate(pose.q ?? [0, 0, 0, 1], [0, 0, 1]) }); }
  const lit = suns.find((s) => s.mode === "light-and-sky") ?? suns.find((s) => s.mode === "light-only"), follow = suns.find((s) => s.mode !== "light-only");
  return { sun: lit ? { id: lit.id, color: Number.isInteger(lit.L.color) ? lit.L.color : 0xffffff, intensity: fin(lit.L.intensity) ? lit.L.intensity : lightDefault("directional").intensity, toward: lit.toward, ...(fin(lit.L.angularDistance) && lit.L.angularDistance > 0 ? { angularDistance: lit.L.angularDistance } : {}), ...(lit.L.atmosphere === true && lit.mode === "light-and-sky" ? { atmosphere: true } : {}) } : null,
    skySun: follow ? { id: follow.id, toward: follow.toward } : null };
}
/** Does a world change touch lookOf? @world's sky, any light, the sun thing itself (`sunIds`: the last look's), or a reset. */
export function lookChangeTouches(ev, sunIds) {
  if (ev?.type === "hydrated" || ev?.type === "reset") return true;
  if (ev?.type === "world") return ev.key === "sky";
  return ev?.type === "change" && (ev.comp === "light" || ev.comp === "disabled" || ev.what === "born" || sunIds.has(ev.id));
}
