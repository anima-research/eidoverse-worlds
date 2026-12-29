import { THREE, scene, camera, renderer } from '../core.js';
import { makeCapsuleVrm } from './capsule-body.js';
import { FADE_PRESS } from './locomotion-clip.js';
import { report, angleDelta } from '../base.js';
import { swimPose, usesSwimPose } from '../../../shared/swim-pose.js';
import { defsRegistry } from '../defs.js';
import { bodyRuntimeFor, bodyDefFor, capEmissive } from './body-runtime.js';
import { measureChain, solveChain, limbOf, palmOf } from './reach-bone.js';
import { solveTaggedChain, solveAimChain, floatingLimb } from '../../../shared/body-reach.js';
import { REACH_CHAINS } from '../../../shared/joints.js';
import { attachLamps, releaseOwner, updateRequest, glowScale, registerCaster, releaseCaster, casterCasting, shadowsOn, lampCasts, sunOrSpotReaches } from '../render/light-rig.js';
import { RENDER_LAYER_BODY } from '../render/casters.js';
import { setBodyShadows, BODY_NO_CAST } from '../render/materials.js';
import { BREATH } from '../../../shared/breath.js';
import {
  loadVRM, clipFor, vrmaBytes, loadTrack, loadDone,
  CLIP_SLOTS, CLIP_SPEED, releaseVRM, vrmWarmed, markVrmWarmed,
} from '../assets.js';
import { beginWork, idleYield, nextFrame, loadNote } from '../render/load-work.js';
import { warm, P_GATE } from '../render/warm-queue.js';
import { heightAt } from '../terrain.js';
import { surfaceUnder } from '../colliders.js';
import { buildGroundPatch, groundDecalMaterial, receiversAt, receiverKey, takeRebuild, DECAL } from './ground-decal.js';
import { DRIVEN_BONES } from '../ragdoll/ragdoll.js';
import { Nameplate } from './nameplate.js';
import { clampBodyScale, clampPlateY, clipRate } from '../../../shared/body-scale.js';
import { CORE_RADIUS_M } from '../../../shared/protocol/consent.js';
import { SEAT_CLIP_FILE } from '../../../shared/seat-core.js';
import { planReaches } from '../../../shared/reach-order.js';
import { poseChannels } from '../../../shared/humanoid.js';
import { swimTargets, SWIM_CLIPS } from '../../../shared/swim-pose.js';
import { Wings } from './wings.js';
import { Face } from './face.js';

export { BLINK } from './face.js';

export { WING_IDLE, WING_POWER } from './wings.js';

/** What a limp body's springbones become when no sim of its own is running (_springsLimp). Live: the debug panel
 *  dials these. stiffness is a factor on what the rig declared; gravity is a floor. */
export const LIMP_SPRINGS = {
  stiffness: 0.2,
  gravity: 0.45,
};

const CORE_CLIPS = ['idle', 'walk'];
const CLIP_RETRY_MS = 5000;
const CLIP_FALLBACK = {
  run: 'walk', jump: 'idle', climb: 'walk',
  sit: 'idle', lie: 'idle', sitchair: 'sit',
  fly: 'soar', soar: 'idle',
  swim: 'idle', tread: 'idle',
};

import { ANIM_CLIPS, ANIM_ORDER, ANIM_ICONS, hydrateAnimNames } from '../ui/anim-names.js';
export { ANIM_CLIPS, ANIM_ORDER, ANIM_ICONS, hydrateAnimNames };

const _pq = new THREE.Quaternion();
const _rq = new THREE.Quaternion();
const _rq2 = new THREE.Quaternion();
const _rq3 = new THREE.Quaternion();
const _rv = new THREE.Vector3();
const _rv3 = new THREE.Vector3();
const _rv4 = new THREE.Vector3();
const _Y2 = new THREE.Vector3(0, 1, 0);
const _Z2 = new THREE.Vector3(0, 0, 1);
const _X = new THREE.Vector3(1, 0, 0);
const _v2 = new THREE.Vector3();
const _swE = new THREE.Euler(), _swQ = new THREE.Quaternion();
const _hq = new THREE.Quaternion();
const _hv = new THREE.Vector3();
const _hs = new THREE.Vector3();
const _ONE = new THREE.Vector3(1, 1, 1);
const _sa1 = new THREE.Vector3(), _sa2 = new THREE.Vector3();
const _sl1 = new THREE.Quaternion(), _sl2 = new THREE.Quaternion(), _sl3 = new THREE.Quaternion();
const CLIP_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;
const clipFile = (slot) => (slot === 'sitchair' ? SEAT_CLIP_FILE : slot);
const hasFile = (slot) => typeof slot === 'string' && CLIP_NAME_RE.test(slot) && slot !== 'ragdoll' && !SWIM_CLIPS.includes(slot);   // those are simulated or drawn

const LAMP_FLOOR = 0.03;
const LAMP_PEAK = 0.62;
const LAMP_SHAPE = 1.6;
const LAMP_DAY_FLOOR = 0.18;


function clipTakeoff(clip) {
  if (clip.userData.takeoff != null) return clip.userData.takeoff;
  const tr = clip.tracks.find((t) => /hips\.position$/i.test(t.name) || /Hips\.position$/.test(t.name));
  let out = 0;
  if (tr && tr.values.length >= 6) {
    const n = tr.times.length, half = Math.max(1, Math.floor(n / 2));
    let minI = 0, minY = Infinity;
    for (let i = 0; i < half; i++) { const y = tr.values[i * 3 + 1]; if (y < minY) { minY = y; minI = i; } }
    if (minI > 0 && tr.values[1] - minY > 0.01) {
      let i = minI; while (i < n - 1 && tr.values[i * 3 + 1] < tr.values[1]) i++;
      out = tr.times[i];
    }
  }
  clip.userData.takeoff = out;
  return out;
}
const _wearerAt = new THREE.Vector3();
function restoreReachNodes(av) {
  if (!av?._reach?.size) return;
  for (const r of av._reach.values()) {
    for (const node of [r._nu, r._nl, r._nh, ...(r._tagNodes ?? [])]) {
      const c = node && av._composed?.get(node);
      if (c?.live && node.quaternion.equals(c.out)) { node.quaternion.copy(c.base); c.live = false; }
    }
    if (r._tagRestPos) {
      for (const [node, rp] of r._tagRestPos) node.position.copy(rp);
    }
  }
}

let _ghostGeo = null, _ghostMat = null;
const _ghostTmp = new THREE.Vector3();
function makeGhostMarker() {
  if (!_ghostGeo) {
    _ghostGeo = new THREE.OctahedronGeometry(0.14, 0);
    _ghostMat = new THREE.MeshBasicMaterial({ color: 0x9ec5fe, transparent: true, opacity: 0.45, depthWrite: false });
  }
  const m = new THREE.Mesh(_ghostGeo, _ghostMat);
  m.name = 'distance-guard-ghost';
  m.scale.set(0.75, 1.35, 0.75);
  m.position.y = 1.05;
  m.visible = false;
  m.userData.isBody = true;
  m.raycast = () => {};
  return m;
}

let waiting = [];
/** Finish the frames that waited, once every body has moved. A tracked arm is drawn first: the other hand comes to it. Then
 *  the limbs that meet, then those that reach for somebody whose own arm may be one of them. */
export function settleMeetings() {
  const all = waiting.sort((a, b) => a.turn - b.turn); waiting = [];
  for (const { av, dt, now } of all) {
    if (!av._disposed) try { av.settle(dt, now); } catch (e) { report('reach', e); }   // one body's trouble doesn't hold up the others'
  }
}

export class Avatar {
  static _seq = 0;

  constructor(id, vrm, clips, { lamps = true } = {}) {
    this.id = id;
    this.vrm = vrm;
    this.root = new THREE.Group();
    this.root.userData.isBody = true;
    this.root.userData.who = id;
    this.root.add(vrm.scene);
    this.userScale = 1; this.plateY = 0; this._puppet = 1; this._bodyHidden = false; this._shadowWant = true; this._decalWant = false; this._ghost = null;
    vrm.scene.scale.setScalar(1);
    this._lampOwner = `body:${id}:${++Avatar._seq}`;
    this._lamps = [];
    if (lamps) {
      try { this._lamps = attachLamps(vrm.scene, this._lampOwner, { shadows: true }) ?? []; }
      catch { }
    }
    // A body meets the ground as things do: a lamp-wearer casts always (its lamp's own shadow); every other body is a
    // caster in the one budget (casters.js), ranked with the things around it. Its blob stands in only while it casts
    // no real shadow (Godot and EEVEE ground characters with the same shadow maps).
    this._casterId = null;
    if (this._lamps.length) {
      // on the body layer like every body, so world point lamps leave it out; its own lamp's map takes every layer (lightrig aimPlaces)
      try { setBodyShadows(vrm.scene, true); vrm.scene.traverse((o) => { if (o.isMesh) o.userData.renderLayers = RENDER_LAYER_BODY; }); }
      catch { }
    } else {
      this._casterId = `${this._lampOwner}:caster`;
      try { registerCaster(this._casterId, vrm.scene, { body: true, skip: BODY_NO_CAST }); }
      catch { this._casterId = null; }
    }

    this.mixer = new THREE.AnimationMixer(vrm.scene);
    this._gestureMixer = new THREE.AnimationMixer(vrm.scene);
    this.actions = Object.create(null);   // keyed by names off the wire
    this.extraClips = new Map();
    for (const [slot, clip] of Object.entries(clips)) {
      const a = this.mixer.clipAction(clip);
      a.enabled = true; a.setEffectiveWeight(0); a.play();
      this.actions[slot] = a;
    }
    this.current = null;
    this.currentSlot = null;
    this.onceAnim = null;
    try { const h = vrm.humanoid; const f = h?.getRawBoneNode?.('leftFoot') ?? h?.getNormalizedBoneNode?.('leftFoot');
      if (f) { this.root.updateMatrixWorld(true); this._footRestY = Math.max(0, this.root.worldToLocal(f.getWorldPosition(new THREE.Vector3())).y); } } catch { this._footRestY = 0; }
    this.setClip('idle');

    this.speakUntil = 0;
    this.voiceLevel = null;
    this.plate = new Nameplate(this);

    this.gaze = new THREE.Object3D();
    this.gaze.userData.isBody = true;
    scene.add(this.gaze);
    if (vrm.lookAt) vrm.lookAt.target = this.gaze;

    this.face = new Face(this);
    this.bodyTags = vrm.userData?.bodyTags ?? null;
    this.head = vrm.humanoid?.getNormalizedBoneNode?.('head') ?? this.tagNode('head') ?? null;
    this.pitch = 0;
    this._limp = false;
    this.wings = new Wings(this);
    this._composed = new Map();
    this.shadow = makeBlobShadow();
    this.root.add(this.shadow);
    // the ground cue: a projected decal (ground-decal.js, Godot's Decal on three's DecalGeometry) where it can be built,
    // the flat sprite above only past the decal's triangle cap. In world space, seen only while the body is.
    this.groundDecal = new THREE.Mesh(new THREE.BufferGeometry(), groundDecalMaterial(this.shadow.material.map));
    this.groundDecal.renderOrder = 1; this.groundDecal.matrixAutoUpdate = false;   // world-space patch; culled by its sphere
    this.groundDecal.userData.noWet = this.groundDecal.userData.noCloudShadow = true;   // a cue, not a surface: the sky's rain/cloud wrap would rebuild its program when a sky arrives (render-real SH4)
    this._decal = { patch: null, sig: '', tick: 0, ok: false };
    { const root = this.root; let show = false;
      Object.defineProperty(this.groundDecal, 'visible', { get: () => show && root.visible, set: (v) => { show = !!v; }, configurable: true }); }
    this.groundDecal.visible = false;
    scene.add(this.groundDecal);

    scene.add(this.root);
  }

