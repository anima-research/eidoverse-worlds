import { THREE, camera, scene } from '../core.js';
import { report, angleDelta, CONFIG, bus } from '../base.js';
import { makeAvatar, makeCapsuleAvatar } from '../avatar/avatar.js';
import { onceAnimOf } from '../../../shared/once-anim.js';
import { avatarMounts, setBodySeat } from '../world.js';
import { driveOccupied, releaseOccupied } from '../avatar/occupy-body.js';
import { declareOccupyState, clearOccupyState } from './occupants.js';
import { applyRemoteReach, noteReachEvents } from './reach-net.js';
import { settleMeetings } from '../avatar/meeting.js';
import { syncClipPhase } from '../avatar/pose-clips.js';
import { applyWingFoldPresence } from '../../../shared/wing-presence.js';
import { poseChannels, setOwn } from '../../../shared/humanoid.js';
import { applyPresenceWire, applyStalledWire, applyVoiceWire, applyBodyWire, sampleTime } from '../../../shared/presence-wire.js';
import { applyRemoteXR, resetFingers } from '../xr/xr-body.js';
import { distanceGuard, intrudesDistanceGuard } from './distance-guard.js';
import { isHidden } from '../hidden.js';
import { plainPose } from '../../../shared/hidden.js';

export const remotes = new Map();

const HIDDEN_BODY = 'hidden';
const loadBody = (r, path) => path === HIDDEN_BODY ? Promise.resolve(makeCapsuleAvatar(r.id, { hidden: true })) : CONFIG.params.has('capsule') ? Promise.reject(new Error('?capsule=1: body loads refused')) : makeAvatar(r.id, path, { posture: () => r.buf.at(-1)?.clip });
import { noteLateness, interpDelay, sendWait } from './interp-delay.js';
const BUF_MAX = 12;

export { noteServerTime, serverNow } from '../server-clock.js';
import { serverNow } from '../server-clock.js';
import { climbAt } from './climb.js';
import { DEFAULT_BODY } from '../../../shared/avatar-defs.js';

const gens = new Map();

const RETRY_MAX = 3;
let RETRY_BACKOFF_MS = [400, 1600, 5000], retryTimer = (fn, ms) => setTimeout(fn, ms);
export function __setRetryBackoffForTest(ms, timer = retryTimer) { RETRY_BACKOFF_MS = ms ?? RETRY_BACKOFF_MS; retryTimer = timer; }
function retryBody(r) {
  if (!r?.capsuleFor || r.retrying) return;
  const id = r.id, path = r.capsuleFor;
  const n = r.retries ?? 0;
  if (n >= RETRY_MAX) return;
  r.retrying = true;
  r.retries = n + 1;
  retryTimer(async () => {
    if (remotes.get(id) !== r) return;
    try {
      const av = await loadBody(r, path);
      if (remotes.get(id) !== r) { av.dispose(); return; }
      r.avatar?.dispose();
      r.avatar = av;
      r.lastPose = null;   // the new body wears no pose yet
      r.capsuleFor = null;
      r.retries = 0;
      if (r.buf.length) applyImmediate(r);
    } catch (e) {
      report(`avatar ${id} retry`, e);
    } finally {
      if (remotes.get(id) === r) r.retrying = false;
    }
  }, RETRY_BACKOFF_MS[Math.min(n, RETRY_BACKOFF_MS.length - 1)]);
}

