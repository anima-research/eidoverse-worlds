// server/range-track.ts — server-held kinematic position for relay body-range checks (#344).
// Prevents both sub-tick invisible pose spoofing (pose near -> act -> pose far before stage-frames) and instant
// long-range pose teleports (30 m jump in one packet, leave/rejoin reset, takeover reset, unprivileged fly/volume
// spoofing), while staying transparent to honest walkers, runners, falling bodies, authorized flyers, driven hulls,
// actively dragged victims, and authority-approved moves/teleports/respawns/seats.
import { TRACK, bodyScale, tokensAfter, volumeFactor } from "../shared/mover.js";
import { VOLUME_MODES, physicsVolumesOf, physicsVolumesAt, speedFactorAt } from "../shared/zone.js";
import { driveOf, SLACK as DRIVE_SLACK } from "../shared/drive.js";
import { atASpawn, fallBackOf, spawnsOf } from "../shared/spawn.js";
import { DRAG_SILENCE_MS, bodyBreakOf } from "../shared/protocol/phys-const.js";
import { isOperator } from "./operators.ts";
import { authorityNow, type Client } from "./world.ts";

export type P3 = [number, number, number];
export type RangeTrack = {
  /** Speed-bounded server position (advances at most the honest movement budget per pose). */
  at: P3;
  /** Last speed-bounded position actually broadcast to peers by stage-frames (null until first relayed frame). */
  relayed: P3 | null;
  /** Last raw pose position actually broadcast to peers by stage-frames (both `relayed` and `shown` must be in range). */
  shown: P3 | null;
  /** Wall timestamp (ms) of the last token update. */
  ts: number;
  /** Remaining horizontal/upward distance budget (metres) for the speed token bucket. */
  tokens: number;
  /** Remaining downward freefall distance budget (metres) so honest cliff falls never lag. */
  fallTokens: number;
  /** Clamped body scale from the last pose (prevents single-packet scale spikes from doubling budget). */
  scale: number;
  /** Authority presence.bodies[actor] permit key (`${ts}:${at}`) already consumed, or null. */
  usedAuthKey: string | null;
  /** First wall timestamp (`now`) when an unconsumed authority permit key was observed (for expiry). */
  seenAuthKey?: string | null;
  seenAuthAt?: number;
};

const FLIGHT_CLIPS = new Set(["fly", "soar"]);
/** Matches shared/flight.js DEFAULT_CONFIG.polar.maxSpeed without importing flight into server/ (pinned in one-binding-test.ts). */
export const FLIGHT_MAX_SPEED = 15;
const AUTH_PERMIT_MS = 10_000;
const FALL_SPEED = 45;
const FALL_CAP = 10;
const DRAG_FOLLOW_SPEED = 35;
const DRAG_FOLLOW_CAP = 15;
const PHYSICS_VOLS = new WeakMap<object, ReturnType<typeof physicsVolumesOf>>();

const fin3 = (p: unknown): p is P3 =>
  Array.isArray(p) && p.length === 3 && p.every((n) => typeof n === "number" && Number.isFinite(n));

const dist3 = (a: P3, b: P3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function physicsOf(st: any, now: number): ReturnType<typeof physicsVolumesOf> {
  const ents = st?.entities;
  if (!ents || typeof ents !== "object") return [];
  let vols = PHYSICS_VOLS.get(ents);
  if (!vols) {
    vols = physicsVolumesOf(st);
    PHYSICS_VOLS.set(ents, vols);
  }
  return physicsVolumesAt(st, vols, now);
}

function volumeFactorAt(st: any, from: P3, now: number): number {
  if (!st) return 1;
  const vols = physicsOf(st, now);
  let fac = 1;
  if (vols.length) {
    for (const m of VOLUME_MODES) fac = Math.max(fac, volumeFactor(speedFactorAt(vols, from, m)));
  }
  return fac;
}

function mayFly(c: Client): boolean {
  if (isOperator(c.account)) return true;
  if (!c.actorId || !c.world?.log) return false;
  const e = c.world.log.rightsOf(c.actorId);
  return Array.isArray(e?.permissions) && e.permissions.includes("fly");
}

function activeDriveSpeed(c: Client, st: any): { speed: number; climb: number } | null {
  if (!c.actorId || !st?.entities) return null;
  const live = c.world?.log?.live;
  const occ = live?.presence?.occupants?.[c.actorId];
  if (!occ || typeof occ.to !== "string") return null;
  const drives = live?.presence?.drives;
  if (!drives || typeof drives !== "object") return null;
  let cur: string | undefined = occ.to;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const ent = st.entities[cur];
    if (!ent) break;
    if (drives[cur]) {
      const d = driveOf(ent.c);
      if (d) {
        const mult = 1 + DRIVE_SLACK.rate;
        return { speed: d.maxSpeed * mult, climb: d.climbRate * mult };
      }
    }
    cur = ent.c?.parent?.to;
  }
  return null;
}

