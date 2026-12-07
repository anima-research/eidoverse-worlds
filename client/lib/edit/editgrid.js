// editgrid — the builder's grid: faint metre squares on the world's level, fading with distance and with the angle they
// are seen at, and at the origin a short red +X and blue +Z mark. It is an overlay, as an editor's grid is: drawn in build mode only, for this viewer only, never in the
// world's log, and switched off from Viewport ▾ grid. The ground a world is seen on is core.js's (or its terrain).
import { THREE, TSL, scene, camera, renderer } from '../core.js';
import { bus } from '../base.js';
import { flatGroundY } from '../terrain.js';
import { gridLine, axisLine, grazeFade } from '../render/gridnode.js';

export const EDIT_GRID = Object.freeze({ cellM: 1, blockM: 10, reach: 600, fade: [14, 48], line: 0xb8bec8, lineA: 0.075, blockFrom: [25, 70], axisM: 4, x: 0xc9736d, z: 0x6d8fc9, axisA: 0.55 });
const KEY = 'ew-edit-grid';
let wanted = (() => { try { return localStorage.getItem(KEY) !== '0'; } catch { return true; } })();
let building = false, mesh = null, making = null;

function build() {
  const xz = TSL.positionWorld.xz, toEye = TSL.cameraPosition.sub(TSL.positionWorld), far = toEye.length();
  // how far out the eye is: the grid's reach grows with the eye's height, and only from high up do the 10 m lines show
  const up = TSL.abs(toEye.y), out = TSL.max(1, up.div(6));
  const fade = TSL.float(1).sub(TSL.smoothstep(out.mul(EDIT_GRID.fade[0]), out.mul(EDIT_GRID.fade[1]), far)).mul(grazeFade(TSL, toEye.div(far).y));
  const cells = gridLine(TSL, xz.div(EDIT_GRID.cellM), 0.5).mul(EDIT_GRID.lineA);
  const blocks = gridLine(TSL, xz.div(EDIT_GRID.blockM), 0.5).mul(EDIT_GRID.lineA * 1.6).mul(TSL.smoothstep(EDIT_GRID.blockFrom[0], EDIT_GRID.blockFrom[1], up));
  // the axes are a mark at the origin, not lines to the horizon: +X red and +Z blue, a few metres long, thinning out
  const stub = (along) => TSL.smoothstep(-0.02, 0, along).mul(TSL.float(1).sub(TSL.smoothstep(EDIT_GRID.axisM * 0.4, EDIT_GRID.axisM, along)));
  const xAxis = axisLine(TSL, xz.y, 1.5).mul(stub(xz.x)), zAxis = axisLine(TSL, xz.x, 1.5).mul(stub(xz.y));
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide,
    // pulled a pixel's worth towards the eye: over the default ground, and over a floor or a terrain lying at its level,
    // its lines are drawn whole (coplanar meshes otherwise fight for every pixel)
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -8 });
  mat.colorNode = TSL.mix(TSL.mix(TSL.color(EDIT_GRID.line), TSL.color(EDIT_GRID.z), TSL.step(0.01, zAxis)), TSL.color(EDIT_GRID.x), TSL.step(0.01, xAxis));
  mat.opacityNode = TSL.max(TSL.max(cells, blocks).mul(fade), TSL.max(xAxis, zAxis).mul(EDIT_GRID.axisA));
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
