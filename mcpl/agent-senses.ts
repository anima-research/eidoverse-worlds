import type { WorldAgent, Person } from "./agent.ts";
import { bodyOf } from "../shared/components.js";
import { describeBody, resolveSeat, lookYaw } from "../shared/socket-body.js";
import { grabOf, describeGrab } from "../shared/grab.js";
import { type Entity, type Pose, bodyStructure, noOwnCollider, offSwitches, solidOffRecord, isSocketRec, posePosition, PLACE_SIGHT_M } from "./agent-result.ts";
import { briefingLines } from "../shared/briefing.js";
import { compass } from "../shared/water-kind.js";
import { groundChange, groundLine } from "./ground-words.ts";
import { SHORT_STINT_MS, APPROACH_REFRACT_MS, APPROACH_RADIUS, REARM_RADIUS, APPROACH_DWELL_MS, APPROACH_STILL_MPS, APPROACH_MAX_WAIT_MS, ACTIVITY_PULSE_MS, ACTIVITY_REFRESH_MS, MOVER_MIN_M } from "./denoise.ts";
import { waterStance } from "../shared/mover.js";
import { foldedIn } from "../shared/wing-presence.js";
import { presenceLabel, CUE_MS, MIC_HANG_MS } from "../shared/presence-wire.js";
import { plainPose } from "../shared/hidden.js";
import { onceAnimOf } from "../shared/once-anim.js";
import { readPosture, readSupport } from "../shared/body-state.js";
import { describeSky, effectiveSky, effectiveClock, dayPhase, hoursAt } from "../shared/forecast.js";
import { describeParticles, emitterTransition, transitionLine } from "../shared/particles.js";
import { saysOf } from "../shared/says.js";
import { readOut, openAction } from "../shared/a11y.js";
import { quoted, nameWords, WORDS_MAX } from "../shared/text.js";
import { nameShown } from "../shared/protocol/names.js";
import { saidLine } from "./ping-wire.ts";
import { lightOf } from "../shared/components.js";
import { describeCaptions } from "../shared/captions.js";
import { judgeAddressee, type BodyPose, type RecentOwnSay } from "./addressee.ts";
import { describeStructure, describeHere, localizePoint } from "../shared/structure.js";
import { INSTANCES, describeInstances } from "../shared/instances.js";
import { type Effective } from "./effective.ts";
import { recordComponents } from "../shared/protocol/view.js";
import { perceivedComp } from "../shared/protocol/perceive.js";
import { modelWord, modelName } from "../shared/eido.js";
import { R2D } from "../shared/euler.js";
import { relativeBearing, facingRelation } from "../shared/facing.js";
import { footprint } from "../shared/shove.js";
import { declaredLabel } from "../shared/declares.js";
import { describe } from "../shared/describe.js";

/** Distance (m) within which look() lists things individually when a world has > LOOK_DETAIL_CAP things,
 *  and the patch size used to summarize farther things by place. */
export const LOOK_HORIZON_M = 64;
/** Small/medium worlds at or below this entity count always list every thing individually. */
export const LOOK_DETAIL_CAP = 150;
/** Maximum far landmarks kept individually by apparent size (diag / dist >= 0.08). */
export const LOOK_LANDMARK_CAP = 12;
/** Maximum 64 m patch summary lines printed beyond the horizon. */
export const LOOK_PATCH_CAP = 24;
const LANDMARK_ANGULAR = 0.08;

const EMITTER_COALESCE_MS = Number(process.env.EW_EMITTER_COALESCE_SEC ?? 4) * 1000;
/** What a person's voice state means for YOU, in words. Read from the live pose (shared/presence-wire.js voiceWire,
 *  docs/reference/POSE-WIRE.md). The headphones gate spoken voice only (mics and synthesized speech, an agent's included); chat
 *  text always arrives. Absent = the client didn't say: no claim is made. */
export function voiceNote(pose: unknown): string {
  const v = (pose ?? {}) as { mic?: unknown; hear?: unknown; xr?: unknown; via?: unknown };
  const parts: string[] = [];
  if (v.hear === false) parts.push("headphones off: they won't hear anything spoken aloud, yours included, but they still see chat text");
  else if (v.hear === true) parts.push("headphones on: they hear spoken voices");
  if (v.mic === true) parts.push("mic on: they may be talking aloud");
  else if (v.mic === false) parts.push("mic off");
  if (v.xr || v.via === "vr") parts.push("in VR"); else if (v.via === "phone") parts.push("on a phone");
  return parts.length ? `; ${parts.join("; ")}` : "";
}

/** …as look says it: its first five words, spaced. */
export const modelWords = (model: string | null) => (model ? modelName(modelWord(model).split("_").slice(0, 5).join(" ")) : "(empty)");

/** How many lines the inbox keeps, newest last (trimInbox, each tick): history and look read only the newest. */
export const INBOX_MAX = 2000;

/** A voiced line's words follow its voice by a second or a few; one that comes later than this is judged as it comes. */
const VOICED_LINE_MS = 10_000;
const FACED_KEEP_MS = 1000;
/** A mic that has sent this long with no words is taken for one left open, not for somebody talking. */
const WORDLESS_MIC_MS = 30_000;
/** My voice starts when nobody has made a sound for this long: a breath between sentences takes the mic cue down too. */
export const QUIET_MS = 1000;
/** Somebody's cues. on: their mic is sending. cueAt: the last mic cue. since: sending without words since then. dotsAt: the
 *  last typing cue. faced: where they've faced lately while the mic was on; stop: where when they stopped. */
type Voice = { on: boolean; cueAt?: number; since?: number; dotsAt?: number; faced: { at: number; body: BodyPose | null }[]; stop?: { at: number; body: BodyPose | null } };

export class AgentSenses {
  constructor(readonly a: WorldAgent) {}

  private inboxCursor = 0;
  private inboxSeen = -Infinity;
  private arrivalSaid: unknown = null;   // the join briefing whose consent line look() has said (once per join)
  emitterNarration = new Map<string, { announced: unknown; latest: unknown; actor: string; timer: ReturnType<typeof setTimeout> }>();
  private lastNear = new Map<string, number>();
  private nearArmed = new Map<string, boolean>();
  private approachPending = new Map<string, { since: number; stillSince: number; at: [number, number]; atTs: number }>();
  private approachOpen = new Map<string, [number, number]>();
  private nonLocoSince = new Map<string, number>();
  act30 = { says: new Map<string, number>(), moved: new Map<string, number>(), acts: 0, arrivals: 0, departures: 0, builds: 0 };
  private lastPulse = { sig: "", roster: "", at: 0 };
  private activityPulseMs = ACTIVITY_PULSE_MS;
  activityTimer: ReturnType<typeof setInterval> | null =
    setInterval(() => this.activityPulse(), ACTIVITY_PULSE_MS);

  /** Tune the ambient-activity sense. pulseSec clamps to [10, 3600] — 0 turns
   *  the sense off entirely; radiusM clamps to [1, 200]. Returns what was
   *  actually applied. */
  setActivity(opts: { pulseSec?: number; radiusM?: number }): { pulseSec: number; radiusM: number } {
    if (opts.radiusM != null && Number.isFinite(opts.radiusM))
      this.a.activityRadiusM = Math.min(200, Math.max(1, opts.radiusM));
    if (opts.pulseSec != null && Number.isFinite(opts.pulseSec)) {
      const sec = opts.pulseSec <= 0 ? 0 : Math.min(3600, Math.max(10, opts.pulseSec));
      this.activityPulseMs = sec * 1000;
      if (this.activityTimer) { clearInterval(this.activityTimer); this.activityTimer = null; }
      if (sec > 0) this.activityTimer = setInterval(() => this.activityPulse(), this.activityPulseMs);
    }
    return { pulseSec: this.activityPulseMs / 1000, radiusM: this.a.activityRadiusM };
  }
  /** The effective live ambient-activity dial (what the running door is actually using). */
  getActivity(): { pulseSec: number; radiusM: number } {
    return { pulseSec: this.activityPulseMs / 1000, radiusM: this.a.activityRadiusM };
  }
  skyState: any = null;
  private skyCursor: any = null;
  private lastSkyKey: string | null = null;
  private lastDayPhase: string | null = null;
  lastSkyCheck = 0;

