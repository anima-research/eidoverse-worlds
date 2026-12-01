import { terrainParams, makeHeightField } from '../../shared/terrainmath.js';
import { sinT, cosT } from '../../shared/simmath.js';

export const SIM_ID = 'eidosim@0.5.0';
const V1 = 'eidosim@0.1.0';
const V2 = 'eidosim@0.2.0';
const V3 = 'eidosim@0.3.0';
const V4 = 'eidosim@0.4.0';
const CARRIED = new Set([V1, V2, V3, V4, SIM_ID]);
const lawOf = (name) => name === V1 ? 1 : name === V2 ? 2 : name === V3 ? 3 : name === V4 ? 4 : name === SIM_ID ? 5 : 0;

const G = 9.8;
const RESTITUTION = 0.45;
const BOUNCE_FRICTION = 0.75;
const GROUND_FRICTION = 0.85;
const REST_SPEED2 = 0.0225;
const MAX_POWER = 20;
const MIN_TICK_MS = 16, MAX_TICK_MS = 1000;
const MAX_FLIGHT_TICKS = 20000;
const STEP_DOWN = 0.3;

/** @typedef {{ p: number[], v: number[], yaw: number, ground: number,
 *              seq: number, born: number, resting: boolean,
 *              box?: number[][] | null, scale?: number,
 *              ext?: { cx: number, cz: number, hx: number, hz: number, y0: number, y1: number } | null,
 *              on?: string | null }} SimBody */
/** @typedef {{ epoch: { sim: string, tickMs: number, ts: number, seq: number,
 *                       foreign?: boolean } | null,
 *              tick: number, bodies: Record<string, SimBody>,
 *              terrain?: ReturnType<typeof terrainParams> | null,
 *              boxes?: Record<string, number[][]>,
 *              statics?: Record<string, { aabb: number[][] }> }} SimState */

/** @returns {SimState} */
export const emptySim = () => ({ epoch: null, tick: 0, bodies: {}, terrain: null });

/** The Covenant-IV quantization: the first tick boundary at or after ts.
 *  @param {SimState} sim @param {number} ts */
export function tickOf(sim, ts) {
  if (!sim.epoch) return 0;
  const raw = (ts - sim.epoch.ts) / sim.epoch.tickMs;
  const t = Math.ceil(raw);
  return t > 0 ? t : 0;
}

const vec3ok = (a) => Array.isArray(a) && a.length === 3
  && Number.isFinite(a[0]) && Number.isFinite(a[1]) && Number.isFinite(a[2]);
const boxOk = (b) => Array.isArray(b) && b.length === 2 && vec3ok(b[0]) && vec3ok(b[1])
  && b[0][0] <= b[1][0] && b[0][1] <= b[1][1] && b[0][2] <= b[1][2];

function extentsOf(box, scale, yaw) {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const cx = (box[0][0] + box[1][0]) * 0.5 * s, cz = (box[0][2] + box[1][2]) * 0.5 * s;
  const hx = (box[1][0] - box[0][0]) * 0.5 * s, hz = (box[1][2] - box[0][2]) * 0.5 * s;
  const c = cosT(yaw), sn = sinT(yaw);
  const ac = Math.abs(c), as = Math.abs(sn);
  return { cx: cx * c + cz * sn, cz: -cx * sn + cz * c,
    hx: hx * ac + hz * as, hz: hx * as + hz * ac, y0: box[0][1] * s, y1: box[1][1] * s };
}
const aabbAt = (p, e) => [[p[0] + e.cx - e.hx, p[1] + e.y0, p[2] + e.cz - e.hz],
  [p[0] + e.cx + e.hx, p[1] + e.y1, p[2] + e.cz + e.hz]];

function setStatic(sim, id, ent) {
  if (!sim.statics) return;
  const box = ent && typeof ent.lib === 'string' ? sim.boxes?.[ent.lib] : null;
  if (!box || !vec3ok(ent.pos)) { delete sim.statics[id]; return; }
  const e = extentsOf(box, ent.scale, typeof ent.yaw === 'number' ? ent.yaw : 0);
  sim.statics[id] = { aabb: aabbAt(ent.pos, e) };
}
function restStatic(sim, id, b) {
  if (!sim.statics || !b.ext) return;
  sim.statics[id] = { aabb: aabbAt(b.p, b.ext) };
}

