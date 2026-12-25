import type { WorldAgent } from "./agent.ts";
import { REACH_NOTE_MS, CORE_RADIUS_M, DEFAULT_SPACE_M, MAX_SPACE_M, namedPointClass, reachHitClass } from "../shared/protocol/consent.js";
import { canonicalPoint } from "../shared/contact.js";
import { type ActResult, type Pose, done, refused, posePosition } from "./agent-result.ts";
import { ReachBody } from "./physics.ts";
import { names } from "../shared/places.js";
import { clampBodyScale } from "../shared/presence-wire.js";
import { REACH_LIMBS, canonicalLimb, defaultReachLimb, normalizeReachTarget, normalizeReachBag, describeTarget, diffReach, TOUCH_GAP, sameReach } from "../shared/reach-wire.js";
import { advertisedReachNames } from "../shared/body-tags.js";
import { bodyTagsFor } from "./rig-bones.ts";
import { contactEffector, meetingLimb } from "../shared/reach-order.js";
import { holdingWords, limbWord, shortWords, type Meeting } from "./body-state.ts";
import { shown } from "../shared/shown.js";
import { DEFAULT_BODY } from "../shared/avatar-defs.js";
import { worldToBodyLocal } from "../shared/rot.js";

/** Readings in a row that find two hands apart before a hold is said to have ended (about a second). */
const APART_READINGS = 3;
const unknownLimb = (raw: unknown, done: string, avail?: string[]) =>
  avail && avail.length
    ? `there's no limb called ${shown(raw)}, so nothing was ${done}; this body's reach tags are: ${avail.join(", ")}`
    : avail
      ? `this body has no reach tags, so nothing was ${done}`
      : `there's no limb called ${shown(raw)}, so nothing was ${done}; limb takes leftHand, rightHand, leftFoot or rightFoot`;
/** A point in a body's root frame → world, matching THREE's rotation.y=yaw
 *  (x' = x·cos + z·sin, z' = −x·sin + z·cos) — the same transform every
 *  browser's localToWorld applies to the same descriptor. */
function frameToWorld(p: number[], yaw: number, local: number[]): number[] {
  const c = Math.cos(yaw ?? 0), s = Math.sin(yaw ?? 0);
  return [
    p[0] + local[0] * c + local[2] * s,
    (p[1] ?? 0) + local[1],
    p[2] - local[0] * s + local[2] * c,
  ];
}

export class AgentReach {
  constructor(readonly a: WorldAgent) {}

  private reachBodies = new Map<string, ReachBody | null>();
  private reachBodyLoads = new Map<string, Promise<ReachBody | null>>();
  reachTicks = 0;
  private reachReading: any = null;
  private reachReadingEpoch = 0;
  private reachReadingBusy = false;
  private async refreshReachReading(asked?: string) {
    const epoch = ++this.reachReadingEpoch;
    const reading = await this.a.bodyState(this.a.name, "all");
    if (epoch === this.reachReadingEpoch) { this.reachReading = reading; this.noteMeetings(reading, asked); }
  }

  /** Who I'm holding, as I was last told: `limb>who>theirs` → the meeting, and how many readings in a row found it apart. */
  readonly held = new Map<string, { m: Meeting; apart: number }>();
  /** Say once that a hold began and once that it ended. `asked`: the limb a reach call is about, whose reply says it. */
  private noteMeetings(reading: any, asked?: string) {
    if (!reading?.reaches) return;
    const now = new Map((reading.meetings ?? [] as Meeting[]).map((m: Meeting) => [`${m.limb}>${m.with}>${m.theirs}`, m] as const)) as Map<string, Meeting>;
    const say = (m: Meeting, text: string) => this.a.ping({ ts: Date.now(), kind: "touch", who: m.with, text });
    for (const [key, h] of this.held) {
      const m = now.get(key);
      h.apart = m?.state === "apart" ? h.apart + 1 : 0;
      if (m && h.apart < APART_READINGS) continue;
      this.held.delete(key);
      const why = m ? `you're ${m.short ? shortWords(m.short) : "too far apart"}`
        : !this.a.people.has(h.m.with) ? "they aren't here any more"
        : reading.reaches[h.m.limb] ? "they let go" : `your ${limbWord(h.m.limb)} let go`;
      say(h.m, `and you are no longer ${holdingWords(h.m).replace(` with ${h.m.with}`, "")}: ${why}`);
    }
    for (const [key, m] of now) {
      if (m.state !== "holding" || this.held.has(key)) continue;
      this.held.set(key, { m, apart: 0 });
      if (m.limb !== asked) say(m, `and you are ${holdingWords(m).replace(` with ${m.with}`, "")} (your ${limbWord(m.limb)}, their ${limbWord(m.theirs)})`);
    }
  }
  /** Forget the holds of the limbs I let go myself, and say so in the reply. */
  private endHolds(limb?: string): string {
    const ended = [...this.held].filter(([, h]) => limb === undefined || h.m.limb === limb);
    for (const [key] of ended) this.held.delete(key);
    return ended.map(([, h]) => `; you're no longer ${holdingWords(h.m)}`).join("");
  }

