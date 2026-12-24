import { THREE, renderer } from '../core.js';
import { textureAnisotropy } from '../render/anisotropy.js';
import { quadMaterial } from './quad-colour.js';
import { bus } from '../base.js';
import { renderCanvas, hitRegion } from '../edit/field-panels.js';
import { domQuadsEnabled, domQuadsEnter, domQuadsExit, domQuadsPick, domQuadsPress, domQuadsDrag, domQuadsRelease, domQuadsSetShown, domQuadsShown, domQuadShow, domQuadOpen, domQuadsGrab, domQuadRelease, domQuadsAt, domQuadsHideToggle, domQuadsHidden } from './dom-quad.js';

const PX_PER_M = 900;
const W = 0.58;

const registry = [];
let panels = null;
let shown = false;
const _rc = new THREE.Raycaster();
const _m = new THREE.Matrix4();

/** Opt a frame into VR. fields() → edit/field-panels.js field specs (no closures);
 *  dispatch(action, payload) is the frame's own edit function. */
export function registerXRPanel(def) {
  if (!def?.id || typeof def.fields !== 'function' || typeof def.dispatch !== 'function') return false;
  const i = registry.findIndex((d) => d.id === def.id);
  if (i >= 0) registry[i] = def; else registry.push(def);
  return true;
}
export const xrPanelIds = () => registry.map((d) => d.id);

export function makePanel(def, i, n) {
  const canvas = document.createElement('canvas');
  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = textureAnisotropy(renderer, 4);   // 4 at most, under the viewer's dial
  tex.colorSpace = THREE.SRGBColorSpace;   // canvas pixels are sRGB; unmarked they'd be read as linear
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ map: tex, transparent: false }));
  quadMaterial(mesh, renderer);
  const a = (i - (n - 1) / 2) * 0.55;
  mesh.position.set(Math.sin(a) * 0.85, 1.15, -Math.cos(a) * 0.85);
  mesh.rotation.y = -a;
  mesh.userData.noCamCollide = true;
  return { mesh, canvas, tex, regions: [], def, stale: true };
}

function repaint(p) {
  p.regions = renderCanvas(p.canvas, p.def.fields(), { width: Math.round(W * PX_PER_M), title: p.def.title ?? p.def.id, theme: p.def.theme ?? null });
  p.mesh.scale.set(W, W * (p.canvas.height / p.canvas.width), 1);
  p.tex.needsUpdate = true;
}

let repaintQueued = false;
function repaintAll() {
  if (!panels || repaintQueued) return;
  repaintQueued = true;
  requestAnimationFrame(() => {
    repaintQueued = false;
    if (panels) panels.forEach((p) => { if (p.mesh.visible) repaint(p); else p.stale = true; });
  });
}
const showPanel = (p, on) => { if (on && p.stale) { p.stale = false; repaint(p); } p.mesh.visible = on; };

let kept = null;
let unsubs = [];
const PANEL_EVENTS = [['entity', repaintAll], ['comp', repaintAll], ['presence', repaintAll], ['xr:panels', () => togglePanels()], ['xr:repaint', repaintAll]];
const disposePanel = (p) => { p.mesh.removeFromParent(); p.tex.dispose(); p.mesh.geometry.dispose(); p.mesh.material.dispose(); };

export function xrPanelsEnter(rig) {
  unsubs.forEach((u) => u());
  unsubs = (domQuadsEnabled() ? PANEL_EVENTS.filter(([ev]) => ev === 'xr:panels') : PANEL_EVENTS).map(([ev, fn]) => bus.on(ev, fn));
  if (domQuadsEnabled()) return domQuadsEnter(rig);
  const same = kept && kept.length === registry.length && kept.every((p, i) => p.def === registry[i]);
  if (!same) { kept?.forEach(disposePanel); kept = registry.map((def, i) => makePanel(def, i, registry.length)); }
  panels = kept;
  for (const p of panels) { rig.add(p.mesh); p.stale = true; showPanel(p, shown); }
}

export function xrPanelsExit(rig) {
  unsubs.forEach((u) => u()); unsubs = [];
  if (domQuadsEnabled()) return domQuadsExit(rig);
  if (!panels) return;
  for (const p of panels) p.mesh.removeFromParent();
  panels = null;
}

function togglePanels() {
  if (domQuadsEnabled()) { shown = !domQuadsShown(); return domQuadsSetShown(shown); }
  shown = !(panels ?? []).some((p) => p.mesh.visible);
  for (const p of panels ?? []) showPanel(p, shown);
}

