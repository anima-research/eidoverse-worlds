import * as THREE from "three";
import { glbJson, humanBones, worldPositions, worldRotations, isVrm0 } from "./rig.ts";
import { headerAndJson, ModelRefusal } from "./rig-bones.ts";
import { CONTACT_POINTS, canonicalPoint, contactsFromGltf, contactsMatchingTags, normalizeContactTags } from "../shared/contact.js";
import { bodyTagsFromGltf } from "../shared/body-tags.js";
import { normalizeReachBag, reachTargetsWho, classifyIncomingReach, TOUCH_GAP, sameReach } from "../shared/reach-wire.js";
import { ReachBody } from "./physics.ts";
import { PoseClips } from "./pose-clips.ts";
import { CLIP_SLOTS } from "../shared/clip-defs.js";
import { swimTargets, swimPose, usesSwimPose, SWIM_CLIPS } from "../shared/swim-pose.js";
import { planReaches, reachKey, contactEffector, meetingLimb } from "../shared/reach-order.js";
import { meetAt } from "../shared/reach-meet.js";
import { inspectBody } from "../shared/flight-body.js";
import { clampBodyScale } from "../shared/presence-wire.js";
import { R2D, wrapDeg } from "../shared/euler.js";
import { isFiniteVec3 } from "../shared/protocol/is.js";
import { foldedIn } from "../shared/wing-presence.js";
import { readBodyMode } from "../shared/body-mode.js";
import { poseChannels } from "../shared/humanoid.js";
import { shown } from "../shared/shown.js";

export type PublicPose = {
  p: number[]; yaw: number; speed: number; clip: string;
  pose?: Record<string, number[]> | null; wingsFolded?: boolean; poses?: string[]; reach?: unknown;
  clipTime?: number; clipRate?: number; clipTimeSlot?: string; pitch?: number; q?: number[];
  locomotion?: { mode?: string; medium?: string; body?: string } | null;
  /** The wearer's chosen body size (shared/presence-wire.js bodyWire): sent only
   *  when not 1, so absent = 1; untrusted, read through clampBodyScale. */
  scale?: number;
  /** A headset's head and tracked grips, by side (client/lib/xr/xr-body.js xrWire). */
  xr?: { l?: unknown; r?: unknown };
};
/** Two limbs that reach for each other: `limb` of the body read and `theirs` of `with`. */
export type Meeting = {
  with: string; limb: string; theirs: string; state: "holding" | "apart" | "unknown";
  short?: { sideways: number; height: number }; why?: string;
};
export type BodyObservation = {
  who: string; avatar: string; generation: number; self: boolean;
  connected: boolean; receivedAt: number | null; pose: PublicPose | null;
  source: "authored" | "physics" | "unknown";
  frame?: any; error?: string;
};
export const BODY_STALE_MS = 5000;
const round = (n: number) => Math.round(n * 1000) / 1000;
const hasClipPhase = (p: PublicPose) => Number.isFinite(p.clipTime) && p.clipTime! >= 0 && (!p.clipTimeSlot || p.clipTimeSlot === p.clip);
const whose = (o: BodyObservation) => o.self ? "your" : `${o.who}'s`;
const CLIENT_DATA = "it's in what its client publishes, so calling again changes nothing until that client publishes a usable one";
const DETAILS = ["summary", "bones", "contacts", "all"];
const detailRefused = (detail: unknown) => ({ ok: false, error: `detail must be summary, bones, contacts or all, so nothing was read; you sent ${shown(detail)}` });
const LIMB_WORD: Record<string, string> = { leftHand: "left hand", rightHand: "right hand", leftFoot: "left foot", rightFoot: "right foot" };
export const limbWord = (limb: string) => LIMB_WORD[limb] ?? limb;
const bothHands = (m: Meeting) => /Hand$/.test(m.limb) && /Hand$/.test(m.theirs);
/** "holding hands with X", or for other limbs what is joined. */
export const holdingWords = (m: Meeting) => bothHands(m) ? `holding hands with ${m.with}` : `joined with ${m.with}, ${limbWord(m.limb)} to ${limbWord(m.theirs)}`;
export const shortWords = (s: { sideways: number; height: number }) => `${s.sideways.toFixed(2)}m apart sideways and ${s.height.toFixed(2)}m in height`;
export function meetingWords(m: Meeting): string {
  if (m.state === "holding") return holdingWords(m);
  if (m.state === "apart") return `reaching for ${m.with}'s ${limbWord(m.theirs)} as it reaches back${m.short ? `, ${shortWords(m.short)}` : ", not touching yet"}`;
  return `can't be told whether it's ${holdingWords(m)} (${m.why})`;
}
/** Is this hand where a headset tracks it, so that nothing but the person moves it? */
const tracked = (o: BodyObservation | null | undefined, limb: string) =>
  (limb === "leftHand" && Array.isArray(o?.pose?.xr?.l)) || (limb === "rightHand" && Array.isArray(o?.pose?.xr?.r));
const trackedWhy = (o: BodyObservation, limb: string) => `${whose(o)} ${limbWord(limb)} is tracked by a headset, and body_state can't place a tracked hand`;
type Rig = { P: Record<string, any>; parent: Record<string, string | null>; gltf: any };

class RigRefusal extends Error {}
class DownloadFailed extends Error {}

