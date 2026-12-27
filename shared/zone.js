import { worldPose, offChain } from "./protocol/sim-layer.js";
import { qRotate, qConj } from "./rot.js";
import { lightDefault } from "./protocol/component-spec.js";
import { waterParams, mediumAt, waveHeight, inBox, excludes, MAX_WATER, MAX_AIR } from "./water.js";
import { TAPER_START } from "./sound.js";

const fin = Number.isFinite;
const v3 = (x) => Array.isArray(x) && x.length === 3 && x.every(fin);
const cmp = (a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Thing `id`'s box zone as it stands in world space: {center, q, size (along its own axes), scale, toLocal(p)}. Null when it has no box, or
 *  a global one, or is switched off, itself or by what it hangs under. */
export function boxZoneOf(st, id, poseOf = (x) => worldPose(st, x)) {
  const z = st.entities[id]?.c?.zone; if (id === "@world" || z?.shape !== "box" || z.global === true || !v3(z.size) || offChain(st, id)) return null;
  const pose = poseOf(id); if (!pose) return null;
  const scale = v3(pose.scale) ? pose.scale.map(Math.abs) : [1, 1, 1], q = Array.isArray(pose.q) && pose.q.length === 4 && pose.q.every(fin) ? [...pose.q] : [0, 0, 0, 1], center = [...pose.pos];
  return { center, q, size: z.size.map((x, i) => Math.abs(x) * scale[i]), scale, toLocal: (p) => qRotate(qConj(q), [p[0] - center[0], p[1] - center[1], p[2] - center[2]]) };
}

/** {bodies, exclusions} in the order they apply (priority ascending, then id: the last one a point is in wins, mediumAt's rule).
 *  A body is {id, global, priority, water, center, size, q, toLocal, top, bottom}; @world's level is the one global body
 *  ({id: '@world', global: true, priority: -Infinity, water, top}). `poseOf(id)` → {pos, q, scale} in world space (a renderer
 *  passes its live one); absent, the fold's (simlayer worldPose). A switched-off thing, or one under one, holds nothing. */
export function zonesOf(st, { poseOf = (id) => worldPose(st, id) } = {}) {
  const bodies = [], exclusions = [];
  for (const id of Object.keys(st?.entities ?? {})) {
    const c = st.entities[id]?.c ?? {};
    if (id === "@world") { if (c.water && fin(c.water.level)) bodies.push({ id, global: true, priority: -Infinity, water: c.water, top: c.water.level }); continue; }
    const wet = c.water && typeof c.water === "object", dry = c["water-exclusion"] && typeof c["water-exclusion"] === "object";
    const box = wet || dry ? boxZoneOf(st, id, poseOf) : null; if (!box) continue;
    const { center, size, q, scale, toLocal } = box;
    const priority = Number.isInteger(c.zone.priority) ? c.zone.priority : 0;
    if (wet) {
      const zoneTop = center[1] + size[1] / 2, bottom = center[1] - size[1] / 2;
      const top = fin(c.water.level) ? Math.max(bottom, Math.min(zoneTop, center[1] + c.water.level * scale[1])) : zoneTop;
      bodies.push({ id, global: false, priority, water: c.water, center, size, q, toLocal, top, bottom });
    } else {
      const ids = c["water-exclusion"].bodies;
      exclusions.push({ id, priority, center, size, q, toLocal, bodies: Array.isArray(ids) ? [...ids] : null });
    }
  }
  return { bodies: bodies.sort(cmp), exclusions: exclusions.sort(cmp) };
}

/** The physics volumes (componentspec physics-volume on a 4-shape or global zone; Godot Area3D's overrides) in world space,
 *  in the order they apply (cmp: the last one a point is in wins). Supports legacy `{ kind: "speed", factor }` as `{ speed: factor }`. */
export function physicsVolumesOf(st, { poseOf = (id) => worldPose(st, id) } = {}) {
  const out = [];
  for (const id of Object.keys(st?.entities ?? {})) {
    const c = st.entities[id]?.c ?? {}, a = c["physics-volume"], z = c.zone;
    if (id === "@world" || !a || typeof a !== "object" || !z || offChain(st, id)) continue;
    const priority = Number.isInteger(z.priority) ? z.priority : 0;
    const speed = fin(a.speed) && a.speed > 0 ? a.speed : (fin(a.factor) && a.factor > 0 ? a.factor : undefined);
    const factor = speed ?? 1;
    const modes = Array.isArray(a.modes) && a.modes.length ? a.modes : null;
    const affects = Array.isArray(a.affects) && a.affects.length ? a.affects : ["bodies", "things"];
    const jump = fin(a.jump) ? a.jump : undefined;
    const gravity = fin(a.gravity) ? a.gravity : undefined;
    const gravityMode = typeof a.gravityMode === "string" ? a.gravityMode : undefined;
    const gravityDir = v3(a.gravityDir) ? [...a.gravityDir] : undefined;
    const alignUp = a.alignUp === true;
    const launch = v3(a.launch) ? [...a.launch] : undefined;
    const fly = typeof a.fly === "boolean" ? a.fly : undefined;
    const base = { id, priority, kind: a.kind, factor, speed, modes, affects, jump, gravity, gravityMode, gravityDir, alignUp, launch, fly };
    if (z.global === true) {
      out.push({ ...base, global: true, shape: "global", center: [0, 0, 0], q: [0, 0, 0, 1] });
      continue;
    }
    const shape = z.shape;
    if (!["box", "sphere", "capsule", "cylinder"].includes(shape)) continue;
    if (shape === "box" && !v3(z.size)) continue;
    if ((shape === "sphere" || shape === "capsule" || shape === "cylinder") && !(fin(z.radius) && z.radius > 0)) continue;
    if ((shape === "capsule" || shape === "cylinder") && !(fin(z.height) && z.height > 0)) continue;
    const pose = poseOf(id); if (!pose) continue;
    const scale = v3(pose.scale) ? pose.scale.map(Math.abs) : [1, 1, 1];
    const q = Array.isArray(pose.q) && pose.q.length === 4 && pose.q.every(fin) ? [...pose.q] : [0, 0, 0, 1];
    const center = [...pose.pos];
    const toLocal = (p) => qRotate(qConj(q), [p[0] - center[0], p[1] - center[1], p[2] - center[2]]);
    const geom = shape === "box"
      ? { shape, size: z.size.map((x, i) => Math.abs(x) * scale[i]) }
      : shape === "sphere"
        ? { shape, radius: z.radius * Math.max(scale[0], scale[1], scale[2]) }
        : { shape, radius: z.radius * Math.max(scale[0], scale[2]), height: z.height * scale[1] };
    out.push({ ...base, global: false, center, q, toLocal, ...geom });
  }
  return out.sort(cmp);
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
export const VOLUME_AFFECTS = Object.freeze(["bodies", "things"]);
export const GRAVITY_MODES = Object.freeze(["down", "dir", "point", "axis"]);
export const LAUNCH_MAX_SPEED = 60;
const BASE_G = Object.freeze({ bodies: 16, things: 9.81 });

/** × a body's own speed at p (physics-volume speed / legacy kind speed) in movement `mode` (absent: any):
 *  the highest-priority speed volume holding p that touches that mode decides; none: 1. */
export function speedFactorAt(volumes, p, mode, channel = "bodies") {
  for (let i = (volumes?.length ?? 0) - 1; i >= 0; i--) {
    const a = volumes[i];
    if (a.speed === undefined && a.kind !== "speed") continue;
    if (channel && Array.isArray(a.affects) && !a.affects.includes(channel)) continue;
    if (mode && a.modes && !a.modes.includes(mode)) continue;
    if (inZoneShape(p, a)) return a.speed ?? a.factor;
  }
  return 1;
}

/** Pure gravity & movement-override evaluator at world point `pos` for `channel` ("bodies" | "things").
 *  `gravity > 0` pulls inward on `point` and `axis` modes.
 *  Returns `{ vec: [gx, gy, gz], scale, mode, alignUp, jump, speed, fly, volumeId }`. */
export function gravityAt(st, pos, channel = "things", now = 0, { poseOf = (id) => worldPose(st, id), volumes = null, baseG = null } = {}) {
  const list = volumes ?? physicsVolumesOf(st, { poseOf });
  const g0 = fin(baseG) ? baseG : (BASE_G[channel] ?? 9.81);
  let gravVol = null, jump = 1, speed = 1, fly = null;
  let gotJump = false, gotSpeed = false, gotFly = false;
  for (let i = list.length - 1; i >= 0; i--) {
    const v = list[i];
    if (channel && !v.affects.includes(channel)) continue;
    if (!inZoneShape(pos, v)) continue;
    if (!gravVol && (v.gravity !== undefined || v.gravityMode !== undefined || v.gravityDir !== undefined || v.alignUp)) gravVol = v;
    if (!gotJump && v.jump !== undefined) { jump = v.jump; gotJump = true; }
    if (!gotSpeed && (v.speed !== undefined || v.kind === "speed")) { speed = v.speed ?? v.factor; gotSpeed = true; }
    if (!gotFly && v.fly !== undefined) { fly = v.fly; gotFly = true; }
  }
  if (!gravVol) {
    return { vec: [0, -g0, 0], scale: 1, mode: "down", alignUp: false, jump, speed, fly, volumeId: null };
  }
  const scale = gravVol.gravity ?? 1;
  const mode = gravVol.gravityMode ?? "down";
  const mag = scale * g0;
  let vec = [0, -mag, 0];
  if (mode === "down") {
    vec = [0, -mag, 0];
  } else if (mode === "dir") {
    const raw = gravVol.gravityDir ?? [0, -1, 0];
    const wd = gravVol.global ? raw : qRotate(gravVol.q, raw);
    const l = Math.hypot(wd[0], wd[1], wd[2]);
    vec = l > 1e-6 ? [(wd[0] / l) * mag, (wd[1] / l) * mag, (wd[2] / l) * mag] : [0, 0, 0];
  } else if (mode === "point") {
    // gravity > 0 pulls INWARD toward gravVol.center
    const dx = gravVol.center[0] - pos[0], dy = gravVol.center[1] - pos[1], dz = gravVol.center[2] - pos[2];
    const l = Math.hypot(dx, dy, dz);
    vec = l > 1e-6 ? [(dx / l) * mag, (dy / l) * mag, (dz / l) * mag] : [0, 0, 0];
  } else if (mode === "axis") {
    // gravity > 0 pulls INWARD toward the line through gravVol.center along gravityDir
    const raw = gravVol.gravityDir ?? [0, 1, 0];
    const wd = gravVol.global ? raw : qRotate(gravVol.q, raw);
    const al = Math.hypot(wd[0], wd[1], wd[2]);
    if (al > 1e-6) {
      const ax = [wd[0] / al, wd[1] / al, wd[2] / al];
      const rx = pos[0] - gravVol.center[0], ry = pos[1] - gravVol.center[1], rz = pos[2] - gravVol.center[2];
      const proj = rx * ax[0] + ry * ax[1] + rz * ax[2];
      const tx = proj * ax[0] - rx, ty = proj * ax[1] - ry, tz = proj * ax[2] - rz;
      const tl = Math.hypot(tx, ty, tz);
      vec = tl > 1e-6 ? [(tx / tl) * mag, (ty / tl) * mag, (tz / tl) * mag] : [0, 0, 0];
    } else {
      vec = [0, 0, 0];
    }
  }
  return { vec, scale, mode, alignUp: !!gravVol.alignUp, jump, speed, fly, volumeId: gravVol.id };
}

/** Pure launch-pad evaluator at world point `pos`.
 *  Returns `{ velocity: [vx, vy, vz], local: [lx, ly, lz], volumeId }` or `null`. */
export function launchAt(st, pos, now = 0, { channel = "bodies", poseOf = (id) => worldPose(st, id), volumes = null } = {}) {
  const list = volumes ?? physicsVolumesOf(st, { poseOf });
  for (let i = list.length - 1; i >= 0; i--) {
    const v = list[i];
    if (!v.launch) continue;
    if (channel && !v.affects.includes(channel)) continue;
    if (!inZoneShape(pos, v)) continue;
    const worldV = v.global ? [...v.launch] : qRotate(v.q, v.launch);
    const spd = Math.hypot(worldV[0], worldV[1], worldV[2]);
    const clamped = spd > LAUNCH_MAX_SPEED ? worldV.map((c) => (c * LAUNCH_MAX_SPEED) / spd) : worldV;
    return { velocity: clamped, local: [...v.launch], volumeId: v.id };
  }
  return null;
}

/** KHR_materials_volume's attenuation as the per-metre absorption σ shared/water.js reads: σ = −ln(c) / d (absent → undefined). */
export function absorptionOf(w) {
  if (w?.attenuationColor === undefined && w?.attenuationDistance === undefined) return undefined;
  const c = v3(w.attenuationColor) ? w.attenuationColor : [1, 1, 1], d = fin(w.attenuationDistance) && w.attenuationDistance > 0 ? w.attenuationDistance : Infinity;
  return c.map((x) => -Math.log(Math.max(1e-6, Math.min(1, x))) / d);
}

/** The waters and airs shared/water.js reads, from zonesOf: the bodies' (globals left to the level's own readers) as waterParams
 *  plus {toLocal, id, priority, top, bottom, q, color, opacity, kind, flow, density}; the exclusions as boxes with toLocal, priority and bodies. */
export function waterVolumes({ bodies = [], exclusions = [] } = {}) {
  const waters = bodies.filter((b) => !b.global).map((b) => {
    const w = b.water, h = b.top - b.bottom;
    const p = waterParams({ center: [b.center[0], b.bottom + h / 2, b.center[2]], size: [b.size[0], h, b.size[2]], waves: w.waves, absorption: absorptionOf(w), scatter: w.scatterColor });
    const c = p.center, qi = qConj(b.q ?? [0, 0, 0, 1]), toLocal = (x) => qRotate(qi, [x[0] - c[0], x[1] - c[1], x[2] - c[2]]);
    return { ...p, toLocal, id: b.id, priority: b.priority, top: b.top, bottom: b.bottom, q: b.q, color: w.color, opacity: w.opacity, kind: w.kind, flow: w.flow, density: fin(w.density) ? w.density : 1000 };
  });
  const airs = exclusions.map((x) => ({ id: x.id, priority: x.priority, bodies: x.bodies, center: x.center, size: x.size, q: x.q, toLocal: x.toLocal }));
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
  if (g && p[1] <= g.top && !volumes.airs.some((a) => inBox(p, a) && excludes(a, AT_WORLD))) return { medium: "water", level: g.top, flow: worldFlow(g.water.flow, null), body: g.id, priority: g.priority };
  return { medium: "air", level: null, flow: null, body: null, priority: null };
}

/** @world's level at p as the client's walk and level dive read it: `level`, or null where the point (lowered to the
 *  surface if above it) is in a pocket that keeps @world's water out. No pockets, no change. */
export function worldLevelAt(p, zones, level, { volumes = waterVolumes(zones) } = {}) {
  if (!fin(level)) return null;
  const q = [p[0], Math.min(p[1], level), p[2]];
  return volumes.airs.some((a) => inBox(q, a) && excludes(a, AT_WORLD)) ? null : level;
}

/** What the GPU fog reads (client/lib/realize/water-volumes.js): the highest `maxWater` bodies (slots 1.., slot 0 @world's level), the
 *  last `maxAir` pockets, and each pocket's mask of the slots it clears (bit 0 the level, bit i+1 waters[i]): excludes(). */
export function fogSlots({ waters = [], airs = [] } = {}, { maxWater = MAX_WATER, maxAir = MAX_AIR } = {}) {
  const ws = waters.slice(-maxWater), as = airs.slice(-maxAir);
  const masks = as.map((a) => [AT_WORLD, ...ws].reduce((m, w, i) => (excludes(a, w) ? m | (1 << i) : m), 0));
  return { waters: ws, airs: as, masks };
}

/** Does world point `p` lie inside an oriented zone `{shape, size?, radius?, height?, toLocal}`? */
export function inZoneShape(p, z) {
  if (!z || !p) return false;
  if (z.global === true) return true;
  const l = z.toLocal(p);
  if (z.shape === "box") return l.every((v, k) => Math.abs(v) <= z.size[k] / 2);
  if (z.shape === "sphere") return l[0] * l[0] + l[1] * l[1] + l[2] * l[2] <= z.radius * z.radius;
  if (z.shape === "cylinder") return Math.abs(l[1]) <= z.height / 2 && l[0] * l[0] + l[2] * l[2] <= z.radius * z.radius;
  if (z.shape === "capsule") {
    const halfSeg = Math.max(0, z.height / 2 - z.radius);
    const cy = Math.max(-halfSeg, Math.min(halfSeg, l[1]));
    const dy = l[1] - cy;
    return l[0] * l[0] + dy * dy + l[2] * l[2] <= z.radius * z.radius;
  }
  return false;
}

/** The audio volumes (componentspec audio-volume on a non-global box/sphere/capsule/cylinder zone; Unreal Audio Volume /
 *  Mozilla Hubs Audio Zone) in world space, sorted priority ascending then id (last containing volume wins for room params). */
export function audioVolumesOf(st, { poseOf = (id) => worldPose(st, id) } = {}) {
  const out = [];
  for (const id of Object.keys(st?.entities ?? {})) {
    const c = st.entities[id]?.c ?? {}, a = c["audio-volume"], z = c.zone;
    if (id === "@world" || !a || typeof a !== "object" || !z || z.global === true || offChain(st, id)) continue;
    const shape = z.shape;
    if (!["box", "sphere", "capsule", "cylinder"].includes(shape)) continue;
    if (shape === "box" && !v3(z.size)) continue;
    if ((shape === "sphere" || shape === "capsule" || shape === "cylinder") && !(fin(z.radius) && z.radius > 0)) continue;
    if ((shape === "capsule" || shape === "cylinder") && !(fin(z.height) && z.height > 0)) continue;
    const pose = poseOf(id); if (!pose) continue;
    const scale = v3(pose.scale) ? pose.scale.map(Math.abs) : [1, 1, 1];
    const q = pose.q ?? [0, 0, 0, 1], center = [...pose.pos];
    const priority = Number.isInteger(z.priority) ? z.priority : 0;
    const toLocal = (p) => qRotate(qConj(q), [p[0] - center[0], p[1] - center[1], p[2] - center[2]]);
    const label = (typeof a.label === "string" && a.label.trim()) || (typeof c.name === "string" && c.name.trim()) || id;
    const inOut = fin(a.inOut) ? a.inOut : 1;
    const outIn = fin(a.outIn) ? a.outIn : 1;
    const audioRadius = fin(a.radius) && a.radius > 0 ? a.radius : null;
    const audioNear = fin(a.near) && a.near > 0 ? (audioRadius != null ? Math.min(a.near, TAPER_START * audioRadius) : a.near) : null;
    const base = { id, priority, label, inOut, outIn, audioNear, audioRadius, shape, center, q, toLocal };
    if (shape === "box") out.push({ ...base, size: z.size.map((x, i) => Math.abs(x) * scale[i]) });
    else if (shape === "sphere") out.push({ ...base, radius: z.radius * Math.max(scale[0], scale[1], scale[2]) });
    else out.push({ ...base, radius: z.radius * Math.max(scale[0], scale[2]), height: z.height * scale[1] });
  }
  return out.sort(cmp);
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

const READS = new Set(["zone", "water", "water-exclusion", "physics-volume", "audio-volume", "wind", "plot", "disabled"]);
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