export function isBeingDragged(c: Client, now: number): boolean {
  if (c.gen == null || !c.world) return false;
  for (const o of c.world.clients) {
    if (o === c) continue;
    const d = o.drags?.get(c.gen);
    if (d && d.by === o.gen && now - d.at <= DRAG_SILENCE_MS) return true;
  }
  return false;
}

function activeDraggerPair(c: Client, now: number): RangePair | null {
  if (c.gen == null || !c.world) return null;
  for (const o of c.world.clients) {
    if (o === c) continue;
    const d = o.drags?.get(c.gen);
    if (d && d.by === o.gen && now - d.at <= DRAG_SILENCE_MS) {
      const dp = rangePairOf(o);
      if (dp) return dp;
    }
  }
  return null;
}

/** Advance `from` toward `to` by at most `avail` horizontally/upward and `availFall` downward, never producing NaN on
 *  extreme coordinates (e.g. -1e308 -> +1e308). */
function stepBounded(from: P3, to: P3, avail: number, availFall: number): { next: P3; used: number; usedFall: number } {
  const rawDx = to[0] - from[0];
  const rawDy = to[1] - from[1];
  const rawDz = to[2] - from[2];

  // Handle downward drop separately so freefall under gravity never triggers horizontal range lag,
  // while still capping single-frame vertical teleports to FALL_CAP.
  let nextY = from[1];
  let usedFall = 0;
  let upDy = 0;
  if (Number.isFinite(rawDy)) {
    if (rawDy < 0) {
      const fall = -rawDy;
      usedFall = Math.min(fall, Math.max(0, availFall));
      nextY = from[1] - usedFall;
    } else {
      upDy = rawDy;
    }
  } else if (to[1] < from[1]) {
    usedFall = Math.max(0, availFall);
    nextY = from[1] - usedFall;
  } else {
    upDy = Infinity;
  }

  const d = Math.hypot(rawDx, upDy, rawDz);
  if (Number.isFinite(d)) {
    if (d <= avail + 1e-9) {
      return { next: [to[0], upDy > 0 ? to[1] : nextY, to[2]], used: d, usedFall };
    }
    if (avail <= 0) return { next: [from[0], nextY, from[2]], used: 0, usedFall };
    const frac = avail / d;
    const nx = from[0] + rawDx * frac;
    const ny = upDy > 0 ? from[1] + upDy * frac : nextY;
    const nz = from[2] + rawDz * frac;
    if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)) {
      return { next: [nx, ny, nz], used: avail, usedFall };
    }
    return { next: [from[0], nextY, from[2]], used: 0, usedFall };
  }

  // Overflow fallback (e.g. -1e308 -> +1e308): halve coordinates before differencing so direction stays finite.
  if (avail <= 0) return { next: [from[0], nextY, from[2]], used: 0, usedFall };
  const hx = to[0] * 0.5 - from[0] * 0.5;
  const hy = upDy > 0 ? Math.max(0, to[1] * 0.5 - from[1] * 0.5) : 0;
  const hz = to[2] * 0.5 - from[2] * 0.5;
  const hd = Math.hypot(hx, hy, hz);
  if (!Number.isFinite(hd) || hd <= 0) return { next: [from[0], nextY, from[2]], used: 0, usedFall };
  const frac = avail / hd;
  const nx = from[0] + hx * frac;
  const ny = upDy > 0 ? from[1] + hy * frac : nextY;
  const nz = from[2] + hz * frac;
  if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)) {
    return { next: [nx, ny, nz], used: avail, usedFall };
  }
  return { next: [from[0], nextY, from[2]], used: 0, usedFall };
}

/** Advance `c.rangeTrack` toward an incoming validated pose packet (clamped to honest speed, or accepting a one-shot
 *  authority-approved teleport permit). Does NOT update `relayed` — only stage-frames does once peers see the pose. */
