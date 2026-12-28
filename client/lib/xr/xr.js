import { floorUnderLyingBody } from '../get-up.js';
import { confirmCenter, closeCenter } from '../edit/confirm-center.js';
import { outOfMyView } from '../edit/my-view.js';
import { installRenderListTolerance, THREE, renderer, camera, scene, XR_BOOT, PREF_HEADSET_SEEN, xrPixelRatio, DESKTOP_FOV } from '../core.js';
import { decideEntryFailure } from './xr-entry-policy.js';
import { withXREyes } from './xr-pass.js';
import { installDualWarm } from './xr-warm.js';
import { makeEntryEffects, handleEntryFailure } from './xr-entry-effects.js';
import { makeSessionAsk } from './xr-entry-wait.js';
import { installEntryClock } from './xr-frame-clock.js';
import { chooseXRLayer, layerOverride, standaloneUA } from './xr-layer-choice.js';
import { armPoseWatch } from './xr-pose-watch.js';
import { CONFIG, report, bus, tee } from '../base.js';
import { frameDebug } from '../render/frame-loop.js';
import { resetFingers, xrBodyDebug } from './xr-body.js';
import { stroke, fillPath } from '../ui/icons.js';
import { xrPanelsEnter, xrPanelsExit, xrPanelsPick, xrPanelsAt, xrPanelsPress, xrPanelsDrag, xrPanelsReleasePress, showXRPanel, xrPanelHas, xrPanelOpen, xrPanelsGrab, xrPanelRelease, xrPanelsShown, xrPanelsHideToggle, xrPanelsHidden } from './xr-panels.js';
import { TEXT_SEL, domQuadsScroll, domQuadResizeBegin, domQuadResizeMove, domQuadResizeEnd, domQuadsRevealOnly, domQuadMesh } from './dom-quad.js';
import { myState, camYaw, setCamYaw, setXrProbe } from '../player/controller.js';
import { xrIntent, setXrSession } from '../player/input.js';
import { ringActionEntries } from '../ui/action-bar.js';
import { entities, componentMapOf, socketsOn, objectOfId } from '../world.js';
import { xrHand as grabHand, bindPresenting as bindGrabPresenting } from '../hand-actions.js';
import { flashHint, toast } from '../ui/ui.js';
import { vrMicPreflight } from './vr-mic.js';
import { makePointerLine, makeSurfaceDot, placeSurfaceDot, hideSurfaceDot, setSurfaceDotKind } from './pointer.js';
import { markXrAbsent, registerXrGlyph, micGlyph, earGlyph, xrGlyph, micLive, earOn, flipEar } from '../audio/mic-toggle.js';
import { setPttHeld } from '../audio/mic-state.js';
import { pttMode } from '../audio/voice-consent.js';
import './xr-mic-icon.js';
import { repaintSlots, followMicIndicator } from './xr-ring-paint.js';
import { svgImage } from './svg-image.js';
import { markActive } from '../ui/presence.js';
import { platePick, aimPlate, platePress } from '../avatar/plate-card.js';
import { makeDwell } from '../ui/dwell.js';
import { showXRTip, hideXRTip, dropXRTip, tipTextFor } from './xr-tip.js';
import { pointerVisible, dotVisible, looksAtWorld, interactable, smoothPose, stickStep, angleTo, rayMatrixTo } from './xr-pointer.js';
import { dockPins } from '../ui/dock.js';
import { xrScales, toRigLocal } from '../../../shared/body-scale.js';
import { perf } from '../render/perf.js';
import { textureAnisotropy } from '../render/anisotropy.js';
import { renderCensusTake, renderCensusTick, renderCensusPeek, renderCensusReset, setXRCurtain, drawStats } from '../render/render.js';
import { warm, P_AMBIENT } from '../render/warm-queue.js';
import { xrPrefs, xrResScale } from './xr-prefs.js';
import { CURL_PROBE, curlProbeTake, sampleFingerCurl, bindCurlSource } from './xr-finger-curl.js';
import { scaleState, puppetScale, avatarEyeY, loadSavedScale, sampleDeviceScale, bindScaleHost } from './xr-scale.js';

let getSelf = () => null;
export const bindXRSelf = (fn) => { getSelf = fn; };
const FP_LAYER = 9, TP_LAYER = 10;
let fpVrm = null;
// head chop (Basis ScaleHeadToZero): the raw head bone scales to ~0 while presenting; three-vrm only copies rotations raw←normalized
const HEAD_CHOP = 0.0001;
let choppedHead = null;
function selfFirstPerson(on) {
  const av = getSelf();
  if (!av?.vrm) return;
  av.hideLabel = !!on;
  const raw = av.vrm.humanoid?.getRawBoneNode?.('head');
  if (on && raw && (fpVrm !== av.vrm || choppedHead?.bone !== raw)) {
    if (choppedHead) choppedHead.bone.scale.copy(choppedHead.scale);
    choppedHead = { bone: raw, scale: raw.scale.clone() };
    raw.scale.setScalar(HEAD_CHOP);
    fpVrm = av.vrm;
    tee(`[xr] head chop on (${raw.name}, Basis ScaleHeadToZero)`);
  }
  if (!on && choppedHead) { choppedHead.bone.scale.copy(choppedHead.scale); choppedHead = null; fpVrm = null; tee('[xr] head chop off'); }
}
/** Run fn with the head chop lifted, for a mirror's reflection pass. Restores after. */
export function withHeadShown(fn) {
  if (!choppedHead) return fn();
  const b = choppedHead.bone, kept = b.scale.clone();
  b.scale.copy(choppedHead.scale);
  // the skeleton too: three works out a skeleton's matrices once an animation frame, so a pass that is not the frame's first would
  // draw the head as the first one had it, and the eyes after a mirror would find it back in front of them
  const pose = () => { const top = fpVrm.scene; top.updateMatrixWorld(true); top.traverse((o) => { if (o.isSkinnedMesh) o.skeleton.update(); }); };
  pose();
  try { return fn(); } finally { b.scale.copy(kept); pose(); }
}
let selfDrawn = 0, selfDrawnLast = 0, drawHookVrm = null;
function hookSelfDraws() {
  const av = getSelf(); const vrm = av?.vrm; if (!vrm || drawHookVrm === vrm) return;
  vrm.scene.traverse((o) => { if (o.isMesh) { const prev = o.onAfterRender; o.onAfterRender = function (...a) { selfDrawn++; prev?.apply(this, a); }; } });
  drawHookVrm = vrm;
}

const lastGood = new THREE.Vector3();
const rig = new THREE.Group();
export const xrRig = () => rig;
export const xrHands = () => hands;
bindCurlSource(sourceFor);
rig.name = 'xr-rig'; rig.userData.overlay = true;   // rays, panels, the mic: nothing in it is in the world (your hands are your avatar's)
let presenting = false;
const VRPROBE = CONFIG.params.has('vrprobe');
let vrprobeTimer = null, vrprobeLast = null, vrprobeT0 = 0;
function vrprobeLine() {
  try {
    const sys = frameDebug().filter((x) => x.enabled).map((x) => [x.name, x.ms / (x.every || 1)]);
    const cpu = sys.reduce((a, [, m]) => a + m, 0);
    const top = sys.sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, m]) => `${n}:${m.toFixed(2)}`).join(' ');
    const r = drawStats().render ?? {}; const mem = renderer.info.memory ?? {};
    const heap = performance.memory ? (performance.memory.usedJSHeapSize / 1048576).toFixed(0) : 'n/a';
    const cam = renderer.xr.getCamera(); const eyes = (cam.cameras ?? []).map((c) => `x${c.viewport?.x ?? '?'}:${c.viewport?.z ?? '?'}x${c.viewport?.w ?? '?'}`).join('|');
    tee(`[vrprobe] t+${((performance.now() - vrprobeT0) / 1000).toFixed(0)}s fps ${perf.fps} worst ${(perf.worst ?? 0).toFixed(1)}ms doubled ${perf.doubled} spikes ${perf.spikes} ` +
        `cpu ${cpu.toFixed(2)}ms of ${(1000 / Math.max(1, perf.fps)).toFixed(1)} | ${top} | draws ${r.drawCalls ?? '?'} passes ${r.passes ?? '?'} tris ${r.triangles ?? '?'} ` +
        `| geo ${mem.geometries ?? '?'} tex ${mem.textures ?? '?'} heap ${heap}MB eyes ${eyes}`);
    const now = { geo: mem.geometries ?? 0, tex: mem.textures ?? 0 };
    if (vrprobeLast && (Math.abs(now.geo - vrprobeLast.geo) >= 5 || Math.abs(now.tex - vrprobeLast.tex) >= 3))
      tee(`[vrprobe] assets geo ${vrprobeLast.geo}→${now.geo} tex ${vrprobeLast.tex}→${now.tex}`);
    vrprobeLast = now;
  } catch (e) { tee(`[vrprobe] failed: ${e?.message ?? e}`); }
}
if (VRPROBE) {
  let f0 = -1, still = 0, hb = 0, stalled = false;
  setInterval(() => {
    const f = perf.frameNo ?? -1;
    if (f === f0) { still++; if (still === 3 && !stalled) { stalled = true;
      tee(`[vrprobe] desktop loop STALLED at frame ${f}: vis=${document.visibilityState} focus=${document.hasFocus()} presenting=${renderer.xr.isPresenting} ` +
          `xrSession=${!!renderer.xr.getSession?.()} rafNative=${/native code/.test(String(window.requestAnimationFrame))} heap=${performance.memory ? (performance.memory.usedJSHeapSize / 1048576).toFixed(0) + 'MB' : 'n/a'}`); } }
    else { if (stalled) tee(`[vrprobe] desktop loop RESUMED at frame ${f} after ${still} s`); still = 0; stalled = false; }
    f0 = f;
    if (++hb % 10 === 0 && !presenting) tee(`[vrprobe] desktop hb frame ${f} fps ${perf.fps} worst ${(perf.worst ?? 0).toFixed(0)}ms spikes ${perf.spikes}`);
  }, 1000);
}
function vrprobe(on) {
  if (!VRPROBE) return;
  clearInterval(vrprobeTimer); vrprobeTimer = null;
  if (on) { vrprobeT0 = performance.now(); vrprobeLast = null; vrprobeTimer = setInterval(vrprobeLine, 5000); tee('[vrprobe] armed (5 s)'); }
  else { vrprobeLine(); tee('[vrprobe] disarmed (session ended)'); }
}
let nativeRAF = null, nativeCAF = null;
let sessionEnded = false;
let frameClock = null;
let exitVeil = null;
let exitNote = null;   // why the session was left: the veil's line, then a toast once the veil is gone
let floorSpace = null;

bindScaleHost({ presenting: () => presenting, self: () => getSelf() });
let session = null;
export const isPresenting = () => presenting;

const DEADZONE = 0.18;
const SNAP_DEG = 30;
const SMOOTH_TURN_RAD_S = 2.2;
const snapState = { cooling: false };
const dead = (v, dz = DEADZONE) => {
  if (!Number.isFinite(v)) return 0;   // a NaN axis (a controller waking) must read as centred, not poison the walk
  const m = Math.abs(v);
  return m < dz ? 0 : Math.sign(v) * ((m - dz) / (1 - dz));
};
const pickAxis = (a, b) => (typeof a === 'number' && a !== 0 ? a : (b ?? 0));

