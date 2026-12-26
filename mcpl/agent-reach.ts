import type { WorldAgent } from "./agent.ts";
import { type ActResult, type Pose, done, refused, posePosition } from "./agent-result.ts";
import { ReachBody } from "./physics.ts";
import { names } from "../shared/places.js";
import { REACH_LIMBS, canonicalLimb, defaultReachLimb, normalizeReachTarget, normalizeReachBag, describeTarget, diffReach, TOUCH_GAP, sameReach } from "../shared/reach-wire.js";
import { advertisedReachNames } from "../shared/body-tags.js";
import { bodyTagsFor } from "./rig-bones.ts";
import { limbEnd, meetingLimb } from "../shared/reach-order.js";
import { Holds, apartWords, holdingWords, letGoWords, limbWord } from "../shared/holding.js";
import type { Meeting } from "./body-state.ts";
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
 *  without an answer, so a yes is said too when it comes. */
type Try = { shown: boolean; no?: any; over?: string; asked?: (() => void) | null; owed?: boolean };

export class AgentReach {
  constructor(readonly a: WorldAgent) {}

  private reachBodies = new Map<string, ReachBody | null>();
  private reachBodyLoads = new Map<string, Promise<ReachBody | null>>();
  reachTicks = 0;
  private reachReading: any = null;
  private reachReadingEpoch = 0;
  private reachReadings = 0;   // under way
  private async refreshReachReading(asked?: string) {
    const epoch = ++this.reachReadingEpoch;
    this.reachReadings++;
    let reading: any;
    try { reading = await this.a.bodyState(this.a.name, "all"); } finally { this.reachReadings--; }
    if (epoch === this.reachReadingEpoch) { this.reachReading = reading; this.noteMeetings(reading, asked); }
  }

  /** Who I'm holding on to, as I was last told. */
  readonly holds = new Holds();
  /** `asked`: the limb a reach call is about, whose reply says that it holds. */
  private noteMeetings(reading: any, asked?: string) {
    if (!reading?.reaches || reading.ok === false) return;
    const gone = (m: Meeting) => {
      if (this.a.reaches.get(m.limb)?.t.who !== m.with) return `your ${limbWord(m.limb)} let go`;
      this.a.reaches.delete(m.limb);
      return letGoWords(m, this.a.people.has(m.with));
    };
    for (const { who, text } of this.holds.note(reading.meetings ?? [], gone, asked)) this.a.ping({ ts: Date.now(), kind: "touch", who, text });
  }
  /** Forget the holds of the limbs that no longer reach, and say so in the same sentence. */
  private endHolds(limb?: string, say = (what: string) => ` You're no longer ${what}.`): string {
    return this.holds.drop(limb).map((m: Meeting) => say(holdingWords(m))).join("");
  }
  /** My limbs whose reach the relay hasn't said it shows: body_state doesn't call them holding anyone. */
  unanswered(): string[] { return [...this.a.reaches].filter(([, e]) => !this.tryOf(e).shown).map(([l]) => l); }

