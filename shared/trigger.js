// shared/trigger.js — 10 Hz swept trigger zones (box/sphere/capsule/cylinder),
// spatial-hashed O(moving) sweep, per-entrant cooldown, follow consent & self-exclusion,
// event rate caps (200/s world, 20/s source), and 3-step disconnectActor() lifecycle.
// Pure JS: zero Node/DOM dependencies.

import { qRotate, qConj } from "./rot.js";
import { worldPose, offChain } from "./protocol/sim-layer.js";
import { PERSON_ID } from "./protocol/ids.js";
import * as R from "./protocol/roles.js";
import { parsePlayAddr } from "./play.js";
import { readVarDef } from "./vars.js";
import { clearPersonTags, matchesAnyTagPattern, matchesWho } from "./tags.js";
import { getTrustedTagsFor } from "./rules.js";

export const TRIGGER_HZ = 10;
export const TRIGGER_DT_MS = 1000 / TRIGGER_HZ;
export const WORLD_EVENT_CAP = 200;
export const SOURCE_EVENT_CAP = 20;
const CELL_SIZE = 4;
const MAX_CELLS = 64;
const EPS = 1e-12;

const fin = Number.isFinite;
const v3 = (x) => Array.isArray(x) && x.length === 3 && x.every(fin);

function toLocalPoint(p, zone) {
  if (typeof zone.toLocal === "function") return zone.toLocal(p);
  const c = zone.center ?? [0, 0, 0];
  const d = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
  const q = zone.q;
  return Array.isArray(q) && q.length === 4 ? qRotate(qConj(q), d) : d;
}

/** Exact minimum squared distance between 3D segments [a0, a1] and [b0, b1] (Ericson, RTCD §5.1.9). */
function segSegDistSq(a0, a1, b0, b1) {
  const d1x = a1[0] - a0[0], d1y = a1[1] - a0[1], d1z = a1[2] - a0[2];
  const d2x = b1[0] - b0[0], d2y = b1[1] - b0[1], d2z = b1[2] - b0[2];
  const rx = a0[0] - b0[0], ry = a0[1] - b0[1], rz = a0[2] - b0[2];
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;

  let s = 0, t = 0;
  if (a <= EPS && e <= EPS) {
    return rx * rx + ry * ry + rz * rz;
  }
  if (a <= EPS) {
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= EPS) {
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom !== 0 ? Math.max(0, Math.min(1, (b * f - c * e) / denom)) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.max(0, Math.min(1, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.max(0, Math.min(1, (b - c) / a));
      }
    }
  }
  const cx = (a0[0] + d1x * s) - (b0[0] + d2x * t);
  const cy = (a0[1] + d1y * s) - (b0[1] + d2y * t);
  const cz = (a0[2] + d1z * s) - (b0[2] + d2z * t);
  return cx * cx + cy * cy + cz * cz;
}

/** Swept segment intersection against a bounded zone (`box`, `sphere`, `capsule`, `cylinder`).
 *  Ensures fast movers (e.g. 8 m/s golf ball across a 0.14 m cup) never tunnel through a trigger. */
