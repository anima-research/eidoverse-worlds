// select-outline.js — the line around what is selected, in play-side inspection and in build mode, drawn on the finished picture
// the way Unity and Unreal do it: the selected things go to an offscreen buffer, and one full-screen quad colours the pixels
// just outside their edge. It never touches the mesh, so a thin plank and a round cup get the same even line.
// Only what you can see counts: where the world is in front of a selected thing, that pixel is not part of it.
import { THREE, renderer, scene, camera } from '../core.js';
import { renderAside, setBeforeWorld } from '../render/render.js';
import { Fn, If, Discard, float, vec2, vec4, uniform, texture, positionGeometry, positionView, screenUV, viewportDepthTexture, perspectiveDepthToViewZ, cameraNear, cameraFar } from 'three/tsl';

const COLOR = 0x8fe8c8, WIDTH_PX = 3, REST = 0.55;   // the first thing picked is the brighter one
const LAYER = 30, NONE = 99;
const texel = uniform(new THREE.Vector2(1, 1)), size = new THREE.Vector2(), clear = new THREE.Color(), BLACK = new THREE.Color(0);
let meshes = [], drawn = new Map(), first = new Set(), quad = null, mask = null, maskMat = null, warm = false;

function build() {
  // Smoothed like the picture's own edges: red is how much of the pixel is the thing (0 to 1), green that times its distance, blue that times its brightness.
  mask = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
  maskMat = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, fog: false });
  maskMat.fragmentNode = vec4(1, positionView.z.negate(), uniform(1).onObjectUpdate(({ object }) => (first.has(object) ? 1 : REST)), 1);
  const world = viewportDepthTexture(), picked = texture(mask.texture);
  // How far (in px) a sample at `off` puts this pixel from the thing's edge; a partly covered pixel holds the edge itself.
  const reach = (off) => { const uv = screenUV.add(vec2(off[0], off[1]).mul(texel)), m = picked.sample(uv), z = m.g.div(m.r.max(0.001));
    const front = perspectiveDepthToViewZ(world.sample(uv).r, cameraNear, cameraFar).negate();
    return { bright: m.b.div(m.r.max(0.001)), far: m.r.greaterThan(0.05).and(z.lessThan(front.add(z.mul(0.01)).add(0.02))).select(float(Math.hypot(...off) + 0.5).sub(m.r), float(NONE)) }; };
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false });
  m.name = 'select-outline';
  m.vertexNode = vec4(positionGeometry.xy, 0, 1);
  m.colorNode = Fn(() => {
    const open = picked.sample(screenUV).r.oneMinus().mul(1.5).min(1).toVar();   // the line fills the rest of an edge pixel, and a little over, so no floor shows between
    Discard(open.lessThan(0.01));
    const d = float(NONE).toVar(), lit = float(1).toVar();   // every pixel in reach, not a ring of them: a ring misses sharp corners between its directions
    for (let x = -WIDTH_PX; x <= WIDTH_PX; x++) for (let y = -WIDTH_PX; y <= WIDTH_PX; y++) {
      if (Math.hypot(x, y) >= WIDTH_PX + 0.5) continue;
      const { far, bright } = reach([x, y]);
      If(far.lessThan(d), () => { d.assign(far); lit.assign(bright); });
    }
    const a = float(WIDTH_PX + 0.5).sub(d).clamp(0, 1).mul(open).mul(lit).toVar();
    Discard(a.lessThan(0.01));
    return vec4(new THREE.Color(COLOR), a);
  })();
  quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m);
  quad.frustumCulled = false; quad.raycast = () => {};
  quad.renderOrder = 98;   // before the name labels (99): copying the depth ends the GPU pass, and on WebGPU a pass that ends inside a label's occlusion query loses the whole frame
  Object.assign(quad.userData, { perfscopeIgnore: true, noCamCollide: true, noDrawBatch: true });
}

/** Just before the world is drawn: the selected meshes, from the same camera, at the picture's size. */
function drawMask() {
  quad.visible = !warm && !renderer.xr?.isPresenting;   // drawn once with nothing picked: the shader compiles on entering, not on the first pick
  if (renderer.xr?.isPresenting) return;
  warm = true;
  if (!meshes.length) return;
  renderer.getDrawingBufferSize(size);
  if (mask.width !== size.x || mask.height !== size.y) mask.setSize(size.x, size.y);
  texel.value.set(1 / size.x, 1 / size.y).multiplyScalar(renderer.getPixelRatio());
  const was = { over: scene.overrideMaterial, bg: scene.background, bgNode: scene.backgroundNode, cam: camera.layers.mask, alpha: renderer.getClearAlpha(), on: meshes.map((m) => m.layers.mask) };
  renderer.getClearColor(clear); renderer.setClearColor(BLACK, 0);
  scene.overrideMaterial = maskMat; scene.background = null; scene.backgroundNode = null;
  camera.layers.set(LAYER); for (const m of meshes) m.layers.enable(LAYER);
  try { renderAside(scene, camera, mask); } finally {
    scene.overrideMaterial = was.over; scene.background = was.bg; scene.backgroundNode = was.bgNode;
    renderer.setClearColor(clear, was.alpha);
    camera.layers.mask = was.cam; meshes.forEach((m, i) => { m.layers.mask = was.on[i]; });
  }
  quad.visible = true;
}

function collectMeshes(root, rootId, out) {
  if (!root || !root.visible) return;
  const walk = (node) => {
    if (!node || !node.visible) return;
    const ud = node.userData;
    if (ud?.perfscopeIgnore || ud?.emptyMarker || ud?.isGizmo || ud?.emitterOf != null) return;
    if (node !== root && ud?.entityId != null && ud.entityId !== rootId && ud.part !== true) return;
    if ((node.isMesh || node.isSkinnedMesh) && node.geometry?.attributes?.position) out.push(node);
    const kids = node.children;
    if (!kids?.length) return;
    for (let i = 0; i < kids.length; i++) walk(kids[i]);
  };
  walk(root);
}

/** Outline these things (the first one brighter), or none: called every frame while a selection can be shown.
 *  Returns what it draws, id → meshes. The rest have nothing to outline (a light, a sound, still loading), and in a headset that is
 *  all of them: the caller marks those another way. */
export function syncSelectOutline(want, entities) {
  meshes = []; drawn = new Map(); first = new Set();
  if (!quad) build();
  if (!quad.parent) { scene.add(quad); setBeforeWorld(drawMask); }
  if (renderer.xr?.isPresenting) return drawn;
  for (const id of want ?? []) {
    const own = []; collectMeshes(entities?.get(id), id, own);
    if (!own.length) continue;
    drawn.set(id, own); for (const m of own) meshes.push(m);
    if (id === want[0]) first = new Set(own);
  }
  return drawn;
}
export function clearSelectOutline() {
  meshes = []; drawn = new Map(); first = new Set();
  if (quad?.parent) { quad.removeFromParent(); setBeforeWorld(null); }
}
export const selectOutlineDebug = () => ({ drawn, first, meshes: meshes.length, shown: !!(quad?.parent && quad.visible) });