const hands = { left: null, right: null };
// three's controller slots 0/1 are enumeration order, not left/right: each files itself on 'connected'; until then a guess
const slots = [null, null];
function fileHand(slotIdx, handedness) {
  const h = slots[slotIdx]; if (!h) return;
  if (handedness !== 'left' && handedness !== 'right') return;
  for (const k of ['left', 'right']) if (hands[k] === h && k !== handedness) hands[k] = null;
  hands[handedness] = h;
  tee(`[xr] slot ${slotIdx} is the ${handedness} hand`);
}
const _v = new THREE.Vector3(); const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion(); const _m = new THREE.Matrix4();

function makeHand(i) {
  const grip = renderer.xr.getControllerGrip(i);
  const ray = renderer.xr.getController(i);
  grip.addEventListener('connected', (e) => { tee(`[xr] slot ${i} grip connected handedness=${e.data?.handedness} profiles=${JSON.stringify(e.data?.profiles ?? [])}`); fileHand(i, e.data?.handedness); });
  ray.addEventListener('connected', (e) => fileHand(i, e.data?.handedness));
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(0.05, 0.035, 0.09),
    new THREE.MeshStandardMaterial({ color: 0xe8c9a0, roughness: 0.8 }));
  grip.add(box);
  const laser = makePointerLine();
  laser.visible = false;
  const aim = new THREE.Object3D(); aim.name = 'xr-aim';
  const dot = makeSurfaceDot();
  rig.add(grip); rig.add(ray); rig.add(aim); rig.add(dot);
  return { grip, ray, aim, smooth: { init: false }, laser, dot, box };
}
const _dotP = new THREE.Vector3(), _dotN = new THREE.Vector3(), _dotO = new THREE.Vector3(), _dotD = new THREE.Vector3(), _eyeP = new THREE.Vector3();
const RESIZE_KIND = { 'resize-e': 'resize-ew', 'resize-w': 'resize-ew', 'resize-s': 'resize-ns', 'resize-nw': 'resize-nwse', 'resize-se': 'resize-nwse', 'resize-ne': 'resize-nesw', 'resize-sw': 'resize-nesw' };
/** What a press would do on this target — the dot's icon (pointer.js DOT_KINDS). */
export function targetKind({ panel = null, plateDist = null, hit = null } = {}) {
  if (panel) {
    if (panel.control) return typeof panel.control !== 'string' && panel.control.matches?.(TEXT_SEL) ? 'type' : 'click';
    if (RESIZE_KIND[panel.zone]) return RESIZE_KIND[panel.zone];
    return panel.zone === 'move' || !panel.scroll ? 'move' : 'scroll';
  }
  if (plateDist != null) return 'dot';
  return hit?.interactable ? 'click' : 'dot';
}
function placeDot(hand, ray, eye, { panel = null, plateDist = null, hit = null } = {}) {
  const dot = hand.dot;
  if (!panel && plateDist == null && !hit) { hideSurfaceDot(dot); return; }
  setSurfaceDotKind(dot, targetKind({ panel, plateDist, hit }));
  if (dot.parent !== scene) scene.add(dot);
  _eyeP.setFromMatrixPosition(eye.matrixWorld);
  if (panel) placeSurfaceDot(dot, panel.point, panel.normal, _eyeP);
  else if (plateDist != null) {
    _dotO.setFromMatrixPosition(ray.matrixWorld); _dotD.set(0, 0, -1).transformDirection(ray.matrixWorld);
    _dotP.copy(_dotO).addScaledVector(_dotD, plateDist);
    placeSurfaceDot(dot, _dotP, _dotN.subVectors(_eyeP, _dotP), _eyeP);
  } else placeSurfaceDot(dot, hit.point, hit.normal ?? _dotN.set(0, 0, 0), _eyeP);
}
const _lp = new THREE.Vector3(), _ls = new THREE.Vector3();
function placeLaser(laser, m, len) {
  if (laser.parent !== scene) scene.add(laser);
  m.decompose(_lp, laser.quaternion, _ls); laser.position.copy(_lp);
  laser.scale.set(1, 1, len);
}
function steerAim(hand, dtSec) {
  smoothPose(hand.aim, hand.ray, dtSec, hand.smooth);
  hand.aim.updateMatrixWorld(true);
  return hand.aim;
}

/** A no-op on pads without actuators. Touch = light tick, take = firmer. */
export function haptic(hand, val = 0.4, ms = 24) {
  try {
    if (!session) return;
    for (const src of session.inputSources)
      if (src.handedness === hand) src.gamepad?.hapticActuators?.[0]?.pulse(val, ms);
  } catch { }
}

function sourceFor(hand) {
  if (!session) return null;
  for (const src of session.inputSources) if (src.handedness === hand) return src;
  return null;
}

const _rc = new THREE.Raycaster();
function rayHitEntity(handRay, far = 24) {
  _m.identity().extractRotation(handRay.matrixWorld);
  _rc.ray.origin.setFromMatrixPosition(handRay.matrixWorld);
  _rc.ray.direction.set(0, 0, -1).applyMatrix4(_m);
  _rc.far = far;
  const roots = [...entities.values()].filter(Boolean);
  const hit = _rc.intersectObjects(roots, true).find((h) => !outOfMyView(h.object));
  let n = hit?.object;
  while (n && !n.userData.entityId) n = n.parent;
  const normal = hit?.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : null;
  const id = n ? objectOfId(n.userData.entityId) : null;   // a part's object (shared/protocol/objects.js)
  return n ? { id, dist: hit.distance, point: hit.point, normal, interactable: interactable(componentMapOf(id), socketsOn(id).length) } : null;
}


const sticky = { left: null, right: null };
const pickState = { left: { bent: false, kind: null }, right: { bent: false, kind: null } };
const dwells = { left: makeDwell(), right: makeDwell() };
const entSeen = { left: null, right: null };
const bentRay = { left: { matrixWorld: new THREE.Matrix4() }, right: { matrixWorld: new THREE.Matrix4() } };
const _sp = new THREE.Vector3(), _so = new THREE.Vector3(), _sd = new THREE.Vector3();
const stickAlive = (h) => !!h.obj?.parent && h.obj.visible && (h.obj.userData?.cardVis ?? h.obj.material?.opacity ?? 1) >= 0.1 && !h.obj.userData?.occluded
  && (typeof h.key === 'string' || h.key?.isConnected !== false);
function rayTargets(ray, eye) {
  const panel = xrPanelsAt(ray);
  const seen = panel == null ? platePick(ray, eye) : null;
  return { panel, plate: seen && !rayHitEntity(ray, seen.dist) ? seen : null };
}
function stickTo(side, aim, eye, hold) {
  const raw = rayTargets(aim, eye);
  const o = _so.setFromMatrixPosition(aim.matrixWorld), dir = _sd.set(0, 0, -1).transformDirection(aim.matrixWorld);
  let now = null;
  if (raw.panel?.control) now = { kind: 'panel', key: raw.panel.control, obj: raw.panel.mesh, point: raw.panel.point };
  else if (raw.plate?.obj) now = { kind: 'plate', key: `plate:${raw.plate.id}`, obj: raw.plate.obj, point: o.clone().addScaledVector(dir, raw.plate.dist) };
  const keep = (t) => t && { kind: t.kind, key: t.key, obj: t.obj, local: t.obj.worldToLocal(t.point.clone()) };
  const ps = pickState[side];
  if (!hold) { sticky[side] = keep(now); ps.bent = false; ps.kind = now?.kind ?? null; return { ray: aim, ...raw }; }
  const held = sticky[side];
  const angle = held && stickAlive(held) ? angleTo(o, dir, held.obj.localToWorld(_sp.copy(held.local))) : NaN;
  const step = stickStep(held, now, angle);
  sticky[side] = step.held === now ? keep(now) : step.held;
  ps.bent = step.bend; ps.kind = sticky[side]?.kind ?? null;
  if (!step.bend) return { ray: aim, ...raw };
  const ray = bentRay[side]; rayMatrixTo(ray.matrixWorld, o, _sp);
  return { ray, ...rayTargets(ray, eye) };
}

let held = null;
let resizing = null;
function tryGrab(hand, ray) {
  const h = hands[hand];
  const at = xrPanelsAt(ray);
  if (at?.control) { tee(`[xr] grip on a control of the ${at.id} panel: not grabbed (grab it by its background or title)`); return; }
  if (at?.zone?.startsWith('resize-')) {
    const drag = domQuadResizeBegin(at);
    if (drag) { resizing = { hand, drag }; haptic(hand, 0.4, 30); }
    return;
  }
  const q = xrPanelsGrab(ray);
  if (!q) return;
  held = { quad: q, hand }; haptic(hand, 0.4, 30); h.grip.attach(q.mesh); flashHint(`holding the ${q.id} panel — trigger + stick to push or pull it, release grip to place it`);
}
const PUSH_RATE = 1.6;
const PUSH_MIN_M = 0.25, PUSH_MAX_M = 3.0;
const _pp = new THREE.Vector3(), _po = new THREE.Vector3(), _pd = new THREE.Vector3();
function pushPull(hand, aim, stickY, dt) {
  const d = dead(stickY); if (!d || !held) return;
  const mesh = held.quad.mesh;
  _po.setFromMatrixPosition(aim.matrixWorld); _pd.set(0, 0, -1).transformDirection(aim.matrixWorld);
  mesh.getWorldPosition(_pp);
  const along = _pp.sub(_po).dot(_pd);
  const want = THREE.MathUtils.clamp(along * Math.exp(PUSH_RATE * d * dt), PUSH_MIN_M, PUSH_MAX_M);
  if (Math.abs(want - along) < 1e-5) return;
  mesh.getWorldPosition(_pp).addScaledVector(_pd, want - along);
  mesh.parent.updateMatrixWorld(true); mesh.position.copy(mesh.parent.worldToLocal(_pp));
}
function endResize() {
  if (!resizing) return;
  const r = domQuadResizeEnd(resizing.drag, rig);
  if (r) tee(`[xr] panel ${resizing.drag.q.id} resized to ${Math.round(r.w)}×${Math.round(r.h)} px`);
  resizing = null;
}
function releaseGrab() {
  if (!held) return;
  const p = xrPanelRelease(held.quad, rig);
  tee(`[xr] panel ${held.quad.id} placed at rig ${p.pos.join(',')} yaw ${p.yaw} pitch ${p.pitch}`);
  held = null;
}