  private activityPulse() {
    const a = this.act30;
    const msgs = [...a.says.values()].reduce((s, n) => s + n, 0);
    const movers = [...a.moved.entries()].filter(([, d]) => d >= MOVER_MIN_M).map(([id]) => nameShown(id)).sort();
    this.act30 = { says: new Map(), moved: new Map(), acts: 0, arrivals: 0, departures: 0, builds: 0 };
    const discrete = msgs || a.arrivals || a.departures || a.builds;
    if (!(discrete || movers.length || a.acts)) return;
    const nearby = [...this.a.people.values()]
      .filter((p) => p.id !== this.a.name && p.pose && !this.a.hidden.isHidden(p.id) &&
        Math.hypot(p.pose.p[0] - this.a.pos.x, p.pose.p[2] - this.a.pos.z) <= this.a.activityRadiusM)
      .map((p) => nameShown(p.id)).sort();
    const now = Date.now();
    const sig = `${nearby.join(",")}|${movers.join(",")}|${a.acts > 0}`;
    if (!discrete && sig === this.lastPulse.sig && now - this.lastPulse.at < ACTIVITY_REFRESH_MS) return;
    const n = (c: number, w: string) => `${c} ${w}${c === 1 ? "" : "s"}`;
    const bits: string[] = [];
    if (msgs) bits.push(`${n(msgs, "message")} (${[...a.says.keys()].map(nameShown).join(", ")})`);
    if (movers.length) bits.push(`${movers.join(", ")} moving about`);
    if (a.acts) bits.push(n(a.acts, "embodied act"));
    if (a.arrivals) bits.push(n(a.arrivals, "arrival"));
    if (a.departures) bits.push(n(a.departures, "departure"));
    if (a.builds) bits.push(`${n(a.builds, "thing")} changed`);
    const roster = nearby.join(", ");
    const who = nearby.length
      ? `${roster === this.lastPulse.roster ? `${nearby.length} nearby` : `${roster} nearby`} — ` : "";
    this.lastPulse = { sig, roster, at: now };
    this.a.onEvent?.({ ts: now, kind: "activity", who: "world", text: `${who}${bits.join("; ")}` });
  }

  notePose(id: string, pose: Pose, now = Date.now()) {
    if (this.a.joined && !this.a.people.has(id)) return;
    const p: Person = this.a.people.get(id) ?? { id, avatar: "", pose: null };
    const hidden = id !== this.a.name && this.a.hidden.isHidden(id);
    if (hidden) pose = plainPose(pose);
    const prev = p.pose;
    p.pose = pose; p.observedAt = now;
    { const seat = (pose as any)?.seat;
      const to = seat?.to ? resolveSeat(this.a.st, { to: String(seat.to), ...(typeof seat.slot === "string" ? { slot: seat.slot } : {}) })?.to : null;
      if (to) { const st = { to }; this.a.bodySeats.set(id, st); this.a.mounts.set(id, st); }
      else if (this.a.bodySeats.delete(id)) this.a.mounts.delete(id); }
    p.bodyGeneration ??= ++this.a.bodyGenerationCounter;
    this.a.people.set(id, p);
    if (hidden) return;
    { const v = this.voices.get(id); if (v?.on) this.noteFaced(v, id, pose, now); }
    if (id !== this.a.name) this.a.reaching.noteReachEvents(id, prev, pose);
    const xyz = posePosition(pose);
    if (!xyz) return;
    const [x, , z] = xyz;
    const prevXYZ = posePosition(prev);
    const dist = Math.hypot(x - this.a.pos.x, z - this.a.pos.z);
    if (!prevXYZ || !this.nearArmed.has(id)) {
      this.nearArmed.set(id, dist > REARM_RADIUS);
      return;
    }
    const prevDist = Math.hypot(prevXYZ[0] - this.a.pos.x, prevXYZ[2] - this.a.pos.z);
    if (id !== this.a.name) {
      this.stepApproach(id, x, z, dist, prevDist, now);
      if (dist <= this.a.activityRadiusM && prev) {
        const step = Math.hypot(pose.p[0] - prev.p[0], pose.p[2] - prev.p[2]);
        if (step > 0.001 && step < 8)
          this.act30.moved.set(id, (this.act30.moved.get(id) ?? 0) + step);
      }
      this.noteActs(id, prev, pose, dist);
    }
  }

  private stepApproach(id: string, x: number, z: number, dist: number, prevDist: number, now: number) {
    if (dist > REARM_RADIUS) {
      this.nearArmed.set(id, true);
      this.approachPending.delete(id);
      const anchor = this.approachOpen.get(id);
      if (anchor) {
        this.approachOpen.delete(id);
        const walked = Math.hypot(x - anchor[0], z - anchor[1]) > REARM_RADIUS;
        this.a.ping({ ts: now, kind: "depart", who: id, text: walked ? "walked away" : "is no longer nearby" });
      }
      return;
    }
    if (dist >= APPROACH_RADIUS) {
      this.approachPending.delete(id);
      return;
    }

    const pend = this.approachPending.get(id);
    if (!pend) {
      const armed = this.nearArmed.get(id) ?? true;
      const cooled = now - (this.lastNear.get(id) ?? 0) > APPROACH_REFRACT_MS;
      if (prevDist >= APPROACH_RADIUS && armed && cooled)
        this.approachPending.set(id, { since: now, stillSince: now, at: [x, z], atTs: now });
      return;
    }

    const dt = now - pend.atTs;
    if (dt > 0) {
      const speed = Math.hypot(x - pend.at[0], z - pend.at[1]) / (dt / 1000);
      if (speed >= APPROACH_STILL_MPS) pend.stillSince = now;
      pend.at = [x, z];
      pend.atTs = now;
    }

    const held = now - pend.stillSince >= APPROACH_DWELL_MS;
    const waited = now - pend.since >= APPROACH_MAX_WAIT_MS;
    if (!held && !waited) return;

    this.approachPending.delete(id);
    this.lastNear.set(id, now);
    this.nearArmed.set(id, false);
    this.approachOpen.set(id, [this.a.pos.x, this.a.pos.z]);
    this.a.ping({ ts: now, kind: "approach", who: id });
  }

  noteLeave(id: string, reason?: string) {
    this.a.reaching.theirHands(id, this.a.people.get(id)?.pose, null);
    this.a.people.delete(id); this.voices.delete(id);
    if (this.a.bodySeats.delete(id)) this.a.mounts.delete(id);
    this.a.bodyReader?.forget(id);
    this.lastNear.delete(id);
    this.nearArmed.delete(id);
    this.nonLocoSince.delete(id);
    this.approachPending.delete(id);
    this.approachOpen.delete(id);
    for (const k of this.a.reaching.lastReachPing.keys()) {
      if (k.endsWith(`:${id}`)) this.a.reaching.lastReachPing.delete(k);
    }
    if (!this.a.hidden.isHidden(id)) this.a.gate.presence(id, "leave", Date.now(), reason);
  }

  private noteActs(id: string, prev: Pose | null, pose: Pose & { anim?: string; pose?: Record<string, unknown> | null }, dist = Infinity) {
    const acts: { key: string; text: string }[] = [];
    const once = onceAnimOf(pose);
    if (once) acts.push({ key: `anim:${once}`, text: `plays ${nameWords(once)} (once)` });
    const prevHeld = Boolean((prev as { pose?: unknown } | null)?.pose);
    const nowHeld = Boolean(pose.pose);
    if (nowHeld && !prevHeld) acts.push({ key: "pose", text: `strikes a pose (${Object.keys(pose.pose!).length} bones held)` });
    if (!nowHeld && prevHeld) acts.push({ key: "pose-release", text: "releases their pose" });
    const was = foldedIn(prev), now = foldedIn(pose);
    const hadFold = was !== null, hasFold = now !== null;
    const prevFold = was === true, nowFold = now === true;
    if (hadFold && hasFold && nowFold !== prevFold) acts.push({
      key: nowFold ? "wings-fold" : "wings-unfold",
      text: nowFold ? "folds their wings" : "opens their wings",
    });
    const LOCO = new Set(["idle", "walk", "run"]);
    const pc = prev?.clip ?? "idle", nc = pose.clip ?? "idle";
    if (nc !== pc) {
      if (!LOCO.has(nc)) {
        if (LOCO.has(pc)) this.nonLocoSince.set(id, Date.now());
        acts.push({ key: `clip:${nc}`, text: nc.startsWith("sit") ? "sits down" : nc === "lie" ? "lies down" : `starts ${quoted(nc, 80)}` });
      } else if (!LOCO.has(pc)) {
        const stint = Date.now() - (this.nonLocoSince.get(id) ?? 0);
        this.nonLocoSince.delete(id);
        if (stint >= SHORT_STINT_MS) acts.push({ key: "gets-up", text: "gets up" });
      }
    }
    if (acts.length && dist <= this.a.activityRadiusM) this.act30.acts += acts.length;
    for (const a of acts) this.a.gate.act(id, a.key, a.text);
  }

  private recentOwnSays: RecentOwnSay[] = [];

  noteOwnSay(entry: any) {
    if (entry?.verb === "say" && entry?.actor === this.a.name && typeof entry?.args?.text === "string") {
      const text = String(entry.args.text);
      this.a.ownSays.set(entry.seq, text);
      if (this.a.ownSays.size > 32) this.a.ownSays.delete(this.a.ownSays.keys().next().value as number);
      this.recentOwnSays.push({ text, ts: typeof entry.ts === "number" && Number.isFinite(entry.ts) ? entry.ts : Date.now() });
      if (this.recentOwnSays.length > 16) this.recentOwnSays.shift();
      this.a.onMedia?.({ type: "speak", seq: entry.seq, text });
    }
  }