  /** Give the hair back to three-vrm, resuming from where the tumble left it. springBoneManager.reset() would snap
   *  to the combed pose; wanted is only its other half, tails re-derived from the current matrices. So the rest
   *  rotation is pointed at the current pose for the call, and put back by _combHair unless `adopt`. */
  _releaseHair({ adopt = false } = {}) {
    if (!this.__simHair) return;
    this.__simHair = false;
    const sbm = this.vrm?.springBoneManager;
    if (!sbm?.joints) return;
    this.vrm.scene?.updateMatrixWorld?.(true);
    if (!this.__springRest) {
      this.__springRest = new Map();
      for (const j of sbm.joints) {
        if (j?._initialLocalRotation) this.__springRest.set(j, j._initialLocalRotation.clone());
      }
    }
    for (const j of sbm.joints) {
      if (j?._initialLocalRotation && j.bone) j._initialLocalRotation.copy(j.bone.quaternion);
    }
    sbm.reset();
    if (!adopt) this._combHair();
  }

  _springsLimp(on) {
    const sbm = this.vrm?.springBoneManager;
    if (!sbm?.joints || this.__springsLimp === on) return;
    this.__springsLimp = on;
    if (!this.__springSettings) {
      this.__springSettings = new Map();
      for (const j of sbm.joints) {
        if (j?.settings) {
          this.__springSettings.set(j, {
            s: j.settings.stiffness, g: j.settings.gravityPower, center: j._center ?? null,
          });
        }
      }
    }
    for (const j of sbm.joints) {
      const o = this.__springSettings.get(j);
      if (!o) continue;
      j.settings.stiffness = on ? o.s * LIMP_SPRINGS.stiffness : o.s;
      j.settings.gravityPower = on ? Math.max(o.g, LIMP_SPRINGS.gravity) : o.g;
      // `center` stores tails in the hips' frame so walking doesn't sweep the hair back, but a carried body's hair
      // then rotates rigidly with it: dropped while limp
      if (on) j._center = null;
      else if (o.center !== undefined) j._center = o.center;
    }
    this._springsResync();
  }

  _springsResync() {
    const sbm = this.vrm?.springBoneManager;
    if (!sbm?.joints) return;
    this.vrm.scene?.updateMatrixWorld?.(true);
    const saved = [];
    for (const j of sbm.joints) {
      if (!j?._initialLocalRotation || !j.bone) continue;
      saved.push([j, j._initialLocalRotation.clone()]);
      j._initialLocalRotation.copy(j.bone.quaternion);
    }
    sbm.reset();
    for (const [j, q] of saved) j._initialLocalRotation.copy(q);
  }

  _combHair() {
    const sbm = this.vrm?.springBoneManager;
    if (!sbm?.joints || !this.__springRest) return;
    for (const j of sbm.joints) {
      const q = this.__springRest.get(j);
      if (q && j._initialLocalRotation) j._initialLocalRotation.copy(q);
    }
  }

  /** Hold the eyes shut or let them open (face.js). False when this body has no eyelid bones. A call made while limp is
   *  the player's (setLimp's own goes through here first and then marks the shut as the fall's), so getting up leaves it alone. */
  setEyes(shut) { this._limpEyes = false; return this.face.setEyes(shut); }
  get _eyesGoal() { return this.face._eyesGoal; }
  /** Where this body should be looking (face.js). Null = relax to neutral. */
  setGazeTarget(v3) { this.face.setGazeTarget(v3); }

  /** Live world position of the head bone (the raw bone, which the mesh follows), or null when the rig has none. */
  headWorldPosition(out) {
    const node = this.vrm.humanoid?.getRawBoneNode?.('head') ?? this.head;
    if (!node) return null;
    return node.getWorldPosition(out);
  }

  /** World bounds of the rig's own mesh (vrm.scene, not the root: the sprites above the head would inflate it). */
  visualBounds(box) {
    box.setFromObject(this.vrm.scene);
    return box.isEmpty() ? null : box;
  }

  setClip(slot, speed = 0, { fade, ease = false } = {}) {
    this.postureSlot = slot;
    if (this.onceAnim && speed > 0.05) this.cancelOnce();
    if (this.onceAnim) return;
    if (this._sb) return;
    if (!this.actions[slot]) this.ensureClip(slot);
    let use = slot;
    while (!this.actions[use] && CLIP_FALLBACK[use]) use = CLIP_FALLBACK[use];
    if (!this.actions[use]) use = this.actions.idle ? 'idle' : use;
    this._setAction(this.actions[use], use, fade, ease);
    const a = this.actions[use];
    if (!a) return;
    a.timeScale = slot === 'swim' || slot === 'tread' ? 1 : clipRate(speed, CLIP_SPEED[use] ?? CLIP_SPEED[slot], this.userScale);
  }

  /** Look up a scene node by glTF node index first (surviving Three.js name sanitization of `Mitten.L`, spaces,
   *  and unnamed nodes), falling back to exact Three.js `.name` when `gltfNodes` is absent. */
  _nodeByName(name, idx = null) {
    const byIdx = this.vrm?.userData?.gltfNodes;
    if (byIdx) {
      if (Number.isInteger(idx) && byIdx.has(idx)) return byIdx.get(idx);
      if (name && this.bodyTags?.nodeIndexByName?.has(name)) {
        const mapped = byIdx.get(this.bodyTags.nodeIndexByName.get(name));
        if (mapped) return mapped;
      }
    }
    if (!name || !this.vrm?.scene) return null;
    if (!this._namedNodes) {
      this._namedNodes = new Map();
      this.vrm.scene.traverse((o) => { if (o.name && !this._namedNodes.has(o.name)) this._namedNodes.set(o.name, o); });
    }
    return this._namedNodes.get(name) ?? null;
  }

  /** Resolve a singular body tag (`root`, `head`, `gaze`, `seat`, `pelvis`, `nameplate`) to its live Three.js node. */
  tagNode(tag) {
    const nm = this.bodyTags?.tags?.[tag];
    const idx = this.bodyTags?.tagIndices?.[tag];
    return (nm || Number.isInteger(idx)) ? this._nodeByName(nm, idx) : null;
  }

  /** Standing height in metres, from the skeleton with its rotations zeroed (the head joint plus a forehead — the stature
   *  rule the portrait framing uses), falling back to mesh bounds for non-humanoid bodies. */
  bodyHeight() {
    const key = this.userScale ?? 1;
    if (this._bodyH && this._bodyHKey === key) return this._bodyH;
    let h = 1.7 * key;
    try {
      const r = this.restBonePositions(['head']);
      if (r?.head) {
        h = Math.min(4, Math.max(0.5, r.head.y - this.root.position.y + 0.13));
      } else {
        const box = this.visualBounds(new THREE.Box3());
        if (box) {
          const span = box.max.y - Math.min(this.root.position.y, box.min.y);
          if (Number.isFinite(span) && span > 0.1) h = Math.min(4, Math.max(0.3, span));
        }
      }
    } catch { }
    this._bodyH = h; this._bodyHKey = key;
    return h;
  }

  /** Unscaled horizontal half-width in metres (from glTF shoulders/hips or non-humanoid mesh bounds; falls back to CORE_RADIUS_M). */
  bodyHalfWidth() {
    const hw = this.vrm?.userData?.bodyHalfWidth;
    return Number.isFinite(hw) && hw > 0 ? hw : CORE_RADIUS_M;
  }

  _swimLayer(dt, now) {
    const slot = this.postureSlot;
    const want = !this._limp && SWIM_CLIPS.includes(slot) ? 1 : 0;
    this._swimW = (this._swimW ?? 0) + (want - (this._swimW ?? 0)) * Math.min(1, 4 * dt);
    if (this._swimW < 0.005) { this._swimW = 0; return; }
    this._swimMove = (this._swimMove ?? 0) + ((slot === 'swim' ? 1 : 0) - (this._swimMove ?? 0)) * Math.min(1, 3 * dt);
    const h = this.vrm.humanoid, taken = this._reachOwned();
    const tg = swimTargets(this._swimMove, now / 1000), w = this._swimW;
    for (const [name, x, y, z] of tg) {
      const node = h?.getNormalizedBoneNode?.(name);
      if (!node || taken?.has(node)) continue;
      _swE.set(x, y, z, 'YZX');
      _swQ.setFromEuler(_swE);
      const r = this._composeBegin(node);
      node.quaternion.slerp(_swQ, w);
      this._composeEnd(node, r);
    }
  }
  _setAction(a, slot, fadeIn, ease = false) {
    if (!a || this.current === a) return;
    let linear = false;
    const fade = fadeIn ?? (slot === 'jump' ? FADE_PRESS : 0.22);
    if (this._xfade) { const x = this._xfade; if (x.out && x.out !== a && x.out !== this.current) x.out.fadeOut(fade); this._xfade = null; ease = true; linear = true; }
    if (ease) {
      const prev = this.current; const out0 = prev ? prev.getEffectiveWeight() : 0; if (prev) prev.stopFading();
      const in0 = a.getEffectiveWeight();
      a.enabled = true; a.reset(); a.stopFading(); a.setEffectiveWeight(in0); a.play();
      this._xfade = { out: prev, in: a, dur: fade, t: 0, in0, out0, linear };
    } else {
      if (this.current) this.current.fadeOut(fade);
      a.enabled = true;
      a.setEffectiveWeight(1);       // base weight — fadeIn ramps a MULTIPLIER on this
      a.reset().fadeIn(fade);
    }
    if (slot === 'jump') a.time = clipTakeoff(a.getClip());
    this.current = a;
    this.currentSlot = slot;
  }

  /** Prepare clips before they're needed, one at a time in idle moments. My own body does this (my-body.js), so that my
   *  first jump is instant; anybody else's prepares a clip when they first use it (setClip). Safe to call twice. */
  async hydrateClips(slots = [...CLIP_SLOTS, 'sitchair']) {
    if (!this.vrm.humanoid) return;
    for (const slot of slots) {
      if (this.actions[slot]) continue;
      await idleYield();
      if (this._disposed) return;
      this.ensureClip(slot);
      await this._clipLoads?.get(slot);
    }
  }