  lastReachPing = new Map<string, number>();
  dropReachesAt(actor: string, limb?: string, cls?: string): string[] {
    const name = this.a.nameOfActor(actor), out: string[] = [];
    const nearSpaceM = cls === "near" ? MAX_SPACE_M : 0;
    for (const [l, e] of [...this.a.reaches]) {
      const held = name ? this.reachHolders(e.t, undefined, nearSpaceM).find((h) => h.name === name) : undefined, atBody = e.t?.who != null || e.t?.space != null;
      const hit = limb !== undefined ? l === limb && (!!held || !atBody) : !!held && (!cls || held.cls === cls);
      if (hit) { this.a.reaches.delete(l); out.push(AgentReach.LIMB_WORD[l] ?? l); } }
    return out;
  }
  private bodiesAtPoint(pt: number[], nearSpaceM = 0): { name: string; cls: string; d?: number }[] {
    const out: { name: string; cls: string; d?: number }[] = [];
    for (const [name, person] of this.a.people) {
      const at = (person.pose as any)?.p;
      if (name === this.a.name || !Array.isArray(at) || at.length !== 3 || !at.every(Number.isFinite)) continue;
      const pose = person.pose as any;
      const scale = clampBodyScale(pose?.scale);
      const local = worldToBodyLocal(at, pt, { q: pose?.q, yaw: pose?.yaw, scale });
      const bounds = this.reachBodySync(person.avatar || DEFAULT_BODY)?.bounds ?? null;
      const cls = reachHitClass([0, 0, 0], local, bounds, nearSpaceM > 0 ? nearSpaceM / scale : 0);
      if (cls) out.push({ name, cls, d: Math.hypot(pt[0] - at[0], pt[1] - at[1], pt[2] - at[2]) });
    }
    return out;
  }
  private reachHolders(t: any, targetContacts?: Record<string, any> | null, nearSpaceM = 0): { name: string; cls: string; d?: number }[] {
    if (t?.who !== undefined) {
      if (t.who === this.a.name) return [];
      const person = this.a.people.get(t.who);
      const specs = targetContacts ?? (person ? this.reachBodySync(person.avatar || DEFAULT_BODY)?.contactSpecs : undefined);
      const cls = AgentReach.reachClass(t, t.who, 1, specs) ?? "touch";
      return [{ name: t.who, cls }];
    }
    if (!Array.isArray(t?.p) || t.p.length !== 3 || !t.p.every(Number.isFinite)) return [];
    const p = t.p as number[];
    if (t.space === undefined) return this.bodiesAtPoint(p, nearSpaceM);
    if (t.space === "self" || t.space === this.a.name) {
      const world = AgentReach.poseToWorld(this.a.selfPose() ?? { p: [this.a.pos.x, this.a.pos.y, this.a.pos.z], yaw: this.a.yaw }, p);
      return world ? this.bodiesAtPoint(world, nearSpaceM) : [];
    }
    const targetPerson = this.a.people.get(t.space);
    const scale = clampBodyScale((targetPerson?.pose as any)?.scale);
    const bounds = targetPerson ? this.reachBodySync(targetPerson.avatar || DEFAULT_BODY)?.bounds ?? null : null;
    const own = AgentReach.reachClass(t, t.space, scale, undefined, bounds, nearSpaceM);
    const world = AgentReach.poseToWorld(targetPerson?.pose, p);
    return [...(own ? [{ name: t.space as string, cls: own, d: Math.hypot(p[0], p[1], p[2]) }] : []), ...(world ? this.bodiesAtPoint(world, nearSpaceM).filter((h) => h.name !== t.space) : [])];
  }
  private static poseToWorld(pose: any, local: number[]): number[] | null {
    const at = pose?.p;
    if (!Array.isArray(at) || at.length !== 3 || !at.every(Number.isFinite)) return null;
    const l = local, q = pose.q;
    if (Array.isArray(q) && q.length === 4 && q.every(Number.isFinite)) {
      const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1, x = q[0] / n, y = q[1] / n, z = q[2] / n, w = q[3] / n;
      const cx = y * l[2] - z * l[1], cy = z * l[0] - x * l[2], cz = x * l[1] - y * l[0];
      const dx = y * cz - z * cy, dy = z * cx - x * cz, dz = x * cy - y * cx;
      return [at[0] + l[0] + 2 * (w * cx + dx), at[1] + l[1] + 2 * (w * cy + dy), at[2] + l[2] + 2 * (w * cz + dz)];
    }
    const yaw = Number(pose.yaw) || 0, c = Math.cos(yaw), sn = Math.sin(yaw);
    return [at[0] + l[0] * c + l[2] * sn, at[1] + l[1], at[2] - l[0] * sn + l[2] * c];
  }
  static reachClass(t: any, name: string, scale = 1, targetContacts?: Record<string, any>, targetBounds?: any, spaceM = 0): string | null {
    if (t?.who === name) return namedPointClass(t.point, targetContacts)?.cls ?? null;
    if (t?.space === name && Array.isArray(t.p)) return reachHitClass([0, 0, 0], t.p.map((v: number) => v / scale), targetBounds ?? null, spaceM / scale);
    return null;
  }
  private async reachRefusalFor(limb: string, holders: { name: string; actor: string; cls: string; d?: number }[], sinceSeq: number, since: number, point?: string, targetContacts?: Record<string, any> | null) {
    // Fresh refusals (seq > sinceSeq, or ts >= since for synthetic test entries without seq) match on (target actor, limb) with no client-side class check.
    // Cached cooldown replays match canonical point names on named reaches (never falling back to
    // class, so a prior refusal on chest_front can't shadow an allowed reach to hip_l), match by class on direct
    // coordinate body hits, and for `near` only match reaches at or closer than the refused distance.
    const isFresh = (x: { ts: number; seq?: number }) => (typeof x.seq === "number" ? x.seq > sinceSeq : x.ts >= since);
    const holderOf = (x: { to: string }) => holders.find((h) => h.actor === x.to);
    const canon = point ? (canonicalPoint(point, targetContacts ?? undefined) ?? point) : undefined;
    const cachedHolderOf = (x: { to: string; cls: string; point?: string; d?: number }) =>
      holders.find((h) => h.actor === x.to && (canon
        ? (x.point !== undefined && (canonicalPoint(x.point, targetContacts ?? undefined) ?? x.point) === canon)
        : (x.point === undefined && h.cls === x.cls
          && (h.cls !== "near" || (typeof h.d === "number" && h.d <= (typeof x.d === "number" ? x.d : CORE_RADIUS_M + DEFAULT_SPACE_M) + 0.05)))));
    if (this.a.joined && !this.a.closed) {
      if ((this.a as any).ws) {
        await this.a.syncPoseFence();
        const r = this.a.reachRefusals.find((x) => isFresh(x) && (x.limb ?? limb) === limb && holderOf(x));
        if (r) {
          const h = holderOf(r)!;
          if (r.cls === "near" && typeof h.d === "number") (r as any).d = Math.min((r as any).d ?? Infinity, h.d);
          return { r, by: h.name, fresh: true };
        }
      } else {
        for (let i = 0; i < 16 && this.a.joined && !this.a.closed; i++) {
          const r = this.a.reachRefusals.find((x) => isFresh(x) && (x.limb ?? limb) === limb && holderOf(x));
          if (r) {
            const h = holderOf(r)!;
            if (r.cls === "near" && typeof h.d === "number") (r as any).d = Math.min((r as any).d ?? Infinity, h.d);
            return { r, by: h.name, fresh: true };
          }
          await new Promise((res) => setTimeout(res, 50));
        }
      }
    }
    const r = [...this.a.reachRefusals].reverse().find((x) => cachedHolderOf(x) && x.ts > Date.now() - REACH_NOTE_MS);
    return r ? { r, by: cachedHolderOf(r)!.name, fresh: false } : null;
  }