  /** Who has spoken aloud near me, by the world's mic cue (`typing` with state mic, then off). */
  voices = new Map<string, Voice>();
  private noteFaced(v: Voice, id: string, pose: unknown, now: number) {
    v.faced.push({ at: now, body: this.bodyPoseOf(id, pose) });
    while (v.faced.length > 1 && v.faced[1]!.at <= now - FACED_KEEP_MS) v.faced.shift();   // the oldest kept is where they faced a second ago
  }
  noteTyping(id: string, state: unknown, now = Date.now()) {
    if (id === this.a.name || !this.a.people.has(id) || state === "ear") return;
    let v = this.voices.get(id);
    if (state !== "off" && !v) this.voices.set(id, v = { on: false, faced: [] });
    if (!v) return;
    if (state === "mic") {
      if (v.since === undefined || now - (v.cueAt ?? 0) > CUE_MS) v.since = now;
      v.cueAt = now;
      if (v.on) return;   // the cue is sent again while they speak
      v.on = true; v.faced = [];
      this.noteFaced(v, id, this.a.people.get(id)?.pose, now);
      return;
    }
    v.dotsAt = state === "off" ? undefined : now;   // off takes down whatever cue there was, as in a browser
    if (state === "off" && v.on) {
      v.on = false; v.cueAt = now;
      const then = now - MIC_HANG_MS;
      v.stop = { at: now, body: (v.faced.findLast((f) => f.at <= then) ?? v.faced[0])?.body ?? null };
    }
  }
  /** Who is talking aloud and who is typing now, of those near enough that the world tells me. Not a voice
   *  I've muted. Whoever comes through an agent server has the dots up for their whole turn, so theirs say `thinking`. */
  busy(now = Date.now(), quietMs = 0): { talking: string[]; typing: string[]; thinking: string[] } {
    const out = { talking: [] as string[], typing: [] as string[], thinking: [] as string[] };
    for (const [id, v] of this.voices) {
      if (this.a.hidden.isHidden(id)) continue;
      const lasts = v.on ? CUE_MS : quietMs;
      if (v.cueAt !== undefined && now - v.cueAt < lasts && now - v.since! < WORDLESS_MIC_MS && !this.a.hidden.isMuted(id)) out.talking.push(id);
      else if (v.dotsAt !== undefined && now - v.dotsAt < CUE_MS) ((this.a.people.get(id)?.pose as { via?: unknown } | null)?.via === "mcp" ? out.thinking : out.typing).push(id);
    }
    return out;
  }
  /** A line of mine is being spoken aloud now, or has just been: the echo guard (addressee.ts) counts from here, not from
   *  when the words went into the chat. */
  noteVoiced(seq: number) {
    const text = this.a.ownSays.get(seq); if (text === undefined) return;
    this.recentOwnSays = [...this.recentOwnSays.filter((s) => s.text !== text), { text, ts: this.a.serverNow() }];
    if (this.recentOwnSays.length > 16) this.recentOwnSays.shift();
  }

  /** Where somebody was and faced when they'd said a voiced line, whose words reach me after they've turned to someone else. */
  private facedAtStop(id: string, now = Date.now()): BodyPose | null {
    const v = this.voices.get(id), s = v?.stop;
    // still speaking: the stop is from before (a key click opens the mic too), and says nothing of this line
    return !s || v!.on || now - s.at > VOICED_LINE_MS ? null : s.body;
  }

  /** Which way somebody looks (shared/socket-body.js lookYaw), or null when nobody can tell. */
  private lookYaw(id: string, p: any): number | null {
    const mnt = this.a.mounts.get(id); if (!mnt) return lookYaw(p);
    const f = this.a.eff(mnt.to, this.a.serverNow());
    return lookYaw(p, { station: this.a.socketRec(mnt.to)?.station, yaw: f.ok ? f.yaw : null });
  }
  private bodyPoseOf(id: string, p: any): BodyPose | null {
    const mnt = this.a.mounts.get(id);
    let pos: [number, number, number] | null = null;
    if (mnt) {
      const f = this.a.eff(mnt.to, this.a.serverNow());
      if (f.ok) pos = [f.pos[0], f.pos[1], f.pos[2]];
    }
    if (!pos) {
      const xyz = p?.p;
      if (!Array.isArray(xyz) || xyz.length !== 3 || !xyz.every((n: unknown) => typeof n === "number" && Number.isFinite(n))) return null;
      pos = [xyz[0], xyz[1], xyz[2]];
    }
    const yaw = this.lookYaw(id, p);
    return { id, pos, ...(yaw !== null ? { yaw } : {}), ...(mnt ? { seated: true } : {}) };
  }

  hearSay(entry: any, live: boolean) {
    const { args, actor, ts } = entry;
    if (this.a.silenced(entry.by ?? actor, args?.spoken === true)) return;
    const seq = typeof (entry as { seq?: unknown }).seq === "number" ? (entry as { seq: number }).seq : null;
    if (seq != null && seq >= 0 && seq <= this.inboxSeen) return;
    if (seq != null && seq >= 0) {
      this.inboxSeen = seq;
      this.a.chatCache?.record(this.a.snapshot?.world ?? null, this.a.actorId, {
        seq,
        ts: typeof ts === "number" && Number.isFinite(ts) ? ts : Date.now(),
        who: String(actor ?? ""),
        text: String(args?.text ?? ""),
      });
    }
    { const v = this.voices.get(actor); if (v && live) { v.dotsAt = undefined; if (v.since !== undefined) v.since = Date.now(); } }   // their words came: not typing any more, and no open mic
    this.a.inbox.push({ ts, kind: "say", who: actor, text: args.text, seq,
      ...(typeof args.loudness === "number" ? { loudness: args.loudness } : {}),
      ...(typeof args.distance === "number" ? { distance: args.distance } : {}) });
    if (live && actor !== this.a.name) {
      const pp = this.a.people.get(actor)?.pose;
      if (!pp || Math.hypot(pp.p[0] - this.a.pos.x, pp.p[2] - this.a.pos.z) <= this.a.activityRadiusM)
        this.act30.says.set(actor, (this.act30.says.get(actor) ?? 0) + 1);
      const at = this.a.isMe(args.to) || this.a.mentionsMe(String(args.text), true);
      const explicitMention = at || this.a.mentionsMe(String(args.text));
      const spoken = args.spoken === true;
      const speaker = (spoken ? this.facedAtStop(actor) : null) ?? this.bodyPoseOf(actor, pp);
      const mePlace = this.myPlace();
      const selfPose: BodyPose | null = mePlace
        ? { id: this.a.name, pos: [mePlace.x, mePlace.y, mePlace.z], yaw: this.a.yaw }
        : null;
      const others: BodyPose[] = [];
      for (const [oid, person] of this.a.people) {
        if (oid === this.a.name || oid === actor) continue;
        if (person.stalled) continue;
        if ((person.pose as { talkAt?: unknown } | null)?.talkAt === false) continue;
        const bp = this.bodyPoseOf(oid, person.pose);
        if (bp) others.push(bp);
      }
      const decision = judgeAddressee({
        speakerId: String(actor ?? ""),
        speaker,
        self: selfPose,
        others,
        text: String(args.text ?? ""),
        explicitMention,
        talkAtEnabled: this.a.talkAt,
        wakeOnSay: this.a.wakeOnSay,
        spoken,
        recentOwnSays: this.recentOwnSays,
        now: typeof ts === "number" && Number.isFinite(ts) ? ts : Date.now(),
      });
      const mention = decision.by === "mention";
      if (mention) this.a.ping({ ts, kind: "mention", who: actor, text: args.text });
      this.a.onEvent?.({ ts, kind: "say", who: actor, text: args.text, mention, at, addressed: decision.addressed, addressedBy: decision.by, ...(speaker?.seated ? { seated: true } : {}),
        ...(typeof args.loudness === "number" ? { loudness: args.loudness } : {}),
        ...(typeof args.distance === "number" ? { distance: args.distance } : {}) });
    }
  }

  noteEmitter(actor: string | undefined, id: string, before: unknown, after: unknown,
                      pos: number[] | undefined, ts: number) {
    if (!actor || actor === this.a.name || actor === "world") return;
    if (pos && Math.hypot(pos[0] - this.a.pos.x, pos[2] - this.a.pos.z) > this.a.activityRadiusM) return;
    const slot = this.emitterNarration.get(id);
    if (slot) {
      slot.latest = after;
      slot.actor = actor;
      return;
    }
    const line = transitionLine(nameShown(actor), id, emitterTransition(before, after));
    if (line) {
      this.act30.builds++;
      this.a.onEvent?.({ ts, kind: "world-change", who: actor, text: line });
    }
    this.openEmitterWindow(id, actor, after);
  }

