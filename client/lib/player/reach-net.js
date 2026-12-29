import { bus } from '../base.js';
import { CONTACT_POINTS, canonicalPoint } from '../../../shared/contact.js';
import { limbEnd, meetingLimb } from '../../../shared/reach-order.js';
import { apartWords, heldLimbs, limbWord, meetAt, meetingEvents } from '../../../shared/reach-meet.js';
import { serverNow } from '../server-clock.js';
import { isHidden } from '../hidden.js';
import { deriveLandmarks, landmarkWorld } from '../avatar/landmarks.js';
import {
  REACH_LIMBS, defaultReachLimb,
  isReachLimbName, TOUCH_GAP, normalizeReachTarget, reachOf, sameAim, sameReach,
  reachTargetsWho, classifyIncomingReach,
  answersTry, arrives, POSE_OLD_MS,
} from '../../../shared/reach-wire.js';

export const limbLabel = limbWord;

let hooks = {
  me: () => null,
  myId: () => null,
  avatarOf: () => null,
  actorOf: () => null,
  /** Somebody's record (remotes.js), or null. */
  remoteOf: () => null,
};
export function initReachNet(h) { hooks = { ...hooks, ...h }; }

function contactFrameOf(avatar, point, standoff = 0.02) {
  if (!avatar) return null;
  avatar.__marks ??= deriveLandmarks(avatar);
  const name = canonicalPoint(point, avatar.__marks);
  const e = name ? avatar.__marks.get(name) : null;
  const hit = e && landmarkWorld(e, standoff);
  return hit ? { pos: hit.pos.toArray(), normal: hit.normal.toArray() } : null;
}

const limbAt = (who, point) => limbEnd(point, contactSpecsOf(who) ?? CONTACT_POINTS, hooks.avatarOf(who)?.bodyTags?.chains);
/** A reach of mine meets nobody's until the relay has shown it: until then the others don't see it. */
const seen = (who, limb) => who !== hooks.myId() || !!myTries.get(limb)?.shown;
const reachTargetOf = (who, limb) => (seen(who, limb) ? hooks.avatarOf(who)?._reach?.get(limb)?.relation : undefined);
/** The limb this reach meets: the one it's aimed at, when that one is aimed back. For setReach's `meets`. */
const meetsFn = (ownerId, limb, t) => (t.who === undefined || t.who === ownerId ? null : () => (seen(ownerId, limb) ? meetingLimb(ownerId, limb, t, reachTargetOf, limbAt) : null));

const lerp = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
/** What my limb reaches for while theirs reaches back. `alone` is what it would reach for if theirs didn't, and theirs
 *  easing in or out moves mine between the two. A hand a headset tracks stays where it is, and the other comes to it. */
function meetTarget(me, limb, them, theirs, alone) {
  if (me?.trackedArms?.[limb] || them.trackedArms?.[theirs]) { const palm = them.palmNow(theirs); return palm ? { ...palm, meet: true } : alone; }
  const mine = me?._reach?.get(limb), other = them._reach.get(theirs);
  if (!mine?.free || !other.free) return alone;
  const place = meetAt(mine.free, other.free), normal = place.normals[0], k = other.weight;
  if (!alone || k > 0.99) return { pos: place.pos, normal, meet: true };
  return { pos: lerp(alone.pos, place.pos, k), normal: lerp(alone.normal, normal, k), meet: true };
}

function resolveEntryFn(ownerId, limb, entry) {
  const t = entry.t;
  if (t.who !== undefined) {
    const standoff = t.standoff ?? 0.02, meets = meetsFn(ownerId, limb, t);
    return () => {
      const them = hooks.avatarOf(t.who), hit = contactFrameOf(them, t.point, standoff), theirs = meets?.();
      return theirs ? meetTarget(hooks.avatarOf(ownerId), limb, them, theirs, hit) : hit;
    };
  }
  const p = t.p;
  if (!t.space) return () => p;
  const frameOf = t.space === 'self' ? () => hooks.avatarOf(ownerId) : () => hooks.avatarOf(t.space);
  return () => {
    const av = frameOf();
    if (!av) return null;
    const v = (av.__reachScratch ??= av.root.position.clone());
    v.set(p[0], p[1], p[2]);
    av.root.localToWorld(v);
    return [v.x, v.y, v.z];
  };
}

