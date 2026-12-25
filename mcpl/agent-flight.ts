import type { WorldAgent } from "./agent.ts";
import { type ActResult, done, refused, isDown, downRefusal, worldYaw, intYaw } from "./agent-result.ts";
import { setHeightField, setWaterField } from "./physics.ts";
import {
  makeConfig as flightConfig, initialState as flightState, step as flightStep,
  bodyDown as flightDown, bodyRecovered as flightRecovered, takeOff as flightTakeOff,
  foldDown as flightFold, unfold as flightUnfold,
  bestGlide, glideRange, ceilingOf,
} from "../shared/flight.js";
import { resolveFlight, worldFlightProvider } from "../shared/flight-cap.js";
import { FOLD_RELEASED, WING_NAMES, inspectBody } from "../shared/flight-body.js";

const legWaitMs = (legS: number) => Math.round((legS * 1.5 + 8) * 1000);
/** A glide arrives, in the air or touching down, within this many metres of its target, or at its closest approach
 *  once that came inside 12 m (glideTo). */
export const GLIDE_ARRIVE_M = 2.0;
const FLIGHT_ENDS = {
  landed: "came down", walk: "ended by a walk", knockdown: "knocked down", drag: "taken hold of and dragged", seat: "ended by taking a seat",
  closed: "interrupted: the body was closed", link: "interrupted: the link to the world dropped", respawn: "interrupted: you fell out of the world",
  asked: "ended: you asked to respawn", unstuck: "ended: you asked to be unstuck",
} as const;
export type FlightEnd = keyof typeof FLIGHT_ENDS;
const endCode = (why: FlightEnd) => `ended:${why}`;
const isFlightEnd = (got: string) => got.startsWith("ended:") && got.slice(6) in FLIGHT_ENDS;
const flightWords = (got: string) => isFlightEnd(got) ? FLIGHT_ENDS[got.slice(6) as FlightEnd] : got;
const turnTo = (a: number, b: number) => { let d = b - a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };
const FLARE_HEIGHT = 2;
const BONES_NOT_KNOWN = "this body's bones aren't known (its model hasn't loaded, or couldn't be read), so whether it has wings can't be checked";
const flightFixInOurTools = (reason: string) => String(reason)
  .replace(/unfold them first/, 'open them first (anim {stop: "wings-folded"})')
  .replace(/land first/, 'land first (act {verb: "land", args: {to: [x, z]}})');

export class AgentFlight {
  constructor(readonly a: WorldAgent) {}

  private flightWaiters: Array<{ done: (r: string) => void; test: (s: any) => string | null }> = [];
  private courseSeq = 0;

  /** Install one server-folded effective-rights answer. If flight was
   * withdrawn while aloft, ownership passes to the visible falling-leaf
   * reflex rather than silently continuing or teleporting to ground. */
  acceptEffectiveRights(rights: any, actor = "world") {
    const hadFly = this.a.myRights?.fly === true;
    this.a.myRights = { ...(rights ?? {}) };
    if (hadFly && this.a.myRights.fly !== true && this.a.flight &&
        this.a.flight.phase !== "GROUND" && this.a.flight.phase !== "LANDED" &&
        this.a.flight.phase !== "RAGDOLL" && this.a.flight.phase !== "LEAF") {
      this.flightDownNow("capability-revoked");
      this.a.inbox.push({ ts: Date.now(), kind: "act", who: actor,
        text: "withdrew your flight while you were aloft, so you're coming down under the falling-leaf reflex; you can fly again once the world's owner grants it" });
    }
  }

  private flightAllowed(): { ok: boolean; why: string } {
    const prov = this.a.flightCap ?? worldFlightProvider({ rights: () => this.a.myRights, label: "world-grant" });
    const r = resolveFlight(prov, { identity: this.a.name });
    return { ok: r.enabled === true, why: r.enabled ? "" : (r.reason ?? "denied") };
  }

  private flightBegin(feetY = this.a.pos.y) {
    this.a.flightCfg ??= flightConfig();
    this.a.stop();
    this.a.flight = flightState({
      phase: "GROUND",
      pos: { x: this.a.pos.x, y: this.a.groundAt(this.a.pos.x, this.a.pos.z, feetY), z: this.a.pos.z },
      yaw: intYaw(this.a.yaw),
    }, this.a.flightCfg);
    this.a.returnBody();
  }