function parseRig(bytes: Uint8Array): Rig {
  const g = glbJson(bytes), bones = humanBones(g);
  const bt = bodyTagsFromGltf(g);
  if (!bt.ok) throw new RigRefusal(`invalid body tags (${bt.error}), so calling again won't change that`);
  if (!bones || !Number.isInteger(bones.hips)) {
    if (Array.isArray(g?.nodes) && g.nodes.length > 0) return { P: {}, parent: {}, gltf: g };
    throw new RigRefusal("the avatar's model has no nodes or skeleton, so calling again won't change that");
  }
  const nodeParent = new Map<number, number>();
  g.nodes.forEach((n: any, i: number) => (n.children ?? []).forEach((j: number) => nodeParent.set(j, i)));
  const humanoid = Object.entries(bones).filter(([, index]) => Number.isInteger(index) && g.nodes[index as number]) as [string, number][];
  const names = new Map<number, string>(humanoid.map(([name, index]) => [index, name]));
  for (const index of names.keys()) {
    for (let p = nodeParent.get(index), depth = 0; p != null; p = nodeParent.get(p)) {
      if (++depth > g.nodes.length) throw new RigRefusal("the avatar's model has a bone hierarchy that loops back on itself, so calling again won't change that");
    }
  }
  const wp = worldPositions(g), wr = worldRotations(g), P: Record<string, any> = {}, restAxes: Record<string, number[]> = {};
  for (const [name, index] of humanoid) { P[name] = wp(index); restAxes[name] = wr(index).toArray(); }
  const parent: Record<string, string | null> = {};
  for (const [name, index] of humanoid) {
    let p = nodeParent.get(index);
    while (p != null && !names.has(p)) p = nodeParent.get(p);
    parent[name] = p == null ? null : names.get(p)!;
  }
  Object.defineProperty(P, "__vrm0", { value: isVrm0(g) });
  Object.defineProperty(P, "__restAxes", { value: restAxes });
  return { P, parent, gltf: g };
}

function validate(o: BodyObservation) {
  if (o.error) return o.error;
  if (!o.pose) return "no presence sample has arrived for this body yet, so nothing of it was read; calling again in a moment can work";
  if (!isFiniteVec3(o.pose.p) || !Number.isFinite(o.pose.yaw)) return o.self
    ? "your published position or facing isn't a finite number, so nothing of your body was read"
    : `this body's published position or facing isn't a finite number, so nothing of it was read; ${CLIENT_DATA}`;
  const bag = o.pose.pose;
  if (bag != null && (typeof bag !== "object" || Array.isArray(bag))) return o.self
    ? "your published pose isn't a map of bones, so nothing of your body was read; anim {stop: true} drops it"
    : `this body's published pose isn't a map of bones, so nothing of it was read; ${CLIENT_DATA}`;
  return null;
}

function freshness(o: BodyObservation, now = Date.now()) {
  const ageMs = o.receivedAt == null ? null : Math.max(0, now - o.receivedAt);
  const status = validate(o) || ageMs == null ? "unknown"
    : !o.connected || ageMs > BODY_STALE_MS ? "stale" : "current";
  return { status, observedAt: o.receivedAt, ageMs, producedAt: null,
    clock: "local observation; producer timestamp unavailable", connected: o.connected };
}

function postureUnavailable(o: BodyObservation) {
  const p = o.pose;
  return !CLIP_SLOTS.includes(p?.clip) && !SWIM_CLIPS.includes(p?.clip) && p?.clip !== "sitchair" && !(p?.clip === "ragdoll" && Object.keys(p.pose ?? {}).length > 0);
}

function applySwim(body: any, m: number, t: number) {
  const e = new THREE.Euler();
  for (const [name, x, y, z] of swimTargets(m, t) as [string, number, number, number][]) {
    const node = body.av.nodes[name];
    if (node) node.quaternion.setFromEuler(e.set(x, y, z, "YZX"));
  }
}

function applySwimPose(body: any, t: number, surface: boolean) {
  const e = new THREE.Euler();
  for (const [name, rotation] of Object.entries(swimPose(t, surface) as Record<string, [number, number, number]>)) {
    const node = body.av.nodes[name];
    if (node) node.quaternion.setFromEuler(e.set(rotation[0], rotation[1], rotation[2]));
  }
}

const EVALUATED = [...CLIP_SLOTS, "sitchair", ...SWIM_CLIPS].join(", ");
const unevaluated = (o: BodyObservation) => `${whose(o)} joints and contacts weren't read: the clip ${shown(o.pose?.clip ?? "unknown")} isn't one body_state evaluates (it evaluates ${EVALUATED}, and ragdoll with published bones)`;
const passedOver = (o: BodyObservation) => o.pose?.clip === "ragdoll"
  ? "it's limp with no published bones, and body_state reads a limp body from its bones"
  : `its clip ${shown(o.pose?.clip ?? "unknown")} isn't one body_state evaluates`;

function missingPosture(out: any, o: BodyObservation, error: string) {
  return { ...out, ok: false, publishedRotations: structuredClone(o.pose?.pose ?? {}), error,
    geometry: { status: "incomplete", basis: "rest_pose_estimate", clip: o.pose?.clip ?? null,
      reason: "posture_not_evaluated", currentBodyTargets: false } };
}

