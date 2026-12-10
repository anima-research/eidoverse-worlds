import { THREE } from '../core.js';
import { BREATH } from '../../../shared/breath.js';
import { resolveWingFold, WING_FOLD_KEY } from '../../../shared/wingfold.js';

// Wings, when a rig has them: [LR]_Wing_(Upper|Lower)[_<n>], four chains off the clavicles, any length. The flap
// is procedural, not a clip: VRMA addresses only humanoid bones, and the wings must stop being driven the instant
// the body goes limp. The axis is the body's forward (bone roll out of Blender is arbitrary); the sides differ by
// sign. The dials, idle and power, are read by _flap; `wingEffort` in [0,1] crossfades them term by term.
export const WING_IDLE = {
  deg: 10,
  hz: 1 / BREATH,
  bias: 0,
  tip: 0.9,
  lag: 0.25,
  sync: true,
  recover: 0.5,
  sweep: 18,
  sweepPhase: 0.25,
};

export const WING_POWER = {
  deg: 8,
  hz: 2.1,
  bias: -8,
  tip: 0.78,
  lag: 0.09,
  sync: true,
  recover: 0.55,
  sweep: 17,
  sweepPhase: 0.25,
};

// The folded-wing posture (test/client/flight-test.ts T6): a pose, not a clip, composed through _flap so folding
// inherits the ragdoll handover. Read out of the authored Blender action (wings-folded_1.asset.blend): quaternions
// local to each bone's rest, in three.js [x,y,z,w] order (Blender stores [w,x,y,z]).
// This is the SHARED fold, authored on mythos-wings. A rig may carry its own per-node fold in glTF extras
// (shared/wingfold.js); it is used only when every wing node has a valid entry, otherwise this table, unchanged.
const WING_FOLDED = {
  L_Wing_Lower: [-0.19528, +0.01928, +0.08113, +0.97720],
  L_Wing_Lower_1: [+0.00000, +0.00000, -0.14119, +0.98998],
  L_Wing_Lower_2: [+0.00000, -0.00000, -0.07015, +0.99754],
  L_Wing_Upper: [-0.61553, +0.10840, -0.23210, +0.74532],
  L_Wing_Upper_1: [+0.02722, +0.15488, -0.05078, +0.98625],
  L_Wing_Upper_2: [+0.07325, +0.01376, -0.08462, +0.99362],
  R_Wing_Lower: [-0.18819, -0.03912, -0.05598, +0.97976],
  R_Wing_Lower_1: [-0.00000, +0.00000, +0.15163, +0.98844],
  R_Wing_Lower_2: [-0.00000, +0.00000, +0.09890, +0.99510],
  R_Wing_Upper: [-0.57842, -0.13811, +0.24053, +0.76714],
  R_Wing_Upper_1: [+0.00000, -0.00000, +0.17326, +0.98488],
};

const _wmix = {};
function mixWings(a, b, t) {
  for (const k of Object.keys(a)) {
    const av = a[k], bv = b[k];
    _wmix[k] = (typeof av === 'number' && typeof bv === 'number') ? av + (bv - av) * t : av;
  }
  return _wmix;
}
const _wq = new THREE.Quaternion();
const _wpq = new THREE.Quaternion();
const _wacc = new THREE.Quaternion();
const _wr = new THREE.Quaternion();
const _wax = new THREE.Vector3();
const _wup = new THREE.Vector3();
const _wsw = new THREE.Quaternion();
const _wfl = new THREE.Quaternion();
const _wfd = new THREE.Quaternion();
const _wri = new THREE.Quaternion();
const _wid = new THREE.Quaternion();
const DEG = Math.PI / 180;

/** One body's wings. `a` is the Avatar that owns them (a piece never imports its owner). */
export class Wings {
  constructor(a) { this.a = a; }

  /** Per frame, after vrm.update (avatar.js update says why); while limp the wings belong to the sim. */
  update(dt) {
    if (this._wings === undefined) this._findWings();
    if (this._wings && !this.a._limp) this._flap(dt);
  }

  /** Getting up (setLimp): the flap captures where the sim left each wing and blends out of it. */
  stoodUp() {
    if (this._wings === undefined) this._findWings();
    if (this._wings) {
      for (const w of this._wings) w.from = w.node.quaternion.clone();
      this._wingBlend = 0;
    }
  }