  flightTick(dt: number) {
    const { input, lift } = this.coursePilot(this.a.flight, dt);
    this.a.flight = flightStep(this.a.flightCfg, this.a.flight, dt, {
      input, lift: () => lift,
      groundY: (x: number, z: number) => this.a.heightAt(x, z),
      box: this.a.worldBox(),
    });
    const f = this.a.flight, c = f.course;
    const landed = f.phase === "LANDED" || f.phase === "GROUND";
    if (c?.kind === "climb" && !c.reached && Math.abs(c.alt - f.pos.y) < 0.4) {
      if (!landed) f.pos.y = c.alt;
      c.reached = true;
    }
    this.a.pos.x = f.pos.x; this.a.pos.y = f.pos.y; this.a.pos.z = f.pos.z;
    this.a.vel = [f.vel.x, f.vel.y, f.vel.z];
    this.a.yaw = worldYaw(f.yaw);
    this.a.speed = Math.hypot(f.vel.x, f.vel.z);
    this.a.clip = f.wings === "LIMP" ? "ragdoll" : landed ? "idle" : lift !== 0 ? "fly" : "soar";
    for (const e of f.events) this.flightEvent(e);
    this.flightSettle();
    if (landed) this.a.endFlight("landed");
  }

  private coursePilot(f: any, dt: number) {
    const input = { bank: 0, pitch: 0, yawRate: 0, flap: false, spoil: false };
    const c = f.course;
    if (!c || f.phase !== "PILOT" || !(dt > 0)) return { input, lift: 0 };
    if (c.kind === "glide") {
      input.yawRate = turnTo(f.yaw, Math.atan2(c.z - f.pos.z, c.x - f.pos.x)) / dt;
    } else if (c.kind === "hold" || c.kind === "land") {
      const dx = f.pos.x - c.x, dz = f.pos.z - c.z, R = 8;
      const lead = Math.max(-1.2, Math.min(1.2, (Math.hypot(dx, dz) - R) / R * 1.4));
      input.yawRate = Math.max(-1.5, Math.min(1.5, turnTo(f.yaw, Math.atan2(dz, dx) + Math.PI / 2 - lead) / dt));
    }
    if (c.kind === "land") {
      if (f.pos.y - this.a.heightAt(f.pos.x, f.pos.z) < FLARE_HEIGHT) input.pitch = 0.2; else input.spoil = true;
    }
    let lift = 0;
    if (c.kind === "climb" && !c.reached) {
      c.t += dt;
      lift = Math.sign(c.alt - f.pos.y) * c.rate * (1 - Math.exp(-c.t / 1.6));
    }
    return { input, lift };
  }

  private flightEvent(_e: any) {
  }

  private flightSettle() {
    const still: typeof this.flightWaiters = [];
    for (const w of this.flightWaiters) {
      const r = w.test(this.a.flight);
      if (r == null) still.push(w); else w.done(r);
    }
    this.flightWaiters = still;
  }

  private flightAwait(test: (s: any) => string | null, timeoutMs = 120_000): Promise<string> {
    const now = test(this.a.flight);
    if (now != null) return Promise.resolve(now);
    return new Promise((res) => {
      const timer = setTimeout(() => {
        const i = this.flightWaiters.indexOf(w);
        if (i >= 0) { this.flightWaiters.splice(i, 1); res("timed out aloft"); }
      }, timeoutMs);
      const w = { done: (r: string) => { clearTimeout(timer); res(r); }, test };
      this.flightWaiters.push(w);
    });
  }

  private setCourse(c: Record<string, unknown>): number {
    const id = ++this.courseSeq;
    this.a.flight.course = { ...c, id };
    this.flightSettle();
    return id;
  }

  private courseAwait(id: number, test: (s: any) => string | null, timeoutMs?: number): Promise<string> {
    return this.flightAwait((s) => !isDown(s.phase) && s.course?.id !== id ? "taken over" : test(s), timeoutMs);
  }