let ringLevel = 'root';
const SPACER = { spacer: true, has: false, label: '', on: () => false, act: () => {} };
const BACK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="52" height="52" viewBox="0 0 26 26" fill="none" stroke="#f2f7f5" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-7 7 7 7"/></svg>';
export function radialEntries() {
  if (ringLevel === 'actions') {
    const e = ringActionEntries();
    const back = { svg: BACK_SVG, label: 'back', on: () => false, sub: 'root', act: () => {} };
    const half = Math.ceil(e.length / 2);
    const out = [...e.slice(0, half), back, ...e.slice(half)];
    if (out.length % 2) out.push(SPACER);
    return out;
  }
  const panels = { svg: '<svg xmlns="http://www.w3.org/2000/svg" width="52" height="52" viewBox="0 0 26 26"><text x="13" y="19.5" font-family="system-ui, sans-serif" font-size="19" font-weight="700" text-anchor="middle" fill="#f2f7f5">∃</text></svg>', label: 'panels', on: () => xrPanelsShown(), act: ringPanelsAct };
  const leave = { svg: xrGlyph(52), label: 'leave VR', on: () => true, close: true, guard: true, act: () => leaveVR('ring') };
  const right = [{ icon: 'hand-waving', label: 'actions', sub: 'actions', on: () => false, act: () => {} }];
  for (const e of dockPins()) {
    if (e.id === 'actions') continue;
    const has = xrPanelHas(e.id);
    right.push({ icon: e.icon, label: e.id, has, on: () => xrPanelOpen(e.id), close: true,
      act: () => { if (has) showXRPanel(e.id); else tee(`[xr] ring: ${e.id} has no VR surface yet`); } });
  }
  const left = [
    { svg: RECENTRE_SVG, label: 'recentre', on: () => false, close: true, act: () => recentreXR('ring') },
    { svg: () => earGlyph(52), label: 'headphones', on: earOn, act: () => flipEar() },
    { svg: () => micGlyph(52), label: 'mic', on: micLive, act: () => bus.emit('xr:mic') },
  ];
  while (right.length > left.length + 1) left.unshift(right.pop());
  while (right.length < left.length) right.push(SPACER);
  if (right.length > left.length) left.unshift(SPACER);
  return [panels, ...right, leave, ...left];
}
const RECENTRE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="52" height="52" viewBox="0 0 26 26" fill="none" stroke="#f2f7f5" stroke-width="1.6" stroke-linecap="round"><circle cx="13" cy="13" r="7"/><circle cx="13" cy="13" r="1.6" fill="#f2f7f5"/><path d="M13 2v4M13 20v4M2 13h4M20 13h4"/></svg>';
const RING_R = 0.075, RING_ICON = 0.05, RING_ANCHOR = { x: 0, y: 0.05, z: 0.01 };
const INK = { brand: '#8fe8c8', fg: '#ebebe9', dim: 'rgba(235,235,233,.42)', panel: 'rgb(5, 20, 20)', rule: 'rgba(143,232,200,.45)' };
let radial = null;
function ringIconTexture(s, focused) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const g = cv.getContext('2d'); const tex = new THREE.CanvasTexture(cv); tex.anisotropy = textureAnisotropy(renderer, 4);
  g.beginPath(); g.arc(64, 64, 58, 0, Math.PI * 2); g.fillStyle = INK.panel; g.fill();
  g.lineWidth = focused ? 6 : 3; g.strokeStyle = focused ? INK.brand : INK.rule; g.stroke();
  const on = !!s.on?.();
  const ink = s.has === false ? INK.dim : (focused || on ? INK.brand : INK.fg);
  g.save(); g.translate(64, 64); g.fillStyle = ink; g.strokeStyle = ink;
  if (s.svg) {
    // an <svg> without xmlns paints nothing as an <img> data-URI
    let svg = (typeof s.svg === 'function' ? s.svg() : s.svg).replace(/stroke="#f2f7f5"/g, `stroke="${ink}"`).replace(/fill="#f2f7f5"/g, `fill="${ink}"`);
    if (!/xmlns=/.test(svg)) svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
    // its own transform, whichever turn it runs in (this one, inside the translate above, or a later one, after its restore)
    svgImage(svg, (img) => { g.save(); g.setTransform(1, 0, 0, 1, 64, 64); g.drawImage(img, -30, -30, 60, 60); g.restore(); tex.needsUpdate = true; });
  } else if (!fillPath(g, s.icon, 60, (focused || on) ? 'fill' : 'line')) stroke(g, s.icon, 60);
  g.restore();
  return tex;
}
function ringLabel() {
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64;
  const tx = new THREE.CanvasTexture(cv); tx.anisotropy = textureAnisotropy(renderer, 4);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.11, 0.0275), new THREE.MeshBasicMaterial({ map: tx, transparent: true, depthTest: false }));
  mesh.renderOrder = 1000; mesh.visible = false;
  return { mesh, cv, tx };
}
function setRingLabel(text) {
  const l = radial?.label; if (!l) return;
  const g = l.cv.getContext('2d'); g.clearRect(0, 0, 256, 64);
  if (text) {
    g.fillStyle = INK.panel; g.beginPath(); g.roundRect(28, 10, 200, 44, 14); g.fill();
    g.strokeStyle = INK.rule; g.lineWidth = 2; g.stroke();
    g.font = '600 28px ui-monospace, monospace'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = INK.fg; g.fillText(text, 128, 33);
  }
  l.mesh.visible = !!text; l.tx.needsUpdate = true;
}
export function makeRadial(entries) {
  const group = new THREE.Group();
  const N = Math.max(1, entries.length);
  const R = Math.max(RING_R, (N * RING_ICON * 1.15) / (2 * Math.PI));
  const slots = entries.map((s, i) => {
    const a = -Math.PI / 2 + i * (2 * Math.PI / N);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(RING_ICON, RING_ICON), new THREE.MeshBasicMaterial({ map: ringIconTexture(s, false), transparent: true, depthTest: false }));
    m.renderOrder = 1000 + i; m.userData.order = 1000 + i; m.position.set(Math.cos(a) * R, -Math.sin(a) * R, 0); m.userData.ring = a;
    if (s.spacer) m.visible = false;
    group.add(m); return m;
  });
  const label = ringLabel(); label.mesh.position.set(0, 0, 0.001); label.mesh.renderOrder = 1001 + N; group.add(label.mesh);
  return { group, slots, entries, sel: -1, label };
}
function disposeRadial() {
  if (!radial) return;
  for (const m of radial.slots) { m.material.map?.dispose(); m.material.dispose(); m.geometry.dispose(); }
  radial.label.mesh.material.map?.dispose(); radial.label.mesh.material.dispose();
  radial.group.parent?.remove(radial.group); radial = null;
}
function openRadial() {
  ringLevel = 'root';
  disposeRadial();
  radial = makeRadial(radialEntries());
  if (!hands.right?.grip) return;
  hands.right.grip.add(radial.group);
  radial.group.position.set(RING_ANCHOR.x, RING_ANCHOR.y, RING_ANCHOR.z);
  radial.group.quaternion.identity();
  tickRadial();
}
const ring = { openedAt: 0, lastInput: 0, leftCentreAt: 0, peak: 0, actedAt: 0, trigWas: false };
function closeRing(cause) { const sel = radial?.sel ?? -1; const label = sel >= 0 ? radial?.entries?.[sel]?.label : null; closeRadial(false); tee(`[xr] ring close (${cause})${label ? ` latched=${label}` : ''}`); }
function activateRing(cause) {
  if (!radial || radial.sel < 0) return;
  const nowMs = performance.now();
  if (nowMs - ring.actedAt < 250) return;
  const e = radial.entries[radial.sel];
  if (e.guard && cause !== 'trigger') { tee(`[xr] ring: ${e.label} needs the trigger (${cause} ignored)`); return; }
  ring.actedAt = nowMs;
  tee(`[xr] ring act → ${e.label} (${cause})`);
  haptic('right', 0.3, 20);
  try { e.act(); } catch (err) { tee(`[xr] ring act failed: ${err?.message ?? err}`); }
  if (!radialOpen || !radial) return;
  if (e.sub && hands.right?.grip) { ringLevel = e.sub; const sel = radial.sel; disposeRadial(); radial = makeRadial(radialEntries()); hands.right.grip.add(radial.group); radial.group.position.set(RING_ANCHOR.x, RING_ANCHOR.y, RING_ANCHOR.z); tickRadial(); tee(`[xr] ring → ${e.sub}`); return; }
  if (e.close) { closeRing('act'); return; }
  repaintRing();
}
function repaintRing() { repaintSlots(radial, ringIconTexture); }
followMicIndicator(bus, () => (radialOpen ? radial : null), ringIconTexture);
function closeRadial(commit) {
  ringLevel = 'root';
  if (!radial) { radialOpen = false; return; }
  const act = commit && radial.sel >= 0 ? radial.entries[radial.sel]?.act : null;
  disposeRadial(); radialOpen = false;
  if (act) act();
}
const _rc1 = new THREE.Vector3(), _rc2 = new THREE.Vector3(), _rq1 = new THREE.Quaternion(), _rq2 = new THREE.Quaternion(), _rm = new THREE.Matrix4();
function tickRadial() {
  if (!radial) return;
  const grip = hands.right?.grip; if (!grip) return;
  if (radial.group.parent !== grip) { grip.add(radial.group); radial.group.position.set(RING_ANCHOR.x, RING_ANCHOR.y, RING_ANCHOR.z); }
  const xc = renderer.xr.getCamera();
  _rc1.setFromMatrixPosition(xc.matrixWorld);
  radial.group.getWorldPosition(_rc2);
  _rq1.setFromRotationMatrix(xc.matrixWorld);
  const headUp = _v2.set(0, 1, 0).applyQuaternion(_rq1);
  _rm.lookAt(_rc1, _rc2, headUp); _rq1.setFromRotationMatrix(_rm);
  grip.getWorldQuaternion(_rq2).invert();
  radial.group.quaternion.copy(_rq2.multiply(_rq1));
}
function aimRadial(x, y) {
  if (!radial) return;
  const mag = Math.hypot(x, y);
  let best = -1;
  if (mag > 0.5) {
    const a = Math.atan2(y, x); let bd = 9;
    radial.slots.forEach((m, i) => { if (radial.entries[i].spacer) return; const d = Math.abs(Math.atan2(Math.sin(a - m.userData.ring), Math.cos(a - m.userData.ring))); if (d < bd) { bd = d; best = i; } });
  } else if (mag >= 0.35) best = radial.sel;
  if (best !== radial.sel) {
    radial.slots.forEach((m, i) => { const foc = i === best; m.scale.setScalar(foc ? 1.4 : 1); m.renderOrder = foc ? 1000 + radial.slots.length + 1 : m.userData.order; m.material.map?.dispose(); m.material.map = ringIconTexture(radial.entries[i], foc); m.material.needsUpdate = true; });
    radial.sel = best;
    setRingLabel(best >= 0 ? radial.entries[best].label : null);
    if (best >= 0) haptic('right', 0.15, 10);
  }
}
let radialOpen = false, stickPressWas = false, menuBtnWas = false, muteBtnWas = false, pttFromX = false;
const triggerWas = { left: false, right: false }, gripWas = { left: false, right: false };
const panelPress = { left: null, right: null };
// buttons are not trusted for 700 ms after an input source appears (first frames report pressed=true garbage)
let inputsSettledAt = 0;
const buttonsTrusted = () => performance.now() > inputsSettledAt;

