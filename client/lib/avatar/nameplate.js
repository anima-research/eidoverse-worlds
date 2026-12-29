import { THREE, camera } from '../core.js';
import { bus, CONFIG } from '../base.js';
import { stroke as strokeIcon } from '../ui/icons.js';
import { plateSize, lookRamp, revealEase, ownClearance, reachAbove, plateBox, CLEAR_MIN, PLATE_W } from './plate-size.js';
import { namesMode, revealLevel } from './name-reveal.js';
import { lookedAt } from './looked-at.js';
import { sightBlocked } from '../colliders.js';
import { crownEstimate, plateGap, plateAnchor, plateOffset, plateViewLift, STAND_SLOTS, DEAD as PLATE_DEAD } from './plate-anchor.js';
import { plateLift } from '../../../shared/body-scale.js';
import { CUE_MS } from '../../../shared/presence-wire.js';
import { Fn, userData, positionView, cameraNear, cameraFar, min, viewZToPerspectiveDepth, viewZToReversedPerspectiveDepth,
  viewZToOrthographicDepth } from 'three/tsl';

const PLATE_DEPTH = Fn((builder) => {
  const z = min(positionView.z.add(userData('plateClear', 'float')), cameraNear.negate().mul(1.0001));
  if (!builder.camera?.isPerspectiveCamera) return viewZToOrthographicDepth(z, cameraNear, cameraFar);
  return builder.renderer?.reversedDepthBuffer ? viewZToReversedPerspectiveDepth(z, cameraNear, cameraFar)
    : viewZToPerspectiveDepth(z, cameraNear, cameraFar);
})();
function clearedSpriteMaterial(map) {
  const mat = new THREE.SpriteNodeMaterial({ map, transparent: true, depthTest: true, depthWrite: false });
  mat.depthNode = PLATE_DEPTH;
  return mat;
}

function textSprite(draw, w, h, scaleW, clear = false) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'));
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = clear ? clearedSpriteMaterial(tex) : new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const s = new THREE.Sprite(mat); s.userData.overlay = true;
  if (clear) s.userData.plateClear = CLEAR_MIN;
  s.scale.set(scaleW, scaleW * h / w, 1);
  s.renderOrder = 99;
  return s;
}
const disposeSprite = (s) => { s.material.map?.dispose(); s.material.dispose(); };
// a token read at paint time — canvas sprites cannot use var(); a 'style' event repaints them
const tokv = (n, fb) => (getComputedStyle(document.documentElement).getPropertyValue(n) || fb).trim();
const liveAvatars = new Set();
bus.on('style', () => { for (const a of liveAvatars) a.repaintLabel?.(); });

const LABEL_FONT = '600 40px system-ui, "Segoe UI", sans-serif', LABEL_REF = 'Hdlgjpqy';
const labelFont = (ctx) => { ctx.font = LABEL_FONT; try { ctx.letterSpacing = '1.5px'; } catch {} };
let _labelCtx = null;
const makeLabel = (name) => {
  const text = String(name ?? '').slice(0, 24);
  const m = (_labelCtx ??= document.createElement('canvas').getContext('2d'));
  labelFont(m);
  const ink = m.measureText(text), ref = m.measureText(LABEL_REF);
  const box = plateBox({ asc: ink.actualBoundingBoxAscent, desc: ink.actualBoundingBoxDescent, width: ink.width },
    { asc: ref.actualBoundingBoxAscent, desc: ref.actualBoundingBoxDescent });
  const s = textSprite((ctx) => {
  labelFont(ctx);
  ctx.textAlign = 'center';
  ctx.fillStyle = tokv('--pill-bg', 'rgba(6,16,22,0.62)');
  ctx.beginPath(); ctx.roundRect((box.w - box.pillW) / 2, box.top, box.pillW, box.pillH, box.pillH / 2); ctx.fill();
  ctx.fillStyle = tokv('--pill-name', '#8fe8c8');
  ctx.fillText(text, box.w / 2, box.baseline);
  }, box.w, box.h, PLATE_W, true);
  s.userData.aspect = box.h / box.w;
  s.userData.pillH = box.pillH / box.w;
  s.userData.pill = box.pillW / box.w;
  // whether the viewer can see it, for the hover card (plate-card.js): a GPU occlusion query, a frame or two old
  s.occlusionTest = true;
  s.onBeforeRender = noteOccluded;
  return s;
};
function noteOccluded(r) { this.userData.occluded = r.isOccluded(this); }

