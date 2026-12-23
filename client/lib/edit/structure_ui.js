import * as OP from '../../../shared/requests.js';
import { sendOps } from './writes.js';
import { flashHint } from '../ui/ui.js';
import { THREE, canvas, camera, scene } from '../core.js';
import { markHelper } from '../render/layers.js';
import { bus, report } from '../base.js';
import { state } from '../state.js';
import { planStructure, localizePoint, GRID_DEFAULTS } from '../../../shared/structure.js';
import { setCutaway } from '../realize/structure.js';
import {
  emptyStructure, pickEdge, pickCell, addWall, removeWall, setAperture,
  drawRoom, eraseRoom, setTile, pickWalledEdge,
} from '../../../shared/structure-edit.js';

const TOOLS = [
  ['room', 'room', 'drag a rectangle: floor and walls right round it', 'square'],
  ['wall', 'wall', 'click an edge — or the middle of a cell for a diagonal', 'brickWall'],
  ['door', 'door', 'click a wall', 'doorOpen'],
  ['window', 'window', 'click a wall', 'appWindow'],
  ['floor', 'floor', 'click a cell', 'grid3x3'],
  ['erase', 'erase', 'drag to clear floor; shared walls survive', 'eraser'],
];

let tool = null;
let editing = null;
let dragFrom = null;
let dragOn = null;
let selectedId = null;
let ghost = null;

const buildings = () => Object.entries(state.st.entities ?? {})
  .filter(([, e]) => e?.structure)
  .map(([id, e]) => ({ id, ent: e, data: e.structure }));

const floorOf = (g) => (Number.isFinite(g?.levels?.[0]?.y) ? g.levels[0].y : 0) + (Number.isFinite(g?.slabT) ? g.slabT : GRID_DEFAULTS.slabT);

function hitGrid(ev, b) {
  const r = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((ev.clientX - r.left) / r.width) * 2 - 1,
    -((ev.clientY - r.top) / r.height) * 2 + 1);
  const ray = new THREE.Raycaster();
  // camera.matrixWorld is only refreshed during render: a pick in the same tick as a camera move would use the old one
  camera.updateMatrixWorld();
  ray.setFromCamera(ndc, camera);
  const y = (b.ent.pos?.[1] ?? 0) + floorOf(b.data);
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -y);
  const hit = new THREE.Vector3();
  if (!ray.ray.intersectPlane(plane, hit)) return null;
  const [lx, , lz] = localizePoint(b.ent, hit.x, hit.y, hit.z);
  return { lx, lz, world: hit };
}

const PAD = 3;
function onFootprint(b, at) {
  const t = b.data?.tile ?? GRID_DEFAULTS.tile;
  let x0 = 0, x1 = 1, z0 = 0, z1 = 1;
  for (const [tx, tz] of b.data?.levels?.[0]?.tiles ?? []) { x0 = Math.min(x0, tx); x1 = Math.max(x1, tx + 1); z0 = Math.min(z0, tz); z1 = Math.max(z1, tz + 1); }
  return at.lx >= (x0 - PAD) * t && at.lx <= (x1 + PAD) * t && at.lz >= (z0 - PAD) * t && at.lz <= (z1 + PAD) * t;
}
function target(ev = null) {
  const all = buildings();
  const sel = all.find((b) => b.id === selectedId); if (sel) return sel;
  if (ev) {
    let best = null, bd = Infinity;
    for (const b of all) { const at = hitGrid(ev, b); if (!at || !onFootprint(b, at)) continue;
      const p = b.ent.pos ?? [0, 0, 0]; const d = Math.hypot(at.world.x - p[0], at.world.z - p[2]); if (d < bd) { bd = d; best = b; } }
    if (best) return best;
  }
  return all.find((b) => b.id === editing) ?? (all.length === 1 ? all[0] : null);
}

