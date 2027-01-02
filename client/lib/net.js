import { CONFIG, report, bus, nameFromJoinAck, setName, keepAccount, dropUnkeptAccount, LAST_WORLD_KEY, TAB_WORLD_KEY, pickWorld, rememberedWorlds, isWorldName } from './base.js';
import { avatarMounts } from './player/mounts.js';
import { hydrate as shadowHydrate, reset as shadowReset, state as shadowState, applyView } from './state.js';
import { hear } from '../../shared/chat-window.js';
import { refusalText } from '../../shared/protocol/refusal.js';
import { helloOf, refusalWords, NEWER_ENGINE } from '../../shared/protocol/hello.js';
import { pending, P } from './render/scheduler.js';
import { wingFoldPresence } from '../../shared/wing-presence.js';
import { standaloneUA } from './xr/xr-layer-choice.js';
import { presenceWire, voiceWire, bodyWire, floorStillUnder, leavePhrase, leaveReasonOf, applyPresenceWire, applyStalledWire } from '../../shared/presence-wire.js';
import { createPoseIdleGate } from '../../shared/pose-idle.js';
import { bodyStateWire } from '../../shared/body-state.js';
import { serverNow, localNow, noteRoundTrip, clockRtt, noteServerFloor, onClockDoubt } from './server-clock.js';
import { presence } from './ui/presence.js';
import { logChat, noteTyping, noteHistoryContext, resyncChatAfter, moderatorHeader } from './ui/chat.js';
import { markPhase, refuseBoot, waitBoot } from './boot.js';
import { showOldFormat } from './ui/upgrade-view.js';
import { OLD_FORMAT_SPLASH } from '../../shared/old-format.js';
import { makeReplica } from '../../shared/protocol/replica.js';
import { redialer, REDIAL } from '../../shared/redial.js';
import { actorName } from '../../shared/protocol/names.js';
import { refusalFix } from '../../shared/protocol/consent.js';
import { bodyAvoidRadius } from '../../shared/spawn.js';
import { gpuName } from './xr/pc-headset.js';
import { stepSpeechNotice } from '../../shared/speech.js';
import { SAMPLE_BYTES } from '../../shared/live-edit.js';
import { CHORD } from './ui/command-bar.js';
import { isHidden, hiddenPeople, drops, unheard, metPerson, useIdentities } from './hidden.js';
export const replica = makeReplica({ freeze: CONFIG.dev });
/** Is this client in a world (it has adopted the authority's cut)? */
export const replicaActive = () => replica.active;
let toast = (m, kind) => console.log(`[net:${kind ?? 'info'}] ${m}`);

export const net = {
  ws: null,
  joined: false,
  joinSeq: 0,
  myId: null,
  mySub: null,
  status: 'connecting',
  downSince: null,   // performance.now() of the first failed dial since the last live moment; null while live, refused or waiting on a full world
  latency: null,
};

let restoredPose = false;
let skipRestoreOnNextSnapshot = false;
let pendingTravel = null;
function settleTravel(result) {
  const t = pendingTravel;
  if (!t) return;
  pendingTravel = null;
  clearTimeout(t.timer);
  t.resolve(result);
}
let lastSeq = -1;
const redial = redialer();

let hooks = {
  myAvatarPath: () => '',
  myState: null,
  me: () => null,
  onRestore: () => {},
  onSnapshotDone: () => {},
  myVoice: () => null,
};

let remotes = new Map();
let ensureRemote = async () => null;
let dropRemote = () => null;
let pushPose = () => {};
let noteServerTime = () => {};
let noteSpeaking = () => {};
let forgetBytes = () => {};
let myReachBag = () => undefined;
const noRenderer = async () => ({ error: 'this client has no renderer' });
let capture = noRenderer;
let warnedNoRenderer = false;

export function wireNet(h) {
  const { participants, forgetBytes: fb, capture: cap, myReachBag: rb, toast: tf, ...rest } = h;
  if (participants) ({ remotes, ensureRemote, dropRemote, pushPose, noteServerTime, noteSpeaking } = participants);
  if (fb) forgetBytes = fb;
  if (rb) myReachBag = rb;
  if (tf) toast = tf;
  if (cap) capture = cap;
  hooks = { ...hooks, ...rest };
}

/** People present, by the name they show → the identity the world knows them by (u-…; sent on arrive and in the
 *  join roster). A role, a ban or a rollback goes to this, never to a typed name. */
export const identities = new Map();
export const presentName = (id) => { for (const [n, v] of identities) if (v === id) return n; return null; };
export const personName = (id) => presentName(id) ?? net.names?.[id] ?? replica.nameOf?.(id) ?? id;
const actorFor = (name, key) => { const a = name ? identities.get(name) : null; return a ? { [key]: a } : {}; };
const hasActor = (name) => !!(name && identities.get(name));
/** Display ids of people here without an account (the server marks them on arrive/present): the 'guest' badge. */
export const guests = new Set();
net.modMuted = {};
export const identityOf = (name) => (name === CONFIG.name ? net.you ?? null : identities.get(name) ?? null);
useIdentities(identityOf);
const sayQueue = [];
const SAY_QUEUE_MAX = 20;
const excerpt = (t) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return `“${s.length > 40 ? `${s.slice(0, 39)}…` : s}”`; };
function sayRefusalWords(r, text) {
  const x = r?.refused ?? {}; const q = excerpt(text);
  switch (x.code) {
    case 'rate': return `Slow down — ${q} wasn't sent. Try again in a moment.`;
    case 'banned': return `${q} wasn't sent: you're banned from this world.`;
    case 'too-big': return `${q} is too long to send — ${x.reason ?? 'split it into shorter messages'}.`;
    case 'timeout': return `No confirmation for ${q} — check chat before resending.`;
    case 'offline': return x.mayHaveLanded ? `Connection dropped before ${q} was confirmed — check chat before resending.` : `${q} wasn't sent: not connected to the world.`;
    default: return `${q} wasn't sent: ${x.reason ?? x.code ?? 'the world refused it'}${x.fix ? ` (${x.fix})` : ''}.`;
  }
}
function sendSay(args) {
  return sendRequest('say', args).then((r) => { if (!r?.ok) logChat('*', sayRefusalWords(r, args.text)); return r; });
}
/** extra: to (addressed, still public); spoken/utt/t0 (voice-performed: the authority logs the trio, display only);
 *  live (a speech transcript, stt.js): never queued for a reconnect, since it would publish after the mic went off. */