function sweepMotion(sim, id, b, dt, hf) {
  const e = b.ext;
  let remaining = dt;
  for (let contacts = 0; contacts < 8 && remaining > 0; contacts++) {
    const d = [b.v[0] * remaining, b.v[1] * remaining, b.v[2] * remaining];
    const [lo, hi] = aabbAt(b.p, e);
    let hitT = Infinity, hitAxis = -1, hit = null;
    const floor = hf ? hf(b.p[0], b.p[2]) : b.ground;
    const floorT = d[1] < 0 ? Math.max(0, (floor - b.p[1]) / d[1]) : Infinity;
    if (floorT <= 1) { hitT = floorT; hitAxis = 1; }
    for (const sid in sim.statics) {
      if (sid === id) continue;
      const s = sim.statics[sid].aabb;
      let enter = -Infinity, exit = Infinity, axis = -1;
      for (let k = 0; k < 3; k++) {
        if (d[k] === 0) {
          if (hi[k] <= s[0][k] || lo[k] >= s[1][k]) { enter = Infinity; break; }
          continue;
        }
        const inv = 1 / d[k];
        const a = (d[k] > 0 ? s[0][k] - hi[k] : s[1][k] - lo[k]) * inv;
        const z = (d[k] > 0 ? s[1][k] - lo[k] : s[0][k] - hi[k]) * inv;
        if (a > enter) { enter = a; axis = k; }
        if (z < exit) exit = z;
      }
      if (enter >= 0 && enter <= 1 && enter < exit && enter < hitT) {
        hitT = enter; hitAxis = axis; hit = s;
      }
    }
    if (hitT === Infinity) {
      for (let k = 0; k < 3; k++) b.p[k] = b.p[k] + d[k];
      return;
    }
    for (let k = 0; k < 3; k++) b.p[k] = b.p[k] + d[k] * hitT;
    if (!hit) b.p[1] = hf ? hf(b.p[0], b.p[2]) : b.ground;
    else if (hitAxis === 0) b.p[0] = d[0] > 0 ? hit[0][0] - e.hx - e.cx : hit[1][0] + e.hx - e.cx;
    else if (hitAxis === 2) b.p[2] = d[2] > 0 ? hit[0][2] - e.hz - e.cz : hit[1][2] + e.hz - e.cz;
    else b.p[1] = d[1] > 0 ? hit[0][1] - e.y1 : hit[1][1] - e.y0;
    if (hitAxis === 1 && d[1] < 0) {
      if (-b.v[1] > 2 * G * dt) {
        b.v[1] = -b.v[1] * RESTITUTION;
        b.v[0] = b.v[0] * BOUNCE_FRICTION;
        b.v[2] = b.v[2] * BOUNCE_FRICTION;
      } else b.v[1] = 0;
    } else {
      b.v[hitAxis] = -b.v[hitAxis] * RESTITUTION;
      for (let k = 0; k < 3; k++) if (k !== hitAxis) b.v[k] = b.v[k] * BOUNCE_FRICTION;
    }
    remaining = remaining * (1 - hitT);
  }
}

/** Advance every live body to `toTick` by fixed steps. Pure of wall time.
 *  @param {SimState} sim @param {number} toTick */