function apply(b, at, commit, upTo = null) {
  const g = b.data;
  const cell = pickCell(g, at.lx, at.lz);
  let next = null;
  switch (tool) {
    case 'room': next = drawRoom(g, upTo ?? cell, cell); break;
    case 'erase': next = eraseRoom(g, upTo ?? cell, cell); break;
    case 'floor': next = setTile(g, cell); break;
    case 'wall': {
      const e = pickEdge(g, at.lx, at.lz);
      next = e ? addWall(g, e) : null; break;
    }
    case 'door':
    case 'window': {
      const e = pickWalledEdge(g, at.lx, at.lz);
      next = e ? setAperture(g, e, tool) : null; break;
    }
    default: return;
  }
  if (!next) return;
  if (commit) {
    editing = b.id;
    sendOps([OP.set(b.id, 'structure', next)], { what: `the building ${b.id}` });
    setTimeout(refreshGrid, 60);
  } else {
    showGhost(b, next);
  }
}

function showGhost(b, next) {
  clearGhost();
  try {
    const plan = planStructure(next);
    const geoms = [];
    for (const sw of plan.levels[0]?.sweeps ?? []) {
      if (!sw.positions.length) continue;
      const g2 = new THREE.BufferGeometry();
      g2.setAttribute('position', new THREE.Float32BufferAttribute(sw.positions, 3));
      g2.setIndex(sw.indices);
      geoms.push(g2);
    }
    if (!geoms.length) return;
    ghost = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({
      color: 0x66ddff, transparent: true, opacity: 0.28,
      depthWrite: false, side: THREE.DoubleSide,
    });
    for (const g2 of geoms) ghost.add(new THREE.Mesh(g2, mat));
    ghost.position.set(...(b.ent.pos ?? [0, 0, 0]));
    ghost.rotation.y = b.ent.yaw ?? 0;
    scene.add(markHelper(ghost));
  } catch (e) { report('structure ghost', e); }
}

function clearGhost() {
  if (!ghost) return;
  scene.remove(ghost);
  for (const m of ghost.children) m.geometry?.dispose();
  ghost.children[0]?.material?.dispose();
  ghost = null;
}

function aimPoint(ev) {
  if (ev && typeof document !== 'undefined' && document.elementFromPoint?.(ev.clientX, ev.clientY) === canvas) return ev;
  const cs = getComputedStyle(document.body);
  const left = parseFloat(cs.getPropertyValue('--edit-left-edge')) || 0;
  const right = document.body.classList.contains('edit-workspace') ? (parseFloat(cs.getPropertyValue('--edit-right-w')) || 0) : 0;
  return { clientX: left + (innerWidth - left - right) / 2, clientY: 40 + (innerHeight - 40) * 0.7 };
}

/** Start a new building where the pointer is (or, from a panel, on the ground in view). */
export function newBuilding(ev) {
  const at = aimPoint(ev);
  const r = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((at.clientX - r.left) / r.width) * 2 - 1,
    -((at.clientY - r.top) / r.height) * 2 + 1);
  const ray = new THREE.Raycaster();
  camera.updateMatrixWorld();
  ray.setFromCamera(ndc, camera);
  const hit = new THREE.Vector3();
  if (!ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit)) return;
  sendOps([OP.create('$house', { model: 'eidoverse/assets/models/crate_large_red.glb', transform: { pos: [Math.round(hit.x), 0, Math.round(hit.z)] },
    components: { structure: emptyStructure() } })], { what: 'a new building', expect: false }).then((r) => {
    const id = r?.ids?.$house; if (id) { editing = id; selectedId = id; }
    setTimeout(refreshGrid, 120); });
}

// ---- pointer ----------------------------------------------------------------
// mousedown, not pointerdown: build.js picks off mouse events, and synthetic PointerEvents never reach it