  private static readonly LIMB_WORD: Record<string, string> = {
    leftHand: "left hand", rightHand: "right hand", leftFoot: "left foot", rightFoot: "right foot",
  };

  private reachBodyFor(path: string): Promise<ReachBody | null> {
    if (this.reachBodies.has(path)) return Promise.resolve(this.reachBodies.get(path) ?? null);
    let p = this.reachBodyLoads.get(path);
    if (!p) {
      p = ReachBody.create(this.a.httpBase, path)
        .catch(() => null)
        .then((b) => { this.reachBodies.set(path, b); this.reachBodyLoads.delete(path); return b; });
      this.reachBodyLoads.set(path, p);
    }
    return p;
  }
  private reachBodySync(path: string): ReachBody | null | undefined { return this.reachBodies.get(path); }

  private reachTargetPoint(t: { who?: string; point?: string; standoff?: number; p?: number[]; space?: string }):
    { pos: number[]; normal?: number[] } | { err: string } | undefined {
    if (t.p) {
      if (!t.space) return { pos: t.p };
      if (t.space === "self") return { pos: frameToWorld([this.a.pos.x, this.a.pos.y, this.a.pos.z], this.a.yaw, t.p) };
      const person = this.a.people.get(t.space);
      const pp = posePosition(person?.pose);
      if (!person || !pp) return { err: `${t.space} is not here (or has no position yet)` };
      return { pos: AgentReach.poseToWorld(person.pose, t.p)! };
    }
    const self = t.who === this.a.name;
    const person = self ? null : this.a.people.get(t.who!);
    if (!self && !person) return { err: `nobody called "${t.who}" is present` };
    const path = self ? this.a.avatar : (person!.avatar || DEFAULT_BODY);
    const body = this.reachBodySync(path);
    if (body === undefined) return undefined;
    if (!body) return { err: `${self ? "your" : `${t.who}'s`} body couldn't be set up on this server (its model, or the server's skeleton solver, didn't load), so it can't check this reach` };
    if (self) body.poseAt([this.a.pos.x, this.a.pos.y, this.a.pos.z], this.a.yaw, this.a.heldPose ?? null, 1, this.a.clip !== "ragdoll");
    else {
      const pose = person!.pose;
      const pp = posePosition(pose);
      if (!pp) return { err: `${t.who} has no known position yet` };
      body.poseAt(pp, pose?.yaw ?? 0, (pose as { pose?: Record<string, number[]> | null })?.pose ?? null, pose?.scale, pose?.clip !== "ragdoll");
      const q = (pose as { q?: unknown } | null)?.q;
      if (Array.isArray(q) && q.length === 4 && q.every(Number.isFinite) && Math.hypot(...q) > 1e-6) {
        body.av.root.quaternion.set(q[0], q[1], q[2], q[3]).normalize(); body.av.root.updateMatrixWorld(true);
      }
    }
    const c = body.contact(t.point!, t.standoff ?? 0.02);
    if (!c) return { err: `${t.who}'s rig has no ${t.point}` };
    return c;
  }

  private solveReachEntry(limb: string, entry: { t: any; palm?: false }):
    | { state: "pending" } | { state: "err"; err: string }
    | { state: "ok"; reached: boolean; gap: number; bound: string[]; dist: number | null; arm: number | null; palmResidual: number | null } {
    if (this.a.joined) {
      const reading = this.reachReading;
      if (!reading || !sameReach(reading.reaches?.[limb], entry)) return { state: "pending" };
      const solved = reading.reachEvaluation?.[limb];
      if (!solved?.ok) return { state: "err", err: solved?.why === "cyclic-reach"
        ? "it depends on a loop of reaches (limbs reaching for limbs that reach back), so it can't be solved until a limb in the loop lets go"
        : solved?.why ?? reading.error ?? "body pose could not be evaluated" };
      const dist = solved.target && solved.shoulder ? Math.hypot(...solved.target.map((v: number, i: number) => v - solved.shoulder[i])) : null;
      return { state: "ok", reached: solved.reached, gap: solved.gap, bound: solved.bound,
        dist, arm: reading.body?.armLength(limb) ?? null, palmResidual: solved.palmResidual };
    }
    const tp = this.reachTargetPoint(entry.t);
    if (tp === undefined) return { state: "pending" };
    if ("err" in tp) return { state: "err", err: tp.err };
    const own = this.reachBodySync(this.a.avatar);
    if (own === undefined) return { state: "pending" };
    if (!own) return { state: "err", err: "your body couldn't be set up on this server (its model, or the server's skeleton solver, didn't load), so it can't check this reach" };
    own.poseAt([this.a.pos.x, this.a.pos.y, this.a.pos.z], this.a.yaw, this.a.heldPose ?? null);
    const s = own.solve(limb, tp, { palm: entry.palm !== false });
    if (!s.ok) return { state: "err", err: s.why };
    const reached = Number.isFinite(s.gap) && s.gap <= TOUCH_GAP && !s.bound.includes("no-target");
    const dist = s.shoulder
      ? Math.hypot(tp.pos[0] - s.shoulder[0], tp.pos[1] - s.shoulder[1], tp.pos[2] - s.shoulder[2]) : null;
    return { state: "ok", reached, gap: s.gap, bound: s.bound, dist, arm: own.armLength(limb), palmResidual: s.palmResidual };
  }

  /** Reach a limb toward a target (wire grammar: {who, point, standoff?} or
   *  {p:[x,y,z], space?: 'world'|'self'|id}). Sets the descriptor streaming
   *  either way; the reply says what the arm actually achieves. */
  async reach(limbRaw: string | undefined, targetRaw: unknown, opts: { palm?: boolean } = {}): Promise<ActResult> {
    const bt = (await bodyTagsFor(this.a.httpBase, this.a.avatar).catch(() => null))
      ?? this.reachBodySync(this.a.avatar)?.bodyTags
      ?? null;
    const advertised = bt?.ok ? advertisedReachNames(bt) : REACH_LIMBS;
    const defaultLimb = defaultReachLimb(bt?.ok ? bt.chains : null);
    if (!limbRaw && !defaultLimb) {
      return { ok: false, text: "this body has no reach tags, so nothing was reached" };
    }
    const limb = canonicalLimb(limbRaw ?? defaultLimb!, advertised);
    if (!limb) return { ok: false, text: unknownLimb(limbRaw, "reached", bt?.ok ? advertised : undefined) };
    const t = normalizeReachTarget(targetRaw);
    if (!t) {
      return { ok: false, text: "reach couldn't use that target, so nothing was reached: pass {who, point} for a named contact point on a body (who a participant id from look), or {x, y, z} with an optional space ('world' by default, 'self' for your own frame, or a participant id for theirs)" };
    }
    if (!this.a.joined) await this.reachBodyFor(this.a.avatar);
    if (t.who !== undefined && t.who !== this.a.name) {
      const person = this.a.people.get(t.who);
      if (!person) {
        const names = [...this.a.people.keys()].filter((n) => n !== this.a.name).slice(0, 12);
        return { ok: false, text: `nobody called "${t.who}" is here${names.length ? ` (present: ${names.join(", ")})` : ""}` };
      }
      if (!this.a.joined) await this.reachBodyFor(person.avatar || DEFAULT_BODY);
    }
    const entry: { t: any; palm?: false; reached?: true } = { t, ...(opts.palm === false ? { palm: false as const } : {}) };
    const since = Date.now();
    const sinceSeq = this.a.reachRefusalSeq;
    this.a.reaches.set(limb, entry);
    if (this.a.joined) await this.refreshReachReading(limb);
    const res = this.solveReachEntry(limb, entry);
    if (res.state === "ok" && res.reached) entry.reached = true;
    const limbW = AgentReach.LIMB_WORD[limb] ?? limb;
    const what = describeTarget(t, this.a.name);
    const holders = this.reachHolders(t, undefined, MAX_SPACE_M).flatMap((h) => { const actor = this.a.actorIds.get(h.name); return actor ? [{ ...h, actor }] : []; });
    if (holders.length && this.a.joined) {
      const targetSpecs = t.who !== undefined && t.who !== this.a.name
        ? this.reachBodySync(this.a.people.get(t.who)?.avatar || DEFAULT_BODY)?.contactSpecs ?? null
        : null;
      const refused = await this.reachRefusalFor(limb, holders, sinceSeq, since, t.point, targetSpecs);
      if (refused) {
        if (this.a.reaches.get(limb) === entry) { this.a.reaches.delete(limb); this.endHolds(limb); }
        const { r } = refused, ago = Math.round((Date.now() - r.ts) / 1000);
        const fix = r.fix ? ` ${String(r.fix).replace(/\.?$/, ".")}` : "";
        // never an invitation to try again (11 refused reaches, 12-13): the rule is in `fix`, and retrying doesn't ask them
        return { ok: false, text: `${limbW} toward ${what}: ${refused.fresh ? "not shown to anyone — " : ""}${refused.by}'s consent refused it (class ${r.cls}): ${r.to ? String(r.why).split(r.to).join(refused.by) : r.why}.${fix} `
          + (refused.fresh ? "The reach is withdrawn; nobody saw your hand there."
            : `That refusal was logged ${ago}s ago (said once per ${REACH_NOTE_MS / 1000}s), so the reach is withdrawn; it may have appeared briefly while checked.`) };
      }
    }
    if (res.state !== "ok") {
      const why = res.state === "err" ? res.err : "skeletons still loading; the verdict follows on the next check";
      return { ok: true, text: `${limbW} reaching toward ${what} — streamed, but unverified: ${why}` };
    }
    const met = this.a.joined ? (this.reachReading?.meetings as Meeting[] | undefined)?.find((m) => m.limb === limb) : undefined;
    if (met?.state === "holding") {
      return { ok: true, text: `you're ${holdingWords(met)} (your ${limbW}, their ${limbWord(met.theirs)}). It lasts until one of you lets go; reach {release: true} does.` };
    }
    if (met?.state === "apart") {
      return { ok: true, text: `your ${limbW} and ${met.with}'s ${limbWord(met.theirs)} reach for each other but don't meet yet: ${met.short ? `${shortWords(met.short)}; ` : ""}they meet once you're both close enough, and you'll hear it.` };
    }
    if (res.reached) {
      return { ok: true, text: `${limbW} reaching ${what} (endpoint gap ${Math.round(res.gap * 1000)}mm). The target stays tracked until reach {release: true} or knockdown; this is an endpoint measurement, not a stability measurement.` };
    }
    const short = Number.isFinite(res.gap) ? `${res.gap.toFixed(2)}m short` : "not arriving";
    const why = res.bound.length ? ` (limited by: ${res.bound.join(", ")})` : "";
    const advice = res.bound.includes("reach") && res.dist != null && res.arm != null
      ? ` — the target is ${res.dist.toFixed(1)}m from your shoulder and your arm is ${res.arm.toFixed(2)}m long; get closer${res.bound.length > 1 ? ` (${res.bound.filter((b: string) => b !== "reach").join(", ")} may still hold it short)` : " and it will land"}`
      : "";
    return { ok: true, text: `${limbW} reaching toward ${what}: ${short}${why}${advice}. The arm extends that way and keeps tracking; it touches if the distance closes.` };
  }

  /** Let go with one limb, or all of them. Propagates as absence: the next
   *  presence packet simply stops carrying the descriptor. */
  releaseReach(limbRaw?: string | null): ActResult {
    if (limbRaw == null) {
      const n = this.a.reaches.size, ended = this.endHolds();
      this.a.reaches.clear();
      return done(n ? `let go — all reaches released${ended}` : "you weren't reaching for anything");
    }
    const bt = this.reachBodySync(this.a.avatar)?.bodyTags ?? null;
    const advertised = bt?.ok ? advertisedReachNames(bt) : REACH_LIMBS;
    const limb = canonicalLimb(limbRaw, advertised);
    if (!limb) return refused(unknownLimb(limbRaw, "released", bt?.ok ? advertised : undefined));
    const limbW = AgentReach.LIMB_WORD[limb] ?? limb;
    return done(this.a.reaches.delete(limb)
      ? `${limbW} released${this.endHolds(limb)}`
      : `your ${limbW} wasn't reaching for anything`);
  }

  reachTick() {
    if (this.a.joined) {
      if (this.reachReadingBusy) return;
      this.reachReadingBusy = true;
      void this.refreshReachReading().then(() => {
        for (const [limb, entry] of this.a.reaches) {
          const res = this.solveReachEntry(limb, entry);
          if (res.state === "ok" && res.reached) entry.reached = true; else delete entry.reached;
        }
      }).catch(() => { for (const entry of this.a.reaches.values()) delete entry.reached; })
        .finally(() => { this.reachReadingBusy = false; });
      return;
    }
    for (const [limb, entry] of this.a.reaches) {
      const t = entry.t;
      if (t.who !== undefined) {
        const path = t.who === this.a.name ? this.a.avatar : (this.a.people.get(t.who)?.avatar || DEFAULT_BODY);
        void this.reachBodyFor(path);
      }
      void this.reachBodyFor(this.a.avatar);
      const res = this.solveReachEntry(limb, entry);
      if (res.state !== "ok") continue;
      if (res.reached) entry.reached = true; else delete entry.reached;
    }
  }

  /** Does one of my limbs reach for the limb that reaches for it? */
  private reachesBack(id: string, limb: string, t: any): boolean {
    const specs = (who: string) => this.reachBodySync(who === this.a.name ? this.a.avatar : this.a.people.get(who)?.avatar || DEFAULT_BODY);
    return !!meetingLimb(id, limb, t, (_who: string, l: string) => this.a.reaches.get(l)?.t,
      (who: string, point: string) => { const b = specs(who); return contactEffector(point, b?.contactSpecs, b?.bodyTags?.ok ? b.bodyTags.chains : null); });
  }

  noteReachEvents(id: string, prev: Pose | null, pose: Pose) {
    const bag = normalizeReachBag((pose as { reach?: unknown }).reach);
    const prevBag = prev ? normalizeReachBag((prev as { reach?: unknown }).reach) : null;
    if (!bag && !prevBag) return;
    if (!prev) return;
    const REACH_REFRACT_MS = 15_000;
    for (const ev of diffReach(prevBag, bag, this.a.name)) {
      const limbW = AgentReach.LIMB_WORD[ev.limb] ?? ev.limb;
      if (ev.type === "touch" && this.reachesBack(id, ev.limb, ev.entry!.t) && !(pose as any).xr) continue;   // noteMeetings says it
      if (ev.type === "release") {
        this.a.gate.act(id, `reach-release:${ev.limb}`, `withdraws their ${limbW}`);
        continue;
      }
      const key = `${ev.type}:${ev.limb}:${id}`;
      const now = Date.now();
      if (now - (this.lastReachPing.get(key) ?? 0) < REACH_REFRACT_MS) continue;
      this.lastReachPing.set(key, now);
      const what = describeTarget(ev.entry!.t, this.a.name);
      this.a.ping({
        ts: now, kind: ev.type, who: id,
        text: ev.type === "touch" ? `touches ${what} (${limbW})` : `reaches toward ${what} (${limbW})`,
      });
    }
  }
}
