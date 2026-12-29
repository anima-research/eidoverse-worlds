import { clampBodyScale, clampPlateY, PRESENCE_STATES, VIA } from "../shared/presence-wire.js";
import { cleanPoses } from "../shared/wing-presence.js";
import { isOldBodyMode, isSupport, isV, postureWord } from "../shared/body-state.js";
import { climbWire } from "../shared/climb.js";

const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const finArr = (a: unknown, n: number) => Array.isArray(a) && a.length === n && a.every(fin);

/** The most a pose may weigh, serialized (every receiver gets it each frame); a full held pose with reaches and pins is a few KB. */
export const POSE_MAX_BYTES = 32_000;
const STR_MAX = 256;

export function sanePose(pose: unknown): Record<string, unknown> | null {
  if (!pose || typeof pose !== "object" || Array.isArray(pose)) return null;
  const p = pose as Record<string, unknown>;
  if (!finArr(p.p, 3)) return null;
  for (const k of ["yaw", "pitch", "speed"]) if (p[k] !== undefined && !fin(p[k])) return null;
  if (p.q !== undefined) {
    if (!finArr(p.q, 4)) return null;
    const length2 = (p.q as number[]).reduce((sum, n) => sum + n * n, 0);
    if (Math.abs(length2 - 1) > 0.02) return null;
  }
  if (p.locomotion !== undefined) {
    const l = p.locomotion as Record<string, unknown> | null;
    if (!l || typeof l !== 'object' || Array.isArray(l) || !finiteDeep(l, 0)) return null;
    for (const k of ['mode', 'body', 'medium'])
      if (l[k] !== undefined && (typeof l[k] !== 'string' || (l[k] as string).length > 32)) return null;
  }
  if (p.xr !== undefined) {
    const x = p.xr as Record<string, unknown> | null;
    if (!x || typeof x !== "object" || !finArr(x.h, 4)) return null;
    if (x.l !== undefined && !finArr(x.l, 7)) return null;
    if (x.r !== undefined && !finArr(x.r, 7)) return null;
    if (x.c !== undefined && !finArr(x.c, 4)) return null;
  }
  for (const k of ["pose", "pins", "reach", "seat"]) if (p[k] != null && !finiteDeep(p[k], 0)) return null;
  if ("use" in p && !(p.use && typeof p.use === "object" && !Array.isArray(p.use) && typeof (p.use as Record<string, unknown>).id === "string" && Object.keys(p.use as object).every((k) => k === "id" || (k === "hand" && ["left", "right"].includes(String((p.use as Record<string, unknown>).hand)))))) delete p.use;
  for (const k of ["mic", "hear"]) if (k in p && typeof p[k] !== "boolean") delete p[k];
  if ("via" in p && !VIA.includes(p.via as string)) delete p.via;
  if ("talkAt" in p && typeof p.talkAt !== "boolean") delete p.talkAt;
  if ("presence" in p && !PRESENCE_STATES.includes(p.presence as string)) delete p.presence;
  // Server-derived liveness (#530) is never carried inside client-authored pose frames.
  if ("stalled" in p) delete p.stalled;
  if ("poses" in p) { const c = cleanPoses(p.poses); if (c) p.poses = c; else delete p.poses; }
  if ("wingsFolded" in p && typeof p.wingsFolded !== "boolean") delete p.wingsFolded;
  if ("support" in p && !isSupport(p.support)) delete p.support;
  if ("posture" in p && !postureWord(p.posture)) delete p.posture;
  if ("v" in p && !isV(p.v)) delete p.v;
  if ("bodyMode" in p && !isOldBodyMode(p.bodyMode)) delete p.bodyMode;   // an older page's, relayed for one release
  if ("climb" in p) { const c = climbWire(p.climb); if (c) p.climb = c; else delete p.climb; }
  // t: capture time on the authority clock; seq: the sender's count (spec/PHYSICS.md §5.1)
  if ("t" in p && !fin(p.t)) delete p.t;
  if ("seq" in p && !(Number.isInteger(p.seq) && (p.seq as number) >= 0 && (p.seq as number) <= Number.MAX_SAFE_INTEGER)) delete p.seq;
  if ("scale" in p) { if (fin(p.scale)) p.scale = clampBodyScale(p.scale); else delete p.scale; }
  if ("plateY" in p) { if (fin(p.plateY)) p.plateY = clampPlateY(p.plateY); else delete p.plateY; }
  if ("floor" in p && !fin(p.floor)) delete p.floor;
  for (const [k, v] of Object.entries(p)) if (typeof v === "string" && v.length > STR_MAX) delete p[k];
  let size = Infinity; try { size = JSON.stringify(p).length; } catch { /* cyclic: impossible off the wire */ }
  return size <= POSE_MAX_BYTES ? p : null;
}

const MAX_DEPTH = 6, MAX_KEYS = 512;
function finiteDeep(v: unknown, depth: number): boolean {
  if (typeof v === "number") return Number.isFinite(v);
  if (v === null || typeof v === "boolean") return true;
  if (typeof v === "string") return v.length <= STR_MAX;
  if (depth > MAX_DEPTH) return false;
  if (Array.isArray(v)) return v.length <= MAX_KEYS && v.every((x) => finiteDeep(x, depth + 1));
  if (typeof v === "object") { const ks = Object.keys(v as object); return ks.length <= MAX_KEYS && ks.every((k) => finiteDeep((v as Record<string, unknown>)[k], depth + 1)); }
  return false;
}