export function say(text, extra = {}) {
  const args = { text: String(text ?? ''), ...(extra.to ? { to: extra.to } : {}),
    ...(extra.lang !== undefined ? { lang: extra.lang } : {}),
    ...(extra.spoken === true && Number.isSafeInteger(extra.utt) ? { spoken: true, utt: extra.utt, ...(Number.isFinite(extra.t0) ? { t0: extra.t0 } : {}) } : {}) };
  if (net.joined && net.ws?.readyState === 1) return sendSay(args);
  if (extra.live) return Promise.resolve({ ok: false, refused: { code: 'offline', reason: 'not connected to the world' } });
  if (sayQueue.length >= SAY_QUEUE_MAX || net.status === 'rejected') { const r = { ok: false, refused: { code: 'offline', reason: 'not connected to the world' } }; logChat('*', sayRefusalWords(r, args.text)); return Promise.resolve(r); }
  logChat('*', `queued ${excerpt(args.text)} — will send once reconnected`);
  return new Promise((resolve) => sayQueue.push({ args, resolve }));
}
function failSays() {
  while (sayQueue.length) { const { args, resolve } = sayQueue.shift(); const r = { ok: false, refused: { code: 'offline', reason: 'not connected to the world' } };
    logChat('*', sayRefusalWords(r, args.text)); resolve(r); }
}
function flushSays() {
  while (sayQueue.length && net.joined && net.ws?.readyState === 1) { const { args, resolve } = sayQueue.shift(); sendSay(args).then(resolve); }
}
/** A one-off animation — sent once, relayed to everyone, never logged. */
export function sendAnim(data) {
  if (net.joined && net.ws?.readyState === 1) {
    net.ws.send(JSON.stringify({ type: 'anim', ...data }));
  }
}
/** Reports a shader this client refused over the world's budget to the world's flight recorder (`shader-refused`, a
 *  service-lane message, never logged). Returns whether it was sent. */
export function sendShaderRefused(r) {
  if (!(net.joined && net.ws?.readyState === 1)) return false;
  net.ws.send(JSON.stringify({ type: 'shader-refused', ...(r.id != null ? { id: String(r.id) } : {}), what: String(r.what ?? '').slice(0, 80), vs: r.vs | 0, fs: r.fs | 0, budget: r.budget | 0, ...(r.sky ? { sky: true } : {}) }));
  return true;
}
/** Ask another body to hold a pose or play an animation. `merge`: pose only the bones sent (a null bone releases
 *  it); without it the pose replaces theirs whole. */
export function sendPuppet(target, { pose = null, merge = false, anim = null, ragdoll = null } = {}) {
  if (net.joined && net.ws?.readyState === 1 && hasActor(target)) {
    net.ws.send(JSON.stringify({ type: 'puppet', target, ...actorFor(target, 'targetActor'), pose, ...(merge ? { merge: true } : {}), anim, ragdoll }));
  }
}

const pendingHistory = new Map();
let histId = 0;
export function requestHistory(opts = {}) {
  if (!net.joined || net.ws?.readyState !== 1) return Promise.reject(new Error('history: not connected'));
  const reqId = `h${++histId}`;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { pendingHistory.delete(reqId); reject(new Error('history: no answer within 8 s')); }, 8000);
    pendingHistory.set(reqId, (m) => { clearTimeout(t); resolve(m); });
    net.ws.send(JSON.stringify({ type: 'history', reqId, ...opts }));
  });
}

/** The world's flight recorder: why things bounced. Same request shape as history,
 *  and it rejects the same way: no answer is not an empty recorder. */
export function requestDebug(opts = {}) {
  if (!net.joined || net.ws?.readyState !== 1) return Promise.reject(new Error('debug: not connected'));
  const reqId = `d${++histId}`;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { pendingHistory.delete(reqId); reject(new Error('debug: no answer within 8 s')); }, 8000);
    pendingHistory.set(reqId, (m) => { clearTimeout(t); resolve(m); });
    net.ws.send(JSON.stringify({ type: 'debug', reqId, ...opts }));
  });
}

/** Copy the current world into a brand-new name (server: owner-only). */
export function sendWorldFork(to) {
  if (net.joined && net.ws?.readyState === 1) {
    net.ws.send(JSON.stringify({ type: 'world-fork', to }));
  } else logChat('*', 'not connected — try again in a moment');
}

/** Found a new, empty world you own (server: a signed-in person, within its caps). The reply is world-founded. */
export function sendWorldFound(name, title) {
  if (net.joined && net.ws?.readyState === 1) {
    net.ws.send(JSON.stringify({ type: 'world-found', name, ...(title ? { title } : {}) }));
  } else logChat('*', 'not connected — try again in a moment');
}

/** Erase the current world back to zero (server: owner-only, archived not destroyed). The world's own name is the
 *  confirmation the server demands; the caller has made the person type it. */
export function sendWorldReset() {
  if (net.joined && net.ws?.readyState === 1) {
    net.ws.send(JSON.stringify({ type: 'world-reset', name: CONFIG.world }));
  } else logChat('*', 'not connected — try again in a moment');
}

/** Moderation messages that are not world verbs: 'world-bans' (moderators), 'server-ban' / 'server-unban' /
 *  'server-bans' (server operator only). Replies arrive as `mod` messages. */
export function sendMod(type, extra = {}) {
  if (net.joined && net.ws?.readyState === 1) {
    net.ws.send(JSON.stringify({ type, ...extra }));
  } else logChat('*', 'not connected — try again in a moment');
}

/** A message for the world socket once joined (an open socket not yet joined is the early one, or a rejoin); true when sent. */
export function sendJoined(o) {
  if (!(net.joined && net.ws?.readyState === 1)) return false;
  net.ws.send(JSON.stringify(o)); return true;
}
export function sendRelayCredRequest(scopes = {}) {
  if (net.joined && net.ws?.readyState === 1) net.ws.send(JSON.stringify({ type: 'relay-cred', ...scopes }));
}
/** Listener-authored receive consent, server-enforced. */
export function sendVoiceConsent(recv) {
  if (net.joined && net.ws?.readyState === 1) net.ws.send(JSON.stringify({ type: 'voice-consent', recv: !!recv }));
}
export function sendTyping(to, state) {
  if (net.joined && net.ws?.readyState === 1 && (!to || hasActor(to))) net.ws.send(JSON.stringify({ type: 'typing', to, ...actorFor(to, 'toActor'), ...(state ? { state } : {}) }));
}

/** Transient, never-logged: a build drag in flight, so others see the object moving before the committed edit. */
// how many moving drag poses this page has sent per thing (a gesture's closing `end` pose is not counted: build.js sends
// it after the gesture's write): a newer gesture on it shows as a change (edit/writes.js, a lock question answered after it waited)
const dragsSent = new Map();
export const dragsOf = (id) => dragsSent.get(id) ?? 0;
/** Every thing's count at once: a later dragsOf that differs is a newer gesture, on any thing, not only the ones asked about. */
export const dragsSnapshot = () => new Map(dragsSent);
export function sendDrag(id, pos, yaw, q = null, { end = false, scale = null } = {}) {
  if (!end) dragsSent.set(id, dragsOf(id) + 1);
  if (net.joined && net.ws?.readyState === 1) {
    net.ws.send(JSON.stringify({ type: 'drag', id, pos, yaw, ...(q ? { q } : {}), ...(scale ? { scale } : {}), ...(end ? { end: true } : {}) }));
  }
}

/** The values this page is dragging, [{id, comp, value}] ([]: none any more), for everyone to see before they are written. */
export function sendDragged(ops, end = false) {
  if (!net.joined || net.ws?.readyState !== 1) return;
  if (JSON.stringify(ops).length > SAMPLE_BYTES) ops = [];
  if (ops.length || end) net.ws.send(JSON.stringify({ type: 'drag', ops, ...(end ? { end: true } : {}) }));
}

/** A hull's pose from its helm (presence; the authority checks it and relays it: server/messages.ts drive). */
export function sendDrive(id, pos, q) {
  if (net.joined && net.ws?.readyState === 1) net.ws.send(JSON.stringify({ type: 'drive', id, pos, q }));
}

const PAGE_SESSION = (globalThis.__ewPageSession ??= globalThis.crypto?.randomUUID?.()
  ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);