export function segmentIntersectsZone(p0, p1, zone) {
  if (!zone || !v3(p0) || !v3(p1)) return false;
  const a = toLocalPoint(p0, zone);
  const b = toLocalPoint(p1, zone);
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const d = [dx, dy, dz];

  if (zone.shape === "box") {
    if (!v3(zone.size)) return false;
    let tmin = 0, tmax = 1;
    for (let i = 0; i < 3; i++) {
      const h = Math.abs(zone.size[i]) / 2;
      if (Math.abs(d[i]) <= EPS) {
        if (a[i] < -h || a[i] > h) return false;
      } else {
        const inv = 1 / d[i];
        let t1 = (-h - a[i]) * inv;
        let t2 = (h - a[i]) * inv;
        if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
        if (t1 > tmin) tmin = t1;
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) return false;
      }
    }
    return tmax >= 0 && tmin <= 1;
  }

  if (zone.shape === "sphere") {
    const r = zone.radius;
    if (!(fin(r) && r > 0)) return false;
    const lenSq = dx * dx + dy * dy + dz * dz;
    const t = lenSq > EPS ? Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy + a[2] * dz) / lenSq)) : 0;
    const cx = a[0] + dx * t, cy = a[1] + dy * t, cz = a[2] + dz * t;
    return cx * cx + cy * cy + cz * cz <= r * r + EPS;
  }

  if (zone.shape === "cylinder") {
    const r = zone.radius, h = zone.height;
    if (!(fin(r) && r > 0 && fin(h) && h > 0)) return false;
    const hy = h / 2;
    let t0 = 0, t1 = 1;
    if (Math.abs(dy) <= EPS) {
      if (a[1] < -hy || a[1] > hy) return false;
    } else {
      let ta = (-hy - a[1]) / dy;
      let tb = (hy - a[1]) / dy;
      if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
      if (ta > t0) t0 = ta;
      if (tb < t1) t1 = tb;
      if (t0 > t1) return false;
    }
    const ax = a[0] + dx * t0, az = a[2] + dz * t0;
    const sdx = dx * (t1 - t0), sdz = dz * (t1 - t0);
    const lenSq = sdx * sdx + sdz * sdz;
    const u = lenSq > EPS ? Math.max(0, Math.min(1, -(ax * sdx + az * sdz) / lenSq)) : 0;
    const cx = ax + sdx * u, cz = az + sdz * u;
    return cx * cx + cz * cz <= r * r + EPS;
  }

  if (zone.shape === "capsule") {
    const r = zone.radius, h = zone.height;
    if (!(fin(r) && r > 0 && fin(h) && h > 0)) return false;
    const halfSeg = Math.max(0, h / 2 - r);
    if (halfSeg <= EPS) {
      const lenSq = dx * dx + dy * dy + dz * dz;
      const t = lenSq > EPS ? Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy + a[2] * dz) / lenSq)) : 0;
      const cx = a[0] + dx * t, cy = a[1] + dy * t, cz = a[2] + dz * t;
      return cx * cx + cy * cy + cz * cz <= r * r + EPS;
    }
    const distSq = segSegDistSq(a, b, [0, -halfSeg, 0], [0, halfSeg, 0]);
    return distSq <= r * r + EPS;
  }

  return false;
}

/** Point containment test against a bounded zone. */
export function pointInZone(p, zone) {
  return segmentIntersectsZone(p, p, zone);
}

/** Compute a conservative world-space AABB for a trigger zone (for spatial hashing). */
export function zoneWorldAabb(zone) {
  const c = zone.center;
  if (zone.shape === "sphere") {
    const r = zone.radius;
    return { min: [c[0] - r, c[1] - r, c[2] - r], max: [c[0] + r, c[1] + r, c[2] + r] };
  }
  const hx = zone.shape === "box" ? zone.size[0] / 2 : zone.radius;
  const hy = zone.shape === "box" ? zone.size[1] / 2 : zone.height / 2;
  const hz = zone.shape === "box" ? zone.size[2] / 2 : zone.radius;
  const q = zone.q ?? [0, 0, 0, 1];
  const ax = qRotate(q, [1, 0, 0]);
  const ay = qRotate(q, [0, 1, 0]);
  const az = qRotate(q, [0, 0, 1]);
  const ex = Math.abs(ax[0]) * hx + Math.abs(ay[0]) * hy + Math.abs(az[0]) * hz;
  const ey = Math.abs(ax[1]) * hx + Math.abs(ay[1]) * hy + Math.abs(az[1]) * hz;
  const ez = Math.abs(ax[2]) * hx + Math.abs(ay[2]) * hy + Math.abs(az[2]) * hz;
  return {
    min: [c[0] - ex, c[1] - ey, c[2] - ez],
    max: [c[0] + ex, c[1] + ey, c[2] + ez],
  };
}

/** Default consent check for `trigger.follow` targeting a literal person:
 *  fails closed (`false`) unless `w.presence.consent?.[personId]?.follow === true`. */
export function hasFollowConsent(presence, personId) {
  if (!presence || !personId) return false;
  const t = presence.consent?.[personId];
  return t?.follow === true;
}

/** Resolve `trigger.follow` (`TargetSpec`).
 *  Literal-person targets without `"follow"` consent fail closed to `null`. */