export function applyRemoteReach(r, sample) {
  if (r.avatar) r.avatar._reachOwner = r.id;
  const bag = reachOf(sample);
  const prev = r.lastReach ?? null;
  const limbs = new Set([...Object.keys(bag), ...Object.keys(prev ?? {})]);
  for (const limb of limbs) {
    if (!isReachLimbName(limb)) continue;
    const d = bag[limb] ?? null, p = prev?.[limb] ?? null;
    if (!d) r.avatar?.clearReach(limb);
    else if (!p || !sameReach(p, d) || (r.avatar && !r.avatar._limp && !r.avatar._reach?.has(limb))) {
      r.avatar?.setReach(limb, resolveEntryFn(r.id, limb, d), { relation: d.t, palm: d.palm, meets: meetsFn(r.id, limb, d.t) });
    }
  }
  r.lastReach = bag;
}

/** Reach/touch/release events off the raw sample stream, apart from applyRemoteReach (which waits for the avatar)
 *  so a touch during a VRM load is still heard. Edge-triggered; a body first seen mid-reach seeds silently. */
export function noteReachEvents(r, pose) {
  const bag = reachOf(pose);
  const prev = r.lastReachEvt;
  r.lastReachEvt = bag;
  if (prev !== undefined && hooks.myId()) {
    for (const ev of theirHands(r.id, prev, bag)) bus.emit(ev.type, { who: r.id, limb: ev.limb, point: ev.entry?.t?.point, entry: ev.entry });
  }
  tellHeld();
}


let myBag = null;
let tryCount = 0;
/** My limbs' tries, by limb: `n` as the wire carries it, `shown` once the relay has said so, `report` what to do when it does,
 *  `told` once I've heard that it holds somebody's. */
const myTries = new Map();

const shownReaches = () => Object.fromEntries(Object.entries(myBag ?? {}).filter(([limb]) => myTries.get(limb)?.shown));
/** My limbs that meet somebody's, by the newest poses (heldLimbs). */
const myMeetings = () => heldLimbs(hooks.myId(), (who) => {
  const last = hooks.remoteOf(who)?.buf.at(-1);
  return who === hooks.myId() ? shownReaches() : last ? reachOf(last, serverNow() - last.t > POSE_OLD_MS) : null;
}, limbAt);
/** Say that a limb of mine holds one of theirs, once for each reach of mine. Asked when a pose of theirs comes and when mine goes. */
function tellHeld() {
  for (const pair of myMeetings()) {
    const mine = myTries.get(pair.limb);
    if (pair.holding && !mine.told) { mine.told = true; bus.emit('touch', { who: pair.with, limb: pair.theirs, pair }); }
  }
}
function end(pair) { clearMyReach(pair.limb); bus.emit('release', { who: pair.with, limb: pair.theirs, pair }); }
/** From one pose of theirs to the next: my hand goes down with one it met. Returns the other events. */
function theirHands(who, before, after) {
  const { ended, events } = meetingEvents(hooks.myId(), shownReaches(), who, before, after, limbAt);
  ended.forEach(end);
  return events;
}
/** They leave, or come in anew. Whom I block I don't reach for at all, and that isn't said. */
bus.on('participant-teardown', (who) => {
  if (isHidden(who)) releaseReachAt(who);
  theirHands(who, hooks.remoteOf(who)?.lastReachEvt, {});
});
/** I came in anew, which for the others is that I left. The world answers each hand that still reaches again. */
function cameAnew() {
  for (const p of myMeetings()) end({ ...p, anew: true });
  for (const mine of myTries.values()) mine.shown = false;
  for (const e of Object.values(myBag ?? {})) delete e.reached;
}
bus.on('participant-sessions', cameAnew);   // before the poses it brings (net.js onSnapshot)
bus.on('body-changing', cameAnew);
/** Another body reaches for what the last one did, with the limbs it has. */
bus.on('avatar-worn', () => { if (hooks.me()) for (const [limb, e] of Object.entries(myBag ?? {})) if (setMyReach(limb, e.t, e)) clearMyReach(limb); });

/** The relay's answer about one limb of mine (server/reach-gate.ts: reach-shown, reach-refused, reach-revoked). A no ends the
 *  reach here too. Returns whether the hand had been shown until now, or null when it's about a try I've replaced or let go. */