  noteGround(actor: string, prev: any, next: any, feet: number, ts: number) {
    if (actor === this.a.name) return;
    const slot = this.groundNarration;
    if (slot) { slot.latest = next; slot.feet += feet; slot.who.add(actor); return; }
    const c = groundChange(prev, next); if (!c) return;
    this.sayGround([actor], c, feet, ts);
    this.openGroundWindow(next);
  }
  private sayGround(who: string[], c: NonNullable<ReturnType<typeof groundChange>>, feet: number, ts: number) {
    const named = who.map((w) => (w === "world" ? "Someone" : nameShown(w)));
    const by = named.length <= 1 ? named[0] ?? "someone" : named.length === 2 ? `${named[0]} and ${named[1]}` : `${named[0]}, ${named[1]} and others`;
    const line = groundLine(by, c, { x: this.a.pos.x, z: this.a.pos.z }, this.a.activityRadiusM, feet);
    if (!line) return;
    this.act30.builds++;
    this.a.onEvent?.({ ts, kind: "world-change", who: who[0] ?? "world", text: line, part: "ground" });
  }
  private groundNarration: { announced: any; latest: any; feet: number; who: Set<string>; timer: ReturnType<typeof setTimeout> } | null = null;
  forgetGround() { if (this.groundNarration) clearTimeout(this.groundNarration.timer); this.groundNarration = null; }
  private openGroundWindow(announced: any) {
    const close = () => {
      const slot = this.groundNarration; if (!slot) return;
      this.groundNarration = null;
      const c = groundChange(slot.announced, slot.latest);
      if (!c) return;
      this.sayGround([...slot.who], c, slot.feet, Date.now());
      this.openGroundWindow(slot.latest);
    };
    const timer = setTimeout(close, EMITTER_COALESCE_MS);
    (timer as unknown as { unref?: () => void }).unref?.();
    this.groundNarration = { announced, latest: announced, feet: 0, who: new Set(), timer };
  }

  private openEmitterWindow(id: string, actor: string, announced: unknown) {
    const close = () => {
      const slot = this.emitterNarration.get(id);
      if (!slot) return;
      this.emitterNarration.delete(id);
      const t = emitterTransition(slot.announced, slot.latest);
      if (!t) return;
      const line = transitionLine(nameShown(slot.actor), id, t);
      if (line) {
        this.act30.builds++;
        this.a.onEvent?.({ ts: Date.now(), kind: "world-change", who: slot.actor, text: line });
      }
      this.openEmitterWindow(id, slot.actor, slot.latest);
    };
    const timer = setTimeout(close, EMITTER_COALESCE_MS);
    (timer as unknown as { unref?: () => void }).unref?.();
    this.emitterNarration.set(id, { announced, latest: announced, actor, timer });
  }

  skyStamp: { seq: number; by: string } | null = null;
  clockStamp: { seq: number; by: string } | null = null;
  checkSky(nowMs = Date.now()) {
    if (!this.skyState) return;
    const eff = effectiveSky(this.skyState, nowMs, this.skyCursor);
    this.skyCursor = eff.cursor;
    const key = `${eff.source}:${eff.seg?.idx ?? "-"}:${eff.weather ?? "-"}`;
    const advancing = effectiveClock(this.skyState, nowMs).mode !== "fixed";
    const phase = advancing ? dayPhase(hoursAt(this.skyState, nowMs)) : null;
    if (this.lastSkyKey === null) {
      this.lastSkyKey = key;
      this.lastDayPhase = phase;
      return;
    }
    if (key !== this.lastSkyKey) {
      this.lastSkyKey = key;
      if (eff.weather) {
        const set = eff.by ?? this.skyStamp?.by, by = set ? nameShown(set) : "someone";
        const why = eff.source === "forecast"
          ? ` (forecast — policy sky seq ${eff.seq ?? this.skyStamp?.seq ?? "?"} by ${by})`
          : eff.source === "manual" ? ` (${by} overrode the forecast — holds until the next scheduled change)` : "";
        this.a.onEvent?.({ ts: nowMs, kind: "weather", who: "world", text: `world weather: ${eff.weather}${why}` });
      }
    }
    if (phase !== null && phase !== this.lastDayPhase) {
      this.lastDayPhase = phase;
      const line = { dawn: "dawn breaks", day: "full daylight", dusk: "dusk settles", night: "night falls" }[phase];
      this.a.onEvent?.({ ts: nowMs, kind: "weather", who: "world",
        text: `${line} (hour ${hoursAt(this.skyState, nowMs).toFixed(1)})` });
    }
  }

  private static readonly PING_RING = 64;

  ping(p: { ts: number; kind: "mention" | "approach" | "depart" | "reach" | "touch"; who: string; text?: string }) {
    this.a.pings.push(p);
    if (this.a.pings.length > AgentSenses.PING_RING) this.a.pings.splice(0, this.a.pings.length - AgentSenses.PING_RING);
    this.a.onPing?.(p);
  }

  takePings() {
    const out = this.a.pings;
    this.a.pings = [];
    return out;
  }

  /** Whether a trim has taken a say away: older chat existed than the inbox still holds (sayHistory). */
  private saysTrimmed = false;
  /** Keep the inbox's newest INBOX_MAX lines; the unread cursor moves with the lines it indexes. */
  trimInbox() {
    const over = this.a.inbox.length - INBOX_MAX;
    if (over <= 0) return;
    for (let i = 0; i < over && !this.saysTrimmed; i++) if (this.a.inbox[i].kind === "say") this.saysTrimmed = true;
    this.a.inbox.splice(0, over);
    this.inboxCursor = Math.max(0, this.inboxCursor - over);
  }

  /** What I read stored lines by, the inbox and the chat cache: nothing said by someone I hid (it is there again if I stop). */
  private keeps = (m: { who: string; kind?: string }) => m.kind === "act" || !this.a.hidden.isHidden(m.who);
  /** The inbox from line `from` on, as I read it. */
  heard(from = 0) { return this.a.inbox.slice(from).filter(this.keeps); }

  /** Reset per-world inbox cursor/trim state when the same WorldAgent reconnects to a different world/actor. */
  resetScope() {
    this.inboxSeen = -1;
    this.inboxCursor = 0;
    this.saysTrimmed = false;
    this.told.clear(); this.known.clear();
  }

  /** The newest `limit` says this body heard (limit above 0), and whether older chat existed: more says than that, or
   *  says a trim took away (the door's channels/open history). Merges local personal transcript cache when present (#546). */
  sayHistory(limit: number) {
    const inboxSays = this.heard().filter((m) => m.kind === "say");
    const n = Math.floor(limit);
    const cached = this.a.chatCache?.recent(this.a.snapshot?.world ?? null, this.a.actorId, n, this.keeps);
    if (!(n > 0)) {
      return { says: [], truncated: inboxSays.length > 0 || (cached?.truncated ?? false) || this.saysTrimmed };
    }
    if (!cached?.says.length) {
      return { says: inboxSays.slice(-n), truncated: inboxSays.length > n || this.saysTrimmed };
    }
    const bySeq = new Map<number, (typeof inboxSays)[number]>();
    const unseq: typeof inboxSays = [];
    for (const s of cached.says) bySeq.set(s.seq, { ts: s.ts, kind: "say", who: s.who, text: s.text, seq: s.seq });
    for (const m of inboxSays) {
      if (typeof m.seq === "number" && m.seq >= 0) bySeq.set(m.seq, m);
      else unseq.push(m);
    }
    const merged = [...bySeq.values(), ...unseq].sort((a, b) => {
      const aSeq = typeof a.seq === "number" && a.seq >= 0 ? a.seq : null;
      const bSeq = typeof b.seq === "number" && b.seq >= 0 ? b.seq : null;
      if (aSeq !== null && bSeq !== null) return aSeq - bSeq;
      return (a.ts ?? 0) - (b.ts ?? 0);
    });
    return { says: merged.slice(-n), truncated: merged.length > n || cached.truncated || this.saysTrimmed };
  }

  /** Advance the unread cursor past replayed history at or before `seq` (chat
   *  a previous session already presented; the cursor persists in state.json).
   *  Entries without a real seq are never presumed seen. */
  skipInboxThrough(seq: number) {
    let i = 0;
    for (; i < this.a.inbox.length; i++) {
      const s = this.a.inbox[i].seq;
      if (typeof s !== "number" || s < 0 || s > seq) break;
    }
    this.inboxCursor = Math.max(this.inboxCursor, i);
  }