export function resolveTriggerFollow(follow, { consentFn = null, presence = null, triggerId = null } = {}) {
  if (follow === undefined || follow === null) return null;

  let personId = null;
  let bone = null;
  if (typeof follow === "string") {
    if (PERSON_ID.test(follow)) {
      personId = follow;
    } else if (follow.startsWith("@")) {
      return { kind: "word", word: follow };
    } else {
      return { kind: "thing", entityId: follow };
    }
  } else if (typeof follow === "object" && !Array.isArray(follow) && typeof follow.person === "string") {
    personId = follow.person;
    bone = typeof follow.bone === "string" ? follow.bone : null;
  } else {
    return null;
  }

  const allowed = typeof consentFn === "function"
    ? consentFn(personId, triggerId) === true
    : hasFollowConsent(presence, personId);
  if (!allowed) return null;
  return { kind: "person", personId, bone };
}

/** Check if entity `id` is disabled via folded state or `w.play` overlay (including ancestors). */
function isDisabledEff(st, play, id) {
  if (offChain(st, id)) return true;
  if (!play) return false;
  let cur = id;
  for (let n = 0; cur && n < 34; n++) {
    if (play.get?.(`${cur}/disabled.value`)?.value === true || play.get?.(`${cur}/disabled`)?.value === true) return true;
    cur = st.entities[cur]?.c?.parent?.to;
  }
  return false;
}

/** Walk ancestors of `id` and return the holder actorId if any ancestor (or `id` itself) is currently held. */
function holdingPersonOf(st, presence, id) {
  const holds = presence?.holds;
  if (!holds) return null;
  let cur = id;
  for (let n = 0; cur && n < 34; n++) {
    const h = holds[cur];
    if (h?.by) return h.by;
    cur = st.entities[cur]?.c?.parent?.to;
  }
  return null;
}

/** Is `entityId` equal to `candidate` or an ancestor of `triggerId`? */
function isSelfOrAncestor(st, triggerId, candidateId) {
  let cur = triggerId;
  for (let n = 0; cur && n < 34; n++) {
    if (cur === candidateId) return true;
    cur = st.entities[cur]?.c?.parent?.to;
  }
  return false;
}

/** Is `entityId` a movable thing eligible for `trigger.detect: ["things"]`? */
export function isMovableThing(st, play, id) {
  const e = st?.entities?.[id];
  if (!e || id === "@world") return false;
  if (isDisabledEff(st, play, id)) return false;
  const c = e.c ?? {};
  return c.physics?.kind === "dynamic"
    || c.grabbable !== undefined
    || c.motion !== undefined
    || c.drive !== undefined
    || c["live-pose"] !== undefined;
}