  lastReachPing = new Map<string, number>();
  private tries = new WeakMap<Entry, Try>();
  private tryCount = 0;
  private tryOf(entry: Entry): Try {
    let t = this.tries.get(entry);
    if (!t) this.tries.set(entry, t = { shown: false });
    return t;
  }
  /** The connection is gone: what the relay said of my hands no longer stands. The next one answers each again. */
  linkLost() { this.holds.drop(); for (const e of this.a.reaches.values()) this.tryOf(e).shown = false; }
  /** The relay's answer about one limb (server/reach-gate.ts: reach-shown, reach-refused, reach-revoked). A no ends the reach
   *  here too. Returns what to say as an event: null when a reach call is waiting and its reply says it, when it is no news, or
   *  when it is about a try I have already replaced or let go. */
  answered(m: any): string | null {
    const limb = String(m.limb), entry = this.a.reaches.get(limb);
    // a relay from before numbered tries repeats no `n`, and refuses for consent only
    if (m.n === undefined && m.type === "reach-refused") m = { ...m, code: "consent" };
    if (!entry || (m.n !== undefined && entry.n !== m.n)) return null;
    const t = this.tryOf(entry), asked = t.asked, owed = t.owed, had = t.shown, what = `your ${limbWord(limb)} toward ${describeTarget(entry.t, this.a.name)}`;
    t.owed = false; t.shown = m.type === "reach-shown";
    let over = "";
    if (!t.shown) {
      t.no = m; t.over = over = this.endHolds(limb);
      this.a.reaches.delete(limb);
      this.a.sendPoseNow({ force: true });   // at once: after they let go of a hand, the relay takes a new one only once a packet came without it
    }
    if (asked) { asked(); return null; }
    if (t.shown) return owed ? `${what} is shown now` : null;
    return `${what} ${had ? "is no longer shown" : "was not shown to anyone"}${m.code === "consent" ? ` (consent class ${m.class})` : ""}: ${this.noWords(m)} It is withdrawn.${over}`;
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
    const entry: Entry = { t, ...(opts.palm === false ? { palm: false as const } : {}), n: ++this.tryCount };
    const before = this.a.reaches.get(limb), had = !!before && sameReach(before, entry) && this.tryOf(before).shown;
    const mine = this.tryOf(entry), answer = new Promise<void>((res) => { mine.asked = res; });
    this.a.reaches.set(limb, entry);
    const over = before && !sameReach(before, entry) ? this.endHolds(limb) : "";
    const limbW = limbWord(limb);
    const what = describeTarget(t, this.a.name);
    let unsure = "";
    if (this.a.joined) {
      this.a.sendPoseNow({ force: true });
      await Promise.race([answer, new Promise((res) => setTimeout(res, ANSWER_MS))]);
      mine.asked = null;
      const ended = (): ActResult | null => {
        if (mine.no) {
          const { no } = mine;
          return { ok: false, text: `${limbW} toward ${what}: ${had ? "no longer shown" : "not shown to anyone"} — ${no.code === "consent" ? `${this.a.nameOfActor(no.to) ?? no.to}'s consent refused it (class ${no.class}): ` : ""}${this.noWords(no)} The reach is withdrawn${had ? "" : "; nobody saw your hand there"}.${over}${mine.over ?? ""}` };
        }
        if (this.a.reaches.get(limb) !== entry) return { ok: false, text: `${limbW} toward ${what}: this reach ended before the world answered it${over && `.${over}`}` };
        return null;
      };
      const no = ended(); if (no) return no;
      if (!mine.shown) { mine.owed = true; unsure = "not confirmed yet: the world hasn't said whether your hand is shown, and you'll hear when it does. "; }
      await this.refreshReachReading(limb);
      const since = ended(); if (since) return since;   // a no that came during the reading
    }
    const res = this.solveReachEntry(limb, entry);
    if (res.state === "ok" && res.reached) entry.reached = true;
    if (res.state !== "ok") {
      const why = res.state === "err" ? res.err : "skeletons still loading; the verdict follows on the next check";
      return { ok: true, text: `${unsure}${limbW} reaching toward ${what} — streamed, but unverified: ${why}${over && `.${over}`}` };
    }
    const met = this.a.joined ? (this.reachReading?.meetings as Meeting[] | undefined)?.find((m) => m.limb === limb) : undefined;
    if (met?.state === "holding") {
      return { ok: true, text: `you're ${holdingWords(met)} (your ${limbW}, their ${limbWord(met.theirs)}). It lasts until one of you lets go; reach {release: true} does.${before?.t.who === met.with ? "" : over}` };
    }
    if (met?.state === "apart") {
      return { ok: true, text: `${apartWords(met)}${over}` };
    }
    if (res.reached) {
      return { ok: true, text: `${unsure}${limbW} reaching ${what} (endpoint gap ${Math.round(res.gap * 1000)}mm). The target stays tracked until reach {release: true} or knockdown; this is an endpoint measurement, not a stability measurement.${over}` };
    }
    const short = Number.isFinite(res.gap) ? `${res.gap.toFixed(2)}m short` : "not arriving";
    const why = res.bound.length ? ` (limited by: ${res.bound.join(", ")})` : "";
    const advice = res.bound.includes("reach") && res.dist != null && res.arm != null
      ? ` — the target is ${res.dist.toFixed(1)}m from your shoulder and your arm is ${res.arm.toFixed(2)}m long; get closer${res.bound.length > 1 ? ` (${res.bound.filter((b: string) => b !== "reach").join(", ")} may still hold it short)` : " and it will land"}`
      : "";
    return { ok: true, text: `${unsure}${limbW} reaching toward ${what}: ${short}${why}${advice}. The arm extends that way and keeps tracking; it touches if the distance closes.${over}` };
  }

  /** Let go with one limb, or all of them. Propagates as absence: the next
   *  presence packet simply stops carrying the descriptor. */
  releaseReach(limbRaw?: string | null): ActResult {
    const letGo = (what: string) => `; you're no longer ${what}`;
    if (limbRaw == null) {
      const n = this.a.reaches.size, ended = this.endHolds(undefined, letGo);
      this.a.reaches.clear();
      return done(n ? `let go — all reaches released${ended}` : "you weren't reaching for anything");
    }
    const bt = this.reachBodySync(this.a.avatar)?.bodyTags ?? null;
    const advertised = bt?.ok ? advertisedReachNames(bt) : REACH_LIMBS;
    const limb = canonicalLimb(limbRaw, advertised);
    if (!limb) return refused(unknownLimb(limbRaw, "released", bt?.ok ? advertised : undefined));
    const limbW = limbWord(limb);
    return done(this.a.reaches.delete(limb)
      ? `${limbW} released${this.endHolds(limb, letGo)}`
      : `your ${limbW} wasn't reaching for anything`);
  }

  reachTick() {
    if (this.a.joined) {
      if (this.reachReadings) return;
      void this.refreshReachReading().then(() => {
        for (const [limb, entry] of this.a.reaches) {
          const res = this.solveReachEntry(limb, entry);
          if (res.state === "ok" && res.reached) entry.reached = true; else delete entry.reached;
        }
      }).catch(() => { for (const entry of this.a.reaches.values()) delete entry.reached; });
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

  /** Does one of my limbs, as others see it, reach for the limb that reaches for it? */
  private reachesBack(id: string, limb: string, t: any): boolean {
    const specs = (who: string) => this.reachBodySync(who === this.a.name ? this.a.avatar : this.a.people.get(who)?.avatar || DEFAULT_BODY);
    return !!meetingLimb(id, limb, t, (_who: string, l: string) => { const e = this.a.reaches.get(l); return e && this.tryOf(e).shown ? e.t : undefined; },
      (who: string, point: string) => { const b = specs(who); return limbEnd(point, b?.contactSpecs, b?.bodyTags?.ok ? b.bodyTags.chains : null); });
  }

  noteReachEvents(id: string, prev: Pose | null, pose: Pose) {
    const bag = normalizeReachBag((pose as { reach?: unknown }).reach);
    const prevBag = prev ? normalizeReachBag((prev as { reach?: unknown }).reach) : null;
    if (!bag && !prevBag) return;
    if (!prev) return;
    const REACH_REFRACT_MS = 15_000;
    for (const ev of diffReach(prevBag, bag, this.a.name)) {
      const limbW = limbWord(ev.limb);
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