export async function ensureRemote(id, wears, meta = {}) {
  const existing = remotes.get(id);
  wears ||= existing?.wears;
  const avatarPath = isHidden(id) ? HIDDEN_BODY : wears;
  const keepStalled = existing && !meta.authority && meta.stalled === undefined ? !!existing.stalled : !!meta.stalled;
  const keepPresence = existing && !meta.authority && meta.presence === undefined ? existing.presence : meta.presence;
  if (existing) {
    if (meta.declares !== undefined) existing.declares = meta.declares;
    if (avatarPath && existing.avatarPath !== avatarPath) {
      remotes.delete(id);
      existing.avatar?.dispose();
    } else {
      existing.wears = wears;
      if (meta.authority) {
        existing.avatar?.resetTransients?.();
        const fresh = {
          id, avatar: existing.avatar, avatarPath: existing.avatarPath, wears,
          loading: false, declares: meta.declares ?? existing.declares ?? null,
          gen: (gens.get(id) ?? 0) + 1,
          buf: [], lastClip: 'idle', lodAcc: 0, lodTick: 0, speakingUntil: 0,
          stalled: !!meta.stalled,
        };
        if (meta.presence !== undefined) applyPresenceWire(fresh, meta);
        fresh.capsuleFor = existing.capsuleFor ?? null;
        fresh.retries = existing.retries ?? 0;
        gens.set(id, fresh.gen);
        remotes.set(id, fresh);
        if (fresh.avatar && fresh.capsuleFor) retryBody(fresh);
        if (!fresh.avatar) {
          fresh.loading = true;
          try {
            const av = await loadBody(fresh, fresh.avatarPath || DEFAULT_BODY).catch((e) => { report(`avatar ${id}`, e); fresh.capsuleFor = fresh.avatarPath || DEFAULT_BODY; return makeCapsuleAvatar(id); });
            if (remotes.get(id) !== fresh) { av.dispose(); return fresh; }
            fresh.avatar = av;
            if (fresh.buf.length) applyImmediate(fresh);
          } catch (e) { report(`avatar ${id}`, e); }
          fresh.loading = false;
        }
        return fresh;
      }
      if (meta.stalled !== undefined) applyStalledWire(existing, !!meta.stalled);
      if (meta.presence !== undefined) applyPresenceWire(existing, meta);
      if (existing.capsuleFor) retryBody(existing);
      return existing;
    }
  }
  const r = {
    id, avatar: null, avatarPath, wears, loading: true, declares: meta.declares ?? null,
    gen: (gens.get(id) ?? 0) + 1,
    buf: meta.authority ? [] : (existing?.buf.slice(-1).map((s) => asShown(avatarPath, s)) ?? []),
    lastClip: 'idle',
    lodAcc: 0, lodTick: 0,
    speakingUntil: 0,
    stalled: keepStalled,
  };
  if (keepPresence !== undefined) applyPresenceWire(r, { presence: keepPresence });
  gens.set(id, r.gen);
  remotes.set(id, r);
  try {
    r.avatar = await loadBody(r, avatarPath || DEFAULT_BODY).catch((e) => { report(`avatar ${id}`, e); r.capsuleFor = avatarPath || DEFAULT_BODY; return makeCapsuleAvatar(id); });
    if (remotes.get(id) !== r) { r.avatar.dispose(); return r; }
    if (r.buf.length) applyImmediate(r);
  } catch (e) { report(`avatar ${id}`, e); }
  r.loading = false;
  return r;
}

const asShown = (path, pose) => (path === HIDDEN_BODY ? plainPose(pose) : pose);
bus.on('hidden', () => {
  for (const r of [...remotes.values()]) if ((r.avatarPath === HIDDEN_BODY) !== isHidden(r.id)) { bus.emit('participant-teardown', r.id); ensureRemote(r.id, r.wears, { declares: r.declares }); }
});

/** Remove a body. Idempotent; with `expected`, only if that record still owns the id, so a predecessor's late
 *  cleanup cannot delete the successor. Returns the dropped record, or null. */
export function dropRemote(id, expected) {
  const r = remotes.get(id);
  if (!r) return null;
  if (expected && r !== expected) return null;
  remotes.delete(id);
  r.avatar?.dispose();
  setBodySeat(id, null);
  return r;
}

const IDLE_ANCHOR_GAP_MS = 250;
const IDLE_ANCHOR_LEAD_MS = 100;

