import { WORLDS_DIR } from "./config.ts";
import { LIMITS } from "./limits.ts";
import { sanePose } from "./pose-check.ts";
import { gateReach, poseNow, rangeRefusal } from "./reach-gate.ts";
import { stepRangeTrack } from "./range-track.ts";
import { DRAG_SILENCE_MS } from "../shared/protocol/phys-const.js";
import { currentIncarnation } from "./transport.ts";
import { isOperator } from "./operators.ts";
import { directoryFor, foldName, isMinted } from "./directory.ts";
import { actorOf as actorIdOf, chargeBusy } from "./request-wire.ts";
import { qNorm } from "../shared/rot.js";
import { standingPose } from "../shared/protocol/authority/drive.js";
import { bodyWidth, decide as consentDecide, refusalWords, refusalFix } from "../shared/protocol/consent.js";
import { debugFor, worlds, type World, type Client, authorityNow } from "./world.ts";
import { stateSampleError } from "../shared/presence-wire.js";
import { screenshots } from "./screenshots.ts";
import * as video from "./video-sources.ts";
import { REMOVED_VERBS } from "../shared/protocol/verb-spec.js";
import { serverBans, saveServerBans, banKey, ADDR_BAN_MS, bansLiftedBy, serverBansText, takePending, notPersisted } from "./moderation.ts";
import { isOwner } from "../shared/protocol/roles.js";
import { sha256 } from "../shared/protocol/hash.js";
import { inspects } from "../shared/protocol/perceive.js";
import { SHADER_KB } from "../shared/shader-budget.js";
import { SAMPLE_BYTES, showable } from "../shared/live-edit.js";
import { isObj } from "../shared/protocol/is.js";
import { wouldTake } from "../shared/protocol/authority.js";
import { transformOf } from "../shared/requests.js";
import { enc } from "../shared/protocol/names.js";

const UNHEARD_MAX = 1024;
const ACTOR_ID = /^u-[a-z2-7]{20}(?:[a-z2-7]{4})?$/;
const liveBodyDefault = (live: any) => live.state?.()?.entities?.["@world"]?.c?.["body-default"] ?? {};
const dragOf = (a: Client, b: Client, now: number) => { const d = b.gen != null ? a.drags?.get(b.gen) : undefined;
  return d && d.by === a.gen && now - d.at <= DRAG_SILENCE_MS ? d : null; };
const dragEnd = (a: Client, b: Client) => { if (b.gen != null) a.drags?.delete(b.gen); if (a.gen != null) b.drags?.delete(a.gen); };

/** A gesture by name says no length: the longest shipped one is 13 s. Any of them eases out for a moment. */
const NAMED_ANIM_S = 13, EASE_MS = 500;
/** `c`'s body moves by more than its pose says from now on. */
function noteAnim(c: Client, now: number, seconds: unknown = NAMED_ANIM_S, loop = false) {
  const s = Number(seconds);
  c.playingUntil = Math.max(c.playingUntil ?? 0, loop ? Infinity : now + (Number.isFinite(s) ? s : NAMED_ANIM_S) * 1000 + EASE_MS);
}
/** Does `change`, and if `c`'s body may now have a part further from its middle than before (whatever it was that changed), asks
 *  again about every hand that rests by a place. */
function widening(c: Client, change: () => void) {
  const width = () => bodyWidth(c.bounds, poseNow(c)), was = width(); change();
  if (width() > was) c.world?.regateReaches();
}
/** A consent refusal as the relay says it (an `error`): the uniform sentence and the general rule; `refused` lets a browser
 *  say the rule with its own key (client/lib/net.js). */
const consentError = (to: string, cls: string) => JSON.stringify({ type: "error", error: `${refusalWords(to, cls)}. ${refusalFix(cls)}`, refused: { code: "consent", class: cls, reason: refusalWords(to, cls) } });
/** Body consent at the server (PROTOCOL §5): a presence act on someone else's body is checked against THEIR consent
 *  table (shared/protocol/consent.js) and the world's range BEFORE it's forwarded; the target's client still has the
 *  last word. Returns the refusal (an `error` message, to send), or null to forward. */
function bodyRefusal(c: Client, tc: Client, cls: "shove" | "pose" | "displace"): string | null {
  if (c.actorId && c.actorId === tc.actorId) return null;
  const live = c.world?.log?.live;
  if (!live || !c.actorId || !tc.actorId) return JSON.stringify({ type: "error", error: `${tc.id}'s body isn't taking ${cls} right now` });
  const far = rangeRefusal(c, tc); if (far) return JSON.stringify({ type: "error", error: far });
  const d = consentDecide(live.presence, c.actorId, tc.actorId, cls, liveBodyDefault(live));
  if (d.mode === "deny") { c.world.log?.noteRefused(c.actorId, tc.actorId, cls); return consentError(tc.id, cls); }
  return null;
}
function presenceTarget(w: World, actor: unknown, name: string, embodied = true): { tc: Client | null; byActor: boolean; actor: string | null } {
  const leg = (o: Client) => !o.spectator && (!embodied || (o.surface ?? "world") === "world");
  if (typeof actor === "string" && ACTOR_ID.test(actor)) return { tc: [...w.clients].find((o) => o.actorId === actor && leg(o)) ?? null, byActor: true, actor };
  return { tc: name ? [...w.clients].find((o) => o.id === name && leg(o)) ?? null : null, byActor: false, actor: null };
}