/** Detect whether this browser renderer is backed by a hardware GPU (false for SwiftShader / llvmpipe software renderers). */
let cachedHardwareGpu = null;
function detectHardwareGpu() {
  if (cachedHardwareGpu !== null) return cachedHardwareGpu;
  let gl = null;
  try {
    const c = document.createElement?.('canvas');
    gl = c?.getContext?.('webgl2') || c?.getContext?.('webgl') || null;
    if (!gl) { cachedHardwareGpu = false; return false; }
    const name = String(gpuName(gl) ?? '').trim();
    cachedHardwareGpu = Boolean(name) && !/swiftshader|llvmpipe|softpipe|software|microsoft basic render/i.test(name);
    return cachedHardwareGpu;
  } catch {
    cachedHardwareGpu = false;
    return false;
  } finally {
    try { gl?.getExtension?.('WEBGL_lose_context')?.loseContext(); } catch {}
  }
}

export function sendJoin() {
  const id = CONFIG.renderer ? `renderer-${CONFIG.name}`
    : CONFIG.spectate ? `retina-${CONFIG.name}` : CONFIG.name;
  const rendering = CONFIG.renderer && capture !== noRenderer;
  if (CONFIG.renderer && !rendering && !warnedNoRenderer) {
    warnedNoRenderer = true;
    console.warn("[net] ?renderer, but this client has no renderer: it does not join as one. A join token admits it as a spectator; the renderers' credential admits renderers only, so with that it is refused.");
  }
  if (net.joined) bus.emit('rejoin-sent');
  net.ws.send(JSON.stringify({
    type: 'join', world: CONFIG.world, id,
    avatar: hooks.myAvatarPath(),
    spectate: CONFIG.spectate || CONFIG.renderer,
    renderer: rendering,
    ...(rendering ? {
      capture: { version: 1, engine: 'browser', scene: 'world-fold', gpu: detectHardwareGpu() },
    } : {}),
    ...(rendering && CONFIG.roam ? { roam: true } : {}),
    token: CONFIG.token,
    ...(CONFIG.account ? { account: CONFIG.account } : {}),
    replica: true,
    session: PAGE_SESSION,
    clock: true,
    hello: helloOf(),
  }));
}

let requestSeq = 0;
const pendingRequests = new Map();
/** One request; resolves with the authority's own reply ({ok, …} or {ok: false, refused: {code, reason, fix}}).
 *  Never rejects: a lost socket or a timeout is a refusal like any other, carrying mayHaveLanded: true when the
 *  request did go out. */
export function sendRequest(verb, args = {}, { timeoutMs = 15000 } = {}) {
  if (!(net.joined && net.ws?.readyState === 1)) return Promise.resolve({ ok: false, refused: { code: 'offline', reason: 'not connected to the world', fix: 'wait to reconnect, then try again' } });
  const id = ++requestSeq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { pendingRequests.delete(id); resolve({ ok: false, refused: { code: 'timeout', reason: `no response for '${verb}' after ${timeoutMs / 1000} s`, fix: 'it may still apply — check before retrying', mayHaveLanded: true } }); }, timeoutMs);
    pendingRequests.set(id, { resolve, timer, verb, ws: net.ws });
    net.ws.send(JSON.stringify({ type: 'request', id, verb, args }));
  });
}
function failPending(ws = null) {
  for (const [id, p] of pendingRequests) { if (ws && p.ws !== ws) continue; pendingRequests.delete(id); clearTimeout(p.timer);
    p.resolve({ ok: false, refused: { code: 'offline', reason: `connection dropped waiting for '${p.verb}'`, fix: 'it may have applied — check before retrying', mayHaveLanded: true } }); }
}
function onReply(msg) {
  const p = pendingRequests.get(msg.id); if (!p) return;
  pendingRequests.delete(msg.id); clearTimeout(p.timer);
  p.resolve(msg.reply ?? { ok: false, refused: { code: 'no-reply', reason: 'empty reply from server' } });
}
function onLog(msg) {
  if (!replica.active) return;
  for (const e of msg.entries ?? []) noteServerFloor(e?.ts);
  const r = replica.ingest(msg.entries ?? [], msg.from ?? -1, msg.names, msg.after, msg.speech);
  if (r.resync) { console.warn(`[replica] can't continue this client's cut (${r.why}): asking for a fresh snapshot`); rejoin(); return; }
  for (const x of r.says) {
    const e = { seq: x.seq, ts: x.ts, actor: x.actor, verb: 'say', args: { text: x.text, ...(x.to ? { to: x.to } : {}), ...(x.lang ? { lang: x.lang } : {}), ...(x.spoken ? { spoken: true, utt: x.utt, ...(x.t0 !== undefined ? { t0: x.t0 } : {}) } : {}), ...(x.loudness !== undefined ? { loudness: x.loudness } : {}), ...(x.distance !== undefined ? { distance: x.distance } : {}) } };
    if (isHidden(x.by)) { lastSeq = Math.max(lastSeq, e.seq); continue; }
    hear(shadowState.st, { actor: e.actor, text: x.text, ts: e.ts, seq: e.seq, lang: x.lang });
    if (e.seq > lastSeq) { lastSeq = e.seq; bus.emit('live-entry', e); noteSpeaking(e.actor); }
  }
  if (r.changed) narrate(applyView(replica.view(shadowState.st), { ts: r.ts ?? undefined }), r.actor);
  if (r.changed && !worldSaved) rememberWorld();
  bus.emit('log-applied', { from: msg.from, n: msg.entries?.length ?? 0, entries: msg.entries ?? [] });
}
/** A fresh cut of the world for this viewer (server/sight.ts): something became hidden or shown, or my rights changed
 *  what I may inspect. The fold is replaced and the scene follows it; nothing else about the join changes. */
function onView(msg) {
  if (!replica.active) return;
  const adopted = replica.adopt(msg);   // a view follows a snapshot this page read, so a refusal here is a fault: rejoin
  if (!adopted) { console.warn('[replica] a fresh view this page can\'t read: asking for a fresh snapshot'); rejoin(); return; }
  applyView(replica.view(shadowState.st));
  bus.emit('view-adopted');
}
function narrate(d, actor) {
  const who = actor === 'world' || !actor ? 'the world' : actor; const st = shadowState.st;
  const person = (id) => (id === '*' ? 'everyone without a role' : actorName(id));
  for (const id of d?.ids?.roles ?? []) {
    const rec = st.roles?.[id];
    if (!rec) { logChat('*', `${who} took away ${person(id)}'s role here`); continue; }
    const bits = [rec.role, rec.gen != null ? (rec.gen ? '+gen' : '-gen') : null].filter(Boolean);
    logChat('*', `${who} made ${person(id)} ${bits.join(' ')}`);
  }
}

/** Listener-side narrow-only hearing radius in metres (#67), presence-only, never logged. */
export function sendMaxHearingRadius(radius) {
  if (net.joined && net.ws?.readyState === 1) {
    net.ws.send(JSON.stringify({ type: 'max-hearing-radius', radius: radius ?? null }));
  }
}

/** Tell the server who I hid and muted (docs/reference/WIRE.md `unheard`): on joining, and when that changes. */
const sendUnheard = () => sendJoined(unheard());
bus.on('hidden', sendUnheard);