/** Build a runtime trigger zone descriptor for entity `id`, or `null` if inactive/invalid. */
export function triggerZoneOf(st, id, { play = null, presence = null, poseOf = null, consentFn = null } = {}) {
  const e = st?.entities?.[id];
  if (!e || id === "@world") return null;
  const c = e.c ?? {};
  const trig = c.trigger;
  const z = c.zone;
  if (!trig || typeof trig !== "object" || !z || typeof z !== "object" || z.global === true) return null;
  if (isDisabledEff(st, play, id)) return null;

  const shape = z.shape;
  if (!["box", "sphere", "capsule", "cylinder"].includes(shape)) return null;
  if (shape === "box" && !v3(z.size)) return null;
  if ((shape === "sphere" || shape === "capsule" || shape === "cylinder") && !(fin(z.radius) && z.radius > 0)) return null;
  if ((shape === "capsule" || shape === "cylinder") && !(fin(z.height) && z.height > 0)) return null;

  const resolvedFollow = trig.follow !== undefined
    ? resolveTriggerFollow(trig.follow, { consentFn, presence, triggerId: id })
    : null;

  let pose = typeof poseOf === "function" ? poseOf(id) : worldPose(st, id);
  if (resolvedFollow?.kind === "person") {
    const b = presence?.bodies?.[resolvedFollow.personId];
    if (b && v3(b.at)) {
      pose = { pos: b.at.slice(), q: pose?.q ?? [0, 0, 0, 1], scale: pose?.scale ?? [1, 1, 1] };
    }
  } else if (resolvedFollow?.kind === "thing" && st.entities[resolvedFollow.entityId]) {
    const fp = typeof poseOf === "function" ? poseOf(resolvedFollow.entityId) : worldPose(st, resolvedFollow.entityId);
    if (fp) pose = { pos: fp.pos.slice(), q: fp.q ?? [0, 0, 0, 1], scale: pose?.scale ?? [1, 1, 1] };
  }
  if (!pose || !v3(pose.pos)) return null;

  const scale = v3(pose.scale) ? pose.scale.map(Math.abs) : [1, 1, 1];
  const q = Array.isArray(pose.q) && pose.q.length === 4 && pose.q.every(fin) ? pose.q.slice() : [0, 0, 0, 1];
  const center = pose.pos.slice();
  const qi = qConj(q);
  const toLocal = (p) => qRotate(qi, [p[0] - center[0], p[1] - center[1], p[2] - center[2]]);

  const holder = holdingPersonOf(st, presence, id);
  const excludedPerson = resolvedFollow?.kind === "person" ? resolvedFollow.personId : holder;

  const detect = Array.isArray(trig.detect) && trig.detect.length ? trig.detect : ["bodies"];
  const cooldown = fin(trig.cooldown) && trig.cooldown >= 0 ? trig.cooldown : 0.15;
  const haptic = fin(trig.haptic) && trig.haptic >= 0 ? trig.haptic : 0;

  const base = {
    id,
    shape,
    center,
    q,
    toLocal,
    detect,
    who: trig.who ?? "basic",
    tags: Array.isArray(trig.tags) ? trig.tags : [],
    follow: resolvedFollow,
    excludedPerson,
    cooldown,
    haptic,
  };

  let zone;
  if (shape === "box") {
    zone = { ...base, size: z.size.map((x, i) => Math.abs(x) * scale[i]) };
  } else if (shape === "sphere") {
    zone = { ...base, radius: z.radius * Math.max(scale[0], scale[1], scale[2]) };
  } else {
    zone = { ...base, radius: z.radius * Math.max(scale[0], scale[2]), height: z.height * scale[1] };
  }
  zone.aabb = zoneWorldAabb(zone);
  return zone;
}

const cellCoord = (v) => Math.floor(v / CELL_SIZE);
const cellKey = (x, z) => `${x},${z}`;

function buildSpatialHash(zones) {
  const cells = new Map();
  const big = [];
  for (const z of zones) {
    const x0 = cellCoord(z.aabb.min[0]), x1 = cellCoord(z.aabb.max[0]);
    const z0 = cellCoord(z.aabb.min[2]), z1 = cellCoord(z.aabb.max[2]);
    if ((x1 - x0 + 1) * (z1 - z0 + 1) > MAX_CELLS) {
      big.push(z);
      continue;
    }
    for (let x = x0; x <= x1; x++) {
      for (let zz = z0; zz <= z1; zz++) {
        const k = cellKey(x, zz);
        let list = cells.get(k);
        if (!list) { list = []; cells.set(k, list); }
        list.push(z);
      }
    }
  }
  return { cells, big };
}

function querySpatialHash(hash, p0, p1) {
  const minX = Math.min(p0[0], p1[0]), maxX = Math.max(p0[0], p1[0]);
  const minZ = Math.min(p0[2], p1[2]), maxZ = Math.max(p0[2], p1[2]);
  const x0 = cellCoord(minX), x1 = cellCoord(maxX);
  const z0 = cellCoord(minZ), z1 = cellCoord(maxZ);
  const seen = new Set();
  const out = [];
  for (const z of hash.big) {
    seen.add(z.id);
    out.push(z);
  }
  if ((x1 - x0 + 1) * (z1 - z0 + 1) > MAX_CELLS * 4) {
    for (const list of hash.cells.values()) {
      for (const z of list) {
        if (!seen.has(z.id)) { seen.add(z.id); out.push(z); }
      }
    }
    return out;
  }
  for (let x = x0; x <= x1; x++) {
    for (let zz = z0; zz <= z1; zz++) {
      const list = hash.cells.get(cellKey(x, zz));
      if (!list) continue;
      for (const z of list) {
        if (!seen.has(z.id)) { seen.add(z.id); out.push(z); }
      }
    }
  }
  return out;
}