  /** Play a gesture over locomotion. Creator-authored clips play as layered overlays (un-animated joints keep the
   *  underlying locomotion/state clip); bodies without `vrm.humanoid` never retarget VRMA clips and return structured
   *  `{ ok: false, applied: false, code: 'unsupported', available }` when the requested clip is missing. */
  async playOnce(name) {
    // 1) Creator-authored clip slot wins for both non-humanoid and humanoid bodies (§4).
    // Play on a dedicated gesture mixer after the base mixer so animated joints take 100% weight
    // instead of normalizing 50/50 with the base clip, while un-animated joints pass through intact.
    const creatorSlots = this.vrm.userData?.bodyTags?.clips ?? null;
    const creatorBase = (creatorSlots && Object.hasOwn(creatorSlots, name)) ? this.actions[name] : null;
    if (creatorBase) {
      if (this.onceAnim) this.cancelOnce();
      const clip = creatorBase.getClip();
      this._gestureMixer ??= new THREE.AnimationMixer(this.vrm.scene);
      const gestureAction = this._gestureMixer.clipAction(clip);
      gestureAction.setLoop(THREE.LoopOnce, 1);
      gestureAction.clampWhenFinished = true;
      gestureAction.enabled = true;
      gestureAction.setEffectiveWeight(1);
      gestureAction.reset().play();
      const dur = clip.duration || 0.5;
      this.onceAnim = { action: gestureAction, overlay: true, until: performance.now() + dur * 1000 };
      return { ok: true, applied: true, clip: name };
    }
    if (!this.vrm.humanoid) {
      return {
        ok: false,
        applied: false,
        code: 'unsupported',
        available: Object.keys(this.actions),
      };
    }
    const file = ANIM_CLIPS[name];
    if (!file) return { ok: false, applied: false, code: 'unsupported', available: Object.keys(ANIM_CLIPS) };
    try {
      let action = this.extraClips.get(file);
      if (!action) {
        const clip = await clipFor(this.vrm, file);
        action = this.mixer.clipAction(clip);
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
        this.extraClips.set(file, action);
      }
      const dur = action.getClip().duration;
      action.reset().play();   // without play() the skeleton falls to its T-pose
      this.onceAnim = null;
      this._setAction(action, `once:${name}`);
      this.onceAnim = { action, until: performance.now() + dur * 1000 };
      return { ok: true, applied: true, clip: name };
    } catch (e) { report(`gesture ${name}`, e); return { ok: false, applied: false, code: 'error', error: String(e?.message ?? e) }; }
  }
  cancelOnce() {
    if (!this.onceAnim) return;
    const { action, overlay } = this.onceAnim;
    this.onceAnim = null;
    if (overlay) {
      action.stop();
      this._gestureMixer?.stopAllAction();
      // Three.js skips re-writing constant base tracks after a second mixer stops; flush live base bindings back now.
      for (const b of this.mixer._bindings ?? []) {
        if (b.useCount > 0) b.binding.setValue(b.buffer, (this.mixer._accuIndex + 1) * b.valueSize);
      }
      return;
    }
    action.fadeOut(0.25);   // a clamped LoopOnce holds its final frame at full weight forever otherwise
    if (this.current === action) this.current = null;
  }

  _resolveBones(names) {
    const out = [];
    for (const n of names) {
      const node = this.vrm.humanoid?.getNormalizedBoneNode?.(n) ?? this._rawBone(n);
      if (node) out.push([n, node]);
    }
    return out;
  }

  _rawBone(name) {
    if (!this._rawBones) {
      this._rawBones = new Map();
      this.vrm.scene.traverse((o) => { if (o.isBone && o.name && !this._rawBones.has(o.name)) this._rawBones.set(o.name, o); });
    }
    return this._rawBones.get(name) ?? (!this.vrm?.humanoid ? this._nodeByName(name) : null);
  }

  _rawRest(node) {
    this._rawRests ??= new Map();
    if (this._rawRests.has(node)) return this._rawRests.get(node);
    const table = this.vrm.userData?.boneRest;
    const local = (o) => {
      const r = table[o.name];
      return new THREE.Matrix4().compose(new THREE.Vector3().fromArray(r.p), new THREE.Quaternion().fromArray(r.q), new THREE.Vector3().fromArray(r.s));
    };
    let rest = null;
    if (table?.[node.name]) {
      const P = new THREE.Matrix4();
      let o = node.parent;
      while (o && o !== this.vrm.scene && table[o.name]) { P.premultiply(local(o)); o = o.parent; }
      if (o && o !== this.vrm.scene) {
        this.vrm.scene.updateMatrixWorld(true);
        P.premultiply(this.vrm.scene.matrixWorld.clone().invert().multiply(o.matrixWorld));
      }
      const pq = new THREE.Quaternion();
      P.decompose(new THREE.Vector3(), pq, new THREE.Vector3());
      rest = { pq, pqInv: pq.clone().invert(), rq: new THREE.Quaternion().fromArray(table[node.name].q),
        pinv: new THREE.Matrix3().setFromMatrix4(P).invert() };
    }
    this._rawRests.set(node, rest);
    return rest;
  }

  /** Hold a pose. `bones` is a sparse map name -> [x,y,z,w] or {q?, t?, s?} (shared/humanoid.js poseChannels). A
   *  humanoid name rotates the normalized bone over the clip; any other bone the rig has is posed on the raw node.
   *  Translation and scale ride the raw node, except hips translation, which goes through the normalized hips so
   *  everything downstream sees the body where it is. */
  setPose(bones) {
    if (!bones || typeof bones !== 'object') return this.clearPose();
    const targets = new Map(), raw = [];
    let hipsT = null;
    const h = this.vrm.humanoid;
    for (const [n, v] of Object.entries(bones)) {
      const c = poseChannels(v);
      if (!c) continue;
      const norm = h?.getNormalizedBoneNode?.(n);
      if (norm) {
        if (c.q) targets.set(n, new THREE.Quaternion(c.q[0], c.q[1], c.q[2], c.q[3]).normalize());
        if (n === 'hips' && c.t) hipsT = new THREE.Vector3(c.t[0], c.t[1], c.t[2]);
        const t = n === 'hips' ? null : c.t;
        if (t || c.s) { const node = h.getRawBoneNode?.(n); if (node) raw.push({ node, q: null, t, s: c.s }); }
        continue;
      }
      const node = this._rawBone(n);
      if (node) raw.push({ node, q: c.q && new THREE.Quaternion(c.q[0], c.q[1], c.q[2], c.q[3]).normalize(), t: c.t, s: c.s });
    }
    if (!targets.size && !raw.length && !hipsT) return;
    const nodes = this._resolveBones([...targets.keys()]);
    if (this._override) this._handBack(this._override, nodes, raw, hipsT);
    this._override = {
      kind: 'pose', nodes,
      raw, hipsT, hipsNode: hipsT ? h.getNormalizedBoneNode('hips') : null,
      targets, weight: this._override?.weight ?? (this._limp ? 1 : 0), wantWeight: 1,
    };
  }

  /** Play a one-off animation. data = { dur, loop?, replace?, tracks: {bone:[{t,q:[x,y,z,w]}]} }. Animations are
   *  layers over the held pose (a wave while crouching keeps the crouch); a new one takes only its bones from the
   *  layers playing, or every layer with `replace`. The held pose itself is presence, which this body only renders. */
  playAnimation(data) {
    if (data?.stop === true) { for (const l of this._anims ?? []) l.wantWeight = 0; return; }
    if (!data?.tracks) return;
    const tracks = new Map();
    for (const [n, keys] of Object.entries(data.tracks)) {
      if (!Array.isArray(keys) || !keys.length) continue;
      tracks.set(n, keys.map((k) => ({
        t: Number(k.t) || 0,
        q: new THREE.Quaternion(...(k.q ?? [0, 0, 0, 1])).normalize(),
      })).sort((a, b) => a.t - b.t));
    }
    if (!tracks.size) return;
    const dur = Math.max(0.1, Math.min(30, Number(data.dur) || 2));
    const nodes = this._resolveBones([...tracks.keys()]);
    const mine = new Set(nodes.map(([, n]) => n));
    const replace = data.replace !== false;
    let from = 0;
    this._anims ??= [];
    for (const l of this._anims) {
      const lose = l.nodes.filter(([, n]) => mine.has(n));
      if (lose.length) from = Math.max(from, l.weight);
      if (replace) this._handBack(l, nodes);
      else l.nodes = l.nodes.filter(([, n]) => !mine.has(n));
    }
    this._anims = replace ? [] : this._anims.filter((l) => l.nodes.length);
    this._anims.push({
      kind: 'anim', nodes,
      tracks, dur, loop: !!data.loop, start: performance.now(),
      weight: from, wantWeight: 1, _scratch: new THREE.Quaternion(),
    });
  }

  _handBack(o, nodes = [], raw = [], hipsT = null) {
    const keep = new Set(nodes.map(([, n]) => n));
    if (o !== this._override) for (const [, n] of this._override?.nodes ?? []) keep.add(n);
    for (const [, node] of o.nodes ?? []) {
      if (keep.has(node)) continue;
      const r = this._composed.get(node);
      if (r?.live && node.quaternion.equals(r.out)) { node.quaternion.copy(r.base); r.live = false; }
    }
    const keepRaw = new Set(raw.map((e) => e.node));
    for (const e of o.raw ?? []) if (!keepRaw.has(e.node)) this._rawRelease(e.node);
    if (o.hipsNode && !hipsT) this._rawRelease(o.hipsNode);
  }

  _measureChain(key) {
    this._chains ??= new Map();
    if (!this._chains.has(key)) this._chains.set(key, measureChain(this, key));
    return this._chains.get(key);
  }

  /** Reach `key` ('leftHand' | 'rightHand' | ...) toward a point.
   *  `target` is either [x,y,z] in WORLD space or a function returning one —
   *  pass the function when the thing being reached for can move. */
  setReach(key, target, opts = {}) {
    const tagChain = this.bodyTags?.ok ? this.bodyTags.chains?.[key] : null;
    const usesTwoBone = !tagChain || (this.bodyTags.fromVrm && tagChain.mode !== 'aim' && tagChain.stretch === 1.0 && Boolean(REACH_CHAINS[key]));
    if (usesTwoBone) {
      if (!REACH_CHAINS[key]) return false;
      if (!this._measureChain(key)) return false;
    }
    this._reach ??= new Map();
    const prev = this._reach.get(key);
    this._reach.set(key, {
      key, target, weight: prev?.weight ?? 0, wantWeight: opts.weight ?? 1,
      pole: opts.pole ?? null, lastElbow: prev?.lastElbow ?? null, bound: [],
      lastPick: prev?.lastPick ?? null, lastSwivel: prev?.lastSwivel ?? null, lastTwist: prev?.lastTwist ?? null,
      lastGap: prev?.gap ?? prev?.lastGap ?? null,
      lastWrist: prev?.lastWrist ?? null,
      relation: opts.relation ?? null,
      palm: opts.palm !== false,
      meets: opts.meets ?? null,
      owner: opts.owner ?? null,
      hint: opts.hint ?? null,
      _nu: prev?._nu, _nl: prev?._nl, _nh: prev?._nh,
      _tagStart: prev?._tagStart ?? null,
      _tagNodes: prev?._tagNodes ?? null,
      _tagRestPos: prev?._tagRestPos ?? null,
    });
    return true;
  }

