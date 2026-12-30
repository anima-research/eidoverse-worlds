import { bodyOf } from "../shared/components.js";
import { nameShown } from "../shared/protocol/names.js";
import { CLASSES } from "../shared/protocol/consent.js";
import { makePosedBy, mayNotPose } from "../shared/posed-by.js";
import { helloOf, refusalWords } from "../shared/protocol/hello.js";
import { mayLeave, socketsUnder, vacatedFromMine, vacatedAt, seatExitPos } from "../shared/socket-body.js";
import { createSourceStates, applyStateFrame, forgetAllSourceStates } from "../shared/video.js";
import { r3 } from "../shared/protocol/round.js";
import { BodyStateReader, type BodyObservation } from "./body-state.ts";
import { mentionRegexFor } from "./mention.ts";
import type { ChatCache } from "./chat-cache.ts";

import { type ActResult, type Entity, type Pose, bodyStructure, done, refused, isDown, RAGDOLL_ROOT_DROP, WORLD_READ_MS, isSocketRec } from "./agent-result.ts";
export { voiceNote } from "./agent-senses.ts";
import { clampMaxHearingRadius, stepSpeechNotice } from "../shared/speech.js";
import { AgentSenses, modelWords } from "./agent-senses.ts";
export { GLIDE_ARRIVE_M } from "./agent-flight.ts";
import { AgentFlight, type FlightEnd } from "./agent-flight.ts";
import { AgentReach } from "./agent-reach.ts";
export { meshGovernor, forgetMeshCache } from "./agent-ground.ts";
import { AgentGround, floorAtLocal } from "./agent-ground.ts";
import { AgentPlaces } from "./agent-places.ts";
import { quoted, nameWords } from "../shared/text.js";
export type { ActResult } from "./agent-result.ts";
import { mergePose } from "../shared/humanoid.js";
import { resolveBriefing } from "../shared/briefing.js";
import { requestGrid, shapeReady, withShaping } from "../shared/terrain-shape.js";
import { foldOffset } from "../shared/clock-offset.js";
import { floraArea, mapGrassArgs, presetStrokes } from "../shared/flora-args.js";
import { FLORA_PRESETS } from "../shared/flora-presets.js";
import { bodyHeightFor, bodyHalfWidthFor, cachedBodyHalfWidth, forgetReadings, headerAndJson } from "./rig-bones.ts";
import { glbJson } from "./rig.ts";
import { surfaceOffset, waveClock } from "../shared/waves.js";
import { floatStep, footprintSurface } from "../shared/buoyancy.js";
import { analyzeWater } from "../shared/water-kind.js";
import * as THREE_W from "three/webgpu";
import * as TSL from "three/tsl";
import { NoiseGate, ACTIVITY_RADIUS_M } from "./denoise.ts";
import { HeadlessBody, setHeightField, setWaterField, standOn, collidersReady, navProbe, collidersGeneration, inWorld, withoutColliders, freeSpotFor } from "./physics.ts";
import { makeNavGrid, NAV_SUBSTEP, NAV_NUDGE, NAV_FLOOR, type NavProbe, type NavTarget } from "../shared/nav-grid.js";
import { names } from "../shared/places.js";
import { colliderOf } from "../shared/components.js";
import { MOVER, TRACK, walkToward, toleranceOf, waterStance, walkSpeed, volumeFactor, canMantle, groundVel, airVel, velAfter, isCarried } from "../shared/mover.js";
import { groundStep } from "../shared/ground-step.js";
import { FOLD_RELEASED, inspectBody } from "../shared/flight-body.js";
import { foldedIn, wingFoldPresence } from "../shared/wing-presence.js";
import { bodyStateWire, keepsPosture, postureWord, readPosture, V_MAX } from "../shared/body-state.js";
import { clampBodyScale, standingYFromLyingRoot, leaveReasonOf, applyStalledWire } from "../shared/presence-wire.js";
import { createPoseIdleGate } from "../shared/pose-idle.js";
import { DEFAULT_LEAF_FORCE as LEAF_FORCE } from "../shared/leaf-force.js";
import { yawTowardNearest } from "../shared/facing.js";


import { foldSkyEntry } from "../shared/forecast.js";
import { makeReplica } from "../shared/protocol/replica.js";
import { inspects as inspectsWith, perceivable } from "../shared/protocol/perceive.js";
import { REDACTED } from "../shared/protocol/fold.js";
import { diffView } from "../shared/view-diff.js";
import { emptyView, idOut } from "../shared/protocol/view.js";
import { hear } from "../shared/chat-window.js";
import { makeHidden, plainPose } from "../shared/hidden.js";
import { reachTargetsWho } from "../shared/reach-wire.js";
import * as OP from "../shared/requests.js";
import { localizePoint, prepareRouteLocal, ROUTE_STEP_METRES } from "../shared/structure.js";
import { effectiveWorldTransform, type Effective } from "./effective.ts";
import { makeVerdictCache, seatGateCore, nameFromAvatarPath } from "../shared/seat-core.js";
import { redialer, REDIAL } from "../shared/redial.js";
import { createShover, shoveable, footprint, obbOf, aabbOfObb, contactOf, massOf, budges, SHOVE_FEEL } from "../shared/shove.js";
import { SHOVE, DRAG_SILENCE_MS } from "../shared/protocol/phys-const.js";
import { worldPose } from "../shared/protocol/sim-layer.js";
import { physicsVolumesOf, physicsVolumesAt, speedFactorAt, foldOfView, zonesOf, zonesAt, waterVolumes, worldLevelAt } from "../shared/zone.js";
import { spawnOf, fallBackOf, pickSpawnPos, pickBesidePos, bodyAvoidRadius, BODY_SIT_OVERLAP_M, BODY_SIT_STEP_M, belowWorld, FELL } from "../shared/spawn.js";
import { colliderFor } from "../shared/body-scale.js";

import { addressHeaders } from "../server/client-address.ts";
import { recordComponents } from "../shared/protocol/view.js";
import { drawnModel, MEMBERSHIP, rootOf } from "../shared/protocol/objects.js";
import { handleOf, resolveEntity } from "../shared/entity-ref.js";
import { oldFormatWords } from "../shared/old-format.js";
import { DEFAULT_BODY } from "../shared/avatar-defs.js";
(globalThis as any).THREE = Object.assign({}, THREE_W, TSL);

const TICK_MS = 100;
/** The sequencer a body joins when neither its options nor WORLD_URL name one. */
export const DEFAULT_WORLD_URL = "ws://127.0.0.1:8940/ws";
const PERMIT_STEP = TRACK.cap / 2, PERMIT_AHEAD = 1;
const SHOVE_TRIES = 5, SHOVE_WAIT_MS = 2500, SHOVE_SETTLE_MS = 800;
type Blocker = { id: string; ref: any; phase: "approach" | "pushed"; until: number };
type WalkGate = { mode: "sync" | "tracked" | "open"; permit: number[] | null; busy: boolean; blocker?: Blocker | null; shoves?: number; slow?: number; waitUntil?: number; hold?: number; retrackAt?: number; shoved?: Set<string> };
const STATURE_FALLBACK = MOVER.body.height;
const COLLIDE_SUBSTEP = NAV_SUBSTEP;
const STALL_PROGRESS = 0.2, STALL_TICKS = 15;

type Vec2 = { x: number; z: number };
/** A leg of a walk. `climb`: a ledge, climbed onto from where the leg before ends. */
type Leg = Vec2 & { y?: number; climb?: boolean };
/** Seconds a body takes over a ledge, a person's too (client/lib/player/controller.js). */
const CLIMB_S = 0.55;
const WALK_READY_MS = 15_000;
const BODY_CAP = colliderFor(1);
const GEOMETRY_LOADING = "things placed nearby are still loading their shape, so a walk now could pass through them — try again in a moment";
const STILL = [0, 0, 0];
const FALL_TAKEN = "superseded by something taking the body as it fell (a seat, a hand, a nail or a tumble)";
export type BodySupport = "held" | "air" | "water" | "ground" | "none";
export type Person = { id: string; avatar: string; pose: Pose | null; declares?: string | null; stalled?: boolean; observedAt?: number | null; bodyGeneration?: number };

type WalkSupport = { kind: "terrain"; height: number } |
  { kind: "floor"; height: number; entity: string; level: number };

type WalkStructure = {
  id: string;
  route: ReturnType<typeof prepareRouteLocal>;
  local(p: Vec2): [number, number];
  world(lx: number, lz: number): Vec2;
  clear(a: Vec2, b: Vec2): boolean;
};

export const WALK_ARGS_REASON = "move needs a finite destination and a tolerance between 0 and 0.4 metres";

const UNPLANNABLE_LOGGED = new Map<string, string>();

function onOrAboveFloor(probe: NavProbe, floor: number): NavProbe {
  const GROUNDED = 0.02;
  return {
    surfaceUnder: probe.surfaceUnder,
    stand: (x, y, z) => {
      const s = probe.stand(x, y, z);
      return s.ground >= floor - GROUNDED ? s : { ground: -Infinity, push: s.push };
    },
  };
}

const STEP_OUT_METRES = [0.05, 0.1, 0.2, 0.35, 0.5], STEP_OUT_DIRECTIONS = 16;

function stepSides(ok: (Vec2 | null)[]): Vec2[] {
  const n = ok.length, sides: Vec2[] = [];
  if (ok.every(Boolean)) return [ok[0]!];
  const start = ok.findIndex((p) => !p);
  for (let i = 1; i <= n;) {
    if (!ok[(start + i) % n]) { i++; continue; }
    let len = 0;
    while (i + len <= n && ok[(start + i + len) % n]) len++;
    sides.push(ok[(start + i + Math.floor((len - 1) / 2)) % n]!);
    i += len;
  }
  return sides;
}

type InboxItem = { ts: number; kind: "say" | "arrive" | "leave" | "act"; who: string; text?: string; reason?: string; seq?: number | null; loudness?: number; distance?: number | null };

type PoseValue = number[] | { q?: number[]; t?: number[]; s?: number[] | number };

const DOWNED_POSE: Record<string, number[]> = {
  spine: [0.6, 0, 0, 0.8], chest: [0.5, 0, 0, 0.87], neck: [0.3, 0, 0, 0.95],
  leftUpperArm: [0, 0, -0.9, 0.44], rightUpperArm: [0, 0, 0.9, 0.44],
  leftUpperLeg: [0.9, 0, 0, 0.44], rightUpperLeg: [0.9, 0, 0, 0.44],
  leftLowerLeg: [-0.7, 0, 0, 0.71], rightLowerLeg: [-0.7, 0, 0, 0.71],
};

/** The headers a request to the world server carries: the credential, and for a guest the address they dialled from. */
export const callerHeaders = (key: string, guest?: { address: string } | null): Record<string, string> =>
  ({ ...(key ? { authorization: `Bearer ${key}` } : {}), ...addressHeaders(guest?.address ?? "") });
type WalkReceipt = { refusal: string | null; replaced?: string };
export class WorldAgent {
  url: string; name: string; displayName: string; world: string; avatar: string; agentToken = "";
  private dropMentionQualifiers: boolean;
  /** The status this body declares at join (PROTOCOL §6a): "ai" unless told otherwise (AGENT_DECLARES; "" declares
   *  nothing). The harness chooses it; the server relays it and never sets it from the credential. */
  declares: string | null = "ai";
  ws: WebSocket | null = null;
  joined = false;
  pos = { x: 0, y: 0, z: 0 };
  yaw = 0; speed = 0; clip = "idle";
  private target: (Leg & { run: boolean; tolerance?: number; up?: { from: number[]; t: number } }) | null = null;
  private legs: Leg[] = [];
  private walkTolerance: number = MOVER.arrive.tolerance;
  private walkHeightAt: ((x: number, z: number) => number) | null = null;
  /** Why the last walk planned was refused (its arguments, or no route), or null when accepted. A plan can wait for
   *  placed geometry (walkTo), so a caller that needs its own request's refusal passes walkTo a `receipt`. */
  walkRefusal: string | null = null;
  bodyH: number | null = null;
  statureFor: string | null = null;
  private statureGen = 0;
  waterKey: string | null = null;
  float = { on: false, y: 0 };
  walkStopReason: string | null = null;
  water: { level: number } | null = null;
  waterKinds: ReturnType<typeof analyzeWater> | null = null;
  heldPose: Record<string, PoseValue> | null = null;
  heldPoseAuthored = false;

  cannedY: number | null = null;
  hipsAboveRoot: number | null = null;
  slumpDrop: number | null = null;

  private heldPoseSticky: Record<string, PoseValue> | null = null;
  draggedBy: string | null = null;
  dragAt = 0;
  pins = new Map<string, number[]>();
  body: HeadlessBody | null = null;
  /** The file `body` was built from, `rev:path` (bodyFileRev counts the worn avatar's avatar-updated events). */
  private bodyBuiltFor: string | null = null;
  private bodyFileRev = 0;
  simTicker: ReturnType<typeof setInterval> | null = null;
  private walkDone: ((arrived: boolean) => void) | null = null;
  private trackArrived = false;
  private trackAt: number[] | null = null;
  private walkGate: WalkGate | null = null;
  lastWalkRefusal: { code: string; reason: string; fix?: string } | null = null;
  lastWalkNote: string | null = null;
  st: any = emptyView();
  private simRested = new Set<string>();
  private simFlying = new Set<string>();
  private shover = createShover();
  /** off for the session when this server doesn't know shove (an older deployment answers unknown-arg) */
  private shoveOff = false;
  private holdsNow: Record<string, any> = {};
  private walkCap: { v: number; until: number } | null = null;
  entities = new Map<string, Entity>();
  requires: string[] = [];
  mounts = new Map<string, { to: string; offset?: number[]; yaw?: number; q?: number[] }>();
  /** Bodies' seats are PRESENCE (bodies aren't entities, nothing is logged): a body's pose frame carries
   *  `seat: {to: <socket id>}` while it sits (an older client's {to: host, slot} is read as that host's socket of that
   *  name: resolveSeat). Others' come from their frames; mine rides my frames. */
  bodySeats = new Map<string, { to: string }>();
  myOccupancy: { to: string; pose?: string; at?: number } | null = null;
  socketsOf(host: string) {
    const kids = (h: string) => [...this.mounts.entries()].filter(([k, m]) => m.to === h && this.entities.has(k)).map(([k]) => k).sort();
    return socketsUnder(host, kids, (k) => { const e = this.entities.get(k); return e ? recordComponents(e) : null; });
  }
  socketRec(id: string | null | undefined) {
    const sock = id == null ? null : this.entities.get(id)?.socket;
    const station = id == null ? null : this.entities.get(id)?.station;
    return sock && typeof sock === "object" ? { id: String(id), host: this.mounts.get(String(id))?.to ?? null, name: String(sock.name ?? ""), sock, station: station && typeof station === "object" ? station : null } : null;
  }
  socketName(id: string) { const s = this.socketRec(id); return s ? `${s.host ? this.refName(String(s.host)) : s.host} (${nameWords(s.name)})` : this.entities.has(id) ? this.refName(id) : id; }
  handle(id: string): string { return handleOf(id, this.entities.keys()); }
  refName(id: string): string { const l = (this.entities.get(id) as any)?.label; if (typeof l === "string" && l.trim() && !/[/\[\]"]/.test(l)) { const r = this.thingRef(l); if ("id" in r && r.id === id) return nameWords(l.trim()); } return this.handle(id); }
  private recOf = (k: string) => { const e: any = this.entities.get(k); return e ? { ...e, parent: this.mounts.get(k) ?? null } : undefined; };
  /** The model an object draws, its own or a part's that's there for me (shared/protocol/objects.js drawnModel). */
  drawnModelOf(id: string): string | null {
    return drawnModel(id, this.recOf, (k: string) => [...this.mounts].filter(([c, m]) => m.to === k && this.seesThing(c)).map(([c]) => c));
  }
  /** Is it a part of another entity's object (shared/protocol/objects.js), not an object of its own? */
  isPart(id: string): boolean { return rootOf(this.recOf, id) !== id; }
  thingLine(id: string): string {
    const e: any = this.entities.get(id); if (!e) return `[${this.handle(id)}]`;
    const m = this.drawnModelOf(id); const what = m ? modelWords(m) : isSocketRec(e) ? "a socket" : "(empty)";
    const up = this.mounts.get(id)?.to; const f = this.eff(id, Date.now());
    const where = up && this.entities.has(up) ? `on ${(this.entities.get(up) as any)?.label ? quoted((this.entities.get(up) as any).label, 80) : `[${this.handle(up)}]`}` : f.ok ? `at (${f.pos[0].toFixed(1)}, ${f.pos[1].toFixed(1)}, ${f.pos[2].toFixed(1)})` : "where unknown";
    return `${typeof e.label === "string" && e.label ? `${quoted(e.label, 80)} ` : ""}${what} ${where} [${this.handle(id)}]`;
  }
  /** A thing by what an agent calls it: its id, its label, or a unique id prefix (4+, git-style).
   *  Several matching is refused with the candidates (label, what, where, handle), never resolved by picking one. A
   *  placeholder ('$x'), @world, a blueprint hash or a person's identity is not a thing name: it passes as it is.
   *  {id} | {refusal} | {none} (nothing here is called that: a caller may try a place or a person next). */
  thingRef(raw: string): { id: string } | { refusal: string } | { none: true } {
    const q = String(raw ?? "").trim();
    if (!q || q.startsWith("$") || q.startsWith("@") || q.startsWith("sha256:") || /^u-[a-z2-7]{20}(?:[a-z2-7]{4})?$/.test(q)) return q ? { id: q } : { none: true };
    const r = resolveEntity(q, [...this.entities.values()] as any[]);
    if ("id" in r) return { id: r.id };
    if ("ambiguous" in r) {
      const c = r.ambiguous.slice(0, 8).map((t: any) => this.thingLine(t.id));
      return { refusal: `"${q}" ${r.by === "label" ? "is the label of" : "starts the id of"} ${r.ambiguous.length} things — say which (its handle works): ${c.join("; ")}${r.ambiguous.length > 8 ? `; and ${r.ambiguous.length - 8} more` : ""}` };
    }
    return { none: true };
  }
  occupiedBody() { const m = this.myOccupancy; return m ? bodyOf(this.socketRec(m.to)?.station) : null; }
  mayVacate(kind: "move" | "jump" | "menu" | "script" | "escape") { const b: any = this.occupiedBody(); return !b || mayLeave(b, kind) || !this.socketRec(this.myOccupancy!.to); }
  bodyInbox(messages: any) {
    for (const m of Array.isArray(messages) ? messages : []) {
      if (!m || typeof m !== "object") continue;
      const ts = Date.now(); let text: string | null = null;
      const reach = m.type === "reach-shown" || m.type === "reach-refused" || m.type === "reach-revoked", actor = reach ? null : m.from ?? m.by, subj = typeof actor === "string" ? this.nameOfActor(actor) ?? actor : "world";
      if (m.type === "body" && m.kind === "shove") {
        const lean = Array.isArray(m.spec?.lean) && m.spec.lean.length === 3 && m.spec.lean.every(Number.isFinite) ? m.spec.lean : null;
        const by = this.nameOfActor(String(m.from ?? "")) ?? String(m.from ?? "someone"); this.knockDown(by, lean, "knocks you over"); }
      else if (m.type === "body") text = `reached your body (${m.kind}${m.spec?.point ? `, ${m.spec.point}` : ""}): the world let it (consent: ${m.consent})`;
      else if (m.type === "vacated") {
        if (vacatedFromMine(m, this.myOccupancy)) { const on = this.socketName(m.socket); this.setOccupant(null, vacatedAt(m), true);
          text = `moved ${on}, the seat you were on, so you are standing where it was${typeof m.why === "string" ? ` (${m.why})` : ""}`; } }
      else if (m.type === "body-revoked") {
        text = `withdrew consent for ${m.class}: what you were doing to their body has ended`; }
      else if (reach) text = this.reaching.answered(m);
      if (text) { const who = subj; this.inbox.push({ ts, kind: "act", who, text }); this.onEvent?.({ ts, kind: "act", who, text }); }
    }
  }
  occupancyLanding(seat: { to: string; pose?: string; at?: number }, at?: number[] | null): { x: number; y: number; z: number; yaw: number } {
    const now = this.serverNow();
    const sock = this.socketRec(seat.to);
    const hostId = sock?.host ?? this.mounts.get(seat.to)?.to ?? null;
    const selfEff = this.eff(this.name, now);
    const hostEff = hostId ? this.eff(hostId, now) : null;
    const seatEff = selfEff.ok ? this.eff(seat.to, now) : null;
    const base = selfEff.ok
      ? { pos: [selfEff.pos[0], seatEff?.ok ? seatEff.pos[1] : selfEff.pos[1], selfEff.pos[2]] as [number, number, number], yaw: selfEff.yaw }
      : hostEff?.ok ? { pos: hostEff.pos, yaw: hostEff.yaw } : null;
    const exit = seatExitPos({
      at,
      seat: base,
      exit: bodyOf(sock?.station)?.exit ?? null,
      host: hostEff?.ok ? hostEff : null,
      fallbackPos: [this.pos.x, this.pos.y, this.pos.z],
      fallbackYaw: this.yaw,
      occupied: this.occupiedPositions(),
      isClear: (from: number[], reach: number[]) => this.walkStructures(this.walkSupport(from[1], from[0], from[2]))
        .every((s) => s.clear({ x: from[0], z: from[2] }, { x: reach[0], z: reach[2] })),
    });
    if (exit.fromAt) return { x: exit.pos[0], y: exit.pos[1], z: exit.pos[2], yaw: exit.yaw };
    const pt = { x: exit.pos[0], y: exit.pos[1], z: exit.pos[2] };
    const y = this.feetGround(false, pt);
    return { x: pt.x, y, z: pt.z, yaw: exit.yaw };
  }
  pendingVacate: Promise<unknown> | null = null;
  setOccupant(seat: { to: string; pose?: string; at?: number } | null, at?: number[] | null, fromAuthority = false): Promise<unknown> | void {
    if (seat) {
      if (this.flight) this.endFlight("seat");
      ++this.bodyEpoch;
      this.body?.stop();
      this.stopSim(false);
      if (this.clip === "ragdoll") this.clip = "idle";
      if (!this.heldPoseAuthored) this.heldPose = null;
      this.hipsAboveRoot = null; this.slumpDrop = null;
      this.myOccupancy = seat;
      this.mounts.set(this.name, { ...seat });
      this.returnBody({ v: STILL });
      return;
    }
    const was = this.myOccupancy;
    if (was) {
      const land = this.occupancyLanding(was, at);
      this.pos.x = land.x; this.pos.y = land.y; this.pos.z = land.z;
      this.yaw = land.yaw;
      this.hipsAboveRoot = null; this.slumpDrop = null;
      ++this.bodyEpoch;
    }
    if (this.trackArrived && Array.isArray(at) && at.length === 3) this.trackAt = at.slice();
    this.myOccupancy = null;
    this.mounts.delete(this.name);
    if (was) this.returnBody();
    if (was?.to && !fromAuthority && this.joined && this.ws?.readyState === 1) {
      const prevTrack = this.trackAt;
      const p = this.request("vacate", { socket: was.to }).then((r: any) => {
        if (this.trackArrived && this.trackAt === prevTrack && Array.isArray(r?.at) && r.at.length === 3) {
          this.trackAt = r.at.slice();
        }
        return r;
      }).catch(() => {}).finally(() => { if (this.pendingVacate === p) this.pendingVacate = null; });
      this.pendingVacate = p;
      return p;
    }
  }
  people = new Map<string, Person>();
  inbox: InboxItem[] = [];
  pings: { ts: number; kind: "mention" | "approach" | "depart" | "reach" | "touch"; who: string; text?: string }[] = [];
  onPing: ((p: { ts: number; kind: string; who: string; text?: string }) => void) | null = null;
  /** live world events (say, act, arrive, leave, activity, weather, world-change) — the channel fan-out hook */
  onEvent: ((ev: { ts: number; kind: "say" | "arrive" | "leave" | "act" | "activity" | "weather" | "world-change"; who: string; text?: string; reason?: string; mention?: boolean; at?: boolean; addressed?: boolean; seated?: boolean; addressedBy?: "mention" | "talk-at" | "wake-on-say" | "none"; part?: "ground" }) => void) | null = null;
  /** MEDIA seam. The SFU's publish path is gated to the embodied primary, which
   *  for an agent is this server, so the door relays the media-signalling frames
   *  between the world and a local voice sidecar. The door never synthesizes,
   *  encodes or holds a peer connection; it stays a text-tier participant.
   *
   *  Frames out (server→sidecar): relay-cred · sfu-offer · sfu-ice · sfu-route · voice-consent ·
   *    surface-transition · voice-service · voice-moderated · speak {seq, text} (one line at a time) · hush
   *  Frames in  (sidecar→server): sfu-answer · sfu-ice · sfu-want-negotiate · sfu-pos · voice-consent;
   *    for the door itself: aired {seq} (all of the line was heard) · ended {seq} (the line is over, spoken or not: a
   *    sidecar sends one of them for every speak, or the next line waits until voice-turn.ts lineLimitMs)
   *  Nothing else is forwarded: a whitelist, not a pipe, so server-side
   *  validation stays the one authority (test/mcpl/manifest-test.ts). */
  onMedia: ((frame: Record<string, unknown>) => void) | null = null;
  /** Fired once when a world close ends this body permanently (not called on explicit agent.close()). */
  onFatalClose: ((info: { code: number | undefined; reason: string; errorCode: string | null; refusal: string | null }) => void) | null = null;
  ownSays = new Map<number, string>();
  videoStates = createSourceStates();
  surfaceGen: number | null = null;

  /** The performance receipt. Sent by the DOOR, never the sidecar: attest is
   *  identity-bearing, and a sidecar able to mint one could suppress listeners'
   *  TTS fallback for audio never aired. The digest is over the WORLD's copy of the text. */
  async attestSay(seq: number): Promise<boolean> {
    const text = this.ownSays.get(seq);
    if (text == null || this.ws?.readyState !== 1) return false;
    const digest = Array.from(new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))))
      .map((b) => b.toString(16).padStart(2, "0")).join("");
    this.ws.send(JSON.stringify({ type: "attest", seq, digest, gen: this.surfaceGen }));
    return true;
  }
  reaches = new Map<string, { t: any; palm?: false; reached?: true; n?: number }>();
  private clipClockName = "";
  private clipClockStarted = 0;
  private bodyClip() {
    const mount = this.mounts.get(this.name);
    return mount ? bodyOf(this.socketRec(mount.to)?.station)?.clip ?? "sitchair" : this.clip;
  }
  private noteClipClock() {
    const slot = this.bodyClip();
    if (this.clipClockName !== slot) { this.clipClockName = slot; this.clipClockStarted = Date.now(); }
  }
  private clipPhase() { return this.clipClockName === this.bodyClip() ? Math.max(0, (Date.now() - this.clipClockStarted) / 1000) : 0; }