export function advanceSim(sim, toTick) {
  if (!sim.epoch || sim.epoch.foreign) { sim.tick = toTick > sim.tick ? toTick : sim.tick; return sim; }
  const dt = sim.epoch.tickMs / 1000;
  const law = lawOf(sim.epoch.sim);
  const v2 = law >= 2, v3 = law >= 3, v4 = law >= 4, v5 = law >= 5;
  const hf = v2 && sim.terrain ? heightFieldOf(sim) : null;
  let live = 0;
  for (const id in sim.bodies) if (!sim.bodies[id].resting) live++;
  if (!live) { if (toTick > sim.tick) sim.tick = toTick; return sim; }
  while (sim.tick < toTick) {
    sim.tick++;
    for (const id in sim.bodies) {
      const b = sim.bodies[id];
      if (b.resting) continue;
      const prevBottom = b.ext ? b.p[1] + b.ext.y0 : b.p[1];
      const p0x = b.p[0], p0y = b.p[1], p0z = b.p[2];
      b.v[1] = b.v[1] - G * dt;
      b.p[0] = b.p[0] + b.v[0] * dt;
      b.p[1] = b.p[1] + b.v[1] * dt;
      b.p[2] = b.p[2] + b.v[2] * dt;
      let g = hf ? hf(b.p[0], b.p[2]) : b.ground;
      let sweptLanding = false;
      if (v5 && b.ext && sim.statics) {
        b.p[0] = p0x; b.p[1] = p0y; b.p[2] = p0z;
        sweepMotion(sim, id, b, dt, hf);
        g = hf ? hf(b.p[0], b.p[2]) : b.ground;
      } else if (v4 && b.ext && sim.statics) {
        const dx = b.p[0] - p0x, dy = b.p[1] - p0y, dz = b.p[2] - p0z;
        const e = b.ext;
        const lo = [p0x + e.cx - e.hx, p0y + e.y0, p0z + e.cz - e.hz];
        const hi = [p0x + e.cx + e.hx, p0y + e.y1, p0z + e.cz + e.hz];
        const d = [dx, dy, dz];
        let hitT = Infinity, hitAxis = -1, hitId = null;
        for (const sid in sim.statics) {
          if (sid === id) continue;
          const s = sim.statics[sid].aabb;
          let tEnter = -Infinity, tExit = Infinity, axis = -1;
          for (let k = 0; k < 3; k++) {
            if (d[k] === 0) {
              if (hi[k] <= s[0][k] || lo[k] >= s[1][k]) { tEnter = Infinity; break; }
              continue;
            }
            const inv = 1 / d[k];
            const tA = (d[k] > 0 ? s[0][k] - hi[k] : s[1][k] - lo[k]) * inv;
            const tB = (d[k] > 0 ? s[1][k] - lo[k] : s[0][k] - hi[k]) * inv;
            if (tA > tEnter) { tEnter = tA; axis = k; }
            if (tB < tExit) tExit = tB;
          }
          if (tEnter >= 0 && tEnter <= 1 && tEnter < tExit && tEnter < hitT) { hitT = tEnter; hitAxis = axis; hitId = sid; }
        }
        if (hitId !== null) {
          const s = sim.statics[hitId].aabb;
          b.p[0] = hitAxis === 0 ? (dx > 0 ? s[0][0] - e.hx - e.cx : s[1][0] + e.hx - e.cx) : p0x + dx * hitT;
          b.p[2] = hitAxis === 2 ? (dz > 0 ? s[0][2] - e.hz - e.cz : s[1][2] + e.hz - e.cz) : p0z + dz * hitT;
          b.p[1] = hitAxis === 1 ? (dy > 0 ? s[0][1] - e.y1 : s[1][1] - e.y0) : p0y + dy * hitT;
          if (hitAxis === 1 && dy < 0) {
            g = s[1][1] - e.y0; b.on = hitId; sweptLanding = true;
            if (-b.v[1] > 2 * G * dt) {
              b.v[1] = -b.v[1] * RESTITUTION;
              b.v[0] = b.v[0] * BOUNCE_FRICTION;
              b.v[2] = b.v[2] * BOUNCE_FRICTION;
            } else {
              b.v[1] = 0;
            }
          } else {
            b.v[hitAxis] = -b.v[hitAxis] * RESTITUTION;
            for (let k = 0; k < 3; k++) if (k !== hitAxis && k !== 1) b.v[k] = b.v[k] * BOUNCE_FRICTION;
            if (hitAxis !== 1) b.v[1] = b.v[1] * BOUNCE_FRICTION;
          }
          g = hf ? Math.max(g, hf(b.p[0], b.p[2])) : g;
        }
      }
      if (v3 && b.ext && sim.statics && !sweptLanding) {
        let on = null;
        let bb = aabbAt(b.p, b.ext);
        for (const sid in sim.statics) {
          if (sid === id) continue;
          const s = sim.statics[sid].aabb;
          if (bb[1][0] <= s[0][0] || bb[0][0] >= s[1][0] || bb[1][2] <= s[0][2] || bb[0][2] >= s[1][2]) continue;
          if (prevBottom >= s[1][1]) {
            const gs = s[1][1] - b.ext.y0;
            if (gs > g) { g = gs; on = sid; }
          } else if (bb[1][1] > s[0][1] && bb[0][1] < s[1][1]) {
            const px = Math.min(bb[1][0] - s[0][0], s[1][0] - bb[0][0]);
            const pz = Math.min(bb[1][2] - s[0][2], s[1][2] - bb[0][2]);
            if (px <= pz) {
              const toward = (b.p[0] + b.ext.cx) < (s[0][0] + s[1][0]) * 0.5;
              b.p[0] = b.p[0] + (toward ? -px : px);
              b.v[0] = -b.v[0] * RESTITUTION;
              b.v[2] = b.v[2] * BOUNCE_FRICTION;
            } else {
              const toward = (b.p[2] + b.ext.cz) < (s[0][2] + s[1][2]) * 0.5;
              b.p[2] = b.p[2] + (toward ? -pz : pz);
              b.v[2] = -b.v[2] * RESTITUTION;
              b.v[0] = b.v[0] * BOUNCE_FRICTION;
            }
            bb = aabbAt(b.p, b.ext);
          }
        }
        b.on = on;
      }
      if (sweptLanding) {
      } else if (b.p[1] < g && b.v[1] < 0) {
        b.p[1] = g;
        if (-b.v[1] > 2 * G * dt) {
          b.v[1] = -b.v[1] * RESTITUTION;
          b.v[0] = b.v[0] * BOUNCE_FRICTION;
          b.v[2] = b.v[2] * BOUNCE_FRICTION;
        } else {
          b.v[1] = 0;
        }
      } else if (v2 && b.p[1] <= g && b.v[1] >= 0) {
        b.p[1] = g;
        b.v[1] = 0;
      } else if (v2 && b.v[1] === 0) {
        if (!v3 || b.p[1] - g <= STEP_DOWN) b.p[1] = g;
      }
      if (b.p[1] === g && b.v[1] === 0) {
        b.v[0] = b.v[0] * GROUND_FRICTION;
        b.v[2] = b.v[2] * GROUND_FRICTION;
        if (b.v[0] * b.v[0] + b.v[2] * b.v[2] < REST_SPEED2) {
          b.v[0] = 0; b.v[2] = 0; b.resting = true;
          if (v3) restStatic(sim, id, b);
        }
      }
      if (!b.resting && sim.tick - b.born > MAX_FLIGHT_TICKS) {
        b.v[0] = 0; b.v[1] = 0; b.v[2] = 0;
        b.p[1] = hf ? hf(b.p[0], b.p[2]) : b.ground;
        b.resting = true;
        if (v3) restStatic(sim, id, b);
      }
      if (b.resting) live--;
    }
    if (!live) { if (toTick > sim.tick) sim.tick = toTick; break; }
  }
  return sim;
}