  clearReach(key) {
    if (key == null) { for (const r of this._reach?.values() ?? []) r.wantWeight = 0; return; }
    const r = this._reach?.get(key);
    if (r) r.wantWeight = 0;
  }

  /** What each live reach achieved last frame (a hand may not have got there). */
  reachStatus() {
    const out = {};
    for (const [k, r] of this._reach ?? []) out[k] = { weight: r.weight, gap: (this.trackedArms?.[k] ? this._trackedGap(k, r) : r.gap) ?? null, bound: r.bound, penetration: r.penetration ?? null, palmResidual: r.palmResidual ?? null };
    return out;
  }

  /** An arm a headset tracks isn't where its reach was solved: how far its palm is from what it reaches for. */
  _trackedGap(key, r) {
    const to = typeof r.target === 'function' ? r.target() : r.target, at = this.palmNow(key)?.pos;
    return to && at ? Math.hypot(...(to.pos ?? to).map((v, i) => v - at[i])) : null;
  }

  /** Does one of my limbs meet somebody else's (reach-net.js)? */
  meeting() {
    if (!this._limp) for (const r of this._reach?.values() ?? []) if (r.meets?.()) return true;
    return false;
  }

  /** Note where my meeting limbs are without the reach, for both sides to work out the place from. */
  _noteFreeLimbs() {
    restoreReachNodes(this);
    this.root.updateMatrixWorld(true);
    for (const [key, r] of this._reach) r.free = r.meets?.() ? this._limbNow(key) : null;
  }
  /** A limb at this instant's pose, as shared/reach-meet.js takes it, or null for one that can't go to a given place. */
  _limbNow(key) {
    const ch = this._measureChain(key), tag = !ch && this.bodyTags?.ok ? this.bodyTags.chains?.[key] : null;
    if (ch) return limbOf(ch);
    return tag ? floatingLimb(tag, tag.nodes.map((nm, i) => this._nodeByName(nm, tag.nodeIndices?.[i])?.getWorldPosition(new THREE.Vector3()).toArray())) : null;
  }
  /** My palm as drawn, {pos, normal}, or a floating limb's tip, {pos}; null for a limb without one. */
  palmNow(key) {
    const ch = this._measureChain(key), tip = ch ? null : this._limbNow(key)?.tip;
    return ch ? palmOf(ch) : tip ? { pos: tip } : null;
  }

  _applyReach(dt, now) {
    if (!this._reach?.size) return;
    restoreReachNodes(this);
    for (const [key, r] of this._reach) {
      if (r.wantWeight !== 0) continue;
      r.weight += (r.wantWeight - r.weight) * Math.min(1, 12 * dt);
      if (r.wantWeight === 0 && r.weight < 0.02) {
        this._reach.delete(key);
      }
    }
    const owner = this._reachOwner ?? 'self';
    const plan = planReaches([...this._reach].map(([limb, r]) => ({ owner, limb, target: r.relation, reach: r })));
    for (const e of plan.blocked) { e.reach.bound = ['cyclic-reach']; e.reach.gap = null; }
    for (const { limb: key, reach: r } of plan.order) {
      if (r.wantWeight !== 0) r.weight += (r.wantWeight - r.weight) * Math.min(1, 12 * dt);
      const tagChain = this.bodyTags?.ok ? this.bodyTags.chains?.[key] : null;
      const ch = (tagChain && !this.bodyTags.fromVrm) ? null : this._measureChain(key);
      if (!ch || (tagChain && tagChain.mode === 'aim') || (tagChain && tagChain.stretch !== 1.0)) {
        // Non-humanoid / tagged reach chain (`bodyTags.chains[key]`: Aim Chain FK or Stretchy/Floating Position IK)
        if (!tagChain) { this._reach.delete(key); continue; }
        const raw = typeof r.target === 'function' ? r.target() : r.target;
        const tw = Array.isArray(raw) ? raw : raw?.pos;
        const normal = Array.isArray(raw) ? null : raw?.normal;
        if (!tw || tw.length !== 3 || !tw.every(Number.isFinite)) { r.bound = ['no-target']; continue; }

        this.root.updateMatrixWorld(true);
        const invRoot = this.root.matrixWorld.clone().invert();
        const localTarget = new THREE.Vector3(tw[0], tw[1], tw[2]).applyMatrix4(invRoot).toArray();
        const localNormal = (r.palm !== false && Array.isArray(normal) && normal.length === 3 && normal.every(Number.isFinite))
          ? new THREE.Vector3(normal[0], normal[1], normal[2]).transformDirection(invRoot).toArray()
          : null;
        const nodeObjs = tagChain.nodes.map((nm, i) => this._nodeByName(nm, tagChain.nodeIndices?.[i])).filter(Boolean);
        if (nodeObjs.length !== tagChain.nodes.length) { r.bound = ['missing-nodes']; continue; }
        const chainNodeMap = new Map(tagChain.nodes.map((nm, i) => [nm, nodeObjs[i]]));
        r._tagRestPos ??= new Map(nodeObjs.map((n) => [n, n.position.clone()]));
        r._tagNodes = nodeObjs;
        const rootWorldQ = this.root.getWorldQuaternion(new THREE.Quaternion());
        const invRootWorldQ = rootWorldQ.clone().invert();
        // Snapshot each node's pre-reach orientation in avatar-root frame BEFORE mutating any parent in the chain
        const baseRootQs = new Map(nodeObjs.map((n) => [
          n, invRootWorldQ.clone().multiply(n.getWorldQuaternion(new THREE.Quaternion())),
        ]));
        const joints = nodeObjs.map((n, i) => ({
          name: tagChain.nodes[i],
          pos: n.getWorldPosition(new THREE.Vector3()).applyMatrix4(invRoot).toArray(),
        }));
        const out = solveTaggedChain(tagChain, joints, localTarget, { targetNormal: localNormal, start: r._tagStart ?? null });
        if (!out.ok) { r.bound = [out.why]; continue; }
        if (!out.floating) r._tagStart = out.joints.map((sj) => sj.q);
        r.bound = out.bound; r.gap = out.gap; r.penetration = 0; r.palmResidual = null;
        r.solved = { hand: this.root.localToWorld(_rv4.set(...out.tip)).toArray(), mode: out.mode, stretched: out.stretched };
        const applyPos = out.floating || (typeof out.stretched === 'number' && out.stretched > 1.0001);
        for (const sj of out.joints) {
          const n = chainNodeMap.get(sj.name) ?? this._nodeByName(sj.name);
          if (!n) continue;
          const solvedWQ = sj.worldQ ?? sj.q;
          if (solvedWQ) {
            const baseRootQ = baseRootQs.get(n) ?? new THREE.Quaternion();
            const wantRootQ = new THREE.Quaternion(solvedWQ[0], solvedWQ[1], solvedWQ[2], solvedWQ[3]).multiply(baseRootQ);
            n.parent?.updateWorldMatrix(true, false);
            const pRootQ = n.parent
              ? invRootWorldQ.clone().multiply(n.parent.getWorldQuaternion(new THREE.Quaternion()))
              : new THREE.Quaternion();
            const targetLocalQ = pRootQ.invert().multiply(wantRootQ).normalize();
            this._writeBone(n, targetLocalQ.toArray(), r.weight);
            n.updateMatrixWorld(true);
          }
          if (applyPos && sj.worldPos) {
            const rp = r._tagRestPos.get(n);
            if (rp) {
              const worldPt = this.root.localToWorld(new THREE.Vector3(sj.worldPos[0], sj.worldPos[1], sj.worldPos[2]));
              n.parent?.updateWorldMatrix(true, false);
              const parentLocal = n.parent ? n.parent.worldToLocal(worldPt) : worldPt;
              n.position.copy(rp).lerp(parentLocal, r.weight);
              n.updateMatrixWorld(true);
            }
          }
        }
        continue;
      }

      const raw = typeof r.target === 'function' ? r.target() : r.target;
      const tw = Array.isArray(raw) ? raw : raw?.pos;
      const normal = Array.isArray(raw) ? null : raw?.normal;
      if (!tw || tw.length !== 3 || !tw.every(Number.isFinite)) { r.bound = ['no-target']; continue; }

      const palm = (r.palm !== false && normal && normal.length === 3 && normal.every(Number.isFinite))
        ? { dir: [-normal[0], -normal[1], -normal[2]] } : null;
      const hint = typeof r.hint === 'function' ? r.hint() : r.hint;
      const out = solveChain(ch, this, tw, r.lastElbow, { palm, lastPick: r.lastPick, lastSwivel: r.lastSwivel, lastTwist: r.lastTwist, lastWrist: r.lastWrist, lastGap: r.lastGap, dt, meet: raw?.meet === true,
        ...(Array.isArray(hint) && hint.length === 3 && hint.every(Number.isFinite) ? { hintWorld: hint } : {}) });
      if (!out.ok) { r.bound = [out.why]; continue; }
      r.bound = out.res.bound; r.gap = out.res.gap; r.lastPick = out.pick ?? null; r.lastSwivel = out.swivelUsed ?? null; r.penetration = out.penetration ?? 0; r.lastElbow = out.elbowOffset;
      r.solved = { elbow: this.root.localToWorld(_rv3.set(...out.res.elbow)).toArray(),
                   hand: this.root.localToWorld(_rv4.set(...out.res.hand)).toArray() };
      const q = { upper: out.upper, lower: out.lower };
      r._nu = ch.nodes.upper; r._nl = ch.nodes.lower;
      this._writeBone(ch.nodes.upper, q.upper, r.weight);
      this._writeBone(ch.nodes.lower, q.lower, r.weight);
      if (out.hand) { r._nh = ch.nodes.end; this._writeBone(ch.nodes.end, out.hand, r.weight); }
      r.palmResidual = out.palmResidual ?? null;
      r.lastTwist = out.palmTwist ?? null;
      r.lastGap = out.res.gap;
      r.lastWrist = out.hand ?? null;
    }
  }

  _writeBone(node, q, weight) {
    const c = this._composeBegin(node);
    _rq3.set(q[0], q[1], q[2], q[3]);
    node.quaternion.slerp(_rq3, weight);
    this._composeEnd(node, c);
  }

  _reachOwned() {
    if (!this._reach?.size) return null;
    const s = new Set();
    for (const r of this._reach.values()) {
      const ch = this._chains?.get(r.key);
      if (ch && r.weight > 0.02) { s.add(ch.nodes.upper); s.add(ch.nodes.lower); }
    }
    return s.size ? s : null;
  }

  clearPose() { if (this._override) this._override.wantWeight = 0; }

