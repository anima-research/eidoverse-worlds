import type { WorldAgent } from "./agent.ts";
import { type ActResult, type Pose, done, refused, posePosition } from "./agent-result.ts";
import { ReachBody } from "./physics.ts";
import { names } from "../shared/places.js";
import { REACH_LIMBS, canonicalLimb, defaultReachLimb, normalizeReachTarget, reachOf, describeTarget, diffReach, TOUCH_GAP, arrives, sameReach, answersTry, POSE_OLD_MS } from "../shared/reach-wire.js";
import { advertisedReachNames } from "../shared/body-tags.js";
import { bodyTagsFor, cachedReachProfile } from "./rig-bones.ts";
import { canonicalPoint } from "../shared/contact.js";
import { limbEnd } from "../shared/reach-order.js";
import { HeldHands, apartWords, asSentences, holdingWords, limbWord } from "../shared/reach-meet.js";
import { shown } from "../shared/shown.js";
import { DEFAULT_BODY } from "../shared/avatar-defs.js";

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

/** How long a reach call waits for the relay's answer. A later one comes as an event. */
const ANSWER_MS = 800;
type Entry = { t: any; palm?: false; reached?: true; n?: number };
/** What the relay last said of one try. `asked`: a reach call is waiting, whose reply says it. `owed`: a reach call ended
 *  without an answer, so a yes is said too when it comes. `readAt`: when it was last measured. */
type Try = { shown: boolean; readAt?: number; no?: any; over?: string; asked?: (() => void) | null; owed?: boolean };

export class AgentReach {
  constructor(readonly a: WorldAgent) {}

  private reachBodies = new Map<string, ReachBody | null>();
  private reachBodyLoads = new Map<string, Promise<ReachBody | null>>();
  reachTicks = 0;
  private reachReading: any = null;
  private reachReadingEpoch = 0;
  private reachReadingBusy = false;
  private async refreshReachReading() {
    const epoch = ++this.reachReadingEpoch;
    const reading = await this.a.bodyState(this.a.name, "all");
    if (epoch === this.reachReadingEpoch) this.reachReading = reading;
  }

  readonly hands = new HeldHands({
    me: () => this.a.name,
    bagOf: (who: string) => {
      if (who === this.a.name) return this.a.clip === "ragdoll" ? {} : Object.fromEntries(this.a.reaches);
      const p = this.a.people.get(who);
      return p?.pose ? reachOf(p.pose, Date.now() - (p.observedAt ?? 0) > POSE_OLD_MS) : null;
    },
    limbAt: (who: string, point: string) => { const { specs, chains } = this.profileOf(who); return limbEnd(point, specs, chains); },
    say: (text: string, pair: { with: string }) => this.a.ping({ ts: Date.now(), kind: "hands", who: pair.with, text }),
    letGo: (limb: string) => this.a.reaches.delete(limb),
    again: (limb: string, { t, palm }: Entry) => { this.a.reaches.set(limb, { t, ...(palm === false ? { palm } : {}), n: ++this.tryCount }); this.a.sendPoseNow({ force: true }); },
  });
  private profileOf(who: string) { return cachedReachProfile(this.a.httpBase, who === this.a.name ? this.a.avatar : this.a.people.get(who)?.avatar || DEFAULT_BODY); }
  /** Let go with one limb, or all. Returns what that ended, in words. */
  letGo(limb?: string): string {
    if (limb === undefined) this.a.reaches.clear(); else this.a.reaches.delete(limb);
    return asSentences(this.hands.end(limb));
  }