const BUBBLE_LIFT = 0.35, TYPING_LIFT = 0.17, TYPING_OVER_BUBBLE = 0.77;
const _pHips = new THREE.Vector3(), _pHead = new THREE.Vector3(), _pFoot = new THREE.Vector3(), _pScale = new THREE.Vector3();
const _ownM = new THREE.Matrix4();
const _pArgs = { hips: [0, 0, 0], head: [0, 0, 0], feetY: 0, rest: null, s: 1, gap: 0, lift: 0 }, _pOut = { p: [0, 0, 0], lie: 0 };
const FEET = ['leftFoot', 'rightFoot'];
const _pSmooth = { dead: PLATE_DEAD };
const _pRest = new THREE.Vector3(), _pTarget = { standing: false, standY: 0, liveY: 0 };
const plateBone = (h, n) => h?.getRawBoneNode?.(n) ?? h?.getNormalizedBoneNode?.(n) ?? null;
const _pRoot = new THREE.Vector3();
const _lvP = new THREE.Vector3(), _lvE = new THREE.Vector3(), _lvU = new THREE.Vector3(), _lvF = new THREE.Vector3(), _lvQ = new THREE.Quaternion();
const _lvArgs = { eye: [0, 0, 0], up: [0, 0, 0], fwd: [0, 0, 0], plate: [0, 0, 0], drop: 0, headR: 0, halfH: 0 };

function wrap(text, n) {
  const words = String(text).split(/\s+/);
  const lines = ['']; let cur = 0;
  for (const w of words) {
    if ((lines[cur] + ' ' + w).trim().length > n) { lines.push(w); cur++; }
    else lines[cur] = (lines[cur] + ' ' + w).trim();
  }
  return lines;
}
const BUBBLE_LINES = 8;
function makeBubble(text, state = null) {
  const display = state === 'streaming'
    ? `${text} ▍`
    : state === 'aborted'
      ? (text ? `${text}—` : '—')
      : text;
  const all = wrap(display, 38);
  const clipped = all.length > BUBBLE_LINES;
  const tailWindow = clipped && (state === 'streaming' || state === 'aborted');
  const lines = clipped
    ? (tailWindow ? ['▴ …', ...all.slice(-BUBBLE_LINES)] : [...all.slice(0, BUBBLE_LINES), '▾ more in chat'])
    : all;
  const dimIdx = clipped ? (tailWindow ? 0 : lines.length - 1) : -1;
  const h = 30 + lines.length * 34;
  return textSprite((ctx) => {
    ctx.font = '27px system-ui, "Segoe UI", sans-serif';
    const wMax = Math.max(...lines.map((l) => ctx.measureText(l).width));
    const w = Math.min(700, Math.ceil(wMax) + 44);
    ctx.fillStyle = tokv('--pill-bg', 'rgba(8,20,28,0.86)');
    ctx.strokeStyle = state === 'streaming'
      ? tokv('--pill-stream-edge', 'rgba(143,232,200,0.55)')
      : state === 'aborted'
        ? tokv('--pill-cancel-edge', 'rgba(139,163,156,0.45)')
        : tokv('--pill-edge', 'rgba(143,232,200,0.25)');
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.roundRect((704 - w) / 2, 2, w, h - 4, 16); ctx.fill(); ctx.stroke();
    ctx.textAlign = 'center';
    lines.forEach((l, i) => {
      ctx.fillStyle = i === dimIdx ? tokv('--pill-dim', '#8ba39c') : tokv('--pill-fg', '#e8f4ef');
      ctx.fillText(l, 352, 38 + i * 34);
    });
  }, 704, Math.max(64, h), 2.4);
}

function makeTypingSprite() {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 56;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(clearedSpriteMaterial(tex));
  s.userData.plateClear = CLEAR_MIN;
  s.scale.set(0.5, 0.5 * 56 / 128, 1);
  s.renderOrder = 99;
  s.userData.ctx = c.getContext('2d');
  return s;
}
const ICON_FOR = { ear: 'ear', think: 'think', tool: 'wrench', mic: 'mic' };

