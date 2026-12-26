import { bus } from '../base.js';
import { CONTACT_POINTS, canonicalPoint } from '../../../shared/contact.js';
import { limbEnd, meetingLimb } from '../../../shared/reach-order.js';
import { Holds, apartWords, ended, letGoWords, limbWord } from '../../../shared/holding.js';
import { deriveLandmarks, landmarkWorld } from '../avatar/landmarks.js';
import { meetTarget } from '../avatar/meeting.js';
import {
  REACH_LIMBS, defaultReachLimb,
  isReachLimbName, TOUCH_GAP, normalizeReachBag, normalizeReachTarget, sameReach,
  reachTargetsWho, diffReach, classifyIncomingReach,
} from '../../../shared/reach-wire.js';

export const limbLabel = limbWord;

let hooks = {
  me: () => null,
  myId: () => null,
  avatarOf: () => null,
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
  const bag = normalizeReachBag(sample?.reach);
  const prev = r.lastReach ?? null;
  if (bag === prev) return;
  const limbs = new Set([...Object.keys(bag ?? {}), ...Object.keys(prev ?? {})]);
  for (const limb of limbs) {
    if (!isReachLimbName(limb)) continue;
    const d = bag?.[limb] ?? null, p = prev?.[limb] ?? null;
    if (d && (!p || !sameReach(p, d))) {
      r.avatar?.setReach(limb, resolveEntryFn(r.id, limb, d), { relation: d.t, palm: d.palm, meets: meetsFn(r.id, limb, d.t) });
    } else if (!d && p) {
      r.avatar?.clearReach(limb);
    } else if (d && r.avatar && !r.avatar._limp && !r.avatar._reach?.has(limb)) {
      r.avatar.setReach(limb, resolveEntryFn(r.id, limb, d), { relation: d.t, palm: d.palm, meets: meetsFn(r.id, limb, d.t) });
    }
  }
  r.lastReach = bag;
}

/** Reach/touch/release events off the raw sample stream, apart from applyRemoteReach (which waits for the avatar)
 *  so a touch during a VRM load is still heard. Edge-triggered; a body first seen mid-reach seeds silently. */
export function noteReachEvents(r, pose) {
  const bag = normalizeReachBag(pose?.reach);
  const prev = r.lastReachEvt;
  if (bag === null && prev == null) { r.lastReachEvt = null; return; }
  const myId = hooks.myId();
  if (prev !== undefined && myId) {
    for (const ev of diffReach(prev, bag, myId)) {
      if (ev.type === 'touch' && meetsFn(r.id, ev.limb, ev.entry.t)?.()) continue;   // noteHolds says it
      bus.emit(ev.type, { who: r.id, limb: ev.limb, point: ev.entry?.t?.point, entry: ev.entry });
    }
  }
  r.lastReachEvt = bag;
}


let myBag = null;
let tryCount = 0;
/** My limbs' tries, by limb: `n` as the wire carries it, `shown` once the relay has said so, `report` what to do when it does. */
const myTries = new Map();

/** Another connection answers each hand again: what the last one said no longer stands. */
bus.on('snapshot-adopted', () => { for (const mine of myTries.values()) mine.shown = false; holds.drop(); });

/** The relay's answer about one limb of mine (server/reach-gate.ts: reach-shown, reach-refused, reach-revoked). A no ends the
 *  reach here too. Returns whether the hand had been shown until now, or null when it's about a try I've replaced or let go. */
export function reachAnswered(m) {
  const mine = myTries.get(m.limb), had = mine?.shown;
  if (!mine || (m.n !== undefined && mine.n !== m.n)) return null;   // a relay from before numbered tries repeats no `n`
  if (m.type === 'reach-shown') { const { report } = mine; mine.shown = true; mine.report = null; report?.(); }
  else {
    for (const h of holds.drop(m.limb)) bus.emit('holding', ended(h, `your ${limbLabel(m.limb)} is no longer shown`));
    clearMyReach(m.limb);
  }
  return { had };
}