export type MsgCtx = {
  c: Client;
  ws: { send(data: string): void; close?(code?: number, reason?: string): void };
  now: number;
  expel: (w: World, target: Client, why: string) => void;
};

const pageLimit = (v: unknown): number => { const n = Number(v ?? LIMITS.PAGE_DEFAULT); return Number.isInteger(n) && n >= 1 ? Math.min(LIMITS.PAGE_MAX, n) : LIMITS.PAGE_DEFAULT; };

const SHADER_WINDOW_MS = 600_000, SHADER_KEYS_MAX = 512;
const shaderReports = new WeakMap<World, Map<string, number[]>>();
function admitShaderReport(w: World, c: Client, now = Date.now()): boolean {
  let m = shaderReports.get(w); if (!m) shaderReports.set(w, (m = new Map()));
  const ts = (m.get(c.id) ?? []).filter((t) => now - t >= 0 && now - t < SHADER_WINDOW_MS);
  m.delete(c.id);
  const ok = ts.filter((t) => now - t < 10_000).length < 10 && ts.length < 32;
  if (ok) ts.push(now);
  m.set(c.id, ts);
  if (m.size > SHADER_KEYS_MAX) m.delete(m.keys().next().value!);
  return ok;
}
const shaderSeen = new WeakMap<World, Map<string, number>>();
function shaderSeenRecently(w: World, key: string, now = Date.now()): boolean { const at = shaderSeen.get(w)?.get(key); return at != null && now - at >= 0 && now - at < SHADER_WINDOW_MS; }
function markShaderSeen(w: World, key: string, now = Date.now()): void {
  let m = shaderSeen.get(w); if (!m) shaderSeen.set(w, (m = new Map()));
  m.delete(key); m.set(key, now);
  if (m.size > SHADER_KEYS_MAX) m.delete(m.keys().next().value!);
}
/** How many recently seen shaders a world remembers (at most SHADER_KEYS_MAX). */
export const shaderSeenSize = (w: World): number => shaderSeen.get(w)?.size ?? 0;
export const MESSAGES: Record<string, (ctx: MsgCtx, msg: any) => void> = {
  "history": ({ c, ws, now, expel }, msg) => {
    if (!c.world) return;
    const head = Math.max(0, c.world.log.live.entries.length - 1);
    const badAfter = typeof msg.after === "number" && Number.isFinite(msg.after) && msg.after > head;
    const badBefore = typeof msg.before === "number" && Number.isFinite(msg.before) && msg.before > head + 1;
    if (badAfter || badBefore) {
      const bad = badAfter ? `after (${msg.after})` : `before (${msg.before})`;
      ws.send(JSON.stringify({
        type: "history", reqId: msg.reqId ?? null,
        error: `${bad} is past this world's log head (#${head}) — stale cursor or pre-#571 ×1000 seq (say seqs are raw log seqs since #571); omit since or pass since: ${head} (browsers: reload)`,
        entries: [], oldestSeq: null, hasMore: false, floored: c.world.sayFloorFor(c) !== null,
      }));
      return;
    }
    const r = c.world.readHistory({
      before: typeof msg.before === "number" ? msg.before : Infinity,
      after: typeof msg.after === "number" ? msg.after : -Infinity,
      limit: pageLimit(msg.limit),
      verbs: Array.isArray(msg.verbs) && msg.verbs.length ? new Set(msg.verbs.map(String)) : null,
      floor: c.world.sayFloorFor(c),
      actor: c.actorId ?? null,
    });
    ws.send(JSON.stringify({ type: "history", reqId: msg.reqId ?? null, ...r, entries: c.world.sight.chatFor(c, r.entries) }));
  },
  "max-hearing-radius": ({ c }, msg) => {
    if (!c.world || c.spectator || (c.surface ?? "world") !== "world") return;
    c.world.speechGate.setMaxHearingRadius(c, msg.radius ?? null);
  },
  "earmuffs": ({ c }, msg) => {
    if (!c.world || c.spectator || (c.surface ?? "world") !== "world") return;
    c.world.speechGate.setMaxHearingRadius(c, msg.radius ?? null);
  },
  "unheard": ({ c }, msg) => {
    if (!c.world || c.spectator || (c.surface ?? "world") !== "world") return;
    const ids = (l: unknown) => (Array.isArray(l) ? l.filter((a: unknown) => typeof a === "string" && ACTOR_ID.test(a)).slice(-UNHEARD_MAX) : []);
    c.hides = new Set(ids(msg.hidden)); c.unheard = new Set([...c.hides, ...ids(msg.muted)]);
    if (c.actorId) c.world.log.consentChanged(c.actorId);
  },
  "debug": ({ c, ws, now, expel }, msg) => {
    if (!c.world) return;
    const limit = pageLimit(msg.limit);
    // the scripts roster, a script's log and others' lines are inspection: to a viewer without it, as without them (perceive-check WB12)
    const all = c.world.sight.inspects(c);
    if (msg.script != null) {
      const b = all ? c.world.scripts.inspect(String(msg.script), c.world.sayFloorFor(c), c.actorId ?? null) : null;
      ws.send(JSON.stringify({ type: "debug", reqId: msg.reqId ?? null,
        script: String(msg.script),
        status: b?.status ?? "no such script",
        events: (b?.ring ?? []).slice(-limit).map((r) => ({ ts: r.ts, kind: "script-log", line: r.line })) }));
      return;
    }
    if (msg.scripts) {
      ws.send(JSON.stringify({ type: "debug", reqId: msg.reqId ?? null,
        events: (all ? c.world.scripts.list() : []).map((b) => ({ ts: 0, kind: "script", ...b })) }));
      return;
    }
    const kinds = Array.isArray(msg.kinds) && msg.kinds.length ? new Set(msg.kinds.map(String)) : null;
    const events = c.world.debugLog
      .filter((e) => (!kinds || kinds.has(String(e.kind))) && (all || (!!c.actorId && e.actor === c.actorId && e.inspects === false)))
      .slice(-limit);
    ws.send(JSON.stringify({ type: "debug", reqId: msg.reqId ?? null, events }));
  },
  "whisper": ({ ws }, msg) => {
    const r = REMOVED_VERBS.whisper;
    ws.send(JSON.stringify({ type: "error", error: `whisper was removed: ${r.why}`, about: "whisper", refused: { code: "removed", reason: `whisper was removed: ${r.why}`, fix: r.fix }, ...(msg?.reqId !== undefined ? { reqId: msg.reqId } : {}) }));
  },
  "anim": ({ c, ws, now, expel }, msg) => {
    if (!c.world || c.spectator) return;
    if (msg.stop === true) { c.playingUntil = now + EASE_MS; c.world.broadcast({ type: "anim", id: c.id, stop: true }, c); return; }
    if (typeof msg.dur !== "number" || typeof msg.tracks !== "object") return;
    if (JSON.stringify(msg.tracks).length > LIMITS.ANIM_TRACKS_BYTES) {
      ws.send(JSON.stringify({ type: "error", error: "animation too large — keep custom clips small and sparse" }));
      return;
    }
    widening(c, () => noteAnim(c, now, msg.dur, !!msg.loop));
    c.world.broadcast({ type: "anim", id: c.id, dur: msg.dur, tracks: msg.tracks, loop: !!msg.loop, replace: msg.replace !== false }, c, { skipSlow: true });   // a moment, not a fact
  },
  "puppet": ({ c, ws, now, expel }, msg) => {
    if (!c.world || c.spectator) return;
    const to = String(msg.target ?? "").slice(0, LIMITS.ID_LEN);
    const { tc } = presenceTarget(c.world, msg.targetActor, to);
    if (!tc) { ws.send(JSON.stringify({ type: "error", error: `${to || "target"} isn't here to ${msg.ragdoll ? "shove" : "pose"}` })); return; }
    let rag: true | { lean: number[] } | null = null;
    if (msg.ragdoll === true) rag = true;
    else if (msg.ragdoll && Array.isArray((msg.ragdoll as { lean?: unknown }).lean)) {
      const lean = ((msg.ragdoll as { lean: unknown[] }).lean).map(Number);
      if (lean.length === 3 && lean.every(Number.isFinite)) rag = { lean };
    }
    const why = (rag ? bodyRefusal(c, tc, "shove") : null) ?? (msg.pose || msg.anim ? bodyRefusal(c, tc, "pose") : null);
    if (why) { ws.send(why); return; }
    tc.ws.send(JSON.stringify({ type: "puppet", by: c.id, ...(c.actorId ? { byActor: c.actorId } : {}), pose: msg.pose ?? null, merge: msg.merge === true,
      anim: msg.anim ? { ...msg.anim, replace: msg.anim.replace !== false } : null, ragdoll: rag }));
  },
  "bc": ({ c, ws, now, expel }, msg) => {
    const ring = (c.bcRing ??= []);
    ring.push(String(msg.tag ?? "").slice(0, LIMITS.ID_LEN));
    if (ring.length > LIMITS.BC_RING) ring.shift();
    return;
  },
  "bodydrag": ({ c, ws, now, expel }, msg) => {
    const okSim = (v: any) => {
      if (!v || typeof v !== "object") return false;
      const { j, p, v: vel } = { j: v.j, p: v.p, v: v.v };
      if (!Array.isArray(j) || j.length === 0 || j.length > 24) return false;
      if (!Array.isArray(p) || !Array.isArray(vel)) return false;
      if (p.length !== j.length * 3 || vel.length !== j.length * 3) return false;
      return j.every((n: unknown) => typeof n === "string" && n.length <= 24)
        && p.every((n: unknown) => Number.isFinite(n))
        && vel.every((n: unknown) => Number.isFinite(n));
    };
    if (!c.world || c.spectator) return;
    const raw = String(msg.pose ? JSON.stringify(msg.pose) : "");
    if (raw.length > LIMITS.BODYDRAG_POSE_BYTES) return;
    const to = String(msg.target ?? "").slice(0, LIMITS.ID_LEN);
    const { tc } = presenceTarget(c.world, msg.targetActor, to, false);
    if (process.env.BD_DEBUG) console.log(`[bd] ${c.id} -> ${to} (${msg.grab ? "grab" : msg.end ? "end" : "sample"}) ${tc ? "relayed" : `NO TARGET among [${[...c.world.clients].map((o) => o.id).join(",")}]`}`);
    if (!tc) return;
    const addressed = { type: "bodydrag", by: c.id, ...(c.actorId ? { byActor: c.actorId } : {}) };
    if (msg.grab != null) { const why = bodyRefusal(c, tc, "displace"); if (why) { ws.send(why); return; }
      if (tc.actorId && tc.actorId !== c.actorId && tc.gen != null && c.gen != null) {
        const m = (c.drags ??= new Map()); for (const [g, d] of m) if (now - d.at > DRAG_SILENCE_MS) m.delete(g);
        m.set(tc.gen, { by: c.gen, at: now }); } }
    else if (!(c.actorId && c.actorId === tc.actorId)) {
      const nail = msg.unpin != null || msg.pinAt != null || msg.pins != null;
      const endAlone = () => { if (msg.end != null) tc.ws.send(JSON.stringify({ ...addressed, end: true })); };
      const live = c.world.log?.live;
      if (!live || !c.actorId || !tc.actorId) {
        if (nail) ws.send(JSON.stringify({ type: "error", error: `${tc.id}'s body isn't taking displace right now` }));
        endAlone(); return;
      }
      const mine = dragOf(c, tc, now), theirs = mine ? null : dragOf(tc, c, now), held = !!(mine ?? theirs);
      const reply = !!theirs && Object.keys(msg).every((k) => ["type", "target", "targetActor", "pins", "end"].includes(k));
      if (msg.end != null) dragEnd(c, tc);
      const far = rangeRefusal(c, tc, held);
      if (far && held) { dragEnd(c, tc); const why = { end: true, reason: "out-of-reach" };
        tc.ws.send(JSON.stringify({ ...addressed, ...why }));
        ws.send(JSON.stringify({ type: "bodydrag", by: tc.id, byActor: tc.actorId, ...why })); return; }
      const d = far || reply ? null : consentDecide(live.presence, c.actorId, tc.actorId, "displace", liveBodyDefault(live));
      if (far || d?.mode === "deny") {
        if (d?.mode === "deny") c.world.log?.noteRefused(c.actorId, tc.actorId, "displace");
        if (nail) ws.send(far ? JSON.stringify({ type: "error", error: far }) : consentError(tc.id, "displace"));
        endAlone(); return;
      }
      if (mine && msg.end == null && msg.pose != null) mine.at = now;
    }
    tc.ws.send(JSON.stringify({
      ...addressed,
      ...(msg.grab != null ? { grab: msg.grab } : {}),
      ...(msg.end != null ? { end: true } : {}),
      ...(msg.pose != null ? { pose: msg.pose } : {}),
      ...(Array.isArray(msg.p) ? { p: (msg.p as unknown[]).slice(0, 3).map(Number) } : {}),
      ...(msg.yaw != null ? { yaw: Number(msg.yaw) } : {}),
      ...(okSim(msg.sim) ? { sim: msg.sim } : {}),
      ...(msg.pinAt != null ? { pinAt: msg.pinAt } : {}),
      ...(msg.unpin != null ? { unpin: msg.unpin } : {}),
      ...(Array.isArray(msg.pins) ? { pins: (msg.pins as unknown[]).slice(0, 16) } : {}),
    }));
  },
  "caption": ({ c, ws, now, expel }, msg) => {
    const voiceLeg = c.surface === "voice" && c.auxBound === true;
    if (!c.world || (c.spectator && !voiceLeg)) return;
    const capState = msg.state === "streaming" || msg.state === "aborted" ? msg.state : null;
    const rawText = String(msg.text ?? "");
    const cutEnd = rawText.length > LIMITS.CAPTION_LEN && /[\uD800-\uDBFF]/.test(rawText[LIMITS.CAPTION_LEN - 1]!)
      ? LIMITS.CAPTION_LEN - 1 : LIMITS.CAPTION_LEN;
    // Server guarantee: aborted carries empty text so latecomers never receive unheard text.
    const capText = capState === "aborted" ? "" : rawText.slice(0, cutEnd);
    if (!capText && capState !== "aborted") return;
    if (!c.world.admitCaption(c.actorId ?? c.id, capState === "aborted")) return;
    const capUtt = Number(msg.utt);
    const safeUtt = Number.isSafeInteger(capUtt) && capUtt >= 0 ? capUtt : 0;
    c.world.speechGate.broadcastSpeech(c, { type: "caption", id: c.id, text: capText,
      utt: safeUtt,
      ...(capState ? { state: capState } : {}) });
  },
  "attest": ({ c, ws, now, expel }, msg) => {
    if (!c.world) return;
    if (c.surface !== "voice" || c.auxBound !== true) {
      ws.send(JSON.stringify({ type: "error", error: "attest is for the identity's bound voice leg" }));
      return;
    }
    const seq = Number(msg.seq);
    const digest = String(msg.digest ?? "").slice(0, 64);
    if (!Number.isSafeInteger(seq) || !digest) {
      ws.send(JSON.stringify({ type: "error", error: "invalid attest: integer seq and non-empty digest required" }));
      return;
    }
    if (msg.gen !== c.gen) {
      ws.send(JSON.stringify({ type: "error", error: "attest surface-generation mismatch" }));
      return;
    }
    const e = c.world.recentSays.find((x) => x.seq === seq);
    if (!e || e.verb !== "say" || e.actor !== c.id) {
      ws.send(JSON.stringify({ type: "error", error: "attest names no recent say of yours" }));
      return;
    }
    if (Date.now() - (e.ts ?? 0) > LIMITS.ATTEST_FRESH_MS) {
      ws.send(JSON.stringify({ type: "error", error: "attest is stale (too long after the say)" }));
      return;
    }
    const text = String((e.args as Record<string, unknown>)?.text ?? "");
    const want = sha256(text);
    if (digest !== want) {
      ws.send(JSON.stringify({ type: "error", error: "attest digest mismatch" }));
      return;
    }
    const performed = { type: "performed",
      rung: "authorized-claim",
      incarnation: currentIncarnation(),
      id: c.id, seq, gen: c.gen, surface: c.surface };
    ws.send(JSON.stringify(performed));
    c.world.broadcast(performed, c, { to: (t) => (!!c.actorId && t.actorId === c.actorId) || c.world!.speechGate.sayAudible(t.actorId ?? null, seq) });
  },
  "typing": ({ c, ws, now, expel }, msg) => {
    const voiceLeg = c.surface === "voice" && c.auxBound === true;
    if (!c.world || (c.spectator && !voiceLeg)) return;
    const st = typeof msg.state === "string" && ["ear", "think", "tool", "mic", "off"].includes(msg.state) ? msg.state : null;
    const tt = presenceTarget(c.world, msg.toActor, typeof msg.to === "string" ? msg.to : "", false).tc;
    const typMsg = { type: "typing", id: c.id, to: tt?.id ?? null, ...(tt?.actorId ? { toActor: tt.actorId } : {}), ...(st ? { state: st } : {}) };
    c.world.speechGate.broadcastSpeech(c, typMsg);
  },
  "drag": ({ c, ws, now, expel }, msg) => {
    if (!c.world || c.spectator || (c.surface ?? "world") !== "world") return;
    // what a drag shows is the write its release would make, so it is asked the same question: may this person make it, with
    // every rule a write meets (wouldTake); and only what a drag can change (shared/live-edit.js showable). One value that may
    // not be shown takes the whole sample with it, as the release's request will be refused whole
    const live = c.world.log!.live, actor = actorIdOf(c), end = msg.end === true, pose = !Array.isArray(msg.ops);
    const record = (id: unknown) => { const all = live.state().entities; return typeof id === "string" && Object.hasOwn(all, id) ? all[id].c : null; };
    // a pose dragged in the view is the transform it stands for, on a thing (never @world)
    const thing = pose && typeof msg.id === "string" && msg.id !== "@world" ? enc(msg.id) : null, at = thing && record(thing)?.transform;
    const ops = !pose ? msg.ops : at ? [{ id: thing, comp: "transform", value: transformOf({ ...at, scale3: at.scale }, msg) }] : [];
    const ok = ops.length > 0 && JSON.stringify(ops).length <= SAMPLE_BYTES
      && ops.every((o: any) => isObj(o) && showable(record(o.id), o)) && wouldTake(live, actor, ops);
    if (!ok && !end) return;
    // `end: true` is the last sample of a drag: receivers drop the claim it carried (docs/reference/WIRE.md: a live drag is a claim)
    const last = { ...(end ? { end: true } : {}), by: c.id };
    if (!ok || !pose) { c.world.broadcast({ type: "drag", ops: ok ? ops.map(({ id, comp, value }: any) => ({ id, comp, value })) : [], ...last }, c, { skipSlow: !end }); return; }
    const { pos, q, scale } = ops[0].value, said = <T>(k: string, v: T) => (msg[k] !== undefined ? { [k]: v } : {});
    c.world.broadcast({ type: "drag", id: msg.id, pos, ...(Number.isFinite(msg.yaw) ? { yaw: msg.yaw } : {}), ...(qNorm(msg.q) ? { q } : {}), ...said("scale", scale), ...last }, c, { skipSlow: !end });
  },
  "drive": ({ c, ws }, msg) => {
    if (!c.world || c.spectator || typeof msg.id !== "string") return;
    const w = c.world, actor = actorIdOf(c); const { r: got, no } = chargeBusy(c, () => w.log!.requestSync(actor, "drive", { id: msg.id, pos: msg.pos, q: msg.q }));
    // a sample the busy meter refused never reached the authority: snap the lease holder back to their standing pose
    const r: any = no ? { ok: false, refused: { ...no, pose: w.log!.live ? standingPose(w.log!.live, msg.id, actor) : null } } : got;
    if (r?.ok) c.world.broadcast({ type: "drive", id: msg.id, pos: r.pose.pos, q: r.pose.q, by: c.id }, c);
    else ws.send(JSON.stringify({ type: "drive", id: msg.id, snap: true, ...(r?.refused?.pose ? { pos: r.refused.pose.pos, q: r.refused.pose.q } : {}), why: r?.refused?.reason ?? "refused" }));
  },
  // spec/PHYSICS.md §5.1: a round-trip clock. {t0} (the asker's own clock, echoed untouched) → {t0, t}: t on the
  // world's AUTHORITY clock, the one that stamps entries' ts and frames' t. The asker's offset is t − (t0 + t1) / 2.
  "clock": ({ c, ws }, msg) => {
    const t0 = typeof msg.t0 === "number" && Number.isFinite(msg.t0) ? msg.t0 : null;
    ws.send(JSON.stringify({ type: "clock", t0, t: c.world ? authorityNow(c.world) : Date.now() }));
  },
  // spec/PHYSICS.md §4.3: the state-sync lane, RESERVED. {s: [sample, …]}, each {id, by, aseq, oseq, t, p, q, v, w, sleep}.
  // Checked now, so no client ships another shape under this name; refused until a live simulation authority exists.
  "state": ({ c, ws }, msg) => {
    if (!c.world || c.spectator) return;
    const list = Array.isArray(msg.s) ? msg.s : null;
    const why = !list || !list.length || list.length > 64 ? "state is {s: [sample, …]} (1–64 samples)" : list.map(stateSampleError).find((x) => x) ?? null;
    ws.send(JSON.stringify({ type: "error", error: why ? `state: ${why}` : "state samples are reserved: no live simulation authority runs here yet (PHYSICS §4.3)" }));
  },
  "pose": ({ c, ws, now, expel }, msg) => {
    if (!c.world || c.spectator) return;
    const pose = sanePose(msg.pose);
    if (!pose) {
      const cc = c as Client & { badPose?: number };
      cc.badPose = (cc.badPose ?? 0) + 1;
      if (cc.badPose === 1 || cc.badPose % 600 === 0)
        console.log(`[world:${c.world.name}] dropped non-finite pose from ${c.id} (×${cc.badPose})`);
      return;
    }
    stepRangeTrack(c, pose, now);
    gateReach(c, pose);
    const prevP = c.lastPose?.p;
    widening(c, () => { if (pose.anim) noteAnim(c, now); c.lastPose = pose; });
    c.world.dirty.set(c.id, pose);
    if (c.world.speechGate && (!prevP || prevP[0] !== pose.p[0] || prevP[1] !== pose.p[1] || prevP[2] !== pose.p[2])) {
      c.world.speechGate.onPoseMoved(c);
    }
  },
  "video-offer": ({ c, ws }, msg) => {
    const req = typeof msg?.req === "string" ? msg.req.slice(0, 64) : null, id = typeof msg?.id === "string" ? msg.id.slice(0, 128) : null;
    void video.offer(c, msg).then((r) => { try { ws.send(JSON.stringify(r)); } catch { /* gone */ } }, () => { try { ws.send(JSON.stringify({ type: "video-error", req, id, why: "the offer failed", code: "unreachable" })); } catch { /* gone */ } });
  },
  "video-close": ({ c }, msg) => { void video.close(c, msg).catch(() => {}); },
  "capture-capabilities": ({ c, ws }, msg) => {
    if (!c.world) return;
    if (!c.trustedRenderer && msg.capture != null) {
      ws.send(JSON.stringify({ type: "error", error: "capture requires the renderers' credential (RENDERER_TOKEN)" }));
      return;
    }
    screenshots.configure(c, msg.capture);
  },
  "capture-result": ({ c }, msg) => { screenshots.receive(c, msg); },
  "shader-refused": ({ c }, msg) => {
    if (!c.world) return;
    const n = (v: unknown, top: number) => { const x = Number(v); return Number.isFinite(x) && x >= 0 ? Math.min(Math.round(x), top) : 0; };
    const kb = (chars: number) => Math.ceil(chars / 1000);
    const id = typeof msg.id === "string" && /^[\w:@./%-]{1,64}$/.test(msg.id) ? msg.id : null;
    const what = String(msg.what ?? "").replace(/[^\w .:/-]/g, "").replace(/\s+/g, " ").trim().slice(0, 80) || "a shader";
    const fs = n(msg.fs, 1e9), vs = n(msg.vs, 1e9), budget = n(msg.budget, 1e9), sky = msg.sky === true;
    if (budget < 1 || Math.max(fs, vs) <= budget * 1000) return;
    const key = `${sky ? "sky" : `${id ?? ""}|${what}`}|${fs}|${vs}`;
    if (shaderSeenRecently(c.world, key) || !admitShaderReport(c.world, c)) return;
    markShaderSeen(c.world, key);
    const size = kb(Math.max(fs, vs));
    debugFor(c.world, c, "shader", { ...(id ? { id } : {}), fs, vs, budget, ...(sky ? { sky: true } : {}),
      line: sky
        ? (budget < SHADER_KB
          ? `${c.id}'s WebGL client drew the sky more simply. The engine's own sky shader is ${size} KB, over this world's WebGL budget of ${budget} KB per shader. That budget is below the engine's default of ${SHADER_KB} KB.`
          : `${c.id}'s WebGL client drew the sky more simply. The engine's own sky shader is ${size} KB, over the WebGL budget of ${budget} KB per shader. It stays simple until a smaller sky ships with the engine, and nothing in this world needs to change.`)
        : `${c.id}'s WebGL client refused a shader over this world's budget. "${what}"${id ? ` (${id})` : ""} is ${size} KB, and the budget is ${budget} KB per shader, so it's drawn more simply for ${c.id}. A smaller shader fits. The owner could raise @world.capacity.shaderKB instead, but a larger shader can freeze browsers that use WebGL while it compiles.` });
  },
  "world-bans": ({ c, ws, now, expel }, msg) => {
    if (!c.world) return;
    if (c.world.log) { const e = c.actorId ? c.world.log.rightsOf(c.actorId) : null;
      if (!e || !(isOwner(e) || ["mute", "kick", "ban", "pauseScripts"].some((k) => e.permissions.includes(k)))) { ws.send(JSON.stringify({ type: "error", error: "the ban list is for people who hold a moderation power here" })); return; } }
    const S = c.world.log!.sanctions();
    const dir = directoryFor(WORLDS_DIR);
    const list = Object.entries(S).filter(([, x]) => (x as any).ban).map(([, x]) => (x as any).ban).map((m) =>
      `${dir.entry(m.who)?.name ?? m.who} — ${new Date(m.ts).toISOString().slice(0, 10)}${m.reason ? `: ${m.reason}` : ""}`);
    ws.send(JSON.stringify({ type: "mod", text: list.length
      ? `banned from "${c.world.name}" (${list.length}):\n${list.join("\n")}`
      : `nobody is banned from "${c.world.name}"` }));
  },
  "server-mod": ({ c, ws, now, expel }, msg) => {
    if (!isOperator(c.account)) {
      ws.send(JSON.stringify({ type: "error", error: "server moderation is for this server's operators (SERVER_OPERATORS) — per-world /ban is for any role with the ban power (moderators and owners by default)" }));
      return;
    }
    if (msg.type === "server-bans") {
      ws.send(JSON.stringify({ type: "mod", text: serverBansText() }));
      return;
    }
    const raw = String(msg.id ?? "").trim(), id = /^(human|agent|aid1|local):/.test(raw) ? raw.slice(0, 512) : raw.slice(0, LIMITS.ID_LEN);
    if (!id || id === "*") {
      ws.send(JSON.stringify({ type: "error", error: `${msg.type} wants {id, reason?} — a specific participant, not everyone` }));
      return;
    }
    const fold = (x: string) => foldName(x);
    const dir = directoryFor(WORLDS_DIR);
    if (msg.type === "server-unban") {
      const accts = new Set([id, ...dir.accountsNamed(id), ...(isMinted(id) ? dir.entry(id)?.subs ?? [] : [])]);
      const gone = bansLiftedBy(serverBans, id, accts, fold);
      for (const k of gone) delete serverBans[k];
      gone.push(...takePending(id, fold));
      const unsaved = saveServerBans();
      console.log(`[mod] ${c.id} lifted server ban on ${id}${gone.length ? ` (${gone.length} record(s))` : " (was not banned)"}`);
      ws.send(JSON.stringify({ type: "mod", text: (gone.length ? `${id} is no longer banned server-wide` : `${id} was not banned server-wide`) + (unsaved ? ` (${notPersisted(unsaved)})` : "") }));
      return;
    }
    const named = dir.accountsNamed(id);
    const byIdentity = isMinted(id) ? dir.entry(id)?.subs ?? [] : [];
    const present = [...worlds.values()].flatMap((w) => [...w.clients]).filter((o) => fold(o.id) === fold(id) || (typeof msg.id === "string" && o.account === msg.id) || (isMinted(id) && o.actorId === id));
    if (present.some((o) => isOperator(o.account))) {
      ws.send(JSON.stringify({ type: "error", error: `${id} is a server operator — remove them from SERVER_OPERATORS first` }));
      return;
    }
    if (fold(id) === fold(c.id) || present.some((o) => o === c)) {
      ws.send(JSON.stringify({ type: "error", error: "you cannot moderate yourself" }));
      return;
    }
    const reason = msg.reason != null ? String(msg.reason).slice(0, LIMITS.BAN_REASON_LEN) : undefined;
    if (msg.days !== undefined && !(typeof msg.days === "number" && msg.days > 0 && msg.days <= 3650)) { ws.send(JSON.stringify({ type: "error", error: "server-ban days is a number of days (more than 0, at most 3650); leave it out for a ban until lifted" })); return; }
    const accounts = new Set<string>([...present.map((o) => o.account).filter((a): a is string => !!a), ...named, ...byIdentity, ...(/^(human|agent|aid1|local):/.test(id) ? [id] : [])]);
    if ([...accounts].some((a) => isOperator(a))) { ws.send(JSON.stringify({ type: "error", error: `${id} is a server operator — remove them from SERVER_OPERATORS first` })); return; }
    const guestAddrs = new Set<string>(present.filter((o) => !o.account && o.addr).map((o) => o.addr as string));
    if (!accounts.size && !guestAddrs.size) {
      ws.send(JSON.stringify({ type: "error", error: `can't server-ban "${id}": nobody by that name is here, and no account wears it in the directory, so there is nothing a ban could bind to (bans bind to accounts, or a present guest's connection)` }));
      return;
    }
    const ts = Date.now(), until = msg.days !== undefined ? Math.floor(ts + msg.days * 86400000) : undefined;
    for (const account of accounts) serverBans[banKey(account)] = { by: c.id, ts, name: id, account, ...(until ? { until } : {}), ...(reason ? { reason } : {}) };
    if (accounts.size) takePending(id, fold);
    for (const addr of guestAddrs) serverBans[banKey(null, addr)] = { by: c.id, ts, name: id, addr, until: Math.min(ts + ADDR_BAN_MS, until ?? Infinity), ...(reason ? { reason } : {}) };
    const unsaved = saveServerBans();
    let expelled = 0;
    for (const w2 of worlds.values()) {
      for (const other of [...w2.clients]) {
        if (other === c) continue;
        if (!((other.account && accounts.has(other.account)) || (!other.account && other.addr && guestAddrs.has(other.addr)))) continue;
        expel(w2, other, `you were banned from these worlds by ${c.id}${reason ? ` — ${reason}` : ""}`);
        expelled++;
      }
    }
    console.log(`[mod] ${c.id} server-banned ${id} (${accounts.size} account(s), ${guestAddrs.size} guest address(es))${reason ? ` (${reason})` : ""}${expelled ? ` — ${expelled} session(s) disconnected` : ""}`);
    const addrCapped = guestAddrs.size && !(until && until <= ts + ADDR_BAN_MS) ? " (guest addresses: 24 h at most)" : "";
    ws.send(JSON.stringify({ type: "mod", text: `${id} is banned from all worlds${until ? ` until ${new Date(until).toISOString().slice(0, 10)}` : ""}${addrCapped}${reason ? ` — ${reason}` : ""}${expelled ? ` (${expelled} live session${expelled === 1 ? "" : "s"} disconnected)` : ""}${unsaved ? ` (${notPersisted(unsaved)})` : ""}` }));
    return;
  }
};

MESSAGES["server-ban"] = MESSAGES["server-mod"];
MESSAGES["server-unban"] = MESSAGES["server-mod"];
MESSAGES["server-bans"] = MESSAGES["server-mod"];
delete (MESSAGES as Record<string, unknown>)["server-mod"];