  /** The one way out of flight (#298, #300): every wait on it is answered with `why`; a landing stands the feet. */
  endFlight(why: FlightEnd) {
    const waits = this.flightWaiters, f = this.a.flight?.vel, v = why === "link" || why === "closed" ? [0, 0, 0] : f ? [f.x, f.y, f.z] : this.a.vel;
    if (this.a.flight && isDown(this.a.flight.phase)) ++this.a.bodyEpoch;
    if (this.a.clip === "ragdoll" && !this.a.simTicker && this.a.heldPose == null) this.a.cannedY = this.a.pos.y;
    this.a.flight = null; this.flightWaiters = [];
    for (const w of waits) w.done(endCode(why));
    this.a.speed = 0;
    if (this.a.clip === "fly" || this.a.clip === "soar") this.a.clip = "idle";
    if (why !== "landed") {
      this.a.returnBody({ v });
      return;
    }
    this.a.pos.y = this.a.groundAt(this.a.pos.x, this.a.pos.z, this.a.feetY(this.a.isSlumped()));
    this.a.clip = "idle";
    this.a.returnBody({ resting: true, v });
  }

  private flightDownNow(eventId: string) {
    this.a.flight = { ...flightDown(this.a.flight, { eventId }), course: null };
    this.flightSettle();
  }

  /** take_off (spec §1). Refuses folded wings, a limp body, or no capability. A fold the body's read released is said
   *  in the answer, whatever it is. */
  async takeOff(): Promise<ActResult> {
    // a body with a link, up or redialling (a bench has none, and flies)
    const live = this.a.joined || this.a.ws != null, ws = this.a.ws;
    // only a fold waits on the body's bones (it may not fit), and only once per body: after a failed read (a stalled
    // library) the read runs alongside, as it does with no fold. Bounded (WORLD_READ_MS) and cached once read.
    if (this.a.wingsFolded && this.a.bodyBonesFailedFor !== this.a.avatar) await this.a.loadBodyBones(); else void this.a.loadBodyBones();
    // the body closed, its link is down, or it redialled during the read: a flight installed on a link that dropped
    // would have nothing ticking it (#300), and the one the old link had was ended with it
    if (this.a.closed) return this.withRelease(refused("cannot take off — disconnected from the world"));
    if (live && !this.a.joined) return this.withRelease(refused("cannot take off — reconnecting to the world; try again once connected"));
    if (live && this.a.ws !== ws) return this.withRelease(refused("cannot take off — reconnected while preparing flight; try again"));
    const out = this.withRelease(this.takeOffNow());
    if (this.a.pendingVacate) await this.a.pendingVacate;
    return out;
  }

  /** An answer that also says a fold release a bone read made and no answer has said yet (fitFold), whatever it is. */
  withRelease(r: ActResult): ActResult {
    const released = this.a.foldReleaseUnsaid; this.a.foldReleaseUnsaid = false;
    return released ? { ...r, text: `${r.text}${/[.!?]$/.test(r.text) ? " " : ". "}${FOLD_RELEASED}` } : r;
  }

  private takeOffNow(): ActResult {
    const cap = this.flightAllowed();
    if (!cap.ok) return refused(`you cannot fly here — ${cap.why}`);
    if (this.a.wingsFolded) return refused(this.a.bodyBoneNames
      ? `still standing — your wings are folded; open them first (anim {stop: "wings-folded"})`
      : `Cannot take off while the wing fold is on. To unfold, use anim {stop: "wings-folded"}. This avatar's wing bones could not be read.`);
    if (this.a.flight?.phase === "LEAF") return refused(downRefusal(this.a.flight));
    if (this.a.airborne() && !isDown(this.a.flight.phase)) return refused(`already airborne (${this.a.flight.phase.toLowerCase()})`);
    if (this.a.draggedBy) return refused("cannot take off — someone is dragging you");
    if (this.a.pins.size > 0) return refused("cannot take off — you are pinned in place");
    if (this.a.feetSettling) return refused("cannot take off — the world is still loading under your feet; try again in a moment");
    if (this.a.myOccupancy && !this.a.mayVacate("menu")) {
      return refused("cannot take off — this seat holds you; detach {escape: true} to leave it");
    }
    if (!this.a.myOccupancy && this.a.support() === "none") {
      return refused('already airborne (falling) — move {mode: "fly"} once you are on the ground');
    }
    const cfg = this.a.flightCfg ?? flightConfig();
    const seatLand = this.a.myOccupancy ? this.a.occupancyLanding(this.a.myOccupancy) : null;
    const x = seatLand ? seatLand.x : this.a.pos.x, z = seatLand ? seatLand.z : this.a.pos.z;
    const feetY = seatLand ? seatLand.y : this.a.feetY(this.a.isSlumped());
    const yaw = seatLand ? seatLand.yaw : this.a.yaw;
    const groundY = this.a.groundAt(x, z, feetY);
    const baseFlight = this.a.flight && this.a.flight.phase === "GROUND"
      ? this.a.flight
      : flightState({ phase: "GROUND", pos: { x, y: groundY, z }, yaw: intYaw(yaw) }, cfg);
    const nextFlight = flightTakeOff(cfg, baseFlight, { groundY, vel: { x: this.a.vel[0], y: this.a.vel[1], z: this.a.vel[2] } });
    const ev = nextFlight.events.find((e: any) => e.kind === "takeoff.refused");
    if (ev) return refused(`still standing — ${flightFixInOurTools(ev.reason)}`);
    if (this.a.myOccupancy) this.a.setOccupant(null);
    this.a.endFloat();
    ++this.a.bodyEpoch; this.a.body?.stop(); this.a.stopSim(false);
    this.a.stop();
    this.a.flightCfg = cfg;
    this.a.flight = nextFlight;
    this.a.heldPose = null; this.a.heldPoseAuthored = false; this.a.hipsAboveRoot = null; this.a.slumpDrop = null;
    this.a.returnBody();
    return done(`took off — ${this.a.flight.pos.y.toFixed(1)}m, stamina ${this.a.flight.stamina.toFixed(0)}/100`);
  }