let sessionNo = 0;
const ringPanelsAct = () => { bus.emit('xr:panels'); tee('[xr] panels toggled (ring)'); };
globalThis.__xrRingPanels = ringPanelsAct;
let entering = false;
const entryEffects = makeEntryEffects({
  setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (t) => clearTimeout(t),
  tee: (m) => tee(m), toast: (m, kind, ms) => toast(m, kind, ms),
  enter: (o) => enterVR(o), markAbsent: (v) => markXrAbsent(v),
});
let entryNo = 0;
const askSession = makeSessionAsk({
  request: (init) => navigator.xr.requestSession('immersive-vr', init),
  stillWaiting: async () => {
    tee(`[xr] enter #${sessionNo}: no answer from the browser or headset yet — asking whether to keep waiting`);
    xrVeilShow(false);
    const yes = await confirmCenter({
      title: "Your headset isn't answering",
      body: "Check that it's awake, and that SteamVR (or your headset's own app) is running and not showing an error. If it answers while you wait, you'll go straight in. If it stays stuck, restart that app and reload this page.",
      ok: 'Keep waiting', cancel: 'Carry on without VR',
    });
    tee(`[xr] enter #${sessionNo}: ${yes ? 'still waiting' : 'the question was closed'}`);
    if (yes) xrVeilShow(true, 'waiting for your headset');
    return yes;
  },
  stopAsking: closeCenter,
  unwanted: (s) => {
    tee('[xr] the headset answered after the wait was given up — ending that session');
    s.end().catch(() => {});
    toast('your headset is answering now — click the visor to enter VR', 'info', 12000);
  },
  setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (t) => clearTimeout(t),
});
const cancelBusyRetry = (why) => entryEffects.cancel(why);
async function enterVR({ retryOf = null } = {}) {
  if (entering) { tee(`[xr] enter refused: a session request is already in flight`); return; }
  if (session && presenting) { tee(`[xr] enter refused: already presenting`); return; }
  const myEntry = retryOf ?? ++entryNo;
  if (retryOf === null) cancelBusyRetry('a new entry intent');
  entering = true;
  xrVeilShow(true, 'entering VR');
  toast('entering VR…', 'info', 6000);
  try {
    // let the veil paint first: two frames (capped, as rAF stops in a hidden tab)
    await Promise.race([new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))), new Promise((r) => setTimeout(r, 250))]);
    // on a WebGPU backend the 'webgpu' session feature is required; a browser that can't grant it reloads onto WebGL (?webgl=1)
    const gpu = !!renderer.backend?.isWebGPUBackend;
    sessionNo++;
    tee(`[xr] enter #${sessionNo}: requesting session (${gpu ? 'WebGPU' : 'WebGL'}; renderer.xr.enabled=${renderer.xr.enabled}; presenting=${renderer.xr.isPresenting})`);
    const optionalFeatures = ['local-floor', 'bounded-floor', 'hand-tracking'];
    try {
      installRenderListTolerance();
      const got = await askSession(gpu ? { requiredFeatures: ['webgpu'], optionalFeatures } : { optionalFeatures });
      if (!got) return;   // the person carried on without VR
      session = got;
    } catch (e) {
      const next = handleEntryFailure({ effects: entryEffects, decide: decideEntryFailure,
                                        error: e, intent: myEntry, retryOf, gpu });
      if (next === 'handled') return;
      if (next === 'throw') throw e;
      const u = new URL(location.href); u.searchParams.set('webgl', '1'); u.searchParams.set('xr', '1'); u.searchParams.set('why', 'vr-webgl');
      setTimeout(() => { location.href = u; }, 1200);
      return;
    }
    try { localStorage.setItem(PREF_HEADSET_SEEN, String(Date.now())); } catch {}
    tee(`[xr] enter #${sessionNo}: session granted (${session.enabledFeatures?.length ?? '?'} features)`); markXrAbsent(false);
    renderer.xr.enabled = true;
    // the floor reference space (three defaults to 'local', eye-level); before setSession
    const feats = session.enabledFeatures ?? [];
    const floor = feats.includes('local-floor') ? 'local-floor' : feats.includes('bounded-floor') ? 'bounded-floor' : null;
    try { renderer.xr.setReferenceSpaceType(floor ?? 'local'); } catch (e) { report('xr ref space', e); }
    try { renderer.xr.setFramebufferScaleFactor(xrResScale()); } catch (e) { report('xr res scale', e); }
    try { const c = chooseXRLayer(renderer.xr, { webgl: !!renderer.backend?.isWebGLBackend, standalone: standaloneUA(navigator.userAgent), override: layerOverride(CONFIG.params.get('xrlayer')) });
      tee(`[xr] enter #${sessionNo}: layer ${c.layer} (${c.why})`); }
    catch (e) { report('xr layer choice', e); tee(`[xr] enter #${sessionNo}: LAYER NOT CHOSEN, three decides: ${e.message}`); }
    floorSpace = floor;
    scaleState.samples.length = 0; scaleState.locked = false; scaleState.firstAt = 0; scaleState.k = 1; scaleState.source = 'fallback'; loadSavedScale();
    bus.emit('xr:loop');
    const tReq = performance.now();
    // the window.rAF shim (xr-frame-clock.js): installed before setSession so its restore runs ahead of three's 'end';
    // `saved` is the page's first capture, re-passed every entry (test/client/xr-session-lifecycle-test.mjs)
    sessionEnded = false;
    frameClock = installEntryClock({
      win: window, session, saved: nativeRAF ? { raf: nativeRAF, caf: nativeCAF } : null,
      onEnd: () => { sessionEnded = true; },
    });
    nativeRAF = frameClock.native.raf; nativeCAF = frameClock.native.caf;
    await renderer.xr.setSession(session);
    renderCensusReset();   // this session's first [xr:rec] line counts its own frames (before the first XR frame)
    tee(`[xr] enter #${sessionNo}: setSession resolved in ${(performance.now() - tReq).toFixed(0)} ms`);
    { const t = renderer.xr._xrRenderTarget; const fb = renderer._frameBufferTargets;
      tee(`[xr] enter #${sessionNo}: xrTarget ${t ? `${t.width}x${t.height} samples=${t.samples} type=${t.texture?.type} fmt=${t.texture?.format} cs=${t.texture?.colorSpace} multiview=${!!t.multiview}` : 'none'} renderer.samples=${renderer.samples}/${renderer._samples} fbts=${fb?.constructor?.name}:${fb?.size ?? '?'} layers=${renderer.xr._layers?.length ?? '?'} usesLayers=${renderer.xr._sessionUsesLayers}`); }
    { const gl = renderer.backend?.gl; let mv = 'n/a';
      try { const ex = gl?.getSupportedExtensions?.() ?? []; mv = ['OVR_multiview2', 'OCULUS_multiview'].filter((e) => ex.includes(e)).join('+') || 'none'; } catch { }
      tee(`[xr] enter #${sessionNo}: projLayer=${!!renderer.xr._glProjLayer} baseLayer=${!!renderer.xr._glBaseLayer} foveation=${renderer.xr.getFoveation?.() ?? '?'} scale=${renderer.xr.getFramebufferScaleFactor?.() ?? '?'} target=${renderer.xr._xrRenderTarget?.width ?? '?'}x${renderer.xr._xrRenderTarget?.height ?? '?'} multiviewExt=${mv} outputPass=${renderer.needsFrameBufferTarget}`); }
    entryClock = { t0: performance.now(), setSessionMs: +(performance.now() - tReq).toFixed(0), frames: [], last: 0, programs: 0, programMs: 0, pipelines: 0 };
    { const be = renderer.backend; if (be && !be.__entryProbe) { be.__entryProbe = true;
        for (const [k, field] of [['createProgram', 'programs'], ['createRenderPipeline', 'pipelines']]) { const orig = be[k]?.bind(be); if (!orig) continue;
          be[k] = (...a) => { const t = performance.now(); try { return orig(...a); } finally { buildTotals[field]++; if (field === 'programs') buildTotals.programMs += performance.now() - t; if (field === 'pipelines' && a[1] == null) { buildTotals.syncPipelines++; const ms = performance.now() - t; buildTotals.syncMs += ms; if (ms > 30) { const ro = a[0]; const nm = ro?.material?.name || ro?.material?.type || '?', ob = ro?.object?.name || ro?.object?.type || '?'; tee(`[xr] sync pipeline ${ms.toFixed(0)} ms: ${nm} on ${ob}${ro?.context?.material?.isShadowMaterial || ro?.material?.isDepthMaterial ? ' [shadow/depth]' : ''}`); } } if (entryClock) { entryClock[field]++; if (field === 'programs') entryClock.programMs += performance.now() - t; } } }; } } }
    setXRCurtain(true); curtainState = { armed: true, t0: performance.now() };
    if (!floor) tee('[xr] NO floor reference space granted — using local (eye-level origin); floor height is a guess');
    const onLine = `[xr] session on ${renderer.backend?.isWebGPUBackend ? 'WebGPU' : 'WebGL'} refspace=${floor ?? 'local'} features=${JSON.stringify(session.enabledFeatures ?? [])} xrctx=${JSON.stringify(globalThis.__xrCtx ?? 'default')}`;
    console.log(onLine); tee(onLine);
    { const standalone = standaloneUA(navigator.userAgent);   // the layer's test too: Quest Browser's default (desktop-mode) UA is standalone
      const fov = CONFIG.params.has('fov') ? THREE.MathUtils.clamp(+CONFIG.params.get('fov') || 0, 0, 1) : (standalone ? 1 : 0);
      try { renderer.xr.setFoveation(fov); tee(`[xr] foveation ${fov} (${standalone ? 'standalone' : 'pc'}${CONFIG.params.has('fov') ? ', ?fov' : ''})`); } catch { } }
    rig.position.set(myState.pos.x, myState.pos.y, myState.pos.z);
    recentre.x = recentre.z = recentre.y = 0; recentre.pending = true;
    rig.rotation.y = wrapPi(myState.yaw);
    scene.add(rig);
    rig.add(camera);
    slots[0] ??= makeHand(0); slots[1] ??= makeHand(1);
    hands.left ??= slots[0]; hands.right ??= slots[1];
    presenting = true; bus.emit('xr:state', true); xrVeilShow(false); vrprobe(true);
    try { localStorage.setItem(PREF_HEADSET_SEEN, String(Date.now())); } catch { }
    // a switched-off headset still grants a session: 10 s of poseless frames (xr-pose-watch.js) → say so, mark absent, leave
    hadPose = false;
    renderer.xr.getCamera().cameras.length = 0;   // three keeps the last session's eyes, which read as a pose on re-entry; it refills them on the first pose
    { const mine = sessionNo;
      poseWatch = armPoseWatch({ now: () => performance.now(), every: (f, ms) => setInterval(f, ms), cancel: (t) => clearInterval(t),
        live: () => presenting && sessionNo === mine, visible: () => (session.visibilityState ?? 'visible') === 'visible', onLeave: noHeadset }); }
    if (!consoleTapped) { consoleTapped = true; for (const k of ['error', 'warn']) { const orig = console[k].bind(console);
      console[k] = (...a) => { try { const m = a.map((x) => (typeof x === 'string' ? x : x?.message ?? '')).join(' '); if (presenting && shaderTees < 6 && /shader|program|link|compile|GLSL|uniform|invalid/i.test(m)) { shaderTees++; tee(`[xr] console.${k}: ${m.slice(0, 300)}`); } } catch {} orig(...a); }; } }
    renderer.xr.cameraAutoUpdate = false;
    setXrSession(true);
    selfFirstPerson(true);
    { const t = performance.now(); xrPanelsEnter(rig); tee(`[xr] panels enter ${(performance.now() - t).toFixed(1)} ms`); }
    session.addEventListener('end', () => {
      exitVeilShow(true);
      tee('[xr] session end — teardown begins');
      { const tail = renderCensusTake(); if (tail.max || tail.foreign) tee(`[xr] census tail: max ${tail.max}${tail.foreign ? ` foreign ${JSON.stringify(tail.foreign)}` : ''}`); }   // the exit's own frames, else dropped by the next reset
      try {
      presenting = false; vrprobe(false); bus.emit('xr:state', false); eyeBase = null; setXRCurtain(false); curtainState = null;
      renderer.xr.cameraAutoUpdate = true;
      setXrSession(false);
      if (radialOpen) closeRadial(false);
      resetFingers(getSelf()?.vrm);
      selfFirstPerson(false);
      { const av = getSelf(), v = av?.vrm; if (v) { if (av.setPuppetScale) av.setPuppetScale(1); else v.scene.scale.setScalar(1); v.scene.position.set(0, 0, 0); v.scene.updateMatrixWorld(true); if (v.userData) { v.userData.ankleH = null; v.userData._gait = null; } } }
      releaseGrab();
      endResize();
      sticky.left = sticky.right = null; dwells.left.reset(); dwells.right.reset(); dropXRTip();
      for (const h of [hands.left, hands.right]) if (h) { h.laser.visible = false; h.laser.removeFromParent(); hideSurfaceDot(h.dot); rig.add(h.dot); h.smooth.init = false; }
      { const t = performance.now(); xrPanelsExit(rig); tee(`[xr] panels exit ${(performance.now() - t).toFixed(1)} ms`); }
      rig.remove(camera);
      scene.remove(rig);
      rig.scale.setScalar(1);
      session = null;
      camera.position.set(3.5, 2.6, 5.5);
      // WebXR overwrote the projection with the HMD's matrices
      camera.fov = DESKTOP_FOV; camera.aspect = innerWidth / innerHeight; camera.zoom = 1;
      camera.updateProjectionMatrix();
      try { renderer.setPixelRatio(xrPixelRatio?.takeDeferred() ?? Math.min(devicePixelRatio, 2)); renderer.setSize(innerWidth, innerHeight); bus.emit('xr:exit-resized'); } catch (e) { report('xr exit resize', e); }
      // three's WebGL backend keeps the last XR frame's `_currentContext` after the session ends, and every desktop
      // finishRender then throws: drop it
      try { const be = renderer.backend; if (be && be._currentContext && be._currentContext !== null) { const rt = be._currentContext.renderTarget; tee(`[xr] exit: dropping stale backend context (${rt?.isXRRenderTarget ? 'XR' : rt?.constructor?.name ?? 'canvas'})`); be._currentContext = null; }
        renderer.setRenderTarget(null);
      } catch (e) { report('xr exit context', e); }
      camera.quaternion.identity(); camera.scale.setScalar(1); camera.updateMatrixWorld(true);
      const f0 = perf.frameNo ?? 0;
      const tExit = performance.now(); const c0 = { ...buildTotals };
      const probe = (tag, due) => {
        const flowing = ((perf.frameNo ?? 0) - f0) > 0;
        if (flowing) exitVeilShow(false);
        else if (tag === '+3s') { tee('[xr] after-exit: loop DEAD (frames+0 at +3 s) — re-arming'); bus.emit('xr:rearm'); setTimeout(() => probe('+6s', 6000), 3000); }
        else if (tag === '+6s') { exitVeilShow(false); tee(`[xr] after-exit: ${((perf.frameNo ?? 0) - f0) > 0 ? 'loop recovered' : 'loop STILL dead — reload'}`); }
        try {
          const cost = ` programs+${buildTotals.programs - c0.programs} (${(buildTotals.programMs - c0.programMs).toFixed(0)} ms) pipelines+${buildTotals.pipelines - c0.pipelines}`;
          const held = ` held ${Math.max(0, performance.now() - tExit - due).toFixed(0)}ms`;
          const cv = renderer.domElement; const ctx = document.createElement('canvas').getContext('2d'); ctx.canvas.width = 8; ctx.canvas.height = 8;
          let mean = null; try { ctx.drawImage(cv, cv.width * 0.4, cv.height * 0.4, cv.width * 0.2, cv.height * 0.2, 0, 0, 8, 8); const d = ctx.getImageData(0, 0, 8, 8).data; let a = 0; for (let i = 0; i < d.length; i += 4) a += d[i] + d[i + 1] + d[i + 2]; mean = +(a / (d.length / 4) / 3).toFixed(1); } catch (e) { mean = `err:${e?.name}`; }
          const e = camera.matrixWorld.elements;
          tee(`[xr] after-exit ${tag}:${cost}${held} frames+${(perf.frameNo ?? 0) - f0} draws ${renderer.info.render.calls} canvas ${cv.width}x${cv.height} css ${cv.clientWidth}x${cv.clientHeight} pr ${renderer.getPixelRatio()} cam ${[e[12], e[13], e[14]].map((v) => v.toFixed(1)).join(',')} parent ${camera.parent?.name ?? camera.parent?.type ?? 'none'} fov ${camera.fov} near/far ${camera.near}/${camera.far} rt ${renderer.getRenderTarget() ? 'SET' : 'canvas'} xr.enabled ${renderer.xr.enabled} presenting ${renderer.xr.isPresenting} hidden ${document.hidden} centrePx ${mean}`);
        } catch (e) { tee(`[xr] after-exit ${tag} probe threw: ${e?.message ?? e}`); }
      };
      setTimeout(() => probe('+0.5s', 500), 500); setTimeout(() => probe('+3s', 3000), 3000);
      } catch (e) { tee(`[xr] session end teardown THREW: ${e?.message ?? e} @ ${e?.stack?.split('\n')[1]?.trim() ?? '?'}`); report('xr end', e); }
    });
    session.addEventListener('inputsourceschange', (ev) => {
      if (ev.added?.length) inputsSettledAt = performance.now() + 700;
      for (const src of ev.added ?? []) {
        const g = src.gamepad;
        const inLine = `[xr] input: ${src.handedness} profiles=${JSON.stringify(src.profiles)} ${g ? `axes=${g.axes.length} buttons=${g.buttons.length} haptics=${g.hapticActuators?.length ?? 0}` : 'no-gamepad'}`;
        console.log(inLine); tee(inLine);
      }
    });
  } catch (e) {
    report('enter VR', e);
    // a granted session whose setSession failed is alive and ours: end it, or every later request is 'already active'
    if (session && !presenting) { try { session.end(); } catch { } session = null; renderer.xr.enabled = false; }
    toast(e?.userMessage ?? `VR failed to start: ${e?.message ?? e}`, e?.userMessage ? 'warn' : 'err', e?.userMessage ? 8000 : 30000);
    tee(`[xr] ENTER FAILED: ${e?.name ?? ''} ${e?.message ?? e}`);
  } finally { entering = false; if (!presenting) xrVeilShow(false); }
}