  /** One say I heard, whole, by its number: this visit's, an earlier one's (the chat cache), or the log's as far as I may read it. */
  async saidAt(seq: number): Promise<{ who: string; text: string; seq: number } | null> {
    const kept = this.heard().find((m) => m.kind === "say" && m.seq === seq)
      ?? this.a.chatCache?.readSince(this.a.snapshot?.world ?? null, this.a.actorId, seq - 1, 1, this.keeps).said.find((m) => m.seq === seq);
    if (kept) return { who: kept.who, text: kept.text ?? "", seq };
    const e = (await this.a.history({ after: seq - 1, before: seq + 1, limit: 1, verbs: ["say"] })).entries.find((x) => x.seq === seq);
    return e ? { who: e.actor, text: e.args?.text ?? "", seq } : null;
  }
  /** What was said after `seq`, oldest first: the newest `limit` of it (the log pages newest-first); `failed` when the read got no answer. */
  async missedSince(seq: number, limit = 120): Promise<{ said: { ts: number; who: string; text: string; seq: number }[]; failed?: boolean }> {
    const { entries, failed } = await this.a.history({ after: seq, limit, verbs: ["say"] });
    return { said: entries.map((e) => ({ ts: e.ts, who: e.actor, text: e.args?.text ?? "", seq: e.seq })), ...(failed ? { failed } : {}) };
  }
  /** The OLDEST `limit` says after `seq`, and whether more follow: the log pages newest-first, so page back to `seq`.
   *  When `includeLocal` is true (explicit `since` or continuing pagination), merges locally cached personal transcript
   *  from earlier visits (#546 Model A) without ever caching readChat pulls or exposing speech heard while away.
   *  On the first omitted-`since` call of a visit (`includeLocal: false`), returns only this visit's speech and sets
   *  `hasPriorLocal` if older locally cached lines exist so callers don't open on ancient cached pages. */
  async firstSaidSince(
    seq: number,
    limit: number,
    opts: { includeLocal?: boolean } = {},
  ): Promise<{ said: { ts: number; who: string; text: string; seq: number }[]; more: boolean; floored?: boolean; failed?: boolean; error?: string; truncated?: boolean; fromLocal?: boolean; hasPriorLocal?: boolean; serverFirstSeq?: number }> {
    const worldId = this.a.snapshot?.world ?? null;
    const actorId = this.a.actorId;
    const includeLocal = opts.includeLocal !== false;
    let all: any[] = [], before: number | undefined, n = 0, floored = false;
    for (; n < 100; n++) {
      const r = await this.a.history({ after: seq, ...(before != null ? { before } : {}), limit: 200, verbs: ["say"] });
      if (r.error) return { said: [], more: false, error: r.error };
      if (r.failed) return { said: [], more: true, failed: true };
      if (r.floored) floored = true;
      all = [...r.entries, ...all]; if (!r.hasMore || r.oldestSeq == null) break; before = r.oldestSeq;
    }
    const serverSaid = all.map((e) => ({ ts: e.ts, who: e.actor, text: e.args?.text ?? "", seq: e.seq }));
    const serverFirstSeq = serverSaid.length ? serverSaid[0].seq : undefined;
    const sameScope = (this.a.snapshot?.world ?? null) === worldId && this.a.actorId === actorId;
    if (!includeLocal) {
      const serverSeqs = new Set(serverSaid.map((s) => s.seq));
      const cachedTail = sameScope ? this.a.chatCache?.recent(worldId, actorId, 1, this.keeps)?.says ?? [] : [];
      const hasPriorLocal = cachedTail.length > 0 && cachedTail.some((s) => !serverSeqs.has(s.seq));
      return {
        said: serverSaid.slice(0, limit),
        more: serverSaid.length > limit,
        ...(floored ? { floored: true } : {}),
        ...(n === 100 ? { truncated: true, ...(serverFirstSeq !== undefined ? { serverFirstSeq } : {}) } : {}),
        ...(hasPriorLocal ? { hasPriorLocal: true } : {}),
      };
    }
    const local = sameScope ? this.a.chatCache?.readSince(worldId, actorId, seq, limit + 1, this.keeps) : undefined;
    if (!local?.said.length) {
      return {
        said: serverSaid.slice(0, limit),
        more: serverSaid.length > limit,
        ...(floored ? { floored: true } : {}),
        ...(n === 100 ? { truncated: true, ...(serverFirstSeq !== undefined ? { serverFirstSeq } : {}) } : {}),
      };
    }
    const serverSeqs = new Set(serverSaid.map((s) => s.seq));
    const bySeq = new Map<number, { ts: number; who: string; text: string; seq: number }>();
    for (const s of local.said) bySeq.set(s.seq, s);
    for (const s of serverSaid) bySeq.set(s.seq, s);
    const merged = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
    const page = merged.slice(0, limit);
    const fromLocal = page.some((s) => !serverSeqs.has(s.seq));
    const more = merged.length > limit || local.more || serverSaid.length > limit;
    return {
      said: page,
      more,
      ...(floored ? { floored: true } : {}),
      ...(n === 100 ? { truncated: true, ...(serverFirstSeq !== undefined ? { serverFirstSeq } : {}) } : {}),
      ...(fromLocal ? { fromLocal: true } : {}),
    };
  }

  private bearing(dx: number, dz: number): string {
    const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    const a = Math.atan2(dx, -dz);
    return dirs[Math.round(((a + Math.PI * 2) % (Math.PI * 2)) / (Math.PI / 4)) % 8];
  }


  private waterHere(x: number, z: number, y: number): string {
    if (!this.a.water || this.a.flight) return "";
    const st = waterStance(this.a.water.level, this.a.heightAt(x, z), this.a.stature());
    if (st.depth <= 0.02) return "";
    if (!this.a.float.on && y > this.a.water.level + 0.05) return "";
    const d = st.depth.toFixed(1), w = this.a.waterKinds?.sample(x, z), verb = st.swimming ? "swimming" : "standing";
    if (w?.kind === "river" && w.flow) return `, ${verb} in a river ${d}m deep, flowing ${compass(w.flow[0], w.flow[1])}`;
    if (w?.kind === "ocean" && w.toShore) return `, ${verb} in the sea ${d}m deep, the waves coming in from the ${compass(-w.toShore[0], -w.toShore[1])}`;
    if (w?.kind === "still") return `, ${verb} in still water ${d}m deep`;
    return `, ${verb} in water ${d}m deep`;
  }

  private waterSummary(): string | null {
    const A = this.a.waterKinds;
    if (!A?.bodies.length) return null;
    const big = [...A.bodies].filter((b) => b.area >= 20).sort((a, b) => b.area - a.area).slice(0, 4);
    if (!big.length) return null;
    const at = (k: number) => { const i = k % A.n, j = (k - i) / A.n, h = (A.n - 1) * A.cell / 2; return `(${(i * A.cell - h).toFixed(0)}, ${(j * A.cell - h).toFixed(0)})`; };
    const say = (b: (typeof A.bodies)[number]) => {
      if (b.kind === "river") return `a river ${b.width.toFixed(0)}m wide flowing ${compass(b.flowDir[0], b.flowDir[1])} from ${at(b.source)} to ${at(b.mouth)}`;
      if (b.kind === "ocean") return `the sea, along the world's edge (${Math.round(b.area)}m²)`;
      return `${b.area > 1500 ? "a lake" : "a pond"} (${Math.round(b.area)}m²) around ${at(b.cells[Math.floor(b.cells.length / 2)])}`;
    };
    return `Water: ${big.map(say).join("; ")}${A.bodies.length > big.length ? `; and ${A.bodies.length - big.length} smaller puddles` : ""}. Bodies wade to their chest (slower the deeper), then swim (slower still).`;
  }

  /** Where my body is now: seated, its seat's composition (what the renderer draws), else the controller's pos; null while a seat can't compose. */
  myPlace(nowMs = this.a.serverNow()): { x: number; y: number; z: number } | null {
    if (!this.a.mounts.get(this.a.name)) return this.a.pos;
    const e = this.a.eff(this.a.name, nowMs); return e.ok ? { x: e.pos[0], y: e.pos[1], z: e.pos[2] } : null;
  }