const UP = new THREE.Vector3(0, 1, 0);
function tiltQ(pose: PublicPose) {
  const q = pose.q;
  return Array.isArray(q) && q.length === 4 && q.every(Number.isFinite) && Math.hypot(...q) > 1e-6
    ? new THREE.Quaternion(q[0], q[1], q[2], q[3]).normalize() : null;
}
const rootQ = (pose: PublicPose) => tiltQ(pose) ?? new THREE.Quaternion().setFromAxisAngle(UP, pose.yaw);
function rootPoint(p: number[], pose: PublicPose) {
  return new THREE.Vector3(p[0], p[1], p[2]).applyQuaternion(rootQ(pose)).add(new THREE.Vector3(...pose.p)).toArray();
}
function selfPoint(p: number[], pose: PublicPose) {
  return new THREE.Vector3(p[0] - pose.p[0], p[1] - pose.p[1], p[2] - pose.p[2]).applyQuaternion(rootQ(pose).invert()).toArray();
}

export class BodyStateReader {
  private rigs = new Map<string, { key: string; load: Promise<Rig> }>();
  private winged = new Map<string, boolean>();
  private clips: PoseClips;
  private solveHistory = new Map<string, { generation: number; entry: any; history: any; at: number }>();
  constructor(private httpBase: string) { this.clips = new PoseClips(httpBase); }
  forget(who?: string) {
    if (who == null) { this.rigs.clear(); this.winged.clear(); this.solveHistory.clear(); }
    else { this.rigs.delete(who); this.winged.delete(who); for (const key of this.solveHistory.keys()) if (JSON.parse(key)[0] === who) this.solveHistory.delete(key); }
  }

  /** Folded or open, or null for a body without wings, one whose model hasn't been read yet, or a sample that doesn't say. */
  private wingsOf(o: BodyObservation): boolean | null {
    const folded = foldedIn(o.pose);
    if (folded !== false) return folded;
    const winged = this.winged.get(o.who);
    if (winged === undefined && o.avatar) void this.rig(o).catch(() => {});
    return winged ? false : null;
  }

  private rig(o: BodyObservation): Promise<Rig> {
    const key = JSON.stringify([o.avatar, o.generation]);
    const old = this.rigs.get(o.who);
    if (old?.key === key) return old.load;
    this.winged.delete(o.who);
    const entry = { key, load: (async () => {
      if (!o.avatar) throw new Error("the world hasn't said which avatar this body wears");
      const bytes = await (async () => {
        try {
          const b = await headerAndJson(`${this.httpBase}/library/${o.avatar}`, { timeoutMs: 10_000, notFoundThrows: true, cache: "no-store" });
          if (b) return b;
        } catch (e) {
          if (e instanceof ModelRefusal) throw new RigRefusal(`the avatar's model file couldn't be read as a model (${e.message}), so calling again won't change that`);
          throw new DownloadFailed(`the avatar's model couldn't be downloaded (${e instanceof Error ? e.message : String(e)} for ${shown(o.avatar)})`);
        }
        throw new RigRefusal(`the avatar's model file couldn't be read as a model (${shown(o.avatar)}), so calling again won't change that`);
      })();
      try {
        const rig = parseRig(bytes);
        if (this.rigs.get(o.who) === entry) this.winged.set(o.who, inspectBody((rig.gltf?.nodes ?? []).map((n: any) => n?.name ?? "")).canAnimateWings);
        return rig;
      } catch (e) {
        if (e instanceof RigRefusal) throw e;
        throw new Error(`the avatar's model file couldn't be read as a model (${e instanceof Error ? e.message : String(e)}), so calling again won't change that`);
      }
    })() };
    this.rigs.set(o.who, entry);
    entry.load.catch((e) => { if (e instanceof DownloadFailed && this.rigs.get(o.who) === entry) this.rigs.delete(o.who); });
    return entry.load;
  }