  /** fold_down / unfold (spec §1): the vigil posture and the act that ends it.
   *  A GROUND posture: it needs no flight state and doesn't make one. */
  async foldWings(fold: boolean): Promise<ActResult> {
    await this.a.loadBodyBones();
    return this.withRelease(this.foldNow(fold));
  }

  private foldNow(fold: boolean): ActResult {
    const bones = this.a.bodyBoneNames;
    if (bones == null && fold) {
      if (this.a.flight ? this.a.flight.wings === "FOLDED" : this.a.wingsFolded) {
        const changed = !this.a.wingsFolded;
        this.a.wingsFolded = true;
        // on the ground it is only the posture that is known to be folded: this body's wings weren't read
        return done(changed ? `wings are already folded; the posture now shows them folded`
          : this.a.flight ? `wings are already folded` : `The wing fold is already on (avatar wing bones could not be read).`);
      }
      return refused(`wings unchanged — ${BONES_NOT_KNOWN}; calling again reads the model again`);
    }
    const body = inspectBody(bones ?? []);
    if (fold && !body.canAnimateWings) return refused(`this body has no animatable wings to fold. ${WING_NAMES}`);
    if (!fold && bones != null && !body.canAnimateWings && !this.a.wingsFolded) {
      if (this.a.foldReleaseUnsaid) { this.a.foldReleaseUnsaid = false; return done(FOLD_RELEASED); }
      return done(`this body has no folded-wing posture to release`);
    }

    if (this.a.flight) {
      this.a.flightCfg ??= flightConfig();
      const before = this.a.flight.wings;
      this.a.flight = fold ? flightFold(this.a.flightCfg, this.a.flight)
                         : flightUnfold(this.a.flightCfg, this.a.flight);
      const ref = this.a.flight.events.find((e: any) => /refused$/.test(e.kind));
      if (ref) {
        const text = `wings stay as they are — ${flightFixInOurTools(ref.reason)}`;
        if (before !== (fold ? "FOLDED" : "OPEN")) return refused(text);
        const changed = this.a.wingsFolded !== fold;
        this.a.wingsFolded = fold;
        return done(changed ? `${text}; ${fold ? "the posture now shows them folded" : "the folded-wing posture is released"}` : text);
      }
    } else if (this.a.wingsFolded === fold) {
      return done(fold ? `wings are already folded`
        : bones == null ? `nothing is folded — ${BONES_NOT_KNOWN}` : `wings are already open`);
    }
    this.a.wingsFolded = fold;
    if (fold) return done("wings folded — the vigil posture; a fly-mode move refuses until you open them (anim {stop: \"wings-folded\"})");
    if (bones == null) return done(`folded-wing posture released — ${BONES_NOT_KNOWN}`);
    if (!body.canAnimateWings) return done(FOLD_RELEASED);
    const cap = this.flightAllowed();
    return done(cap.ok ? "wings open — the sky is available again"
                       : "wings open — propulsion is still not granted here");
  }