  /** What the short look has told since its last first answer: `more` goes on from it. */
  private told = new Set<string>();
  /** What each room said of itself when I last had it whole (describe's `known`): for as long as I'm in this world. */
  private known = new Map<string, string>();
  /** One thing, person or place by name. A name found nowhere may be a room of a model that wasn't read: it is, and then asked again. */
  async lookAt(at: string, laneLine?: string): Promise<string> {
    const missed = (t: string) => /^Nothing here is called /m.test(t); let said = this.lookAround({ at }, laneLine); if (!missed(said)) return said;
    const left = await this.a.places.readRooms(); said = this.lookAround({ at }, laneLine);
    return left && missed(said) ? `${said}\nThe model${left === 1 ? " of one thing" : `s of ${left} things`} here ${left === 1 ? "hasn't" : "haven't"} been read, so a room of ${left === 1 ? "its" : "theirs"} may be missing.` : said;
  }
  /** The short look (shared/describe.js, the sentences /look says in the browser), with each thing's handle and where it
   *  is after its line. hint: false leaves the last line out. What was said meanwhile stays unread, and the last line says how to get everything it leaves out. */
  lookAround(o: { part?: "first" | "more" | "me"; at?: string; hint?: boolean } = {}, laneLine?: string, nowMs = this.a.serverNow()): string {
    const at = this.a.myPlace(nowMs), st = this.a.replica?.st, all = 'look {part: "all"}';
    if (!at || !st) return [laneLine, `Where you are isn't known yet (${st ? "your seat hasn't resolved; vacate gets you up" : "the world hasn't arrived"}). ${all} says what is known.`].filter(Boolean).join("\n");
    const mount = this.a.mounts.get(this.a.name), seatEff = mount ? this.a.eff(this.a.name, nowMs) : null;
    const lines = describe({
      st, now: nowMs, sky: this.skyState, me: { pos: [at.x, at.y, at.z], yaw: seatEff?.ok && Number.isFinite(seatEff.yaw) ? seatEff.yaw : this.a.yaw, seat: mount?.to ?? null },
      people: [...this.a.people.values()].map((p) => ({ id: p.id, pose: p.pose, stalled: p.stalled, declares: p.declares, blocked: this.a.hidden.isHidden(p.id), seat: this.a.mounts.get(p.id)?.to ?? null })),
      poseOf: (id: string) => { const f = this.a.eff(id, nowMs); return f.ok ? { pos: f.pos, yaw: f.yaw, q: f.quat, scale: f.scale3 ?? f.scale } : null; },
      sizeOf: (model: string) => this.a.modelSizes.get(model) ?? null, metaOf: (model: string) => this.a.modelMetaOf(model),
    }, { ...o, told: this.told, known: this.known });
    const unread = this.heard(this.inboxCursor).length, L = lines.map((l: any) => l.text + (l.ids?.length ? ` ${l.ids.slice(0, 6).map((k: string) => `[${this.a.handle(k)}]`).join(" ")}${l.ids.length > 6 ? ` and ${l.ids.length - 6} more` : ""}` : "") + (l.pos ? ` (${l.pos[0].toFixed(1)}, ${l.pos[2].toFixed(1)})` : ""));
    // what was said to you comes with the people, before the furniture
    if (unread) L.splice(lines.findLastIndex((l: any) => l.kind === "person" || l.kind === "me") + 1, 0, `${unread} new line${unread === 1 ? "" : "s"} said or done that you haven't read.`);
    if (laneLine && !this.a.joined) L.unshift(laneLine);
    const b = this.a.briefing; if (b?.consent && this.arrivalSaid !== b) { L.push(`On arrival: ${b.consent}`); this.arrivalSaid = b; }
    if (o.hint !== false) L.push(`${o.at || o.part === "me" ? "" : 'look {part: "more"} tells the next few, and look {at: "<name or id>"} all about one. '}${all} tells everything: also what was said, how things are used, heights, water, sky, who hears you, and the world's settings and guide.`);
    return L.join("\n");
  }