/** Feed one presence sample. `t` is the server stamp when available. */
export function pushPose(id, pose, t) {
  const r = remotes.get(id);
  if (!r || !pose) return;
  pose = asShown(r.avatarPath, pose);
  const stamp = sampleTime(pose, typeof t === 'number' ? t : serverNow());
  const last = r.buf[r.buf.length - 1];
  if (last && stamp <= last.t) return;
  // After an idle gap (suppressed motionless poses), anchor `last` just before `stamp` so the first movement step
  // interpolates over ~100 ms instead of jumping across a multi-second span in one drawn frame.
  if (last && stamp - last.t > IDLE_ANCHOR_GAP_MS) {
    const anchorT = stamp - IDLE_ANCHOR_LEAD_MS;
    const anchor = { ...last, t: anchorT };
    delete anchor.anim;
    if (Number.isFinite(last.clipTime) && last.clipRate !== 0) {
      anchor.clipTime = last.clipTime + ((anchorT - last.t) / 1000) * (last.clipRate ?? 1);
    }
    r.buf.push(anchor);
  }
  r.late = noteLateness(r.late ?? null, serverNow() - stamp + sendWait(r.buf.map((s) => s.t), stamp));
  r.buf.push({ ...pose, t: stamp });
  setBodySeat(id, pose.seat ?? null);
  while (r.buf.length > BUF_MAX) r.buf.shift();
  noteReachEvents(r, pose);
}

function applyImmediate(r) {
  const s = r.buf[r.buf.length - 1];
  if (!r.avatar || !s) return;
  r.avatar.root.position.set(...s.p);
  if (s.q) r.avatar.root.quaternion.fromArray(s.q).normalize();
  else r.avatar.root.rotation.set(0, s.yaw ?? 0, 0);
  r.avatar.locomotion = s.locomotion ?? null;
}

const _up = new THREE.Vector3(0,1,0);
const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion(), _qk = new THREE.Quaternion();
const POSE_BLEND = {};

function applyPose(r, a, b, k) {
  const pa = a.pose, pb = b.pose;
  if (!pb) {
    if (r.lastPose != null) { r.lastPose = null; r.avatar.clearPose(); }
    return;
  }
  if (!pa || pa === pb || k >= 1) {   // a held pose, whose two samples are different objects, is set once
    if (r.lastPose !== pb) { r.lastPose = pb; r.avatar.setPose(pb); }
    return;
  }
  if (r.poseA !== pa || r.poseB !== pb) planPoseBlend(r, pa, pb);
  for (const s of r.poseSlots) {
    if (s.a) { _qa.fromArray(s.a); _qb.fromArray(s.b); _qk.slerpQuaternions(_qa, _qb, k).toArray(s.q); }
    if (s.ta) for (let i = 0; i < 3; i++) s.t[i] = s.ta[i] + (s.tb[i] - s.ta[i]) * k;
    if (s.sa) for (let i = 0; i < 3; i++) s.s[i] = s.sa[i] + (s.sb[i] - s.sa[i]) * k;
  }
  r.lastPose = POSE_BLEND;
  r.avatar.setPose(r.poseOut);
}