/** 10 Hz Swept Trigger Engine with per-entrant cooldown, follow consent, event rate caps, and disconnect lifecycle. */
export class TriggerEngine {
  constructor(w, opts = {}) {
    this.w = w;
    this.consentFn = opts.consentFn ?? null;
    this.roleOf = opts.roleOf ?? null;
    this.poseOf = opts.poseOf ?? null;
    this.onEvent = opts.onEvent ?? null;
    this.worldCap = opts.worldCap ?? WORLD_EVENT_CAP;
    this.sourceCap = opts.sourceCap ?? SOURCE_EVENT_CAP;

    this.occupants = new Map();
    this.cooldowns = new Map();
    this._worldEvTimes = [];
    this._sourceEvTimes = new Map();
    this._lastBodyPos = new Map();
    this._lastThingPos = new Map();
    this._lastSweepMs = 0;
  }

  /** Emit an event through `w.emitEvent` / `this.onEvent`, enforcing 200/s world and 20/s per-source caps. */
  emitEvent(ev) {
    const now = fin(ev.ts) ? Math.floor(ev.ts) : Math.floor(this.w?.now?.() ?? Date.now());
    const cutoff = now - 1000;

    while (this._worldEvTimes.length && this._worldEvTimes[0] <= cutoff) {
      this._worldEvTimes.shift();
    }
    if (this._worldEvTimes.length >= this.worldCap) return null;

    const src = ev.from ?? "@world";
    let srcTimes = this._sourceEvTimes.get(src);
    if (!srcTimes) { srcTimes = []; this._sourceEvTimes.set(src, srcTimes); }
    while (srcTimes.length && srcTimes[0] <= cutoff) {
      srcTimes.shift();
    }
    if (srcTimes.length >= this.sourceCap) return null;

    this._worldEvTimes.push(now);
    srcTimes.push(now);

    const payload = {
      event: ev.event,
      from: src,
      thing: ev.thing !== undefined ? ev.thing : (src === "@world" ? null : src),
      by: ev.by ?? null,
      data: ev.data ?? {},
      ts: now,
    };

    if (typeof this.w?.emitEvent === "function") {
      this.w.emitEvent(payload);
    } else if (typeof this.w?.onEvent === "function" && this.w.onEvent !== this.onEvent) {
      this.w.onEvent(payload);
    }
    if (typeof this.onEvent === "function" && this.onEvent !== this.w?.onEvent) {
      this.onEvent(payload);
    }
    return payload;
  }

  /** Emit `@world` `wake` event (on world load or after reset). */
  emitWake(now = this.w?.now?.() ?? Date.now()) {
    return this.emitEvent({ event: "wake", from: "@world", thing: null, by: null, data: {}, ts: now });
  }

  /** List all active trigger zones from current world state. */
  activeZones() {
    const st = this.w?.state?.();
    if (!st?.entities) return [];
    const zones = [];
    for (const id of Object.keys(st.entities)) {
      if (id === "@world" || !st.entities[id]?.c?.trigger) continue;
      const z = triggerZoneOf(st, id, {
        play: this.w.play,
        presence: this.w.presence,
        poseOf: this.poseOf,
        consentFn: this.consentFn,
      });
      if (z) zones.push(z);
    }
    return zones;
  }

  /** Return IDs of triggers currently following `personId` (with granted `"follow"` consent). */
  activeFollowers(personId) {
    if (!personId) return [];
    return this.activeZones()
      .filter((z) => z.follow?.kind === "person" && z.follow.personId === personId)
      .map((z) => z.id);
  }

  /** Update `<triggerId>/trigger.count` in `w.play` (`keep: "live"`). */
  _setCount(triggerId, count, now) {
    if (!this.w?.play) return;
    const addr = `${triggerId}/trigger.count`;
    if (count <= 0) {
      this.w.play.del(addr, null);
    } else {
      this.w.play.set(addr, count, { actor: null, keep: "live", seenBy: "everyone", by: null, ts: Math.floor(now) });
    }
  }