function onDown(ev) {
  if (!active || !tool || ev.button !== 0) return;
  const b = target(ev);
  if (!b) { if (buildings().length) { ev.preventDefault(); ev.stopPropagation(); flashHint('which building? select it first (Hierarchy, or click it), or click on its floor', 4000); } return; }
  const at = hitGrid(ev, b);
  if (!at) return;
  ev.preventDefault(); ev.stopPropagation();
  if (tool === 'room' || tool === 'erase') { dragFrom = pickCell(b.data, at.lx, at.lz); dragOn = b.id; return; }
  apply(b, at, true);
}

const strokeTarget = (ev) => (dragOn ? buildings().find((b) => b.id === dragOn) ?? null : target(ev));

function onMove(ev) {
  if (!active || !tool) return;
  const b = strokeTarget(ev);
  if (!b) { clearGhost(); return; }
  const at = hitGrid(ev, b);
  if (!at) { clearGhost(); return; }
  apply(b, at, false, dragFrom);
}

function onUp(ev) {
  if (!active || !tool || !dragFrom) return;
  const b = strokeTarget(ev);
  const at = b && hitGrid(ev, b);
  if (b && at) apply(b, at, true, dragFrom);
  dragFrom = null; dragOn = null;
  clearGhost();
}

/** Which tool is live, for tests and for anything that wants to drive it. */
export const currentTool = () => tool;
export const structureTools = () => TOOLS.map(([k, label, hint, icon]) => ({ k, label, hint, icon }));
export function setTool(t) {
  tool = TOOLS.some(([k]) => k === t) ? t : null;
  if (!tool) { dragFrom = null; dragOn = null; clearGhost(); }
  bus.emit('structure-tool', { tool });
  return tool;
}

let gridHelp = null;

function refreshGrid() {
  if (gridHelp) { scene.remove(gridHelp); gridHelp.geometry.dispose(); gridHelp.material.dispose(); gridHelp = null; }
  const b = target();
  if (!active || !b) return;
  const g = b.data ?? {};
  const t = g.tile ?? GRID_DEFAULTS.tile;
  const lv = g.levels?.[0] ?? {};
  let x0 = 0, x1 = 1, z0 = 0, z1 = 1;
  for (const [tx, tz] of lv.tiles ?? []) {
    x0 = Math.min(x0, tx); x1 = Math.max(x1, tx + 1);
    z0 = Math.min(z0, tz); z1 = Math.max(z1, tz + 1);
  }
  x0 -= PAD; z0 -= PAD; x1 += PAD; z1 += PAD;
  const pts = [];
  const y = floorOf(g) + 0.012;
  for (let x = x0; x <= x1; x++) pts.push(x * t, y, z0 * t, x * t, y, z1 * t);
  for (let z = z0; z <= z1; z++) pts.push(x0 * t, y, z * t, x1 * t, y, z * t);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  gridHelp = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
    color: 0x4fb3d9, transparent: true, opacity: 0.22, depthWrite: false,
  }));
  gridHelp.position.set(...(b.ent.pos ?? [0, 0, 0]));
  gridHelp.rotation.y = b.ent.yaw ?? 0;
  scene.add(markHelper(gridHelp));
}

let active = false;

export function setStructureMode(on) {
  if (active === on) return active;
  active = !!on;
  if (!active) { setTool(null); clearGhost(); }
  setCutaway(active);
  refreshGrid();
  return active;
}
export const isStructureMode = () => active;
/** For probes: the building the tools would edit by selection alone. */
export const structureSelection = () => selectedId;

export function initStructureUI() {
  canvas.addEventListener('mousedown', onDown, true);
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  bus.on('world-reset', () => { editing = null; selectedId = null; clearGhost(); refreshGrid(); });
  bus.on('selection', ({ ids, kind }) => { selectedId = kind === 'things' ? ids[0] ?? null : null; if (active) refreshGrid(); });
  bus.on('build-mode', (on) => setStructureMode(on));
  bus.on('entity', (ev) => { if (active && ev?.kind !== 'collider') refreshGrid(); });

  return true;
}