  /** The action for a clip name (a slot, or a library file), loading it on first ask: null until it lands. */
  ensureClip(name) {
    if (this.actions[name]) return this.actions[name];
    if (!this.vrm.humanoid || !hasFile(name)) return null;
    this._clipLoads ??= new Map();
    if (!this._clipLoads.has(name)) {
      this._clipLoads.set(name, clipFor(this.vrm, clipFile(name)).then((clip) => {
        if (this._disposed) return;
        const a = this.mixer.clipAction(clip);
        a.enabled = true; a.setEffectiveWeight(0); a.play();
        this.actions[name] = a;
      }).catch((e) => { console.warn(`[clips] '${name}' unavailable — the nearest posture stands in`, e?.message ?? e); setTimeout(() => this._clipLoads.delete(name), CLIP_RETRY_MS); }));
    }
    return null;
  }

  /** The action that plays `name` in a seat: its own once loaded (asking for it starts the download), until then its
   *  nearest loaded posture. */
  _seatAction(name) {
    let a = this.ensureClip(name);
    while (!a && CLIP_FALLBACK[name]) { name = CLIP_FALLBACK[name]; a = this.actions[name]; }
    return a ?? this.actions.idle;
  }
  /** Hold a socket's pose: `clips` = [[name, weight]] (weights sum to 1), `phase` = null (clips play at their own
   *  rate) or 0..1 (every clip's time is that fraction of its length: locked to the thing's motion, or to an enter's
   *  progress). Called every frame while seated; null lets go, and the body's own clip comes back. A clip still loading
   *  is stood in for by its nearest loaded posture, so the weights never fall short of a whole body. */
  setSeatBlend(clips, phase = null) {
    if (!clips) {
      if (!this._sb) return;
      for (const [a] of this._sb.w) a.fadeOut(0.25);
      this._sb = null; this.current = null;
      this.setClip('idle');
      return;
    }
    if (!this._sb) {
      const was = this.current, stays = was && clips.some(([n]) => this._seatAction(n) === was);   // already in the seat's clip, or in what stands in for it: it keeps its weight
      if (was && !stays && was !== this.onceAnim?.action) was.fadeOut(0.25);
      this._sb = { w: new Map(stays ? [[was, was.getEffectiveWeight()]] : []), want: [], phase: null };
      this.current = null; this.currentSlot = null; this._xfade = null;
    }
    this._sb.want = clips; this._sb.phase = Number.isFinite(phase) ? phase : null;
  }
  /** The slot actually carrying the body: currentSlot, or the seat blend's heaviest clip (occupants.js reads this). */
  playingSlot() {
    if (!this._sb) return this.currentSlot;
    let best = null, bw = 0;
    for (const [a, w] of this._sb.w) if (w > bw) { best = a; bw = w; }
    if (!best) return null;
    for (const [n, act] of Object.entries(this.actions)) if (act === best) return n;
    return null;
  }
  _applySeatBlend(dt) {
    const sb = this._sb;
    const target = new Map();
    for (const [name, w] of sb.want) {
      const a = this._seatAction(name);
      if (a) target.set(a, (target.get(a) ?? 0) + w);
    }
    for (const a of target.keys()) if (!sb.w.has(a)) { a.stopFading(); sb.w.set(a, 0); a.enabled = true; if (sb.phase == null) a.reset(); a.play(); }
    const over = this.onceAnim ? 1 - Math.min(1, this.onceAnim.action.getEffectiveWeight()) : 1;
    const k = Math.min(1, 10 * dt);
    for (const [a, cur] of sb.w) {
      const want = target.get(a) ?? 0;
      const w = cur + (want - cur) * k;
      if (want === 0 && w < 1e-3) { a.setEffectiveWeight(0); sb.w.delete(a); continue; }
      sb.w.set(a, w);
      a.setEffectiveWeight(w * over);
      if (sb.phase != null) { a.timeScale = 0; a.paused = false; a.time = sb.phase * a.getClip().duration; }
      else a.timeScale = 1;
    }
  }

  /** Sparse bone overrides a socket holds over its pose ({spine: [x,y,z,w]}: normalized humanoid bones, parent-local).
   *  A bone the person's own held pose or a reach names stays theirs. Null lets go. */
  setSeatHold(bones) {
    if (!bones || !Object.keys(bones).length) { if (this._seatHold) this._seatHold.want = 0; return; }
    const nodes = this._resolveBones(Object.keys(bones)).map(([n, node]) => [node, new THREE.Quaternion(...bones[n]).normalize()]);
    this._seatHold = { nodes, w: this._seatHold?.w ?? 0, want: 1 };
  }
  _applySeatHold(dt) {
    const h = this._seatHold;
    h.w += (h.want - h.w) * Math.min(1, 8 * dt);
    if (h.want === 0 && h.w < 0.01) { for (const [node] of h.nodes) { const r = this._composed.get(node); if (r?.live && node.quaternion.equals(r.out)) { node.quaternion.copy(r.base); r.live = false; } } this._seatHold = null; return; }
    const mine = new Set((this._override?.weight > 0.02 ? this._override.nodes : []).map(([, n]) => n));
    const reach = this._reachOwned();
    for (const [node, q] of h.nodes) if (!mine.has(node) && !reach?.has(node)) this._writeBone(node, [q.x, q.y, q.z, q.w], h.w);
  }

  /** What holding a thing does to this body (grabbable, client/lib/hand-actions.js): sparse normalized-bone rotations, the
   *  fingers of each holding hand (a grip's preset) and, for a body without tracked hands, the arms' hold pose. Every
   *  client sets the same from the door's hold record and the thing's component: presence, never streamed. It applies
   *  after a seat's hold (a held thing wins its hand) and yields to the person's own held pose and reach. Null lets go. */
  setHoldPose(bones) {
    const key = bones ? JSON.stringify(bones) : null;
    if (!key || key === '{}') { if (this._holdPose) this._holdPose.want = 0; return; }
    if (this._holdPose?.key === key) { this._holdPose.want = 1; return; }
    const nodes = this._resolveBones(Object.keys(bones)).map(([n, node]) => [node, new THREE.Quaternion(...bones[n]).normalize()]);
    this._holdPose = { key, nodes, w: this._holdPose?.w ?? 0, want: 1 };
  }
  _applyHoldPose(dt) {
    const h = this._holdPose;
    h.w += (h.want - h.w) * Math.min(1, 10 * dt);
    if (h.want === 0 && h.w < 0.01) { for (const [node] of h.nodes) { const r = this._composed.get(node); if (r?.live && node.quaternion.equals(r.out)) { node.quaternion.copy(r.base); r.live = false; } } this._holdPose = null; return; }
    const mine = new Set((this._override?.weight > 0.02 ? this._override.nodes : []).map(([, n]) => n));
    const reach = this._reachOwned();
    for (const [node, q] of h.nodes) if (!mine.has(node) && !reach?.has(node)) this._writeBone(node, [q.x, q.y, q.z, q.w], h.w);
  }

  /** Turn the head toward a look direction, in the BODY's frame (yaw about its up, pitch about its right, radians,
   *  + = left / up), clamped to the socket's limits and shared between neck (40%) and head (60%) — the turn a seated
   *  person makes to look round. Null lets the head go back to the clip. */
  setSeatLook(look) {
    if (!look) { if (this._seatLook) this._seatLook.want = 0; return; }
    this._seatLook = { yaw: look.yaw, pitch: look.pitch, w: this._seatLook?.w ?? 0, want: 1 };
  }
  _applySeatLook(dt) {
    const L = this._seatLook, h = this.vrm.humanoid;
    L.w += (L.want - L.w) * Math.min(1, 8 * dt);
    if (L.want === 0 && L.w < 0.01) { this._seatLook = null; return; }
    const parts = [['neck', 0.4], ['head', 0.6]].map(([n, f]) => [h?.getNormalizedBoneNode?.(n), f]).filter(([n]) => n);
    if (!parts.length) return;
    if (parts.length === 1) parts[0][1] = 1;
    this.root.getWorldQuaternion(_sl3).invert();
    for (const [node, f] of parts) {
      const r = this._composeBegin(node);
      _sl1.setFromAxisAngle(_Y2, L.yaw * f * L.w).multiply(_sl2.setFromAxisAngle(_X, -L.pitch * f * L.w));
      node.parent.getWorldQuaternion(_sl2).premultiply(_sl3);
      node.quaternion.premultiply(_sl2).premultiply(_sl1).premultiply(_sl2.invert());
      this._composeEnd(node, r);
    }
  }

  /** Which body point a socket seats (hips | feet | head): its place in the root's frame, measured from the posed
   *  skeleton every frame it is asked for, so any body in any clip lands on the socket. Null = not measured yet. */
  setAnchorWant(kind) { this._anchorWant = kind && kind !== 'root' ? kind : null; if (!this._anchorWant) this._anchorOff = null; }
  anchorOffset() { return this._anchorOff ?? null; }
  _measureAnchor() {
    const h = this.vrm.humanoid; const k = this._anchorWant;
    const bone = (n) => h?.getRawBoneNode?.(n) ?? h?.getNormalizedBoneNode?.(n) ?? null;
    let p = null;
    if (k === 'hips') {
      const n = bone('hips') ?? this.tagNode('seat') ?? this.tagNode('pelvis');
      if (n) p = n.getWorldPosition(_sa1);
    } else if (k === 'head') {
      const n = bone('head') ?? this.tagNode('head');
      if (n) p = n.getWorldPosition(_sa1);
    } else if (k === 'feet') {
      const l = bone('leftFoot'), r = bone('rightFoot');
      if (l && r) {
        p = l.getWorldPosition(_sa1).add(r.getWorldPosition(_sa2)).multiplyScalar(0.5);
      } else if (this.bodyTags?.ok && this.bodyTags.feet) {
        const footNodes = Object.entries(this.bodyTags.feet)
          .map(([fk, nm]) => this._nodeByName(nm, this.bodyTags.footIndices?.[fk]))
          .filter(Boolean);
        if (footNodes.length) {
          p = _sa1.set(0, 0, 0);
          for (const fn of footNodes) p.add(fn.getWorldPosition(_sa2));
          p.multiplyScalar(1 / footNodes.length);
        }
      }
    }
    if (!p) { this._anchorOff = null; return; }
    this.root.worldToLocal(p);
    if (k === 'feet') p.y -= (this._footRestY ?? 0) * this.vrm.scene.scale.y;
    this._anchorOff = p.toArray();
  }