export function stepRangeTrack(c: Client, pose: { p?: unknown; scale?: unknown; clip?: unknown }, now: number): void {
  if (!fin3(pose?.p)) return;
  const p: P3 = [pose.p[0], pose.p[1], pose.p[2]];
  const nextScale = bodyScale(pose.scale);
  const st = c.world?.log?.live?.state?.();
  const authBody = c.actorId ? c.world?.log?.live?.presence?.bodies?.[c.actorId] : null;
  const authAt = fin3(authBody?.at) ? authBody.at : null;
  const authTs = typeof authBody?.ts === "number" && Number.isFinite(authBody.ts) ? authBody.ts : null;
  const authScale = bodyScale(authBody?.size?.scale ?? 1);
  const authKey = authAt && authTs !== null ? `${authTs}:${authAt[0]},${authAt[1]},${authAt[2]}` : null;

  let rt = c.rangeTrack;
  if (!rt) {
    const saved = c.actorId ? c.world?.takeDepartedRange?.(c.actorId, now) ?? null : null;
    if (saved) {
      rt = c.rangeTrack = {
        ...saved,
        at: [saved.at[0], saved.at[1], saved.at[2]],
        relayed: null,
        shown: null,
      };
    } else if (authAt) {
      rt = c.rangeTrack = {
        at: [authAt[0], authAt[1], authAt[2]],
        relayed: null,
        shown: null,
        ts: now,
        tokens: TRACK.cap * authScale,
        fallTokens: FALL_CAP,
        scale: authScale,
        usedAuthKey: authKey,
      };
    } else {
      const remP = c.actorId ? c.world?.poses?.[c.actorId]?.p : null;
      if (fin3(remP)) {
        rt = c.rangeTrack = {
          at: [remP[0], remP[1], remP[2]],
          relayed: null,
          shown: null,
          ts: now,
          tokens: TRACK.cap * authScale,
          fallTokens: FALL_CAP,
          scale: authScale,
          usedAuthKey: authKey,
        };
      } else {
        const spawns = st ? spawnsOf(st) : [];
        const isBuilder = !!(c.actorId && c.world?.log?.may(c.actorId, "build"));
        if (spawns.length > 0 && !isBuilder && !atASpawn(st, p, { actor: c.actorId })) {
          const sp = (fallBackOf(st, { actor: c.actorId }) ?? spawns[0]).pos;
          rt = c.rangeTrack = {
            at: [sp[0], sp[1], sp[2]],
            relayed: null,
            shown: null,
            ts: now,
            tokens: TRACK.cap * authScale,
            fallTokens: FALL_CAP,
            scale: authScale,
            usedAuthKey: authKey,
          };
        } else {
          // Brand-new arrival with no prior pose (at a spawn, or builder, or world with no declared spawns):
          // start at `p` with 1x scale budget; still fail-closed until stage-frames broadcasts it (`relayed: null`).
          c.rangeTrack = {
            at: [p[0], p[1], p[2]],
            relayed: null,
            shown: null,
            ts: now,
            tokens: TRACK.cap * authScale,
            fallTokens: FALL_CAP,
            scale: authScale,
            usedAuthKey: authKey,
          };
          return;
        }
      }
    }
  }

  // One-shot authority teleport permit: if the authority approved a move/teleport/respawn/seat recently (within
  // AUTH_PERMIT_MS on both the authority's pace clock and this track's wall clock) whose key hasn't been consumed yet
  // and the incoming pose lands within TRACK.spawnR of authAt, snap `at` to `p` and consume the permit.
  const live = c.world?.log?.live;
  const paceNow = typeof live?.pace === "function" ? live.pace() : (c.world ? authorityNow(c.world) : now);
  if (authKey !== null && authKey !== rt.usedAuthKey) {
    if (rt.seenAuthKey !== authKey) {
      rt.seenAuthKey = authKey;
      rt.seenAuthAt = now;
    }
    const paceFresh = authTs !== null && Math.abs(paceNow - authTs) <= AUTH_PERMIT_MS;
    const wallFresh = rt.seenAuthAt === undefined || now - rt.seenAuthAt <= AUTH_PERMIT_MS;
    if (authAt && paceFresh && wallFresh && dist3(authAt, p) <= TRACK.spawnR + 1e-9) {
      rt.usedAuthKey = authKey;
      rt.seenAuthKey = null;
      rt.seenAuthAt = undefined;
      rt.at = [p[0], p[1], p[2]];
      rt.ts = now;
      rt.tokens = TRACK.cap * authScale;
      rt.fallTokens = FALL_CAP;
      rt.scale = authBody?.size?.scale != null ? authScale : nextScale;
      return;
    }
  }

  const dt = Math.max(0, now - rt.ts);
  const useScale = authBody?.size?.scale != null ? authScale : Math.min(rt.scale, nextScale);
  const fac = volumeFactorAt(st, rt.at, now);
  const baseK = Math.max(1, fac) * useScale;
  let avail = tokensAfter(rt.tokens, dt, baseK);

  const clip = typeof pose.clip === "string" ? pose.clip : "";
  if (FLIGHT_CLIPS.has(clip) && mayFly(c)) {
    const flySpeed = Math.max(TRACK.speed * baseK, FLIGHT_MAX_SPEED * Math.max(1, fac));
    const flyCap = Math.max(TRACK.cap * baseK, FLIGHT_MAX_SPEED * 0.5 * Math.max(1, fac));
    avail = Math.max(avail, Math.min(flyCap, rt.tokens + flySpeed * dt / 1000));
  }

  const drive = activeDriveSpeed(c, st);
  if (drive) {
    const driveSpeed = Math.hypot(drive.speed, drive.climb);
    const driveCap = Math.max(TRACK.cap * baseK, driveSpeed * 0.5);
    avail = Math.max(avail, Math.min(driveCap, rt.tokens + driveSpeed * dt / 1000));
  }

  const draggerPair = activeDraggerPair(c, now);
  if (draggerPair) {
    const bd = st?.entities?.["@world"]?.c?.["body-default"];
    const maxDragR = Math.min(30, bodyBreakOf(bd) ?? 30);
    const dragD = rangeDistToPoint(draggerPair, p);
    if (dragD !== null && dragD <= maxDragR + 1e-9) {
      const dragCap = Math.max(TRACK.cap * baseK, DRAG_FOLLOW_CAP);
      avail = Math.max(avail, Math.min(dragCap, rt.tokens + DRAG_FOLLOW_SPEED * dt / 1000));
    }
  }

  const availFall = Math.min(FALL_CAP, (typeof rt.fallTokens === "number" ? rt.fallTokens : FALL_CAP) + FALL_SPEED * dt / 1000);
  const { next, used, usedFall } = stepBounded(rt.at, p, avail, availFall);
  rt.at = next;
  rt.tokens = Math.max(0, avail - used);
  rt.fallTokens = Math.max(0, availFall - usedFall);
  rt.ts = now;
  rt.scale = authBody?.size?.scale != null ? authScale : nextScale;
}

