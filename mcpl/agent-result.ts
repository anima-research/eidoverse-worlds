import type { PublicPose } from "./body-state.ts";
import { solidOff } from "../shared/protocol/sim-layer.js";
import { recordComponents } from "../shared/protocol/view.js";

/** An act's answer for its tool. `ok` is false when the call didn't do what it
 *  asked (a refusal, a cut, a climb or glide that fell short, a refused name);
 *  a call that changed nothing because it already held is ok. */
export interface ActResult { ok: boolean; text: string }
export const done = (text: string): ActResult => ({ ok: true, text });
export const refused = (text: string): ActResult => ({ ok: false, text });
export const isDown = (phase: string) => phase === "LEAF" || phase === "RAGDOLL" || phase === "RECOVER";
export const downRefusal = (f: { phase: string; recoverAt?: number | null }) => f.phase === "LEAF"
  ? f.recoverAt != null
    ? "you're falling limp (leaf) with your recovery under way — you fly again once it's done, unless you reach the ground first"
    : "you're falling limp (leaf) — once you're down on the ground, move {mode: \"fly\"} launches you again"
  : `you're down on the ground (${f.phase.toLowerCase()}) — move {mode: "fly"} to fly again`;
export const worldYaw = (y: number) => Math.PI / 2 - y;
export const intYaw = (y: number) => Math.PI / 2 - y;
export const solidOffRecord = (e: any) => solidOff(e, "bodies");
export const collisionElsewhere = (e: any) => solidOffRecord(e) || !!recordComponents(e).structure;
export const switchedOff = (entities: ReadonlyMap<string, any>, id: string): boolean => offSwitches(entities, id).length > 0;
export function offSwitches(entities: ReadonlyMap<string, any>, id: string): string[] {
  const out: string[] = [];
  for (let k: string | undefined = id, n = 0; k && n < 33; k = entities.get(k)?.parent?.to, n++) { if (out.includes(k)) break; if (entities.get(k)?.disabled === true) out.push(k); }
  return out;
}
export function noOwnCollider(e: any, a: { entities: ReadonlyMap<string, any>; mounts: ReadonlyMap<string, { to: string }> }): string | null {
  if (switchedOff(a.entities, e.id)) return "it is switched off (disabled, itself or what it hangs under): no collider, not drawn";
  if (solidOffRecord(e)) return "its collision is off for bodies: walk-through";
  if (recordComponents(e).structure) return "it is a structure's anchor, hidden: bodies meet the structure's own walls and floors";
  const m = a.mounts.get(e.id);
  if (m) return `it rides [${m.to}]: mounted cargo has no collider of its own, it collides as its carrier`;
  return null;
}
export const bodyStructure = (e: any, entities: ReadonlyMap<string, any>): unknown =>
  (solidOffRecord(e) || switchedOff(entities, e.id) ? undefined : recordComponents(e).structure);
export const RAGDOLL_ROOT_DROP = 0.7;
export const WORLD_READ_MS = 10_000;
export type Pose = PublicPose;
export const isSocketRec = (e: any) => !!e?.socket && typeof e.socket === "object" && !Array.isArray(e.socket);
export type Entity = { id: string; model: string; pos: number[]; yaw: number; actor: string; scale?: number;
  scale3?: number[]; q?: number[];
  collide?: string;
  comp?: Record<string, any> };
export function posePosition(pose: Pose | null | undefined): [number, number, number] | null {
  const p = pose?.p;
  if (!Array.isArray(p) || p.length < 3) return null;
  const [x, y, z] = p;
  return typeof x === "number" && Number.isFinite(x)
    && typeof y === "number" && Number.isFinite(y)
    && typeof z === "number" && Number.isFinite(z) ? [x, y, z] : null;
}
export const PLACE_SIGHT_M = 30;