  look(nowMs = this.a.serverNow(), laneLine?: string): string {
    const L: string[] = [];
    if (laneLine) L.push(laneLine);
    const selfOcc = this.a.mounts.get(this.a.name);
    const selfEff = selfOcc ? this.a.eff(this.a.name, nowMs) : null;
    const meKnown = !selfOcc || selfEff?.ok === true;
    const selfYaw = selfOcc ? (selfEff?.ok && Number.isFinite(selfEff.yaw) ? selfEff.yaw : NaN) : this.a.yaw;
    const headerYaw = Number.isFinite(selfYaw) ? selfYaw : this.a.yaw;
    const me = this.a.myPlace(nowMs) ?? this.a.pos;
    const selfSeatNote = selfEff?.ok && selfEff.seat?.state === "approximate" ? ` (seat approximate: ${selfEff.seat.reason})` : "";
    const seated = selfOcc ? `, seated on ${this.a.socketName(selfOcc.to)}${selfEff?.ok && selfEff.moving ? ` (carried by its ${selfEff.moving})` : ""}${selfSeatNote}` : "";
    if (meKnown) {
      L.push(`You are "${this.a.name}" in world "${this.a.world}" at (${me.x.toFixed(1)}, ${me.z.toFixed(1)}), ground height ${(this.a.float.on ? this.a.heightAt(me.x, me.z) : me.y).toFixed(2)}m${this.waterHere(me.x, me.z, me.y)}, facing ${this.bearing(Math.sin(headerYaw), Math.cos(headerYaw))}${seated}.`);
    } else {
      L.push(`You are "${this.a.name}" in world "${this.a.world}", position unknown (${selfEff && !selfEff.ok ? selfEff.why : "seat unresolved"}), facing ${this.bearing(Math.sin(this.a.yaw), Math.cos(this.a.yaw))}${seated}. Distances are withheld until your seat resolves — vacate gets you up, back to a stamped position (vacate {escape: true} if the seat holds you; walking, where the seat allows it).`);
    }
    { const ws = this.waterSummary(); if (ws) L.push(ws); }
    if (this.a.ground.pendingTerrain) L.push(`The world's ground is a heightmap that has not loaded yet: heights here are the last ground you had${this.a.ground.terrain ? "" : " (flat)"}, until it does.`);
    if (meKnown) {
      const feet = selfEff?.ok ? me.y : this.a.feetY(this.a.isSlumped());
      for (const e of this.a.entities.values()) {
        const data = bodyStructure(e, this.a.entities);
        if (!data) continue;
        try {
          const fx = this.a.eff(e.id, nowMs);   // where the house IS (its mount chain, its motion), as the ground reads it
          if (!fx.ok) continue;
          const [lx, ly, lz] = localizePoint({ pos: fx.pos, yaw: fx.yaw, scale: fx.scale > 0 ? fx.scale : 1 }, me.x, feet, me.z);
          const here = describeHere(this.a.ground.planFor(e.id, data), lx, lz, ly);
          if (here) { L.push(`${here} (inside [${this.a.handle(e.id)}]; sides are the building's own compass.)`); break; }
        } catch { }
      }
    }
    if (meKnown) {
      const here = this.a.placesAt([me.x, me.y, me.z]);
      if (here[0]?.place.description) this.known.set(`${here[0].entity.id}/${here[0].place.name}`, here[0].place.description);
      if (here.length) L.push(`You are in ${here.map(({ entity, place }) => `${place.label ? quoted(place.label, 80) : nameWords(place.name)} (${this.a.refName(entity.id)}/${nameWords(place.name)})`).join(", within ")}.${here[0].place.description?.trim() ? ` ${quoted(here[0].place.description, 500)}` : ""}`);
      const sight = this.a.placesInSight([me.x, me.y, me.z]);
      if (sight.lines.length || sight.more) L.push(`Places ${sight.byDistance ? `within ${PLACE_SIGHT_M} m (line of sight not checked yet: the collision modules are still loading)` : "you can see"}, nearest first: ${sight.lines.length ? sight.lines.join("; ") : "none"}${sight.more ? ` — and ${sight.more} more out of sight or farther: move {to: "?"} lists them all, nearest 200 ("?<text>" narrows)` : ""}.`);
    }
    if (this.skyState) {
      const now = Date.now();
      const eff = effectiveSky(this.skyState, now);
      const ck = effectiveClock(this.skyState, now);
      this.a.worldInfo.sky = {
        ...this.skyState,
        // the sun's azimuth in degrees, as inspect {id: "@world"} shows and edit takes it (the wire keeps radians)
        ...(typeof this.skyState.azimuth === "number" ? { azimuth: +(this.skyState.azimuth * R2D).toFixed(2) } : {}),
        currentHour: Number(hoursAt(this.skyState, now).toFixed(2)),
        ...(eff.weather ? { currentWeather: eff.weather } : {}),
        source: eff.source,
        effectiveClock: { ...ck, ...(ck.seq == null && this.clockStamp ? { seq: this.clockStamp.seq, by: this.clockStamp.by } : {}), hour: Number(ck.hour.toFixed(2)) },
        description: describeSky(this.skyState, now),
      };
    } else delete this.a.worldInfo.sky;
    const b = this.a.briefing; if (b?.consent && this.arrivalSaid !== b) { L.push(`On arrival: ${b.consent}`); this.arrivalSaid = b; }
    L.push(...briefingLines(this.a.briefing));
    const ss = this.a.speechState;
    if (ss) {
      const bits: string[] = [];
      if (ss.zone) bits.push(`${quoted(ss.zone.label, 80)}${ss.zone.private ? " (private: people outside can't hear or read you; world owners can read the log)" : ""}`);
      if (ss.speakingRadius != null && ss.speakingRadius !== ss.effectiveRadius) bits.push(`speaking reach ${ss.speakingRadius}m`);
      const cap = ss.maxHearingRadius ?? ss.earmuffs;
      if (ss.effectiveRadius != null) bits.push(`hearing radius ${ss.effectiveRadius}m${cap != null ? ` (max hearing ${cap}m)` : ""}`);
      else if (ss.proximity === false) bits.push("open-air text is world-wide");
      if (Array.isArray(ss.inRange)) bits.push(ss.inRange.length ? `can hear you: ${ss.inRange.map(nameShown).join(", ")}` : "nobody in earshot");
      if (bits.length) L.push(`Speech: ${bits.join(" · ")}.`);
    }
    if (Object.keys(this.a.worldInfo).length) L.push(`World: ${JSON.stringify(this.a.worldInfo)}`);

    const others = [...this.a.people.values()];
    L.push(others.length ? `\nPeople (${others.length}):` : "\nNobody else is here right now.");
    for (const p of others) {
      const xyz = posePosition(p.pose);
      const pres = presenceLabel({ presence: (p.pose as { presence?: unknown } | null)?.presence, stalled: p.stalled });
      const presNote = `${pres !== "present" ? `; ${pres}` : ""}${this.a.hidden.isHidden(p.id) ? "; blocked by you" : this.a.hidden.isMuted(p.id) ? "; muted for you" : ""}`;
      const word = declaredLabel(p.declares), says = word ? `${word}, ` : "";
      if (!p.pose || !xyz) { L.push(`  - ${nameShown(p.id)} (${says}just arrived, position unknown${presNote})`); continue; }
      const [x, , z] = xyz;
      const dx = x - me.x, dz = z - me.z;
      const doing = { idle: "standing", walk: "walking", run: "running", sit: "sitting", sitchair: "sitting on a chair", lie: "lying down" }[p.pose.clip] ?? nameWords(p.pose.clip);
      const held = (p.pose as { pose?: Record<string, unknown> | null }).pose;
      const posed = held ? `, holding a pose (${Object.keys(held).length} bones)` : "";
      const winged = foldedIn(p.pose) === true ? ", wings folded" : "";
      const posture = readPosture(p.pose), carried = readSupport(p.pose);
      const moded = [carried && { water: "swimming", air: "flying", none: "falling" }[carried as string], posture && ({ sit: "sitting", lie: "lying down" }[posture as string] ?? `posture ${posture}`)].filter(Boolean).map((w) => `, ${w}`).join("");
      const occ = this.a.mounts.get(p.id);
      const occupying = occ ? ` — on ${this.a.socketName(occ.to)}${this.a.seatSuffix(p.id, occ)}` : "";
      const rel = meKnown && Number.isFinite(selfYaw) ? relativeBearing([me.x, me.y, me.z], selfYaw, xyz) : null;
      const relBit = rel ? ` (${rel})` : "";
      const looks = this.lookYaw(p.id, p.pose);
      const faceRel = meKnown && looks !== null ? facingRelation([me.x, me.y, me.z], xyz, looks) : null;
      const facing = looks !== null
        ? `, facing ${this.bearing(Math.sin(looks), Math.cos(looks))}${faceRel ? ` (${faceRel})` : ""}`
        : "";
      L.push(`  - ${nameShown(p.id)}: ${says}${meKnown ? `${Math.hypot(dx, dz).toFixed(1)}m ${this.bearing(dx, dz)}${relBit} ` : ""}at (${x.toFixed(1)}, ${z.toFixed(1)}), ${doing}${facing}${posed}${moded}${presNote}${winged}${occupying}${voiceNote(p.pose)}`);
    }

    // a part is told as part of its object; a thing I can't perceive (hidden, switched off) isn't there unless I inspect
    const ins = this.a.inspects();
    const ents = [...this.a.entities.values()].filter((e) => !isSocketRec(e) && !this.a.isPart(e.id) && this.a.seesThing(e.id));
    L.push(ents.length ? `\nThings (${ents.length}):` : "\nNo placed things yet.");
    const fx = new Map<string, Effective>();
    const dists = new Map<string, number>();
    for (const e of ents) {
      const f = this.a.eff(e.id, nowMs);
      fx.set(e.id, f);
      dists.set(e.id, meKnown && f.ok ? Math.hypot(f.pos[0] - me.x, f.pos[2] - me.z) : Infinity);
    }
    const ordered = meKnown ? [...ents].sort((a, b) => dists.get(a.id)! - dists.get(b.id)!) : ents;
    const { detailed, lines: farLines } = this.farThings(ordered, fx, dists, me, meKnown);
    for (const e of detailed) {
      const f = fx.get(e.id)!;
      // an Empty (PROTOCOL §3.2) has no lib and is not a light: say so, not ""
      const drawn = this.a.drawnModelOf(e.id); const short = modelWords(drawn)
        + (typeof e?.label === "string" && e.label ? ` ${quoted(e.label, 80)}` : "");
      // without inspect, the thing as I perceive it (perceive.js): my fold is already what the wire sent me, and what the
      // wire carries only for my body's simulation (its collider, a volume) is found by walking into it, not by looking
      const c = ins ? recordComponents(e) : Object.fromEntries(Object.entries(recordComponents(e)).filter(([k]) => perceivedComp(e.id, k)));
      const aff: string[] = [];
      if (typeof c.description === "string" && c.description.trim()) aff.push(quoted(c.description, 200));
      if (c.openable && typeof c.openable === "object") { const ax = readOut({ openable: c.openable, reactions: c.reactions });
        const open = openAction(c); aff.push(`${ax.can[0]}: ${ax.state[0]}${open ? ` — act {verb: "use", args: {id: "${this.a.handle(e.id)}", action: ${/^[\w-]+$/.test(open) ? `"${open}"` : quoted(open, 80)}}}` : ""}`); }
      const lit = lightOf((this.a.st.entities as Record<string, any>)[e.id]);
      if (lit) aff.push(`light: #${lit.color.toString(16).padStart(6, "0")}, brightness ${+lit.intensity.toFixed(2)}, reaches ${+lit.range.toFixed(2)}m${lit.important ? ", important (always casts)" : ""}${lit.daytime === "full" ? ", burns at noon" : ""}`);
      const col = c.collider && typeof c.collider === "object" && !Array.isArray(c.collider) ? c.collider.shape : undefined;
      const dark = offSwitches(this.a.entities, e.id), by = dark.filter((k) => k !== e.id);
      if (dark.length) aff.push(`switched off${by.length ? ` with [${by.map((k) => this.a.handle(k)).join("], [")}]` : ""}${by.length && dark.includes(e.id) ? " and by its own switch" : ""}`
        + ` (not drawn, no collider: ${dark.map((k) => `edit {id: "${this.a.handle(k)}", set: {"flags.disabled": false}}`).join(" and ")} switch${dark.length === 1 ? "es" : ""} it on)`);
      if ((col === "mesh" || col === "exact" || col === "box") && solidOffRecord(c)) aff.push("collider off: walk-through");
      else if ((col === "mesh" || col === "exact" || col === "box") && !noOwnCollider(e, this.a)) aff.push(col === "box" ? "collides as a box" : "collides as its mesh (its triangles)");
      const socks = this.a.socketsOf(e.id);
      if (socks.length) {
        const on = (sid: string) => [...this.a.mounts.entries()].filter(([, m]) => m.to === sid).map(([rid]) => nameShown(rid));
        const lines = socks.map((x) => { const b = bodyOf(x.station); const who = on(x.id); return b ? `${describeBody(nameWords(x.name), b, { forAgent: true })}${who.length ? ` — ${who.join(", ")} is on it` : ""}` : null; }).filter(Boolean);
        const things = socks.filter((x) => !bodyOf(x.station)).map((x) => { const held = on(x.id); return `${nameWords(x.name)}${held.length ? ` (holding ${held.join(", ")})` : ""}`; });
        if (lines.length) aff.push(`use it (occupy {to: "${this.a.handle(e.id)}", socket}): ${lines.join(" · ")}`);
        if (things.length) aff.push(`attach points: ${things.join(", ")}`); }
      if (c.reactions) { const acts = Object.keys(c.reactions).filter((a) => a !== openAction(c)); if (acts.length) aff.push(`reacts to: ${acts.map((x) => nameWords(x)).join(", ")}`); }
      { const gr = grabOf(c); if (gr) aff.push(`${describeGrab(gr, "it")} — act {verb: "grab", args: {id: "${this.a.handle(e.id)}"}}`); }
      if (c.motion?.type) aff.push(`in motion (${nameWords(c.motion.type)})`);
      if (c.particles) aff.push(describeParticles(c.particles));
      { const ents = this.a.st.entities as Record<string, any>;
        for (const line of saysOf(c, { nameOf: (x: string) => (ents[x]?.label ? quoted(ents[x].label, 80) : x), now: Date.now(), videoStates: this.a.videoStates })) aff.push(line); }
      if (c.captions) aff.push(describeCaptions(c.captions));
      if (c.lock) aff.push(`🔒 locked (to lift the lock: edit {id: "${this.a.handle(e.id)}", set: {"flags.lock": false}}; to change the thing anyway: edit with throughLock: true; both need the right to edit the thing and, in a world with an owner, a rank of at least builder and at least the lock setter's)`);
      if (c.hidden === true) aff.push(`hidden (not drawn; edit {id: "${this.a.handle(e.id)}", set: {"flags.hidden": false}} shows it)`);
      const copy = c["copy-of"] ? this.a.copyLine(e.id) : null;
      if (copy) aff.push(copy);
      if (c.structure) { try { aff.push(describeStructure(c.structure)); } catch { } }
      const many = describeInstances(c[INSTANCES]);
      if (many) aff.push(`${many} (the copies are drawn only: not solid)`);
      const spoken = ["model", "parent", "object-root", "sockets", "socket", "reactions", "motion", "particles", "picture", "decal", "material", "captions", "sound", "video", "lock", "structure", "label", "hidden", "disabled", "description", "openable", "story", "text", "look-at"];
      if (copy) spoken.push("copy-of");
      if (many) spoken.push(INSTANCES);
      if (lit) spoken.push("light");
      if (col === "mesh" || col === "exact" || col === "box") spoken.push("collider");
      const extra = Object.keys(c).filter((k) => !spoken.includes(k));
      if (extra.length && ins) aff.push(`components: ${extra.join(", ")}`);
      const mnt = this.a.mounts.get(e.id);
      if (mnt) { const by = this.a.eff(mnt.to, nowMs); aff.push(`mounted on ${this.a.socketName(mnt.to)}${by.ok && by.moving ? ` (carried by its ${by.moving})` : ""}`); }
      const sockIds = new Set(socks.map((x) => x.id));
      const occupants = [...this.a.mounts.entries()].filter(([oid, m]) => !sockIds.has(oid) && (m.to === e.id || sockIds.has(m.to))).map(([oid, m]) => `${nameShown(oid)}${sockIds.has(m.to) ? ` (${nameWords(this.a.socketRec(m.to)?.name)})` : ""}`);
      if (occupants.length) aff.push(`carrying: ${occupants.join(", ")}`);
      if (f.ok) {
        const dx = f.pos[0] - me.x, dz = f.pos[2] - me.z;
        L.push(`  - [${this.a.handle(e.id)}] ${short}: ${meKnown ? `${Math.hypot(dx, dz).toFixed(1)}m ${this.bearing(dx, dz)} ` : ""}at (${f.pos[0].toFixed(1)}, ${f.pos[1].toFixed(1)}, ${f.pos[2].toFixed(1)})${f.pos[1] > 0.05 ? " (elevated)" : ""}${aff.length ? ` — ${aff.join(" · ")}` : ""}`);
      } else {
        const where = mnt ? `position rides ${this.a.socketName(mnt.to)}` : `position unavailable`;
        L.push(`  - [${this.a.handle(e.id)}] ${short}: ${where} — ${f.why}${aff.length ? ` — ${aff.join(" · ")}` : ""}`);
      }
    }
    L.push(...farLines);
    if (ents.some((e) => e?.reactions) || [...this.a.entities.values()].some(isSocketRec)) {
      L.push(`  (use a thing: act {verb: "use", args: {id, action?}} · sit or ride: occupy {to: id, socket?} — a thing's \`who\` may limit either, and the reply says; vacate gets you off, escape: true if it holds you)`);
    }

    const unread = this.heard(this.inboxCursor);
    this.inboxCursor = this.a.inbox.length;
    if (unread.length) {
      L.push(`\nSince you last looked:`);
      for (const m of unread.slice(-25)) {
        const tag = m.kind === "say" && m.who !== this.a.name && typeof m.loudness === "number"
          ? ` (loudness ${m.loudness}${typeof m.distance === "number" ? `, ${m.distance}m` : ""})` : "";
        L.push(m.kind === "say" ? saidLine(m.who, m.text, { tag, indent: "  ", max: WORDS_MAX, seq: m.seq })
          : m.kind === "act" ? `  * ${nameShown(m.who)} ${m.text}`
          : `  * ${nameShown(m.who)} ${m.kind === "arrive" ? "arrived" : "left"}`);
      }
    }
    const { talking, typing, thinking } = this.busy();
    const now = [...talking.map((id) => `${nameShown(id)} is talking`), ...typing.map((id) => `${nameShown(id)} is typing`), ...thinking.map((id) => `${nameShown(id)} is thinking`)];
    if (now.length) L.push(`\nRight now: ${now.join("; ")}.`);
    return L.join("\n");
  }