  /** A bounded measurement, not a claim about unseen browser animation.
   * Samples only this query's reconstructed skeleton; no background timer. */
  async readWindow(who: string, detail: string, points: unknown, windowMs: unknown, observe: (who: string) => BodyObservation | null, present: () => BodyObservation[] = () => [], tags?: unknown) {
    if (!Number.isInteger(windowMs) || (windowMs as number) < 0 || (windowMs as number) > 5000) {
      return { ok: false, error: `window_ms must be a whole number of milliseconds from 0 to 5000, so nothing was read; you sent ${shown(windowMs)}` };
    }
    if (!windowMs) return this.read(who, detail, points, observe, present, tags);
    if (!DETAILS.includes(detail)) return detailRefused(detail);
    let last = await this.read(who, "all", points, observe, present, tags);
    if (!last.ok) return last;
    const start = Date.now(), generation = last.bodyGeneration.value;
    let previous = last, previousAt = start, samples = 1, maxDelta = 0, maxSpeed = 0;
    let maxResidual = 0, measuredEndpoints = 0;
    const endpoint = (r: any) => {
      for (const e of Object.values(r.reachEvaluation ?? {}) as any[]) if (Number.isFinite(e.gap)) {
        maxResidual = Math.max(maxResidual, e.gap); measuredEndpoints++;
      }
    };
    endpoint(last);
    while (Date.now() - start < (windowMs as number)) {
      await new Promise(r => setTimeout(r, Math.min(100, (windowMs as number) - (Date.now() - start))));
      last = await this.read(who, "all", points, observe, present, tags);
      if (!last.ok || last.bodyGeneration.value !== generation) return { ...last, ok: false,
        error: last.error ?? `the body changed during the window (a new avatar or model, or a rejoin), so the measurement stopped after ${samples} sample${samples === 1 ? "" : "s"}; reading again measures it as it is now`,
        stability: { status: "interrupted", samples } };
      const at = Date.now(), dt = (at - previousAt) / 1000;
      for (const [name, joint] of Object.entries(last.joints) as [string, any][]) {
        const a = previous.joints[name]?.rotation, b = joint.rotation;
        if (!a || !b) continue;
        const dot = Math.abs(a.reduce((s: number, v: number, i: number) => s + v * b[i], 0)) / (Math.hypot(...a) * Math.hypot(...b));
        const angle = 2 * Math.acos(Math.min(1, dot)) * 180 / Math.PI;
        maxDelta = Math.max(maxDelta, angle);
        if (dt > 0) maxSpeed = Math.max(maxSpeed, angle / dt);
      }
      endpoint(last); samples++; previous = last; previousAt = at;
    }
    last.stability = { status: maxDelta > 0.01 ? "motion_observed" : "no_motion_observed", samples,
      durationMs: Date.now() - start, maxJointDeltaDeg: maxDelta, maxAngularVelocityDegS: maxSpeed,
      maxEndpointResidualM: measuredEndpoints ? maxResidual : null, branchFlips: null,
      scope: "sampled headless reconstruction; browser-only motion and between-sample changes are unobserved; solver supplies no branch identity" };
    if (detail === "summary") {
      delete last.publishedRotations; delete last.joints; delete last.contacts; delete last.unmappedBones;
    } else if (detail === "bones") delete last.contacts;
    else if (detail === "contacts") delete last.joints;
    return last;
  }