let lastNoticedZone = null;
function onSpeechState(msg) {
  net.speechState = msg;
  const r = stepSpeechNotice(lastNoticedZone, msg, CONFIG.world);
  lastNoticedZone = r.next;
  for (const line of r.lines) logChat('*', line);
  if (r.warn) toast(r.warn, 'warn', 8000);
  bus.emit('speech-state', msg);
}

let lastPoseSent = -Infinity;
const poseGate = createPoseIdleGate();
export function resetPoseGate() { poseGate.reset(); lastPoseSent = -Infinity; }
/** Targeted ragdoll-drag traffic (grab / sim stream / release): presence, never logged. The target's client decides. */
export function sendBodyDrag(target, payload) {
  if (net.joined && net.ws?.readyState === 1 && hasActor(target)) {
    net.ws.send(JSON.stringify({ type: 'bodydrag', target, ...actorFor(target, 'targetActor'), ...payload }));
  }
}

let poseOverride = null;
export const setPoseOverride = (fn) => { poseOverride = fn; };
// spec/PHYSICS.md §5.1: each pose sample carries its capture time on the authority's clock (once a round trip has
// measured it) and this sender's own count; the clock is re-measured every CLOCK_MS
let poseSeq = 0, clockTimer = null;
const coarse = globalThis.matchMedia?.('(pointer: coarse)')?.matches ?? false, headset = standaloneUA(globalThis.navigator?.userAgent ?? '');
const CLOCK_MS = 10_000;
function askClock() { if (net.ws?.readyState === 1) net.ws.send(JSON.stringify({ type: 'clock', t0: localNow() })); }
onClockDoubt(askClock);
function startClock() { clearInterval(clockTimer); askClock(); setTimeout(askClock, 1000); clockTimer = setInterval(askClock, CLOCK_MS); }
export function sendPose(now) {
  const s = hooks.myState;
  if (!net.joined || !hooks.me() || !s || net.ws?.readyState !== 1 || now - lastPoseSent < 66) return;
  const ov = poseOverride?.();
  const pose = {
    p: [s.pos.x, s.pos.y, s.pos.z],
    yaw: ov?.yaw ?? s.yaw, speed: s.speed, clip: s.clip,
    pitch: Math.round((ov?.pitch ?? s.pitch ?? 0) * 100) / 100,
    ...wingFoldPresence(s.wingsFolded),
    ...bodyStateWire(s),
    ...presenceWire(presence()),
    ...voiceWire(hooks.myVoice()),
    ...(ov?.xr ? { via: 'vr' } : headset ? {} : { via: coarse ? 'phone' : 'desktop' }),   // a headset's flat browser is neither
  };
  const avatar = hooks.me();
  Object.assign(pose, bodyWire({ scale: avatar.userScale, plateY: avatar.plateY }));
  if (!avatar.onceAnim && !avatar._limp && Number.isFinite(avatar.current?.time)) {
    pose.clipTime = avatar.current.time;
    pose.clipTimeSlot = avatar.currentSlot;
    pose.clipRate = avatar.current.paused ? 0 : avatar.current.timeScale ?? 1;
  }
  if (ov?.xr) pose.xr = ov.xr;
  if (s.anim) pose.anim = s.anim;
  if (s.useHeld) pose.use = s.useHeld;
  const floor = s.clip === 'ragdoll' ? floorStillUnder(s.floor, s.pos) : undefined;
  if (floor !== undefined) pose.floor = floor;
  if (s.q) pose.q = s.q;
  if (s.locomotion) pose.locomotion = s.locomotion;
  if (s.climb) pose.climb = s.climb;
  if (s.pose !== undefined) pose.pose = s.pose;
  if (s.pins !== undefined) pose.pins = s.pins;
  const reach = myReachBag();
  if (reach !== undefined) pose.reach = reach;
  const seat = avatarMounts.get(CONFIG.name);
  if (seat?.to) pose.seat = { to: seat.to, ...(seat.pose ? { pose: seat.pose, at: seat.at ?? 0 } : {}),
    ...(seat.in && Object.keys(seat.in).length ? { in: Object.fromEntries(Object.entries(seat.in).map(([k, v]) => [k, Math.round(v * 1000) / 1000])) } : {}) };
  if (!poseGate.shouldSend(pose, now)) return;
  if (s.anim) s.anim = null;
  lastPoseSent = now;
  if (clockRtt() !== null) pose.t = Math.round(serverNow());
  pose.seq = ++poseSeq;
  net.ws.send(JSON.stringify({ type: 'pose', pose }));
}

/** Send a known pose verbatim. A pose is the whole public body, not a delta, so a client with no body to sample
 *  (lite) sends back the server's settled pose (the snapshot's `restore`) plus its one-shot, rather than one composed
 *  from defaults.
 *  @returns {boolean} whether it went out. */
export function sendPoseExact(pose) {
  if (!net.joined || net.ws?.readyState !== 1) return false;
  net.ws.send(JSON.stringify({ type: 'pose', pose }));
  poseGate.noteSent(pose, performance.now());
  return true;
}

export function rejoin() {
  intentionalClose = net.ws ?? true;
  try {
    if (net.joined && net.ws?.readyState === 1) net.ws.send(JSON.stringify({ type: 'leave' }));
    net.ws?.close(1000, 'rejoin');
  } catch { }
  net.joined = false;
  resetPoseGate();
  connect();
}

/** Switch the live WebSocket to `world` in place and resolve with `{ ok: true, world }` on snapshot
 *  or `{ ok: false, code, reason, text }` on refusal/close/timeout, without triggering the fatal boot splash. */
export function joinWorld(world, { timeoutMs = 15000, skipRestore = true } = {}) {
  if (pendingTravel) settleTravel({ ok: false, code: 'superseded', reason: 'superseded', text: 'Replaced by another travel request.' });
  failSays();
  dragsSent.clear();
  CONFIG.world = world;
  restoredPose = false;
  skipRestoreOnNextSnapshot = !!skipRestore;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!pendingTravel || pendingTravel.resolve !== resolve) return;
      intentionalClose = net.ws ?? true;
      try { net.ws?.close(1000, 'travel-timeout'); } catch { }
      net.joined = false;
      resetPoseGate();
      settleTravel({ ok: false, code: 'timeout', reason: 'timeout', text: `Timed out joining "${world}".` });
    }, timeoutMs);
    pendingTravel = { world, resolve, timer };
    rejoin();
  });
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', () => {
    try {
      if (net.joined && net.ws?.readyState === 1) {
        net.ws.send(JSON.stringify({ type: 'leave' }));
        net.ws.close(1000, 'left');
      }
    } catch { }
  });
}

let intentionalClose = false;
let everJoined = false;
let worldSaved = false;
let browserSaved = false;

/** Has anyone made anything here. An empty world is not remembered, so a bare link doesn't lead back to a world nobody
 *  built in (a join never founds one: a mistyped ?world= is refused, server.ts admitJoin). */
export const builtIn = (st) => {
  if (!st) return false;
  for (const _ in st.entities ?? {}) return true;
  return st.terrain != null || st.grass != null || st.sky != null || st.water != null;
};

function rememberWorld() {
  if (worldSaved || CONFIG.spectate || CONFIG.renderer || !builtIn(shadowState.st)) return;
  worldSaved = true;
  if (loggedOutElsewhere()) return;
  try { sessionStorage.setItem(TAB_WORLD_KEY, CONFIG.world); } catch { /* private mode */ }
  if (browserSaved) return;
  browserSaved = true;
  try { localStorage.setItem(LAST_WORLD_KEY, CONFIG.world); } catch { /* private mode */ }
}