const holds = new Holds();
/** My limbs that reach for somebody's who reach back, as this screen draws them (shared/holding.js). */
function myMeetings() {
  const me = hooks.me(), out = [];
  if (!me) return out;
  const there = (av, limb) => { const s = av.trackedArms?.[limb] ? null : av.reachStatus?.()[limb];
    return av.trackedArms?.[limb] || (!!s && s.weight > 0.5 && Number.isFinite(s.gap) && s.gap <= TOUCH_GAP && !(s.bound ?? []).includes('no-target')); };
  for (const [limb, { t }] of Object.entries(myBag ?? {})) {
    const theirs = meetsFn(hooks.myId(), limb, t)?.();
    if (!theirs) continue;
    const them = hooks.avatarOf(t.who), m = { with: t.who, limb, theirs };
    if (me.trackedArms?.[limb] && them.trackedArms?.[theirs]) { out.push({ ...m, state: 'unknown', why: 'both hands are tracked by headsets' }); continue; }
    const a = me.palmNow?.(limb)?.pos, b = them.palmNow?.(theirs)?.pos;
    out.push({ ...m, state: there(me, limb) && there(them, theirs) ? 'holding' : 'apart',
      ...(a && b ? { short: { sideways: Math.hypot(a[0] - b[0], a[2] - b[2]), height: Math.abs(a[1] - b[1]) } } : {}) });
  }
  return out;
}
const HOLDS_EVERY_MS = 500;
let holdsAt = -Infinity;
/** Once per frame: says when I begin to hold somebody's hand and when it ends, as an agent hears it. */
export function noteHolds(now) {
  if ((!myBag && !holds.size) || now - holdsAt < HOLDS_EVERY_MS) return;
  holdsAt = now;
  const gone = (m) => {
    if (myBag?.[m.limb]?.t.who !== m.with) return `your ${limbLabel(m.limb)} let go`;
    clearMyReach(m.limb);
    return letGoWords(m, !!hooks.avatarOf(m.with));
  };
  for (const said of holds.note(myMeetings(), gone)) bus.emit('holding', said);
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
  const mine = myTries.get(limb);
  const myId = hooks.myId();
  const whose = who === myId ? 'your own' : `${who}'s`;
  const lw = limbLabel(limb);
  logChatFn?.('*', `you reach for ${whose} ${point} (${lw})…`);
  const sched = opts?.schedule ?? setTimeout;
  const report = () => {
    const met = myMeetings().find((m) => m.limb === limb);
    if (met?.state === 'holding') return;   // noteHolds says it
    if (met?.state === 'apart') { logChatFn?.('*', apartWords(met)); return; }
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
  const dropped = clearMyReachesAt(who);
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
  let t = spec;
  if (typeof spec === 'string') t = { who: hooks.myId(), point: spec };
  else if (Array.isArray(spec) && spec.length === 2 && typeof spec[1] === 'string') t = { who: spec[0], point: spec[1] };
  else if (Array.isArray(spec) && spec.length === 3) t = { p: spec };
  const target = normalizeReachTarget(t);
  if (!target) return 'unusable target — a contact point name, [who, point], [x,y,z], or {p, space}';
  const entry = { t: target, ...(opts.palm === false ? { palm: false } : {}), n: ++tryCount };
  const again = !!myBag?.[limb] && sameReach(myBag[limb], entry) && !!myTries.get(limb)?.shown;   // the hand they see hasn't moved
  me._reachOwner = hooks.myId();
  if (!me.setReach(limb, resolveEntryFn(hooks.myId(), limb, entry), { ...opts, relation: target, meets: meetsFn(hooks.myId(), limb, target) })) return `no reachable chain "${limb}"`;
  myBag = { ...(myBag ?? {}), [limb]: entry };
  myTries.set(limb, { n: entry.n, shown: again, report: null });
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

/** Drop my own outgoing reach(es) aimed at `targetId` (optionally only `limb`), leaving other reaches intact.
 *  Returns the list of dropped limb keys. */
export function clearMyReachesAt(targetId, limb = null) {
  if (!myBag) return [];
  const dropped = [];
  for (const [l, entry] of Object.entries(myBag)) {
    if (limb && l !== limb) continue;
    const hit = targetId ? reachTargetsWho(entry, targetId) : true;
    const bare = !entry?.t?.who && !entry?.t?.space;
    if (hit || (limb && bare)) { clearMyReach(l); dropped.push(l); }
  }
  return dropped;
}

/** Active incoming reaches currently aimed at `myId` across `remotes`, distinguishing contact vs out-of-range vs tracking. */
export function incomingReaches(myId, remoteMap) {
  if (!myId || !remoteMap) return [];
  const out = [];
  for (const [id, r] of remoteMap) {
    if (id === myId) continue;
    const bag = r?.lastReach ?? normalizeReachBag(r?.lastPose?.reach);
    if (!bag) continue;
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
 *  reach for nothing, so the field leaves the wire. */
export function myReachBag() {
  if (!myBag) return undefined;
  const status = hooks.me()?.reachStatus?.() ?? {};
  let changed = false;
  const out = {};
  for (const [limb, entry] of Object.entries(myBag)) {
    const s = status[limb];
    const arrived = !!s && s.weight > 0.5 && Number.isFinite(s.gap) && s.gap <= TOUCH_GAP
      && !(s.bound ?? []).includes('no-target');
    if (arrived !== !!entry.reached) {
      out[limb] = arrived ? { ...entry, reached: true } : (({ reached: _, ...e }) => e)(entry);
      changed = true;
    } else out[limb] = entry;
  }
  if (changed) myBag = out;
  return myBag;
}