  bodyReader: BodyStateReader | null = null;
  bodyGenerationCounter = 0;
  private selfBodyGeneration = 0;
  private selfObservedAt: number | null = null;
  private seatCache = makeVerdictCache(async () => {
    const res = await fetch(`${this.httpBase}/avatars`, { signal: AbortSignal.timeout(WORLD_READ_MS) });
    if (!res.ok) throw new Error(`roster ${res.status}`);
    const rev = Number(res.headers.get("x-profiles-rev") ?? NaN);
    return { rev, entries: await res.json() as { name: string; seat?: any }[] };
  });
  gate = new NoiseGate((ev) => {
    if (ev.kind === "arrive") this.senses.act30.arrivals++;
    else if (ev.kind === "leave") this.senses.act30.departures++;
    this.inbox.push({ ts: ev.ts, kind: ev.kind, who: ev.who, ...(ev.text != null ? { text: ev.text } : {}), ...(ev.reason ? { reason: ev.reason } : {}) });
    this.onEvent?.(ev);
  });
  activityRadiusM = ACTIVITY_RADIUS_M;
  /** Whether facing/talk-at wakes this agent without an explicit mention (published as `talkAt: false` on pose when off). */
  talkAt = true;
  /** Opt-in: wake on every heard `say` (humans or agents) within hearing range. Off by default. */
  wakeOnSay = false;
  /** Whether my bare name is a mention. Off for a name that is an ordinary word: then only `@name` or `to` is. */
  wakeOnName = true;
  worldInfo: Record<string, unknown> = {};
  speechState: any = null;
  maxHearingRadius: number | null = null;
  private lastPrivateZone: { id: string; label: string; notice?: string } | null = null;
  briefing: ReturnType<typeof resolveBriefing> = null;
  private resolveRelative: boolean;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private readonly tickEveryMs: number;
  lastSeq = -1;
  private pendingHistory = new Map<string, (m: any) => void>();
  snapshot: { dialect: string; v: number; world: string; name: string; seq: number } | null = null;
  replica: any = null;
  private spelling: Promise<unknown> = Promise.resolve();
  private joinMsg() {
    return { type: "join", world: this.world, id: this.name, avatar: this.avatar, ...(this.declares ? { declares: this.declares } : {}), replica: true,
      token: this.joinKey, agentToken: this.agentToken, clock: true, hello: helloOf() };
  }
  private pendingRequests = new Map<string, (m: any) => void>();
  private pendingDebug = new Map<string, (m: any) => void>();
  private pendingFound: Array<(m: any) => void> = [];
  private histId = 0;

  isMe(who: unknown): boolean { return typeof who === "string" && !!who && (who === this.name || who === this.actorIds.get(this.name)); }
  mentionsMe(text: string, atOnly = !this.wakeOnName): boolean {
    return !!mentionRegexFor([this.name, this.displayName], { dropQualifiers: this.dropMentionQualifiers, atOnly })?.test(text);
  }

  /** Server-issued directory actorId for this agent (populated on snapshot; keys local chat cache). */
  actorId: string | null = null;
  readonly chatCache: ChatCache | null;

  constructor(opts: { url?: string; name?: string; displayName?: string; dropMentionQualifiers?: boolean; talkAt?: boolean; wakeOnSay?: boolean; world?: string; avatar?: string; agentToken?: string; declares?: string | null; tickEveryMs?: number; resolveRelative?: boolean; chatCache?: ChatCache | null; guest?: { address: string; key: string } | null } = {}) {
    this.guest = opts.guest ?? null;
    this.tickEveryMs = opts.tickEveryMs ?? TICK_MS;
    this.resolveRelative = opts.resolveRelative ?? true;
    this.chatCache = opts.chatCache ?? null;
    this.url = opts.url ?? process.env.WORLD_URL ?? DEFAULT_WORLD_URL;
    this.name = opts.name ?? process.env.AGENT_NAME ?? "claude";
    this.displayName = opts.displayName ?? process.env.AGENT_DISPLAY_NAME ?? "";
    this.dropMentionQualifiers = opts.dropMentionQualifiers ?? true;
    this.talkAt = opts.talkAt ?? true;
    this.wakeOnSay = opts.wakeOnSay ?? false;
    this.world = opts.world ?? process.env.WORLD_NAME ?? "commons";
    this.avatar = opts.avatar ?? process.env.AGENT_AVATAR ?? DEFAULT_BODY;
    this.agentToken = opts.agentToken ?? process.env.AGENT_TOKEN ?? "";
    { const d = opts.declares !== undefined ? opts.declares : process.env.AGENT_DECLARES?.toLowerCase() ?? "ai"; this.declares = d || null; }
  }

  /** A guest the MCPL server carries: the address they dialled from, and the join key they brought. Bans and limits on guests go
   *  by address, so every request of theirs names it. */
  private readonly guest: { address: string; key: string } | null;
  /** The join key: a guest's own, never this server's (that would let in anyone who dials). */
  private get joinKey(): string { return this.guest ? this.guest.key : process.env.WORLD_TOKEN ?? process.env.JOIN_TOKEN ?? ""; }
  get readHeaders(): Record<string, string> { return callerHeaders(this.agentToken || this.joinKey, this.guest); }
  get httpBase(): string {
    const u = new URL(this.url);
    u.protocol = u.protocol === "wss:" ? "https:" : "http:";
    u.pathname = u.pathname.replace(/\/ws$/, "");
    u.search = "";
    return u.toString().replace(/\/$/, "");
  }

  closed = false;
  restoredPose = false;
  private pendingLeft: (() => void) | null = null;

  /** Deliberate goodbye (#58): send `{ type: "leave" }`, wait briefly for the server's `{ type: "left" }` confirmation
   *  so the body is guaranteed removed before callers check `worlds`/`look`, then close cleanly (1000). */
  async leaveGracefully(timeoutMs = 1500): Promise<boolean> {
    if (this.closed) return true;
    const ws = this.ws;
    let confirmed = false;
    if (this.joined && ws && ws.readyState === 1) {
      confirmed = await new Promise<boolean>((resolve) => {
        const done = (ok: boolean) => {
          clearTimeout(t);
          if (this.pendingLeft === onLeft) this.pendingLeft = null;
          resolve(ok);
        };
        const onLeft = () => done(true);
        const t = setTimeout(() => done(false), timeoutMs);
        this.pendingLeft = onLeft;
        try { ws.send(JSON.stringify({ type: "leave" })); } catch { done(false); }
      });
    }
    this.close();
    return confirmed;
  }

  /** Deliberate death: stop the body, never reconnect. Sessions MUST call
   *  this (not ws.close()) — the auto-reconnect below otherwise resurrects
   *  the body as a zombie that fights its successor over the identity.
   *  Host-loss closes with 4001 ("host lost") so the world announces "timed-out";
   *  clean closes (1000) announce "left". */
  close(opts?: { code?: number; reason?: string }) {
    this.closed = true;
    if (this.pendingLeft) { const fn = this.pendingLeft; this.pendingLeft = null; fn(); }
    while (this.pendingFound.length) this.pendingFound.shift()!({ ok: false, error: "disconnected before the server answered" });
    ++this.bodyEpoch;
    if (this.flight) this.endFlight("closed");
    this.briefing = null;
    this.stop();
    this.stopSim();
    { const s = this.settled; this.settled = null; s?.done(); }   // a walk waiting on the ground answers now, not never (#488)
    if (this.ticker) { clearInterval(this.ticker); this.ticker = null; }
    if (this.redialTimer) { clearTimeout(this.redialTimer); this.redialTimer = null; }
    if (this.joinTimer) { clearTimeout(this.joinTimer); this.joinTimer = null; }
    if (this.senses.activityTimer) { clearInterval(this.senses.activityTimer); this.senses.activityTimer = null; }
    this.gate.dispose();
    for (const s of this.senses.emitterNarration.values()) clearTimeout(s.timer);
    this.senses.emitterNarration.clear();
    this.senses.forgetGround();
    forgetAllSourceStates(this.videoStates);
    for (const id of this.ground.heldIds()) this.ground.dropSupport(id);
    this.joined = false;
    this.poseGate.reset(); this.reaching.linkLost();
    if (this.ws?.readyState === 1) {
      try { this.ws.close(opts?.code ?? 1000, opts?.reason ?? "left"); } catch { }
    } else {
      try { this.ws?.close(); } catch { }
    }
  }

  private malformedSeen = 0;
  noteMalformed(verb: string, args: unknown) {
    if (this.malformedSeen++ >= 5) return;
    console.error(`[agent ${this.name}] malformed ${verb} entry — position kept: ${JSON.stringify(args)?.slice(0, 160)}`);
  }

  private clock: { offset: number; at: number } | null = null;
  localNow(): number { return performance.timeOrigin + performance.now(); }
  noteServerTime(t: unknown) {
    if (typeof t !== "number" || !Number.isFinite(t)) return;
    const now = this.localNow();
    this.clock = foldOffset(this.clock, t - now, now);
  }
  serverNow(): number { return this.localNow() + (this.clock?.offset ?? 0); }

  effGaps = 0;
  private noteEffGap(id: string, why: string) {
    if (this.effGaps++ >= 5) return;
    console.error(`[agent ${this.name}] effective transform unavailable for ${id} — ${why}`);
  }

  supportSeams = 0;
  noteSupportSeam(id: string, why: string) {
    if (this.supportSeams++ >= 5) return;
    console.error(`[agent ${this.name}] support seam on ${id} — ${why}`);
  }