  _roleOf(st, actorId) {
    if (typeof this.roleOf === "function") return this.roleOf(actorId);
    const wc = st?.entities?.["@world"]?.c ?? {};
    const owners = Object.keys(wc).some((k) => k.startsWith("roles:") && R.isOwner(wc[k]));
    return R.roleIdOf(wc, actorId, { owners });
  }

  /** Check whether `mover` is eligible to trigger `zone`. */
  _eligible(st, zone, mover) {
    if (mover.kind === "body") {
      if (!zone.detect.includes("bodies")) return false;
      if (zone.excludedPerson && zone.excludedPerson === mover.id) return false;
      const tags = mover.tags ?? getTrustedTagsFor(this.w, st, mover.id, zone.id);
      const role = mover.role ?? this._roleOf(st, mover.id);
      if (!matchesWho(zone.who, role, tags)) return false;
      if (zone.tags.length > 0 && !matchesAnyTagPattern(tags, zone.tags)) return false;
      return true;
    }
    if (mover.kind === "thing") {
      if (!zone.detect.includes("things")) return false;
      if (isSelfOrAncestor(st, zone.id, mover.id)) return false;
      if (st?.entities?.[mover.id] && !isMovableThing(st, this.w?.play, mover.id)) return false;
      const thingTags = mover.tags ?? st?.entities?.[mover.id]?.c?.tags ?? [];
      if (zone.tags.length > 0 && !matchesAnyTagPattern(thingTags, zone.tags)) return false;
      return true;
    }
    return false;
  }

  /** Advance trigger sweep at timestamp `now` (ms) over dirty `movers`. */
  step(now, movers = []) {
    const st = this.w?.state?.();
    const emitted = [];
    if (!st?.entities) return emitted;

    const zones = this.activeZones();
    const zoneById = new Map(zones.map((z) => [z.id, z]));
    const hash = buildSpatialHash(zones);

    const recordEmit = (ev) => {
      const p = this.emitEvent(ev);
      if (p) emitted.push(p);
    };

    for (const mover of movers) {
      if (!mover || !mover.id || !v3(mover.p0) || !v3(mover.p1)) continue;
      const entrantKey = `${mover.kind}:${mover.id}`;
      const speed = fin(mover.speed) ? mover.speed : undefined;
      const by = mover.kind === "body" ? mover.id : (mover.by ?? null);

      const candidates = new Map();
      for (const z of querySpatialHash(hash, mover.p0, mover.p1)) {
        candidates.set(z.id, z);
      }
      for (const [tid, occ] of this.occupants) {
        if (occ.has(entrantKey) && zoneById.has(tid)) {
          candidates.set(tid, zoneById.get(tid));
        }
      }

      for (const zone of candidates.values()) {
        const occ = this.occupants.get(zone.id) ?? new Map();
        const wasInside = occ.has(entrantKey);
        const eligible = this._eligible(st, zone, mover);
        const sweptHit = eligible && segmentIntersectsZone(mover.p0, mover.p1, zone);
        const endInside = eligible && pointInZone(mover.p1, zone);

        if (!wasInside && sweptHit) {
          const cdKey = `${zone.id}\0${entrantKey}`;
          const lastMs = this.cooldowns.get(cdKey);
          const cooled = lastMs !== undefined && (now - lastMs) < zone.cooldown * 1000;
          if (!cooled) {
            this.cooldowns.set(cdKey, now);
            const prevCount = occ.size;
            occ.set(entrantKey, { kind: mover.kind, id: mover.id, by });
            this.occupants.set(zone.id, occ);
            const count = occ.size;
            this._setCount(zone.id, count, now);

            const data = {
              count,
              ...(mover.kind === "thing" ? { thing: mover.id } : {}),
              ...(speed !== undefined ? { speed } : {}),
            };
            const thingRef = mover.kind === "thing" ? mover.id : zone.id;

            if (prevCount === 0) {
              recordEmit({ event: "first-enter", from: zone.id, thing: thingRef, by, data, ts: now });
            }
            recordEmit({ event: "enter", from: zone.id, thing: thingRef, by, data, ts: now });

            if (!endInside) {
              occ.delete(entrantKey);
              const afterCount = occ.size;
              if (afterCount === 0) this.occupants.delete(zone.id);
              this._setCount(zone.id, afterCount, now);
              const leaveData = {
                count: afterCount,
                ...(mover.kind === "thing" ? { thing: mover.id } : {}),
                ...(speed !== undefined ? { speed } : {}),
              };
              recordEmit({ event: "leave", from: zone.id, thing: thingRef, by, data: leaveData, ts: now });
              if (afterCount === 0) {
                recordEmit({ event: "last-leave", from: zone.id, thing: thingRef, by, data: leaveData, ts: now });
              }
            }
          }
        } else if (wasInside && !endInside) {
          occ.delete(entrantKey);
          const afterCount = occ.size;
          if (afterCount === 0) this.occupants.delete(zone.id);
          this._setCount(zone.id, afterCount, now);
          const thingRef = mover.kind === "thing" ? mover.id : zone.id;
          const leaveData = {
            count: afterCount,
            ...(mover.kind === "thing" ? { thing: mover.id } : {}),
            ...(speed !== undefined ? { speed } : {}),
          };
          recordEmit({ event: "leave", from: zone.id, thing: thingRef, by, data: leaveData, ts: now });
          if (afterCount === 0) {
            recordEmit({ event: "last-leave", from: zone.id, thing: thingRef, by, data: leaveData, ts: now });
          }
        }
      }
    }

    return emitted;
  }