  /** Move a held pose's hips translation onto the root, leaving every joint where it is in the world, for the
   *  moment a sim takes the body (its rotations-only pose would snap a kneel back to standing height). `clip: true`
   *  bakes a lowering clip's hips too (sit, lie). One convention everywhere: the root carries every drop, the hips
   *  stay at rest while limp (_park). True when something moved. */
  bakeHipsIntoRoot({ clip = false } = {}) {
    let moved = false;
    // in a headset the body hangs from the head by this offset (xr/xr-body.js): a limp one must not, or its sim measures the hips from the wrong height
    const off = this.vrm.scene?.position;
    if (off && off.lengthSq() > 1e-8) {
      this.root.position.add(_hv.copy(off).applyQuaternion(this.root.quaternion));
      off.set(0, 0, 0);
      moved = true;
    }
    const o = this._override;
    if (o?.kind === 'pose' && o.hipsT && o.hipsNode) {
      o.hipsNode.parent.updateWorldMatrix(true, false);
      _hv.copy(o.hipsT).multiplyScalar(o.weight)
        .applyMatrix3(new THREE.Matrix3().setFromMatrix4(o.hipsNode.parent.matrixWorld));
      this._rawRelease(o.hipsNode);
      o.hipsT = null; o.hipsNode = null;
      this.root.position.add(_hv);
      moved = true;
    }
    const hips = clip ? this.vrm.humanoid?.getNormalizedBoneNode('hips') : null;
    const rest = hips && this._hipsRest();
    if (rest) {
      _hv.copy(hips.position).sub(rest);
      if (_hv.lengthSq() > 1e-8) {
        hips.parent.updateWorldMatrix(true, false);
        _hv.applyMatrix3(new THREE.Matrix3().setFromMatrix4(hips.parent.matrixWorld));
        hips.position.copy(rest);
        this.root.position.add(_hv);
        moved = true;
      }
    }
    if (moved) this.root.updateMatrixWorld(true);
    return moved;
  }

  _hipsRest() {
    if (this.__hipsRest !== undefined) return this.__hipsRest;
    const p = this.vrm.humanoid?.normalizedRestPose?.hips?.position;
    return (this.__hipsRest = Array.isArray(p) && p.length === 3 ? new THREE.Vector3().fromArray(p) : null);
  }

  /** Go limp, or stand back up. A ragdoll drives only DRIVEN_BONES, so every other bone is parked at its rest
   *  rotation each frame after the mixer writes it (_park). The mixer keeps running: its actions are play()ed once
   *  and cross-faded by weight, and stopAllAction() would snap the skeleton to its bind pose.
   *  `bake`: your own body only (a remote's root arrives carrying its drop; bakeHipsIntoRoot). */
  setLimp(on, { bake = false } = {}) {
    on = !!on;
    if (on === this._limp) return;
    if (on && bake) { this.setPuppetScale(1); this.bakeHipsIntoRoot(); }   // it lies at the size everyone else draws, not the one a headset fits to you
    const hipsNode = on ? this.vrm.humanoid?.getNormalizedBoneNode('hips') : null;
    const clipHips = hipsNode?.position.clone() ?? null;
    if (on && bake) this.bakeHipsIntoRoot({ clip: true });
    this._limp = on;
    this.bodyRuntime?.setLimp?.(this.vrm, on);
    if (on) { this._limpEyes = !this.face.eyesShut() && this.setEyes(true); }
    else if (this._limpEyes) { this._limpEyes = false; this.setEyes(false); }
    if (!on) { this._releaseHair(); this._combHair(); }
    if (!on) this.wings.stoodUp();
    if (!on) {
      for (const [node, q] of this._parked ?? []) node.quaternion.copy(q);
      this._parked = null;
      if (this._parkedHips) this._parkedHips[0].position.copy(this._parkedHips[1]);
      this._parkedHips = null;
      return;
    }
    if (this.onceAnim) this.cancelOnce();
    for (const l of this._anims ?? []) this._handBack(l);
    this._anims = null;
    const driven = new Set(DRIVEN_BONES);
    this._parked = this._resolveBones(
      this._humanoidBones().filter((n) => !driven.has(n)))
      .map(([, node]) => [node, node.quaternion.clone()]);
    this._parkedHips = hipsNode && clipHips && this._hipsRest() ? [hipsNode, clipHips] : null;
    this._park();
    this.root.updateMatrixWorld(true);
  }

  _park() {
    for (const [node] of this._parked ?? []) node.quaternion.identity();
    if (this._parkedHips) this._parkedHips[0].position.copy(this._hipsRest());
  }

  // ---- composing on top of the clip. three.js writes a bone only when the clip's value changes, so a still
  // track is written once and anything composed on top would integrate. So: remember the clip's value and what we
  // left; if the bone still holds exactly what we left, put the clip's value back before composing again.
  _composeBegin(node) {
    let r = this._composed.get(node);
    if (!r) {
      r = { base: new THREE.Quaternion(), out: new THREE.Quaternion(), live: false };
      this._composed.set(node, r);
    }
    if (r.live && node.quaternion.equals(r.out)) node.quaternion.copy(r.base);
    r.base.copy(node.quaternion);
    return r;
  }
  _composeEnd(node, r) { r.out.copy(node.quaternion); r.live = true; }

  // the same guard over all three channels, per channel (vrm.update rewrites a humanoid bone's rotation, never its scale)
  _rawBegin(node) {
    this._rawComposed ??= new Map();
    let r = this._rawComposed.get(node);
    if (!r) {
      r = { bq: new THREE.Quaternion(), bp: new THREE.Vector3(), bs: new THREE.Vector3(),
        oq: new THREE.Quaternion(), op: new THREE.Vector3(), os: new THREE.Vector3(), live: false };
      this._rawComposed.set(node, r);
    }
    if (r.live) {
      if (node.quaternion.equals(r.oq)) node.quaternion.copy(r.bq);
      if (node.position.equals(r.op)) node.position.copy(r.bp);
      if (node.scale.equals(r.os)) node.scale.copy(r.bs);
    }
    r.bq.copy(node.quaternion); r.bp.copy(node.position); r.bs.copy(node.scale);
    return r;
  }
  _rawEnd(node, r) { r.oq.copy(node.quaternion); r.op.copy(node.position); r.os.copy(node.scale); r.live = true; }
  _rawRelease(node) {
    const r = this._rawComposed?.get(node);
    if (!r?.live) return;
    if (node.quaternion.equals(r.oq)) node.quaternion.copy(r.bq);
    if (node.position.equals(r.op)) node.position.copy(r.bp);
    if (node.scale.equals(r.os)) node.scale.copy(r.bs);
    if (!node.matrixAutoUpdate) node.updateMatrix();
    r.live = false;
  }

  _applyRawPose() {
    const o = this._override;
    if (o?.kind !== 'pose' || !o.raw?.length || this._limp) return;
    const w = o.weight;
    for (const e of o.raw) {
      const rest = this._rawRest(e.node);
      if (!rest) continue;
      const r = this._rawBegin(e.node);
      if (e.q) {
        _hq.copy(rest.pqInv).multiply(e.q).multiply(rest.pq).multiply(rest.rq);
        e.node.quaternion.slerp(_hq, w);
      }
      if (e.t) e.node.position.addScaledVector(_hv.set(e.t[0], e.t[1], e.t[2]).applyMatrix3(rest.pinv), w);
      if (e.s) e.node.scale.multiply(_hs.set(e.s[0], e.s[1], e.s[2]).lerp(_ONE, 1 - w));
      if (!e.node.matrixAutoUpdate) e.node.updateMatrix();   // spring joints rebuild their matrices by hand
      this._rawEnd(e.node, r);
    }
  }

  _humanoidBones() { return Object.keys(this.vrm.humanoid?.humanBones ?? {}); }

  /** World positions of the humanoid bones in the neutral rest pose (every rotation identity; translations, e.g. a
   *  posed hips, are left as they are), without disturbing
   *  the pose on screen. The ragdoll measures against this, never the live skeleton. */
  restBonePositions(names = null) {
    const h = this.vrm.humanoid;
    if (!h) return null;
    const saved = [];
    for (const name of this._humanoidBones()) {
      const node = h.getNormalizedBoneNode(name);
      if (node) { saved.push([node, node.quaternion.clone()]); node.quaternion.identity(); }
    }
    this.root.updateMatrixWorld(true);
    const out = {};
    for (const name of names ?? this._humanoidBones()) {
      const node = h.getNormalizedBoneNode(name);
      if (node) out[name] = node.getWorldPosition(new THREE.Vector3());
    }
    for (const [node, q] of saved) node.quaternion.copy(q);
    this.root.updateMatrixWorld(true);
    return out;
  }

  _sampleTrack(keys, t, out) {
    if (t <= keys[0].t) return out.copy(keys[0].q);
    const last = keys[keys.length - 1];
    if (t >= last.t) return out.copy(last.q);
    for (let i = 1; i < keys.length; i++) {
      if (t <= keys[i].t) {
        const a = keys[i - 1], b = keys[i];
        const f = (t - a.t) / Math.max(1e-4, b.t - a.t);
        return out.copy(a.q).slerp(b.q, f);
      }
    }
    return out.copy(last.q);
  }

  _applyOverride(dt, now) {
    const taken = this._reachOwned();
    const posed = this._override ? this._applyPoseSlot(dt, taken) : null;
    if (this._anims?.length) {
      for (const l of this._anims) this._applyAnimSlot(l, dt, now, taken, posed);
      this._anims = this._anims.filter((l) => !l.done);
    }
  }

  _applyPoseSlot(dt, taken) {
    const o = this._override;
    const posed = new Set();
    o.weight += (o.wantWeight - o.weight) * Math.min(1, 12 * dt);
    if (o.wantWeight === 0 && o.weight < 0.02) {
      for (const [, node] of o.nodes) {
        const r = this._composed.get(node);
        if (r?.live && node.quaternion.equals(r.out)) { node.quaternion.copy(r.base); r.live = false; }
      }
      if (o.hipsNode) this._rawRelease(o.hipsNode);
      for (const e of o.raw ?? []) this._rawRelease(e.node);
      this._override = null;
      return posed;
    }

    if (o.kind === 'pose' && o.hipsNode && o.hipsT) {
      const r = this._rawBegin(o.hipsNode);
      o.hipsNode.position.addScaledVector(o.hipsT, o.weight);
      this._rawEnd(o.hipsNode, r);
    }

    if (o.kind === 'pose') {
      for (const [name, node] of o.nodes) {
        const target = o.targets.get(name);
        if (!target || taken?.has(node)) continue;
        const r = this._composeBegin(node);
        node.quaternion.slerp(target, o.weight);
        this._composeEnd(node, r);
        posed.add(node);
      }
    }
    return posed;
  }

  _applyAnimSlot(o, dt, now, taken, posed) {
    o.weight += (o.wantWeight - o.weight) * Math.min(1, 12 * dt);
    if (o.wantWeight === 0 && o.weight < 0.02) {
      for (const [, node] of o.nodes) {
        if (posed?.has(node)) continue;
        const r = this._composed.get(node);
        if (r?.live && node.quaternion.equals(r.out)) { node.quaternion.copy(r.base); r.live = false; }
      }
      o.done = true;
      return;
    }
    let tt = (now - o.start) / 1000;
    if (tt >= o.dur) {
      if (o.loop) tt %= o.dur; else { o.wantWeight = 0; tt = o.dur; }
    }
    for (const [name, node] of o.nodes) {
      if (taken?.has(node)) continue;
      const r = posed?.has(node) ? this._composed.get(node) : this._composeBegin(node);
      this._sampleTrack(o.tracks.get(name), tt, o._scratch);
      node.quaternion.slerp(o._scratch, o.weight);
      this._composeEnd(node, r);
    }
  }

