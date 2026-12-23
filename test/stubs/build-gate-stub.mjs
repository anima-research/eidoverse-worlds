// build-gate-test substitutes this for everything build.js imports. build.js
// does real work AT IMPORT — `new THREE.Raycaster()`, `new THREE.Plane(new
// THREE.Vector3(...))`, claimEscape(), three addEventListeners and two bus.on
// registrations — so every one of those has to be constructible here or the
// module throws before a single assertion runs.
class V3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; return this; }
  setFromMatrixPosition() { return this; }
  copy(v) { if (v) { this.x = v.x; this.y = v.y; this.z = v.z; } return this; }
  add(v) { if (v) { this.x += v.x; this.y += v.y; this.z += v.z; } return this; }
  sub(v) { if (v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; } return this; }
  addScaledVector(v, s) { if (v) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; } return this; }
  applyQuaternion() { return this; } applyMatrix4() { return this; } transformDirection() { return this; } project() { return this; }
  normalize() { return this; } length() { return Math.hypot(this.x, this.y, this.z); }
  distanceTo(v) { return v ? Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z) : 0; }
  equals(v) { return !!v && this.x === v.x && this.y === v.y && this.z === v.z; }
  toArray() { return [this.x, this.y, this.z]; }
  clone() { return new V3(this.x, this.y, this.z); }
}
class Obj3 {
  constructor() { this.position = new V3(); this.rotation = { y: 0, x: 0, z: 0 }; this.scale = new V3(1, 1, 1); this.quaternion = { x: 0, y: 0, z: 0, w: 1, clone() { return { ...this }; }, copy(q) { Object.assign(this, q); return this; }, toArray() { return [this.x, this.y, this.z, this.w]; } }; this.userData = {}; this.children = []; this.parent = null; this.visible = true; this.matrixWorld = { decompose() {}, elements: [] }; }
  add(c) { c.parent = this; this.children.push(c); } remove() {} traverse(f) { if (f) f(this); }
  updateMatrixWorld() {} updateWorldMatrix() {} getWorldPosition(out = new V3()) { return out.copy(this.position); } lookAt() {} removeFromParent() {}
}
export let rayHits = [];
export const setRayHits = (h) => { rayHits = h; };
// EVERY class build.js and socket-edit.js construct at import (socketedit adds its
// own Vector3 and two Matrix4s): each has to be constructible or nothing loads.
export const THREE = {
  Vector3: V3,
  Group: Obj3,
  Mesh: class extends Obj3 { constructor() { super(); this.geometry = { dispose() {} }; this.material = { dispose() {} }; } },
  Object3D: Obj3,
  Box3: class { constructor() { this.min = new V3(); this.max = new V3(); this._o = null; } setFromObject(o) { this._o = o; return this; } getSize() { return new V3(); } getCenter(out = new V3()) { return out.copy(this._o?.position ?? new V3()); } isEmpty() { return !!this._o?.userData.loading && !this.at; } setFromCenterAndSize(at) { this.at = at.toArray(); return this; } },
  // build.js's selection outline: outline.box.setFromObject(obj) + .visible + .userData
  Box3Helper: class extends Obj3 { constructor(box) { super(); this.box = box ?? { setFromObject() {} }; this.geometry = { dispose() {} }; this.material = { dispose() {} }; } },
  Plane: class { constructor() {} setFromNormalAndCoplanarPoint() { return this; } },
  Raycaster: class { constructor() { this.ray = { intersectPlane: () => null }; } setFromCamera() {} intersectObjects() { return rayHits; } intersectObject() { return []; } },
  Quaternion: class { constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; } setFromRotationMatrix() { return this; } setFromAxisAngle() { return this; } copy(q) { Object.assign(this, q); return this; } clone() { return new THREE.Quaternion(this.x, this.y, this.z, this.w); } premultiply() { return this; } multiply() { return this; } invert() { return this; } toArray() { return [this.x, this.y, this.z, this.w]; } },
  Euler: class { setFromQuaternion() { return { x: 0, y: 0, z: 0 }; } },
  Matrix4: class { constructor() {} identity() { return this; } copy() { return this; } invert() { return this; } multiply() { return this; } multiplyMatrices() { return this; } makeRotationY() { return this; } decompose() {} extractRotation() { return this; } },
  ConeGeometry: class { constructor() {} dispose() {} },
  OctahedronGeometry: class { constructor() {} dispose() {} },
  MeshBasicMaterial: class { constructor() {} dispose() {} },
  MathUtils: { degToRad: (d) => d * Math.PI / 180, radToDeg: (r) => r * 180 / Math.PI, clamp: (v, a, b) => Math.min(b, Math.max(a, v)) },
};
export const scene = new Obj3();
export const camera = { position: new V3(), quaternion: {} };
const canvasHandlers = new Map();
export const canvas = {
  addEventListener(t, f) { (canvasHandlers.get(t) ?? canvasHandlers.set(t, []).get(t)).push(f); },
  removeEventListener() {},
  dispatch(t, e) { for (const f of canvasHandlers.get(t) ?? []) f(e); },
  style: {},
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
};