const _fields = new WeakMap();
function heightFieldOf(sim) {
  let f = _fields.get(sim.terrain);
  if (!f) { f = makeHeightField(sim.terrain); _fields.set(sim.terrain, f); }
  return f;
}

const RELEASERS = new Set(['place', 'spawn', 'remove', 'mount', 'dismount', 'motion', 'light']);
const RESEATERS = new Set(['place', 'spawn', 'dismount', 'light']);

/** Fold one entry into the sim. Total, like the instant fold: nothing here
 *  may throw, and a malformed intent shapes nothing. Call AFTER foldEntry.
 *  @param {SimState} sim
 *  @param {{ seq: number, ts: number, actor: string, verb: string,
 *            args: Record<string, unknown> }} entry
 *  @param {{ entities: Record<string, { pos: number[], yaw?: number, lib?: string, scale?: number }> }} st
 *    the instant fold, already folded through this entry */
export function simEntry(sim, entry, st) {
  const a = /** @type {any} */ (entry.args);
  if (entry.verb === 'epoch') {
    if (a && a.sim === null) {
      if (!sim.epoch) return;
      sim.epoch = null; sim.tick = 0; sim.bodies = {}; sim.terrain = null;
      delete sim.boxes; delete sim.statics;
      return;
    }
    const simName = typeof a?.sim === 'string' ? a.sim : null;
    const tickMs = a?.tickMs;
    if (!simName || !Number.isInteger(tickMs) || tickMs < MIN_TICK_MS || tickMs > MAX_TICK_MS) return;
    // A new epoch REPLACES — bodies of the old epoch are released to
    // wherever the last snapshot barrier (or the sequencer's epoch-release
    // places) left them; the barrier fold around the entry is what makes
    // this safe (PROTOCOL_v2 §3).
    sim.epoch = { sim: simName, tickMs, ts: entry.ts, seq: entry.seq,
      ...(CARRIED.has(simName) ? {} : { foreign: true }) };
    sim.tick = 0;
    sim.bodies = {};
    sim.terrain = simName !== V1 && CARRIED.has(simName) && /** @type {any} */(st)?.terrain
      ? terrainParams(/** @type {any} */(st).terrain) : null;
    if (lawOf(simName) >= 3) {
      sim.boxes = {};
      const bx = a.boxes;
      if (bx && typeof bx === 'object' && !Array.isArray(bx)) {
        for (const lib in bx) if (boxOk(bx[lib])) sim.boxes[lib] = bx[lib];
      }
      sim.statics = {};
      const ents = st?.entities ?? {};
      for (const id in ents) setStatic(sim, id, ents[id]);
    } else {
      delete sim.boxes; delete sim.statics;
    }
    return;
  }
  if (!sim.epoch || sim.epoch.foreign) return;
  const v3 = lawOf(sim.epoch.sim) >= 3;
  if (entry.verb === 'terrain' && sim.epoch.sim !== V1) {
    advanceSim(sim, tickOf(sim, entry.ts));
    sim.terrain = terrainParams(a ?? {});
    sim.bodies = {};
    if (sim.statics) {
      sim.statics = {};
      const ents = st?.entities ?? {};
      for (const id in ents) setStatic(sim, id, ents[id]);
    }
    return;
  }
  if (entry.verb === 'punt') {
    if (!a?.id || !vec3ok(a.dir)) return;
    const ent = st.entities[a.id];
    if (!ent || !vec3ok(ent.pos)) return;
    const len2 = a.dir[0] * a.dir[0] + a.dir[1] * a.dir[1] + a.dir[2] * a.dir[2];
    if (!(len2 > 0)) return;
    const len = Math.sqrt(len2);
    let power = Number.isFinite(a.power) ? a.power : 6;
    if (power <= 0) return;
    if (power > MAX_POWER) power = MAX_POWER;
    advanceSim(sim, tickOf(sim, entry.ts));
    const prior = sim.bodies[a.id];
    const p = prior ? prior.p : [ent.pos[0], ent.pos[1], ent.pos[2]];
    const ground = prior ? prior.ground : ent.pos[1];
    const yaw = typeof ent.yaw === 'number' ? ent.yaw : 0;
    const k = power / len;
    delete sim.bodies[a.id];
    const body = { p, v: [a.dir[0] * k, a.dir[1] * k, a.dir[2] * k],
      yaw, ground, seq: entry.seq, born: sim.tick, resting: false };
    if (v3) {
      const box = typeof ent.lib === 'string' ? sim.boxes?.[ent.lib] ?? null : null;
      const scale = Number.isFinite(ent.scale) && ent.scale > 0 ? ent.scale : 1;
      Object.assign(body, { box, scale, ext: box ? extentsOf(box, scale, yaw) : null, on: null });
      if (sim.statics) delete sim.statics[a.id];
    }
    sim.bodies[a.id] = body;
    return;
  }
  if (v3 && entry.verb === 'spawn' && a?.id && typeof a.lib === 'string' && boxOk(a.box)) {
    sim.boxes[a.lib] = a.box;
  }
  if (RELEASERS.has(entry.verb) && a?.id != null) {
    if (v3 && sim.statics) {
      advanceSim(sim, tickOf(sim, entry.ts));
      if (RESEATERS.has(entry.verb)) setStatic(sim, a.id, st.entities[a.id]);
      else delete sim.statics[a.id];
    }
    if (sim.bodies[a.id]) delete sim.bodies[a.id];
  }
}

/** The composition read: where the sim says this entity is, or null if the
 *  instant fold owns it. @param {SimState} sim @param {string} id */
export function simPose(sim, id) {
  const b = sim.bodies[id];
  return b ? { p: b.p, yaw: b.yaw, resting: b.resting } : null;
}

/** Deterministic serialization for digests and wire — plain JSON is exact
 *  (ECMA number formatting is shortest-round-trip), keys in insertion
 *  order, which the fold makes deterministic. `terrain`, `boxes` and
 *  `statics` ride so a restored snapshot grounds and collides exactly as the
 *  live fold did; older laws carry none of them, so their JSON is unchanged. */
export const simSnapshot = (sim) => ({ epoch: sim.epoch, tick: sim.tick, bodies: sim.bodies,
  ...(sim.terrain ? { terrain: sim.terrain } : {}),
  ...(sim.boxes ? { boxes: sim.boxes } : {}),
  ...(sim.statics ? { statics: sim.statics } : {}) });