  /** This body's chosen size (body-scale.js). True when it changed. */
  setUserScale(u) {
    const v = clampBodyScale(u);
    if (v === (this.userScale ?? 1)) return false;
    this.userScale = v; this._applyBodyScale();
    return true;
  }
  /** The VR device fit (xr-scale.js puppetScale, 1/k), composed under the chosen size. xr-body.js sets it while
   *  presenting; xr.js puts it back to 1 when the session ends. */
  setPuppetScale(p) {
    const v = p > 0 && Number.isFinite(p) ? p : 1;
    if (v === (this._puppet ?? 1)) return false;
    this._puppet = v; this._applyBodyScale();
    return true;
  }
  /** The body's model→root multiplier: chosen size × VR fit. The seat seam (occupants.js occupantScalar) reads this. */
  bodyScale() { return (this.userScale ?? 1) * (this._puppet ?? 1); }
  _applyBodyScale() {
    const sc = this.vrm?.scene;
    if (!sc) return;
    sc.scale.setScalar(this.bodyScale());
    sc.updateMatrixWorld(true);
    this.plate._ownClear = null;
    if (this._chains) for (const key of [...this._chains.keys()]) this._chains.set(key, measureChain(this, key));
  }
  /** Metres the nameplate hangs over the measured crown, at the authored size (body-scale.js plateLift). 0 = auto. */
  setPlateY(m) {
    const v = clampPlateY(m);
    if (v === (this.plateY ?? 0)) return false;
    this.plateY = v; this.plate._ownClear = null;
    return true;
  }

  /** Everything transient this body was expressing (pill, bubble, held pose, limpness, gaze) belongs to the
   *  generation that expressed it, and does not ride along on a takeover. */
  resetTransients() {
    this.setTyping(null);
    this.plate.bubbleUntil = 0;
    this.speakUntil = 0;
    this.voiceLevel = null;
    this.clearPose();
    for (const l of this._anims ?? []) this._handBack(l);
    this._anims = null;
    this.clearReach();
    this.setLimp(false);
    this.setGazeTarget(null);
    this.setClip('idle');
  }

  _placeGhost() {
    if (!this._ghost) return;
    const s = Math.max(0.5, Math.min(2.0, this.userScale ?? 1));
    this._ghost.scale.set(0.75 * s, 1.35 * s, 0.75 * s);
    let y = 1.05 * (this.userScale ?? 1);
    const hp = this.headWorldPosition(_ghostTmp);
    if (hp) {
      const hy = hp.y - this.root.position.y;
      if (Number.isFinite(hy)) y = Math.max(0.25 * s, Math.min(1.05 * (this.userScale ?? 1), hy * 0.65));
    }
    this._ghost.position.y = y;
  }

  /** Hide/show this avatar's body mesh, lamps, and ground shadow while keeping its nameplate and a small ghost-diamond
   *  marker visible so nobody is ever completely invisible (distance-guard.js, #559). */
  setBodyHidden(hidden) {
    const next = !!hidden;
    if (next === this._bodyHidden) return;
    this._bodyHidden = next;
    if (this.vrm?.scene) this.vrm.scene.visible = !next;
    if (this.shadow) this.shadow.visible = !next && this._shadowWant;
    if (this.groundDecal) this.groundDecal.visible = !next && this._decalWant;
    if (next) {
      for (const { key } of this._lamps ?? []) updateRequest(key, { intensity: 0 });
      if (!this._ghost) {
        this._ghost = makeGhostMarker();
        this.root.add(this._ghost);
      }
      this._placeGhost();
      this._ghost.visible = true;
    } else if (this._ghost) {
      this._ghost.visible = false;
    }
  }

  /** Your own plate is hidden while presenting (xr.js hideLabel) and in desktop first person (controller.js). */
  get ownPlateHidden() { return !!(this.hideLabel || this.firstPersonView); }

  /** Rename the body: the nameplate is redrawn (nameplate.js), nothing else is touched. */
  setName(name) { this.plate.setName(name); }
  repaintLabel() { this.plate.repaintLabel(); }
  /** A seated body whose profile gate is closed (occupants.js) wears a small ≈ on its nameplate. */
  setSeatApprox(on) { this.plate.setSeatApprox(on); }
  /** The typing pill's state, or null to stop (nameplate.js). */
  setTyping(state) { this.plate.setTyping(state); }
  /** A speech bubble over the plate, and the mouth's envelope for it (nameplate.js). */
  say(text, opts) { this.plate.say(text, opts); }
  get label() { return this.plate.label; }
  get bubble() { return this.plate.bubble; }
  get typing() { return this.plate.typing; }
  get _plateRest() { return this.plate._plateRest; }
  get _seatApprox() { return this.plate._seatApprox; }

  /** vrm.update, with three-vrm's springBoneManager held off while ammodoll owns the hair (__simHair): one author
   *  per bone, or its write inside vrm.update would win. */
  _vrmUpdate(dt) {
    const sbm = this.__simHair ? this.vrm.springBoneManager : null;
    if (sbm) this.vrm.springBoneManager = null;
    this.vrm.update(dt);
    if (sbm) this.vrm.springBoneManager = sbm;
  }

  /** One frame of the eased crossfade (see _setAction): smoothstep in (linear for a cut landing inside an ease), its
   *  complement out. */
  _stepXfade(dt) {
    if (!this._xfade) return;
    const x = this._xfade; x.t += dt; const u = Math.min(1, x.t / x.dur), w = x.linear ? u : u * u * (3 - 2 * u);
    x.in.setEffectiveWeight(x.in0 + (1 - x.in0) * w); if (x.out && x.out !== x.in) x.out.setEffectiveWeight(x.out0 * (1 - w));
    if (u >= 1) { if (x.out && x.out !== x.in) x.out.setEffectiveWeight(0); this._xfade = null; }
  }

  update(dt, now = performance.now()) {
    this._stepXfade(dt);
    const BC = globalThis.__ewBC ?? (() => {});
    if (this.onceAnim && (now > this.onceAnim.until || (this.onceAnim.overlay && this.onceAnim.action.paused))) this.cancelOnce();

    if (this._sb) this._applySeatBlend(dt);
    BC('av:mixer');
    this.mixer.update(dt);
    if (this.onceAnim?.overlay && this._gestureMixer) {
      this._gestureMixer.update(dt);
      // Three.js PropertyMixer.apply skips writing unchanged keyframes, letting a moving base/idle mixer win during a held gesture pose; flush active gesture bindings each frame.
      for (const b of this._gestureMixer._bindings ?? []) {
        if (b.useCount > 0) b.binding.setValue(b.buffer, (this._gestureMixer._accuIndex + 1) * b.valueSize);
      }
    }
    if (this.bodyRuntime && !this._limp) this.bodyRuntime.afterMixer(this.vrm, this.mixer);
    for (const node of this._swimNodes ?? []) {
      const r=this._composed.get(node);
      if(r?.live && node.quaternion.equals(r.out))node.quaternion.copy(r.base);
    }
    this._swimNodes=[];
    if (usesSwimPose(this.locomotion, this.postureSlot, { limp: this._limp, override: !!this._override, onceAnim: !!this.onceAnim })) {
      for(const [name,rotation] of Object.entries(swimPose(now/1000,this.locomotion.mode==='surface'))){
        const node=this.vrm.humanoid?.getNormalizedBoneNode(name);if(!node)continue;
        const r=this._composeBegin(node);
        node.quaternion.setFromEuler(new THREE.Euler(...rotation));
        this._composeEnd(node,r);this._swimNodes.push(node);
      }
    }

    BC('av:park');
    if (this._limp) this._park();
    // Clamped non-humanoid gaze aim (1-joint `solveAimChain` on `gaze` -> `head` tag) when VRM lookAt is absent
    let gazeWroteHead = false;
    if (!this.vrm.lookAt && !this._limp && this.face?._hasGaze && this.face.gazeGoal) {
      const gazeNode = this.tagNode('gaze') ?? this.tagNode('head');
      if (gazeNode) {
        this._composeBegin(gazeNode);   // from the clip's pose, never from last frame's look
        this.root.updateMatrixWorld(true);
        const inv = this.root.matrixWorld.clone().invert();
        const origin = gazeNode.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv).toArray();
        const target = this.face.gazeGoal.clone().applyMatrix4(inv).toArray();
        const g = solveAimChain({ joints: [{ name: gazeNode.name || 'gaze', pos: origin }], target, maxBendDeg: 60, tipOffset: [0, 0, 1] });
        const gq = g.ok ? g.joints?.[0]?.q : null;
        if (gq) {
          const rootWorldQ = this.root.getWorldQuaternion(new THREE.Quaternion());
          const invRootWorldQ = rootWorldQ.clone().invert();
          const baseRootQ = invRootWorldQ.clone().multiply(gazeNode.getWorldQuaternion(new THREE.Quaternion()));
          const wantRootQ = new THREE.Quaternion(gq[0], gq[1], gq[2], gq[3]).multiply(baseRootQ);
          gazeNode.parent?.updateWorldMatrix(true, false);
          const pRootQ = gazeNode.parent
            ? invRootWorldQ.clone().multiply(gazeNode.parent.getWorldQuaternion(new THREE.Quaternion()))
            : new THREE.Quaternion();
          const localQ = pRootQ.invert().multiply(wantRootQ).normalize();
          this._writeBone(gazeNode, localQ.toArray(), 1);
          if (gazeNode === this.head) gazeWroteHead = true;
        }
      }
    }

    BC('av:head');
    if (this.head && !this._limp && !gazeWroteHead) {
      const r = this._composeBegin(this.head);
      if (this.pitch) {
        this.head.quaternion.premultiply(
          _pq.setFromAxisAngle(_X, THREE.MathUtils.clamp(this.pitch, -0.5, 0.6)));
      }
      this._composeEnd(this.head, r);
    }
    if (this._seatLook && !this._limp) this._applySeatLook(dt);
    BC('av:swim');
    if (this._swimW || this.postureSlot === 'swim' || this.postureSlot === 'tread') this._swimLayer(dt, now);
    BC('av:override');
    if (this._override || this._anims?.length) this._applyOverride(dt, now);
    if (this._seatHold && !this._limp) this._applySeatHold(dt);
    if (this._holdPose && !this._limp) this._applyHoldPose(dt);