/** The rig goes where the body is (offset by the head's playspace position, recentreXR). Called from xrbody before
 *  the head/arm solve, or grips and camera lag the body a frame. */
export function syncRigToBody() {
  if (!presenting) return;
  const av = getSelf(), u = xrScales(av?.userScale ?? 1, scaleState.k).rig;
  if (rig.scale.x !== u) rig.scale.setScalar(u);
  // a lying body's root is about a hip's height below the floor it lies on: your own floor stops at that floor
  const y = av?._limp ? Math.max(myState.pos.y, floorUnderLyingBody(av)) : myState.pos.y;
  const c = Math.cos(rig.rotation.y), sn = Math.sin(rig.rotation.y);
  rig.position.set(myState.pos.x - u * (c * recentre.x + sn * recentre.z), y + u * recentre.y, myState.pos.z - u * (-sn * recentre.x + c * recentre.z));
  rig.updateMatrixWorld(true);
  renderer.xr.updateCamera(camera);
}
let turnEarlyFrame = -1;
let hadPose = false;
let poseWatch = null;
function noHeadset({ how, frames, s, poselessS }) {
  tee(`[xr] no viewer pose #${sessionNo} after ${frames} presenting frames / ${s.toFixed(1)} s (${poselessS.toFixed(1)} s poseless)${how === 'stalled' ? ' (frames stalled)' : ''} — no headset; leaving`);
  markXrAbsent(true);
  const why = 'no headset detected — put it on (or wake it) and click the visor again';
  exitNote = why;
  if (!leaveVR('no-headset')) { exitNote = null; toast(why, 'warn', 8000); }
}
export function applyTurnEarly(dtSec) {
  if (!presenting || radialOpen || !buttonsTrusted()) return;
  const R = sourceFor('right')?.gamepad; if (!R) return;
  const rx = pickAxis(R.axes[2], R.axes[0]);
  if (xrPrefs.turn === 'smooth') {
    const d = dead(rx);
    if (!d) return;
    rig.rotation.y = wrapPi(rig.rotation.y - d * SMOOTH_TURN_RAD_S * (dtSec ?? 1 / 72));
    turnEarlyFrame = perf.frameNo ?? -1;
    turnTraceArm('smooth'); turnTraceInput(d, dtSec);
    return;
  }
  if (Math.abs(rx) > 0.6 && !snapState.cooling) {
    rig.rotation.y = wrapPi(rig.rotation.y - Math.sign(rx) * (SNAP_DEG * Math.PI) / 180);
    snapState.cooling = true;
    turnEarlyFrame = perf.frameNo ?? -1;
    turnTraceArm('snap');
  } else if (Math.abs(rx) < 0.3) snapState.cooling = false;
}
let turnTrace = null, turnTraceLast = 0;
function turnTraceArm(kind) { if (turnTrace || performance.now() - turnTraceLast < 10000) return; turnTrace = { kind, rows: [], d: 0, dt: null }; }
function turnTraceInput(d, dt) { if (turnTrace) { turnTrace.d = d; turnTrace.dt = dt; } }
function turnTraceTick() {
  if (!turnTrace) return;
  const av = getSelf(); const hips = av?.vrm?.humanoid?.getNormalizedBoneNode('hips'); const root = av?.root;
  const hy = hips ? Math.atan2(hips.getWorldDirection(_v).x, hips.getWorldDirection(_v).z) : 0;
  const rp = root ? root.getWorldPosition(_v2) : _v2.set(0, 0, 0);
  const hp = renderer.xr.getCamera().matrixWorld.elements;
  let hd = 'u';
  { const g = hands.right?.grip, hb = av?.vrm?.humanoid?.getNormalizedBoneNode('rightHand');
    if (g && hb) { g.getWorldPosition(_v); hb.getWorldPosition(_v2); _v2.sub(_v); hd = `${Math.round(_v2.x * 1000)}:${Math.round(_v2.y * 1000)}:${Math.round(_v2.z * 1000)}`; } }
  turnTrace.rows.push(`${Math.round(rig.rotation.y * 100)},${Math.round(camYawWorld() * 100)},${Math.round((turnTrace.d || 0) * 100)},${turnTrace.dt == null ? 'u' : Math.round(turnTrace.dt * 1000)},${Math.round(hy * 100)},${Math.round(rp.x * 100)},${Math.round(rp.z * 100)},${Math.round(hp[12] * 100)},${Math.round(hp[14] * 100)},${Math.round(rig.position.x * 100)},${Math.round(rig.position.z * 100)},${hd}`);
  if (turnTrace.rows.length >= 60) { try { const sys = (Array.isArray(frameDebug?.()) ? frameDebug() : (frameDebug?.()?.systems ?? [])).map((x) => [x.name, +(x.ms ?? 0).toFixed(2)]).sort((a, b) => b[1] - a[1]).slice(0, 6); tee(`[xr] turn-trace systems (rolling ms, top 6): ${sys.map(([n, m]) => `${n}=${m}`).join(' ')} draws=${renderer.info.render.calls}`); } catch {} tee(`[xr] turn-trace ${turnTrace.kind} (rigYaw,camYaw,stick×100,dtMs|u,hipsYaw,rootX,rootZ,headX,headZ,rigX,rigZ,handΔx:y:z mm; angles×100, m×100): ${turnTrace.rows.join(' ')}`); turnTrace = null; turnTraceLast = performance.now(); }
}
function camYawWorld() { const e = renderer.xr.getCamera().matrixWorld.elements; return Math.atan2(-e[8], -e[10]); }
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const recentre = { x: 0, y: 0, z: 0, pending: false };
/** @returns {{x,z,y}} rig-local head xz to fold in; y lift (seated only). No yaw: the rig is stick-only. */
function recentreSolve({ headLocal, seated, standingEyeY }) {
  const y = seated && standingEyeY > 0.5 && headLocal.y > 0.3 ? standingEyeY - headLocal.y : 0;
  return { x: headLocal.x, z: headLocal.z, y };
}
const _hl = new THREE.Vector3();
export function recentreXR(why = 'verb') {
  if (!presenting) return false;
  const cam = renderer.xr.getCamera();
  _hl.setFromMatrixPosition(cam.matrixWorld);
  rig.updateMatrixWorld(true); rig.worldToLocal(_hl);
  if (![_hl.x, _hl.y, _hl.z].every(Number.isFinite)) return false;
  if (_hl.y < 0.3 || _hl.y > 3 || Math.hypot(_hl.x, _hl.z) > 10) {
    if (why === 'entry') recentre.pending = true;
    else tee(`[xr] recentre (${why}) refused: head at playspace ${_hl.x.toFixed(2)},${_hl.y.toFixed(2)},${_hl.z.toFixed(2)} is not a tracked pose`);
    return false;
  }
  const eye = avatarEyeY();
  const r = recentreSolve({ headLocal: _hl, seated: !!xrPrefs.seated, standingEyeY: eye ? eye * puppetScale() : 0 });
  recentre.x = r.x; recentre.z = r.z; recentre.y = r.y;
  tee(`[xr] recentre (${why}): head at playspace ${r.x.toFixed(2)},${_hl.y.toFixed(2)},${r.z.toFixed(2)} folded in${r.y ? `; seated lift ${r.y.toFixed(2)} m` : ''}`);
  bus.emit('xr:recentre', { ...r, why });
  return true;
}
let lastLeaveAt = -1e9;
export function leaveVR(why = 'verb') {
  if (entering) { tee(`[xr] leave (${why}) refused: enter still in flight`); return false; }
  if (entryEffects.hasPending) { cancelBusyRetry(`leave (${why})`); return true; }
  if (!session) { tee(`[xr] leave (${why}): no session`); return false; }
  tee(`[xr] leave (${why})`);
  lastLeaveAt = performance.now();
  toast('leaving VR…', 'info', 6000);
  exitVeilShow(true);
  try { const p = session.end(); p?.catch?.((e) => tee(`[xr] leave (${why}) rejected: ${e?.message ?? e}`)); } catch (e) { tee(`[xr] leave (${why}) threw: ${e?.message ?? e}`); }
  return true;
}
let entryClock = null;
const buildTotals = { programs: 0, programMs: 0, pipelines: 0, syncPipelines: 0, syncMs: 0 };
let skyArriving = false;
bus.on('sky-busy', (b) => { skyArriving = !!b; });
let curtainState = null;
let eyeBase = null;
let consoleTapped = false, shaderTees = 0;
let turnMag = 0;
export const turnMagnitude = () => turnMag;
/** Per frame while presenting: read hands → fill intent (controller.updateMe moves the body) → rig follows body. */
export function updateXR(dtSec = 1 / 72) {
  if (!presenting) { turnMag = 0; if (pttFromX) { setPttHeld(false); pttFromX = false; } muteBtnWas = false; return; }
  renderCensusTick();
  { const cams = renderer.xr.getCamera().cameras ?? [];
    if (cams.length && !hadPose) { hadPose = true; markXrAbsent(false); }
    if (renderer.xr.getFrame()) poseWatch?.tick(cams.length > 0);   // a session frame only: a leftover window rAF is not one
    if (cams.length === 2) {
      const fov = cams.map((c) => 2 * Math.atan(1 / c.projectionMatrix.elements[5]) * 180 / Math.PI);
      const vp = cams.map((c) => c.viewport ? `${c.viewport.x | 0},${c.viewport.y | 0},${c.viewport.z | 0},${c.viewport.w | 0}` : '-').join(' | ');
      if (!eyeBase && fov.every(Number.isFinite)) eyeBase = { fov, vp, off: false };
      else if (eyeBase) {
        const off = fov.some((f, i) => Math.abs(f - eyeBase.fov[i]) > 5) || vp !== eyeBase.vp;
        if (off && !eyeBase.off) { tee(`[xr] EYES OFF: fov ${fov.map((f) => f.toFixed(1)).join('/')} (was ${eyeBase.fov.map((f) => f.toFixed(1)).join('/')}) vp ${vp} (was ${eyeBase.vp}) foreign ${JSON.stringify(renderCensusPeek())} camPlanes ${camera.near}/${camera.far}`); eyeBase.off = true; }
        else if (!off && eyeBase.off) { tee('[xr] eyes back to baseline'); eyeBase.off = false; }
      }
    } }
  if (curtainState?.armed && renderer.xr.getCamera().cameras.length > 0) { curtainState.armed = false;
    const t0 = performance.now(); const f0 = perf.frameNo ?? 0; const clock = entryClock;
    curtainState = { down: false, resolved: false, t0, f0, clock };
    { let ticks = 0; const tw = performance.now(); const tick = () => { ticks++; if (performance.now() - tw < 3000) requestAnimationFrame(tick); }; requestAnimationFrame(tick);
      const tc = performance.now(), mine = sessionNo, eyesAtArm = renderer.xr.getCamera().cameras.length; const pr = compileEverything(renderer.xr.getCamera());
      pr.then(() => { tee(`[xr] entry compile resolved ${(performance.now() - tc).toFixed(0)} ms after arm (presenting=${presenting}, eyes=${eyesAtArm})`); if (curtainState && sessionNo === mine) curtainState.resolved = true; })
        .catch((e) => { report('xr entry compile', e); if (curtainState && sessionNo === mine) curtainState.resolved = true; });
      setTimeout(() => tee(`[xr] window.rAF in-session: ${ticks} ticks in 3 s; sync pipelines ${buildTotals.syncPipelines} (${buildTotals.syncMs.toFixed(0)} ms)`), 3200); }
  }
  if (curtainState && !curtainState.armed && !curtainState.down) {
    const frames = (perf.frameNo ?? 0) - curtainState.f0, ms = performance.now() - curtainState.t0;
    if (frames >= 3 && !curtainState.shown) { curtainState.shown = true; bus.emit('xr:curtain-shown'); }
    if ((curtainState.resolved && frames >= 2 && curtainState.shown && !skyArriving) || ms > 15000) {
      curtainState.down = true; setXRCurtain(false);
      const clock = curtainState.clock;
      tee(`[xr] curtain #${sessionNo} down (${curtainState.resolved ? 'compile resolved' : 'CAP 15 s'}) after ${ms.toFixed(0)} ms — sync pipelines so far ${buildTotals.syncPipelines} (${buildTotals.syncMs.toFixed(0)} ms), frames under it ${frames}, programs ${clock?.programs ?? '?'} in ${clock?.programMs?.toFixed(0) ?? '?'} ms, pipelines ${clock?.pipelines ?? '?'}`);
    }
  }
  if (entryClock) { const now = performance.now(); entryClock.frames.push(+(now - (entryClock.last || entryClock.t0)).toFixed(0)); entryClock.last = now;
    if (entryClock.frames.length === 8) { tee(`[xr] entry: setSession ${entryClock.setSessionMs} ms; first frame +${entryClock.frames[0]} ms; next gaps ${entryClock.frames.slice(1).join(',')} ms; programs so far ${entryClock.programs} (${entryClock.programMs.toFixed(0)} ms), pipelines ${entryClock.pipelines}; sync pipelines total ${buildTotals.syncPipelines} (${buildTotals.syncMs.toFixed(0)} ms)`); } }
  if (entryClock && (entryClock.frames.length > 120 || performance.now() - entryClock.t0 > 12000)) entryClock = null;
  if (!xrPrefs.seated) { const e = renderer.xr.getCamera().matrixWorld.elements; const hy = toRigLocal(e[13] - rig.position.y, rig.scale.y); if (Number.isFinite(hy)) sampleDeviceScale(hy); }
  sampleFingerCurl();
  if (recentre.pending) { recentre.pending = false; recentreXR('entry'); }

  // head yaw becomes the movement frame. Read the -Z column of matrixWorld directly: getWorldDirection() calls
  // updateWorldMatrix(), which clobbers the XR-set matrix.
  const me_ = camera.matrixWorld.elements;
  _v.set(-me_[8], -me_[9], -me_[10]);
  // a momentarily NaN XR matrix (tracking loss) must not poison the move vector: keep the last good yaw
  const yaw = Math.atan2(_v.x, _v.z) + Math.PI;
  if (Number.isFinite(yaw) && _v.lengthSq() > 1e-6) {
    setCamYaw(yaw);
  }

  if (Number.isFinite(myState.pos.x) && Number.isFinite(myState.pos.z)) lastGood.copy(myState.pos);
  else { tee(`[xr] myState.pos NaN — restored to ${lastGood.x.toFixed(1)},${lastGood.z.toFixed(1)} (speed ${myState.speed}, camYaw ${camYaw}, intent ${xrIntent.fwd},${xrIntent.strafe})`); myState.pos.copy(lastGood); }
  if (!Number.isFinite(myState.speed)) myState.speed = 0;
  if (!Number.isFinite(camYaw)) setCamYaw(0);

  { const e = renderer.xr.getCamera().matrixWorld.elements; const pd = Math.asin(Math.max(-1, Math.min(1, e[9])));
    xrIntent.pitchDown = Number.isFinite(pd) ? pd : 0; }
  const L = sourceFor('left')?.gamepad, R = sourceFor('right')?.gamepad;
  if (L) {
    xrIntent.fwd = dead(-pickAxis(L.axes[3], L.axes[1]));
    xrIntent.strafe = dead(pickAxis(L.axes[2], L.axes[0]));
    xrIntent.jump = !!R?.buttons[4]?.pressed;   // keys: none — the headset picks its jump button here; xrIntent carries it to the translator
    if (held?.hand === 'left' && L.buttons[0]?.pressed) xrIntent.fwd = 0;   // keys: none — a left-hand grab holds the walk still
  } else { xrIntent.fwd = 0; xrIntent.strafe = 0; xrIntent.jump = !!R?.buttons[4]?.pressed; }   // keys: none — the headset picks its jump button here; xrIntent carries it to the translator
  { const x = buttonsTrusted() && !!L?.buttons[4]?.pressed;   // keys: none — the headset's own UI: left X mic / push-to-talk
    if (x && !muteBtnWas) {
      if (pttMode()) { if (micLive()) { setPttHeld(true); pttFromX = true; } }
      else { bus.emit('xr:mic'); haptic('left', 0.3, 20); tee('[xr] mic toggled (left X)'); }
    } else if (!x && muteBtnWas && pttFromX) { setPttHeld(false); pttFromX = false; }
    muteBtnWas = x; }
  { const by = !!L?.buttons[5]?.pressed || !!R?.buttons[5]?.pressed;   // keys: none — the headset's own UI: B / Y hide the panels
    if (by && !menuBtnWas && buttonsTrusted()) {
      if (held) releaseGrab(); if (resizing) endResize();
      const hid = xrPanelsHideToggle(); haptic('left', 0.3, 20); haptic('right', 0.3, 20); tee(`[xr] panels ${hid ? 'hidden' : 'shown'} (B/Y)`);
    }
    menuBtnWas = by; }
  const ringOpenAtStart = radialOpen;   // a grip that closes the ring this frame is spent: it must not also grab
  let ry = 0;   // the right stick's Y: it scrolls the panel under the right laser (the pointer loop below)
  if (R) {
    const rx = dead(pickAxis(R.axes[2], R.axes[0]));
    ry = dead(pickAxis(R.axes[3], R.axes[1]));
    const pressed = !!R.buttons[3]?.pressed;   // keys: none — the headset's own UI: right stick click opens the ring
    const gripNow = !!R.buttons[1]?.pressed;   // keys: none — the headset's own UI: grip grabs
    const trigNow = !!R.buttons[0]?.pressed;   // keys: none — the headset's own UI: trigger
    const magNow = Math.hypot(rx, ry);
    const nowMs = performance.now();
    if (pressed && !stickPressWas && buttonsTrusted()) {
      if (!radialOpen) { radialOpen = true; ring.openedAt = ring.lastInput = nowMs; ring.leftCentreAt = 0; openRadial(); haptic('right', 0.35, 30); tee('[xr] ring open (click)'); }
      else closeRing('click');
    } else if (radialOpen) {
      if (gripNow) closeRing('grip');
      else {
        if (magNow > 0.35 || trigNow) ring.lastInput = nowMs;
        if (magNow > 0.35) { if (!ring.leftCentreAt) { ring.leftCentreAt = nowMs; ring.peak = 0; } ring.peak = Math.max(ring.peak, magNow); aimRadial(rx, ry); }
        else if (ring.leftCentreAt) {
          const out = nowMs - ring.leftCentreAt;
          const flick = ring.peak >= 0.85 && out >= 60 && out < 220 && (radial?.sel ?? -1) >= 0;
          ring.leftCentreAt = 0;
          if (flick) activateRing('flick');
        }
        if (!pressed && stickPressWas && magNow > 0.5 && nowMs - ring.openedAt < 700 && (radial?.sel ?? -1) >= 0) { activateRing('release'); if (radialOpen) closeRing('release'); }
        else if (trigNow && !ring.trigWas) activateRing('trigger');
        if (radialOpen) { tickRadial(); if (nowMs - ring.lastInput > 12000) closeRing('idle'); }
      }
    }
    ring.trigWas = trigNow;
    turnMag = 0;
    if (radialOpen) { }
    else if (xrPrefs.turn === 'smooth') {
      const d = dead(rx);
      if (d && turnEarlyFrame !== (perf.frameNo ?? -2)) { rig.rotation.y = wrapPi(rig.rotation.y - d * SMOOTH_TURN_RAD_S * (dtSec ?? 1 / 72)); turnTraceArm('smooth'); turnTraceInput(d, dtSec); }
      turnMag = Math.abs(d);
    }
    else if (Math.abs(rx) > 0.6 && !snapState.cooling && turnEarlyFrame !== (perf.frameNo ?? -2)) {
      rig.rotation.y = wrapPi(rig.rotation.y - Math.sign(rx) * (SNAP_DEG * Math.PI) / 180);
      snapState.cooling = true;
      turnTraceArm('snap');
    } else if (Math.abs(rx) < 0.3) snapState.cooling = false;
    stickPressWas = pressed;
    if (xrIntent.fwd || xrIntent.strafe || turnMag || pressed) markActive();
  }
  {
    const eye = renderer.xr.getCamera();
    for (const side of ['right', 'left']) {
      const G = side === 'right' ? R : L; const hand = hands[side];
      if (!G || !hand) { panelPress[side] = null; sticky[side] = null; dwells[side].reset(); if (hand) { hand.laser.visible = false; hideSurfaceDot(hand.dot); }
        if (held?.hand === side) releaseGrab(); if (resizing?.hand === side) endResize();
        continue; }
      const grip = !!G.buttons[1]?.pressed, trig = !!G.buttons[0]?.pressed;   // keys: none — the headset's own UI: grip and trigger on the lasers
      const aim = steerAim(hand, dtSec ?? 1 / 72);
      const { ray, panel: panelAt, plate } = stickTo(side, aim, eye, !panelPress[side] && held?.hand !== side && resizing?.hand !== side);
      const panelNow = panelAt?.dist ?? null;
      const ent = panelAt == null && plate == null ? rayHitEntity(ray, 40) : null;
      entSeen[side] = ent && { id: ent.id, interactable: ent.interactable };
      const dw = dwells[side].step(sticky[side]?.key ?? (panelAt ? `panel:${panelAt.id}:${panelAt.zone ?? 'body'}` : null));
      aimPlate(side, plate?.id, dw.since);
      hand.laser.visible = pointerVisible(xrPrefs.pointerVisibility, { target: panelNow != null || plate != null || !!ent?.interactable, grip, trig });
      hand.box.visible = !getSelf()?.vrm;
      if (!buttonsTrusted()) { triggerWas[side] = trig; gripWas[side] = grip; if (hand.laser.visible) placeLaser(hand.laser, ray.matrixWorld, panelNow ?? plate?.dist ?? (ent?.interactable ? ent.dist : 1.8));
        if (dotVisible(xrPrefs.dotVisibility, { target: panelNow != null || plate != null || !!ent?.interactable, surface: !!ent })) placeDot(hand, ray, eye, { panel: panelAt, plateDist: panelAt ? null : plate?.dist ?? null, hit: ent }); else hideSurfaceDot(hand.dot);
        continue; }
      { const gh = grabHand(side, { pos: hand.grip.getWorldPosition(_v), grip, mayTake: panelNow == null && !held && !resizing, trig, pick: () => rayHitEntity(ray, 10), scale: getSelf()?.userScale ?? 1, haptic: (v, ms) => haptic(side, v, ms) });
        if (gh.holding || gh.took) { hand.laser.visible = false; hideSurfaceDot(hand.dot); triggerWas[side] = trig; gripWas[side] = grip; continue; } }
      if (grip && !gripWas[side] && !held && !resizing && !(side === 'right' && ringOpenAtStart)) tryGrab(side, ray);
      if (!grip && held?.hand === side) releaseGrab();
      if (resizing?.hand === side) { if (grip) domQuadResizeMove(resizing.drag, aim); else endResize(); }
      if (held?.hand === side && trig) pushPull(side, aim, -pickAxis(G.axes[3], G.axes[1]), dtSec ?? 1 / 72);
      const holding = held?.hand === side || resizing?.hand === side;
      if (trig && !triggerWas[side] && !holding && !(radialOpen && side === 'right')) {
        const pr = xrPanelsPress(ray);
        const panelDist = pr?.dist ?? null;
        if (pr?.press) panelPress[side] = pr.press;
        if (panelDist != null) haptic(side, 0.3, 18);
        const cardDist = panelDist == null ? platePress(ray) : null;
        if (cardDist != null) haptic(side, 0.3, 18);
        if (panelDist == null && cardDist == null && !panelAt?.handle) {
          const hit = rayHitEntity(ray);
          if (hit) { bus.emit('xr:select', hit.id); flashHint(`→ ${hit.id}`); }
        }
      }
      if (panelPress[side]) {
        if (trig && !holding) xrPanelsDrag(ray, panelPress[side]);
        else { xrPanelsReleasePress(panelPress[side], holding); panelPress[side] = null; }
      }
      {
        const panelHit = xrPanelsAt(ray), panelDist = panelHit?.dist ?? null;
        if (side === 'right' && panelDist != null && !radialOpen && !holding && Math.abs(ry) > 0.3) domQuadsScroll(ray, ry * 900 * (dtSec ?? 1 / 72));
        const plateDist = panelDist == null && plate ? plate.dist : null;
        const seen = panelDist == null && plateDist == null ? ent : null;
        const hit = seen && (seen.interactable || looksAtWorld(xrPrefs.pointerVisibility, { grip, trig })) ? seen : null;
        const target = panelDist ?? plateDist ?? hit?.dist ?? null;
        if (hand.laser.visible) placeLaser(hand.laser, ray.matrixWorld, target ?? 1.8);
        hand.laser.userData.opacity.value = target != null ? 0.85 : 0.4;
        const dPanel = holding ? null : panelHit;
        if (dotVisible(xrPrefs.dotVisibility, { target: !!dPanel || plateDist != null || !!seen?.interactable, surface: !!seen })) placeDot(hand, ray, eye, { panel: dPanel, plateDist, hit: dPanel || plateDist != null ? null : seen });
        else hideSurfaceDot(hand.dot);
      }
      triggerWas[side] = trig; gripWas[side] = grip;
    }
    let tipShown = false;
    for (const side of ['right', 'left']) {
      const st = sticky[side], key = dwells[side].ripeKey();
      if (tipShown || !key || st?.kind !== 'panel' || st.key !== key || typeof key === 'string' || held?.quad?.mesh === st.obj) continue;
      const root = st.obj.material?.map?.dom, text = root ? tipTextFor(key, root) : '';
      if (text) { showXRTip(st.obj, root, key, text); tipShown = true; }
    }
    if (!tipShown) hideXRTip();
    const reveal = [];
    for (const side of ['right', 'left']) {
      const k = dwells[side].ripeKey(), m = typeof k === 'string' && k.match(/^panel:(.+):(move|resize-[a-z]+)$/);
      if (m) { const mesh = domQuadMesh(m[1]); if (mesh) reveal.push({ mesh, zone: m[2] }); }
    }
    if (resizing) reveal.push({ mesh: resizing.drag.q.mesh, zone: `resize-${resizing.drag.z}` });
    if (held?.quad?.mesh) reveal.push({ mesh: held.quad.mesh, zone: 'move' });
    domQuadsRevealOnly(reveal);
  }

  // limp, the body lies apart from your eyes: draw its head
  { const av = getSelf(); if (av?._limp) { if (choppedHead) selfFirstPerson(false); } else if (fpVrm !== av?.vrm) selfFirstPerson(true); }
  hookSelfDraws(); selfDrawnLast = selfDrawn; selfDrawn = 0;

  syncRigToBody();
  turnTraceTick();

  if (!Number.isFinite(camera.near) || !Number.isFinite(camera.far) || camera.far <= camera.near) {
    tee(`[xr] camera planes non-finite: near=${camera.near} far=${camera.far} — restored`);
    camera.near = 0.15; camera.far = 20000; camera.updateProjectionMatrix();
  }

  const now = performance.now();
  if (now - recAt > 5000) {
    recAt = now;
    const av = getSelf();
    const rec = JSON.stringify({
      backend: renderer.backend?.isWebGPUBackend ? 'webgpu' : 'webgl',
      fps: perf.fps, ms: +perf.ms.toFixed(1), worst: +perf.worst.toFixed(0), spikes: perf.spikes,
      body: av ? (av.vrm?.scene?.visible ? 'visible' : 'HIDDEN') : 'NONE',
      fp: !!fpVrm, headChop: !!choppedHead, selfDrawn: selfDrawnLast, camMask: camera.layers.mask,
      eyeMasks: (renderer.xr.getCamera().cameras ?? []).map((c) => c.layers.mask),
      eyeFov: (renderer.xr.getCamera().cameras ?? []).map((c) => +(2 * Math.atan(1 / c.projectionMatrix.elements[5]) * 180 / Math.PI).toFixed(1)),
      eyeVp: (renderer.xr.getCamera().cameras ?? []).map((c) => c.viewport ? [c.viewport.x, c.viewport.y, c.viewport.z, c.viewport.w].map((v) => +v.toFixed(0)) : null),
      renders: renderCensusTake(),
      mats: (() => { const out = {}; av?.vrm?.scene?.traverse((o) => { if (!o.isMesh || !o.visible) return; for (const m of [].concat(o.material ?? [])) { const k = `${m.constructor?.name ?? m.type}${m.isOutline ? ':outline' : ''}`; const e = out[k] ||= { n: 0, tex: 0, opaque: 0, needsUpdate: 0 }; e.n++; if (m.map) e.tex++; if (!m.transparent || m.opacity >= 0.99) e.opaque++; if (m.needsUpdate) e.needsUpdate++; } }); return out; })(),
      lights: (() => { const l = []; scene.traverse((o) => { if (o.isLight) l.push(`${o.type.replace('Light', '')}:${+o.intensity.toFixed(2)}${o.visible ? '' : ':hidden'}`); }); return l.slice(0, 8); })(),
      env: !!scene.environment,
      fpSplit: (() => { const n = { fp: 0, tp: 0, both: 0, base: 0 }; av?.vrm?.scene?.traverse((o) => { if (!o.isMesh && !o.isSkinnedMesh) return; const f = o.layers.isEnabled(FP_LAYER), t = o.layers.isEnabled(TP_LAYER); n[f && t ? 'both' : f ? 'fp' : t ? 'tp' : 'base']++; }); return n; })(),
      controllers: { L: !!sourceFor('left'), R: !!sourceFor('right'), trusted: buttonsTrusted(), bits: ['left', 'right'].map((h) => (sourceFor(h)?.gamepad?.buttons ?? []).map((b) => +!!b.pressed).join('')) },
      rig: [+rig.position.x.toFixed(1), +rig.position.y.toFixed(1), +rig.position.z.toFixed(1)],
      hands: { L: !!sourceFor('left'), R: !!sourceFor('right') }, held: held?.quad?.id ?? null,
      me: [+myState.pos.x.toFixed(1), +myState.pos.y.toFixed(1), +myState.pos.z.toFixed(1)], clip: myState.clip, seat: myState.seat?.id ?? null, ring: radialOpen,
      yaw: { cam: +camYawWorld().toFixed(2), rig: +rig.rotation.y.toFixed(2), root: +(av?.root?.rotation.y ?? 0).toFixed(2) },
      headLocal: [+camera.position.x.toFixed(2), +camera.position.y.toFixed(2), +camera.position.z.toFixed(2)],
      hips: { yaw: +(xrBodyDebug().hipsYaw ?? 0).toFixed(2), follow: +(xrBodyDebug().follow ?? 0).toFixed(2) },
      mirror: xrPrefs.mirror,
      vignette: xrPrefs.vignette,
      rigWorld: (() => { const e = rig.matrixWorld.elements; return [+e[12].toFixed(2), +e[13].toFixed(2), +e[14].toFixed(2)]; })(), rigAuto: rig.matrixAutoUpdate, rigWAuto: rig.matrixWorldAutoUpdate, sceneWAuto: scene.matrixWorldAutoUpdate,
      eyes: (() => { const xc = renderer.xr.getCamera(); return (xc.cameras ?? []).map((c) => { const e = c.matrixWorld.elements; return [+e[12].toFixed(2), +e[13].toFixed(2), +e[14].toFixed(2)]; }); })(),
      baseCam: (() => { const e = camera.matrixWorld.elements; return [+e[12].toFixed(2), +e[13].toFixed(2), +e[14].toFixed(2)]; })(),
      pitch: +(() => { const e = renderer.xr.getCamera().matrixWorld.elements; return Math.asin(Math.max(-1, Math.min(1, -e[9]))); })().toFixed(2),
      camWorld: (() => { const e = renderer.xr.getCamera().matrixWorld.elements; return [+e[12].toFixed(2), +e[13].toFixed(2), +e[14].toFixed(2)]; })(),
      rootPos: av ? [+av.root.position.x.toFixed(2), +av.root.position.y.toFixed(2), +av.root.position.z.toFixed(2)] : null,
      vrmOff: av?.vrm ? [+av.vrm.scene.position.x.toFixed(2), +av.vrm.scene.position.y.toFixed(2), +av.vrm.scene.position.z.toFixed(2)] : null,
    });
    console.log('[xr:rec]', rec); tee(`[xr:rec] ${rec}`);
    if (CURL_PROBE) { const cp = curlProbeTake(); if (Object.keys(cp).length) tee(`[xr:curl] raw jitter peak/mean/n per finger: ${JSON.stringify(cp)}`); }
  }
}
let recAt = 0;