export function reachAnswered(m) {
  const mine = myTries.get(m.limb), had = mine?.shown;
  if (!mine || !answersTry(m, { n: mine.n, t: myBag?.[m.limb]?.t ?? {} }, hooks.actorOf)) return null;
  if (m.type === 'reach-shown') { const { report } = mine; mine.shown = true; mine.report = null; report?.(); }
  else clearMyReach(m.limb);
  return { had };
}

/** How far apart two palms are drawn, or null when one isn't. */
function palmsApart({ limb, with: who, theirs }) {
  const a = hooks.me()?.palmNow?.(limb)?.pos, b = hooks.avatarOf(who)?.palmNow?.(theirs)?.pos;
  return a && b ? { sideways: Math.hypot(a[0] - b[0], a[2] - b[2]), height: Math.abs(a[1] - b[1]) } : null;
}
/** Active reach chains advertised by my current body (from bodyTags.chains, falling back to REACH_LIMBS on untagged/capsule VRMs). */
export function myReachLimbs() {
  const me = hooks.me();
  if (!me) return [];
  const bt = me.bodyTags;
  const chains = bt?.ok ? (bt.chains ?? {}) : null;
  return chains ? Object.keys(chains) : [...REACH_LIMBS];
}
export function myDefaultReachLimb() {
  const me = hooks.me();
  if (!me) return null;
  const bt = me.bodyTags;
  const chains = bt?.ok ? (bt.chains ?? {}) : null;
  return defaultReachLimb(chains);
}
/** Contact point specs advertised by `who`'s loaded body (null when `who` has no loaded avatar). */
export function contactSpecsOf(who) {
  const av = hooks.avatarOf(who);
  if (!av) return null;
  return av.vrm?.userData?.contactSpecs ?? CONTACT_POINTS;
}
/** My active outgoing reaches currently aimed at `targetId`. */
export function myReachesAt(targetId) {
  if (!myBag || !targetId) return [];
  const out = [];
  for (const [limb, entry] of Object.entries(myBag)) {
    if (!reachTargetsWho(entry, targetId)) continue;
    out.push({ limb, point: entry.t?.point ?? null, reached: !!entry.reached });
  }
  return out;
}

/** Shared execution path for `/touch` and the right-click person menu: starts reaching, and once the relay shows
 *  the hand says how far it gets (a no is local-body.js's to say). */
export function reachToward(limb, who, point, logChatFn = null, opts = null) {
  const err = setMyReach(limb, { who, point });
  if (err) { logChatFn?.('*', err); return err; }
  const mine = myTries.get(limb); mine.told = false;   // asked again, told again
  const myId = hooks.myId();
  const whose = who === myId ? 'your own' : `${who}'s`;
  const lw = limbLabel(limb);
  logChatFn?.('*', `you reach for ${whose} ${point} (${lw})…`);
  const sched = opts?.schedule ?? setTimeout;
  const report = () => {
    const pair = myMeetings().find((p) => p.limb === limb);
    if (pair) { if (!pair.holding) logChatFn?.('*', apartWords(pair, { short: palmsApart(pair), why: 'one of the two bodies isn\'t drawn here yet' })); return; }
    const s = hooks.me()?.reachStatus?.()?.[limb];
    if (!s || !Number.isFinite(s.gap)) return;
    if (s.gap <= TOUCH_GAP) {
      logChatFn?.('*', `…your ${lw} reaches ${whose} ${point} (endpoint gap ${Math.round(s.gap * 1000)}mm) — tracking continues until /letgo`);
    } else {
      logChatFn?.('*', `…${s.gap.toFixed(2)}m short${s.bound?.length ? ` (${s.bound.join(', ')})` : ''} — your ${lw} stays reaching; step closer and it will land`);
    }
  };
  sched(() => {
    if (myTries.get(limb) !== mine) return;
    if (mine.shown) return report();
    mine.report = report;
    logChatFn?.('*', `…the world hasn't said yet whether your ${lw} is shown`);
  }, 600);
  return null;
}

/** Release path for the right-click person menu. */
export function releaseReachAt(who, logChatFn = null) {
  const dropped = myReachesAt(who).map((r) => r.limb);
  for (const limb of dropped) clearMyReach(limb);
  if (!dropped.length) return [];
  if (dropped.length === 1) logChatFn?.('*', `you lower your ${limbLabel(dropped[0])}`);
  else logChatFn?.('*', `you let go of ${who}`);
  return dropped;
}