/** One quad by id (what a ring slot does). `on` null toggles. */
export function showXRPanel(id, on = null) {
  if (domQuadsEnabled()) return domQuadShow(id, on);
  const p = panels?.find((q) => q.def.id === id);
  if (!p) return false;
  showPanel(p, on == null ? !p.mesh.visible : !!on);
  shown = (panels ?? []).some((q) => q.mesh.visible);
  return p.mesh.visible;
}
export const xrPanelHas = (id) => registry.some((d) => d.id === id);
let canvasStash = null;
export function xrPanelsHideToggle() {
  if (domQuadsEnabled()) return domQuadsHideToggle();
  if (canvasStash) { for (const p of canvasStash) showPanel(p, true); canvasStash = null; shown = (panels ?? []).some((p) => p.mesh.visible); return false; }
  const open = (panels ?? []).filter((p) => p.mesh.visible); if (!open.length) return false;
  canvasStash = open; for (const p of open) showPanel(p, false); shown = false; return true;
}
export const xrPanelsHidden = () => (domQuadsEnabled() ? domQuadsHidden() : !!canvasStash);
export const xrPanelsShown = () => (domQuadsEnabled() ? domQuadsShown() : (panels ?? []).some((p) => p.mesh.visible));
export const xrPanelOpen = (id) => (domQuadsEnabled() ? domQuadOpen(id) : !!panels?.find((q) => q.def.id === id)?.mesh.visible);

/** Laser test against the panels: hit distance (for laser length) or null. When `click`, resolves the region and
 *  fires the panel's dispatcher. */
export function xrPanelsPick(handRay, click = false) {
  if (domQuadsEnabled()) return domQuadsPick(handRay, click);
  if (!panels || !shown) return null;
  _m.identity().extractRotation(handRay.matrixWorld);
  _rc.ray.origin.setFromMatrixPosition(handRay.matrixWorld);
  _rc.ray.direction.set(0, 0, -1).applyMatrix4(_m);
  _rc.far = 3;
  const hit = _rc.intersectObjects(panels.filter((p) => p.mesh.visible).map((p) => p.mesh), false)[0];   // a raycast ignores visibility
  if (!hit) return null;
  if (click && hit.uv) {
    const p = panels.find((q) => q.mesh === hit.object);
    const r = hitRegion(p.regions, p.canvas, hit.uv.x, 1 - hit.uv.y);
    if (r) { p.def.dispatch(r.action, r.payload); repaintAll(); }
  }
  return hit.distance;
}

/** What the laser is on: {dist, point, normal, mesh, id, control} or null — `control` is the interactive thing under the
 *  hit (an element on the DOM quads; a hit region's key on the canvas quads), or null on background. The stickiness
 *  holds the laser on a control; a grip on one does not grab. */
export function xrPanelsAt(handRay) {
  if (domQuadsEnabled()) return domQuadsAt(handRay);
  if (!panels || !shown) return null;
  _m.identity().extractRotation(handRay.matrixWorld);
  _rc.ray.origin.setFromMatrixPosition(handRay.matrixWorld);
  _rc.ray.direction.set(0, 0, -1).applyMatrix4(_m);
  _rc.far = 3;
  const hit = _rc.intersectObjects(panels.filter((p) => p.mesh.visible).map((p) => p.mesh), false)[0];
  if (!hit) return null;
  const p = panels.find((q) => q.mesh === hit.object);
  const r = hit.uv ? hitRegion(p.regions, p.canvas, hit.uv.x, 1 - hit.uv.y) : null;
  const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(hit.object.getWorldQuaternion(new THREE.Quaternion()));
  if (normal.dot(_rc.ray.direction) > 0) normal.negate();
  return { dist: hit.distance, point: hit.point, normal, mesh: hit.object, id: p.def.id, control: r ? `${p.def.id}:${r.action}:${JSON.stringify(r.payload ?? null)}` : null };
}

/** Trigger down: {dist, press} or null. On the DOM quads a press on a non-interactive spot becomes drag-to-scroll
 *  (dom-quad.js); the canvas quads click at once, as before. */
export function xrPanelsPress(handRay) {
  if (domQuadsEnabled()) return domQuadsPress(handRay);
  const dist = xrPanelsPick(handRay, true);
  return dist == null ? null : { dist, press: null };
}
export const xrPanelsDrag = (handRay, press) => domQuadsDrag(handRay, press);
export const xrPanelsReleasePress = (press, cancel = false) => domQuadsRelease(press, cancel);

/** The panel under the laser as a grabbable, {id, mesh} or null; null over a control: only a panel's background or
 *  title grabs. */
export function xrPanelsGrab(handRay) {
  if (domQuadsEnabled()) return domQuadsGrab(handRay);
  const at = xrPanelsAt(handRay);
  if (!at || at.control) return null;
  const p = panels.find((q) => q.mesh === at.mesh);
  return p ? { id: p.def.id, mesh: p.mesh } : null;
}
export const xrPanelRelease = (q, rig) => domQuadRelease(q, rig);

export const xrPanelsDebug = () => ({
  dispatch: (id, k, v) => registry.find((d) => d.id === id)?.dispatch(k, v),
  fields: Object.fromEntries(registry.map((d) => [d.id, d.fields().map((f) => f.k ?? f.t)])),
  registered: xrPanelIds(), live: panels?.length ?? 0, kept: kept?.length ?? 0, shown,
  regions: panels?.map((p) => ({ id: p.def.id, n: p.regions.length, w: p.canvas.width, h: p.canvas.height })) ?? [],
});