  /** Find the wing bones once and remember their authored pose (every frame of _flap rebuilds from it, and the
   *  ragdoll reads it as its equilibrium). Wings are springbones, so three-vrm may have posed them already: prefer
   *  each spring joint's _initialLocalRotation, the live pose only for a bone no springbone claims. */
  _findWings() {
    this._wings = null;
    if (!this.a.vrm?.scene) return;
    const springRest = new Map();
    for (const j of this.a.vrm.springBoneManager?.joints ?? []) {
      if (j?.bone && j._initialLocalRotation) springRest.set(j.bone, j._initialLocalRotation);
    }
    const found = [];
    this.a.vrm.scene.traverse((o) => {
      const m = /^([LR])_Wing_(Upper|Lower)(?:_(\d+))?$/.exec(o.name ?? '');
      if (!m) return;
      found.push({
        node: o,
        rest: (springRest.get(o) ?? o.quaternion).clone(),
        side: m[1] === 'L' ? 1 : -1,
        lower: m[2] === 'Lower',
        depth: m[3] ? Number(m[3]) : 0,
      });
    });
    if (!found.length) return;
    found.sort((a, b) => a.depth - b.depth);
    // the fold target per wing: this rig's own (all wing nodes, valid) or the shared table — never a mix
    const extrasOf = (u) => (u && Object.prototype.hasOwnProperty.call(u, WING_FOLD_KEY) ? u : u?.gltfExtras ?? u);
    const fold = resolveWingFold(found.map((w) => [w.node.name, extrasOf(w.node.userData)]));
    for (const w of found) {
      const q = fold.bones?.get(w.node.name) ?? WING_FOLDED[w.node.name];
      w.fold = q ? new THREE.Quaternion(q[0], q[1], q[2], q[3]) : null;
    }
    this.foldSource = fold.source;
    if (fold.reason) console.warn(`[wings] custom fold refused (${fold.reason}); using the shared fold`);
    this._wings = found;
    this.a.__wingRest = new Map(found.map((w) => [w.node, w.rest]));
  }

  _flap(dt) {
    const want = THREE.MathUtils.clamp(this.a.wingEffort ?? 0, 0, 1);
    const have = this._wingEffort ?? 0;
    const tau = want > have ? 0.18 : 0.55;
    this._wingEffort = have + (want - have) * (1 - Math.exp(-dt / tau));
    const e = this._wingEffort;

    const fWant = this.a.wingsFolded ? 1 : 0;
    const fHave = this._wingFold ?? 0;
    this._wingFold = fHave + (fWant - fHave) * (1 - Math.exp(-dt / 0.45));
    const fold = this._wingFold;
    const folding = fold > 0.001;
    const W = e < 0.001 ? WING_IDLE : mixWings(WING_IDLE, WING_POWER, e);
    this._wingBlend = Math.min(1, (this._wingBlend ?? 1) + dt / Math.max(0.01, W.recover));
    this._wingT = (this._wingT ?? 0) + dt * Math.max(0, W.hz);
    this._wingT -= Math.floor(this._wingT);
    // the body's forward, from the normalized rig (those bones rest facing +Z; raw bones carry arbitrary roll)
    const h = this.a.vrm.humanoid;
    const ref = this._wingRef ?? (this._wingRef =
      h?.getNormalizedBoneNode?.('upperChest') ?? h?.getNormalizedBoneNode?.('chest')
      ?? h?.getNormalizedBoneNode?.('spine') ?? this.a.root);
    ref.getWorldQuaternion(_wq);
    _wax.set(0, 0, 1).applyQuaternion(_wq).normalize();
    _wup.set(0, 1, 0).applyQuaternion(_wq).normalize();
    for (const w of this._wings) {
      const ph = this._wingT - W.lag * w.depth - (W.sync || !w.lower ? 0 : 0.5);
      const amp = W.deg * Math.pow(W.tip, w.depth);
      const ang = (amp * Math.sin(ph * Math.PI * 2) + W.bias) * DEG * w.side;
      _wr.setFromAxisAngle(_wax, ang);
      const sw = W.sweep * Math.pow(W.tip, w.depth)
        * Math.sin((ph + W.sweepPhase) * Math.PI * 2) * DEG * -w.side;
      if (sw) _wr.premultiply(_wsw.setFromAxisAngle(_wup, sw));
      w.node.parent.getWorldQuaternion(_wpq);
      _wacc.copy(_wpq).invert().multiply(_wr).multiply(_wpq).multiply(w.rest);
      if (folding && w.fold) {
        _wfl.copy(_wacc).multiply(_wri.copy(w.rest).invert()).slerp(_wid, fold);
        _wfd.identity().slerp(w.fold, fold);
        _wacc.copy(_wfl).multiply(w.rest).multiply(_wfd);
      }
      if (this._wingBlend < 1 && w.from) {
        w.node.quaternion.copy(w.from).slerp(_wacc, this._wingBlend);
      } else {
        w.node.quaternion.copy(_wacc);
      }
      w.node.updateMatrix();   // a springbone has matrixAutoUpdate false
    }
  }
}