const handlers = new Map();
export const CONFIG = { params: new URLSearchParams('') };   // base.js's CONFIG: chat/catalog/audiopanel read it (sockets merge 10-14)
export const bus = {
  on(t, f) { (handlers.get(t) ?? handlers.set(t, []).get(t)).push(f); },
  emit(t, p) { for (const f of handlers.get(t) ?? []) f(p); },
};
export const report = () => {};

export const loadGLB = async () => new THREE.Object3D();
export const libLabels = new Map();
export const modelName = (m) => String(m ?? "").split("/").pop().replace(/\.[a-z0-9]+$/i, "") || "thing";   // assets.js modelName (address fix 10-16)
export const shapeLightGizmo = (m, L) => { m.material?.color?.set?.(L.color); };
export const dropLightGizmo = (m) => { m.parent?.remove(m); };
export const makeLightGizmo = () => new THREE.Object3D();

// world.js also exports findPart, which socket-edit.js imports: build.js pulls in
// socketedit, so that module has to be remapped too or the REAL socketedit loads
// and demands a symbol this stub never had.
export const findPart = () => null;
export const entities = new Map();
export const entityMeta = new Map();
export const comps = new Map();   // the suite's driver: what componentMapOf answers
export const componentMapOf = (id) => comps.get(id) ?? null;
export const drawnBagOf = componentMapOf;
export const sendDragged = () => {};
export const objectRoots = new Map();
export const objectOfId = (id) => objectRoots.get(id) ?? id;   // world.js: maps parts to their object-root when set
export const objectNameOf = (id) => String(id);
export const drawnModelOf = () => null;
export function* bags() { yield* comps; }
export const metaOf = (id) => entityMeta.get(id) ?? null;
export const editHolds = new Map();
export const onEditHold = () => {};
export const isEditHeld = (id) => editHolds.has(id);
export const reindexCollider = () => {};
export const heightAt = () => 0;

// THE ONE THAT MATTERS: the gate reads net.myRights. Left undeclared, exactly
// as the real net.js leaves it before a snapshot.
export const net = {};
export const sendDrag = () => {};
export const dragsOf = () => 0;   // net.js: drag poses sent per thing (edit/writes.js, a lock question that waited)
export const dragsSnapshot = () => new Map();   // net.js: every thing's count at once (edit/writes.js)

export const myState = { pos: [0, 0, 0], yaw: 0 };
export const mouse = new V3();
export const setPointerClaim = () => {};
export const setBuildingProbe = () => {};

export const hints = [];
export const flashHint = (t) => { hints.push(String(t)); };
export const collapseAll = () => {};
export const panelFrame = () => ({ show() {}, hide() {}, visible: false });
export const sceneSelect = () => {};
export const sceneSelected = () => null;   // build.js: Del/X/F act on the inspector's selection
export const sceneDeselect = () => {};   // build.js: Esc / Edit ▸ deselect clear it
export const claimEscape = () => {};

// socket-edit.js — build.js imports ten symbols from it
export const refreshSocketGizmos = () => {};
export const resetSockets = () => {};
export const armSocketPlacement = () => {};
export const socketArmed = () => null;
export const socketSelected = () => null;
export const cancelSocketArm = () => {};
export const deselectSocket = () => {};
export const socketMouseDown = () => false;
export const socketKeyDown = () => false;
export const updateSocketDrag = () => {};

// ---- xr-ask.js (edit/writes.js): a headset is never presenting
export const xrActive = () => false;
export const chooseXR = async () => null;
// ---- realize/structure.js (structure_ui): the cutaway switch, inert
export const setCutaway = () => {};
// ---- net.js / ui.js (edit/writes.js): no replica, no request answered, hints as text
export const replica = { st: null };
export const replicaActive = () => false;
export const requestsSent = [];
export const sendRequest = async (verb, args) => { requestsSent.push({ verb, args }); return { ok: false, refused: { code: 'not-joined', reason: 'not in a world' } }; };
export const toast = (t) => { hints.push(String(t)); };
// ui.js's one status bar (claimStatus/releaseStatus): build.js claims the selection line, edit/writes.js
// claims 'warn' for a refusal. A text claim is a hint the suite reads, as flashHint's are; a node claim (the selection) is not.
export const claimStatus = (id, { content = null } = {}) => { if (content != null) hints.push(String(content)); };
export const releaseStatus = () => {};
export { html } from '../../client/lib/ui/markup.js';
export const foldRecord = (id) => comps.get(id) ?? null;
export const syncSelectOutline = () => new Map(), clearSelectOutline = () => {}, selectOutlineDebug = () => ({ drawn: new Map() });