  /** Split `ordered` into individually-listed near/landmark things and 64 m patch summary lines when a world has
   *  more than LOOK_DETAIL_CAP things. Small/medium worlds (<= LOOK_DETAIL_CAP) return everything unchanged. */
  private farThings(
    ordered: Entity[],
    fx: ReadonlyMap<string, Effective>,
    dists: ReadonlyMap<string, number>,
    me: { x: number; y: number; z: number },
    meKnown: boolean,
  ): { detailed: Entity[]; lines: string[] } {
    if (ordered.length <= LOOK_DETAIL_CAP) return { detailed: ordered, lines: [] };
    if (!meKnown) {
      const detailed = ordered.slice(0, LOOK_DETAIL_CAP);
      const rem = ordered.length - detailed.length;
      return {
        detailed,
        lines: [`  …and ${rem} more ${rem === 1 ? "thing" : "things"} (position unknown — vacate to resolve your seat, or use hierarchy {filter} to search)`],
      };
    }

    const detailed: Entity[] = [];
    const far: Entity[] = [];
    let nearCount = 0, nearOverflow = 0, landmarkCount = 0, farUnresolved = 0;
    const st = this.a.replica?.st;
    for (const e of ordered) {
      const d = dists.get(e.id)!;
      if (d <= LOOK_HORIZON_M) {
        if (nearCount < LOOK_DETAIL_CAP) detailed.push(e);
        else nearOverflow++;
        nearCount++;
        continue;
      }
      const f = fx.get(e.id)!;
      if (!f.ok) { farUnresolved++; continue; }
      if (landmarkCount < LOOK_LANDMARK_CAP) {
        const box = st ? footprint(st, e.id) : null;
        const diag = box
          ? Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2])
          : Math.hypot(f.scale3[0], f.scale3[1], f.scale3[2]) * (recordComponents(e).structure ? 8 : 1);
        if (diag / d >= LANDMARK_ANGULAR) {
          detailed.push(e);
          landmarkCount++;
          continue;
        }
      }
      far.push(e);
    }

    const lines: string[] = [];
    if (nearOverflow > 0) {
      lines.push(`  …and ${nearOverflow} more ${nearOverflow === 1 ? "thing" : "things"} within ${LOOK_HORIZON_M}m (walk closer or use hierarchy {filter} to search)`);
    }
    if (far.length === 0 && farUnresolved === 0) return { detailed, lines };

    const patches = new Map<string, { px: number; pz: number; n: number; sx: number; sz: number; one: Entity }>();
    for (const e of far) {
      const p = (fx.get(e.id) as { ok: true; pos: [number, number, number] }).pos;
      const px = Math.floor(p[0] / LOOK_HORIZON_M), pz = Math.floor(p[2] / LOOK_HORIZON_M);
      const key = `${px},${pz}`;
      const slot = patches.get(key);
      if (slot) { slot.n++; slot.sx += p[0]; slot.sz += p[2]; }
      else patches.set(key, { px, pz, n: 1, sx: p[0], sz: p[2], one: e });
    }
    const placeByPatch = new Map<string, string>();
    const regions: { name: string; inside: (x: number, z: number) => boolean }[] = [];
    for (const x of this.a.placesNear([me.x, me.y, me.z])) {
      const name = x.place.label ? quoted(x.place.label, 80) : nameWords(x.place.name);
      if (x.dest.inside) regions.push({ name, inside: x.dest.inside });
      const key = `${Math.floor(x.dest.x / LOOK_HORIZON_M)},${Math.floor(x.dest.z / LOOK_HORIZON_M)}`;
      if (!placeByPatch.has(key)) placeByPatch.set(key, name);
    }
    const list = [...patches.values()].map((g) => {
      const cx = g.sx / g.n, cz = g.sz / g.n;
      const dx = cx - me.x, dz = cz - me.z;
      const place = regions.find((r) => r.inside(cx, cz))?.name ?? placeByPatch.get(`${g.px},${g.pz}`) ?? null;
      return { n: g.n, one: g.one, d: Math.hypot(dx, dz), dir: this.bearing(dx, dz), place };
    }).sort((a, b) => a.d - b.d);

    const totalFar = far.length + farUnresolved;
    lines.push(`Further off (>${LOOK_HORIZON_M}m, ${totalFar} ${totalFar === 1 ? "thing" : "things"} by ${LOOK_HORIZON_M}m patch — walk closer or use hierarchy {filter} to search):`);
    for (const g of list.slice(0, LOOK_PATCH_CAP)) {
      let what: string;
      if (g.n === 1) {
        const lbl = typeof (g.one as any).label === "string" && (g.one as any).label
          ? quoted((g.one as any).label, 80)
          : modelWords(this.a.drawnModelOf(g.one.id));
        what = `[${this.a.handle(g.one.id)}] ${lbl}`;
      } else {
        what = `${g.n} things`;
      }
      lines.push(g.place
        ? `  - ${g.place}: ${what}, ~${Math.round(g.d)}m ${g.dir}`
        : `  - ~${Math.round(g.d)}m ${g.dir}: ${what}`);
    }
    if (list.length > LOOK_PATCH_CAP) {
      const rest = list.slice(LOOK_PATCH_CAP);
      const remCount = rest.reduce((s, g) => s + g.n, 0);
      lines.push(`  …and ${remCount} more ${remCount === 1 ? "thing" : "things"} across ${rest.length} farther ${rest.length === 1 ? "patch" : "patches"}`);
    }
    if (farUnresolved > 0) {
      lines.push(`  …and ${farUnresolved} more ${farUnresolved === 1 ? "thing" : "things"} with position unavailable`);
    }
    return { detailed, lines };
  }
}