function loggedOutElsewhere() {
  try { return !!CONFIG.authed && localStorage.getItem('ew-authed') !== '1'; } catch { return false; }
}
function identityMissing() {
  if (CONFIG.authed || CONFIG.token) return false;
  try { return localStorage.getItem('ew-authed') === '1'; } catch { return false; }
}

function forgetWorld(name) {
  for (const [s, k] of [[globalThis.localStorage, LAST_WORLD_KEY], [globalThis.sessionStorage, TAB_WORLD_KEY]]) {
    try { if (s?.getItem(k) === name) s.removeItem(k); } catch { /* storage blocked */ }
  }
}

function forgetEmptyWorld() {
  if (CONFIG.spectate || CONFIG.renderer || builtIn(shadowState.st)) return;
  forgetWorld(CONFIG.world);
}

function forgetRefusedWorld() {
  if (CONFIG.spectate || CONFIG.renderer) return false;
  if (identityMissing()) return false;
  forgetWorld(CONFIG.world);
  if (!CONFIG.worldRemembered || everJoined) return false;
  toast(`Can't rejoin "${CONFIG.world}" — switching to ${whereNext()}.`, 'warn', 8000);
  setTimeout(() => location.reload(), 3000);
  return true;
}
function whereNext() {
  const next = pickWorld(CONFIG.params, ...rememberedWorlds()).world;
  return next === 'commons' ? 'the commons' : `"${next}"`;
}
function reloadHint(plain) {
  if (!CONFIG.worldRemembered || CONFIG.spectate || CONFIG.renderer || identityMissing()) return plain;
  return `a reload now takes you to ${whereNext()} — ?world=${CONFIG.world} comes back here`;
}

let identity;
let authCfg = null;