const _xq1 = new THREE.Quaternion(), _xq2 = new THREE.Quaternion(), _xv1 = new THREE.Vector3(), _xv2 = new THREE.Vector3();
const blendQ = (qa, qb, k) => { _xq1.fromArray(qa); _xq2.fromArray(qb); return _xq1.slerp(_xq2, k).toArray(); };
const blendGrip = (ga, gb, k) => {
  if (!ga || !gb) return gb || ga;
  _xv1.fromArray(ga); _xv2.fromArray(gb); _xv1.lerp(_xv2, k);
  return [..._xv1.toArray(), ...blendQ(ga.slice(3), gb.slice(3), k)];
};
function blendXR(xa, xb, k) {
  if (!xa || xa === xb || k >= 1) return xb;
  const o = { h: blendQ(xa.h, xb.h, k), c: xb.c && xa.c ? xb.c.map((v, i) => xa.c[i] + (v - xa.c[i]) * k) : xb.c };
  const l = blendGrip(xa.l, xb.l, k), r = blendGrip(xa.r, xb.r, k);
  if (l) o.l = l; if (r) o.r = r;
  return o;
}
function applyXRPresence(r, a, b, k) {
  const xb = b?.xr;
  if (!xb) {
    if (r.xrOn) { r.xrOn = false; r.xrSample = null; if (r.xrHookAv) { r.xrHookAv.onBeforeVrmUpdate = null; r.xrHookAv.trackedArms = null; resetFingers(r.xrHookAv.vrm); } r.xrHookAv = null; }
    return;
  }
  r.xrOn = true;
  r.xrSample = blendXR(a?.xr, xb, k);
  if (r.xrHookAv !== r.avatar || r.avatar.onBeforeVrmUpdate !== r.xrHook) {
    r.xrState = r.xrState || { look: new THREE.Vector3() };
    r.xrHook = (dt) => applyRemoteXR(r.avatar, r.xrSample, r.xrState, dt);
    r.xrHookAv = r.avatar; r.avatar.onBeforeVrmUpdate = r.xrHook;
  }
}

function planPoseBlend(r, pa, pb) {
  r.poseA = pa; r.poseB = pb;
  r.poseSlots = []; r.poseOut = {};
  for (const n of new Set([...Object.keys(pa), ...Object.keys(pb)])) {
    const ca = poseChannels(pa[n]), cb = poseChannels(pb[n]);
    if (!ca && !cb) continue;
    const pick = (ch) => { const x = ca?.[ch] ?? cb?.[ch], y = cb?.[ch] ?? ca?.[ch]; return x ? [x, y] : [null, null]; };
    const [qa, qb] = pick('q'), [ta, tb] = pick('t'), [sa, sb] = pick('s');
    const slot = { a: qa, b: qb, q: qa && [0, 0, 0, 1], ta, tb, t: ta && [0, 0, 0], sa, sb, s: sa && [1, 1, 1] };
    r.poseSlots.push(slot);
    setOwn(r.poseOut, n, !ta && !sa ? slot.q : { ...(qa ? { q: slot.q } : {}), ...(ta ? { t: slot.t } : {}), ...(sa ? { s: slot.s } : {}) });
  }
}

export function applyRemoteBody(r, s) {
  applyBodyWire(r, s);
  r.avatar?.setUserScale?.(r.scale);
  r.avatar?.setPlateY?.(r.plateY);
}