// Compile the whole scene for the eyes, not the frustum: three's walk culls by camera, so a prop behind you would
// compile at its first in-session draw (hundreds of ms each, after the curtain).
async function compileEverything(cam) {
  const culled = []; scene.traverse((o) => { if (o.isMesh && o.frustumCulled) { culled.push(o); o.frustumCulled = false; } });
  try { await renderer.compileAsync(scene, cam, scene); }
  finally { for (const o of culled) o.frustumCulled = true; }
}
let xrWarmed = false, headsetHere = false;
function warmXRPipelines() {
  if (xrWarmed || !(XR_BOOT || headsetHere) || presenting || !getSelf()?.vrm) return;
  xrWarmed = true;
  warm('xr pipelines', async () => {
    if (presenting) { tee('[xr] pipeline pre-warm skipped: a session started first (the entry compile warms the eyes)'); return; }
    const t0 = performance.now();
    let ran = false;
    try { await withXREyes(renderer, (eyes) => { ran = true; return compileEverything(eyes); }); }
    catch (e) { report('xr pipeline warm', e); }
    tee(ran ? `[xr] pipelines pre-warmed for the eyes in ${(performance.now() - t0).toFixed(0)} ms (entry should now show programs≈0)`
      : '[xr] pipeline pre-warm skipped: the session started during setSession (the entry compile warms the eyes)');
  }, { p: P_AMBIENT });
}
export async function initXR() {
  bindGrabPresenting(() => presenting);
  if (!navigator.xr) return;
  let supported = false;
  try { supported = await navigator.xr.isSessionSupported('immersive-vr'); }
  catch (e) { report('xr support probe', e); }
  if (!supported) return;
  // never write the headset-seen pref here: isSessionSupported is true with any XR runtime, headset or not
  headsetHere = true;
  if (renderer.backend?.isWebGLBackend) globalThis.__xrDualWarm = installDualWarm({ THREE, renderer, camera, presenting: () => presenting });

  slots[0] ??= makeHand(0); slots[1] ??= makeHand(1);
  hands.left ??= slots[0]; hands.right ??= slots[1];
  warm('xr hands', async (alive) => {
    const dots = [hands.left?.dot, hands.right?.dot].filter(Boolean);
    for (const d of dots) { d.visible = true; setSurfaceDotKind(d, 'click'); d.userData.parts.rim.visible = d.userData.parts.core.visible = true; }
    const meshes = []; rig.traverse((o) => { if (o.isMesh) meshes.push(o); });
    try { for (const m of meshes) { m.frustumCulled = false; try { await renderer.compileAsync(m, camera, scene); } catch { } alive(); } }
    finally { for (const d of dots) { setSurfaceDotKind(d, 'dot'); if (d.parent === rig) d.visible = false; } }
  }, { p: P_AMBIENT });

  { let tries = 0; const iv = setInterval(() => { warmXRPipelines(); if (xrWarmed || ++tries > 240) clearInterval(iv); }, 500); }
  registerXrGlyph({
    // core.js picks the backend that can present (WebGL until Chrome's WebGPU-XR ships unflagged)
    onclick: () => {
      if (presenting) { leaveVR('visor'); return; }
      // just after a leave, a controller trigger IS a click wherever the pointer sits: refuse re-entry for 1.5 s
      if (performance.now() - lastLeaveAt < 1500) { tee('[xr] visor: enter ignored (left VR less than 1.5 s ago)'); return; }
      // ASK FOR THE MIC ON THE FLAT PAGE FIRST, where the browser can show it; a fresh click then enters (vr-mic.js)
      void vrMicPreflight(visorEnter);
    },
    live: () => presenting,
  });
  function visorEnter() {
    if (XR_BOOT) { enterVR(); return; }
    if (!renderer.backend?.isWebGPUBackend) { tee('[xr] visor: enter in place (WebGL, no reload)'); enterVR(); return; }
    tee('[xr] visor: WebGPU backend — asking before the reload onto WebGL');
    confirmCenter({
      title: 'Restart the page for VR?',
      body: "This browser can't show VR from its WebGPU renderer yet, so entering VR reloads the page on WebGL 2. Unsaved typing in panels is lost.",
      ok: 'Restart in VR', cancel: 'Not now',
    }).then((yes) => {
      if (!yes) { tee('[xr] visor: reload declined'); return; }
      toast('restarting on WebGL 2 for VR', 'info', 4000);
      tee('[xr] visor: reload (vr-webgl)');
      const u = new URL(location.href); u.searchParams.set('xr', '1'); u.searchParams.set('why', 'vr-webgl');
      setTimeout(() => { location.href = u; }, 300);
    });
  }
  setXrProbe(() => presenting, {
    yaw: () => camYawWorld(),
    snapYaw: (targetYaw) => {
      if (!presenting || !Number.isFinite(targetYaw)) return;
      rig.rotation.y = wrapPi(rig.rotation.y + wrapPi(targetYaw - camYawWorld()));
      syncRigToBody();
    },
  });
}