  /** Collect dirty bodies and moving things from `this.w` and run `step(now, movers)` at 10 Hz. */
  sweepWorld(now, extraBodies = []) {
    const st = this.w?.state?.();
    if (!st?.entities || st.status !== "ok") return [];
    const dtSec = this._lastSweepMs > 0 ? Math.max(0.001, (now - this._lastSweepMs) / 1000) : TRIGGER_DT_MS / 1000;
    this._lastSweepMs = now;

    const movers = [];

    const bodyMap = new Map();
    for (const [actorId, b] of Object.entries(this.w?.presence?.bodies ?? {})) {
      if (v3(b?.at)) bodyMap.set(actorId, b.at);
    }
    for (const b of extraBodies) {
      if (b?.id && v3(b.at)) bodyMap.set(b.id, b.at);
    }
    for (const [actorId, p1] of bodyMap) {
      const prev = this._lastBodyPos.get(actorId);
      const p0 = prev ?? p1;
      const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
      const moved = !prev || (dx * dx + dy * dy + dz * dz > EPS);
      if (moved) {
        const speed = Math.hypot(dx, dy, dz) / dtSec;
        movers.push({ kind: "body", id: actorId, p0, p1, speed, by: actorId });
        this._lastBodyPos.set(actorId, [p1[0], p1[1], p1[2]]);
      }
    }

    let sf = null;
    try { sf = this.w.sim?.(); } catch { sf = null; }
    const activeThings = new Set();
    if (sf?.launched && sf?.sim?.bodies) {
      for (const [id, l] of Object.entries(sf.launched)) {
        const b = sf.sim.bodies[id];
        if (!b || !v3(b.p)) continue;
        activeThings.add(id);
        const p1 = [b.p[0], b.p[1], b.p[2]];
        const prev = this._lastThingPos.get(id);
        const p0 = prev ?? worldPose(st, id)?.pos ?? p1;
        const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
        const moved = !prev || (dx * dx + dy * dy + dz * dz > EPS);
        if (moved) {
          const speed = v3(b.v) ? Math.hypot(b.v[0], b.v[1], b.v[2]) : Math.hypot(dx, dy, dz) / dtSec;
          const by = l?.by ?? (Array.isArray(l?.handled) ? l.handled[0] : null) ?? null;
          movers.push({ kind: "thing", id, p0, p1, speed, by });
          this._lastThingPos.set(id, p1);
        }
      }
    }
    for (const [id, h] of Object.entries(this.w?.presence?.holds ?? {})) {
      if (activeThings.has(id) || !v3(h?.pose?.pos)) continue;
      activeThings.add(id);
      const p1 = [h.pose.pos[0], h.pose.pos[1], h.pose.pos[2]];
      const prev = this._lastThingPos.get(id);
      const p0 = prev ?? p1;
      const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
      if (!prev || (dx * dx + dy * dy + dz * dz > EPS)) {
        movers.push({ kind: "thing", id, p0, p1, speed: Math.hypot(dx, dy, dz) / dtSec, by: h.by ?? null });
        this._lastThingPos.set(id, p1);
      }
    }
    if (this.w?.dirtyThings?.size) {
      for (const [id, info] of this.w.dirtyThings) {
        if (activeThings.has(id) || !v3(info?.pos)) continue;
        activeThings.add(id);
        const p1 = [info.pos[0], info.pos[1], info.pos[2]];
        const prev = this._lastThingPos.get(id);
        const p0 = prev ?? p1;
        movers.push({ kind: "thing", id, p0, p1, speed: 0, by: info.by ?? null });
        this._lastThingPos.set(id, p1);
      }
      this.w.dirtyThings.clear();
    }
    for (const id of [...this._lastThingPos.keys()]) {
      if (!activeThings.has(id)) this._lastThingPos.delete(id);
    }

    if (!movers.length) return [];
    return this.step(now, movers);
  }

