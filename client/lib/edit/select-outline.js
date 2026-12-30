// select-outline.js — the line around what is selected, in play-side inspection and in build mode, drawn on the finished picture
// the way Unity and Unreal do it: the selected things go to an offscreen buffer, and one full-screen quad colours the pixels
// just outside their edge. It never touches the mesh, so a thin plank and a round cup get the same even line.
// Only what you can see counts: where the world is in front of a selected thing, that pixel is not part of it. Two selected
// things keep a line each, the nearer one's drawn over the other. A see-through texture (text, a leaf card) counts as its whole card.
import { THREE, renderer, scene, camera } from '../core.js';
import { renderAside, setBeforeWorld } from '../render/render.js';
import { Fn, If, Discard, float, vec2, vec4, uniform, texture, positionGeometry, positionView, screenUV, viewportDepthTexture, perspectiveDepthToViewZ, cameraNear, cameraFar } from 'three/tsl';

const COLOR = 0x8fe8c8, WIDTH_PX = 3, REST = 0.55;   // the active thing (the first of the selection) is the brighter one
const LAYER = 30, NONE = 99;
const texel = uniform(new THREE.Vector2(1, 1)), inward = uniform(0), size = new THREE.Vector2(), clear = new THREE.Color(), BLACK = new THREE.Color(0);
let meshes = [], drawn = new Map(), order = new Map(), failed = false, quad = null, mask = null, maskMat = null, warm = false;
const customMaskMats = new WeakMap();

function maskMatFor(src) {
  const m = Array.isArray(src) ? src[0] : src;
  const pos = m?.positionNode;
  if (!pos) return maskMat;
  let cm = customMaskMats.get(pos);
  if (!cm) { cm = maskMat.clone(); cm.positionNode = pos; customMaskMats.set(pos, cm); }
  return cm;
}

function build() {
  // Smoothed like the picture's own edges: red is how much of the pixel is the thing (0 to 1), green that times its distance, blue that times its place in the selection (1 for the first).
  mask = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
  maskMat = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, fog: false });
  maskMat.fragmentNode = vec4(1, positionView.z.negate(), uniform(1).onObjectUpdate(({ object }) => order.get(object) ?? 1), 1);
  const world = viewportDepthTexture(), picked = texture(mask.texture);
  // On a sharp screen a step is up to 2 of its pixels: each sample is taken between them, a little nearer than the step (`inward`), and reads both, so a wire one pixel wide is never stepped over.
  const step = (off) => vec2(...off.map((n) => float(n).sub(inward.mul(Math.sign(n)))));
  const at = (off) => { const uv = screenUV.add(step(off).mul(texel)), m = picked.sample(uv), r = m.r.max(0.001); return { uv, cover: m.r, z: m.g.div(r), which: m.b.div(r) }; };
  // How far (in px) a sample at `off` puts this pixel from the edge of the thing there; a partly covered pixel holds the edge itself.
  const reach = (off, here) => { const s = at(off), front = perspectiveDepthToViewZ(world.sample(s.uv).r, cameraNear, cameraFar).negate();
    const seen = s.cover.greaterThan(0.05).and(s.z.lessThan(front.add(s.z.mul(0.01)).add(0.02)));
    const over = here.cover.greaterThan(0.99).and(s.which.sub(here.which).abs().greaterThan(0.01)).and(s.z.lessThan(here.z.mul(0.99).sub(0.01)));   // another selected thing, in front of the one here
    return { which: s.which, over, far: seen.and(here.cover.lessThan(0.99).or(over)).select(step(off).length().add(0.5).sub(s.cover), float(NONE)) }; };
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false });
  m.name = 'select-outline'; m.allowOverride = false;   // the wireframe and flat views override every other material
  m.vertexNode = vec4(positionGeometry.xy, 0, 1);
  m.colorNode = Fn(() => {
    const here = at([0, 0]), open = here.cover.oneMinus().mul(1.5).min(1).toVar();   // the line fills the rest of an edge pixel, and a little over, so no floor shows between
    const d = float(NONE).toVar(), lit = float(1).toVar();   // every pixel in reach, not a ring of them: a ring misses sharp corners between its directions
    for (let x = -WIDTH_PX; x <= WIDTH_PX; x++) for (let y = -WIDTH_PX; y <= WIDTH_PX; y++) {
      if (Math.hypot(x, y) >= WIDTH_PX + 0.5) continue;
      const { far, which, over } = reach([x, y], here);
      If(far.lessThan(d), () => { d.assign(far); lit.assign(which.lessThan(1.01).select(1, REST).mul(over.select(1, open))); });
    }
    const a = float(WIDTH_PX + 0.5).sub(d).clamp(0, 1).mul(lit).toVar();
    Discard(a.lessThan(0.01));
    return vec4(new THREE.Color(COLOR), a);
  })();
  quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m);
  quad.frustumCulled = false; quad.raycast = () => {};
  quad.renderOrder = 98;   // before the name labels (99): copying the depth ends the GPU pass, and on WebGPU a pass that ends inside a label's occlusion query loses the whole frame
  Object.assign(quad.userData, { perfscopeIgnore: true, skyExempt: true });
}