function applyPresenceExtras(r, s) {
  applyWingFoldPresence(r.avatar, s);
  applyVoiceWire(r, s);
  applyRemoteBody(r, s);
  const clip = s.clip ?? 'idle';
  const once = onceAnimOf(s);
  if (once && once !== r.lastAnim) {
    r.lastAnim = once;
    r.avatar.playOnce(once);
  } else {
    if (!once) r.lastAnim = null;
    if (clip !== r.lastClip) r.lastClip = clip;
    if (clip === 'ragdoll') r.avatar.setLimp(true);
    else {
      r.avatar.setLimp(false); r.avatar.setClip(clip, s.speed ?? 0);
      syncClipPhase(r.avatar, s, r.clipPhaseStamp ??= {});
    }
  }
  applyRemoteReach(r, s);
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();

const LOD_NEAR = 8, LOD_MID = 20;
export let lodBias = 1;
export function setLodBias(v) { lodBias = v; }

export const draggedLocal = new Set();

const _eye = new THREE.Vector3();
const _dgHead = new THREE.Vector3();
function applyDistanceGuard(r, viewer) {
  const av = r.avatar;
  if (!av) return;
  const setHidden = (h) => {
    if (typeof av.setBodyHidden === 'function') av.setBodyHidden(h);
    else if (av.vrm?.scene) av.vrm.scene.visible = !h;
  };
  if (!viewer || !distanceGuard()) { setHidden(false); return; }
  const rp = av.root?.position;
  if (!rp) { setHidden(false); return; }
  const rq = av.root.quaternion;
  const headV = typeof av.headWorldPosition === 'function'
    ? av.headWorldPosition(_dgHead)
    : (typeof av.head?.getWorldPosition === 'function' ? av.head.getWorldPosition(_dgHead) : null);
  const head = headV ? [headV.x, headV.y, headV.z] : null;
  const hidden = intrudesDistanceGuard(viewer, {
    pos: [rp.x, rp.y, rp.z],
    ...(rq ? { q: [rq.x, rq.y, rq.z, rq.w] } : { yaw: av.root.rotation?.y ?? 0 }),
    scale: r.scale ?? av.userScale ?? 1,
    head,
    xr: r.xrOn ? (r.xrSample ?? null) : null,
  });
  setHidden(hidden);
}
let frame = 0;
export function updateRemotes(dt, now = performance.now(), viewer = null) {
  frame++;
  const now0 = serverNow();
  const eye = camera.getWorldPosition(_eye);

  for (const r of remotes.values()) {
    if (!r.avatar) continue;
    if (draggedLocal.has(r.id)) { r.avatar.update(dt, now); applyDistanceGuard(r, viewer); continue; }
    const buf = r.buf;
    const renderAt = now0 - interpDelay(r.late ?? null);

    if (avatarMounts.has(r.id)) {
      const s0 = buf[buf.length - 1];
      const seated = driveOccupied(r.avatar, r.id, { dt, nowMs: serverNow(), path: r.avatarPath, xr: s0?.xr ?? null });
      const sw = seated?.sw;
      if (sw) {
        r.avatar.root.position.copy(seated.pos);
        r.avatar.root.quaternion.copy(seated.q);
        r.avatar.locomotion = null;
        r.avatar.setSeatApprox(sw.seatState === 'approximate');
        declareOccupyState(r.id, sw.host ?? sw.to, sw.slot, sw.seatState, sw.seatReason);
        const s = buf[buf.length - 1];
        if (s) {
          applyPose(r, s, s, 1);
          applyWingFoldPresence(r.avatar, s);
          applyVoiceWire(r, s);
          applyRemoteBody(r, s);
          const once = onceAnimOf(s);
          if (once && once !== r.lastAnim) {
            r.lastAnim = once;
            r.avatar.playOnce(once);
          } else if (!once) r.lastAnim = null;
          applyRemoteReach(r, s);
          applyXRPresence(r, s, s, 1);
        }
        r.avatar.setLimp(false);
        r.lastClip = seated.clip;
        const d = r.avatar.root.position.distanceTo(eye);
        const every = Math.round((d < LOD_NEAR ? 1 : d < LOD_MID ? 2 : 4) * lodBias);
        r.lodAcc += dt;
        r.lodTick = (r.avatar.meeting?.() ? frame : r.lodTick + 1) % Math.max(1, every);   // two who meet are drawn on the same frames
        if (r.lodTick === 0) { r.avatar.update(r.lodAcc, now); r.lodAcc = 0; }
        applyDistanceGuard(r, viewer);
        continue;
      }
    } else {
      if (r.avatar._seatState) releaseOccupied(r.avatar);
      if (r.avatar._seatApprox) {
        r.avatar.setSeatApprox(false);
        clearOccupyState(r.id);
      }
    }

    if (buf.length >= 2) {
      let i = buf.length - 1;
      while (i > 0 && buf[i - 1].t > renderAt) i--;
      const b = buf[i], a = buf[i - 1] ?? b;
      const span = b.t - a.t;
      const limpEdge = (a.clip === 'ragdoll') !== (b.clip === 'ragdoll');
      const k = span > 0 && !limpEdge ? THREE.MathUtils.clamp((renderAt - a.t) / span, 0, 1) : 1;

      _a.set(...a.p); _b.set(...b.p);
      r.avatar.root.position.copy(_a).lerp(_b, k);
      if (a.q || b.q) {
        if (a.q) _qa.fromArray(a.q).normalize(); else _qa.setFromAxisAngle(_up, a.yaw ?? 0);
        if (b.q) _qb.fromArray(b.q).normalize(); else _qb.setFromAxisAngle(_up, b.yaw ?? 0);
        r.avatar.root.quaternion.copy(_qa).slerp(_qb, k);
      } else r.avatar.root.rotation.set(0, (a.yaw ?? 0) + angleDelta(a.yaw ?? 0, b.yaw ?? a.yaw ?? 0) * k, 0);
      if (b.climb) { const c = climbAt(a.climb?.host === b.climb.host ? { host: b.climb.host, progress: a.climb.progress + (b.climb.progress - a.climb.progress) * k } : b.climb);
        if (c) { r.avatar.root.position.fromArray(c.pos); r.avatar.root.rotation.set(0, c.yaw, 0); } }
      r.avatar.locomotion = b.locomotion ?? null;
      r.avatar.pitch = (a.pitch ?? 0) + ((b.pitch ?? 0) - (a.pitch ?? 0)) * k;
      while (buf.length > 2 && buf[1].t < renderAt - 400) buf.shift();
      applyPose(r, limpEdge ? b : a, b, k);
      applyXRPresence(r, a, b, k);
      applyPresenceExtras(r, b);
    } else if (buf.length === 1) {
      applyImmediate(r);
      applyPose(r, buf[0], buf[0], 1);
      applyXRPresence(r, buf[0], buf[0], 1);
      applyPresenceExtras(r, buf[0]);
    }

    const d = r.avatar.root.position.distanceTo(eye);
    const every = Math.round((d < LOD_NEAR ? 1 : d < LOD_MID ? 2 : 4) * lodBias);
    r.lodAcc += dt;
    r.lodTick = (r.avatar.meeting?.() ? frame : r.lodTick + 1) % Math.max(1, every);   // two who meet are drawn on the same frames
    if (r.lodTick === 0) { r.avatar.update(r.lodAcc, now); r.lodAcc = 0; }
    applyDistanceGuard(r, viewer);
  }
  settleMeetings();
}

/** Mark someone as currently speaking, so other bodies turn to look at them. */
export function noteSpeaking(id, ms = 4000) {
  const r = remotes.get(id);
  if (r && r.avatarPath !== HIDDEN_BODY) r.speakingUntil = performance.now() + ms;
}

let _gazeAt = 0;
export function updateGaze(myPos, myAvatar, myName, now = performance.now()) {
  if (now - _gazeAt < 250) return;
  _gazeAt = now;
  let speaker = null;
  for (const r of remotes.values()) {
    if (r.speakingUntil > now && r.avatar) {
      if (!speaker || r.speakingUntil > speaker.speakingUntil) speaker = r;
    }
  }

  const focusOf = (self) => {
    if (speaker && speaker !== self) {
      return _a.copy(speaker.avatar.root.position).setY(speaker.avatar.root.position.y + 1.5);
    }
    let best = null, bestD = 9;
    const from = self ? self.avatar.root.position : myPos;
    if (self && myPos) {
      const d = from.distanceTo(myPos);
      if (d < bestD) { bestD = d; best = _a.copy(myPos).setY(myPos.y + 1.5); }
    }
    for (const o of remotes.values()) {
      if (o === self || !o.avatar) continue;
      const d = from.distanceTo(o.avatar.root.position);
      if (d < bestD) { bestD = d; best = _a.copy(o.avatar.root.position).setY(o.avatar.root.position.y + 1.5); }
    }
    return best;
  };

  for (const r of remotes.values()) {
    if (!r.avatar) continue;
    r.avatar.setGazeTarget(focusOf(r));
  }
  if (myAvatar) {
    const f = speaker ? _b.copy(speaker.avatar.root.position).setY(speaker.avatar.root.position.y + 1.5) : null;
    myAvatar.setGazeTarget(f);
  }
}