  /** Three-step `gone` disconnect lifecycle:
   *  1. Vacate active triggers (`leave` / `last-leave`) + clear `keep: "live"` `type: "person"` vars holding `actorId` to `null`.
   *  2. Emit `@world` `gone` with `by = actorId` preserved (while `@person:<actorId>/tags.value` is still readable).
   *  3. Delete `@person:<actorId>/tags.value`. */
  disconnectActor(actorId, now = this.w?.now?.() ?? Date.now(), opts = {}) {
    const emitted = [];
    if (!actorId) return { emitted, clearedVars: [], vacatedTriggers: [] };
    const recordEmit = (ev) => {
      const p = this.emitEvent(ev);
      if (p) emitted.push(p);
    };

    const st = this.w?.state?.();
    const entrantKey = `body:${actorId}`;
    const vacatedTriggers = [];

    // Step 1a: vacate active triggers
    for (const [tid, occ] of [...this.occupants.entries()]) {
      if (!occ.has(entrantKey)) continue;
      occ.delete(entrantKey);
      const afterCount = occ.size;
      if (afterCount === 0) this.occupants.delete(tid);
      this._setCount(tid, afterCount, now);
      vacatedTriggers.push(tid);
      recordEmit({ event: "leave", from: tid, thing: tid, by: actorId, data: { count: afterCount }, ts: now });
      if (afterCount === 0) {
        recordEmit({ event: "last-leave", from: tid, thing: tid, by: actorId, data: { count: 0 }, ts: now });
      }
    }

    // Step 1b: clear seat/occupant if present
    if (this.w?.presence?.occupants?.[actorId]) {
      delete this.w.presence.occupants[actorId];
    }

    // Step 1c: clear `keep: "live"` `type: "person"` vars holding `actorId` to `null`
    const clearedVars = [];
    if (opts.clearLivePersonVars !== false && this.w?.play) {
      for (const entry of this.w.play.allEntries()) {
        if (entry.keep !== "live" || entry.value !== actorId) continue;
        const parsed = parsePlayAddr(entry.addr);
        if (!parsed || parsed.field !== null) continue;
        const { id: entId, comp: compKey } = parsed;
        const rawDef = st?.entities?.[entId]?.c?.[compKey];
        const def = readVarDef(rawDef);
        const isPerson = (typeof opts.isPersonVar === "function" && opts.isPersonVar(entry)) || def?.type === "person";
        if (!isPerson) continue;
        this.w.play.set(entry.addr, null, {
          actor: entry.actor ?? null,
          keep: "live",
          seenBy: entry.seenBy ?? "everyone",
          by: null,
          ts: Math.floor(now),
        });
        clearedVars.push(entry.addr);
      }
    }

    // Step 2: emit `@world` `gone` with `by = actorId` preserved (tags still readable)
    recordEmit({ event: "gone", from: "@world", thing: null, by: actorId, data: {}, ts: now });

    // Step 3: delete `@person:<actorId>/tags.value` right after `gone` listeners finish
    if (this.w?.play) {
      clearPersonTags(this.w.play, actorId);
    }

    this._lastBodyPos.delete(actorId);
    return { emitted, clearedVars, vacatedTriggers };
  }
}