  /** glide_to (spec §1). Free, and lands SHORT honestly if the polar runs out. `took`, when given, is told the course
   *  this glide set and how its wait ended, for land_at to tell whether a later call has taken the flight over. */
  async glideTo(x: number, z: number, took?: { course?: number; got?: string }): Promise<ActResult> {
    const cap = this.flightAllowed();
    if (!cap.ok) return refused(`you cannot fly here — ${cap.why}`);
    if (!this.a.flight || this.a.flight.phase === "GROUND" || this.a.flight.phase === "LANDED") {
      return refused("you are on the ground — move {mode: \"fly\"} first");
    }
    if (isDown(this.a.flight.phase)) return refused(downRefusal(this.a.flight));
    const f = this.a.flight;
    const up = f.pos.y - this.a.heightAt(f.pos.x, f.pos.z), reach = glideRange(this.a.flightCfg, up);   // height over the ground, not y
    const need = Math.hypot(x - f.pos.x, z - f.pos.z);
    f.phase = "PILOT"; f.mode = "live";
    f.airspeed = bestGlide(this.a.flightCfg).speed;
    const id = this.setCourse({ kind: "glide", x, z });
    if (took) took.course = id;
    let closest = Infinity;
    let arrived = await this.courseAwait(id, (s) => {
      if (s.phase === "LEAF") return "cut mid-glide — you are falling";
      if (isDown(s.phase)) return "cut mid-glide — you are on the ground";
      const d = Math.hypot(x - s.pos.x, z - s.pos.z);
      if (s.phase === "LANDED" || s.phase === "GROUND") return d < GLIDE_ARRIVE_M ? "touched down" : "landed";
      if (d < GLIDE_ARRIVE_M) return "arrived";
      if (d > closest + 0.5 && closest < 12) return "arrived";
      if (d < closest) closest = d;
      return null;
    });
    if (took) took.got = arrived;
    if (arrived === "arrived" && this.a.flight?.course?.id === id) this.a.flight.course = { kind: "hold", x, z, id };
    else if (arrived === "arrived" && this.a.flight) arrived = "taken over";
    const p = this.a.flight?.pos ?? this.a.pos;
    const here = `(${p.x.toFixed(1)}, ${p.z.toFixed(1)})`;
    if (arrived === "arrived") return done(`arrived at ${here}, ${p.y.toFixed(1)}m up — holding over it`);
    if (arrived === "touched down") return done(`touched down at ${here}, at the target`);
    if (arrived === "landed") {
      const short = Math.hypot(x - p.x, z - p.z);
      return refused(`landed short at ${here} — ${short.toFixed(1)}m short. `
        + `From ${up.toFixed(1)}m over the ground best glide reaches ${reach.toFixed(0)}m; you needed ${need.toFixed(0)}m.`);
    }
    if (arrived === "taken over") return refused(`taken over at ${here} by a later call`);
    if (arrived === "timed out aloft" && this.a.flight?.course?.id === id) {
      this.a.flight.course = null;
      return refused(`timed out aloft at ${here}; the glide stops steering there and you fly on`);
    }
    return refused(`${flightWords(arrived)} at ${here}`);
  }