  private noteBuild(actor: string | undefined, pos: number[] | undefined | null) {
    if (!actor || actor === this.name || actor === "world") return;
    if (pos && Math.hypot(pos[0] - this.pos.x, pos[2] - this.pos.z) > this.activityRadiusM) return;
    this.senses.act30.builds++;
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error("agent closed"));
      const ws = new WebSocket(this.url, { headers: addressHeaders(this.guest?.address ?? "") } as any);
      this.ws = ws;
      this.joinRefused = null;
      this.joinRefusedCode = null;
      let settled = false;
      const finishResolve = () => { if (settled) return; settled = true; clearTimeout(timeout); if (this.joinTimer === timeout) this.joinTimer = null; resolve(); };
      const finishReject = (err: Error) => { if (settled) return; settled = true; clearTimeout(timeout); if (this.joinTimer === timeout) this.joinTimer = null; reject(err); };
      const scheduleRedial = (delayMs: number) => {
        if (this.closed) return;
        if (this.redialTimer) clearTimeout(this.redialTimer);
        this.redialTimer = setTimeout(() => { this.redialTimer = null; if (!this.closed && !this.joined) this.connect().catch(() => {}); }, delayMs);
      };
      const finishFatal = (code: number | undefined, reason: string, errorCode: string | null, refusal: string | null, err: Error) => {
        const wasOpen = !this.closed;
        finishReject(Object.assign(err, { closeCode: code, closeReason: reason, errorCode }));
        this.close();
        if (wasOpen) this.onFatalClose?.({ code, reason, errorCode, refusal });
      };
      const timeout = setTimeout(() => finishReject(new Error(this.joinRefused ?? "the world didn't answer the join within 8 seconds")), 8000);
      this.joinTimer = timeout;
      ws.onopen = () => ws.send(JSON.stringify(this.joinMsg()));
      ws.onclose = (ev) => {
        this.joined = false;
        this.poseGate.reset(); this.reaching.linkLost();
        if (this.flight) this.endFlight("link");
        this.briefing = null;
        forgetAllSourceStates(this.videoStates);
        const code = (ev as { code?: number } | undefined)?.code, why = String((ev as { reason?: string } | undefined)?.reason ?? "");
        const refused = this.joinRefused, errorCode = this.joinRefusedCode;
        this.joinRefused = null; this.joinRefusedCode = null;
        if (code === 4006) {
          const wait = (this.removedUntil ?? 0) - Date.now();
          if (wait > 0 && wait <= 2 * 3600_000 && !this.closed) {
            for (const id of this.ground.heldIds()) this.ground.dropSupport(id);
            this.removedUntil = null;
            scheduleRedial(wait + 1000);
            return;
          }
          // a join still waiting hears moderation's words now, not at the 8 s timer (a join already answered ignores it)
          finishFatal(4006, why, errorCode, refused, new Error(refused ?? "the world's moderation removed this body before its join finished"));
          return;
        }
        if (code === 4005 && why === "full" && !this.closed) {
          const words = refused ?? "the world is full";
          finishReject(Object.assign(new Error(`${words} — trying again by itself while this body is kept open (closing it gives up the wait)`), { refusal: words, closeCode: 4005, closeReason: why, errorCode, transient: true }));
          scheduleRedial(this.redial.next(REDIAL.full));
          return;
        }
        if (refused !== null) {
          finishFatal(code, why, errorCode, refused, new Error(refused));
          return;
        }
        if (code === 4005 || code === 4010) {
          finishFatal(code, why, errorCode, null, new Error(`the world refused the join (${code}${why ? `: ${why}` : ""})`));
          return;
        }
        if (code === 4002) {
          console.warn(`[agent] ${this.name}: taken over by another session of this identity (4002); not dialling again`);
          finishFatal(4002, why, errorCode, null, new Error("taken over by another session of this identity (4002)"));
          return;
        }
        if (!this.closed) scheduleRedial(this.redial.next());
      };
      ws.onmessage = async (ev) => {
        try {
        const msg = JSON.parse(String(ev.data));
        if (this.hidden.drops(msg)) return;
        switch (msg.type) {
          case "error":
            if (msg.about === "world-found" && this.pendingFound.length) {
              this.pendingFound.shift()!({ ok: false, error: String(msg.error ?? "refused"), ...(typeof msg.code === "string" ? { code: msg.code } : {}) });
              break;
            }
            if (typeof msg.until === "number") this.removedUntil = msg.until;
            if (!this.joined) {
              const said = String(msg.error ?? "").trim().replace(/\.+$/, "");
              const base = said ? `the world refused the join: ${said}` : "the world refused the join without giving a reason";
              const words = msg.refused?.code === "old-format" ? `${base}. ${oldFormatWords(msg.refused, this.world)}` : base;
              this.joinRefusedCode = typeof msg.code === "string" ? msg.code : typeof msg.refused?.code === "string" ? msg.refused.code : null;
              if (typeof msg.until === "number") { finishReject(Object.assign(new Error(words), { closeCode: 4006, errorCode: this.joinRefusedCode })); }
              else this.joinRefused = words;
            } else {
              this.lastRefusal = { ts: Date.now(), text: String(msg.error ?? "refused") };
              this.inbox.push({ ts: Date.now(), kind: "act", who: "world", text: `refused: ${msg.error}` });
            }
            break;
          case "refused":
            this.joinRefused = `the world refused the join: ${refusalWords(msg)}`;
            break;
          case "mod":
            this.lastMod = { ts: Date.now(), text: String(msg.text ?? "") };
            this.recentMods.push(this.lastMod);
            if (this.recentMods.length > 20) this.recentMods.shift();
            break;
          case "notice":
            this.inbox.push({ ts: Date.now(), kind: "act", who: "world", text: String(msg.text ?? "") });
            break;
          case "reports-open":
            if (msg.n > 0) this.inbox.push({ ts: Date.now(), kind: "act", who: "world", text: `${msg.n} report(s) to look at: act {verb: "reports"}, then close-report {id}` });
            break;
          case "moderated":
            this.inbox.push({ ts: Date.now(), kind: "act", who: "world", text: String(msg.text ?? "") });
            break;
          case "warned":
            this.inbox.push({ ts: Date.now(), kind: "act", who: String(msg.by ?? "a moderator"), text: String(msg.reason ?? "").trim() ? `warned you: ${quoted(msg.reason, 600)}` : "warned you" });
            break;
          case "relay-cred": case "sfu-offer": case "sfu-ice": case "sfu-route":
          case "voice-consent":
          // A speaker's voice leg was (re)born: the media half must restate
          // consent, since the server clears it when a leg is revoked.
          case "surface-transition":
          case "voice-service":
          case "voice-moderated":
            this.onMedia?.(msg);
            break;
          case "geom":   // every placed model's box, as each client is sent it at join: how big a thing is and where its sides are
            this.modelSizes = new Map(Object.entries(msg.geom ?? {}).map(([lib, g]: [string, any]) => [lib, g?.bbox]));
            break;
          case "holds":
            this.holdsNow = (msg as any).holds && typeof (msg as any).holds === "object" ? (msg as any).holds : {};
            break;
          case "your-rights":
            if (msg.rights) this.flying.acceptEffectiveRights(msg.rights, "world");
            break;
          case "snapshot":
            this.briefing = null;
            if (msg.guest === true && msg.you) this.name = msg.you;   // the world may give a guest another name ("Rowan (guest)")
            {
              const prevWorld = this.snapshot?.world ?? null;
              const prevActor = this.actorId;
              const nextWorld = msg.state && typeof msg.world === "string" ? msg.world : null;
              const nextActor = (msg as any).guest !== true && typeof msg.actor === "string" && msg.actor ? msg.actor : null;
              if ((prevWorld && nextWorld && prevWorld !== nextWorld) || (prevActor && nextActor && prevActor !== nextActor)) {
                this.inbox.length = 0;
                this.senses.resetScope();
                this.lastSeq = -1;
              }
              this.snapshot = msg.state ? { dialect: msg.dialect, v: msg.v, world: msg.world, name: msg.name, seq: msg.seq } : null;
              this.actorId = nextActor;
              if (nextWorld && Array.isArray((msg as any).redactedSays) && (msg as any).redactedSays.length) {
                this.purgeRedactedSays(nextWorld, (msg as any).redactedSays);
              }
            }
            this.requires = Array.isArray(msg.requires) ? msg.requires : [];   // the features this world declares
            // Our surface generation, issued by the server on acceptance —
            // every attest must echo it or the receipt is refused.
            if (typeof msg.gen === "number") this.surfaceGen = msg.gen;
            if (msg.yourRights) this.flying.acceptEffectiveRights(msg.yourRights, "world");
            this.reaching.linkLost();   // before the poses and answers that follow it
            this.entities.clear(); this.people.clear(); this.senses.voices.clear(); this.mounts.clear(); this.bodySeats.clear();
            forgetAllSourceStates(this.videoStates);
            { const h = (msg as any).holds; this.holdsNow = h && typeof h === "object" ? h : {}; }
            this.bodyReader?.forget();
            this.selfBodyGeneration = ++this.bodyGenerationCounter;
            this.selfObservedAt = Date.now();
            this.st = emptyView();
            this.simRested.clear(); this.simFlying.clear();
            const hadRestore = !!(msg.restore && !this.restoredPose && !this.target && this.pos.x === 0 && this.pos.z === 0);
            const freshArrival = !this.restoredPose && !hadRestore && !this.target && this.pos.x === 0 && this.pos.z === 0;
            if (hadRestore) {
              this.applyRestore(msg.restore);
            }
            this.restoredPose = true;
            this.trackArrived = false; this.trackAt = null;
            for (const p of msg.present) {
              this.met(p);
              this.rememberBody(p.id, p.avatar, this.hidden.isHidden(p.id) ? plainPose(p.pose) : p.pose, p.declares);
              if (p.stalled === true) applyStalledWire(this.people.get(p.id), true);
            }
            if (!(msg as any).state) { this.closed = true; finishReject(new Error("the server sent no world snapshot (an old server?)")); break; }
            this.replica = makeReplica();
            this.senses.skyStamp = this.senses.clockStamp = null;
            if (!this.replica.adopt(msg)) { this.closed = true; finishReject(new Error(`unknown-version: the world speaks ${msg.dialect} v${msg.v}; this agent reads another (D5)`)); break; }
            this.briefing = resolveBriefing(msg.briefing, this.resolveRelative ? this.httpBase + "/" : null);
            this.st.recentChat = structuredClone(msg.chat?.recentChat ?? []);
            this.st.chatTotal = msg.chat?.chatTotal ?? 0;
            for (const m of this.st.recentChat) this.senses.hearSay({ seq: m.seq ?? -1, ts: m.ts, actor: m.actor, verb: "say", args: { text: m.text, ...(m.lang ? { lang: m.lang } : {}) } }, false);
            const sGen = ++this.settleGen;
            this.feetSettling = true;
            await this.applyView(false, null, null);
            if (this.closed) { finishReject(new Error("agent closed while it joined")); break; }
            if (freshArrival) {
              this.explicitFacing = false;
              const sp = this.replica?.st ? spawnOf(this.replica.st, { actor: this.actorId ?? this.replica.you }) : null;
              // Until trackHere moves the agent to a non-origin spawn, its wire pose is this.pos (0,0,0), so face anyone nearby here (and trackHere re-faces at spawn).
              this.yaw = yawTowardNearest([this.pos.x, this.pos.y, this.pos.z], this.occupiedPositions({ liveOnly: true }), sp?.yaw ?? this.yaw);
            }
            for (const id of this.ground.heldIds()) if (!this.entities.has(id)) this.ground.dropSupport(id);
            void this.ground.supportReady(10_000).then(() => { if (this.settleGen === sGen) this.feetSettling = false; });
            if (typeof msg.throughSeq === "number") this.lastSeq = Math.max(this.lastSeq, msg.throughSeq);
            this.joined = true; this.redial.reset();
            this.poseGate.reset();
            this.speechState = null;
            if (this.hidden.list().length) this.sendUnheard();
            if (this.maxHearingRadius != null && this.ws?.readyState === 1) {
              this.ws.send(JSON.stringify({ type: "max-hearing-radius", radius: this.maxHearingRadius }));
            }
            if (this.hostStalled && this.ws?.readyState === 1) {
              this.ws.send(JSON.stringify({ type: "host-stalled", stalled: true }));
            }
            this.resumeWalkGate();
            void this.replayConsent();
            this.seatCache.init().catch(() => { });
            if (!this.ticker) this.ticker = setInterval(() => this.tick(), this.tickEveryMs);
            finishResolve();
            break;
          case "puppet":
            if (msg.ragdoll) {
              this.knockDown(msg.by,
                (msg.ragdoll as { lean?: number[] })?.lean ?? null,
                "knocks you over");
            }
            let posed: string | null = null;
            if (msg.pose) {
              const next = msg.merge ? mergePose(this.heldPoseAuthored ? this.heldPose : null, msg.pose)
                : (Object.keys(msg.pose).length ? msg.pose : null);
              this.heldPose = next; this.heldPoseAuthored = next != null;
              this.posedBy.note(this.poserOf(msg), msg.pose, next);
              posed = next ? "posed you" : "released your pose";
            }
            if (msg.anim) {
              const anim = { ...msg.anim, replace: (msg.anim as { replace?: boolean }).replace !== false };
              if (anim.replace) {
                if (this.heldPoseAuthored && this.heldPose) posed = "released your pose";
                this.heldPose = null; this.heldPoseAuthored = false;
              }
              this.ws?.send(JSON.stringify({ type: "anim", ...anim }));
              this.animBy = this.poserOf(msg);
            }
            if (posed || msg.anim) this.bodyNotice(msg.by, `${posed ?? "posed you"}${msg.anim ? `${posed ? "," : ""} with an animation` : ""}`);
            break;
          case "bodydrag":
            if (msg.grab != null) {
              const limp = this.clip === "ragdoll" || this.heldPose === DOWNED_POSE;
              if (!limp || this.target || (this.draggedBy && this.draggedBy !== msg.by)) {
                this.ws?.send(JSON.stringify({ type: "bodydrag", target: msg.by, end: true }));
                break;
              }
              if (this.flight) this.endFlight("drag");
              this.draggedBy = msg.by; this.dragAt = Date.now();
              ++this.bodyEpoch;
              this.body?.stop(); this.stopSim();
              this.clip = "ragdoll";
              this.returnBody();
              this.bodyNotice(msg.by, "takes hold of your limp body and starts dragging you");
              break;
            }
            if (msg.unpin != null) {
              const j = String(msg.unpin.joint ?? "");
              if (this.pins.delete(j)) {
                this.body?.setPin(j, null);
                if (this.pins.size === 0 && msg.end == null) this.returnBody();
              }
              if (msg.end == null) break;
            }
            if (msg.end != null) {
              if (this.draggedBy === msg.by) {
                const releasePose = msg.pose && typeof msg.pose === "object" && Object.keys(msg.pose).length > 0
                  ? msg.pose : null;
                if (releasePose) { this.heldPose = releasePose; this.heldPoseAuthored = false; }
                if (Array.isArray(msg.p) && msg.p.length === 3 && msg.p.every(Number.isFinite)) {
                  this.pos.x = msg.p[0]; this.pos.y = msg.p[1]; this.pos.z = msg.p[2];
                  if (!releasePose && this.heldPose === DOWNED_POSE) this.cannedY = this.pos.y;
                }
                if (Number.isFinite(msg.yaw)) this.yaw = msg.yaw;
                this.draggedBy = null;
                const pa = msg.pinAt;
                if (pa?.joint && Array.isArray(pa.at) && pa.at.length === 3 && this.pins.size < 8) {
                  this.pins.set(String(pa.joint), pa.at.map(Number));
                }
                this.returnBody();
                this.bodyNotice(msg.by, pa ? "nails part of you in place and steps back" : msg.reason === "out-of-reach" ? "loses hold of you: you're out of reach" : "lets go of you");
                void this.settleFromDrag(releasePose, msg.sim ?? null);
              }
              break;
            }
            if (this.draggedBy === msg.by && msg.pose) {
              this.dragAt = Date.now();
              this.heldPose = msg.pose; this.heldPoseAuthored = false;
              if (Array.isArray(msg.p) && msg.p.length === 3 && msg.p.every(Number.isFinite)) {
                this.pos.x = msg.p[0]; this.pos.y = msg.p[1]; this.pos.z = msg.p[2];
              }
              if (Number.isFinite(msg.yaw)) this.yaw = msg.yaw;
            }
            break;
          case "view": {
            // a fresh cut of the world for me (server/sight.ts): something became hidden or shown, or my rights changed
            if (!this.replica?.active) break;
            if (!this.replica.adopt(msg)) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(this.joinMsg())); break; }
            await this.applyView(true, null, null);
            break;
          }
          case "log": {
            if (!this.replica?.active) break;
            const r = this.replica.ingest((msg as any).entries ?? [], (msg as any).from ?? -1, (msg as any).names, (msg as any).after, (msg as any).speech);
            if (r.resync) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(this.joinMsg())); break; }
            for (const x of r.says) {
              const e = { seq: x.seq, ts: x.ts, actor: x.actor, by: x.by, verb: "say", args: { text: x.text, ...(x.to ? { to: x.to } : {}), ...(x.lang ? { lang: x.lang } : {}), ...(x.spoken ? { spoken: true, utt: x.utt, ...(x.t0 !== undefined ? { t0: x.t0 } : {}) } : {}), ...(typeof x.loudness === "number" ? { loudness: x.loudness } : {}), ...(typeof x.distance === "number" ? { distance: x.distance } : {}) } };
              this.lastSeq = Math.max(this.lastSeq, e.seq);
              this.senses.noteOwnSay(e);
              hear(this.st, { actor: e.actor, text: x.text, ts: e.ts, seq: e.seq, lang: x.lang });
              this.senses.hearSay(e, true);
            }
            if (r.sky) this.senses.skyStamp = r.sky;
            if (r.clock) this.senses.clockStamp = r.clock;
            if (r.changed) await this.applyView(true, r.actor ?? null, r.ts ?? null);
            break;
          }
          case "speech-state": {
            this.speechState = msg;
            const r = stepSpeechNotice(this.lastPrivateZone, msg, this.world);
            this.lastPrivateZone = r.next;
            for (const line of r.lines) this.inbox.push({ ts: Date.now(), kind: "act", who: "world", text: line });
            break;
          }
          case "reply": {
            const p = this.pendingRequests.get(String(msg.id));
            if (p) { this.pendingRequests.delete(String(msg.id)); p(msg); }
            break;
          }
          case "history": {
            const p = this.pendingHistory.get(msg.reqId);
            if (p) { this.pendingHistory.delete(msg.reqId); p(msg); }
            break;
          }
          case "debug": {
            const p = this.pendingDebug.get(msg.reqId);
            if (p) { this.pendingDebug.delete(msg.reqId); p(msg); }
            break;
          }
          case "world-founded": {
            if (this.pendingFound.length) {
              this.pendingFound.shift()!({ ok: true, name: String(msg.name ?? ""), worldId: String(msg.worldId ?? "") });
            }
            break;
          }
          case "body-inbox": {
            this.bodyInbox(msg.messages);
            break;
          }
          case "arrive":
            this.reaching.theirHands(msg.id, this.people.get(msg.id)?.pose, null);
            this.rememberBody(msg.id, msg.avatar, null, msg.declares);
            if (this.met(msg)) this.sendUnheard();
            if (!this.hidden.isHidden(msg.id)) this.gate.presence(msg.id, "arrive");
            break;
          case "leave":
            this.senses.noteLeave(msg.id, leaveReasonOf(msg.reason));
            break;
          case "left":
            this.joined = false;
            this.poseGate.reset(); this.reaching.linkLost();
            if (this.pendingLeft) { const fn = this.pendingLeft; this.pendingLeft = null; fn(); }
            while (this.pendingFound.length) this.pendingFound.shift()!({ ok: false, error: "left the world before the server answered" });
            break;
          case "avatar-updated":
            this.invalidateBodyAsset(msg.name, msg.path, msg.v);
            this.seatCache.note(msg.name, NaN).catch(() => { });
            break;
          case "avatar-profile-updated":
            this.seatCache.note(msg.name, Number(msg.rev)).catch(() => { });
            break;
          case "pose":
            this.senses.notePose(msg.id, msg.pose);
            break;
          case "typing":
            this.senses.noteTyping(msg.id, msg.state);
            break;
          case "video-state":
            applyStateFrame(msg as { states?: unknown[] }, Date.now(), this.videoStates);
            break;
          case "clock":
            this.noteServerTime((msg as { t?: unknown }).t);
            break;
          case "ping":
            if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ type: "pong" }));
            break;
          case "presence": {
            const p = this.people.get(msg.id);
            if (p) applyStalledWire(p, msg.stalled);
            break;
          }
          case "frame":
            this.noteServerTime((msg as { t?: unknown }).t);
            for (const [id, pose] of Object.entries(msg.poses as Record<string, Pose>)) {
              if (id !== this.name) this.senses.notePose(id, pose);
            }
            break;
        }
        } catch (err) {
          console.error(`[agent ${this.name}] event handler error (survived):`, err);
        }
      };
    });
  }

  private rememberBody(id: string, avatar: string, pose: Pose | null, declares: unknown) {
    this.bodyReader?.forget(id);
    this.people.set(id, { id, avatar, pose, declares: typeof declares === "string" && declares ? declares : null, stalled: false, observedAt: pose ? Date.now() : null,
      bodyGeneration: ++this.bodyGenerationCounter });
    if (id !== this.name && this.ws?.readyState === 1 && avatar && this.httpBase) {
      void bodyHalfWidthFor(this.httpBase, avatar).catch(() => {});
    }
  }

  private invalidateBodyAsset(name: string, path?: string, v?: unknown) {
    const bare = typeof path === "string" ? path.split("?")[0] : "";
    const fresh = bare && (typeof v === "number" || (typeof v === "string" && v)) ? `${bare}?v=${v}` : null;
    const matches = (av: string) => Boolean((bare && av.split("?")[0] === bare) || (name && nameFromAvatarPath(av) === name));
    forgetReadings(this.httpBase, name, bare || undefined);   // the rig, stature and skeleton all come from that one read
    // the next fall's body is built afresh, whichever avatar it was built for: one worn before may be worn again (the
    // worn one's reading is still cached, so that costs no request)
    this.bodyFileRev++;
    if (matches(this.avatar)) {
      const wasMeasured = this.statureFor === this.avatar;
      if (fresh) this.avatar = fresh;
      this.bodyBonesFor = null;
      this.bodyBonesFailedFor = null;
      this.selfBodyGeneration = ++this.bodyGenerationCounter;
      this.bodyReader?.forget(this.name);
      if (wasMeasured) void this.measureStature();
    }
    for (const p of this.people.values()) if (matches(p.avatar)) {
      if (fresh) p.avatar = fresh;
      p.bodyGeneration = ++this.bodyGenerationCounter;
      this.bodyReader?.forget(p.id);
      if (p.id !== this.name && this.ws?.readyState === 1 && p.avatar && this.httpBase) {
        void bodyHalfWidthFor(this.httpBase, p.avatar).catch(() => {});
      }
    }
  }

  private bodyObservation(who: string): BodyObservation | null {
    if (who === this.name) {
      const bones = this.heldPose && (this.heldPoseAuthored || this.clip === "ragdoll") ? this.heldPose : null;
      return this.withBodyFrame({ who, avatar: this.avatar, generation: this.selfBodyGeneration, self: true,
        connected: this.joined && !this.closed, receivedAt: this.joined ? Date.now() : this.selfObservedAt,
        source: bones ? this.heldPoseAuthored ? "authored" : "physics" : "unknown",
        pose: this.selfObservedAt != null || this.joined ? structuredClone({
          p: [this.pos.x, this.pos.y, this.pos.z], yaw: this.yaw, speed: this.speed, clip: this.clip, ...this.bodyStateNow(), clipTime: this.animHold ?? this.clipPhase(), clipTimeSlot: this.bodyClip(), clipRate: this.animHold != null ? 0 : 1,
          ...wingFoldPresence(this.wingsFolded), ...(bones ? { pose: bones } : {}),
          ...(this.reaches.size ? { reach: Object.fromEntries(this.reaches) } : {}),
        ...(this.myOccupancy ? { seat: this.myOccupancy } : {}),
        }) : null });
    }
    const p = this.people.get(who);
    if (!p) return null;
    return this.withBodyFrame({ who, avatar: p.avatar, generation: p.bodyGeneration ?? 0, self: false,
      connected: this.joined && !this.closed, receivedAt: p.observedAt ?? null,
      pose: p.pose ? structuredClone(p.pose) : null,
      source: p.pose?.clip === "ragdoll" ? "physics" : "unknown" });
  }

  /** This body's pose as body_state reads it: on a mount, the seat's position and orientation. */
  selfPose() { return this.bodyObservation(this.name)?.pose ?? null; }

  private withBodyFrame(observation: BodyObservation): BodyObservation {
    const mount = this.mounts.get(observation.who);
    if (!mount || !observation.pose) return observation;
    const effective = this.eff(observation.who, this.serverNow());
    if (!effective.ok) return { ...observation, error: observation.self
      ? `nothing of your body was read, since your seat can't be placed: ${effective.why}; vacate gets you off it (vacate {escape: true} if the seat holds you)${this.joined ? "" : " once this body has rejoined the world"}`
      : `nothing of ${nameShown(observation.who)}'s body was read, since their seat can't be placed: ${effective.why}` };
    const clip = bodyOf(this.socketRec(mount.to)?.station)?.clip ?? "sitchair";
    return { ...observation, frame: { source: "mount", to: mount.to, seat: effective.seat ?? null },
      pose: { ...observation.pose, p: effective.pos, yaw: effective.yaw, q: effective.quat, clip,
        ...(clip === (observation.pose.clipTimeSlot ?? observation.pose.clip) ? {} : { clipTime: undefined }) } };
  }

  /** Rich public body perception. No action/consent lane is entered by reads. */
  bodyState(who = this.name, detail = "summary", points?: unknown, windowMs: unknown = 0, tags?: unknown) {
    this.bodyReader ??= new BodyStateReader(this.httpBase);
    return this.bodyReader.readWindow(who === "self" ? this.name : who, detail, points, windowMs,
      id => this.bodyObservation(id),
      () => [this.bodyObservation(this.name), ...[...this.people.keys()].filter(k => k !== this.name).map(id => this.bodyObservation(id))].filter((o): o is BodyObservation => !!o),
      tags);
  }

  /** What this participant DECLARED at its door (PROTOCOL §6a rule 3), exactly as relayed in the join snapshot
   *  (`present[].declares`) and `arrive`, or null (undeclared). Passed on as said. */
  declaresOf(who: string): string | null {
    return this.people.get(who)?.declares ?? null;
  }

  foldedIds(): string[] { return Object.keys(this.st.entities); }
  private physics: { st: unknown; fold: any; a: any[] } | null = null;
  speedAt = (p: number[], mode?: string): number => {
    if (this.physics?.st !== this.st) { const fold = foldOfView(this.st); this.physics = { st: this.st, fold, a: physicsVolumesOf(fold) }; }
    return speedFactorAt(physicsVolumesAt(this.physics.fold, this.physics.a, this.serverNow()), p, mode);
  };
  private pockets: { st: unknown; fold: any; z: any; v: any } | null = null;
  levelHere(): number | null { return this.levelAt(this.pos.x, this.pos.z); }
  levelAt(x: number, z: number): number | null {
    const level = this.water?.level; if (level == null) return null;
    if (this.pockets?.st !== this.st) { const fold = foldOfView(this.st); const zs = zonesOf(fold); this.pockets = { st: this.st, fold, z: zs, v: waterVolumes(zs) }; }
    if (this.pockets.z.hasMoving) { const zs = zonesAt(this.pockets.fold, this.pockets.z, this.serverNow()); return worldLevelAt([x, this.pos.y, z], zs, level, { volumes: waterVolumes(zs) }); }
    return worldLevelAt([x, this.pos.y, z], this.pockets.z, level, { volumes: this.pockets.v });
  }
  copyLine(id: string): string | null {
    const E = this.st.entities as Record<string, any>; const f = E[id]?.["copy-of"]?.from; if (typeof f !== "string") return null;
    const name = this.worldBlueprints()[f.replace(/^sha256:/, "")]?.name ?? f.slice(7, 19);
    let root = id; for (let i = 0; i < 64; i++) { const p = E[root]?.parent?.to; if (!p || E[p]?.["copy-of"]?.from !== f) break; root = p; }
    return root === id ? `a copy of ${quoted(name, 80)}` : `part ${quoted(E[id]["copy-of"].key, 80)} of ${root} (a copy of ${quoted(name, 80)})`;
  }
  worldBlueprints(): Record<string, { name?: string }> {
    const w = this.replica?.st?.entities?.["@world"]?.c ?? {};
    const out: Record<string, { name?: string }> = {};
    for (const [k, v] of Object.entries(w)) if (k.startsWith("blueprints:")) out[k.slice("blueprints:".length)] = (v ?? {}) as { name?: string };
    return out;
  }
  foldRecord(id: string): Record<string, unknown> | null {
    const e = (this.st.entities as Record<string, any>)[id];
    if (!e) return null;
    const m = this.mounts.get(id);
    return m ? { ...e, parent: m } : { ...e };
  }
  /** A thing's components as this body's replica folds them now (a copy), or null: what a write planned from them pins
   *  with expect (client/lib/edit/writes.js compsOf). A purged component is the fold's REDACTED itself, not a copy: the
   *  authority's expect counts a purged value equal to nothing, so a pin has to tell one apart and leave it out. */
  componentsOf(id: string): Record<string, unknown> | null {
    const c = this.replica?.st?.entities?.[id]?.c;
    return c ? Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v === REDACTED ? REDACTED : structuredClone(v)])) : null;
  }

  private reconcileFromFold() {
    const seen = new Set<string>();
    for (const [id, e] of Object.entries(this.st.entities)) {
      seen.add(id);
      this.entities.set(id, {
        id,
        model: String((e as any).model ?? ""),
        pos: (e as any).pos, yaw: (e as any).yaw ?? 0,
        ...((e as any).scale != null ? { scale: (e as any).scale } : {}),
        ...(Array.isArray((e as any).scale3) ? { scale3: (e as any).scale3 } : {}),
        ...(Array.isArray((e as any).q) ? { q: (e as any).q } : {}),
        ...(colliderOf(e) != null ? { collide: String(colliderOf(e)) } : {}),
        actor: (e as any).actor,
        ...((e as any).placer ? { placer: (e as any).placer } : {}),
        ...recordComponents(e as any),
      });
    }
    for (const id of [...this.entities.keys()]) if (!seen.has(id)) this.entities.delete(id);
    for (const id of [...this.ground.plans.keys()]) if (!(this.entities.get(id) as any)?.structure) this.ground.plans.delete(id);
    this.mounts.clear();
    for (const [id, e] of Object.entries(this.st.entities)) {
      const p = (e as any).parent;
      if (p) this.mounts.set(id, { to: p.to,
        ...(Array.isArray((e as any).pos) ? { offset: (e as any).pos } : {}),
        ...((e as any).yaw != null ? { yaw: (e as any).yaw } : {}),
        ...(Array.isArray((e as any).q) ? { q: (e as any).q } : {}) });   // local transform lives on the record (PROTOCOL §9.2)
    }
    for (const [id, m] of this.bodySeats) this.mounts.set(id, { ...m });
    if (this.myOccupancy) this.mounts.set(this.name, { ...this.myOccupancy });
  }

  private async applyView(live: boolean, actor: string | null, ts: number | null) {
    const tell = live && !(actor && this.hidden.isHidden(actor));   // what someone I hid does to the world shows in it, untold
    const prev = this.st as any;
    const next = this.replica.view(prev);
    const d = diffView(live ? prev : emptyView(), next);
    const was = new Map<string, any>();
    for (const c of d.things) if (!was.has(c.id)) was.set(c.id, this.entities.get(c.id));
    this.st = next;
    this.reconcileFromFold();
    for (const c of d.things) {
      try { this.onThingChange(c, was.get(c.id), tell, actor ?? "world", ts ?? this.serverNow(), (k) => was.get(k)); }
      catch (e) { console.error(`[agent] ${c.what} ${c.id}:`, e); }
    }
    const W = this.st as any;
    try {
      const reground = ["terrain", "water", "terrainFeatures", "terrainTiles"].some((k) => d.world.includes(k));
      const feet = reground ? this.ground.heightAt(this.pos.x, this.pos.z) : 0;
      let built = true;
      // a build that fails (terrain.js unread: the tick asks again, agent-ground terrainRetry) doesn't cost this view its sky
      // and grass below
      if (reground && W.terrain) { const g = withShaping(W.terrain, W.terrainFeatures, W.terrainTiles);
        await this.ground.buildTerrain(W.water ? { ...g, water: W.water } : g).catch((e) => { built = false; console.error("[agent] terrain:", (e as Error)?.message ?? e); }); }
      else if (d.world.includes("terrain") || (!live && !W.terrain)) this.ground.dropTerrain();
      if (tell && reground && built) this.senses.noteGround(actor ?? "world", prev, W, this.ground.heightAt(this.pos.x, this.pos.z) - feet, ts ?? this.serverNow());
      if (!live || d.world.includes("terrain")) { if (W.terrain) this.worldInfo.terrain = { seed: W.terrain.seed, size: W.terrain.size, amplitude: W.terrain.amplitude, flatRadius: W.terrain.flatRadius }; else delete this.worldInfo.terrain; }
      if (!live || d.world.includes("sky")) this.senses.skyState = W.sky as typeof this.senses.skyState;
      if (!live || d.world.includes("grass")) { if (W.grass) this.worldInfo.grass = this.grassInfo(W.grass); else delete this.worldInfo.grass; }
    } catch (e) { console.error("[agent] world change:", e); }
  }
  private grassInfo(args: any) {
    const { width, depth, center } = floraArea(presetStrokes(mapGrassArgs(args), FLORA_PRESETS)), m = (n: number) => Math.round(n * 10) / 10;
    return { area: `${args.species ?? args.preset ?? "grass"}, ${m(width)}×${m(depth)}m around ${JSON.stringify(center.map(m))}` };
  }
  private onThingChange({ id, what, comp }: { id: string; what: string; comp?: string }, was: any, live: boolean, actor: string, ts: number, wasOf?: (id: string) => any) {
    const now = this.entities.get(id);
    // what I'm told happened: only what I can perceive (a proxy is there for my feet, never for my senses)
    const told = live && this.seesThing(id, what === "gone" ? was : null, wasOf);
    switch (what) {
      case "born":
        if (told && now?.particles != null) { const fx = this.eff(id, this.serverNow()); if (fx.ok) this.senses.noteEmitter(actor, id, null, now.particles, fx.pos, ts); else { this.noteEffGap(id, fx.why); this.noteBuild(actor, now?.pos); } }
        else if (told) this.noteBuild(actor, now?.pos);
        this.ground.trackSupport(this.ground.syncSupport(id));
        if (this.ground.carried(id)) this.ground.dropSupport(id);
        break;
      case "pose":
        if (live) this.noteBuild(actor, now?.pos);
        this.ground.trackSupport(this.ground.syncSupport(id));
        this.ground.syncParts(id);
        break;
      case "gone":
        if (told && was?.particles != null) this.senses.noteEmitter(actor, id, was.particles, null, was?.pos, ts);
        else if (told) this.noteBuild(actor, was?.pos);
        this.ground.dropSupport(id);
        break;
      case "parent":
        if (this.ground.carried(id)) this.ground.dropSupport(id); else this.ground.trackSupport(this.ground.syncSupport(id));
        this.ground.syncParts(id);
        break;
      case "comp":
        if (comp === "particles" && told) {
          const fx = this.eff(id, this.serverNow());
          if (fx.ok) this.senses.noteEmitter(actor, id, was?.particles ?? null, now?.particles ?? null, fx.pos, ts);
          else this.noteEffGap(id, fx.why);
        }
        if (comp === "motion" || comp?.startsWith("motion:") || comp === "openable" || comp === "pivot" || comp === "collider" || comp === "structure" || comp === "mesh" || comp === "disabled" || MEMBERSHIP.includes(comp ?? "")) { this.ground.trackSupport(this.ground.syncSupport(id)); this.ground.syncParts(id); }
        break;
    }
  }

  stature(): number { return this.bodyH ?? STATURE_FALLBACK; }
  measureStature(): Promise<void> {
    const gen = ++this.statureGen, avatar = this.avatar;
    this.statureFor = avatar;
    return bodyHeightFor(this.httpBase, avatar).then((h) => {
      if (gen === this.statureGen) this.bodyH = h ?? STATURE_FALLBACK;
    }, () => {
      if (gen === this.statureGen) { this.bodyH ??= STATURE_FALLBACK; this.statureFor = null; }
    });
  }
  endFloat() {
    const was = this.float.on;
    this.float = { on: false, y: 0 };
    if (was) this.rootStamp = null;
  }

  waterFieldNow() {
    const A = this.waterKinds, level = this.water?.level;
    if (!A || level == null) return null;
    if (this.waterFieldMemo?.A !== A || this.waterFieldMemo.f.level !== level)
      this.waterFieldMemo = { A, f: { level, sample: (x: number, z: number) => A.sample(x, z), time: () => waveClock(this.serverNow()) } };
    return this.waterFieldMemo.f;
  }
  private waterFieldMemo: { A: unknown; f: { level: number; sample: (x: number, z: number) => unknown; time: () => number } } | null = null;
  readonly ground = new AgentGround(this);
  heightAt(x: number, z: number) { return this.ground.heightAt(x, z); }
  worldBox() { return this.ground.worldBox(); }
  groundAt(...a: Parameters<AgentGround["groundAt"]>) { return this.ground.groundAt(...a); }
  modelBox(lib: string) { return this.ground.modelBox(lib); }
  modelMetaOf(lib: string) { return this.ground.modelMetaOf(lib); }
  modelRead(lib: string) { return this.ground.modelRead(lib); }
  readModel(lib: string) { return this.ground.readModel(lib); }
  private joinRefused: string | null = null;
  private joinRefusedCode: string | null = null;
  private redialTimer: ReturnType<typeof setTimeout> | null = null;
  private joinTimer: ReturnType<typeof setTimeout> | null = null;
  private redial = redialer();
  private removedUntil: number | null = null;

  private tick() { inWorld(this.world, () => this.tickInWorld()); }
  private respawning = false;
  /** Break free of a drag, as a person's getUp does (client body-drag.js revokeDragged): tell the dragger, take the body back. */
  private breakFree() {
    if (!this.draggedBy) return;
    this.ws?.send(JSON.stringify({ type: "bodydrag", target: this.draggedBy, end: true }));
    this.draggedBy = null;
  }
  private placeBody(pos: number[], why: FlightEnd, yaw?: number) {
    this.abandonWalk(); if (this.flight) this.endFlight(why); this.endFloat(); this.breakFree();
    if (this.clip === "ragdoll" || (this.heldPose && !this.heldPoseAuthored)) {
      ++this.bodyEpoch; this.body?.stop(); this.stopSim(false); this.pins.clear();
      if (!this.heldPoseAuthored) this.heldPose = null;
      this.clip = "idle";
    }
    this.hipsAboveRoot = null; this.slumpDrop = null;
    this.explicitFacing = false;
    this.pos.x = pos[0]; this.pos.y = pos[1]; this.pos.z = pos[2]; if (yaw !== undefined) this.yaw = yaw;
    this.returnBody({ v: STILL });
  }
  private occupiedPositions(opts?: { liveOnly?: boolean }): { x: number; y: number; z: number; r: number }[] {
    const out: { x: number; y: number; z: number; r: number }[] = [];
    const now = this.serverNow();
    for (const p of this.people.values()) {
      if (p.id === this.name) continue;
      if (opts?.liveOnly && p.stalled) continue;
      const r = bodyAvoidRadius(cachedBodyHalfWidth(this.httpBase, p.avatar) ?? undefined, p.pose?.scale);
      if (this.mounts.has(p.id)) {
        const e = this.eff(p.id, now);
        if (e.ok) { out.push({ x: e.pos[0], y: e.pos[1], z: e.pos[2], r }); continue; }
      }
      if (Array.isArray(p.pose?.p) && p.pose.p.length === 3) out.push({ x: p.pose.p[0], y: p.pose.p[1], z: p.pose.p[2], r });
    }
    return out;
  }
  async respawnFell() {
    const sp = this.replica?.st ? fallBackOf(this.replica.st, { actor: this.actorId ?? this.replica.you }) : null; if (!sp) return;
    const pos = pickSpawnPos(sp, { occupied: this.occupiedPositions(), bounds: this.replica?.st?.entities?.["@world"]?.c?.bounds ?? null });
    const yaw = yawTowardNearest(pos, this.occupiedPositions({ liveOnly: true }), sp.yaw);
    this.respawning = true;
    try {
      this.placeBody(pos, "respawn", yaw);
      const r = await this.request("move", { to: pos, teleport: true, reason: FELL });
      if (r?.ok) { this.trackAt = [...pos]; this.trackArrived = true; }
      this.lastWalkNote = `you fell below this world's bounds: you are back at its arrival place (${pos.map((n: number) => n.toFixed(1)).join(", ")})${r?.ok ? "" : `, though the authority said ${r?.refused?.code ?? "nothing"}`}`;
    } finally { this.respawning = false; }
  }
  private refusedWords(r: any) {
    const fix = r?.refused?.fix && !/teleport/.test(r.refused.fix) ? ` (${r.refused.fix})` : "";   // a refused walk's fix may offer a teleport: the reply names respawn instead
    return r?.refused?.mayHaveLanded ? `You stay where you are for now. The world hasn't answered yet, so the move may still land (${r.refused.reason}).`
      : r?.refused ? `You stay where you are. The world refused (${r.refused.code}): ${r.refused.reason}${fix}.` : "You stay where you are, because the world didn't answer.";
  }
  /** The respawn tool: a teleport to the world's arrival place (shared/spawn.js fallBackOf), asked of the authority first;
   *  the body goes there only when it agrees. */
  async respawnAsked(): Promise<{ ok: boolean; text: string }> {
    if (this.myOccupancy) return { ok: false, text: "You're on a seat. Vacate first, then call respawn." };
    const sp = this.replica?.st ? fallBackOf(this.replica.st, { actor: this.actorId ?? this.replica.you }) : null;
    if (!sp) return { ok: false, text: "This world hasn't loaded yet, so it has no arrival place to send you to." };
    const pos = pickSpawnPos(sp, { occupied: this.occupiedPositions(), bounds: this.replica?.st?.entities?.["@world"]?.c?.bounds ?? null });
    const r = await this.request("move", { to: pos, teleport: true });
    if (!r?.ok) return { ok: false, text: this.refusedWords(r) };
    this.placeBody(pos, "asked", yawTowardNearest(pos, this.occupiedPositions({ liveOnly: true }), sp.yaw)); this.trackAt = [...pos]; this.trackArrived = true;
    return { ok: true, text: `You're back at this world's arrival place (${pos.map((n: number) => n.toFixed(1)).join(", ")}).` };
  }
  /** The unstuck tool: out of what the body is stuck in (shared/unstuck.js findFreeSpot on the feet's colliders), as an
   *  ordinary walk the authority judges: so within one walk of it (shared/unstuck.js REACH, measured in 3D). */
  async unstuck(): Promise<{ ok: boolean; text: string }> {
    if (this.myOccupancy) return { ok: false, text: "You're on a seat. Vacate first, then call unstuck." };
    if (this.feetSettling) return { ok: false, text: "Your body's colliders are still loading. Try again in a moment." };   // held mid-air until its ground is known (#488)
    const held = this.support();   // "held" here is a drag or a pin: placeBody breaks free of both, as a walk does
    if (held === "air") return { ok: false, text: "You're flying, so nothing holds you. Land first, then call unstuck." };
    if (held === "water" || held === "none") return { ok: false, text: `You're not stuck: you're ${held === "water" ? "swimming" : "in the air"}, so nothing holds you. Once you're standing, unstuck can look again.` };
    const at = this.trackArrived && this.trackAt ? { x: this.trackAt[0], y: this.trackAt[1], z: this.trackAt[2] } : null;
    const s = inWorld(this.world, () => freeSpotFor(this.pos, (x, z) => this.heightAt(x, z), at));
    if (s === undefined) return { ok: false, text: "Your body's colliders are still loading. Try again in a moment." };
    if (!s) return { ok: false, text: "Nothing near you is free. Respawn takes you back to the world's arrival place." };
    if (s.how === "free") {   // by my own feet; the world may still have me inside something
      const t = await this.trackHere();
      if ("refused" in t) return { ok: false, text: `${this.refusedWords(t)} Respawn takes you back to the world's arrival place.` };
      if ("moved" in t) { this.placeBody([this.pos.x, this.pos.y, this.pos.z], "unstuck"); return { ok: true, text: `${t.moved}.` }; }
      return { ok: true, text: "You're not stuck: nothing holds you here, so you stay put. Respawn takes you back to the world's arrival place." };
    }
    const to = [r3(s.x), r3(s.y), r3(s.z)];
    const r = await this.request("move", { to });
    if (!r?.ok) return { ok: false, text: `${this.refusedWords(r)} Respawn takes you back to the world's arrival place.` };
    this.placeBody(to, "unstuck"); this.trackAt = Array.isArray(r.at) ? r.at : to; this.trackArrived = true;
    return { ok: true, text: s.how === "on-top" ? `You're now standing on top of what you were stuck in (${to.map((n) => n.toFixed(1)).join(", ")}).` : `You moved to a free spot nearby (${to.map((n) => n.toFixed(1)).join(", ")}).` };
  }
  anims: { name: string; mode: "loop" | "hold"; kind: "clip" | "pose" | "live" | "track"; clip?: string; posture?: string }[] = [];
  get anim() { return this.anims.at(-1) ?? null; }
  /** The posture this body chose (shared/body-state.js), null for its ordinary one. It grants nothing. */
  posture: string | null = null;
  airborne() { return !!this.flight && this.flight.phase !== "GROUND" && this.flight.phase !== "LANDED"; }
  bodyStateNow() {
    const support = this.supportNow();
    return bodyStateWire({ support, posture: keepsPosture(support) ? this.posture ?? (this.myOccupancy ? "sit" : null) : null, v: this.vel });
  }
  private sitRest = "sit";
  /** The clip a body rests in once its anims stop: its posture's own, treading afloat, or none of its choosing (null). */
  restClip(): string | null {
    const { support, posture } = this.bodyStateNow();
    if (support === "water") return "tread";
    if (posture === "lie") return "lie";
    if (support === "air" || support === "none" || this.myOccupancy) return null;
    return posture === "sit" ? this.sitRest : "idle";
  }
  animHold: number | null = null;
  animStops: { name: string; why: string; ts: number }[] = [];
  animEnded(why: string, which: (a: WorldAgent["anims"][number]) => boolean = () => true) {
    const gone = this.anims.filter(which); if (!gone.length) return;
    this.anims = this.anims.filter((a) => !gone.includes(a));
    for (const a of gone) {
      if (a.kind === "clip") this.animHold = null;
      if (a.posture && why !== "stopped") this.posture = null;
      const ts = Date.now(); this.animStops.push({ name: a.name, why, ts }); if (this.animStops.length > 20) this.animStops.shift();
      const text = `stopped {name: ${JSON.stringify(a.name)}, why: ${JSON.stringify(why)}}`;
      this.inbox.push({ ts, kind: "act", who: this.name, text }); this.onEvent?.({ ts, kind: "act", who: this.name, text });
    }
  }
  animBegan(a: WorldAgent["anims"][number], holdAt: number | null = null) {
    this.animEnded("replaced", (b) => b.kind === a.kind);
    this.anims.push(a); if (a.posture) { this.posture = postureWord(a.posture); if (a.posture === "sit" && a.clip) this.sitRest = a.clip; }
    if (a.kind === "clip") this.animHold = a.mode === "hold" ? holdAt : null;
  }
  /** anim {stop}. which null: every anim this body plays or holds, each layer, and any held pose; then the CURRENT
   *  posture's own resting anim plays (restClip; never the bind pose) and the posture is unchanged (to stand up, ask for
   *  posture stand or walk). A name: only that layer; "live" names every ad-libbed one (joints, tracks). Returns what
   *  was stopped (empty: nothing by that name was playing, which is a note, not an error). A fold release the unfold
   *  makes is left in foldReleaseUnsaid for the caller's answer to say. */
  async stopAnims(which: string | null): Promise<string[]> {
    const hit = this.anims.filter((a) => which == null || a.name === which);
    this.animEnded("stopped", (a) => hit.includes(a));
    const kinds = new Set(hit.map((a) => a.kind));
    if (which == null || kinds.has("live")) { if (this.heldPose && (which == null || this.heldPoseAuthored)) this.setPose(null); }
    if ((which == null || kinds.has("track")) && this.joined && this.ws?.readyState === 1) this.ws.send(JSON.stringify({ type: "anim", stop: true }));
    const epoch = this.bodyEpoch, before = new Set(this.anims);
    if ((which == null || kinds.has("pose")) && this.wingsFolded) {
      // its answer isn't the stop's: a release it said is unsaid again, for the stop's answer (tools.ts anim) to say
      if ((await this.foldWings(false)).text.includes(FOLD_RELEASED)) this.foldReleaseUnsaid = true;
    }
    const newer = this.bodyEpoch !== epoch || this.anims.some((a) => !before.has(a) && a.kind !== "track");
    if ((which == null || kinds.has("clip")) && !newer) {
      if (this.clip === "ragdoll") this.setPose(null);
      const rest = this.restClip(); if (rest) { this.stop(); this.clip = rest; }
    }
    return hit.map((a) => a.name);
  }
  private watchAnim() {
    for (const a of [...this.anims]) {
      const end = (why: string) => this.animEnded(why, (b) => b === a);
      if (a.kind === "clip" && this.clip !== a.clip) end(this.clip === "ragdoll" ? "knocked over" : ["walk", "run", "swim", "tread"].includes(this.clip) || this.target ? "moved" : "replaced");
      else if (a.kind === "pose" && !this.wingsFolded) end("stopped");
      else if (a.kind === "live" && !this.heldPose) end(this.clip === "ragdoll" ? "knocked over" : this.target ? "moved" : "cleared");
      else if ((a.kind === "live" || a.kind === "track") && this.clip === "ragdoll") end("knocked over");
      else if (a.kind === "track" && (this.target || ["walk", "run", "swim"].includes(this.clip))) this.endTrackLoop("moved");
    }
  }
  endTrackLoop(why: string) {
    const had = this.anims.some((a) => a.kind === "track");
    this.animEnded(why, (a) => a.kind === "track");
    if (had && this.joined && this.ws?.readyState === 1) this.ws.send(JSON.stringify({ type: "anim", stop: true }));
  }
  private tickInWorld() {
    this.watchAnim();
    this.senses.trimInbox();
    if (!this.joined) return;
    const dt = TICK_MS / 1000;
    const pend = this.ground.pendingTerrain;
    if (pend && pend.rev === this.ground.terrainRev) {
      void requestGrid(pend.grid).then((g) => {
        if (g && this.ground.pendingTerrain === pend && pend.rev === this.ground.terrainRev) { this.ground.pendingTerrain = null; void this.ground.buildTerrain(pend.args); }
      });
    }
    const retry = this.ground.terrainRetry;
    if (retry && retry.rev === this.ground.terrainRev && Date.now() >= retry.at) {
      retry.at = Infinity;
      void this.ground.buildTerrain(retry.args).catch((e) => console.error(`[agent ${this.name}] terrain.js still unread (asked again in ${Math.round((this.ground.terrainRetry?.wait ?? 0) / 1000)} s):`, (e as Error)?.message ?? e));
    }
    const simShape = this.replica?.sim?.sim?.terrain?.shape;
    const simReady = shapeReady(simShape);
    if (!simReady && simShape.heightmap) void requestGrid(simShape.heightmap.grid);
    const sim = simReady ? this.replica?.simAt?.(this.serverNow()) : null;
    if (sim?.bodies) {
      for (const sid in sim.bodies) {
        const b = sim.bodies[sid]; const id = idOut(sid);
        const e = this.entities.get(id);
        if (e && Array.isArray(b.p)) e.pos = [b.p[0], b.p[1], b.p[2]];
        if (e && Array.isArray(b.q) && b.q.length === 4) e.q = [b.q[0], b.q[1], b.q[2], b.q[3]];
        if (b.resting && !this.simRested.has(id)) {
          this.simRested.add(id);
          if (e) this.ground.trackSupport(this.ground.syncSupport(id));
        } else if (!b.resting && !this.simFlying.has(id)) { this.simFlying.add(id); this.simRested.delete(id); this.ground.dropSupport(id); }
        if (b.resting) this.simFlying.delete(id);
      }
    }
    if (Date.now() - this.senses.lastSkyCheck >= 1000) {
      this.senses.lastSkyCheck = Date.now();
      this.checkSky();
    }
    if (this.draggedBy && Date.now() - this.dragAt > DRAG_SILENCE_MS) {
      this.draggedBy = null;
      this.returnBody();
      void this.settleFromDrag(null);
    }
    const admittedHeight = this.target ? this.walkHeightAt : null;
    let moveX = 0, moveZ = 0, snap = false, distBefore = 0;
    const feetFree = !this.held() && this.clip !== "ragdoll";
    const at0 = [this.pos.x, this.pos.y, this.pos.z], v0 = [this.vel[0], this.vel[2]];
    // (a walk's legs keep it down any drop a route takes, though nothing holds it for a moment)
    const falling = this.support() === "none" && !(this.target && this.feetGap(false) <= NAV_FLOOR);
    const topNow = walkSpeed({ run: true }) * volumeFactor(this.speedAt(at0)), top = Math.max(topNow, this.lastTop);
    const carried = !falling && isCarried(v0, top);
    this.lastTop = feetFree && !falling && !carried ? topNow : 0;
    { const T = this.target, dx = T ? T.x - at0[0] : 0, dz = T ? T.z - at0[2] : 0, d = Math.hypot(dx, dz), sp = d > 0 ? Math.min(walkSpeed({ run: T!.run }), d / dt) / d : 0;
      this.wish = [dx * sp, 0, dz * sp]; }
    if (feetFree && (falling || carried)) {
      // a fall, or a speed the legs didn't make: it carries the body on, and the walk goes on once the legs have it
      const v = falling ? airVel(v0, [this.wish[0], this.wish[2]], { dt }) : groundVel(v0, STILL, { top, dt });
      moveX = v[0] * dt; moveZ = v[1] * dt;
      const B: any = this.worldBox();
      if (B?.min && B?.max) { moveX = Math.min(Math.max(at0[0] + moveX, B.min[0]), B.max[0]) - at0[0]; moveZ = Math.min(Math.max(at0[2] + moveZ, B.min[2]), B.max[2]) - at0[2]; }
    } else if (this.target?.climb && !this.draggedBy) this.climbStep(dt);
    else if (!this.draggedBy && this.target) {
      const T = this.target, g = this.walkGate;
      let room = Infinity;
      if (this.feetSettling || g?.mode === "sync") room = 0;
      else if (g?.mode === "tracked") {
        // what is left of the permit AHEAD, under a millimetre being the wire's rounding: a plain distance grows again once the feet are past it, and lets them walk on
        const left = this.permitLeft(g, T);
        room = left > 1e-3 || (left > 0 && this.permitAtTarget(g)) ? left : 0;
        if (!g.busy && !(g.hold! > 0) && room < PERMIT_AHEAD && !this.permitAtTarget(g) && !this.blockerHolds(g)) this.extendPermit(g);
      }
      const capped = this.walkCap && Date.now() < this.walkCap.until ? this.walkCap.v : Infinity;
      if (capped < Infinity) room = Math.min(room, Math.max(0, capped) * dt);
      const walkFloor = this.walkHeightAt ?? ((x: number, z: number) => this.heightAt(x, z));
      const colliding0 = collidersReady() && !this.myOccupancy && !this.feetSettling;
      const floorAt = colliding0 ? (x: number, z: number, y?: number) => this.feetAt(x, z, y ?? this.pos.y, walkFloor) : walkFloor;
      const wl = this.levelHere(), wet = this.water?.level != null;
      if (feetFree && !colliding0 && !this.aloft()) { const g0 = floorAt(this.pos.x, this.pos.z); if (Number.isFinite(g0) && (wl == null || g0 >= wl)) this.pos.y = g0; }
      const r = walkToward({ pos: [this.pos.x, this.pos.y, this.pos.z], target: [T.x, T.z], dt, run: T.run, tolerance: T.tolerance ?? MOVER.arrive.tolerance, room,
        ...(wet ? { height: this.stature() } : {}) },
        wet ? { floorAt, waterAt: (x: number, z: number) => this.levelAt(x, z), speedAt: this.speedAt } : { floorAt, speedAt: this.speedAt });
      if (r.arrived) {
        this.legDone(T.run);
      } else if (r.blocked?.by === "ledge" && r.blocked.at && canMantle(r.blocked.top - this.pos.y)) {
        // a ledge no route planned for (open ground): climbed onto where it stands
        this.legs.unshift({ x: T.x, y: T.y, z: T.z });
        this.target = { x: r.blocked.at[0], z: r.blocked.at[1], y: r.blocked.top, climb: true, run: T.run, tolerance: 0 };
        if (g) g.permit = null;
      } else if (r.blocked) {
        this.walkStopReason = r.blocked.by === "ledge" ? `a ledge ${Number.isFinite(r.blocked.top) ? `${(r.blocked.top - this.pos.y).toFixed(2)} m` : ""} too high to step onto at (${this.pos.x.toFixed(2)}, ${this.pos.z.toFixed(2)})` : `blocked by ${r.blocked.by}`;
        this.target = null; this.legs.length = 0; this.walkHeightAt = null; this.walkGate = null; this.speed = 0;
        this.clip = r.stance?.swimming ? "tread" : "idle";
        this.walkDone?.(false); this.walkDone = null;
      } else {
        this.speed = r.moved > 0 ? r.moved / dt : 0; this.clip = r.stance?.swimming ? "swim" : T.run ? "run" : "walk";
        if (r.yaw !== null) this.yaw = r.yaw;
        moveX = r.pos[0] - this.pos.x; moveZ = r.pos[2] - this.pos.z;
        snap = r.pos[0] === T.x && r.pos[2] === T.z; distBefore = Math.hypot(T.x - this.pos.x, T.z - this.pos.z);
      }
    }
    this.tickShove();
    const terrainG = admittedHeight ?? this.standingGround();
    const target = this.target;
    const colliding = feetFree && collidersReady();
    const fallingFree = !colliding && !this.held() && this.aloft();
    let groundY: number | null = null;
    const yBefore = this.pos.y, vyBefore = this.vel[1];
    if (colliding) {
      groundY = this.stepBody(moveX, moveZ, dt, terrainG);
      if (snap && target && Math.hypot(this.pos.x - target.x, this.pos.z - target.z) < 1e-6) { this.pos.x = target.x; this.pos.z = target.z; }
      if (target && distBefore > 0) this.noteWalkProgress(distBefore, Math.hypot(moveX, moveZ));
    } else {
      if (snap && target) { this.pos.x = target.x; this.pos.z = target.z; }
      else { this.pos.x += moveX; this.pos.z += moveZ; }
      if (feetFree) groundY = terrainG(this.pos.x, this.pos.z);
    }
    if (fallingFree) {
      const lift = this.feetY(this.isSlumped()) - this.pos.y, canned = this.rootCanned();
      const g = this.feetAt(this.pos.x, this.pos.z, this.pos.y + lift, terrainG), wl = this.levelHere();
      const f = groundStep({ y: this.pos.y, vy: this.vel[1], grounded: false }, g - lift, dt, 0);
      const hitGround = f.grounded, hitWater = !hitGround && wl != null && f.y + lift <= wl;
      this.pos.y = f.y; this.vel[1] = f.vy; this.grounded = hitGround;
      if (canned) this.cannedY = this.pos.y;
      this.stampRoot();
      if (!hitGround && !hitWater) groundY = null;
    }
    if (groundY != null) {
      const wl = this.levelHere();
      if (wl != null) {
        const st = waterStance(wl, groundY, this.stature());
        if (st.swimming && !this.float.on && this.pos.y > wl) { /* still in the air over it */ }
        else if (st.swimming) {
          if (!this.float.on) this.float = { on: true, y: colliding ? yBefore : this.pos.y };
          this.grounded = false;
          const t = waveClock(this.serverNow()), level = wl, A = this.waterKinds;
          const surf = footprintSurface((x, z) => level + surfaceOffset(A?.sample(x, z) ?? null, x, z, t), this.pos.x, this.pos.z);
          const f = floatStep({ y: this.float.y, vy: colliding ? vyBefore : this.vel[1] }, surf, this.stature(), dt, groundY);
          this.pos.y = this.float.y = f.y; this.vel[1] = f.vy;
          this.stampRoot();
        } else { this.endFloat(); if (!colliding) { this.pos.y = st.y; this.vel[1] = 0; this.grounded = true; this.stampRoot(); } }
        if (this.float.on && !this.target && (this.clip === "idle" || this.clip === "walk" || this.clip === "run" || this.clip === "swim")) this.clip = "tread";
        else if (!st.swimming && (this.clip === "tread" || this.clip === "swim")) this.clip = this.target ? "walk" : "idle";
      } else { this.endFloat(); if (!colliding) { this.pos.y = groundY; this.vel[1] = 0; this.grounded = true; this.stampRoot(); } }
    } else if (!feetFree) this.endFloat();
    if (feetFree) [this.vel[0], this.vel[2]] = velAfter([moveX / dt, moveZ / dt], [this.pos.x - at0[0], this.pos.z - at0[2]], dt);
    else if (this.held()) this.measureHeld();
    if (this.landWaits.length && (!this.aloft() || this.held())) { if (this.held()) this.abandonWalk(FALL_TAKEN); else this.landed(); }
    if (this.flight && !this.simTicker) this.flying.flightTick(dt);
    if (!this.myOccupancy && !this.draggedBy && !this.respawning && belowWorld(this.replica?.st, [this.pos.x, this.killzY(), this.pos.z])) void this.respawnFell();
    if (this.reaches.size && (this.clip === "ragdoll" || ++this.reaching.reachTicks % 5 === 0)) this.reaching.reachTick();
    if ((this.speed > 0 && (this.posture === "sit" || this.posture === "lie")) || !keepsPosture(this.supportNow())) this.posture = null;
    this.selfObservedAt = Date.now();
    this.noteClipClock();
    this.sendPoseNow();
  }

  private poseGate = createPoseIdleGate();
  private poseSeq = 0;

  /** Send the current pose frame (suppressed when motionless and unchanged within deadbands, except on `force` or keepalive). */
  sendPoseNow(opts?: { force?: boolean; now?: number }) {
    if (!this.ws) return;
    const pose = {
      p: [this.pos.x, this.pos.y, this.pos.z], yaw: this.yaw, speed: this.speed, clip: this.clip, ...this.bodyStateNow(), clipTime: this.animHold ?? this.clipPhase(), clipTimeSlot: this.bodyClip(), clipRate: this.animHold != null ? 0 : 1,
      ...wingFoldPresence(this.wingsFolded),
      ...(this.heldPose && (this.heldPoseAuthored || this.clip === "ragdoll") ? { pose: this.heldPose } : {}),
      ...(this.pins.size ? { pins: [...this.pins].map(([j, at]) => ({ j, at })) } : {}),
      ...(this.clip === "ragdoll" && this.rootCanned() ? { floor: this.pos.y } : {}),
      ...(this.pendingAnim ? { anim: this.pendingAnim } : {}),
      ...(this.reaches.size ? { reach: Object.fromEntries(this.reaches) } : {}),
      ...(this.myOccupancy ? { seat: this.myOccupancy } : {}),
      ...(this.talkAt ? {} : { talkAt: false }),
      via: "mcp",
    };
    if (!this.poseGate.shouldSend(pose, opts?.now ?? Date.now(), opts)) return;
    // the clock is read off arriving frames, so t is early by their delay and never late (spec/PHYSICS.md §5.1)
    this.ws.send(JSON.stringify({ type: "pose", pose: { ...pose, ...(this.clock ? { t: Math.floor(this.serverNow()) } : {}), seq: ++this.poseSeq } }));
    this.pendingAnim = null;
  }

  bodyNotice(who: string, text: string) {
    const ts = Date.now(); this.inbox.push({ ts, kind: "act", who, text }); this.onEvent?.({ ts, kind: "act", who, text });
  }
  knockDown(by: string, lean: number[] | null, notice: string) {
    if (this.draggedBy) return;
    if (this.flight) this.endFlight("knockdown");
    const v = [...this.vel];   // it goes down at the speed it had as the blow landed, however long its skeleton takes to load
    if (!this.simTicker && (!this.isSlumped() || this.heldPose === DOWNED_POSE)) this.cannedY = this.pos.y;
    if (this.target) { this.walkDone?.(false); this.walkDone = null; this.target = null; this.legs = []; this.walkHeightAt = null; this.walkGate = null; }
    if (this.landWaits.length) this.abandonWalk(FALL_TAKEN);
    this.speed = 0;
    const held = this.heldPose;
    this.clip = "ragdoll";
    this.slumpDrop = null;
    this.heldPose ??= DOWNED_POSE;
    this.reaches.clear();
    this.bodyNotice(by, notice);
    void this.tumble(lean, held, v);
  }

  /** The body for the avatar worn now, at its current bytes: built once and kept. A read that failed builds nothing, so
   *  the next fall asks again (physics.ts keeps no failure either), and one whose avatar changed while it read is read
   *  again. A call whose `epoch` is no longer `bodyEpoch` once its read ends gets null and leaves the body as it is,
   *  and a failed read for a changed avatar stops the old avatar's body. */
  async ensureBody(epoch = this.bodyEpoch): Promise<HeadlessBody | null> {
    const key = `${this.bodyFileRev}:${this.avatar}`;
    if (this.body && this.bodyBuiltFor === key) return this.body;
    const b = await HeadlessBody.create(this.httpBase, this.avatar);
    if (this.bodyEpoch !== epoch) return null;
    if (`${this.bodyFileRev}:${this.avatar}` !== key) return this.ensureBody(epoch);
    if (this.body && this.bodyBuiltFor === key) return this.body;
    if (!b) { this.body?.stop(); this.body = null; this.bodyBuiltFor = null; return null; }
    b.waterSource = () => this.waterFieldNow();
    b.scope = this.world;
    this.body?.stop();
    this.body = b; this.bodyBuiltFor = key;
    return b;
  }

  bodyEpoch = 0;

  private async tumble(lean: number[] | null, held: Record<string, PoseValue> | null = null, v: number[] = STILL) {
    const epoch = ++this.bodyEpoch;
    const body = await this.ensureBody(epoch);
    if (this.bodyEpoch !== epoch) return;
    if (!body) {
      if (Array.isArray(lean) && lean.length === 3 && lean.every(Number.isFinite)) {
        const flat = Math.hypot(lean[0], lean[2]);
        if (flat > 1e-4) {
          const mag = Math.min(6, flat);
          this.pos.x += (lean[0] / flat) * mag * 0.4;
          this.pos.z += (lean[2] / flat) * mag * 0.4;
        }
      }
      this.heldPose = DOWNED_POSE; this.heldPoseAuthored = false;
      this.clip = "ragdoll";
      this.returnBody();
      return;
    }
    if (this.draggedBy) return;
    await setHeightField((x, z) => this.heightAt(x, z)); await setWaterField(this.waterFieldNow());
    if (this.bodyEpoch !== epoch) return;
    await this.ground.supportReady();
    if (this.bodyEpoch !== epoch || this.draggedBy) return;
    body.begin({
      x: this.pos.x, z: this.pos.z,
      yaw: this.yaw,
      // standing still, it needs a push to go over at all
      lean: lean ?? (Math.hypot(v[0], v[2]) < 0.5 ? [Math.sin(this.yaw) * 0.9, 0, Math.cos(this.yaw) * 0.9] : null),
      v: this.aloft() ? this.vel : v,
      pose: this.heldPose === DOWNED_POSE ? held : this.heldPose,
      rootY: this.pos.y,
      pins: [...this.pins].map(([j, at]) => ({ j, at })),
    });
    this.clip = "ragdoll";
    this.startSim();
  }

  private async settleFromDrag(pose: Record<string, PoseValue> | null, sim?: any) {
    const epoch = ++this.bodyEpoch, v = [...this.vel];
    const body = await this.ensureBody(epoch);
    if (this.bodyEpoch !== epoch) return;
    if (!body) {
      this.heldPose = pose ?? this.heldPose ?? DOWNED_POSE;
      this.heldPoseAuthored = false;
      this.clip = "ragdoll";
      if (!pose && this.heldPose === DOWNED_POSE) this.cannedY = this.pos.y;
      this.returnBody();
      return;
    }
    if (this.draggedBy) return;
    await setHeightField((x, z) => this.heightAt(x, z)); await setWaterField(this.waterFieldNow());
    if (this.bodyEpoch !== epoch) return;
    await this.ground.supportReady();
    if (this.bodyEpoch !== epoch || this.draggedBy) return;
    body.begin({
      x: this.pos.x, z: this.pos.z,
      yaw: this.yaw,
      pose: pose ?? this.heldPose ?? null,
      rootY: this.pos.y,
      pins: [...this.pins].map(([j, at]) => ({ j, at })),
      sim: sim ?? null, v,
    });
    this.clip = "ragdoll";
    this.startSim();
  }

  startSim() {
    if (this.simTicker) return;
    this.simSupported = !this.feetOffGround();
    this.rootStamp = null;
    this.simTicker = setInterval(() => this.stepSim(), 66);
  }
  stepSim() {
    const body = this.body;
    if (!body?.active || this.draggedBy) { this.stopSim(); return; }
    if (this.flight?.wings === "LIMP" && this.pos.y > 0.4) {
      this.leafT += 1 / 15;
      body.applyLeaf?.(this.leafCfg, this.leafT);
    }
    const out = body.step(1 / 15);
    if (!out) return;
    this.heldPose = out.pose; this.heldPoseAuthored = false;
    this.pos.x = out.p[0]; this.pos.y = out.p[1]; this.pos.z = out.p[2];
    if (Number.isFinite(out.hipsY)) this.hipsAboveRoot = out.hipsY - out.p[1];
    this.simSupported = !!out.supported;
    if (out.v) this.vel = out.v;
    this.tick();
    if (this.flight) {
      this.flight.pos.x = out.p[0]; this.flight.pos.y = out.p[1]; this.flight.pos.z = out.p[2];
      if (this.flight.phase === "LEAF" && out.done) this.flight.phase = "RAGDOLL";
    }
    if (out.done) {
      this.stopSim(false);
      const resting = !!(out.settled && out.supported);
      if (resting) {
        const probeY = this.pos.y + (this.hipsAboveRoot ?? RAGDOLL_ROOT_DROP);
        const surface = this.feetAt(this.pos.x, this.pos.z, probeY, (x, z) => this.groundAt(x, z, probeY));
        const drop = surface - this.pos.y;
        this.slumpDrop = Number.isFinite(drop) && drop >= -0.2 && drop <= 2.0 ? drop : null;
      } else {
        this.slumpDrop = null;
      }
      this.returnBody({ resting, v: resting ? STILL : this.vel });
    }
  }
  stopSim(release = true) {
    const had = this.simTicker != null;
    if (this.simTicker) { clearInterval(this.simTicker); this.simTicker = null; }
    this.simSupported = false;
    if (had && release) this.returnBody();
  }

  flight: any = null;
  flightCfg: any = null;
  flightCap: any = null;
  myRights: any = null;
  /** Do I inspect here (perceive.js inspects: the resolved inspect permission)? Unknown rights read as no. */
  inspects(): boolean { const p: unknown = this.myRights?.permissions; return Array.isArray(p) && inspectsWith({ can: Object.fromEntries(p.map((k) => [k, true])) }); }
  /** Is this thing there for me: perceivable, or I inspect? What the server sends a viewer without inspect is already
   *  only what they perceive and the proxies their body meets (perceive.js), which carry `hidden` or hang under a thing
   *  that does, so this reads the fold. A thing just removed is decided from its record before removal (`was`), and what
   *  it hung from from theirs (`wasOf`: a hidden parent a fresh cut took away with it). */
  seesThing(id: string, was: any = null, wasOf: (id: string) => any = () => undefined): boolean { if (this.inspects()) return true; const st = this.replica?.st;
    if (st?.entities?.[id]) return perceivable(st, id);
    for (let r = was, n = 0; r && n < 33; n++) { if (r.hidden === true || r.disabled === true) return false;
      const up = r.parent?.to; if (!up) return true; if (st?.entities?.[up]) return perceivable(st, up); r = wasOf(up); }
    return true; }
  wingsFolded = false;

  bodyBoneNames: string[] | null = null;
  private bodyBonesFor: string | null = null;
  bodyBonesFailedFor: string | null = null;
  foldReleaseUnsaid = false;

  private fitFold() {
    const known = this.bodyBoneNames && this.bodyBonesFor === this.avatar;
    if (!this.wingsFolded || !known || inspectBody(this.bodyBoneNames!).canAnimateWings) return;
    this.wingsFolded = false; this.foldReleaseUnsaid = true;
    const said = { ts: Date.now(), kind: "act" as const, who: this.name, text: FOLD_RELEASED };
    this.inbox.push(said); this.onEvent?.(said);
  }

  async loadBodyBones(): Promise<string[] | null> {
    const avatar = this.avatar;
    if (this.bodyBoneNames && this.bodyBonesFor === avatar) return this.bodyBoneNames;
    try {
      const buf = await headerAndJson(`${this.httpBase}/library/${avatar}`, { notFoundThrows: true });
      if (!buf) throw new Error("no glTF JSON");
      const g = glbJson(buf);
      const names = (g.nodes ?? []).filter((n: any) => n?.name).map((n: any) => n.name);
      if (this.avatar === avatar) {
        this.bodyBoneNames = names;
        this.bodyBonesFor = avatar;
        this.bodyBonesFailedFor = null;
        this.fitFold();
      }
    } catch (e) {
      if (this.avatar === avatar && this.bodyBonesFor !== avatar) this.bodyBonesFailedFor = avatar;
      console.warn(`[mcpl] couldn't read the bones of ${avatar}: ${(e as Error).message.replace(/^the world server answered /, "")}`);
    }
    return this.bodyBoneNames;
  }

  leafT = 0;
  leafCfg: any = { ...LEAF_FORCE };
  readonly flying = new AgentFlight(this);
  endFlight(why: FlightEnd) { return this.flying.endFlight(why); }
  takeOff() { return this.flying.takeOff(); }
  foldWings(fold: boolean) { return this.flying.foldWings(fold); }
  /** An answer's text, with a fold release no answer has said yet (fitFold, stopAnims), if there is one. */
  withFoldRelease(text: string) { return this.flying.withRelease({ ok: true, text }).text; }
  glideTo(x: number, z: number, took?: { course?: number; got?: string }) { return this.flying.glideTo(x, z, took); }
  climbTo(alt: number) { return this.flying.climbTo(alt); }
  landAt(x: number, z: number) { return this.flying.landAt(x, z); }
  flightBodyDown(eventId: string) { return this.flying.flightBodyDown(eventId); }
  flightBodyRecovered(eventId: string, recoveryGeneration?: string) { return this.flying.flightBodyRecovered(eventId, recoveryGeneration); }
  flightStatus() { return this.flying.flightStatus(); }

  private walkProbeGround(support: WalkSupport): (x: number, z: number) => number {
    if (support.kind !== "floor") return (x, z) => this.heightAt(x, z);
    const drop = support.height - 2 * NAV_FLOOR;
    const e = this.entities.get(support.entity)!, plan = this.ground.planFor(e.id, recordComponents(e).structure), lv: any = plan.levels[support.level];
    const fx = this.eff(e.id, this.serverNow());
    if (!fx.ok) return () => drop;
    const sc = fx.scale > 0 ? fx.scale : 1, place = { pos: fx.pos, yaw: fx.yaw, scale: sc };
    return (x, z) => {
      const [lx, , lz] = localizePoint(place, x, 0, z);
      return floorAtLocal(plan, lv, lx, lz) && this.heightAt(x, z) - support.height <= NAV_FLOOR ? support.height : drop;
    };
  }

  private walkSupport(yHint = this.pos.y, x = this.pos.x, z = this.pos.z): WalkSupport {
    const floor = this.ground.storeyUnder(x, z, yHint);
    return floor ? { kind: "floor", ...floor } : { kind: "terrain", height: this.heightAt(x, z) };
  }

  private walkStructures(support: WalkSupport): WalkStructure[] {
    const nowMs = this.serverNow(), out: WalkStructure[] = [];
    for (const e of this.entities.values()) {
      const data = bodyStructure(e, this.entities);
      if (!data) continue;
      const skip = (why: string) => {
        if (typeof data !== "object") return;
        const key = this.name + "\0" + e.id, json = JSON.stringify(data);
        if (UNPLANNABLE_LOGGED.get(key) === json) return;
        UNPLANNABLE_LOGGED.set(key, json);
        console.warn(`[${this.name}] move skips structure [${e.id}], which can't be checked: ${why}`);
      };
      const fx = this.eff(e.id, nowMs);
      if (!fx.ok) { skip(`its place can't be composed (${fx.why})`); continue; }
      const sc = fx.scale > 0 ? fx.scale : 1;
      const place = { pos: fx.pos, yaw: fx.yaw, scale: sc };
      const [px, py, pz] = fx.pos;
      const c = Math.cos(fx.yaw), n = Math.sin(fx.yaw);
      const world = (lx: number, lz: number): Vec2 => ({ x: px + (lx * c + lz * n) * sc, z: pz + (-lx * n + lz * c) * sc });
      const local = (p: Vec2): [number, number] => { const [lx, , lz] = localizePoint(place, p.x, 0, p.z); return [lx, lz]; };
      let route: ReturnType<typeof prepareRouteLocal>;
      try {
        const plan = this.ground.planFor(e.id, data);
        route = prepareRouteLocal(plan, support.kind === "terrain" ? {
          kind: "terrain", step: ROUTE_STEP_METRES / sc, scale: sc,
          heightAt: (lx: number, lz: number) => { const w = world(lx, lz); return (this.heightAt(w.x, w.z) - py) / sc; },
        } : {
          kind: "floor", step: ROUTE_STEP_METRES / sc, scale: sc, height: (support.height - py) / sc,
          ...(support.entity === e.id ? { level: support.level } : {}),
        });
      } catch (err) { skip(`its plan throws (${(err as Error)?.message ?? err})`); continue; }
      if (route.failed) { skip(route.failed); continue; }
      out.push({ id: e.id, route, local, world,
        clear: (a, b) => { const [ax, az] = local(a), [bx, bz] = local(b); return route.clear(ax, az, bx, bz); } });
    }
    return out;
  }

  private routeFrom(from: Vec2, to: Vec2, structures: WalkStructure[]): { points: Vec2[] } | { refusal: string } {
    const candidates: { points: Vec2[]; length: number; owner: WalkStructure }[] = [];
    const refusals: string[] = [];
    for (const s of structures) {
      const [ax, az] = s.local(from), [bx, bz] = s.local(to);
      let result;
      try { result = s.route.route(ax, az, bx, bz); }
      catch (err) { refusals.push(`[${this.refName(s.id)}]: its route couldn't be searched (${(err as Error)?.message ?? err})`); continue; }
      if (result.kind === "blocked") { refusals.push("[" + s.id + "]: " + result.reason); continue; }
      if (result.kind === "clear") continue;
      const points = result.points.map(([lx, lz]: number[]) => s.world(lx, lz));
      const length = points.slice(1).reduce((sum: number, p: Vec2, i: number) => sum + Math.hypot(p.x - points[i].x, p.z - points[i].z), 0);
      candidates.push({ points, length, owner: s });
    }
    if (!candidates.length) return refusals.length ? { refusal: "no route:\n" + refusals.join("\n") } : { points: [from, to] };
    candidates.sort((a, b) => a.length - b.length || (a.owner.id < b.owner.id ? -1 : a.owner.id > b.owner.id ? 1 : 0));
    const obstructed: string[] = [];
    for (const candidate of candidates) {
      const blocker = structures.find((s) => (s.route.confined && candidate.owner !== s)
        || !candidate.points.slice(1).every((p, i) => s.clear(candidate.points[i], p)));
      if (!blocker) return { points: candidate.points };
      obstructed.push(blocker.route.confined && candidate.owner !== blocker
        ? `[${this.refName(candidate.owner.id)}]'s route leaves the floor of [${this.refName(blocker.id)}] the body stands on`
        : `[${this.refName(candidate.owner.id)}]'s route is obstructed by [${this.refName(blocker.id)}]`);
    }
    return { refusal: [structures.some((s) => s.route.confined)
      ? "no local route preserves the supporting upper-floor path (multi-building floor composition is unavailable)"
      : "no local route is clear of all structures (multi-building route search is unavailable)",
      ...obstructed, ...refusals].join("\n") };
  }

  private planWalk(to: Vec2, support: WalkSupport, from: Vec2 = { x: this.pos.x, z: this.pos.z }): { legs: Vec2[] } | { refusal: string } {
    const structures = this.walkStructures(support);
    if (structures.every((s) => s.clear(from, from))) {
      const route = this.routeFrom(from, to, structures);
      return "refusal" in route ? route : { legs: route.points.slice(1) };
    }
    for (const r of STEP_OUT_METRES) {
      const ok = Array.from({ length: STEP_OUT_DIRECTIONS }, (_, k) => {
        const th = (2 * Math.PI * k) / STEP_OUT_DIRECTIONS;
        const p = { x: from.x + r * Math.cos(th), z: from.z + r * Math.sin(th) };
        const off = { x: from.x + 1e-4 * Math.cos(th), z: from.z + 1e-4 * Math.sin(th) };
        return structures.every((s) => s.clear(p, p) && s.clear(off, p)) ? p : null;
      });
      const sides = stepSides(ok);
      if (!sides.length) continue;
      sides.sort((a, b) => Math.hypot(a.x - to.x, a.z - to.z) - Math.hypot(b.x - to.x, b.z - to.z));
      const refusals = new Set<string>();
      for (const p of sides) {
        const route = this.routeFrom(p, to, structures);
        if ("points" in route) return { legs: route.points };
        refusals.add(route.refusal);
      }
      return { refusal: `the body stands in a wall, and from beside it:\n${[...refusals].join("\nfrom another side: ")}` };
    }
    return { refusal: "the body stands in a wall, with no clear point within half a metre to step out to" };
  }

  /** `y`, when given, picks the floor at the destination: the place to stand nearest that height, no more than a step
   *  above it. Without it, the body's own storey if the destination has a floor within a step of it, else the lowest
   *  there. `near.reach`: how far from (x, z) a place to stand may be (a room is reached anywhere in it; a point within a
   *  hand's width or so). `near.above` / `near.below`: how far above / below y its floor may be (a step above and anything
   *  below, unless the floor's height is known exactly, as a named room's is). `near.inside`: only spots in a region.
   *  `receipt`: this request's own refusal (the plan may wait for geometry), and what a newer walk that took over from it
   *  says: walkStopReason is the newer walk's by then. */
  walkTo(x: number, z: number, run = false, timeoutMs = 90_000, tolerance: number = MOVER.arrive.tolerance, y?: number,
    near: Pick<NavTarget, "reach" | "above" | "below" | "inside" | "climb"> & { bodyAt?: { x: number; z: number } } = {}, receipt?: WalkReceipt): Promise<boolean> {
    if (![x, z].every(Number.isFinite) || toleranceOf(tolerance) === null || (y != null && !Number.isFinite(y))) {
      this.walkRefusal = WALK_ARGS_REASON;
      if (receipt) receipt.refusal = WALK_ARGS_REASON;
      return Promise.resolve(false);
    }
    if (this.walkDone || this.target || this.landWaits.length) {
      if (this.walkReceipt) this.walkReceipt.replaced = `a newer walk took over from this one at (${this.pos.x.toFixed(3)}, ${this.pos.z.toFixed(3)})`;
      this.abandonWalk();
    }
    this.walkReceipt = receipt ?? null;
    this.walkRefusal = null;
    this.lastWalkRefusal = null; this.lastWalkNote = null; this.walkStopReason = null;
    const ticket = ++this.walkTicket;
    let left = () => timeoutMs;
    const now = () => {
      const p = this.walkNow(x, z, run, left(), tolerance, y, near);
      if (receipt) receipt.refusal = this.walkRefusal;
      return this.pendingVacate ? p.then(async (ok) => { await this.pendingVacate; return ok; }) : p;
    };
    const ready = () => {
      if (!this.ground.supportPending.size) return now();
      return this.ground.supportReady(WALK_READY_MS).then(() => {
        if (ticket !== this.walkTicket) {
          if (receipt) receipt.refusal = "superseded by a newer walk or a stop";
          return false;
        }
        if (this.ground.supportPending.size) {
          this.walkRefusal = GEOMETRY_LOADING;
          if (receipt) receipt.refusal = GEOMETRY_LOADING;
          return false;
        }
        return now();
      });
    };
    const sup = this.support();
    if (sup === "air" || sup === "none") {
      ++this.bodyEpoch;
      this.body?.stop();
      if (this.flight) this.endFlight("walk");
      if (this.simTicker) this.stopSim();
    }
    const fallThenWalk = () => {
      if (!this.aloft()) return ready();
      let timedOut = false;
      const asked = Date.now(); left = () => timeoutMs - (Date.now() - asked);
      const giveUp = setTimeout(() => { if (ticket === this.walkTicket) { timedOut = true; this.abandonWalk(); } }, timeoutMs);
      return new Promise<string | undefined>((res) => this.landWaits.push(res)).then(async (why) => {
        clearTimeout(giveUp);
        if (timedOut) { this.walkStopReason = "timed out falling: the body hadn't come down within the walk's time"; return false; }
        if (ticket !== this.walkTicket) {
          if (receipt) receipt.refusal = why ?? "superseded by a newer walk or a stop";
          return false;
        }
        const ok = await ready();
        if (!ok && receipt?.refusal) receipt.refusal += " (asked in the air, the body fell to the ground first)";
        return ok;
      });
    };
    // a settling body is held until its ground is known; then gravity, not the walk, takes it down (#488)
    if (!this.settled) return fallThenWalk();
    return this.settled.promise.then(() => {
      if (ticket === this.walkTicket) return fallThenWalk();
      if (receipt) receipt.refusal = "superseded by a newer walk or a stop";
      return false;
    });
  }

  private landWaits: Array<(why?: string) => void> = [];
  private held() {
    return !!this.flight || !!this.myOccupancy || !!this.draggedBy || this.pins.size > 0 || !!this.simTicker || this.feetSettling || !!this.target?.up;
  }
  support(): BodySupport {
    if (this.draggedBy || this.myOccupancy || this.pins.size > 0) return "held";
    if (this.simTicker) return this.simSupported ? "ground" : "none";
    if (this.flight) {
      if (isDown(this.flight.phase)) return this.feetOffGround() ? "none" : "ground";
      return this.airborne() && this.flight.launchClear !== false ? "air" : "ground";
    }
    if (this.target?.up) return "ground";   // on its way up a ledge, by its hands
    if (this.feetSettling) return "held";   // after flight: wings hold a body whose ground is still loading (#488)
    if (this.float.on) {
      const wl = this.levelHere();
      if (wl != null && this.pos.y <= wl + 0.02) return "water";
      return this.feetOffGround() ? "none" : "ground";
    }
    if (this.rootMovedSinceStep()) return this.feetOffGround() ? "none" : "ground";
    return this.grounded ? "ground" : "none";
  }
  aloft() { return this.support() === "none"; }
  /** support(), as others are told it: feet on their way down to a floor within a step are still on the ground (stairs). */
  supportNow(): BodySupport {
    const s = this.support();
    return s === "none" && !this.simTicker && !this.flight && this.vel[1] <= 0 && this.feetGap(false) <= MOVER.body.step ? "ground" : s;
  }
  feetOffGround() { return this.feetGap() > 0.02; }
  /** How far the feet are above the floor under them, or above the water over it. */
  private feetGap(water = true): number {
    const feet = this.flight && !this.simTicker ? this.pos.y : this.feetY(this.isSlumped());
    return feet - Math.max(this.feetAt(this.pos.x, this.pos.z, feet, this.standingGround()), (water ? this.levelHere() : null) ?? -Infinity);
  }
  private landed() {
    const waits = this.landWaits; this.landWaits = [];
    for (const w of waits) w();
  }

  private walkTicket = 0;
  private walkReceipt: WalkReceipt | null = null;

  private walkNow(x: number, z: number, run: boolean, timeoutMs: number, tolerance: number, y: number | undefined,
    near: Pick<NavTarget, "reach" | "above" | "below" | "inside" | "climb"> & { bodyAt?: { x: number; z: number } }, replanned = false): Promise<boolean> {
    const slumped = this.isSlumped();
    const unseat = this.myOccupancy && this.mayVacate("menu") ? this.occupancyLanding(this.myOccupancy) : null;
    const fromX = unseat ? unseat.x : this.pos.x;
    const fromZ = unseat ? unseat.z : this.pos.z;
    const feetY = unseat ? unseat.y : this.feetY(slumped);
    const support = this.walkSupport(feetY, fromX, fromZ);
    const plan = this.planWalk({ x, z }, support, { x: fromX, z: fromZ });
    if ("refusal" in plan) { this.walkRefusal = plan.refusal; return Promise.resolve(false); }
    if (support.kind === "floor" && y != null) {
      const at = near.bodyAt ?? { x, z };
      const meant = this.ground.floorMeant(at.x, at.z, y, near, support, near.bodyAt != null);
      const ceiling = Math.min(Infinity, ...this.ground.floorsAt(at.x, at.z, support).filter((f) => f.height > support.height + 0.02).map((f) => f.height));
      if ((!meant || meant.entity !== support.entity || meant.level !== support.level) && !this.ground.placedNear(at.x, at.z, y, near, support.height, ceiling)) {
        const whose = meant ? `whose floor is at ${meant.height.toFixed(2)}m` : "";
        const where = !meant ? "on no floor here" : meant.entity === null ? "at ground level"
          : meant.entity === support.entity ? `on another storey of this building, ${whose}` : `on a storey of another building, ${whose}`;
        const what = near.bodyAt ? "the destination" : `the destination (height ${y.toFixed(2)}m)`;
        this.walkRefusal = `${what} is ${where}, not on the floor you stand on (${support.height.toFixed(2)}m). A walk from a floor stays on it, since a griddled building's storeys have no stairs between them or to the ground; pick a destination on this floor, or give to as [x, z], without y, which stays on it`;
        return Promise.resolve(false);
      }
    }
    let legs = plan.legs, snapped = false, routed = false, passIds = new Set<string>();
    const surface = this.walkProbeGround(support);
    const raw = plan.legs.length === 1 ? navProbe(surface) : null;
    const probe = raw && support.kind === "floor" ? onOrAboveFloor(raw, support.height) : raw;
    if (probe) {
      const feet = { x: fromX, y: feetY, z: fromZ };
      const { ids, colliders: passable } = this.passableColliders(run); passIds = ids;
      const navKey = `${collidersGeneration()}|${this.ground.navTerrainRev}|${passable.join(",")}`;
      let grid;
      if (support.kind === "floor") grid = makeNavGrid(probe);
      else {
        if (this.navGrid?.gen !== navKey) this.navGrid = { gen: navKey, grid: makeNavGrid(probe) };
        grid = this.navGrid.grid;
      }
      const avoid = this.occupiedPositions();
      const nav = inWorld(this.world, () => {
        const fy = standOn(feet, surface) ?? feetY;
        const from = { x: fromX, y: fy, z: fromZ };
        return withoutColliders(passable, () => {
          const first = grid.route(from, { x, z, y, ...near, avoid });
          if (!("refusal" in first) || !near.bodyAt) return first;
          const beside = grid.route(from, { x, z, y, ...near, above: 0, avoid });
          return "refusal" in beside ? first : beside;
        });
      });
      if ("refusal" in nav) { this.walkRefusal = nav.refusal; return Promise.resolve(false); }
      const structures = this.walkStructures(support);
      const pts = [{ x: fromX, z: fromZ }, ...nav.points.map((p) => ({ x: p.x, z: p.z }))];
      const crosses = structures.length > 0 && pts.slice(1).some((p, k) => structures.some((st) => !st.clear(pts[k], p)));
      if (!crosses) {
        legs = nav.points.map((p) => ({ ...p }));
        snapped = nav.snapped; routed = true;
      }
    }
    if (this.flight) this.endFlight("walk");
    if (this.draggedBy) {
      this.breakFree();
      this.heldPose = null; this.heldPoseAuthored = false; this.clip = "idle";
    }
    this.pins.clear();
    ++this.bodyEpoch;
    this.body?.stop(); this.stopSim(false);
    const sticky = this.heldPose != null && this.heldPose === this.heldPoseSticky;
    if ((this.heldPose && !sticky) || this.clip === "ragdoll") {
      if (!sticky) { this.heldPose = null; this.heldPoseAuthored = false; }
      if (this.clip === "ragdoll") this.clip = "walk";
    }
    if (this.myOccupancy && this.mayVacate("menu")) this.setOccupant(null);
    const supportAt = support.kind === "terrain" ? (wx: number, wz: number) => this.heightAt(wx, wz) : () => support.height;
    const standFrom = { x: this.pos.x, y: feetY, z: this.pos.z };
    this.hipsAboveRoot = null; this.slumpDrop = null;
    this.explicitFacing = false;
    this.pos.y = inWorld(this.world, () => (collidersReady() ? standOn(standFrom, supportAt) : null)) ?? support.height;
    this.returnBody({ resting: true, v: slumped ? STILL : this.vel }); this.stallTicks = 0; this.walkStall = null;
    this.legTolerance = routed ? NAV_NUDGE : 0;
    this.walkTolerance = routed ? Math.max(tolerance, NAV_NUDGE) : tolerance;
    this.walkHeightAt = support.kind === "terrain" ? (wx, wz) => this.heightAt(wx, wz) : () => support.height;
    const end = legs[legs.length - 1] as Leg;
    this.legs = snapped ? legs.slice() : legs.slice(0, -1).concat({ x, z, ...(routed && end?.y != null ? { y: end.y } : {}) });
    const first = this.legs.shift()!;
    this.target = { ...first, run, tolerance: this.legs.length ? this.legTolerance : this.walkTolerance };
    const asks = this.joined && this.ws?.readyState === 1;
    const gate: WalkGate = { mode: asks ? "sync" : "open", permit: null, busy: false };
    this.walkGate = gate;
    this.walkPlan = { x, z, run, timeoutMs, tolerance, y, near, passable: passIds, replanned };
    if (asks) this.syncWalkGate(gate);
    return new Promise((resolve) => {
      this.walkDone = resolve;
      setTimeout(() => { if (this.walkDone === resolve) this.abandonWalk(); }, timeoutMs);
    });
  }

  private resumeWalkGate() {
    const old = this.walkGate;
    if (!old || old.mode === "open") return;
    const g: WalkGate = { ...old, busy: false, permit: null, blocker: null, hold: 0 };
    this.walkGate = g;
    this.syncWalkGate(g);
  }
  private syncWalkGate(gate: WalkGate) {
    gate.mode = "sync"; gate.permit = null;
    const from = { x: this.pos.x, z: this.pos.z };
    void this.trackHere().then((t) => {
      if (this.walkGate !== gate) return;
      if ("open" in t) { gate.mode = "open"; return; }
      if (!t.ok) { this.refuseWalk(t.refused); return; }
      const plan = this.walkPlan;
      if (plan && this.walkDone && Math.hypot(this.pos.x - from.x, this.pos.z - from.z) > 1) {
        const done = this.walkDone; this.walkDone = null; this.abandonWalk(); this.clip = "idle";
        void this.walkNow(plan.x, plan.z, plan.run, plan.timeoutMs, plan.tolerance, plan.y, plan.near, plan.replanned).then((arrived) => {
          if (!arrived && this.walkRefusal && !this.lastWalkRefusal && !this.walkStopReason) this.walkStopReason = `you started from (${this.pos.x.toFixed(1)}, ${this.pos.z.toFixed(1)}), and from there: ${this.walkRefusal}`;
          done(arrived); });
        return;
      }
      gate.mode = "tracked"; gate.permit = this.trackAt;
    });
  }

  readonly places = new AgentPlaces(this);
  placesOn(e: Entity) { return this.places.placesOn(e); }
  worldPlaces() { return this.places.worldPlaces(); }
  placesNear(...a: Parameters<AgentPlaces["placesNear"]>) { return this.places.placesNear(...a); }
  placeList(...a: Parameters<AgentPlaces["placeList"]>) { return this.places.placeList(...a); }
  placesInSight(...a: Parameters<AgentPlaces["placesInSight"]>) { return this.places.placesInSight(...a); }
  placesAt(w: number[]) { return this.places.placesAt(w); }
  destination(to: string) { return this.places.destination(to); }
  worldPointOf(...a: Parameters<AgentPlaces["worldPointOf"]>) { return this.places.worldPointOf(...a); }
  namePlace(...a: Parameters<AgentPlaces["namePlace"]>) { return this.places.namePlace(...a); }

  /** The root's velocity, [x, y, z] m/s, world: what really moved the body last. Whatever moves the body writes it as it
   *  goes and leaves it true when it lets go, so the next mover starts from it (shared/mover.js groundVel, airVel). */
  vel = [0, 0, 0];
  /** What the body is asking for now, the same units; zero when nothing is asked. */
  wish = [0, 0, 0];
  grounded = true;
  /** The legs' top speed a tick ago, if they had the body: stepping out of a speed volume isn't a slide. */
  private lastTop = 0;
  private heldAt: { p: number[]; t: number } | null = null;
  private rootStamp: { x: number; y: number; z: number } | null = { x: 0, y: 0, z: 0 };
  private simSupported = false;
  private settleGen = 0;
  private navGrid: { gen: string; grid: ReturnType<typeof makeNavGrid> } | null = null;
  private legTolerance = 0;
  private _feetSettling = false;
  /** Resolves when feetSettling turns false, after the body's return (#488): what a walk asked while settling waits on. */
  private settled: { promise: Promise<void>; done: () => void } | null = null;
  private get feetSettling() { return this._feetSettling; }
  private set feetSettling(v: boolean) {
    const was = this._feetSettling;
    this._feetSettling = v;
    if (v) { this.rootStamp = null; this.vel = [0, 0, 0]; if (!was) { let done!: () => void; this.settled = { promise: new Promise<void>((r) => { done = r; }), done }; } }
    else if (was) { this.returnBody(); const s = this.settled; this.settled = null; s?.done(); }
  }
  private stallTicks = 0;
  walkStall: string | null = null;

  private stampRoot() {
    this.rootStamp = { x: this.pos.x, y: this.pos.y, z: this.pos.z };
  }

  private rootMovedSinceStep(): boolean {
    const f = this.rootStamp;
    return f === null
      || Math.abs(this.pos.x - f.x) > 1e-4
      || Math.abs(this.pos.y - f.y) > 1e-4
      || Math.abs(this.pos.z - f.z) > 1e-4;
  }

  /** Apply a server-remembered pose restore; pre-sanitizer ragdoll records wake at standingYFromLyingRoot (#339). */
  applyRestore(r: { p: number[]; yaw?: number; clip?: string; pose?: Record<string, number[]>; floor?: number; scale?: number; wingsFolded?: boolean; posture?: string }) {
    this.pos.x = r.p[0]; this.pos.z = r.p[2];
    if (Number.isFinite(r.p[1])) {
      this.pos.y = r.clip === "ragdoll"
        ? standingYFromLyingRoot(r.p[1], { floor: r.floor, scale: r.scale })
        : r.p[1];
    }
    this.yaw = r.yaw ?? 0;
    if (r.clip && r.clip !== "ragdoll") this.clip = r.clip;
    if (r.pose && r.clip !== "ragdoll") { this.heldPose = r.pose; this.heldPoseAuthored = true; }
    this.wingsFolded = foldedIn(r) === true;
    this.fitFold();
    if (this.wingsFolded) void this.loadBodyBones();
    this.posture = readPosture(r);
    this.returnBody({ v: STILL });
  }

  /** The one way back to the feet, whatever had the body (#320): it says what it knows. `v` absent: `vel` as it stands,
   *  which whatever had the body kept true. Not `resting`: the body stands if a floor is under it, else it falls. The
   *  feet's own steps (tickInWorld, stepBody) go on from there. */
  returnBody({ resting = false, v = this.vel }: { resting?: boolean; v?: number[] } = {}) {
    this.vel = v.every(Number.isFinite) ? [...v] : [0, 0, 0];
    this.lastTop = 0;
    this.heldAt = null;
    if (this.held()) { this.rootStamp = null; return; }
    this.grounded = resting || !this.feetOffGround();
    if (this.grounded) this.vel[1] = 0;
    this.stampRoot();
  }

  /** The velocity of a body that a seat or a hand moves, measured. A flight and a tumble write their own. */
  private measureHeld() {
    if (this.flight || this.simTicker || this.feetSettling) return;
    const seat = this.myOccupancy ? this.eff(this.name, this.serverNow()) : null;
    const p = seat?.ok ? [...seat.pos] : [this.pos.x, this.pos.y, this.pos.z], t = performance.now(), was = this.heldAt, s = was ? (t - was.t) / 1000 : 0;
    if (was && s < 0.05) return;   // two ticks this close together measure nothing
    this.heldAt = { p, t };
    this.vel = was && s < 1 ? p.map((n, i) => Math.min(V_MAX, Math.max(-V_MAX, (n - was.p[i]) / s))) : [0, 0, 0];
  }

  /** The leg under way is walked: on to the next, or the walk is over. */
  private legDone(run: boolean) {
    const next = this.legs.shift();
    if (next) { this.target = { ...next, run, tolerance: this.legs.length ? this.legTolerance : this.walkTolerance }; return; }
    this.target = null; this.walkHeightAt = null; this.walkGate = null; this.speed = 0; this.clip = "idle";
    this.walkDone?.(true); this.walkDone = null;
  }
  /** A tick of climbing onto a ledge, once the authority agrees to where it leads. */
  private climbStep(dt: number) {
    const T = this.target!, g = this.walkGate;
    if (!T.up) {
      if (g && g.mode !== "open") {
        if (g.mode === "tracked" && !g.busy && !this.permitAtTarget(g)) this.extendPermit(g);
        if (!this.permitAtTarget(g)) return;
      }
      T.up = { from: [this.pos.x, this.pos.y, this.pos.z], t: 0 }; this.rootStamp = null; this.speed = 0; this.clip = "climb";
      this.yaw = Math.atan2(T.x - this.pos.x, T.z - this.pos.z);
    }
    const u = T.up, k = Math.min(1, (u.t += dt / CLIMB_S)), e = k * k * (3 - 2 * k);
    this.pos.x = u.from[0] + (T.x - u.from[0]) * e; this.pos.y = u.from[1] + (T.y! - u.from[1]) * e; this.pos.z = u.from[2] + (T.z - u.from[2]) * e;
    if (k < 1) return;
    this.clip = T.run ? "run" : "walk"; this.legDone(T.run); this.returnBody({ resting: true, v: STILL });
  }

  private stepBody(mx: number, mz: number, dt: number, terrain: (x: number, z: number) => number): number {
    const n = Math.max(1, Math.ceil(Math.hypot(mx, mz) / COLLIDE_SUBSTEP));
    const sdt = dt / n;
    let ground = terrain(this.pos.x, this.pos.z);
    for (let i = 0; i < n; i++) {
      this.pos.x += mx / n; this.pos.z += mz / n;
      ground = standOn(this.pos, terrain) ?? terrain(this.pos.x, this.pos.z);
      const f = groundStep({ y: this.pos.y, vy: this.vel[1], grounded: this.grounded }, ground, sdt, Math.hypot(mx, mz) / n);
      this.pos.y = f.y; this.vel[1] = f.vy; this.grounded = f.grounded;
    }
    this.stampRoot();
    return ground;
  }

  private feetAt(x: number, z: number, y: number, floor: (x: number, z: number) => number): number {
    if (!collidersReady()) return floor(x, z);
    const p = { x, y, z };
    return inWorld(this.world, () => standOn(p, floor)) ?? floor(x, z);
  }
  private permitFloor(x: number, z: number): number {
    return this.feetAt(x, z, this.pos.y, (wx, wz) => this.heightAt(wx, wz));
  }

  isSlumped(): boolean {
    return this.clip === "ragdoll" || (this.heldPose != null && !this.heldPoseAuthored);
  }

  private standingGround(): (x: number, z: number) => number {
    const feetY = this.feetY(this.isSlumped());
    return (x, z) => this.groundAt(x, z, feetY);
  }

  feetY(slumped: boolean): number {
    return slumped && !this.rootCanned() ? this.pos.y + (this.slumpDrop ?? RAGDOLL_ROOT_DROP) : this.pos.y;
  }

  private killzY(): number {
    return this.clip === "ragdoll" && !this.rootCanned() ? this.pos.y + (this.hipsAboveRoot ?? RAGDOLL_ROOT_DROP) : this.pos.y;
  }

  private rootCanned(): boolean {
    return this.cannedY != null && this.pos.y === this.cannedY;
  }

  private feetGround(fromRagdoll = false, at?: { x: number; y: number; z: number }): number {
    const from = at ?? { x: this.pos.x, y: this.feetY(fromRagdoll), z: this.pos.z };
    const terrain = (x: number, z: number) => this.groundAt(x, z, from.y);
    const g = inWorld(this.world, () => (collidersReady() ? standOn(from, terrain) : null));
    if (!at && g != null) { this.pos.x = from.x; this.pos.z = from.z; }
    return g ?? terrain(from.x, from.z);
  }

  private noteWalkProgress(distBefore: number, intended: number) {
    const t = this.target;
    if (!t) { this.stallTicks = 0; return; }
    const closed = distBefore - Math.hypot(t.x - this.pos.x, t.z - this.pos.z);
    this.stallTicks = closed < STALL_PROGRESS * intended ? this.stallTicks + 1 : 0;
    if (this.stallTicks < STALL_TICKS) return;
    const final = this.legs.length ? this.legs[this.legs.length - 1] : t;
    const short = Math.hypot(final.x - this.pos.x, final.z - this.pos.z);
    this.walkStall = `blocked at (${this.pos.x.toFixed(2)}, ${this.pos.z.toFixed(2)}), ${short.toFixed(2)}m short of ` +
      `(${final.x.toFixed(2)}, ${final.z.toFixed(2)}): something solid is in the way that the route did not ` +
      `expect (it moved or arrived after the walk was planned) — move there again and the route will take it into account`;
    this.stallTicks = 0;
    const plan = this.walkPlan, st = this.replica?.st, cap = BODY_CAP, feet = [this.pos.x, this.pos.y, this.pos.z];
    const dx = t.x - this.pos.x, dz = t.z - this.pos.z, dd = Math.hypot(dx, dz);
    if (plan && !plan.replanned && st && dd > 1e-6) for (const id of plan.passable) {
      const obb = obbOf(st, id), c = obb && contactOf(feet, cap.r, cap.tall, { obb, box: aabbOfObb(obb) }, SHOVE_FEEL.slack);
      if (c && (dx * c.n[0] + dz * c.n[1]) / dd >= SHOVE_FEEL.headOn && this.replanRound(id)) { this.walkStall = null; return; }
    }
    this.abandonWalk();
  }

  private abandonWalk(why?: string) {
    ++this.walkTicket;
    const done = this.walkDone;
    this.walkDone = null; this.target = null; this.legs = []; this.walkHeightAt = null; this.walkGate = null; this.speed = 0;
    if (this.clip === "walk" || this.clip === "run" || this.clip === "swim") this.clip = "idle";
    done?.(false);
    const waits = this.landWaits; this.landWaits = [];
    for (const w of waits) w(why);
  }

  /** `asked`: the agent's own stop, which a walk it ends then says. */
  stop(asked = false) {
    this.abandonWalk(); this.clip = "idle";
    if (asked) this.walkStopReason = `you called stop, so the walk ended where you stood, at (${this.pos.x.toFixed(3)}, ${this.pos.z.toFixed(3)})`;
  }

  private async trackHere(): Promise<{ ok: true; moved?: string } | { ok: false; refused: any } | { open: true }> {
    const to = [r3(this.pos.x), r3(this.pos.y), r3(this.pos.z)];
    const take = (r: any, at: number[]) => { this.trackArrived = true; this.trackAt = Array.isArray(r?.at) ? r.at : at; return { ok: true as const }; };
    const moved = (at: number[], why: string) => { this.pos.x = at[0]; this.pos.y = at[1]; this.pos.z = at[2]; this.returnBody({ v: STILL }); this.lastWalkNote = why; return { ...take(null, at), moved: why }; };
    if (this.trackArrived && this.trackAt && Math.hypot(this.trackAt[0] - to[0], this.trackAt[1] - to[1], this.trackAt[2] - to[2]) < 0.05) return { ok: true };
    let r = await this.request("move", { to });
    if (r?.ok) return take(r, to);
    let code = r?.refused?.code;
    if (code === "not-joined" || code === "unknown-verb") return { open: true };
    if (code === "not-here") {
      this.trackArrived = false; r = await this.request("move", { to });
      if (r?.ok) return take(r, to); code = r?.refused?.code; }
    if (code === "spawn") {
      const sp = this.replica?.st ? fallBackOf(this.replica.st, { actor: this.actorId ?? this.replica.you }) : null;
      const at = sp ? pickSpawnPos(sp, { occupied: this.occupiedPositions(), bounds: this.replica?.st?.entities?.["@world"]?.c?.bounds ?? null }) : null;
      if (at) { r = await this.request("move", { to: at });
        if (r?.ok) {
          this.yaw = yawTowardNearest(at, this.occupiedPositions({ liveOnly: true }), sp!.yaw);
          return moved(at, `this world's arrivals are at its spawn (${at.map((n: number) => n.toFixed(1)).join(", ")}), so you arrived there`); } }
    }
    if (code === "too-fast" || code === "solid") {
      r = await this.request("move", { to, teleport: true });
      if (r?.ok) { this.lastWalkNote = "where the world last had you was too far to walk from in one step, or behind something solid, so it placed you here directly, and its record shows the jump"; return take(r, to); }
      // my feet are where the world won't have them (inside its rougher shape for a thing; or no right to teleport): its place for me holds
      const no = r?.refused;
      if ((no?.code === "solid" || no?.code === "spawn") && no.at) return moved(no.at, `${no.reason}, so you were put back where the world last had you, at (${no.at.map((n: number) => n.toFixed(1)).join(", ")})`);
    }
    return { ok: false, refused: r?.refused ?? { code: "no-answer", reason: "the authority didn't answer" } };
  }
  private permitLeft(g: WalkGate, T: Vec2): number {
    const dx = T.x - this.pos.x, dz = T.z - this.pos.z;
    return g.permit ? ((g.permit[0] - this.pos.x) * dx + (g.permit[2] - this.pos.z) * dz) / (Math.hypot(dx, dz) || 1) : 0;
  }
  private permitAtTarget(g: { permit: number[] | null }): boolean {
    return !!(g.permit && this.target && Math.hypot(g.permit[0] - this.target.x, g.permit[2] - this.target.z) < 1e-6);
  }
  private extendPermit(g: WalkGate) {
    const from = this.trackAt, T = this.target; if (!from || !T) return;
    const dx = T.x - from[0], dz = T.z - from[2], d = Math.hypot(dx, dz);
    if (d < 1e-3) { g.permit = [T.x, from[1], T.z]; return; }
    const last = d <= PERMIT_STEP;
    const nx = last ? T.x : from[0] + dx * PERMIT_STEP / d, nz = last ? T.z : from[2] + dz * PERMIT_STEP / d;
    const ty = T.y != null ? (last ? T.y : from[1] + (T.y - from[1]) * PERMIT_STEP / d) : this.permitFloor(nx, nz);
    const to = [r3(nx), r3(ty), r3(nz)];
    g.busy = true;
    void this.request("move", { to }).then((r: any) => {
      if (this.walkGate !== g) return;
      g.busy = false;
      if (!r?.ok && r?.refused?.code === "solid" && this.walkUpTo(g, from, T, r.refused)) return;
      if (!r?.ok && r?.refused?.code === "too-fast" && (g.slow = (g.slow ?? 0) + 1) <= 5) { g.waitUntil = Date.now() + 400; return; }
      if (!r?.ok) { this.refuseWalk(r?.refused ?? { code: "no-answer", reason: "the authority didn't answer" }); return; }
      g.slow = 0;
      this.trackAt = Array.isArray(r.at) ? r.at : to;
      g.permit = last && this.target === T ? [T.x, to[1], T.z] : this.trackAt;
    });
  }
  private mayShove(id: string): boolean {
    const st = this.replica?.st, canon = this.replica?.sim;
    if (this.shoveOff || !st || !canon?.sim || canon.foreign) return false;
    const rank = Number.isFinite(this.myRights?.rank) ? this.myRights.rank : null;
    return shoveable(st, id, { rank, holds: this.holdsNow });
  }
  private mayWalkInto(id: string, run: boolean): boolean {
    if (!this.mayShove(id)) return false;
    const was = this.misjudged.get(id), box = was && footprint(this.replica?.st, id);
    if (was && box && was.sig === this.shoveState(id) && Math.hypot((box.min[0] + box.max[0]) / 2 - was.at[0], (box.min[2] + box.max[2]) / 2 - was.at[1]) < SHOVE_FEEL.moved) return false;
    if (was) this.misjudged.delete(id);
    return budges(massOf(this.replica?.st, id) ?? NaN, run ? MOVER.walk.run : MOVER.walk.speed);
  }
  private shoveState(id: string): string {
    const st = this.replica?.st, locks: unknown[] = [];
    let k: string | undefined = id;
    for (let i = 0; k && i < 64; i++) { const c: any = st?.entities?.[k]?.c; locks.push(c?.lock ?? null); k = typeof c?.parent?.to === "string" ? c.parent.to : undefined; }
    const ph: any = st?.entities?.[id]?.c?.physics ?? null;
    return JSON.stringify([locks, ph && { kind: ph.kind, who: ph.who, mass: ph.mass, density: ph.density, surface: ph.surface ?? ph.material }, st ? worldPose(st, id)?.scale ?? null : null]);
  }
  private misjudged = new Map<string, { at: [number, number]; sig: string }>();
  private walkPlan: { x: number; z: number; run: boolean; timeoutMs: number; tolerance: number; y: number | undefined;
    near: Pick<NavTarget, "reach" | "above" | "below" | "inside" | "climb">; passable: Set<string>; replanned: boolean } | null = null;
  private passableColliders(run: boolean): { ids: Set<string>; colliders: string[] } {
    const ids = new Set<string>(), out: string[] = [];
    for (const id of this.misjudged.keys()) if (!this.replica?.st?.entities?.[id]) this.misjudged.delete(id);
    for (const [id, bids] of this.ground.supportIds) if (this.mayWalkInto(id, run)) { ids.add(id); out.push(...bids); }
    return { ids, colliders: out.sort() };
  }
  private tickShove() {
    const st = this.replica?.st, canon = this.replica?.sim, g = this.walkGate;
    if (this.shoveOff || !st || !canon?.sim || canon.foreign || !this.target || this.target.climb || this.draggedBy || this.clip === "ragdoll" || this.flight || this.myOccupancy) return;
    if (!g || g.mode === "sync" || g.busy) return;
    const dx = this.target.x - this.pos.x, dz = this.target.z - this.pos.z, d = Math.hypot(dx, dz); if (d < 1e-6) return;
    const sp = this.target.run ? MOVER.walk.run : MOVER.walk.speed, cap = BODY_CAP;
    const mounted = new Set<string>(), bodies: number[][] = [];
    for (const p of this.people.values()) { const seat = (p.pose as any)?.seat?.to; if (typeof seat === "string") mounted.add(seat);
      const at = (p.pose as any)?.p; if (Array.isArray(at) && at.length === 3 && at.every(Number.isFinite)) bodies.push(at); }
    const rank = Number.isFinite(this.myRights?.rank) ? this.myRights.rank : null;
    const go = this.shover.step({ st, feet: [this.pos.x, this.pos.y, this.pos.z], vel: [dx / d * sp, dz / d * sp], r: cap.r, tall: cap.tall, now: Date.now(),
      rank, holds: this.holdsNow, mounted, bodies, skip: (id: string) => !!canon.sim.bodies?.[id] });
    for (const p of go) { this.walkCap = { v: p.kept, until: Date.now() + p.keepMs }; void this.shoveNow(g, p.id, p.v); }
    // the feet are up against it, it stands still, and this tick sent no shove: none is coming
    const b = g.blocker;
    if (b?.phase === "approach" && !(g.hold! > 0) && this.permitLeft(g, this.target) <= 1e-3 && !canon.sim.bodies?.[b.id]) this.giveUpOn(g, b);
  }
  private giveUpOn(g: WalkGate, b: Blocker) {
    queueMicrotask(() => { if (this.walkGate === g && g.blocker === b) this.refuseWalk(b.ref); });
  }
  private async shoveNow(g: WalkGate, id: string, v: number[]) {
    const here = [r3(this.pos.x), r3(this.pos.y), r3(this.pos.z)], box = footprint(this.replica?.st, id), at = this.trackAt;
    const far = !at || !box || Math.hypot(Math.min(box.max[0], Math.max(box.min[0], at[0])) - at[0], Math.min(box.max[2], Math.max(box.min[2], at[2])) - at[2]) > SHOVE.reach - 0.15;
    const hold = g.mode === "tracked"; if (hold) g.hold = (g.hold ?? 0) + 1;
    let r: any;
    try {
      if (hold && far) { g.retrackAt = Date.now(); const m = await this.request("move", { to: here });
        if (this.walkGate === g && m?.ok) { this.trackAt = Array.isArray(m.at) ? m.at : here; g.permit = this.trackAt; } }
      if (this.walkGate !== g) return;
      r = await this.request("punt", { id, v, contact: true });
    } finally { if (hold) g.hold = Math.max(0, (g.hold ?? 1) - 1); }
    if (r?.ok) (g.shoved ??= new Set()).add(id);
    else { this.shover.refused(id, Date.now(), r?.refused?.code); if (r?.refused?.code === "unknown-arg") this.shoveOff = true; }
    if (this.walkGate !== g || g.blocker?.id !== id) return;
    if (r?.ok) { g.blocker.phase = "pushed"; g.blocker.until = Date.now() + SHOVE_SETTLE_MS; }
    else this.refuseWalk(g.blocker.ref);
  }
  private walkUpTo(g: WalkGate, from: number[], T: { x: number; z: number }, ref: any): boolean {
    const id = ref?.blocker, st = this.replica?.st;
    if (typeof id !== "string" || !st || !this.replica?.sim?.sim || (g.shoves ?? 0) >= SHOVE_TRIES || !this.mayShove(id)) return false;
    const obb = obbOf(st, id); if (!obb) return false; const thing = { obb, box: aabbOfObb(obb) };
    const cap = BODY_CAP, dx = T.x - from[0], dz = T.z - from[2], d = Math.hypot(dx, dz); if (d < 1e-6) return false;
    let s = 0; const STEP = 0.05;
    const touches = (k: number) => !!contactOf([from[0] + dx / d * k, from[1], from[2] + dz / d * k], cap.r, cap.tall, thing, SHOVE_FEEL.slack / 2);
    while (s < d && !touches(s)) s = Math.min(d, s + STEP);
    if (!touches(s)) return false;
    g.shoves = (g.shoves ?? 0) + 1;
    g.blocker = { id, ref, phase: "approach", until: Date.now() + SHOVE_WAIT_MS + (s / MOVER.walk.speed) * 1000 };
    if (s < 1e-6) { g.permit = from; return true; }
    const nx = from[0] + dx / d * s, nz = from[2] + dz / d * s, to = [r3(nx), r3(this.permitFloor(nx, nz)), r3(nz)];
    g.busy = true;
    void this.request("move", { to }).then((r: any) => {
      if (this.walkGate !== g) return;
      g.busy = false;
      if (!r?.ok) { this.refuseWalk(r?.refused ?? ref); return; }
      this.trackAt = Array.isArray(r.at) ? r.at : to; g.permit = this.trackAt;
    });
    return true;
  }
  private blockerHolds(g: WalkGate): boolean {
    const now = Date.now(); if (now < (g.waitUntil ?? 0)) return true;
    const b = g.blocker; if (!b) return false;
    if (b.phase === "approach") { if (now > b.until) this.giveUpOn(g, b); return true; }
    const body = this.replica?.sim?.sim?.bodies?.[b.id];
    if (now < b.until || (body && !body.resting)) return true;
    g.blocker = null; return false;
  }
  private replanRound(id: string, ref: any = null): boolean {
    const plan = this.walkPlan, box = footprint(this.replica?.st, id);
    if (!plan || plan.replanned || !plan.passable.has(id) || !this.walkDone || !box) return false;
    this.misjudged.set(id, { at: [(box.min[0] + box.max[0]) / 2, (box.min[2] + box.max[2]) / 2], sig: this.shoveState(id) });
    if (Array.isArray(ref?.at)) this.trackAt = ref.at;
    const done = this.walkDone, shoved = !!this.walkGate?.shoved?.has(id); this.walkDone = null;
    this.abandonWalk(); this.clip = "idle";
    const ticket = this.walkTicket;
    const note = `${this.refName(id)} ${shoved ? "wouldn't move for your shove" : "was in the way"}: you walked round it`;
    this.lastWalkNote = note;
    void this.walkNow(plan.x, plan.z, plan.run, plan.timeoutMs, plan.tolerance, plan.y, plan.near, true).then((arrived) => {
      if (!arrived && this.walkTicket === ticket && !this.lastWalkRefusal && !this.walkStall && !this.walkStopReason) {
        if (ref) this.lastWalkRefusal = { code: String(ref.code), reason: String(ref.reason ?? ""), ...(ref.fix ? { fix: String(ref.fix) } : {}) };
        else this.walkStopReason = `${this.refName(id)} is in the way${shoved ? " and wouldn't move for your shove" : ""}, and no route round it: ${this.walkRefusal ?? "none found"}`;
        if (this.lastWalkNote === note) this.lastWalkNote = null;
      }
      done(arrived);
    });
    return true;
  }
  private refuseWalk(ref: any) {
    const id = ref?.code === "solid" && typeof ref?.blocker === "string" ? ref.blocker : null;
    if (id && this.replanRound(id, ref)) return;
    this.lastWalkRefusal = { code: String(ref?.code ?? "refused"), reason: String(ref?.reason ?? ""), ...(ref?.fix ? { fix: String(ref.fix) } : {}) };
    if (Array.isArray(ref?.at)) this.trackAt = ref.at;
    this.abandonWalk(); this.clip = "idle";
  }

  private explicitFacing = false;
  face(x: number, z: number) { this.yaw = Math.atan2(x - this.pos.x, z - this.pos.z); this.explicitFacing = true; }

  private notJoined(): Error {
    return new Error(this.closed
      ? "this body's connection to the world has ended for good (the world removed or refused it, or the server closed it), so nothing was sent, and calling again won't change that"
      : "this body is reconnecting to the world, so nothing was sent; it rejoins on its own once the world answers, so try again shortly");
  }

  requestTimeoutMs = 8000;
  /** One request to the world's authority, answered by it: {ok: true, …} or {ok: false, refused: {code, reason,
   *  fix}}. */
  request(verb: string, args: Record<string, unknown> = {}): Promise<any> {
    if (!this.joined || this.ws?.readyState !== 1) return Promise.resolve({ ok: false, refused: { code: "not-joined", reason: "not in a world" } });
    if (verb === "say") { this._typingUntil = 0; this.onSaid?.(); }
    if (verb === "move" && this.water && args.height === undefined) args = { ...args, height: this.stature() };
    const id = `v${++this.histId}`;
    return new Promise((resolve) => {
      const t = setTimeout(() => { this.pendingRequests.delete(id); resolve({ ok: false, refused: { code: "timeout", reason: "the authority did not answer within 8 s", fix: "it may still land: look before trying again", mayHaveLanded: true } }); }, this.requestTimeoutMs);
      this.pendingRequests.set(id, (m) => { clearTimeout(t);
        if (verb === "consent" && m.reply?.ok) { this.noteConsent(args);
          if (m.reply.table) this.letGoOfPoses(mayNotPose(m.reply, this.replica?.st?.entities?.["@world"]?.c?.["body-default"]), "your consent says no"); }
        resolve(m.reply ?? { ok: false, refused: { code: "no-reply", reason: "the authority's answer had no reply" } }); });
      this.ws!.send(JSON.stringify({ type: "request", id, verb, args }));
    });
  }
  private consentWant: { move?: boolean; touch?: boolean; people: Map<string, "allow" | "block" | null> } = { people: new Map() };
  async replayConsent(): Promise<void> {
    const w0 = this.consentWant; if (w0.move === undefined && w0.touch === undefined && !w0.people.size) return;
    const held = await this.request("consent", {}).catch(() => null); if (!held?.ok || !held.table) return;
    const want = this.consentWant, t = held.table, gates: Record<string, boolean> = {};
    for (const g of ["move", "touch"] as const) if (want[g] !== undefined && t[g] !== want[g]) gates[g] = want[g]!;
    if (Object.keys(gates).length) await this.request("consent", gates).catch(() => null);
    for (const [who, list] of want.people) {
      const now = Array.isArray(t.block) && t.block.includes(who) ? "block" : Array.isArray(t.allow) && t.allow.includes(who) ? "allow" : null;
      if (now !== list) await this.request("consent", { [list ?? "unlist"]: who }).catch(() => null); }
  }
  /** whose doing a puppet message is: null for my own (a guest isn't told its own identity, so by name) */
  private poserOf(m: { by: string; byActor?: string }): string | null { return (this.actorId ? m.byActor === this.actorId : m.by === this.name) ? null : m.byActor ?? m.by; }
  private posedBy = makePosedBy();
  private animBy: string | null = null;
  /** Let go of the pose and the animation anyone `denied(who)` says yes to put on this body, as a browser's body does. */
  private letGoOfPoses(denied: (who: string) => boolean, why: string) {
    const said = (who: string) => this.bodyNotice(this.nameOfActor(who) ?? who, `isn't posing you any more: ${why}, so your body let go of what they set`);
    if (this.heldPoseAuthored) {
      const r = this.posedBy.letGo(this.heldPose, denied);
      if (r.from.length) { this.setPose(r.pose, this.heldPoseSticky === this.heldPose); r.from.forEach(said); }
    }
    if (this.animBy && denied(this.animBy)) {
      this.animEnded("stopped", (a) => a.kind === "track");
      this.ws?.send(JSON.stringify({ type: "anim", stop: true }));
      this.animBy = null;
    }
  }
  private noteConsent(args: Record<string, unknown>) {
    for (const g of ["move", "touch"] as const) if (typeof args[g] === "boolean") this.consentWant[g] = args[g] as boolean;
    for (const op of ["allow", "block", "unlist"] as const) if (typeof args[op] === "string") this.consentWant.people.set(args[op] as string, op === "unlist" ? null : op);
  }
  /** Who I hid or muted (shared/hidden.js); the door keeps it for me between sessions (net-server.ts). Set before connect. */
  hidden = makeHidden({ idOf: (n: string) => this.actorIds.get(n) ?? null });
  private sessionsOf = new Map<string, { session: string | null; guest: boolean }>();
  /** Is a line kept from me: said by someone I hid, or said aloud by someone I muted? `who`: an identity or a name. */
  silenced(who: string, spoken = false): boolean { return this.hidden.isHidden(who) || (spoken && this.hidden.isMuted(who)); }
  private met(p: any) {
    if (typeof p.actorId !== "string") return false;
    this.actorIds.set(p.id, p.actorId); this.sessionsOf.set(p.id, { session: p.session ?? null, guest: p.guest === true });
    return p.guest === true && this.hidden.meet(p.actorId, p.session);
  }
  /** Hide or mute someone for me, or stop. Hiding also lets go of what was theirs here already. */
  setHidden(id: string, what: "hide" | "mute", on: boolean, name: string): boolean {
    if (!this.hidden.set(id, what, on, { name, ...this.sessionsOf.get(name) })) return false;
    this.sendUnheard();
    if (what === "hide" && on) {
      this.pings = this.pings.filter((p) => p.who !== name);
      const p = this.people.get(name); if (p?.pose) p.pose = plainPose(p.pose);
      for (const [limb, e] of this.reaches) if (reachTargetsWho(e, name)) this.reaches.delete(limb);
      if (this.draggedBy === name) { this.ws?.send(JSON.stringify({ type: "bodydrag", target: name, end: true })); this.dragAt = 0; }   // the next tick settles me where I am
      this.letGoOfPoses(this.hidden.isHidden, "you blocked them");
    }
    return true;
  }
  /** Tell the server who I hid and muted: my voice pipe (services/agent-audio) isn't sent them, and my body refuses the hidden. */
  private sendUnheard() { if (this.joined && this.ws?.readyState === 1) this.ws.send(JSON.stringify(this.hidden.unheard())); }
  actorIds = new Map<string, string>();
  nameOfActor(actor: string): string | null { for (const [n, a] of this.actorIds) if (a === actor) return n; return null; }
  /** A gesture's ops (shared/requests.js) as ONE request, sent after the previous one was answered or timed out (8 s;
   *  it may still land). Ops planned
   *  before that wait don't see what landed meanwhile, so a caller that planned from the replica pins what it read with
   *  `expect` (componentsOf): a change since is refused, not overwritten. `extra` rides the request (dry, expect,
   *  throughLock). The same requests a person's edit sends. */
  async sendOps(ops: any[], extra: Record<string, unknown> = {}): Promise<any> {
    const req: any = OP.batch(ops);
    if (!req) return { ok: true, noop: true };
    const turn = this.spelling.then(() => this.request(req.verb, { ...req.args, ...extra }));
    this.spelling = turn.catch(() => null);
    return turn;
  }

  lastRefusal: { ts: number; text: string } | null = null;
  lastMod: { ts: number; text: string } | null = null;
  recentMods: { ts: number; text: string }[] = [];

  /** Moderation messages that aren't requests: 'world-bans' (list this
   *  world's bans — anyone present), 'server-ban' / 'server-unban' /
   *  'server-bans' (server: server operators only). Answers arrive as `mod`. */
  sendMod(type: "world-bans" | "server-ban" | "server-unban" | "server-bans", extra: Record<string, unknown> = {}) {
    if (!this.joined || this.ws?.readyState !== 1) throw this.notJoined();
    this.ws.send(JSON.stringify({ type, ...extra }));
  }

  /** Ask the world to mint this identity's media credential (#104).
   *  Only the embodied primary may — which is this server. The answer arrives as
   *  a `relay-cred` frame on onMedia; a sidecar then publishes on it. */
  requestMediaCredential(scopes: { publish?: boolean; subscribe?: boolean } = {}) {
    if (!this.joined || this.ws?.readyState !== 1) throw this.notJoined();
    this.ws.send(JSON.stringify({ type: "relay-cred", ...scopes }));
  }

  /** Carry ONE media-signalling frame from the sidecar to the world,
   *  whitelisted by type so the door is never a general tunnel into the
   *  sequencer. Payload (SDP, ICE) is deliberately NOT inspected: the server is
   *  the one validator. */
  sendMedia(frame: { type: string; [k: string]: unknown }): void {
    if (!this.joined || this.ws?.readyState !== 1) return;
    const t = String(frame?.type ?? "");
    if (t !== "sfu-answer" && t !== "sfu-ice" && t !== "sfu-want-negotiate"
        && t !== "sfu-pos" && t !== "voice-consent") {
      console.warn(`[mcpl] refusing to forward non-media frame "${t}"`);
      return;
    }
    this.ws.send(JSON.stringify(frame));
  }

  /** Wait briefly for the world's answer to a moderation act issued at t0: a
   *  `mod` confirmation or an `error` refusal (a log echo isn't read; a world
   *  ban answers on its request's reply, tools.ts). These messages have no reply
   *  of their own, so this is how a tool hears the answer. */
  async modOutcome(t0: number, ms = 1500): Promise<string | null> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (this.lastRefusal && this.lastRefusal.ts >= t0) return `refused: ${this.lastRefusal.text}`;
      if (this.lastMod && this.lastMod.ts >= t0) return this.lastMod.text;
      await new Promise((r) => setTimeout(r, 50));
    }
    return null;
  }

  say(text: string, extra?: { spoken?: boolean; utt?: number; t0?: number; to?: string; lang?: string }): Promise<any> {
    const args: Record<string, unknown> = { text, ...(typeof extra?.to === "string" && extra.to ? { to: extra.to } : {}), ...(extra?.lang !== undefined ? { lang: extra.lang } : {}) };
    if (extra?.spoken === true && Number.isSafeInteger(extra.utt) && (extra.utt as number) >= 0) {
      args.spoken = true;
      args.utt = extra.utt;
      if (Number.isFinite(extra.t0)) args.t0 = extra.t0;
    }
    return this.request("say", args).then((r: any) => { if (r && !r.ok) console.warn(`[agent] say refused: ${r.refused?.reason ?? r.refused?.code}`); return r; });
  }

  private hostStalled = false;
  /** Report upstream MCPL host liveness to the world server (#530) without altering voluntary pose.presence. */
  setHostStalled(stalled: boolean) {
    if (this.hostStalled === stalled) return;
    this.hostStalled = stalled;
    if (!this.closed && this.joined && this.ws?.readyState === 1) {
      this.ws.send(JSON.stringify({ type: "host-stalled", stalled }));
    }
  }
  /** Called after each `say` this body sends (say(), or act {verb: "say"}: request()), so whoever keeps its typing dots
   *  up (TypingRelay) can stop them right away rather than waiting for the host's stop notification. */
  onSaid: (() => void) | null = null;

  private _typingUntil = 0;
  typing() {
    if (!this.joined || this.ws?.readyState !== 1) return;
    const now = performance.now();
    if (now < this._typingUntil) return;
    this._typingUntil = now + 1000;
    this.ws.send(JSON.stringify({ type: "typing", to: null }));
  }

  /** Ephemeral speech caption over this body's head (#33): never logged, proximity- and booth-gated by the server. */
  caption(text: string, utt: number, state?: "streaming" | "aborted") {
    if (!this.joined || this.ws?.readyState !== 1) return;
    this.ws.send(JSON.stringify({ type: "caption", text, utt, ...(state ? { state } : {}) }));
  }

  /** Hold a custom pose (yourself). Sparse bone -> [x,y,z,w] quaternion. */
  setPose(bones: Record<string, PoseValue> | null, sticky = false) {
    this.heldPose = bones;
    this.heldPoseAuthored = bones != null;
    this.heldPoseSticky = sticky && bones != null ? bones : null;
    if (bones == null && this.clip === "ragdoll") {
      ++this.bodyEpoch;
      this.body?.stop(); this.stopSim(false);
      this.clip = "idle";
      this.hipsAboveRoot = null; this.slumpDrop = null;
      this.pos.y = this.feetGround(true);
      this.returnBody({ v: STILL });
    }
  }

  readonly reaching = new AgentReach(this);
  reach(...a: Parameters<AgentReach["reach"]>) { return this.reaching.reach(...a); }
  releaseReach(limbRaw?: string | null) { return this.reaching.releaseReach(limbRaw); }

  /** Play a named anim once — pose.anim, a field on the next presence packet,
   *  the same channel the browser's action bar uses. Receivers resolve the
   *  name to a library clip; nothing is logged. */
  playOnce(name: string) { this.pendingAnim = name; }
  private pendingAnim: string | null = null;

  /** Settle into a posture clip (sit/sitchair/lie/idle). Rides the presence
   *  stream like locomotion does; walking replaces it, restore re-applies it. */
  setPosture(clip: string) {
    ++this.bodyEpoch;
    const down = this.clip === "ragdoll" && !this.flight;
    this.stop();
    this.speed = 0;
    if (down || (this.heldPose && !this.heldPoseAuthored)) {
      this.body?.stop(); this.stopSim(false);
      this.heldPose = null; this.heldPoseAuthored = false;
      this.hipsAboveRoot = null; this.slumpDrop = null;
      this.pos.y = this.feetGround(true);
      this.returnBody({ v: STILL });
    }
    if (clip === "idle" && this.myOccupancy && this.mayVacate("menu")) this.setOccupant(null);
    const enteringSit = (clip === "sit" || clip === "sitchair") && this.clip !== "sit" && this.clip !== "sitchair";
    if ((clip === "sit" || clip === "sitchair") && !this.myOccupancy) {
      const occupied = this.occupiedPositions();
      if (occupied.length) {
        const from = [this.pos.x, this.pos.y, this.pos.z];
        const terrain = (x: number, z: number) => this.groundAt(x, z, this.pos.y);
        const bounds = this.replica?.st?.entities?.["@world"]?.c?.bounds ?? null;
        const next = pickBesidePos(from, {
          occupied,
          bounds,
          triggerDist: BODY_SIT_OVERLAP_M,
          minSep: BODY_SIT_STEP_M,
          isClear: (p: number[]) => {
            if (!collidersReady()) return true;
            const probe = { x: p[0], y: p[1], z: p[2] };
            const g = inWorld(this.world, () => standOn(probe, terrain));
            return g != null && Math.hypot(probe.x - p[0], probe.z - p[2]) < 0.05 && Math.abs(g - p[1]) < 0.6;
          },
        });
        if (next[0] !== from[0] || next[2] !== from[2]) {
          this.pos.x = next[0]; this.pos.z = next[2];
          this.pos.y = this.feetGround(false, { x: next[0], y: next[1], z: next[2] });
          this.returnBody();
        }
      }
      if (enteringSit && !this.explicitFacing) {
        this.yaw = yawTowardNearest([this.pos.x, this.pos.y, this.pos.z], this.occupiedPositions({ liveOnly: true }), this.yaw, { keepIfFacing: true });
      }
    }
    this.clip = clip;
  }

  /** Change body mid-session: the same move the browser makes — re-announce
   *  with the new path and every client rebuilds this remote. Position, held
   *  pose, and identity all carry over; only the body changes. */
  setAvatar(path: string) {
    if (path !== this.avatar) { this.foldReleaseUnsaid = false; this.reaching.bodyChanges(path); }
    this.avatar = path;
    this.bodyBoneNames = null;
    this.bodyBonesFor = null;
    this.bodyBonesFailedFor = null;
    if (this.wingsFolded) void this.loadBodyBones();
    this.selfBodyGeneration = ++this.bodyGenerationCounter;
    this.bodyReader?.forget(this.name);
    this.endFloat();
    this.bodyH = null;
    if (this.water) void this.measureStature(); else { this.statureFor = null; ++this.statureGen; }
    if (this.joined && this.ws?.readyState === 1) {
      this.ws.send(JSON.stringify(this.joinMsg()));
    }
  }

  /** Play live tracks on yourself, once or looping (`loop`) — relayed, never logged.
   *  Over your held pose and other animations; `replace` ends them first. */
  animate(data: { dur: number; loop?: boolean; replace?: boolean; tracks: Record<string, { t: number; q: number[] }[]> }) {
    if (!this.joined || this.ws?.readyState !== 1) throw this.notJoined();
    if (data.replace) { this.setPose(null); this.animBy = null; }
    this.ws.send(JSON.stringify({ type: "anim", dur: data.dur, loop: !!data.loop, tracks: data.tracks,
      replace: data.replace === true }));
  }

  /** Ask another body to hold a pose or play an animation. It decides.
   *  `ragdoll: true` asks it to go limp; `{lean:[x,y,z]}` (m/s) says which
   *  way the shove sends it — the receiver simulates and caps for itself. */
  puppet(target: string, spec: { pose?: Record<string, PoseValue | null>; merge?: boolean; anim?: unknown; ragdoll?: boolean | { lean: number[] } }) {
    if (!this.joined || this.ws?.readyState !== 1) throw this.notJoined();
    this.ws.send(JSON.stringify({ type: "puppet", target,
      pose: spec.pose ?? null, ...(spec.merge ? { merge: true } : {}), anim: spec.anim ?? null, ragdoll: spec.ragdoll ?? null }));
  }

  history(opts: { before?: number; after?: number; limit?: number; verbs?: string[] } = {}):
      Promise<{ entries: any[]; oldestSeq: number | null; hasMore: boolean; floored?: boolean; failed?: boolean; error?: string }> {
    if (!this.joined || this.ws?.readyState !== 1) {
      return Promise.resolve({ entries: [], oldestSeq: null, hasMore: false, failed: true });
    }
    const reqId = `h${++this.histId}`;
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.pendingHistory.delete(reqId);
        resolve({ entries: [], oldestSeq: null, hasMore: false, failed: true });
      }, 8000);
      this.pendingHistory.set(reqId, (m) => {
        clearTimeout(t);
        resolve({ entries: (m.entries ?? []).filter((e: any) => !this.silenced(e.by ?? e.actor, e.args?.spoken === true)), oldestSeq: m.oldestSeq ?? null, hasMore: !!m.hasMore, ...(m.floored === true ? { floored: true } : {}), ...(typeof m.error === "string" ? { error: m.error } : {}) });
      });
      this.ws!.send(JSON.stringify({ type: "history", reqId, ...opts }));
    });
  }

  /** The world's flight recorder: why things bounced — the refusals the authority recorded (rights, locks, shapes,
   *  rate limits, bans; at most 20 per connection per 10 s, 300 events kept), and with `script` / `scripts`, what the world's scripts did.
   *  The log answers "what happened"; this answers "why didn't it". */
  worldDebug(opts: { limit?: number; kinds?: string[]; script?: string; scripts?: boolean } = {}):
      Promise<{ events: any[]; status?: string; failed?: boolean }> {
    if (!this.joined || this.ws?.readyState !== 1) return Promise.resolve({ events: [], failed: true });
    const reqId = `d${++this.histId}`;
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.pendingDebug.delete(reqId);
        resolve({ events: [], failed: true });
      }, 8000);
      this.pendingDebug.set(reqId, (m) => {
        clearTimeout(t);
        resolve({ events: m.events ?? [], ...(m.status ? { status: m.status } : {}) });
      });
      this.ws!.send(JSON.stringify({ type: "debug", reqId, ...opts }));
    });
  }

  /** Found a new world on this server (owned by this signed-in account). */
  worldFound(opts: { name: string; title?: string; template?: unknown }):
      Promise<{ ok: true; name: string; worldId: string } | { ok: false; error: string; code?: string }> {
    if (!this.joined || this.ws?.readyState !== 1) return Promise.resolve({ ok: false, error: "not joined to a world" });
    return new Promise((resolve) => {
      const fn = (m: any) => { clearTimeout(t); resolve(m); };
      const t = setTimeout(() => {
        const i = this.pendingFound.indexOf(fn);
        if (i >= 0) this.pendingFound.splice(i, 1);
        resolve({ ok: false, error: "the world server didn't answer within 8 s" });
      }, 8000);
      this.pendingFound.push(fn);
      this.ws!.send(JSON.stringify({
        type: "world-found",
        name: opts.name,
        ...(opts.title !== undefined ? { title: opts.title } : {}),
        ...(opts.template !== undefined ? { template: opts.template } : {}),
      }));
    });
  }

  eff(id: string, nowMs: number): Effective {
    return effectiveWorldTransform(id, {
      entity: (eid) => this.entities.get(eid),
      mount: (eid) => this.mounts.get(eid),
      seatVerdict: (eid) => this.seatVerdictFor(eid),
      occupantScale: (eid) => eid === this.name ? 1 : clampBodyScale(this.people.get(eid)?.pose?.scale),
    }, nowMs);
  }

  private seatVerdictFor(id: string) {
    const path = id === this.name ? this.avatar : this.people.get(id)?.avatar;
    const nm = nameFromAvatarPath(path);
    return nm ? this.seatCache.get(nm) : undefined;
  }

  seatSuffix(id: string, occ: { to: string }): string {
    const station = this.socketRec(occ.to)?.station;
    const g = seatGateCore({ sock: station, verdict: this.seatVerdictFor(id), pose: bodyOf(station)?.clip ?? "sitchair" });
    return g.apply ? "" : ` (seat approximate: ${g.reason})`;
  }
  readonly senses = new AgentSenses(this);
  setActivity(opts: { pulseSec?: number; radiusM?: number }) { return this.senses.setActivity(opts); }
  getActivity() { return this.senses.getActivity(); }
  setTalkAt(on: boolean) {
    this.talkAt = !!on;
    if (this.joined && this.ws?.readyState === 1) this.sendPoseNow();
    return this.talkAt;
  }
  setWakeOnSay(on: boolean) {
    this.wakeOnSay = !!on;
    return this.wakeOnSay;
  }
  private notePose(...a: Parameters<AgentSenses["notePose"]>) { return this.senses.notePose(...a); }
  setMaxHearingRadius(radius: number | null) {
    this.maxHearingRadius = clampMaxHearingRadius(radius);
    if (this.joined && this.ws?.readyState === 1) {
      this.ws.send(JSON.stringify({ type: "max-hearing-radius", radius: this.maxHearingRadius }));
    }
    return this.maxHearingRadius;
  }
  private hearSay(...a: Parameters<AgentSenses["hearSay"]>) { return this.senses.hearSay(...a); }
  checkSky(...a: Parameters<AgentSenses["checkSky"]>) { return this.senses.checkSky(...a); }
  ping(p: { ts: number; kind: "mention" | "approach" | "depart" | "reach" | "touch"; who: string; text?: string }) { return this.senses.ping(p); }
  takePings() { return this.senses.takePings(); }
  skipInboxThrough(seq: number) { return this.senses.skipInboxThrough(seq); }
  private purgeRedactedSays(worldId: string, seqs: number[]) {
    this.chatCache?.purgeSeqs(worldId, seqs);
    const drop = new Set(seqs);
    for (let i = this.inbox.length - 1; i >= 0; i--) {
      const m = this.inbox[i];
      if (m.kind === "say" && typeof m.seq === "number" && drop.has(m.seq)) this.inbox.splice(i, 1);
    }
  }

  sayHistory(limit: number) { return this.senses.sayHistory(limit); }
  missedSince(...a: Parameters<AgentSenses["missedSince"]>) { return this.senses.missedSince(...a); }
  firstSaidSince(...a: Parameters<AgentSenses["firstSaidSince"]>) { return this.senses.firstSaidSince(...a); }
  myPlace(...a: Parameters<AgentSenses["myPlace"]>) { return this.senses.myPlace(...a); }
  look(...a: Parameters<AgentSenses["look"]>) { return this.senses.look(...a); }
  modelSizes = new Map<string, any>();
  lookAround(...a: Parameters<AgentSenses["lookAround"]>) { return this.senses.lookAround(...a); }
  lookAt(...a: Parameters<AgentSenses["lookAt"]>) { return this.senses.lookAt(...a); }
}