/**
 * Reach with my own body. `spec` shapes (generous: this is the EW console surface):
 *   'head_top'                      a name on my own body
 *   ['mythos', 'shoulder_l']        a landmark on someone
 *   [x, y, z]                       a world point
 *   { who, point, standoff? }       the wire form, spelled out
 *   { p, space? }                   a point in 'world' | 'self' | '<id>' frame
 * Returns null on success or a string saying what was wrong.
 */
export function setMyReach(limb, spec, opts = {}) {
  const me = hooks.me();
  if (!me) return 'no body yet';
  if (me._limp) return 'your body is limp, so its arms can\'t reach: get up first';
  let t = spec;
  if (typeof spec === 'string') t = { who: hooks.myId(), point: spec };
  else if (Array.isArray(spec) && spec.length === 2 && typeof spec[1] === 'string') t = { who: spec[0], point: spec[1] };
  else if (Array.isArray(spec) && spec.length === 3) t = { p: spec };
  const target = normalizeReachTarget(t);
  if (target?.point) target.point = canonicalPoint(target.point, contactSpecsOf(target.who)) ?? target.point;   // the relay's name for it
  if (!target) return 'unusable target — a contact point name, [who, point], [x,y,z], or {p, space}';
  const entry = { t: target, ...(opts.palm === false ? { palm: false } : {}), n: ++tryCount };
  const was = myTries.get(limb), again = !!myBag?.[limb] && sameAim(myBag[limb], entry);   // the hand they see hasn't moved
  me._reachOwner = hooks.myId();
  if (!me.setReach(limb, resolveEntryFn(hooks.myId(), limb, entry), { ...opts, relation: target, meets: meetsFn(hooks.myId(), limb, target) })) return `no reachable chain "${limb}"`;
  myTries.set(limb, { n: entry.n, shown: again && !!was?.shown, told: again && was?.told, report: null });
  myBag = { ...(myBag ?? {}), [limb]: again && myBag[limb].reached ? { ...entry, reached: true } : entry };
  return null;
}

export function clearMyReach(limb = null) {
  hooks.me()?.clearReach(limb);
  if (limb == null) { myBag = null; myTries.clear(); return; }
  myTries.delete(limb);
  if (myBag && myBag[limb]) {
    const { [limb]: _, ...rest } = myBag;
    myBag = Object.keys(rest).length ? rest : null;
  }
}

/** Active incoming reaches currently aimed at `myId` across `remotes`, distinguishing contact vs out-of-range vs tracking. */
export function incomingReaches(myId, remoteMap) {
  if (!myId || !remoteMap) return [];
  const out = [];
  for (const [id, r] of remoteMap) {
    if (id === myId) continue;
    const bag = r?.lastReachEvt ?? r?.lastReach ?? reachOf(r?.lastPose);
    const solved = r?.avatar?.reachStatus?.() ?? {};
    for (const limb of Object.keys(bag)) {
      if (!isReachLimbName(limb)) continue;
      const entry = bag[limb];
      if (!entry || !reachTargetsWho(entry, myId)) continue;
      const { contact, state } = classifyIncomingReach(solved[limb], entry);
      out.push({ from: id, limb, point: entry.t?.point ?? null, contact, state });
    }
  }
  return out;
}

/** What sendPose carries this packet: the bag, with `reached` set from my solver's last frame; undefined when I
 *  reach for nothing, so the field leaves the wire. A hand hasn't `reached` before the world has shown it. */
export function myReachBag() {
  if (!myBag) return undefined;
  const status = hooks.me()?.reachStatus?.() ?? {};
  let changed = false;
  const out = {};
  for (const [limb, entry] of Object.entries(myBag)) {
    const s = status[limb], known = s?.weight > 0.5 && Number.isFinite(s.gap) && !s.bound?.includes('no-target');
    const there = known && myTries.get(limb)?.shown && arrives(s.gap, entry.reached);
    if (there !== !!entry.reached) {
      out[limb] = there ? { ...entry, reached: true } : (({ reached: _, ...e }) => e)(entry);
      changed = true;
    } else out[limb] = entry;
  }
  if (changed) myBag = out;
  tellHeld();
  return myBag;
}