export const xrPointerDebug = () => Object.fromEntries(['left', 'right'].map((side) => {
  const h = hands[side], st = sticky[side];
  return [side, h && { laser: { visible: h.laser.visible, len: +h.laser.scale.z.toFixed(4), opacity: +h.laser.userData.opacity.value.toFixed(2), inScene: h.laser.parent === scene },
    held: st && { kind: st.kind, key: typeof st.key === 'string' ? st.key : `${st.key?.tagName?.toLowerCase()}${st.key?.id ? '#' + st.key.id : ''}` },
    ent: entSeen[side], dot: { visible: h.dot.visible, inScene: h.dot.parent === scene, kind: h.dot.userData.kind, pos: h.dot.position.toArray().map((v) => +v.toFixed(4)), diam: +h.dot.scale.x.toFixed(5),
      normal: [0, 0, 1].map((_, i) => +new THREE.Vector3(0, 0, 1).applyQuaternion(h.dot.quaternion).getComponent(i).toFixed(4)) },
    heldEl: st?.kind === 'panel' && typeof st.key !== 'string' ? st.key : null,
    bent: pickState[side].bent, pointerVisibility: xrPrefs.pointerVisibility, dotVisibility: xrPrefs.dotVisibility,
    dwell: { key: typeof dwells[side].key === 'string' || dwells[side].key == null ? dwells[side].key : 'el', since: dwells[side].since, ripe: dwells[side].ripe() } }];
}));