  /** climb_to (spec §1). cfg.stamina.climbPerMetre stamina a metre; a climb the pool can't afford flies the part it
   *  can and ends there, refused as winded. */
  async climbTo(alt: number): Promise<ActResult> {
    const cap = this.flightAllowed();
    if (!cap.ok) return refused(`you cannot fly here — ${cap.why}`);
    if (!this.a.flight || this.a.flight.phase === "GROUND" || this.a.flight.phase === "LANDED") {
      return refused("you are on the ground — move {mode: \"fly\"} first");
    }
    if (isDown(this.a.flight.phase)) return refused(downRefusal(this.a.flight));
    const f = this.a.flight, cfg = this.a.flightCfg;
    const from = f.pos.y;
    const ceiling = ceilingOf(this.a.worldBox()), want = Math.min(alt, ceiling);
    const gain = Math.max(0, want - from);
    const cost = gain * cfg.stamina.climbPerMetre;
    const winded = cost > f.stamina;
    const afford = f.stamina / cfg.stamina.climbPerMetre;
    const reach = winded ? from + afford : want;
    const spend = winded ? f.stamina : cost;
    f.phase = "PILOT"; f.mode = "live";
    f.stamina = Math.max(0, f.stamina - spend);
    const climbRate = 2.0;
    const id = this.setCourse({ kind: "climb", alt: reach, rate: climbRate, t: 0 });
    const got = await this.courseAwait(id, (st) => {
      if (isDown(st.phase)) return "cut";
      if (st.phase === "LANDED" || st.phase === "GROUND") return Math.abs(st.pos.y - alt) < 0.4 ? "touched down" : "landed";
      if (st.course.reached) return "there";
      return null;
    }, legWaitMs(Math.max((reach - from) / (climbRate - cfg.polar.sinkAtMinSink), ((Number.isFinite(ceiling) ? ceiling : Math.max(from, reach)) - reach) / climbRate)));
    const y = this.a.flight?.pos.y ?? this.a.pos.y;
    if (got === "taken over" || (got !== "cut" && this.a.flight && this.a.flight.course?.id !== id)) {
      return refused(`taken over at ${y.toFixed(1)}m by a later call`);
    }
    if (got === "cut") return refused(`cut mid-climb at ${y.toFixed(1)}m`);
    if (isFlightEnd(got)) return refused(`${flightWords(got)} — the climb stopped at ${y.toFixed(1)}m`);
    if (got === "touched down") {
      return done(`came down on the ground at ${y.toFixed(1)}m, the height you asked for — move {mode: "fly"} to fly again`);
    }
    if (got === "landed") {
      return refused(`came down on the ground at ${y.toFixed(1)}m, ${y > alt ? "above" : "below"} the ${alt.toFixed(1)}m you asked for`);
    }
    if (got !== "there") {
      if (this.a.flight) this.a.flight.course = null;
      return refused(`${got} at ${y.toFixed(1)}m, short of the climb; the climbing stops there and you fly on`);
    }
    const target = this.a.flight?.pos.y ?? reach;
    if (winded) {
      return refused(`winded at ${target.toFixed(1)}m — the pool only bought ${afford.toFixed(1)}m `
        + `of the ${gain.toFixed(1)} you asked for, and it was flown, not granted`);
    }
    const left = `${spend.toFixed(0)} stamina spent, ${(this.a.flight?.stamina ?? 0).toFixed(0)} left`;
    if (alt > want) return refused(`at ${target.toFixed(1)}m, the ceiling here, short of the ${alt.toFixed(1)}m you asked for — ${left}`);
    return done(`at ${target.toFixed(1)}m — ${left}`);
  }

  /** land_at (x,z). Descend, arrive, and hand the body back to walking. */
  async landAt(x: number, z: number): Promise<ActResult> {
    const cap = this.flightAllowed();
    if (!cap.ok) return refused(`you cannot fly here — ${cap.why}`);
    if (!this.a.flight || this.a.flight.phase === "GROUND" || this.a.flight.phase === "LANDED") {
      return refused("already on the ground");
    }
    const took: { course?: number; got?: string } = {};
    const glide = await this.a.glideTo(x, z, took);
    if (took.course === undefined) return refused(glide.text);
    const f = this.a.flight;
    if (f && isDown(f.phase)) return refused(glide.text);
    if (!f && took.got !== "touched down" && took.got !== "landed") return refused(glide.text);
    if (f && f.course?.id !== took.course && !(took.got === "timed out aloft" && f.course == null)) return refused(`${glide.text} — a later call took over the flight during the glide`);
    let flare = "down";
    if (f && f.phase !== "LANDED" && f.phase !== "GROUND") {
      const id = this.setCourse({ kind: "land", x, z });
      const top = ceilingOf(this.a.worldBox()), fall = Math.max(0, (Number.isFinite(top) ? top : f.pos.y) - this.a.heightAt(f.pos.x, f.pos.z));
      const sink = this.a.flightCfg.polar.sinkAtMinSink + (this.a.flightCfg.pilot?.spoilSink ?? 2.5);
      flare = await this.courseAwait(id, (s) => isDown(s.phase) ? "cut"
        : (s.phase === "LANDED" || s.phase === "GROUND") ? "down" : null,
        Math.max(60_000, legWaitMs(fall / sink)));
      if (flare === "cut") {
        const fell = `(${(this.a.flight?.pos.x ?? this.a.pos.x).toFixed(1)}, ${(this.a.flight?.pos.z ?? this.a.pos.z).toFixed(1)})`;
        return refused(`${glide.text} — cut during the flare, down at ${fell}`);
      }
      if (flare === "taken over" || (this.a.flight && this.a.flight.course?.id !== id)) {
        return refused(`${glide.text} — a later call took over the flight during the flare`);
      }
      if (isFlightEnd(flare)) return refused(`${glide.text} — ${flightWords(flare)} during the flare`);
    }
    if (this.a.flight) this.a.endFlight("landed");
    const at = `(${this.a.pos.x.toFixed(1)}, ${this.a.pos.z.toFixed(1)})`;
    if (flare !== "down") return refused(`${glide.text} — the flare ${flare}, so the body was set down at ${at}`);
    const off = Math.hypot(x - this.a.pos.x, z - this.a.pos.z);
    const where = `${glide.text} — landed at ${at}, ${off.toFixed(1)}m from (${x.toFixed(1)}, ${z.toFixed(1)})`;
    return glide.ok ? done(where) : refused(where);
  }