async function fetchIdentity() {
  if (identity !== undefined) return;
  [identity, authCfg] = await Promise.all([
    fetch('/whoami').then((r) => (r.ok ? r.json() : null)).catch(() => null),
    fetch('/authcfg').then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  if (identity) {
    CONFIG.authed = true;
    CONFIG.sub = identity.sub;
    localStorage.setItem('ew-authed', '1');
    if (identity.name && identity.name !== CONFIG.name) {
      CONFIG.name = identity.name;
      localStorage.setItem('ew-name', identity.name);
    }
  }
}

function bounceToLogin() {
  if (identity || !authCfg?.login || CONFIG.token) return false;
  if (localStorage.getItem('ew-authed') !== '1') return false;
  const last = Number(sessionStorage.getItem('ew-login-bounce') ?? 0);
  if (Date.now() - last < 60_000) return false;
  sessionStorage.setItem('ew-login-bounce', String(Date.now()));
  location.href = authCfg.login;
  return true;
}

/** Resolve the verified identity before any UI reads CONFIG.name (main.js awaits this ahead of the join screen). */
export async function initIdentity() {
  await fetchIdentity();
  return identity;
}

/** The deployment's login URL, if identity is wired up. Only meaningful after initIdentity()/connect(). */
export function loginUrl() {
  return authCfg?.login ?? null;
}

export async function connect() {
  await fetchIdentity();
  if (!identity && authCfg?.required && authCfg?.login && !CONFIG.token) {
    location.href = authCfg.login;
    return;
  }
  if (bounceToLogin()) return;
  const early = globalThis.__ewEarlySocket;
  globalThis.__ewEarlySocket = null;
  if (early) {
    const wantJoin = JSON.stringify({ world: CONFIG.world, id: CONFIG.name,
      avatar: hooks.myAvatarPath(), token: CONFIG.token, ...(CONFIG.account ? { account: CONFIG.account } : {}) });
    const same = JSON.stringify(early.sent) === wantJoin;
    if (!early.failed && early.ws.readyState <= 1 && same) {
      net.status = 'connecting';
      bus.emit('net', net);
      net.ws = early.ws;
      joinRefusal = null; joinRefused = null;
      while (early.buffered.length) {
        const raw = early.buffered.shift();
        const at = early.arrived?.shift();
        let msg;
        try { msg = JSON.parse(raw); } catch { continue; }
        try { await handle(msg, at); } catch (e) { report(`net ${msg.type}`, e); }
      }
      wireSocket(net.ws);
      return;
    }
    if (!early.closeInfo && early.ws.readyState === 2) await new Promise((res) => {
      const prev = early.ws.onclose; early.ws.onclose = (ev) => { try { prev?.(ev); } finally { res(); } }; setTimeout(res, 2000);
    });
    if (same && early.closeInfo?.code >= 4000) {
      net.status = 'connecting';
      for (const raw of early.buffered) {
        let msg; try { msg = JSON.parse(raw); } catch { continue; }
        if (msg?.type === 'error') noteRefusal(msg.error, msg.refused ?? msg);
        if (msg?.type === 'refused') noteRefusal(refusalWords(msg), { code: msg.code });
      }
      onSocketClosed(early.closeInfo);
      return;
    }
    try { early.ws.close(); } catch { }
  }
  joinRefusal = null; joinRefused = null;
  net.status = 'connecting';
  bus.emit('net', net);
  net.ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  net.ws.onopen = () => { sendJoin(); };
  wireSocket(net.ws);
}

function wireSocket(ws) {
  ws.onclose = onSocketClosed;

  ws.onerror = () => { /* onclose always follows; nothing useful here */ };

  ws.onmessage = async (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    try { await handle(msg); } catch (e) { report(`net ${msg.type}`, e); }
  };
}

let joinRefusal = null, joinRefused = null;
const nameRefused = (r) => /^name-(taken|unusable)$/.test(r?.code);
// once in, an error is about a request, except one about the name: a new body joins again on the same socket
function noteRefusal(text, refused) { if ((!net.joined || nameRefused(refused)) && text) { joinRefusal = String(text); joinRefused = refused && typeof refused === 'object' ? refused : null; } }

function showRefusal(text) {
  net.status = 'rejected';
  bus.emit('net', net);
  failSays();
  refuseBoot(text);
  bus.emit('join-refused', { text });
}

/** The last word to someone who won't be dialled again: on the splash if they never got in (a toast is under it), else a toast. */
const sayFinal = (text) => (everJoined ? toast(text, 'warn', 60000) : showRefusal(text));

/** A refused name (close 4004) in a visitor's words: what's wrong, and `hint`, how the name's owner gets in. */
function nameRefusal(code) {
  const name = `"${CONFIG.name}"`;
  const next = CONFIG.authed ? 'Your name comes from the account you log in with, so change it there and then log in again.'
    : everJoined ? 'To come back in, pick another name.' : 'Pick another name.';
  if (code === 'name-taken') return {
    text: `${name} ${everJoined ? 'now belongs' : 'belongs'} to somebody else on this server. ${next}`,
    hint: 'If the name is yours, you can join with your token through your agent tools, but not from this page.' };
  return { text: `${/[<>"]/.test(CONFIG.name) ? 'A name can\'t have < > or " in it.' : `${name} can't be used as a name here.`} ${next}`, hint: '' };
}
/** Come in under another name: the answer to 'bad-name'. */
export function enterAs(name) {
  bus.emit('renaming', { name });   // before the change: what I hold (a seat) is under the name I still have
  setName(name);
  try { const u = new URL(location.href); if (u.searchParams.has('name')) { u.searchParams.set('name', name); history.replaceState(null, '', u); } } catch { }
  waitBoot('');
  return connect();
}

function onSocketClosed(ev) {
  const sock = ev?.target ?? null;
  failPending(sock);
  if (sock && net.ws && sock !== net.ws) { if (sock === intentionalClose) intentionalClose = false; return; }
  clearInterval(clockTimer); clockTimer = null;
  net.joined = false;
  resetPoseGate();
  const downSince = net.downSince;
  net.downSince = null;
  if (intentionalClose && (intentionalClose === true || intentionalClose === sock || !sock)) { intentionalClose = false; return; }
  if (pendingTravel) {
    const why = String(ev.reason ?? '');
    const text = joinRefusal || (
      ev.code === 4005 && why === 'full' ? `"${CONFIG.world}" is full`
      : /world-unavailable/i.test(why) ? `No accessible world named "${CONFIG.world}"`
      : /old-format/i.test(why) ? `"${CONFIG.world}" needs a format upgrade by the server operator`
      : ev.code === 4010 ? `You don't have access to "${CONFIG.world}"`
      : ev.code === 4006 ? `You can't enter "${CONFIG.world}"`
      : why || `Couldn't join "${CONFIG.world}"`);
    settleTravel({ ok: false, code: ev.code, reason: why || String(ev.code), text, refused: joinRefused });
    return;
  }
  if (ev.code === 4002) {
    net.status = 'rejected';
    bus.emit('net', net);
    failSays();
    toast(`"${CONFIG.name}" is open in another tab. Reload to use it here instead.`, 'warn', 60000);
    return;
  }
  if (ev.code === 4006) {
    net.status = 'rejected';
    bus.emit('net', net);
    failSays();
    if (forgetRefusedWorld()) return;
    sayFinal(`you were removed from this world — ${reloadHint('reload if you believe you may return')}`);
    return;
  }
  if (ev.code === 4010) {
    if (forgetRefusedWorld()) return;
    showRefusal(joinRefusal ?? `you're not in "${CONFIG.world}" — ${reloadHint('reload if your access changes')}`);
    return;
  }
  if (ev.code === 4011) {
    net.status = 'retrying';
    bus.emit('net', net);
    setTimeout(connect, redial.next(REDIAL.full));
    return;
  }
  // 4005 = a refused join (docs/reference/WIRE.md): final, except reason "full", which is transient and retried
  // with backoff. The server's `error` just before the close is shown; without one the close reason picks the words.
  if (ev.code === 4005 && String(ev.reason ?? '') === 'full') {
    const text = `${joinRefusal ?? `"${CONFIG.world}" is full`} — retrying automatically`;
    if (!waitBoot(text)) toast(text, 'warn', 8000);
    net.status = 'retrying';
    bus.emit('net', net);
    setTimeout(connect, redial.next(REDIAL.full));
    return;
  }
  if (ev.code === 4005 && joinRefused?.code === 'old-format') {
    showRefusal(OLD_FORMAT_SPLASH);
    showOldFormat(document.getElementById('splash'), joinRefused, CONFIG.world);
    return;
  }
  if (ev.code === 4005) {
    const why = String(ev.reason ?? '');
    showRefusal(joinRefusal ?? (
      /old-format/i.test(why) ? `"${CONFIG.world}" was saved by an older version of Eidoverse and needs a one-time conversion by whoever runs this server. Nothing is lost.`
      : /world-unavailable/i.test(why) ? `No accessible world named ${CONFIG.world}.`
      : /world name/i.test(why) ? `"${CONFIG.world}" is not a valid world name — check the link that brought you here`
      : `Couldn't join "${CONFIG.world}"${why ? ` (${why})` : ''} — reload to try again.`));
    return;
  }
  if (ev.code === 4003) {
    net.status = 'rejected';
    bus.emit('net', net);
    failSays();
    if (CONFIG.authed) {
      identity = null;
      CONFIG.authed = false;
      if (bounceToLogin()) return;
    }
    bus.emit('bad-key');
    return;
  }
  if (ev.code === 4004) {   // who you are was refused, and would be again: never redialled
    net.status = 'rejected';
    bus.emit('net', net);
    failSays();
    if (!nameRefused(joinRefused) || CONFIG.spectate || CONFIG.renderer) {
      sayFinal(`The server didn't let you in${joinRefusal ? `: ${joinRefusal}` : ''}. Reload to try again.`);
      return;
    }
    if (!everJoined) dropUnkeptAccount();
    waitBoot('waiting for a name');
    bus.emit('bad-name', { ...nameRefusal(joinRefused.code), login: CONFIG.authed ? loginUrl() : null });
    return;
  }
  net.status = 'retrying';
  waitBoot('');   // no longer "full": nobody answered
  net.downSince = downSince ?? performance.now();
  bus.emit('net', net);
  setTimeout(connect, redial.next());
}

/** One teardown for a departed participant (leave, kick/ban, the reconnect snapshot's roster prune), so the whole
 *  generation dies together: drag custody first (a drag sim holds bone references into the avatar about to be
 *  disposed), then the body and what hangs off it. `expected` makes the drop generation-conditional (dropRemote). */
export function teardownParticipant(id, expected) {
  if (expected && remotes.get(id) !== expected) return null;
  bus.emit('participant-teardown', id);
  const dropped = dropRemote(id, expected);
  return dropped;
}

let stalePresenceSeen = 0;
export const stalePresenceCount = () => stalePresenceSeen;
export const _dispatch = (msg) => handle(msg);
function noteStalePresence(id) {
  if (stalePresenceSeen++ >= 5) return;
  console.warn(`[net] presence for unannounced id "${id}" dropped (straggler from a departed generation?)`);
}

async function handle(msg, at) {
  if (drops(msg)) return;
  switch (msg.type) {
    case 'snapshot': startClock(); return onSnapshot(msg);

    case 'clock': if (msg.t0 !== undefined) noteRoundTrip(msg.t0, msg.t, localNow()); else noteServerTime(msg.t, at); break;

    case 'ping':
      if (net.ws?.readyState === 1) net.ws.send(JSON.stringify({ type: 'pong' }));
      break;

    case 'presence': {
      if (msg.id === net.myId) break;
      const r = remotes.get(msg.id);
      if (!r) { noteStalePresence(msg.id); break; }
      if (applyStalledWire(r, msg.stalled)) bus.emit('roster');
      break;
    }

    case 'your-rights': {
      if (msg.rights) {
        net.myRights = msg.rights;
        bus.emit('your-rights', net.myRights);
      }
      break;
    }

    case 'arrive':
      if (remotes.has(msg.id)) bus.emit('participant-teardown', msg.id);
      bus.emit('participant-session', { id: msg.id, session: msg.session });
      if (msg.actorId) identities.set(msg.id, msg.actorId);
      if (msg.guest) guests.add(msg.id); else guests.delete(msg.id);
      if (metPerson(msg)) sendUnheard();
      ensureRemote(msg.id, msg.avatar, { declares: msg.declares ?? null, authority: true });   // declares: PROTOCOL §6a, shown as said, never sorted into kinds
      if (!isHidden(msg.id)) logChat('*', `${msg.id} arrived`);
      bus.emit('roster');
      break;

    case 'leave':
      teardownParticipant(msg.id);
      if (!isHidden(msg.id)) logChat('*', `${msg.id} ${leavePhrase(leaveReasonOf(msg.reason))}`);
      bus.emit('roster');
      break;

    case 'frame': {
      noteServerTime(msg.t, at);
      let presenceChanged = false;
      for (const [id, pose] of Object.entries(msg.poses)) {
        if (id === net.myId) continue;
        const r = remotes.get(id);
        if (r) {
          if (applyPresenceWire(r, pose)) presenceChanged = true;
          pushPose(id, pose, msg.t);
        } else noteStalePresence(id);
      }
      if (presenceChanged) bus.emit('roster');
      break;
    }

    case 'drag': {
      bus.emit('drag', msg);
      break;
    }
    case 'drive': { bus.emit('drive', msg); break; }

    case 'history': case 'debug': {
      const p = pendingHistory.get(msg.reqId);
      if (p) { pendingHistory.delete(msg.reqId); p(msg); }
      break;
    }

    case 'sfu-offer': bus.emit('sfu-offer', msg); break;
    case 'sfu-route': bus.emit('sfu-route', msg); break;
    case 'sfu-cap':   bus.emit('sfu-cap', msg);   break;
    case 'video-answer': case 'video-error': case 'video-closed': case 'video-state': bus.emit(msg.type, msg); break;
    case 'relay-cred':
      window.__voiceRelayAbsent = false;
      bus.emit('relay-cred', msg);
      break;
    case 'voice-consent':
      bus.emit('voice-consent-ack', msg);
      break;
    case 'voice-service':
      bus.emit('voice-service', { state: msg.state, incarnation: msg.incarnation });
      break;
    case 'performed':
      bus.emit('performed', { actor: msg.id, seq: msg.seq, gen: msg.gen });
      break;
    case 'surface-transition':
      bus.emit('surface-transition', { actor: msg.id, surface: msg.surface, gen: msg.gen, retired: msg.retired });
      break;

    case 'caption':
      bus.emit('caption', { actor: msg.id, text: msg.text, utt: msg.utt, state: msg.state ?? null });
      break;

    case 'typing':
      // 'off' takes a cue down at once (voice-mouths.js's 🎙); anything else is a typing cue, held for 4 s
      if (msg.id !== net.myId && msg.state === 'off') remotes.get(msg.id)?.avatar?.setTyping(null);
      else if (msg.id !== net.myId) {
        noteTyping(msg.id);
        remotes.get(msg.id)?.avatar?.setTyping(msg.state);
      }
      break;

    case 'anim': {
      if (msg.id === net.myId) break;
      remotes.get(msg.id)?.avatar?.playAnimation(msg);
      break;
    }

    case 'puppet':
      bus.emit('puppet', msg);
      break;

    case 'bodydrag':
      bus.emit('bodydrag', msg);
      break;

    case 'holds':
      bus.emit('holds', msg.holds ?? {});
      break;

    case 'geom':
      bus.emit('lib-geom', msg.geom ?? {});
      break;

    case 'body-inbox':
      bus.emit('body-inbox', msg);
      break;
    case 'speech-state': onSpeechState(msg); break;
    case 'log': onLog(msg); break;
    case 'view': onView(msg); break;
    case 'reply': onReply(msg); break;

    case 'renderer-travel':
      if (CONFIG.renderer && CONFIG.roam && isWorldName(msg.world) && msg.world !== CONFIG.world) {
        CONFIG.world = msg.world; rejoin();
      }
      return;

    case 'capture':
      capture(msg).catch((e) => ({ error: `the renderer failed: ${e?.message ?? e}` }))   // a reply always goes, so the broker isn't left waiting
        .then((r) => net.ws?.send(JSON.stringify({ type: 'capture-result', id: msg.id, ...r })));
      return;

    case 'avatar-updated': {
      const fresh = `${msg.path}?v=${msg.v}`;
      forgetBytes(msg.path);
      bus.emit('avatar-updated', { ...msg, fresh });
      for (const [id, r] of remotes) {
        if ((r.wears ?? r.avatarPath)?.split('?')[0] === msg.path) ensureRemote(id, fresh);
      }
      logChat('*', `avatar "${msg.name}" updated (v${msg.v})`);
      break;
    }

    case 'avatar-profile-updated': {
      bus.emit('avatar-profile-updated', msg);
      break;
    }

    case 'defs-updated': {
      bus.emit('defs-updated', msg);
      break;
    }

    case 'world-forked': {
      const link = `${location.origin}/?world=${encodeURIComponent(msg.to)}`;
      logChat('*', `world copied — "${msg.from}" → "${msg.to}" — visit: ${link}`);
      toast(`copied to "${msg.to}" — open ?world=${msg.to} to visit`, 'info', 12000);
      break;
    }

    case 'world-founded': {
      const link = `${location.origin}/?world=${encodeURIComponent(msg.name)}`;
      logChat('*', `your new world "${msg.name}" is ready — you own it — visit: ${link}`);
      toast(`founded "${msg.name}" — open ?world=${msg.name} to go there`, 'info', 12000);
      bus.emit('world-founded', msg);
      break;
    }

    case 'world-reset': {
      toast(`${msg.by} reset "${msg.world}" to zero — reloading…`, 'warn', 4000);
      logChat('*', `${msg.by} reset this world to zero`);
      shadowReset();
      setTimeout(() => location.reload(), 1800);
      break;
    }

    case 'mod':
      for (const line of String(msg.text ?? '').split('\n')) logChat('*', line);
      break;
    case 'moderated':
      if (msg.you) { const until = msg.until ? ` until ${new Date(msg.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
        const what = msg.verb === 'mute' ? `muted your ${(msg.channels ?? ['voice', 'chat']).join(' and ')}` : msg.verb;
        logChat('*', `${msg.by} ${what}${until}${msg.reason ? ` — ${msg.reason}` : ''}`); bus.emit('moderated-me', msg); }
      else logChat('*', String(msg.text ?? ''));
      break;
    case 'warned':
      logChat('*', `${moderatorHeader(CONFIG.world)} — ${msg.by} warned you: ${String(msg.reason ?? '')}`, '', { links: false });
      bus.emit('warned', msg);
      break;
    case 'mod-state':
      net.modMuted = msg.muted && typeof msg.muted === 'object' ? msg.muted : {};
      bus.emit('roster');
      break;

    case 'reports-open': net.reportsOpen = msg.n; bus.emit('reports-open', msg.n); break;

    case 'notice':
      toast(String(msg.text ?? ''), 'warn', 20000);
      logChat('*', String(msg.text ?? ''));
      break;

    case 'refused':
      noteRefusal(refusalWords(msg), { code: msg.code });
      toast(refusalWords(msg), 'warn');
      break;

    case 'error':
      if (/no voice relay/i.test(String(msg.error ?? ''))) window.__voiceRelayAbsent = true;
      noteRefusal(msg.error, msg.refused ?? msg);
      if (!nameRefused(msg) && !pendingTravel) toast(msg.refused?.code === 'consent' ? `${msg.refused.reason}. ${refusalFix(msg.refused.class, CHORD)}` : msg.error, 'warn');
      bus.emit('verb-refused', { error: String(msg.error ?? '') });
      break;
  }
}

async function onSnapshot(msg) {
  if (!msg.state) {
    replica.reset(); report('snapshot', new Error('the server sent no world snapshot (an old server?)'));
    net.joined = false; net.status = 'rejected'; bus.emit('net', net); failSays();
    sayFinal('Server version is too old for this client — reload once it is updated.');
    intentionalClose = net.ws ?? true; try { net.ws?.close(4000); } catch { }
    return;
  }
  net.myRights = msg.yourRights ?? { role: 'builder', gen: true };
  if (msg.world && lastNoticedZone && msg.world !== lastNoticedZone.world) { lastNoticedZone = null; }
  net.speechState = null; bus.emit('speech-state', null);
  if (msg.avatars) { net.avatars = msg.avatars; bus.emit('avatars', msg.avatars); }
  bus.emit('your-rights', net.myRights);
  markPhase('connect', 1);
  net.joined = true;
  resetPoseGate();
  net.joinSeq++;
  redial.reset();
  everJoined = true;
  if (!CONFIG.authed && !CONFIG.spectate && !CONFIG.renderer) keepAccount();
  worldSaved = false;
  net.status = 'live';
  net.downSince = null;
  net.myId = msg.you;
  globalThis.__voiceRelayAbsent = msg.voice === false;   // before 'net' below, which asks for a voice connection
  net.mySub = msg.yourSub ?? null;
  net.renameAfter = msg.renameAfter ?? null; net.renameCooldownDays = msg.renameCooldownDays ?? null;
  if (msg.renameRefused) { const d = new Date(msg.renameRefused.until);
    toast(`Still “${msg.you}” — names can change once every ${msg.renameCooldownDays} days (“${msg.renameRefused.tried}” available ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}).`, 'info', 12000); }
  const you = nameFromJoinAck(msg.you, { renderer: CONFIG.renderer, spectate: CONFIG.spectate, verified: !!msg.yourSub });
  if (you && you !== CONFIG.name && !msg.renameRefused) {
    CONFIG.name = you;
    localStorage.setItem('ew-name', you);
    toast(`you're appearing as “${msg.you}”`, 'info', 8000);
  } else if (msg.renameRefused) { CONFIG.name = msg.you; localStorage.setItem('ew-name', msg.you);
    try { const u = new URL(location.href); if (u.searchParams.has('name')) { u.searchParams.set('name', msg.you); history.replaceState(null, '', u); } } catch { } }
  const nextWorldId = typeof msg.world === 'string' ? msg.world : null;
  const nextActorId = !msg.guest && typeof msg.actor === 'string' ? msg.actor : null;
  const scopeSwitched = (onSnapshot._worldId !== undefined && onSnapshot._worldId !== nextWorldId)
    || (onSnapshot._actorId !== undefined && onSnapshot._actorId !== nextActorId);
  onSnapshot._worldId = nextWorldId;
  onSnapshot._actorId = nextActorId;
  if (scopeSwitched) {
    lastSeq = -1;
    if (shadowState.hydrated) { shadowReset(); bus.emit('world-reset'); }
  }
  const rejoin = lastSeq >= 0;
  if (rejoin) void resyncChatAfter(lastSeq);
  if (typeof msg.throughSeq === 'number' && msg.throughSeq > lastSeq) lastSeq = msg.throughSeq;
  bus.emit('net', net);
  bus.emit('participant-sessions', msg.present ?? []);
  bus.emit('surfaces', [...(msg.present ?? []),
    ...(msg.yourSurfaces?.length ? [{ id: msg.you, surfaces: msg.yourSurfaces }] : [])]);

  if (msg.recording && !onSnapshot._noted) {
    onSnapshot._noted = true;
    logChat('*', '⏺ this performance is being recorded (movement + chat, for the archive)');
  }

  const s = hooks.myState;
  const skipRestore = skipRestoreOnNextSnapshot;
  skipRestoreOnNextSnapshot = false;
  if (msg.restore && !restoredPose && !skipRestore && (!s || s.speed === 0)) {
    restoredPose = true;
    hooks.onRestore(msg.restore);
  }
  restoredPose = true;

  const present = new Set(msg.present.map((p) => p.id));
  for (const id of [...remotes.keys()]) if (!present.has(id)) teardownParticipant(id);

  identities.clear(); guests.clear(); if (msg.actor) net.you = msg.actor;
  // Snapshot occupancy synchronously BEFORE ensureRemote() resolves asynchronously, so arrival spawn spread sees
  // everyone already in the world (and simultaneous pose-less joiners get distinct burst slots).
  const snapById = new Map();
  let snapArrivingSlot = 0;
  for (const p of msg.present) {
    if (p.actorId) identities.set(p.id, p.actorId);
    if (p.guest) guests.add(p.id);
    metPerson(p);
    if (Array.isArray(p.pose?.p) && p.pose.p.length === 3) {
      snapById.set(p.id, { x: p.pose.p[0], y: p.pose.p[1], z: p.pose.p[2], r: bodyAvoidRadius(null, p.pose.scale) });
    }
    else snapArrivingSlot++;
    ensureRemote(p.id, p.avatar, { declares: p.declares ?? null, stalled: !!p.stalled, presence: p.pose?.presence, authority: true })
      .catch((e) => report(`present ${p.id}`, e));
  }
  net.arrivalSpread = { byId: snapById, arrivingSlot: snapArrivingSlot };

  if (!replica.adopt(msg)) {
    report('snapshot', new Error(`unknown-version: the world speaks ${msg.dialect} v${msg.v}; this page reads another`));
    net.joined = false; net.status = 'rejected'; bus.emit('net', net); failSays();
    toast(`${NEWER_ENGINE} (world format: ${msg.dialect} v${msg.v})`, 'warn', 60000);
    return;
  }
  for (const p of msg.present) if (p.pose) pushPose(p.id, p.pose);   // after the world (a seat is one of its things), before the bodies: each loads the clip it's in
  net.requires = Array.isArray(msg.requires) ? msg.requires : [];   // the features this world declares (shared/protocol/features.js)
  bus.emit('my-acts', msg.mine ?? []); bus.emit('snapshot-adopted'); bus.emit('holds', msg.holds ?? {});
  shadowHydrate(replica.view(msg.chat), typeof msg.throughSeq === 'number' ? msg.throughSeq : -1);
  rememberWorld();
  forgetEmptyWorld();

  if (nextWorldId && Array.isArray(msg.redactedSays) && msg.redactedSays.length) {
    bus.emit('redacted-says', { worldId: nextWorldId, seqs: msg.redactedSays });
  }
  const rc = msg.chat?.recentChat ?? [];
  noteHistoryContext({
    total: msg.chat?.chatTotal ?? null,
    floored: msg.chat?.floored === true,
    shown: rc.length,
    spanMs: rc.length > 1 ? rc[rc.length - 1].ts - rc[0].ts : null,
    rejoin,
    worldId: nextWorldId,
    actorId: nextActorId,
  });

  const initialPending = pending(P.FAR);
  if (initialPending > 0) {
    markPhase('world', Math.max(0.15, 1 - initialPending / (initialPending + 1)));
    const tickProgress = setInterval(() => {
      const left = pending(P.FAR);
      markPhase('world', 1 - 0.85 * (left / initialPending));
      if (!left) { clearInterval(tickProgress); markPhase('world', 1); }
    }, 200);
  } else markPhase('world', 1);
  if (hiddenPeople().length) sendUnheard();
  bus.emit('hydrated');
  bus.emit('roster');
  hooks.onSnapshotDone();
  settleTravel({ ok: true, world: nextWorldId ?? CONFIG.world });
  flushSays();
}