  async read(who: string, detail: string, requestedPoints: unknown, observe: (who: string) => BodyObservation | null, present: () => BodyObservation[] = () => [], requestedTags?: unknown): Promise<any> {
    if (!DETAILS.includes(detail)) return detailRefused(detail);
    const validatePoints = (specs: Record<string, any>) => {
      const avail = Object.keys(specs);
      if (requestedPoints == null) return { ok: true as const, points: avail };
      const list: unknown[] | null = Array.isArray(requestedPoints) ? requestedPoints : null;
      const bad = list ? list.findIndex(p => typeof p !== "string" || !canonicalPoint(p, specs)) : -1;
      const problem = !list ? `you sent ${shown(requestedPoints)}`
        : list.length > avail.length ? `it can name at most ${avail.length}, and you sent ${list.length}`
        : bad >= 0 ? `${shown(list[bad])} isn't one` : null;
      if (problem || !list) {
        return { ok: false as const, error: `points must be a list of contact point names, as availablePoints has them, so nothing was read; ${problem}`, availablePoints: avail };
      }
      return { ok: true as const, points: [...new Set(list.map(p => canonicalPoint(p as string, specs)!))] };
    };
    if (requestedPoints != null && !Array.isArray(requestedPoints)) {
      return validatePoints(CONTACT_POINTS);
    }
    if (requestedTags != null && (!Array.isArray(requestedTags) || requestedTags.some((t) => typeof t !== "string"))) {
      return { ok: false, error: `tags must be a list of tag strings, so nothing was read; you sent ${shown(requestedTags)}` };
    }
    if (detail === "summary" && requestedPoints != null) {
      const vp = validatePoints(CONTACT_POINTS);
      if (!vp.ok) return vp;
    }
    const initial = observe(who);
    if (!initial) return { ok: false, error: `nobody called ${shown(who)} is here, so nothing was read; look lists who is present, and leaving who out reads your own body` };
    const collectIncoming = (targetId: string) => {
      const rows: { obs: BodyObservation; limb: string; entry: any }[] = [];
      for (const o of present()) {
        if (!o || o.who === targetId) continue;
        const bag = normalizeReachBag(o.pose?.reach);
        if (!bag) continue;
        for (const [limb, entry] of Object.entries(bag)) {
          if (reachTargetsWho(entry, targetId)) rows.push({ obs: o, limb, entry });
        }
      }
      return rows;
    };
    /** The limbs of `o` that reach for somebody's who reach back. Without a solve ("summary") the two arrivals say it. */
    const meetingsOf = (o: BodyObservation, solved?: { evaluations: Map<string, any>; bodies: Map<string, { body: ReachBody }>; unread: (id: string) => string | undefined }): Meeting[] => {
      const bags = new Map<string, any>();
      const bagOf = (id: string) => {
        if (!bags.has(id)) bags.set(id, normalizeReachBag((id === o.who ? o : observe(id))?.pose?.reach) ?? {});
        return bags.get(id);
      };
      const limbAt = (id: string, point: string) => {
        const body = solved?.bodies.get(id)?.body;
        return contactEffector(point, body?.contactSpecs, body?.bodyTags?.ok ? body.bodyTags.chains : null);
      };
      const out: Meeting[] = [];
      for (const [limb, e] of Object.entries(bagOf(o.who)) as [string, any][]) {
        const theirs = meetingLimb(o.who, limb, e.t, (id: string, l: string) => bagOf(id)[l]?.t, limbAt);
        if (!theirs) continue;
        const them = observe(e.t.who)!, m = { with: e.t.who, limb, theirs };
        const a = solved?.evaluations.get(reachKey(o.who, limb)), b = solved?.evaluations.get(reachKey(them.who, theirs));
        const why = freshness(them).status !== "current" ? validate(them) ?? `${them.who}'s last pose is too old to go by`
          : tracked(o, limb) ? trackedWhy(o, limb) : tracked(them, theirs) ? trackedWhy(them, theirs)
          : solved && !(a?.ok && b?.ok) ? solved.unread(them.who) ?? a?.why ?? b?.why ?? `${them.who}'s body can't be read here` : null;
        if (why) { out.push({ ...m, state: "unknown", why }); continue; }
        const holding = solved ? a.reached && b.reached : e.reached === true && bagOf(them.who)[theirs].reached === true;
        out.push({ ...m, state: holding ? "holding" : "apart", ...(!holding && solved ? { short: {
          sideways: round(Math.hypot(a.tip[0] - b.tip[0], a.tip[2] - b.tip[2])), height: round(Math.abs(a.tip[1] - b.tip[1])) } } : {}) });
      }
      return out;
    };
    const incomingSummaryRow = ({ obs, limb, entry }: { obs: BodyObservation; limb: string; entry: any }, solved?: any, whyUnsolved?: string) => ({
      from: obs.who, target: who, limb, point: entry.t?.point ?? null, descriptor: entry,
      freshness: freshness(obs), ...classifyIncomingReach(solved, entry, whyUnsolved),
    });
    const incomingTail = (rows: any[] | undefined) => (rows?.length
      ? `, ${rows.length} incoming reach${rows.length === 1 ? "" : "es"} (${rows.map((r) => `${r.from} ${r.limb}${r.point ? `→${r.point}` : ""}: ${r.state}`).join("; ")})`
      : "");
    const base = (o: BodyObservation, incomingRows?: any[], meetingRows?: Meeting[]): any => {
      const f = freshness(o), p = o.pose, valid = !validate(o);
      const bones = p?.pose ?? {}, reaches = normalizeReachBag(p?.reach);
      const count = valid ? Object.keys(bones).length : null;
      const unreadable = valid ? Object.entries(bones).filter(([, v]) => !poseChannels(v)).map(([n]) => n) : [];
      const meetings = valid ? meetingRows ?? meetingsOf(o) : [];
      const fold = this.wingsOf(o); const wing = fold === true ? ", wings folded" : fold === false ? ", wings open" : "";
      const incoming = o.self ? (incomingRows ?? collectIncoming(who).map((r) => incomingSummaryRow(r))) : undefined;
      return {
        ok: f.status === "current", who, avatar: o.avatar || null, self: o.self,
        bodyGeneration: { scope: "this observer", value: o.generation }, freshness: f,
        frame: o.frame ?? { source: "presence" },
        summary: `${who}: ${f.status}; ${valid ? `${readBodyMode(p) ?? "body-mode unknown"}${p!.clip ? ` (playing ${p!.clip})` : ""}${wing}${clampBodyScale(p!.scale) !== 1 ? `, ${clampBodyScale(p!.scale)}× size` : ""} at (${p!.p.map(round).join(", ")}), ${count} published bone override(s)${unreadable.length ? ` (${unreadable.length} unreadable: ${unreadable.join(", ")})` : ""}, ${Object.keys(reaches ?? {}).length} held reach(es)${meetings.map((m) => `, ${meetingWords(m)}`).join("")}${incomingTail(incoming)}` : "pose unknown"}.`,
        root: valid ? { position: [...p!.p], yaw: wrapDeg(p!.yaw * R2D), forward: new THREE.Vector3(0, 0, 1).applyQuaternion(rootQ(p!)).toArray() } : null,
        scale: clampBodyScale(p?.scale),
        bodyMode: readBodyMode(p), clip: p?.clip ?? null, posture: p?.clip ?? null,
        ...(fold === null ? {} : { wingsFolded: fold }), poses: Array.isArray(p?.poses) ? p.poses : null,
        overrides: { state: valid ? count ? "held" : "none" : "unknown", count, source: o.source,
          sourceBasis: o.self ? "owner state" : o.source === "physics" ? "ragdoll clip; original author unknown" : "producer does not publish provenance" },
        unreadableBones: valid ? unreadable : null,
        reaches: reaches ?? {},
        ...(meetings.length ? { meetings } : {}),
        ...(incoming !== undefined ? { incoming } : {}),
        stability: { status: "unmeasured", reason: "single observation; use window_ms to measure reconstructed joint motion" },
        ...(f.status !== "current" ? { error: validate(o) ?? "body observation is stale; wait for a fresh presence sample" } : {}),
        ...(detail === "summary" ? { more: "detail:'bones' includes rotations and world joint positions; detail:'contacts' includes named points and reach targets; detail:'all' includes both" } : {}),
      };
    };
    let out = base(initial);
    if (detail === "summary" || !out.ok) return out;
    if (postureUnavailable(initial)) return missingPosture(out, initial, unevaluated(initial));

    const loaded = new Map<string, { observation: BodyObservation; body: ReachBody; animation: any; clip: string; rigKey: object }>();
    const loadBody = async (o: BodyObservation) => {
      const rig = await this.rig(o);
      const body = await ReachBody.fromSkeleton(rig.P, rig.parent, rig.gltf);
      if (!body) throw new Error("this server couldn't load its skeleton solver, so it can evaluate no body, and calling again won't change that; if you need joints and contacts, ask whoever runs this server");
      const isHumanoid = Object.keys(rig.P).length > 0;
      let animation = null;
      if (isHumanoid && o.pose?.clip !== "ragdoll") {
        const swimming = SWIM_CLIPS.includes(o.pose?.clip), slot = swimming ? "idle" : o.pose?.clip ?? "idle";
        const which = swimming ? "the idle animation a swimmer is drawn over" : `the ${slot} animation`;
        animation = await this.clips.load(slot)
          .catch((e) => { throw new Error(`${which} couldn't be loaded (${e instanceof Error ? e.message : String(e)})`); });
      }
      loaded.set(o.who, { observation: o, body, animation, clip: o.pose?.clip ?? "idle", rigKey: rig });
    };
    try {
      const deps = new Map<string, BodyObservation>([[who, initial]]);
      if (initial.self) {
        for (const { obs } of collectIncoming(who)) {
          if (deps.size < 64 && !deps.has(obs.who) && freshness(obs).status === "current") deps.set(obs.who, obs);
        }
      }
      for (const [owner, source] of deps) {
        if (deps.size > 64) throw new Error("the reaches around this body link more than 64 bodies, and one reading follows at most 64");
        for (const e of Object.values(normalizeReachBag(source.pose?.reach) ?? {}) as any[]) {
          const id = e.t.who ?? (e.t.space === "self" ? owner : e.t.space);
          if (id && !deps.has(id)) { const o = observe(id); if (o) deps.set(id, o); }
        }
      }
      const skipped = new Map<string, string>(), unloaded = new Map<string, string>();
      const failed = new Map<string, { observation: BodyObservation; cause: string }>();
      const pendingBodies = deps.values();
      await Promise.all(Array.from({ length: Math.min(4, deps.size) }, async () => {
        for (let next = pendingBodies.next(); !next.done; next = pendingBodies.next()) {
          const o = next.value;
          if (o.who !== who && o.pose && o.pose.clip !== "ragdoll" && postureUnavailable(o)) { skipped.set(o.who, passedOver(o)); continue; }
          try { await loadBody(o); } catch (e) {
            if (o.who === who) throw e;
            failed.set(o.who, { observation: o, cause: e instanceof Error ? e.message : String(e) });
          }
        }
      }));
      const latest = observe(who);
      if (!latest || latest.generation !== initial.generation || latest.avatar !== initial.avatar) {
        return { ok: false, who, error: "body changed or left while its skeleton loaded; read again" };
      }
      out = base(latest);
      if (!out.ok) return out;
      if (postureUnavailable(latest)) return missingPosture(out, latest, unevaluated(latest));
      if (loaded.get(who)?.clip !== latest.pose?.clip) return missingPosture(out, latest,
        `${whose(latest)} joints and contacts weren't read: the clip changed from ${shown(loaded.get(who)?.clip)} to ${shown(latest.pose?.clip)} while the skeleton loaded, so calling again can get them`);
      for (const [id, { observation: was, cause }] of failed) {
        const o = observe(id);
        if (!o) skipped.set(id, "it left");
        else if (o.generation !== was.generation || o.avatar !== was.avatar) skipped.set(id, "it changed while its skeleton loaded");
        else if ((o.pose?.clip ?? "idle") !== (was.pose?.clip ?? "idle"))
          skipped.set(id, o.pose && postureUnavailable(o) ? passedOver(o) : "it changed while its skeleton loaded");
        else unloaded.set(id, cause);
      }
      const evalTime = Date.now() / 1000;
      const swimPoseUsed = new Set<string>();
      for (const [id, item] of loaded) {
        const o = observe(id), unread = o && validate(o);
        if (unread) { unloaded.set(id, unread); loaded.delete(id); continue; }
        const gone = !o ? "it left"
          : o.generation !== item.observation.generation || o.avatar !== item.observation.avatar ? "it changed while its skeleton loaded"
          : freshness(o).status !== "current" ? "its reading is stale"
          : postureUnavailable(o) ? passedOver(o)
          : item.clip !== o.pose?.clip ? "it changed while its skeleton loaded" : "";
        if (gone) { skipped.set(id, gone); loaded.delete(id); continue; }
        item.observation = o;
        const mapped = Object.fromEntries(Object.entries(o.pose!.pose ?? {}).filter(([name]) => Object.hasOwn(item.body.av.nodes, name)));
        const hasOverride = Object.entries(mapped).some(([, v]) => !!poseChannels(v));
        item.body.poseAt(o.pose!.p, o.pose!.yaw, null, o.pose!.scale);
        const tilt = tiltQ(o.pose!);
        if (tilt) { item.body.av.root.quaternion.copy(tilt); item.body.av.root.updateMatrixWorld(true); }
        if (item.animation) this.clips.apply(item.animation, item.body, hasClipPhase(o.pose!) ? o.pose!.clipTime! : 0, item.rigKey);
        if (SWIM_CLIPS.includes(o.pose!.clip)) applySwim(item.body, o.pose!.clip === "swim" ? 1 : 0, evalTime);
        else if (usesSwimPose(o.pose!.locomotion, o.pose!.clip, { limp: o.pose!.clip === "ragdoll", override: hasOverride })) {
          applySwimPose(item.body, evalTime, o.pose!.locomotion!.mode === "surface");
          swimPoseUsed.add(id);
        }
        if (Number.isFinite(o.pose!.pitch) && o.pose!.clip !== "ragdoll" && item.body.av.nodes.head) item.body.av.nodes.head.quaternion.premultiply(
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.max(-.5, Math.min(.6, o.pose!.pitch!))));
        item.body.holdPose(mapped, { raw: o.pose!.clip !== "ragdoll" });
        item.body.av.root.updateMatrixWorld(true);
      }
      const own = loaded.get(who)!;
      const pose = own.observation.pose!;
      out.publishedRotations = structuredClone(pose.pose ?? {});
      out.poseEvaluation = SWIM_CLIPS.includes(pose.clip) || swimPoseUsed.has(who)
        ? { clip: pose.clip, source: "procedural_swim", time: evalTime, phase: "reader_clock" }
        : { clip: pose.clip, source: own.animation ? "vrma" : pose.clip === "ragdoll" ? "published_physics" : "rest_pose_estimate",
          time: hasClipPhase(pose) ? pose.clipTime : 0, phase: hasClipPhase(pose) ? "published" : "initial_frame_estimate" };
      out.unmappedBones = Object.keys(pose.pose ?? {}).filter(n => !Object.hasOwn(own.body.av.nodes, n));
      out.reachEvaluation = {};
      const entries: any[] = [];
      for (const [owner, item] of loaded) for (const [limb, e] of Object.entries(normalizeReachBag(item.observation.pose?.reach) ?? {}) as [string, any][]) {
        entries.push({ owner, limb, target: e.t, entry: e });
      }
      const plan = planReaches(entries, (id: string) => loaded.get(id)?.body?.contactSpecs, (id: string) => {
        const tags = loaded.get(id)?.body?.bodyTags;
        return tags?.ok ? tags.chains : null;
      }), evaluations = new Map<string, any>();
      for (const key of this.solveHistory.keys()) {
        const [owner, limb] = JSON.parse(key);
        if (loaded.has(owner) && !entries.some(e => e.owner === owner && e.limb === limb)) this.solveHistory.delete(key);
      }
      for (const e of plan.blocked) evaluations.set(reachKey(e.owner, e.limb), { ok: false, why: "cyclic-reach", reached: false });
      const places = new Map<string, { pos: number[]; normal: number[]; meet: true } | { why: string }>();
      for (const pair of plan.meets) {
        const limbs = pair.map((e: any) => loaded.get(e.owner)!.body.limb(e.limb));
        const at = pair.findIndex((e: any) => tracked(loaded.get(e.owner)!.observation, e.limb)), stiff = limbs.findIndex((l: any) => !l);
        const why = at >= 0 ? trackedWhy(loaded.get(pair[at].owner)!.observation, pair[at].limb)
          : stiff >= 0 ? `${whose(loaded.get(pair[stiff].owner)!.observation)} ${limbWord(pair[stiff].limb)} can't be brought to a place between the two` : null;
        const place = why ? null : meetAt(limbs[0], limbs[1]);
        pair.forEach((e: any, i: number) => places.set(reachKey(e.owner, e.limb), place ? { pos: place.pos, normal: place.normals[i], meet: true } : { why: why! }));
      }
      for (const task of plan.order) {
        const { owner, limb, entry: e } = task;
        const actor = loaded.get(owner)!;
        const actorPose = actor.observation.pose!;
        let target: any = null, why = "";
        const place = places.get(reachKey(owner, limb));
        if (place) { if ("why" in place) why = place.why; else target = place; }
        else if (e.t.who) {
          const body = loaded.get(e.t.who)?.body;
          target = body?.contact(e.t.point, e.t.standoff ?? 0.02);
          if (!target) why = body
            ? `${e.t.who}'s rig has no usable ${e.t.point}, so this reach can't be solved; body_state {who: ${JSON.stringify(e.t.who)}, detail: "contacts"} shows the points it has`
            : unloaded.has(e.t.who) ? `${e.t.who}'s body can't be read here, so this reach can't be checked: ${unloaded.get(e.t.who)}`
            : `${e.t.who}'s body can't be read here now (${skipped.get(e.t.who) ?? "it isn't present"}), so this reach can't be checked`;
        }
        else if (!e.t.space) target = e.t.p;
        else {
          const other = e.t.space === "self" ? null : observe(e.t.space), unread = other && validate(other);
          const frame = e.t.space === "self" ? actorPose : other && freshness(other).status === "current" ? other.pose : null;
          if (frame) target = rootPoint(e.t.p, frame);
          else why = unread ? `${e.t.space}'s body can't be read here, so a point in their frame can't be placed: ${unread}`
            : `${e.t.space}'s body has no current reading on this server, so a point in their frame can't be placed now`;
        }
        const key = reachKey(owner, limb), prior = this.solveHistory.get(key), at = Date.now();
        const history = prior?.generation === actor.observation.generation && sameReach(prior.entry, e) ? prior : null;
        const r: any = target ? actor.body.solve(limb, target, { palm: e.palm, apply: true, history: history?.history,
          dt: history ? Math.min(.1, Math.max(0, (at - history.at) / 1000)) : undefined }) : { ok: false, why };
        if (r.ok) this.solveHistory.set(key, { generation: actor.observation.generation, entry: e, history: r.history, at });
        const { history: _privateHistory, ...receipt } = r;
        evaluations.set(key, { ...receipt, target: Array.isArray(target) ? target : target?.pos, held: true, tracking: "requested", reached: r.ok && r.gap <= TOUCH_GAP,
          ...(place && r.ok ? { tip: receipt.tip ?? actor.body.limb(limb).tip } : {}) });
      }
      for (const limb of Object.keys(normalizeReachBag(pose.reach) ?? {})) out.reachEvaluation[limb] = evaluations.get(reachKey(who, limb)) ?? { ok: false, why: "unresolved reach", reached: false };
      const meetings = meetingsOf(own.observation, { evaluations, bodies: loaded, unread: (id) => unloaded.get(id) ?? skipped.get(id) });
      if (meetings.length) out.meetings = meetings; else delete out.meetings;
      if (!latest.self) out.summary = base(latest, undefined, meetings).summary;
      if (latest.self) {
        const solvedIncoming = collectIncoming(who).map((r) => {
          const solved = evaluations.get(reachKey(r.obs.who, r.limb));
          const why = !solved ? (unloaded.get(r.obs.who) ?? skipped.get(r.obs.who) ?? (freshness(r.obs).status !== "current" ? "reacher observation is stale" : "reacher skeleton could not be evaluated")) : undefined;
          return incomingSummaryRow(r, solved, why);
        });
        out.incoming = solvedIncoming;
        out.summary = base(latest, solvedIncoming, meetings).summary;
      }
      Object.defineProperty(out, "body", { value: own.body, enumerable: false });
      own.body.av.root.updateMatrixWorld(true);
      const incomplete = Object.values(out.reachEvaluation).some((r: any) => !r.ok);
      if (incomplete) {
        out.ok = false;
        out.error = `some of ${whose(own.observation)} held reaches couldn't be evaluated, so the joints and contacts here are incomplete; reachEvaluation says why for each limb${own.observation.self ? ", and reach {release: true, limb} releases one" : ""}`;
      }
      out.geometry = { status: incomplete ? "incomplete" : "derived", frame: "world", units: "metres", method: "humanoid skeleton + published pose + limb IK",
        inputs: [...loaded.values()].map(({ observation: o }) => ({ who: o.who, observedAt: o.receivedAt, bodyGeneration: o.generation })),
        limitations: ["Base VRMA posture, pitch, the published pose (rotation, translation and scale) and reach relations are evaluated; clip blending, gestures, gaze, wing/springbone motion and renderer interpolation are not reproduced.",
          "Contact surfaces are bone-bound anatomical estimates, not mesh measurements. Reach producers are evaluated before dependants; two limbs that reach for each other meet at one place; longer cyclic dependencies are reported as incomplete."] };
      if (detail === "bones" || detail === "all") {
        out.joints = Object.fromEntries(Object.entries(own.body.av.nodes).map(([name, raw]) => {
          const n = raw as any, position = n.getWorldPosition(new THREE.Vector3()).toArray();
          return [name, { position, selfPosition: selfPoint(position, pose), rotation: n.quaternion.toArray(),
            rotationSpace: "normalized bone local", quality: "derived" }];
        }));
      }
      if (detail === "contacts" || detail === "all") {
        const specs = own.body.contactSpecs;
        const vp = validatePoints(specs);
        if (!vp.ok) return vp;
        let points = vp.points;
        if (Array.isArray(requestedTags) && requestedTags.length) {
          const wanted = new Set(contactsMatchingTags(specs, normalizeContactTags(requestedTags)));
          points = points.filter((p) => wanted.has(p));
        }
        out.availablePoints = Object.keys(specs);
        out.contacts = Object.fromEntries(points.map(point => {
          const spec = specs[point];
          const c = own.body.contact(point, 0);
          const anchor = spec?.bone ? { bone: spec.bone } : spec?.node ? { node: spec.node } : { root: true };
          return [point, c ? { position: c.pos, normal: c.normal, selfPosition: selfPoint(c.pos, pose),
            quality: own.body.contactQuality(point), tier: spec?.tier ?? "intimate", tags: spec?.tags ?? [], anchor,
            ...(!incomplete ? { reachTarget: { who, point } } : {}), ...(spec?.bone ? { bone: spec.bone } : {}) }
            : { position: null, normal: null, quality: "unavailable", tier: spec?.tier ?? "intimate", tags: spec?.tags ?? [], anchor,
              reason: spec?.bone
                ? "this rig can't place it: it lacks the point's bone, or its bones don't form a body frame to place it in"
                : "this rig can't place it: it lacks the point's anchor" }];
        }));
      }
      return out;
    } catch (e) {
      const latest = observe(who);
      if (!latest || latest.generation !== initial.generation || latest.avatar !== initial.avatar) {
        return { ok: false, who, error: "body changed or left while its skeleton loaded; read again" };
      }
      out = base(latest);
      const cause = e instanceof Error ? e.message : String(e);
      const error = `${whose(latest)} joints and contacts weren't read: ${cause}`;
      if (latest.pose?.clip !== "ragdoll") return { ...missingPosture(out, latest, error), detail: cause };
      out.ok = false;
      out.error = error;
      out.publishedRotations = structuredClone(latest.pose?.pose ?? {});
      out.geometry = { status: "unavailable", error: cause };
      return out;
    }
  }
}