  /** The trusted-event seam: the body cannot cry wolf, so these are
   *  NOT verbs the pilot may call. Reachable only from a rehearsal control or,
   *  later, the Connectome adapter. */
  flightBodyDown(eventId: string): ActResult {
    if (!this.a.flight) return refused("not airborne — move {mode: \"fly\"} first");
    this.flightDownNow(eventId);
    if (this.a.flight.phase === "LEAF") void this.flightRagdoll();
    return done(`down — ${this.a.flight.phase}`);
  }

  private async flightRagdoll() {
    const epoch = ++this.a.bodyEpoch;
    const body = await this.a.ensureBody(epoch);
    if (this.a.bodyEpoch !== epoch || !body) return;
    await setHeightField((x, z) => this.a.heightAt(x, z)); await setWaterField(this.a.waterFieldNow());
    if (this.a.bodyEpoch !== epoch) return;
    await this.a.ground.supportReady();
    if (this.a.bodyEpoch !== epoch) return;
    const f = this.a.flight;
    body.begin({
      x: this.a.pos.x, z: this.a.pos.z, yaw: this.a.yaw,
      rootY: this.a.pos.y,
      pose: null,
      lean: null, v: f ? [f.vel.x, f.vel.y, f.vel.z] : null,
      pins: [],
    });
    this.a.clip = "ragdoll";
    this.a.leafT = 0;
    this.a.startSim();
  }
  flightBodyRecovered(eventId: string, recoveryGeneration?: string): ActResult {
    if (!this.a.flight) return refused("not airborne — move {mode: \"fly\"} first");
    if (this.a.flight.phase === "RECOVER" || (this.a.flight.phase === "LEAF" && this.a.flight.recoverAt != null)) return done("already recovering");
    if (this.a.flight.phase !== "LEAF" && this.a.flight.phase !== "RAGDOLL") {
      return refused(`nothing to recover from — the body isn't down (${this.a.flight.phase.toLowerCase()})`);
    }
    this.a.flight = flightRecovered(this.a.flight, { eventId, recoveryGeneration });
    return done(`recovering`);
  }

  flightStatus(): string {
    const at = `(${this.a.pos.x.toFixed(1)}, ${this.a.pos.z.toFixed(1)})`;
    if (!this.a.flight) return this.a.aloft() ? `falling at ${at}, ${this.a.pos.y.toFixed(1)}m` : `on the ground at ${at}`;
    const f = this.a.flight, cfg = this.a.flightCfg;
    const bg = bestGlide(cfg);
    // heading: a compass bearing (0 north, -z; 90 east, +x), from the integrator's yaw (forward = (cos, sin) in x, z)
    return [
      `${f.phase.toLowerCase()} at ${f.pos.y.toFixed(1)}m, heading ${Math.round(((f.yaw + Math.PI / 2) * 180 / Math.PI % 360 + 360) % 360) % 360}deg, ${f.airspeed.toFixed(1)} m/s`,
      `stamina ${f.stamina.toFixed(0)}/100 (refills on the ground: ${cfg.stamina.refillGroundPerSec}/s; perches are not implemented)`,
      `from here best glide reaches ${glideRange(cfg, f.pos.y - this.a.heightAt(f.pos.x, f.pos.z)).toFixed(0)}m at ${bg.speed.toFixed(1)} m/s`,
      // a body known to have no wings isn't told their state, nor one whose bones aren't read (as take_off's refusal)
      `${this.a.bodyBoneNames && inspectBody(this.a.bodyBoneNames).canAnimateWings ? `wings ${f.wings} - ` : ""}mode ${f.mode}`,
    ].join("\n");
  }
}