    const meets = this.meeting(), waits = meets || (!this._limp && [...this._reach?.values() ?? []].some((r) => r.relation?.who && r.relation.who !== this._reachOwner));
    if (meets) this._noteFreeLimbs();
    if (waits) waiting.push({ av: this, dt, now, turn: this.trackedArms ? 0 : meets ? 1 : 2 }); else this.settle(dt, now);
  }

  /** The rest of the frame, from the reach on. A body that reaches for another waits for it until every body has its pose
   *  (settleMeetings). */
  settle(dt, now) {
    const BC = globalThis.__ewBC ?? (() => {});
    BC('av:reach');
    if (this._reach?.size && !this._limp) this._applyReach(dt, now);
    else if (this._limp && this._reach?.size) { restoreReachNodes(this); this._reach.clear(); }

    this.face.update(dt, now);

    BC('av:gaze-expr');
    // One author per bone for the hair: while ammodoll owns the Hair_* bones (__simHair) the springBoneManager is
    // suppressed for the frame, or its write inside vrm.update would win. The whole manager, so a skirt or tail
    // freezes too while limp. Anything that ends a tumble without setLimp releases it here.
    if (this.__simHair && !this._limp) { this._releaseHair(); this._combHair(); }
    this._springsLimp(this._limp && !this.__simHair);
    this.onBeforeVrmUpdate?.(dt);
    if (this.bodyRuntime && !this._limp) { BC('av:body-runtime'); this.bodyRuntime.beforeVrmUpdate(this.vrm, dt); }
    this._vrmUpdate(dt);
    if (this._anchorWant) this._measureAnchor();

    // ---- wings, after vrm.update: wing bones are raw, but their parent clavicle only gets this frame's pose in
    // vrm.update. While limp they belong to the sim.
    this.wings.update(dt);
    if (this._override) this._applyRawPose();

    if (this._lampMats === undefined) {
      this._lampMats = [];
      this.vrm.scene.traverse((o) => {
        if (!o.isMesh) return;
        for (const m of (Array.isArray(o.material) ? o.material : [o.material])) {
          if (m?.emissiveIntensity !== undefined && /lampglass/i.test(m.name || '')) {
            this._lampMats.push({ m, base: m.emissiveIntensity ?? 1 });
          }
        }
      });
    }
    if (this._lampMats.length) {
      const phase = (now / 1000) * (Math.PI / BREATH);
      const breath = Math.abs(Math.sin(phase)) ** LAMP_SHAPE;
      const day = LAMP_DAY_FLOOR + (1 - LAMP_DAY_FLOOR) * glowScale();
      const k = (LAMP_FLOOR + (LAMP_PEAK - LAMP_FLOOR) * breath) * day;
      for (const { m, base } of this._lampMats) m.emissiveIntensity = base * k;
      for (const { key, intensity } of this._lamps) {
        updateRequest(key, { intensity: this._bodyHidden ? 0 : intensity * (LAMP_FLOOR
          + (LAMP_PEAK - LAMP_FLOOR) * breath) });
      }
    }

    if (this.shadow) {
      const rp = this.root.position;
      const gy = surfaceUnder(rp.x, rp.z, heightAt, rp.y + 0.05).y;
      const gap = Math.max(0, rp.y - gy);
      this.shadow.position.y = (gy - rp.y) + 0.02;
      const k = THREE.MathUtils.clamp(1 - gap / 3, 0, 1);
      this.shadow.scale.setScalar((0.55 + 0.45 * k) * (this.userScale ?? 1));
      this.shadow.material.opacity = k * k;
      this.groundDecal.material.userData.decal.opacity.value = k * k;
      const cue = k > 0.02 && !this.castsRealShadow();
      if (cue) this._placeDecal(rp.x, gy, rp.z, 0.5 * BLOB_SIZE * (0.55 + 0.45 * k) * (this.userScale ?? 1), now);
      this._decalWant = cue && this._decal.ok;
      this._shadowWant = cue && !this._decal.ok;
      this.groundDecal.visible = !this._bodyHidden && this._decalWant;
      this.shadow.visible = !this._bodyHidden && this._shadowWant;
    }

    if (this._ghost && this._bodyHidden) this._placeGhost();
    BC('av:plates');

    this.plate.update(dt, now);
  }

  /** Point the decal at (x, ground y, z) at size `half` (uniforms: no rebuild), and rebuild its surface patch only when the
   *  body has left it (DECAL.slack across, DECAL.regroundY up or down), outgrown it, or (checked every 20 updates) a receiver
   *  under it appeared, went, moved or changed shape; at most DECAL.rebuildsPerFrame rebuilds a frame across every body.
   *  `ok` false: past the triangle cap, so the flat sprite stands in. */
  _placeDecal(x, y, z, half, frame) {
    const d = this._decal, u = this.groundDecal.material.userData.decal;
    u.at.value.set(x, y, z); u.half.value = half;
    const p = d.patch;
    const left = !p || Math.hypot(x - p.x, z - p.z) > DECAL.slack * 0.8 || Math.abs(y - p.gy) > DECAL.regroundY || half > p.half + DECAL.slack * 0.2;
    if (!left && ++d.tick % 20 !== 0) return;
    const receivers = receiversAt(x, z, half + DECAL.slack);
    const sig = receivers.map(receiverKey).join('|');
    if (!left && sig === d.sig) return;
    if (!takeRebuild(frame)) return;   // this frame's rebuilds are spent: next frame
    d.sig = sig;
    const geo = buildGroundPatch(x, y, z, half, receivers);
    d.ok = !!geo;
    d.patch = geo ? geo.userData.patch : { x, gy: y, z, half };
    if (geo) { this.groundDecal.geometry.dispose(); this.groundDecal.geometry = geo; }
  }

  /** Whether this body throws a real shadow now: its lamp's, or a seat in the caster budget, with shadows on. */
  castsRealShadow() {
    if (!shadowsOn()) return false;
    if (this._lamps.length) {   // a wearer always draws into the sun's and spots' maps (no caster seat): its lamps, or the sun or a spot reaching it
      if (this._lamps.some(({ key }) => lampCasts(key))) return true;
      this.root.getWorldPosition(_wearerAt); _wearerAt.y += 0.9; return sunOrSpotReaches(_wearerAt, 1);
    }
    return !!this._casterId && casterCasting(this._casterId);
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    releaseOwner(this._lampOwner);
    if (this._casterId) releaseCaster(this._casterId);
    for (const { m, base } of this._lampMats ?? []) m.emissiveIntensity = base;
    if (this._ghost) { this.root.remove(this._ghost); this._ghost = null; }
    scene.remove(this.root);
    scene.remove(this.gaze);
    if (this.groundDecal) { scene.remove(this.groundDecal); this.groundDecal.geometry.dispose(); this.groundDecal.material.dispose(); }
    this.plate.dispose();
    for (const node of this._rawComposed?.keys() ?? []) this._rawRelease(node);
    this._rawComposed?.clear();
    this.bodyRuntime?.dispose?.(this.vrm);
    if (this.__simHair) this._releaseHair();
    this._combHair();
    if (this.__springsLimp) this._springsLimp(false);
    restoreReachNodes(this);
    this._reach?.clear();
    this.mixer.stopAllAction();
    this._gestureMixer?.stopAllAction();
    this._composed.clear();
    releaseVRM(this.vrm);
  }
}

let blobTex = null;
const BLOB_SIZE = 1.15;
function makeBlobShadow() {
  if (!blobTex) {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
    // strong enough to read as contact on flat ground through the decal's fades (0.5 / 0.22 gave ~2 % on a step)
    g.addColorStop(0, 'rgba(0,0,0,0.75)');
    g.addColorStop(0.6, 'rgba(0,0,0,0.32)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 128, 128);
    blobTex = new THREE.CanvasTexture(c);
  }
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(BLOB_SIZE, BLOB_SIZE).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false }),
  );
  m.position.y = 0.02;
  m.renderOrder = 1; m.userData.noWet = m.userData.noCloudShadow = true;
  return m;
}

/** The body of last resort (capsule-body.js): a real Avatar over a capsule puppet — labels, gestures, the XR arm
 *  solver and the wire all work on it. Never throws; never waits on the network (its clips are fetched best-effort). */
export function makeCapsuleAvatar(id, { hidden = false } = {}) {
  const av = new Avatar(id, makeCapsuleVrm({ grey: hidden }), {});
  if (hidden) av.plate.setLabel('blocked by you');
  av.isCapsule = true;
  av.hydrateClips(CORE_CLIPS).then(() => { if (!av._disposed) av.setClip(av.currentSlot ?? 'idle'); });
  return av;
}
/** `posture` says which clip they're in when the body is ready, so that somebody already sitting doesn't appear standing. */
export async function makeAvatar(id, libPath, { urgent = false, posture = null } = {}) {
  loadTrack(`avatar:${id}`, `${id} materializing`);
  const work = beginWork(`avatar ${id}`);
  const priority = urgent ? 2 : 1;
  try {
    work.phase('body');
    const [vrm] = await Promise.all([loadVRM(libPath, { priority }), ...CORE_CLIPS.map(vrmaBytes)]);
    const bodyDef = await bodyDefFor(libPath).catch(() => null);
    const bodyRuntime = await bodyRuntimeFor(libPath, (m, e) => report(`${id} ${m}`, e), bodyDef);
    bodyRuntime?.init(vrm);
    capEmissive(vrm, bodyDef?.def?.emissiveMax);
    work.phase('clips');
    const clips = {};
    // Register creator-authored glTF clips mapped in `asset.extras.eidoverse.body.clips` first (creator clips win;
    // bodies without `vrm.humanoid` NEVER run humanoid VRMA retargeting — missing locomotion slots stay `clip: "none"`).
    const rawAnims = Array.isArray(vrm.userData?.rawAnimations) ? vrm.userData.rawAnimations : [];
    const byAnimName = new Map(rawAnims.map((a) => [a.name, a]));
    const slotMap = vrm.userData?.bodyTags?.clips ?? {};
    for (const [slot, clipName] of Object.entries(slotMap)) {
      const anim = byAnimName.get(clipName);
      if (anim) clips[slot] = anim;
    }
    const now = posture?.();
    if (vrm.humanoid) {
      for (const slot of CORE_CLIPS) {
        if (clips[slot]) continue;
        try { clips[slot] = await clipFor(vrm, slot, { priority }); } catch (e) { report(`clip ${slot}`, e); }
      }
      if (hasFile(now) && !clips[now]) try { clips[now] = await clipFor(vrm, clipFile(now), { priority }); } catch { }   // setClip asks again, and says so
    }
    work.phase('compile');
    if (vrmWarmed(vrm)) {
      loadNote(`avatar ${id}`, 'compile skipped — pooled body, pipelines already warm');
    } else {
      // through the warm conductor (warm-queue.js), mesh by mesh with a frame between: the body's MToon set in one
      // gulp is a compile stall. frustumCulled off defeats the compile walk's culling while the body is detached.
      await warm(`avatar ${id}`, async (alive) => {
        const meshes = [];
        vrm.scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
        for (const mesh of meshes) {
          const culled = mesh.frustumCulled;
          mesh.frustumCulled = false;
          try { await renderer.compileAsync(mesh, camera, scene).catch(() => {}); }
          finally { mesh.frustumCulled = culled; }
          await nextFrame(); alive();
        }
      }, { p: urgent ? P_GATE : undefined });
      markVrmWarmed(vrm);
    }
    const av = new Avatar(id, vrm, clips, { lamps: bodyDef?.def?.lamps !== false });
    av.bodyRuntime = bodyRuntime;
    if (now && Object.hasOwn(clips, now)) av.setClip(now, 0, { fade: 0 });
    return av;
  } finally { loadDone(`avatar:${id}`); work.end(); }
}

export { angleDelta };