/** Just before the world is drawn: the selected meshes, from the same camera, at the picture's size. */
function drawMask() {
  const first = !warm;
  quad.visible = false;   // until this frame's mask is drawn: a draw that throws leaves no line behind
  if (renderer.xr?.isPresenting) return;
  warm = true;
  if (!meshes.length || failed) { quad.visible = first; return; }   // drawn once with nothing picked: the shader compiles on entering, not on the first pick
  renderer.getDrawingBufferSize(size);
  if (mask.width !== size.x || mask.height !== size.y) mask.setSize(size.x, size.y);
  const ratio = renderer.getPixelRatio(); texel.value.set(1 / size.x, 1 / size.y).multiplyScalar(ratio); inward.value = Math.max(0, 0.5 - 0.5 / ratio);
  const was = { over: scene.overrideMaterial, bg: scene.background, bgNode: scene.backgroundNode, cam: camera.layers.mask, alpha: renderer.getClearAlpha(), on: meshes.map((m) => m.layers.mask), mats: meshes.map((m) => m.material) };
  renderer.getClearColor(clear); renderer.setClearColor(BLACK, 0);
  // Swap each selected mesh's material directly instead of scene.overrideMaterial: three r186 copies transparent/alphaTest/alphaMap
  // from each mesh onto scene.overrideMaterial, mutating a shared override every frame when opaque and transparent meshes mix.
  scene.overrideMaterial = null; scene.background = null; scene.backgroundNode = null;
  camera.layers.set(LAYER); for (let i = 0; i < meshes.length; i++) { meshes[i].layers.enable(LAYER); meshes[i].material = maskMatFor(was.mats[i]); }
  failed = true;
  try { renderAside(scene, camera, mask); failed = false; } finally {
    scene.overrideMaterial = was.over; scene.background = was.bg; scene.backgroundNode = was.bgNode;
    renderer.setClearColor(clear, was.alpha);
    camera.layers.mask = was.cam; meshes.forEach((m, i) => { m.layers.mask = was.on[i]; m.material = was.mats[i]; });
  }
  quad.visible = true;
}

function collectMeshes(root, rootId, out) {
  for (let up = root; up; up = up.parent) if (!up.visible) return;
  const walk = (node) => {
    if (!node || !node.visible) return;
    const ud = node.userData;
    if (ud?.perfscopeIgnore || ud?.emptyMarker || ud?.isGizmo || ud?.emitterOf != null) return;
    if (node !== root && ud?.entityId != null && ud.entityId !== rootId && ud.part !== true) return;
    if (node.isMesh && node.geometry?.attributes?.position && node.material?.visible !== false) out.push(node);
    const kids = node.children;
    if (!kids?.length) return;
    for (let i = 0; i < kids.length; i++) walk(kids[i]);
  };
  walk(root);
}

/** Outline these things (the first one brighter), or none: called every frame while a selection can be shown.
 *  Returns what it draws, id → meshes. The rest have nothing to outline (a light, a sound, still loading, hidden); in a headset, or
 *  when the line failed to draw, that is all of them. The caller marks those another way. */
export function syncSelectOutline(want, entities) {
  meshes = []; drawn = new Map(); order = new Map();
  if (!quad) build();
  if (!quad.parent) { scene.add(quad); setBeforeWorld(drawMask); }
  if (failed || renderer.xr?.isPresenting) return drawn;
  for (const id of want ?? []) {
    const own = []; collectMeshes(entities?.get(id), id, own);
    if (!own.length) continue;
    const place = id === want[0] ? 1 : 2 + drawn.size;
    drawn.set(id, own); for (const m of own) { meshes.push(m); order.set(m, place); }
  }
  return drawn;
}
export function clearSelectOutline() {
  failed = false; meshes = []; drawn = new Map(); order = new Map();
  if (quad?.parent) { quad.removeFromParent(); setBeforeWorld(null); mask.dispose(); }
}
export const selectOutlineDebug = () => ({ drawn, order, shown: !!(quad?.parent && quad.visible) });
