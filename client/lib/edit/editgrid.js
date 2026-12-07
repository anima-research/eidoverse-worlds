// editgrid — the builder's grid: metre squares on the world's level, a heavier line every ten, the X axis red and the Z
// axis blue. It is an overlay, as an editor's grid is: drawn in build mode only, for this viewer only, never in the
// world's log, and switched off from Viewport ▾ grid. The ground a world is seen on is core.js's (or its terrain).
import { THREE, TSL, scene, camera, renderer } from '../core.js';
import { bus } from '../base.js';
import { flatGroundY } from '../terrain.js';
import { gridLine, axisLine } from '../render/gridnode.js';

export const EDIT_GRID = Object.freeze({ cellM: 1, blockM: 10, reach: 2000, fade: [50, 140], line: 0xe6ebf2, x: 0xe0564f, z: 0x4f86e0 });
const KEY = 'ew-edit-grid';
let wanted = (() => { try { return localStorage.getItem(KEY) !== '0'; } catch { return true; } })();
let building = false, mesh = null, making = null;

function build() {
  const xz = TSL.positionWorld.xz, far = TSL.positionWorld.distance(TSL.cameraPosition);
  const cells = gridLine(TSL, xz.div(EDIT_GRID.cellM), 0.5).mul(0.16);
  const blocks = gridLine(TSL, xz.div(EDIT_GRID.blockM), 1).mul(0.42);
  const xAxis = axisLine(TSL, xz.y, 1.5), zAxis = axisLine(TSL, xz.x, 1.5);   // the X axis is the line z = 0
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide,
    // pulled a pixel's worth towards the eye: over the default ground, and over a floor or a terrain lying at its level,
    // its lines are drawn whole (coplanar meshes otherwise fight for every pixel)
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -8 });
  mat.colorNode = TSL.mix(TSL.mix(TSL.color(EDIT_GRID.line), TSL.color(EDIT_GRID.z), zAxis), TSL.color(EDIT_GRID.x), xAxis);
  mat.opacityNode = TSL.max(TSL.max(cells, blocks), TSL.max(xAxis, zAxis).mul(0.9)).mul(TSL.float(1).sub(TSL.smoothstep(EDIT_GRID.fade[0], EDIT_GRID.fade[1], far)));
  const m = new THREE.Mesh(new THREE.PlaneGeometry(EDIT_GRID.reach, EDIT_GRID.reach).rotateX(-Math.PI / 2), mat);
  m.name = 'edit-grid'; m.renderOrder = 2; m.frustumCulled = false; m.raycast = () => {};
  m.userData = { noPick: true, isGizmo: true, skyExempt: true, noCamCollide: true, perfscopeIgnore: true };
  return m;
}

function refresh() {
  const show = wanted && building;
  if (!show) { if (mesh) mesh.visible = false; return; }
  if (mesh) { mesh.position.y = flatGroundY(); mesh.visible = true; return; }
  if (making) return;
  const m = build();
  // its pipeline is compiled before it enters the scene: a material first met by a frame compiles inside that frame
  making = Promise.resolve(renderer.compileAsync?.(m, camera, scene)).catch(() => {}).then(() => { making = null; mesh = m; m.visible = false; scene.add(m); refresh(); });
}

export const editGridWanted = () => wanted;
/** Viewport ▾ grid: this viewer's choice, kept on this device. */
export function setEditGridShown(on) { wanted = !!on; try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* private mode */ } refresh(); }
/** What is drawn now: {shown, y} (the test seam; `ready` resolves when a grid being made has entered the scene). */
export const editGridShown = () => ({ shown: !!mesh?.visible, y: mesh ? mesh.position.y : null, inScene: !!mesh && mesh.parent === scene, ready: making ?? Promise.resolve() });

export function initEditGrid() {
  bus.on('build-mode', (on) => { building = !!on; refresh(); });
  bus.on('ground-changed', refresh);
}