/** Commit `c.rangeTrack.at` and the exact pose position peers were shown after stage-frames broadcasts `c`'s pose. */
export function commitRelayedPose(c: Client): void {
  if (c.rangeTrack && c.lastPose) {
    c.rangeTrack.relayed = [c.rangeTrack.at[0], c.rangeTrack.at[1], c.rangeTrack.at[2]];
    const sp = (c.lastPose as any).p;
    c.rangeTrack.shown = fin3(sp) ? [sp[0], sp[1], sp[2]] : null;
  }
}

export type RangePair = { tracked: P3; shown: P3 };

/** Both server-held positions for `c` on the last relayed frame: speed-bounded `tracked` and peer-visible `shown`.
 *  Returns null until stage-frames has broadcast at least one pose for `c`. */
export function rangePairOf(c: Client): RangePair | null {
  const rt = c.rangeTrack;
  if (!c.lastPose || !rt?.relayed || !rt.shown) return null;
  return { tracked: rt.relayed, shown: rt.shown };
}

/** Worst-case Euclidean distance between two bodies across both their speed-bounded `tracked` and peer-visible
 *  `shown` positions, so BOTH must be inside range (no tolerance constant to tune). Returns null if either is unshown. */
export function rangeDistBetween(a: RangePair | null, b: RangePair | null): number | null {
  if (!a || !b) return null;
  return Math.max(
    dist3(a.tracked, b.tracked),
    dist3(a.tracked, b.shown),
    dist3(a.shown, b.tracked),
    dist3(a.shown, b.shown),
  );
}

/** Worst-case Euclidean distance from a body's `{ tracked, shown }` pair (with optional Y offset, e.g. hand height)
 *  to a world point `pt`, so BOTH tracked and shown origins must be within reach. */
export function rangeDistToPoint(a: RangePair | null, pt: readonly number[], yOffset = 0): number | null {
  if (!a || !fin3(pt)) return null;
  const d1 = Math.hypot(a.tracked[0] - pt[0], a.tracked[1] + yOffset - pt[1], a.tracked[2] - pt[2]);
  const d2 = Math.hypot(a.shown[0] - pt[0], a.shown[1] + yOffset - pt[1], a.shown[2] - pt[2]);
  return Math.max(d1, d2);
}

/** Advance a client whose speed-bounded rangeTrack is still catching up to their lastPose while they stand still
 *  (with idle pose suppression, no new poses arrive for up to 5 s). Returns true when stepped and committed. */
export function catchUpRangeTrack(c: Client, now: number): boolean {
  const rt = c.rangeTrack, p = (c.lastPose as { p?: unknown } | null)?.p;
  if (!rt || !fin3(p)) return false;
  if (Math.abs(rt.at[0] - p[0]) <= 1e-4 && Math.abs(rt.at[1] - p[1]) <= 1e-4 && Math.abs(rt.at[2] - p[2]) <= 1e-4) return false;
  stepRangeTrack(c, c.lastPose as { p?: unknown; scale?: unknown; clip?: unknown }, now);
  commitRelayedPose(c);
  return true;
}