export const xrDebug = () => {
  const ring = radialEntries().map((e) => ({ label: e.label, has: e.has !== false, on: !!e.on?.() }));
  const gp = new THREE.Vector3();
  hands.right?.grip.getWorldPosition(gp);
  return { ring,
    presenting, held: held?.quad?.id ?? null, radialOpen, panelsHidden: xrPanelsHidden(), resizing: resizing ? { hand: resizing.hand, id: resizing.drag.q.id, zone: resizing.drag.z, w: Math.round(resizing.drag.w), h: Math.round(resizing.drag.h) } : null,
    radialSel: radial?.sel ?? null,
    rigYaw: +rig.rotation.y.toFixed(3),
    laserOn: hands.right?.laser.visible ?? false,
    gripWorld: [+gp.x.toFixed(2), +gp.y.toFixed(2), +gp.z.toFixed(2)],
  };
};


function xrVeilShow(on, phase = 'leaving VR') {
  if (!exitVeil) {
    exitVeil = document.createElement('div'); exitVeil.className = 'xr-veil'; exitVeil.setAttribute('aria-live', 'polite');
    const logo = document.querySelector('#splash .sp-logo-wrap');
    if (logo) { const c = logo.cloneNode(true); c.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id')); exitVeil.appendChild(c); }
    for (const [cls, txt] of [['sp-mark', 'eidoverse'], ['sp-mark-sub', 'worlds'], ['sp-phase xr-veil-phase', phase]]) {
      const d = document.createElement('div'); d.className = cls; d.textContent = txt; exitVeil.appendChild(d); }
    document.body.appendChild(exitVeil);
  }
  const ph = exitVeil.querySelector('.xr-veil-phase'); if (ph && ph.textContent !== phase) ph.textContent = phase;
  exitVeil.classList.toggle('on', !!on);
}
function exitVeilShow(on) {
  if (!on && entering) return;
  xrVeilShow(on, (on && exitNote) || 'leaving VR');
  if (!on && exitNote) { toast(exitNote, 'warn', 8000); exitNote = null; }
}

bus.on('xr:state', (on) => { if (!on) { panelPress.left = null; panelPress.right = null; } });