  lastReachPing = new Map<string, number>();
  private tries = new WeakMap<Entry, Try>();
  private tryCount = 0;
  private tryOf(entry: Entry): Try {
    let t = this.tries.get(entry);
    if (!t) this.tries.set(entry, t = { shown: false });
    return t;
  }
  /** The connection is gone, or I came in anew: what the relay said of my hands no longer stands, and it answers each again. */
  linkLost() {
    if (this.a.reaches.size) void bodyTagsFor(this.a.httpBase, this.a.avatar);   // it may be another body: profileOf reads it here
    for (const e of this.a.reaches.values()) { this.tryOf(e).shown = false; delete e.reached; }
    this.hands.anew();
  }
  /** The relay's answer about one limb (server/reach-gate.ts: reach-shown, reach-refused, reach-revoked). A no ends the reach
   *  here too. Returns what to say as an event: null when a reach call is waiting and its reply says it, when it is no news, or
   *  when it is about a try I have already replaced or let go. */
  answered(m: any): string | null {
    const limb = String(m.limb), entry = this.a.reaches.get(limb);
    // a relay from before numbered tries repeats no `n`, and refuses for consent only
    if (m.n === undefined && m.type === "reach-refused") m = { ...m, code: "consent" };
    if (!entry || !answersTry(m, entry, (who: string) => this.a.actorIds.get(who))) return null;
    const t = this.tryOf(entry), asked = t.asked, owed = t.owed, had = t.shown, what = `your ${limbWord(limb)} toward ${describeTarget(entry.t, this.a.name)}`;
    t.owed = false; t.shown = m.type === "reach-shown";
    if (t.shown) this.hands.look();
    else {
      t.no = m; t.over = this.letGo(limb);
      this.a.sendPoseNow({ force: true });   // at once: after they let go of a hand, the relay takes a new one only once a packet came without it
    }
    if (asked) { asked(); return null; }
    if (t.shown) return owed ? `${what} is shown now` : null;
    return `${what} ${had ? "is no longer shown" : "was not shown to anyone"}${m.code === "consent" ? ` (consent class ${m.class})` : ""}: ${this.noWords(m)} It is withdrawn.${t.over}`;
  }
  /** Why, by name, with the rule after a consent no. Never an invitation to try again (11 refused reaches, 12-13). */
  private noWords(m: any): string {
    const id = String(m.to ?? m.by ?? ""), who = this.a.nameOfActor(id) ?? id;
    const why = m.type === "reach-revoked" ? `${who} let go of it` : String(m.why ?? "it can't be shown");
    return [id ? why.split(id).join(who) : why, m.fix].filter(Boolean).map((x) => String(x).replace(/\.?$/, ".")).join(" ");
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

  private solveReachEntry(limb: string, entry: Entry):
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
      return { state: "ok", reached: arrives(solved.gap, entry.reached), gap: solved.gap, bound: solved.bound,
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

  /** What a measurement says of `reached`: nothing when it couldn't be made, until the last is as old as a pose may be; and a
   *  hand the world hasn't shown hasn't reached. */
  private attest(limb: string, entry: Entry, res: { state: string; reached?: boolean }) {
    const t = this.tryOf(entry), read = res.state === "ok";
    if (read) t.readAt = Date.now();
    if (read && res.reached && (t.shown || !this.a.joined) && !this.hands.waits(limb)) entry.reached = true;
    else if (read || Date.now() - (t.readAt ?? 0) > POSE_OLD_MS) delete entry.reached;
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
    if (this.a.clip === "ragdoll") return { ok: false, text: "your body is limp, so its arms can't reach, and nothing was reached: get up first (move does)" };
    if (!this.a.joined) await this.reachBodyFor(this.a.avatar);
    if (t.who !== undefined && t.who !== this.a.name) {
      const person = this.a.people.get(t.who);
      if (!person) {
        const names = [...this.a.people.keys()].filter((n) => n !== this.a.name).slice(0, 12);
        return { ok: false, text: `nobody called "${t.who}" is here${names.length ? ` (present: ${names.join(", ")})` : ""}` };
      }
      if (!this.a.joined) await this.reachBodyFor(person.avatar || DEFAULT_BODY);
    }
    if (t.point) t.point = canonicalPoint(t.point, this.profileOf(t.who!).specs) ?? t.point;   // the relay's name for it
    const entry: Entry = { t, ...(opts.palm === false ? { palm: false as const } : {}), n: ++this.tryCount };
    const before = this.a.reaches.get(limb), same = !!before && sameReach(before, entry), had = same && this.tryOf(before).shown;
    const mine = this.tryOf(entry), answer = new Promise<void>((res) => { mine.asked = res; });
    if (same) { mine.shown = had; mine.readAt = this.tryOf(before).readAt; if (before.reached) entry.reached = true; }
    this.a.reaches.set(limb, entry);
    this.hands.look();
    const limbW = limbWord(limb);
    const what = describeTarget(t, this.a.name);
    let unsure = "";
    if (this.a.joined) {
      this.a.sendPoseNow({ force: true });
      await Promise.race([answer, new Promise((res) => setTimeout(res, ANSWER_MS))]);
      if (!mine.no) await this.refreshReachReading();
      mine.asked = null;
      if (mine.no) {
        const { no } = mine;
        return { ok: false, text: `${limbW} toward ${what}: ${had ? "no longer shown" : "not shown to anyone"} — ${no.code === "consent" ? `${this.a.nameOfActor(no.to) ?? no.to}'s consent refused it (class ${no.class}): ` : ""}${this.noWords(no)} The reach is withdrawn${had ? "" : "; nobody saw your hand there"}.${mine.over}` };
      }
      if (this.a.reaches.get(limb) !== entry) return { ok: false, text: `${limbW} toward ${what}: this reach ended before the world answered it` };
      if (!mine.shown) { mine.owed = true; unsure = "not confirmed yet: the world hasn't said whether your hand is shown, and you'll hear when it does. "; }
    }
    const res = this.solveReachEntry(limb, entry);
    this.attest(limb, entry, res);
    // the reply says what this limb holds
    const pair = this.hands.look((text: string, p: any) => { if (p.limb !== limb || !p.holding) this.hands.host.say(text, p); }).find((p) => p.limb === limb);
    if (pair) return { ok: true, text: `${unsure}${pair.holding ? `you're ${holdingWords(pair)}`
      : apartWords(pair, this.reachReading?.meetings?.find((m: { limb: string }) => m.limb === limb) ?? { why: "err" in res ? res.err : "the bodies are still loading" })}. reach {release: true} lets go.` };
    if (res.state !== "ok") {
      const why = res.state === "err" ? res.err : "skeletons still loading; the verdict follows on the next check";
      return { ok: true, text: `${unsure}${limbW} reaching toward ${what} — streamed, but unverified: ${why}` };
    }
    if (res.reached) {
      return { ok: true, text: `${unsure}${limbW} reaching ${what} (endpoint gap ${Math.round(res.gap * 1000)}mm). The target stays tracked until reach {release: true} or knockdown; this is an endpoint measurement, not a stability measurement.` };
    }
    const short = Number.isFinite(res.gap) ? `${res.gap.toFixed(2)}m short` : "not arriving";
    const why = res.bound.length ? ` (limited by: ${res.bound.join(", ")})` : "";
    const advice = res.bound.includes("reach") && res.dist != null && res.arm != null
      ? ` — the target is ${res.dist.toFixed(1)}m from your shoulder and your arm is ${res.arm.toFixed(2)}m long; get closer${res.bound.length > 1 ? ` (${res.bound.filter((b: string) => b !== "reach").join(", ")} may still hold it short)` : " and it will land"}`
      : "";
    return { ok: true, text: `${unsure}${limbW} reaching toward ${what}: ${short}${why}${advice}. The arm extends that way and keeps tracking; it touches if the distance closes.` };
  }

  /** Let go with one limb, or all of them. Propagates as absence: the next
   *  presence packet simply stops carrying the descriptor. */
  releaseReach(limbRaw?: string | null): ActResult {
    if (limbRaw == null) {
      const n = this.a.reaches.size, over = this.letGo();
      return done(n ? `let go — all reaches released${over && `.${over}`}` : "you weren't reaching for anything");
    }
    const bt = this.reachBodySync(this.a.avatar)?.bodyTags ?? null;
    const advertised = bt?.ok ? advertisedReachNames(bt) : REACH_LIMBS;
    const limb = canonicalLimb(limbRaw, advertised);
    if (!limb) return refused(unknownLimb(limbRaw, "released", bt?.ok ? advertised : undefined));
    const limbW = limbWord(limb);
    const had = this.a.reaches.has(limb), over = this.letGo(limb);
    return done(had
      ? `${limbW} released${over && `.${over}`}`
      : `your ${limbW} wasn't reaching for anything`);
  }

  reachTick() {
    if (this.a.clip === "ragdoll") this.a.reaches.clear();   // a limp body lets go
    if (this.a.joined) {
      if (this.reachReadingBusy || [...this.a.reaches.values()].some((e) => this.tryOf(e).asked)) return;   // a reach call measures too
      this.reachReadingBusy = true;
      void this.refreshReachReading().catch(() => { this.reachReading = null; }).then(() => {
        for (const [limb, entry] of this.a.reaches) this.attest(limb, entry, this.solveReachEntry(limb, entry));
        this.hands.look();
      }).finally(() => { this.reachReadingBusy = false; });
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

  noteReachEvents(id: string, prev: Pose | null, pose: Pose) {
    const events = prev ? diffReach(reachOf(prev), reachOf(pose), this.a.name).filter((ev) => !this.hands.covers(id, ev)) : [];
    this.hands.look();
    const REACH_REFRACT_MS = 15_000;
    for (const ev of events) {
      const limbW = limbWord(ev.limb);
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