function drawTypingDots(sprite, t, state) {
  const ctx = sprite.userData.ctx;
  ctx.clearRect(0, 0, 128, 56);
  ctx.fillStyle = 'rgba(8,20,28,0.82)';
  ctx.strokeStyle = 'rgba(143,232,200,0.28)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.roundRect(28, 12, 72, 32, 16); ctx.fill(); ctx.stroke();
  if (ICON_FOR[state]) {
    const b = 0.75 + 0.25 * Math.sin(t * 3);
    ctx.save();
    ctx.translate(64, 28);
    ctx.globalAlpha = b;
    ctx.strokeStyle = 'rgba(180,240,216,1)';
    strokeIcon(ctx, ICON_FOR[state], 26);
    if (state === 'mic') {
      for (let i = 0; i < 2; i++) {
        const amp = 0.3 + 0.7 * Math.max(0, Math.sin(t * 5 - i * 0.7));
        ctx.globalAlpha = b * amp;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(2, 0, 15 + i * 5, -0.7, 0.7); ctx.stroke();
      }
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  } else {
    for (let i = 0; i < 3; i++) {
      const b = 0.32 + 0.68 * Math.max(0, Math.sin(t * 5 - i * 0.85));
      ctx.globalAlpha = b; ctx.fillStyle = tokv('--pill-dot', 'rgb(180,240,216)');
      ctx.beginPath(); ctx.arc(48 + i * 16, 28, 5, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 1;
    }
  }
  sprite.material.map.needsUpdate = true;
}
const SIGHT_MS = 80;
const _plateEye = new THREE.Vector3(), _plateAt = new THREE.Vector3();

/** One body's nameplate, bubble and typing pill. `a` is the Avatar that owns them (a piece never imports its owner). */
export class Nameplate {
  constructor(a) {
    this.a = a;
    this.bubble = null;
    this.bubbleUntil = 0;
    this._bubbleUtt = null;
    this._bubbleState = null;
    this._bubbleText = '';
    this.typing = null;
    this._typingUntil = 0;
    this._typingDrawAt = 0;
    this.label = makeLabel(this.a.id);
    this.label.position.y = 1.95;
    this.a.root.add(this.label);
    this._plateRest = this._measurePlateRest();
    this._plateOff = null;
    this._looked = 0;
    this._sight = false; this._sightAt = performance.now() - Math.random() * SIGHT_MS; this._shown = 0;   // plates made together don't ask together
    liveAvatars.add(this);
  }

  /** Per frame, last (avatar.js update says why). */
  update(dt, now) {
    const d = this.a.root.position.distanceTo(camera.getWorldPosition(_plateEye));   // WORLD: in XR camera.position is rig-local
    this._placePlate(dt);
    const mode = namesMode(), rk = revealLevel(), at = this.label.position;
    const looked = mode === 'looking' && this.a.id !== CONFIG.name && lookedAt(this, this.a.root.position, _plateAt.copy(at).applyMatrix4(this.a.root.matrixWorld), d, this.a.userScale ?? 1, now);
    this._looked = lookRamp(this._looked, looked, dt);
    const { lw, vis } = plateSize(d, Math.max(rk, revealEase(this._looked)), mode === 'range' ? 1 : 0);   // Always is a reveal (name-reveal.js)
    // near enough for their card, whether or not the name shows (plate-card.js)
    const cardVis = this.label.userData.cardVis = Math.max(vis, plateSize(d, rk).vis);
    if (this._ownClear == null) this._ownClear = this._measureOwnClear();
    const ownHidden = this.a.ownPlateHidden;
    this.label.scale.set(lw, lw * (this.label.userData.aspect ?? 64 / 512), 1);
    this._liftPlateForView(camera);
    this.label.userData.plateClear = this._ownClear;
    const typingNow = now < this._typingUntil && (this._typingState === 'mic' || !this.bubble);
    this._shown = Math.min(1, Math.max(0, this._shown + (cardVis > 0.02 && this._inSight(now) ? dt : -dt) / 0.1));   // past a fence it fades, it doesn't blink
    const name = this.label.material.opacity = vis * this._shown;
    this.label.visible = cardVis * this._shown > 0.02 && !ownHidden;

    if (this.bubble) {
      if (now > this.bubbleUntil) {
        this.a.root.remove(this.bubble); disposeSprite(this.bubble); this.bubble = null;
        this._bubbleUtt = null; this._bubbleState = null; this._bubbleText = '';
      } else {
        this.bubble.position.copy(this.label.position).y += BUBBLE_LIFT;
        this.bubble.material.opacity = THREE.MathUtils.clamp(1 - (d - 26) / 12, 0, 1);
        // LOCAL-INFERENCE-STACK §3.4: agent renderer frames draw no speech bubbles.
        this.bubble.visible = !ownHidden && !CONFIG.renderer;
      }
    }

    const micLive = this._typingState === 'mic';
    if (typingNow && !this.typing) { this.typing = makeTypingSprite(); this.a.root.add(this.typing); }
    if (this.typing) this.typing.position.copy(this.label.position).y += (micLive && this.bubble) ? TYPING_OVER_BUBBLE : TYPING_LIFT;
    if (this.typing) this.typing.userData.plateClear = this._ownClear + Math.abs(this.typing.position.y - this.label.position.y);
    if (this.typing) {
      this.typing.visible = typingNow && !ownHidden;
      if (typingNow) {
        if (now - this._typingDrawAt > 110) {
          this._typingDrawAt = now;
          drawTypingDots(this.typing, now / 1000, this._typingState);
          if (globalThis.__pillDebug) globalThis.__pillLast = { id: this.a.id, state: this._typingState, t: now };
        }
        this.typing.material.opacity = Math.min(name, THREE.MathUtils.clamp(1 - (d - 26) / 12, 0, 1));
      }
    }
  }

  /** The avatar's dispose(): off the Style repaint list, every sprite freed. */
  dispose() {
    liveAvatars.delete(this);
    if (this.bubble) disposeSprite(this.bubble);
    if (this.typing) disposeSprite(this.typing);
    disposeSprite(this.label);
  }

  /** Rename the body: the nameplate is redrawn, nothing else is touched. */
  setName(name) {
    this.a.id = name;
    this._labelName = name;
    this.repaintLabel();
  }
  /** A plate that says this instead of the name, whatever is set later. */
  setLabel(text) { this._fixedLabel = text; this.repaintLabel(); }
  _measurePlateRest() {
    try {
      const sc = this.a.vrm?.scene, h = this.a.vrm?.humanoid;
      if (!sc) return null;
      this.a.root.updateMatrixWorld(true);
      const inv = new THREE.Matrix4().copy(sc.matrixWorld).invert(), m = new THREE.Matrix4(), v = new THREE.Vector3();
      const yOf = (n) => { const b = h?.getRawBoneNode?.(n) ?? h?.getNormalizedBoneNode?.(n);
        return b ? b.getWorldPosition(v).applyMatrix4(inv).y : null; };
      const hips = yOf('hips'), head = yOf('head'), le = yOf('leftEye'), re = yOf('rightEye');
      const eye = le != null && re != null ? (le + re) / 2 : (le ?? re);
      const lf = yOf('leftFoot'), rf = yOf('rightFoot');
      const feet = lf != null || rf != null ? Math.min(lf ?? Infinity, rf ?? Infinity) : 0;
      let top = -Infinity;
      sc.traverse((o) => {
        const pos = o.isMesh && o.visible !== false ? o.geometry?.attributes?.position : null;
        if (!pos) return;
        m.multiplyMatrices(inv, o.matrixWorld);
        const step = Math.max(1, Math.ceil(pos.count / 4000));
        for (let i = 0; i < pos.count; i += step) {
          o.getVertexPosition(i, v);   // skinned + morphed, in the mesh's own space
          v.applyMatrix4(m);
          if (v.y > top) top = v.y;
        }
      });
      const boundsTop = Number.isFinite(top) ? top : null;
      const c = crownEstimate({ hips, head, eye, boundsTop });
      const crown = c?.crown ?? boundsTop;
      return { ...(c ?? {}), boundsTop, eye, feet, restHeadAboveFeet: head != null ? head - feet : null,
        height: crown != null ? crown - feet : null };
    } catch { return null; }
  }

  _placePlate(dt) {
    const r = this._plateRest, sc = this.a.vrm?.scene, h = this.a.vrm?.humanoid;
    const tagPlate = this.a.tagNode?.('nameplate') ?? null;
    if (!sc || (!tagPlate && (!r || (r.hipsToCrown == null && r.boundsTop == null)))) { this.label.position.set(0, 1.95, 0); this._plateDrop = null; return; }
    this.a.root.updateWorldMatrix(true, false);
    const s = sc.getWorldScale(_pScale).y || 1;
    const gap = plateGap((r?.height ?? 1.7) * s);
    const lift = plateLift(this.a.plateY, s);
    this._plateDrop = tagPlate ? lift : (gap + lift);
    this._plateHeadR = r?.headSpan != null ? r.headSpan * s / 2 : 0.1;
    const rootY = this.a.root.getWorldPosition(_pRoot).y;
    const hipsN = r?.hipsToCrown != null ? plateBone(h, 'hips') : null, headN = hipsN ? plateBone(h, 'head') : null;
    let x, y, z;
    if (tagPlate) {
      tagPlate.getWorldPosition(_pHips);
      x = _pHips.x; y = _pHips.y + lift; z = _pHips.z;
      this._plateLie = 0;
    } else if (hipsN && headN) {
      const a = _pArgs;
      hipsN.getWorldPosition(_pHips).toArray(a.hips); headN.getWorldPosition(_pHead).toArray(a.head);
      let feetY = Infinity;
      for (let i = 0; i < 2; i++) { const f = plateBone(h, FEET[i]); if (f) feetY = Math.min(feetY, f.getWorldPosition(_pFoot).y); }
      a.feetY = Number.isFinite(feetY) ? feetY : rootY; a.rest = r; a.s = s; a.gap = gap; a.lift = lift;
      const { p, lie } = plateAnchor(a, _pOut);
      x = p[0]; y = p[1]; z = p[2];
      this._plateLie = lie;
    } else {
      _pHips.set(0, r.boundsTop, 0); sc.localToWorld(_pHips);
      x = _pHips.x; y = _pHips.y + gap + lift; z = _pHips.z;
      this._plateLie = 0;
    }
    const standing = hipsN && headN && r.crown != null && this._plateStanding();
    let standY = 0;
    if (standing) {
      x = _pArgs.hips[0]; z = _pArgs.hips[2]; this._plateLie = 0;
      _pRest.set(0, r.crown, 0); sc.localToWorld(_pRest);
      standY = _pRest.y + gap + lift - rootY;
    }
    _pTarget.standing = !!standing; _pTarget.standY = standY; _pTarget.liveY = y - rootY;
    this._plateOff = plateOffset(this._plateOff, _pTarget, dt, _pSmooth);
    this.label.position.copy(this.a.root.worldToLocal(_pHips.set(x, rootY + this._plateOff, z)));
  }

  _plateStanding() { return STAND_SLOTS.has(this.a.postureSlot) && !this.a.onceAnim && !this.a._override && !this.a._limp; }

  _liftPlateForView(camera) {
    if (this._plateDrop == null) return;
    const lab = this.label, a = _lvArgs;
    this.a.root.updateWorldMatrix(true, false);
    this.a.root.localToWorld(_lvP.copy(lab.position));
    camera.getWorldPosition(_lvE); camera.getWorldQuaternion(_lvQ);
    _lvU.set(0, 1, 0).applyQuaternion(_lvQ); _lvF.set(0, 0, -1).applyQuaternion(_lvQ);
    _lvE.toArray(a.eye); _lvU.toArray(a.up); _lvF.toArray(a.fwd); _lvP.toArray(a.plate);
    a.drop = this._plateDrop; a.headR = this._plateHeadR ?? 0.1;
    a.halfH = lab.scale.x * this.a.root.getWorldScale(_pScale).y * (lab.userData.pillH ?? 52 / 512) / 2;
    const d = plateViewLift(a);
    if (d > 0) lab.position.copy(this.a.root.worldToLocal(_lvP.addScaledVector(_lvU, d)));
  }

  /** May my name be seen from here? One answer for all of it, by a line from the eye to its middle, a few times a second: it is
   *  drawn nearer than it is (plateClear), so a wall close before it wouldn't cut it by itself. */
  _inSight(now) {
    if (now - this._sightAt < SIGHT_MS) return this._sight;
    this._sightAt = now - (now - this._sightAt) % SIGHT_MS;   // it keeps its turn, also after a slow frame
    return (this._sight = !sightBlocked(camera.getWorldPosition(_plateEye), _plateAt.copy(this.label.position).applyMatrix4(this.a.root.matrixWorld)));
  }

  _measureOwnClear() {
    try {
      const sceneRoot = this.a.vrm?.scene;
      if (!sceneRoot) return ownClearance(0);
      this.a.root.updateMatrixWorld(true);
      const pts = this._ownPts ??= this._sampleOwnBody(sceneRoot);
      const out = this._ownXyz ??= new Float32Array(pts.length);
      const e = _ownM.copy(this.a.root.matrixWorld).invert().multiply(sceneRoot.matrixWorld).elements;
      const ax = this.label.position.x, az = this.label.position.z;
      for (let i = 0; i < pts.length; i += 3) {
        const x = pts[i], y = pts[i + 1], z = pts[i + 2];
        out[i] = e[0] * x + e[4] * y + e[8] * z + e[12] - ax;
        out[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
        out[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14] - az;
      }
      return ownClearance(reachAbove(out, this.label.position.y));
    } catch { return ownClearance(0); }
  }
  _sampleOwnBody(sceneRoot) {
    const inv = new THREE.Matrix4().copy(sceneRoot.matrixWorld).invert(), m = new THREE.Matrix4(), v = new THREE.Vector3();
    const meshes = [];
    let n = 0;
    sceneRoot.traverse((o) => {
      const pos = o.isMesh && o.visible !== false ? o.geometry?.attributes?.position : null;
      if (!pos) return;
      const step = Math.max(1, Math.ceil(pos.count / 4000));
      meshes.push([o, pos.count, step]); n += Math.ceil(pos.count / step);
    });
    const pts = new Float32Array(n * 3);
    let k = 0;
    for (const [o, count, step] of meshes) {
      m.multiplyMatrices(inv, o.matrixWorld);
      for (let i = 0; i < count; i += step) {
        o.getVertexPosition(i, v);   // skinned + morphed, in the mesh's own space
        v.applyMatrix4(m);
        pts[k++] = v.x; pts[k++] = v.y; pts[k++] = v.z;
      }
    }
    return pts;
  }

  repaintLabel() {
    const name = this._fixedLabel ?? this._labelName ?? this.a.id ?? '';
    const at = this.label.position.clone();
    this.a.root.remove(this.label);
    disposeSprite(this.label);
    this.label = makeLabel(this._seatApprox ? `${name} ≈` : name);
    this.label.position.copy(at);
    this.a.root.add(this.label);
  }

  /** A seated body whose profile gate is closed (occupants.js) wears a small ≈ on its nameplate. */
  setSeatApprox(on) {
    if (this._seatApprox === !!on) return;
    this._seatApprox = !!on;
    this.setName(this.a.id);
  }

  setTyping(state) {
    if (state === null) { this._typingUntil = 0; this._typingState = null; return; }
    this._typingUntil = performance.now() + CUE_MS;
    this._typingState = state || null;
  }

  say(text, opts = null) {
    // LOCAL-INFERENCE-STACK §3.4: agent renderer frames draw no speech bubbles (agents read speech via their own speech gate).
    if (CONFIG.renderer) return;
    const state = opts?.state ?? null;
    const utt = typeof opts?.utt === 'number' && Number.isSafeInteger(opts.utt) ? opts.utt : null;
    const now = performance.now();
    const raw = String(text ?? '');
    const shown = raw || (state === 'aborted' && this.bubble && this._bubbleState === 'streaming' && (utt == null || utt === this._bubbleUtt) ? (this._bubbleText ?? '') : '');
    if (!shown) return;
    if (this._typingState !== 'mic') this._typingUntil = 0;
    if (this.bubble) { this.a.root.remove(this.bubble); disposeSprite(this.bubble); }
    this.bubble = makeBubble(shown, state);
    this.bubble.position.copy(this.label.position).y += BUBBLE_LIFT;
    this.a.root.add(this.bubble);
    this._bubbleText = shown;
    this._bubbleState = state;
    this._bubbleUtt = state === null ? null : utt;
    if (state === 'streaming') {
      this.bubbleUntil = now + 18000;
      this.a.speakUntil = now + 900;
    } else if (state === 'aborted') {
      this.bubbleUntil = now + 5000;
      this.a.speakUntil = 0;
    } else {
      const ms = THREE.MathUtils.clamp(2500 + shown.length * 45, 5000, 22000);
      this.bubbleUntil = now + ms;
      this.a.speakUntil = now + Math.min(ms, 1000 + shown.length * 38);
    }
  }
}
