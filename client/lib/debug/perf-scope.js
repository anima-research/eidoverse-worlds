import { PERF_THRESHOLDS, TIER_NAMES, TIER_COLORS, rankOf } from '../../../shared/perf-rank.js';
import { THREE, scene, camera, renderer, canvas } from '../core.js';
import { Fn, If, Discard, float, vec2, vec3, vec4, uniform, texture, positionGeometry, positionView, screenUV, viewportDepthTexture, perspectiveDepthToViewZ, cameraNear, cameraFar } from 'three/tsl';
import { entities, metaOf } from '../world.js';
import * as icons from '../ui/icons.js';
import { modelWord } from '../../../shared/eido.js';
import { escapeHtml as esc } from '../ui/markup.js';
import { drawnLayers } from '../render/shader-prewarm.js';
import { renderAside, setBeforeWorld } from '../render/render.js';
import { warm, within, asIf, P_IDLE } from '../render/warm-queue.js';
import { nextFrame } from '../render/load-work.js';
const fsvg = (name, size) => (typeof icons.fsvg === 'function' ? icons.fsvg(name, size) : '');


export const TIERS = TIER_COLORS;

const T = PERF_THRESHOLDS;

function matCost(m) {
  let c = 0;
  const n = m.type || '';
  if (/Physical|Node.*physical/i.test(n)) c = 4;
  else if (/Standard/i.test(n)) c = 3;
  else if (/Phong|Matcap/i.test(n)) c = 2;
  else if (/Lambert|Toon/i.test(n)) c = 1;
  else if (/NodeMaterial/i.test(n)) c = 3;
  if (m.transparent) c += 1;
  if (m.transmission > 0) c += 2;
  return Math.min(4, c);
}

const bppOf = (tex) => {
  const f = tex.format, t = tex.type;
  if (t === THREE.FloatType) return 16;
  if (t === THREE.HalfFloatType) return 8;
  return f === THREE.RedFormat ? 1 : f === THREE.RGFormat ? 2 : 4;
};

function texBytes(tex) {
  const img = tex.image;
  if (!img) return 0;
  const mipSum = (mips) => mips.reduce((s, m) => s + (m.data?.byteLength ?? 0), 0);
  if (tex.isCompressedTexture) {
    // cube / array compressed textures keep their mip chains per face
    if (Array.isArray(img)) return img.reduce((s, f) => s + (Array.isArray(f?.mipmaps) ? mipSum(f.mipmaps) : 0), 0);
    if (Array.isArray(tex.mipmaps) && tex.mipmaps.length) return mipSum(tex.mipmaps);
  }
  if (Array.isArray(img)) {
    const f = img[0];
    if (!f) return 0;
    const w = f.width || f.videoWidth || 0, h = f.height || f.videoHeight || 0;
    return Math.round(w * h * bppOf(tex) * img.length * (tex.generateMipmaps ? 4 / 3 : 1));
  }
  // `||`, not `??`: a <video> has width 0, not undefined
  const w = img.width || img.videoWidth || 0, h = img.height || img.videoHeight || 0;
  const hasMips = (Array.isArray(tex.mipmaps) && tex.mipmaps.length > 1) ||
                  (tex.generateMipmaps && tex.minFilter !== THREE.NearestFilter && tex.minFilter !== THREE.LinearFilter);
  return Math.round(w * h * bppOf(tex) * (hasMips ? 4 / 3 : 1));
}

let subjects = new Map();
let meshOwner = new WeakMap();
let visibleMeshes = [];

function forget() {
  subjects = new Map();
  meshOwner = new WeakMap();
  visibleMeshes = [];
}

function freshRec(key, kind, label) {
  return { key, kind, label, tris: 0, verts: 0, draws: 0, meshes: 0,
    bones: 0, morphs: 0, instances: 0, alpha: 0, attrBytes: 0,
    mats: new Set(), texs: new Set(), texBytes: 0, meshList: [],
    rank: 0, worst: '' };
}

function accumulate(rec, o, vis) {
  const g = o.geometry;
  const inst = o.isInstancedMesh ? o.count : 1;
  const idx = g?.index ? g.index.count : (g?.attributes?.position?.count ?? 0);
  const mats = Array.isArray(o.material) ? o.material : [o.material];
  if (vis) {
    rec.tris += Math.round(idx / 3) * inst;
    rec.verts += (g?.attributes?.position?.count ?? 0) * inst;
    rec.instances += inst > 1 ? inst : 0;
    rec.draws += Math.max(1, g?.groups?.length || mats.length);
  }
  rec.meshes += 1;
  for (const m of mats) {
    if (!m) continue;
    rec.mats.add(m);
    if (m.transparent) rec.alpha += 1;
    const seen = (t) => { if (t?.isTexture && !rec.texs.has(t)) { rec.texs.add(t); rec.texBytes += texBytes(t); } };
    for (const v of Object.values(m)) seen(v);
    if (m.uniforms) for (const u of Object.values(m.uniforms)) seen(u?.value);
  }
  if (g?.attributes) for (const a of Object.values(g.attributes)) rec.attrBytes += a.array?.byteLength ?? 0;
  if (o.isSkinnedMesh && o.skeleton) rec.bones = Math.max(rec.bones, o.skeleton.bones.length);
  if (g?.morphAttributes?.position) rec.morphs = Math.max(rec.morphs, g.morphAttributes.position.length);
}

function collect() {
  const nodeToId = new Map();
  for (const [id, node] of entities) nodeToId.set(node, id);

  forget();
  const worldRec = freshRec('~world', 'fabric', 'world fabric (terrain · sky · grass …)');

  scene.traverse((o) => {
    if (!o.isMesh && !o.isSkinnedMesh) return;
    if (o.userData?.perfscopeIgnore) return;

    let rec = null, vis = true;
    for (let p = o; p; p = p.parent) {
      if (!p.visible) vis = false;
      if (rec) continue;
      const id = nodeToId.get(p);
      if (id !== undefined) {
        rec = subjects.get(`e:${id}`);
        if (!rec) {
          const meta = metaOf(id);
          rec = freshRec(`e:${id}`, 'entity', id + (meta?.model ? `  (${modelWord(meta.model)})` : ''));
          subjects.set(rec.key, rec);
        }
        continue;
      }
      if (p.userData?.who) {
        const who = p.userData.who;
        rec = subjects.get(`p:${who}`);
        if (!rec) { rec = freshRec(`p:${who}`, 'person', who); subjects.set(rec.key, rec); }
      }
    }
    if (!rec) { rec = worldRec; if (!subjects.has(rec.key)) subjects.set(rec.key, rec); }

    accumulate(rec, o, vis);
    rec.meshList.push(o);
    meshOwner.set(o, rec.key);
    if (vis) visibleMeshes.push(o);
  });

  for (const rec of subjects.values()) finalize(rec);
  return subjects;
}

function finalize(rec) {
  Object.assign(rec, rankOf({ tris: rec.tris, draws: rec.draws, texMB: rec.texBytes / 1e6, bones: rec.bones, mats: rec.mats.size, alpha: rec.alpha }));
  rec.matCost = Math.max(0, ...[...rec.mats].map(matCost));
  return rec;
}

export const MODES = {
  off:      { label: 'off', tier: null },
  rank:     { label: 'overall rank (worst wins)', tier: (r) => r.rank },
  tris:     { label: 'triangles', tier: (r) => r.tiers.tris },
  draws:    { label: 'draw calls', tier: (r) => r.tiers.draws },
  tex:      { label: 'texture memory (est)', tier: (r) => r.tiers.texMB },
  mat:      { label: 'material cost (proxy)', tier: (r) => r.matCost },
  bones:    { label: 'skinning / bones', tier: (r) => r.tiers.bones },
  alpha:    { label: 'transparency', tier: (r) => r.tiers.alpha },
};

let mode = 'off';
let solidOn = false;
export function setSolid(on) {
  solidOn = !!on;
  veilAlpha.value = solidOn ? 1.0 : VEIL_OPACITY;
  if (mode !== 'off') applyTint();
  onSolidChange?.();
}
export const isSolid = () => solidOn;
let onSolidChange = null;
const VEIL_OPACITY = 0.25;
const MASK_LAYER = 29, NONE = 99, OUTLINE_PX = 2, OUTLINE_HOT_PX = 4, WARM_SLICE_MS = 4, MAKE_MS = 10000;
const TIER_RGB = TIERS.map((c) => new THREE.Color(c));
const ALONE = { frustumCulled: false, visible: true };
const texel = uniform(new THREE.Vector2(1, 1)), inward = uniform(0), veilAlpha = uniform(VEIL_OPACITY), hotId = uniform(0);
const size = new THREE.Vector2(), clearColor = new THREE.Color(), BLACK = new THREE.Color(0);

const idOf = new Map();
const tierOfMesh = new Map();
const keyToId = new Map();
let nextSubjId = 1;
const warmedMeshes = new WeakSet();
let activeMeshes = new Set();
let readyMeshes = [];
let warmGen = 0;

let quad = null, mask = null, maskMat = null, pickedNode = null, maskWarm = false, maskFailed = false;
const customMaskMats = new WeakMap();
const posNodeIds = new WeakMap();
let nextPosNodeId = 1;
function maskMatFor(srcMat) {
  const pn = Array.isArray(srcMat) ? null : (srcMat?.positionNode?.isNode ? srcMat.positionNode : null);
  if (!pn) return maskMat;
  let m = customMaskMats.get(pn);
  if (!m) {
    m = maskMat.clone();
    m.positionNode = pn;
    m.name = 'perfscope-mask-pos';
    customMaskMats.set(pn, m);
  }
  return m;
}
function posNodeKey(srcMat) {
  const pn = Array.isArray(srcMat) ? null : (srcMat?.positionNode?.isNode ? srcMat.positionNode : null);
  if (!pn) return '';
  let id = posNodeIds.get(pn);
  if (!id) { id = nextPosNodeId++; posNodeIds.set(pn, id); }
  return `:PN${id}`;
}
const outlines = new Set();
let outlinesOn = false;
const _box = new THREE.Box3();
const _meshBox = new THREE.Box3();
const _v = new THREE.Vector3();

function tierColorNode(t) {
  const c = vec3(TIER_RGB[4].r, TIER_RGB[4].g, TIER_RGB[4].b).toVar();
  If(t.lessThan(4.5), () => { c.assign(vec3(TIER_RGB[3].r, TIER_RGB[3].g, TIER_RGB[3].b)); });
  If(t.lessThan(3.5), () => { c.assign(vec3(TIER_RGB[2].r, TIER_RGB[2].g, TIER_RGB[2].b)); });
  If(t.lessThan(2.5), () => { c.assign(vec3(TIER_RGB[1].r, TIER_RGB[1].g, TIER_RGB[1].b)); });
  If(t.lessThan(1.5), () => { c.assign(vec3(TIER_RGB[0].r, TIER_RGB[0].g, TIER_RGB[0].b)); });
  return c;
}

function ensureMaskPass() {
  if (!mask) {
    mask = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    if (pickedNode) pickedNode.value = mask.texture;
  }
  if (quad) return;
  maskMat = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, fog: false, forceSinglePass: true });
  maskMat.name = 'perfscope-mask';
  maskMat.fragmentNode = vec4(
    1,
    positionView.z.negate(),
    uniform(0).onObjectUpdate(({ object }) => idOf.get(object) ?? 0),
    uniform(0).onObjectUpdate(({ object }) => tierOfMesh.get(object) ?? 0),
  );
  const world = viewportDepthTexture();
  pickedNode = texture(mask.texture);
  const step = (off) => vec2(...off.map((n) => float(n).sub(inward.mul(Math.sign(n)))));
  const at = (off) => {
    const uv = screenUV.add(step(off).mul(texel)), m = pickedNode.sample(uv), r = m.r.max(0.001);
    return { uv, cover: m.r, z: m.g.div(r), id: m.b.div(r), tier: m.a.div(r) };
  };
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false });
  m.name = 'perfscope-quad';
  m.allowOverride = false;
  m.vertexNode = vec4(positionGeometry.xy, 0, 1);
  m.colorNode = Fn(() => {
    const here = at([0, 0]);
    const front = perspectiveDepthToViewZ(world.sample(here.uv).r, cameraNear, cameraFar).negate();
    const hereSeen = here.cover.greaterThan(0.05).and(here.z.lessThan(front.add(here.z.mul(0.01)).add(0.02)));
    const edgeA = float(0).toVar();
    const edgeTier = float(0).toVar();
    const bestD = float(NONE).toVar();
    for (let x = -OUTLINE_HOT_PX; x <= OUTLINE_HOT_PX; x++) for (let y = -OUTLINE_HOT_PX; y <= OUTLINE_HOT_PX; y++) {
      if (x === 0 && y === 0) continue;
      const distPx = Math.hypot(x, y);
      if (distPx >= OUTLINE_HOT_PX + 0.5) continue;
      const s = at([x, y]);
      const sFront = perspectiveDepthToViewZ(world.sample(s.uv).r, cameraNear, cameraFar).negate();
      const sSeen = s.cover.greaterThan(0.05).and(s.z.lessThan(sFront.add(s.z.mul(0.01)).add(0.02)));
      const diffSubj = hereSeen.not().or(s.id.sub(here.id).abs().greaterThan(0.5).and(s.z.lessThan(here.z.mul(0.99).sub(0.01))));
      const isHot = hotId.greaterThan(0.5).and(s.id.sub(hotId).abs().lessThan(0.5));
      const wPx = isHot.select(float(OUTLINE_HOT_PX), float(OUTLINE_PX));
      const d = float(distPx).add(0.5).sub(s.cover);
      If(sSeen.and(diffSubj).and(d.lessThan(wPx.add(0.5))).and(d.lessThan(bestD)), () => {
        bestD.assign(d);
        edgeA.assign(wPx.add(0.5).sub(d).clamp(0, 1));
        edgeTier.assign(s.tier);
      });
    }
    const outCol = vec3(0, 0, 0).toVar();
    const outA = float(0).toVar();
    If(edgeA.greaterThan(0.01), () => {
      outCol.assign(tierColorNode(edgeTier));
      outA.assign(edgeA);
    }).ElseIf(hereSeen, () => {
      outCol.assign(tierColorNode(here.tier));
      outA.assign(veilAlpha);
    }).Else(() => {
      Discard();
    });
    return vec4(outCol, outA);
  })();
  quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m);
  quad.frustumCulled = false;
  quad.raycast = () => {};
  quad.renderOrder = 97;   // before select-outline (98) and name labels (99)
  Object.assign(quad.userData, { perfscopeIgnore: true, skyExempt: true });
}

/** Just before the world is drawn: render the compiled perf-lens meshes into the offscreen mask with one overrideMaterial. */
function drawPerfMask() {
  const first = !maskWarm;
  if (!quad) return;
  quad.visible = false;
  if (renderer.xr?.isPresenting) return;
  maskWarm = true;
  if (!readyMeshes.length || maskFailed || !mask) { quad.visible = first; return; }
  renderer.getDrawingBufferSize(size);
  if (mask.width !== size.x || mask.height !== size.y) mask.setSize(size.x, size.y);
  const ratio = renderer.getPixelRatio();
  texel.value.set(1 / size.x, 1 / size.y).multiplyScalar(ratio);
  inward.value = Math.max(0, 0.5 - 0.5 / ratio);
  const drawList = readyMeshes.filter((m) => m.parent);
  if (!drawList.length) return;
  const was = { bg: scene.background, bgNode: scene.backgroundNode, cam: camera.layers.mask, alpha: renderer.getClearAlpha(), on: drawList.map((m) => m.layers.mask), mat: drawList.map((m) => m.material) };
  renderer.getClearColor(clearColor);
  renderer.setClearColor(BLACK, 0);
  scene.background = null;
  scene.backgroundNode = null;
  camera.layers.set(MASK_LAYER);
  for (const m of drawList) { m.layers.enable(MASK_LAYER); m.material = maskMatFor(m.material); }
  maskFailed = true;
  try { renderAside(scene, camera, mask); maskFailed = false; } finally {
    scene.background = was.bg;
    scene.backgroundNode = was.bgNode;
    renderer.setClearColor(clearColor, was.alpha);
    camera.layers.mask = was.cam;
    drawList.forEach((m, i) => { m.layers.mask = was.on[i]; m.material = was.mat[i]; });
  }
  quad.visible = true;
}

function meshWorldBox(mesh, out) {
  out.makeEmpty();
  if (mesh.isSkinnedMesh && mesh.skeleton?.bones?.length) {
    for (const b of mesh.skeleton.bones) out.expandByPoint(_v.setFromMatrixPosition(b.matrixWorld));
    if (!out.isEmpty()) { out.expandByScalar(0.2); return true; }
  }
  if (mesh.isInstancedMesh) {
    if (!mesh.boundingBox) mesh.computeBoundingBox();
    if (mesh.boundingBox && !mesh.boundingBox.isEmpty()) { out.copy(mesh.boundingBox).applyMatrix4(mesh.matrixWorld); return true; }
  }
  const g = mesh.geometry;
  if (!g) return false;
  if (!g.boundingBox) g.computeBoundingBox();
  if (!g.boundingBox || g.boundingBox.isEmpty()) return false;
  out.copy(g.boundingBox).applyMatrix4(mesh.matrixWorld);
  return true;
}

let hotKey = null;
function setEmphasis(rec) {
  const next = rec?.key ?? null;
  if (next === hotKey) return;
  hotKey = next;
  hotId.value = hotKey ? (keyToId.get(hotKey) ?? 0) : 0;
}

function applyTint() {
  clearOutlines();
  ensureMaskPass();
  if (!quad.parent) { scene.add(quad); setBeforeWorld(drawPerfMask, 'perfscope'); }
  veilAlpha.value = solidOn ? 1.0 : VEIL_OPACITY;
  const keep = new Set();
  const toWarm = [];
  const nextReady = [];
  const sync = !!(globalThis.__syncGate || typeof renderer.compileAsync !== 'function');
  for (const rec of subjects.values()) {
    const t = Math.min(4, MODES[mode].tier?.(rec) ?? 0);
    const fabric = rec.kind === 'fabric';
    if (fabric && !solidOn) continue;
    let sid = keyToId.get(rec.key);
    if (!sid) { sid = nextSubjId++; keyToId.set(rec.key, sid); }
    if (outlinesOn) _box.makeEmpty();
    for (const mesh of rec.meshList) {
      if (!mesh.parent) continue;
      keep.add(mesh);
      idOf.set(mesh, sid);
      tierOfMesh.set(mesh, t + 1);
      if (sync || warmedMeshes.has(mesh)) {
        warmedMeshes.add(mesh);
        nextReady.push(mesh);
      } else {
        toWarm.push(mesh);
      }
      if (outlinesOn && meshWorldBox(mesh, _meshBox)) _box.union(_meshBox);
    }
    if (outlinesOn && !_box.isEmpty()) {
      const o = new THREE.Box3Helper(_box.clone(), new THREE.Color(TIERS[t]));
      o.userData.perfscopeIgnore = true;
      o.userData.isDebug = o.userData.overlay = true;
      outlines.add(o);
      scene.add(o);
    }
  }
  for (const mesh of [...idOf.keys()]) if (!keep.has(mesh)) { idOf.delete(mesh); tierOfMesh.delete(mesh); }
  activeMeshes = keep;
  readyMeshes = nextReady;
  hotId.value = hotKey ? (keyToId.get(hotKey) ?? 0) : 0;
  if (toWarm.length) {
    const gen = ++warmGen;
    const camPos = camera.getWorldPosition(new THREE.Vector3());
    const distSq = (m) => {
      if (!meshWorldBox(m, _meshBox)) return Infinity;
      const cx = (_meshBox.min.x + _meshBox.max.x) * 0.5 - camPos.x;
      const cy = (_meshBox.min.y + _meshBox.max.y) * 0.5 - camPos.y;
      const cz = (_meshBox.min.z + _meshBox.max.z) * 0.5 - camPos.z;
      return cx * cx + cy * cy + cz * cz;
    };
    toWarm.sort((a, b) => distSq(a) - distSq(b));
    const maskKeyOf = (m) => {
      const g = m.geometry, attrs = g?.attributes ? Object.keys(g.attributes).sort().join(',') : '';
      const sk = m.isSkinnedMesh ? `S${m.skeleton?.bones?.length ?? 0}` : m.isInstancedMesh ? 'I' : 'M';
      const mp = g?.morphAttributes?.position?.length ?? 0;
      const mc = mp ? `P${mp}x${g.attributes?.position?.count ?? 0}` : '';
      return `${sk}:${mc}:${attrs}${posNodeKey(m.material)}`;
    };
    const groups = [];
    const byKey = new Map();
    for (const mesh of toWarm) {
      const k = maskKeyOf(mesh);
      let g = byKey.get(k);
      if (!g) { g = { rep: mesh, list: [] }; byKey.set(k, g); groups.push(g); }
      g.list.push(mesh);
    }
    const MAX_IN_FLIGHT = 8;
    void warm('perf mask', async () => {
      const inFlight = new Set();
      let idx = 0, t0 = performance.now();
      const finish = (list) => {
        if (warmGen !== gen || mode === 'off') return;
        for (const m of list) {
          warmedMeshes.add(m);
          if (activeMeshes.has(m) && m.parent && !readyMeshes.includes(m)) readyMeshes.push(m);
        }
      };
      while (idx < groups.length || inFlight.size > 0) {
        if (warmGen !== gen || mode === 'off') return;
        while (idx < groups.length && inFlight.size < MAX_IN_FLIGHT) {
          if (warmGen !== gen || mode === 'off') return;
          const g = groups[idx++];
          const rep = g.list.find((m) => activeMeshes.has(m) && m.parent);
          if (!rep) continue;
          const mat = maskMatFor(rep.material);
          const prevRt = renderer.getRenderTarget();
          let made;
          renderer.setRenderTarget(mask);
          try { made = asIf(rep, { ...ALONE, material: mat }, () => renderer.compileAsync(rep, camera, scene)); }
          finally { renderer.setRenderTarget(prevRt); }
          const p = within(MAKE_MS, made).end.catch(() => {}).then(() => { inFlight.delete(p); finish(g.list); });
          inFlight.add(p);
          if (performance.now() - t0 >= WARM_SLICE_MS) { await nextFrame(); t0 = performance.now(); }
        }
        if (inFlight.size > 0) { await Promise.race(inFlight); t0 = performance.now(); }
      }
    }, { p: P_IDLE });
  }
}

function clearOutlines() {
  for (const o of outlines) { scene.remove(o); o.dispose?.(); }
  outlines.clear();
}
function clearTint() {
  warmGen++;
  activeMeshes.clear();
  readyMeshes = [];
  idOf.clear();
  tierOfMesh.clear();
  keyToId.clear();
  nextSubjId = 1;
  hotId.value = 0;
  maskFailed = false;
  if (quad?.parent) { quad.removeFromParent(); setBeforeWorld(null, 'perfscope'); }
  if (mask) { mask.dispose(); mask = null; }
  clearOutlines();
}
export const perfScopeDebug = () => ({ readyMeshes, activeCount: activeMeshes.size, idOf, tierOfMesh, hotId: hotId.value, veilAlpha: veilAlpha.value, quad, maskMat, shown: !!(quad?.parent && quad.visible) });

let timer = null, idleRelease = null;
function syncCycle() {
  clearTimeout(timer); timer = null;
  clearTimeout(idleRelease); idleRelease = null;
  if (!loupeOn && mode === 'off') { forget(); paintTable(); return; }
  const cycle = () => {
    collect();
    if (mode !== 'off') applyTint();
    paintTable();
    refreshPinned();
    timer = setTimeout(cycle, 3000);
  };
  cycle();
}
export function setMode(next) {
  mode = next in MODES ? next : 'off';
  if (mode === 'off') clearTint();
  syncCycle();
  onModeChange?.();
}
export const activeMode = () => mode;
let onModeChange = null;

const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let loupeEl = null, loupeOn = false, pinned = null, pinnedHtml = '', lastCast = 0;

const fmtB = (b) => (b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`);
const TIER_SHORT = ['great', 'good', 'ok', 'poor', 'bad'];
const badge = (t, txt, chunky, title = '') => `<b class="ps-badge${chunky ? ' ps-badge-lg' : ''}" style="background:${TIERS[Math.min(4, t)]}"${title ? ` title="${esc(title)}"` : ''}>${txt}</b>`;

function loupeHtml(rec) {
  const texRows = [...rec.texs]
    .map((t) => ({ t, b: texBytes(t) }))
    .sort((a, b) => b.b - a.b).slice(0, 4)
    .map(({ t, b }) => `<div class="pl-texd">${t.image?.width ?? '?'}×${t.image?.height ?? '?'}${t.isCompressedTexture ? '' : ' <em title="uncompressed — sits in VRAM at full size; a compressed (KTX2) version costs ~4-8× less">raw</em>'}</div><div class="pl-texb">${fmtB(b)}</div>`)
    .join('');
  const lensMode = mode === 'off' ? 'rank' : mode;
  const lensLabel = { rank: 'overall', tris: 'triangles', draws: 'draw calls',
    tex: 'texture memory', mat: 'material cost', bones: 'bones',
    alpha: 'transparency' }[lensMode] ?? 'overall';
  const lensMetric = (r) => lensMode === 'rank' ? r.rank
    : lensMode === 'tris' ? r.tris : lensMode === 'draws' ? r.draws
    : lensMode === 'tex' ? r.texBytes : lensMode === 'mat' ? r.matCost
    : lensMode === 'bones' ? r.bones : lensMode === 'alpha' ? r.alpha : r.rank;
  const ordered = [...subjects.values()]
    .sort((a, b) => lensMode === 'rank'
      ? b.rank - a.rank || b.tris - a.tris
      : lensMetric(b) - lensMetric(a));
  const pos = ordered.indexOf(rec) + 1, total = ordered.length;
  const rankStr = total > 1 && pos > 0 ? `#${pos} of ${total}` : '';
  const boundsTip = (label, key) => {
    const th = T[key]; if (!th) return '';
    const u = key === 'texMB' ? ' MB' : '';
    const parts = TIER_SHORT.map((name, i) =>
      i < th.length ? `${name} ≤${th[i].toLocaleString()}${u}` : `${name} >${th[th.length - 1].toLocaleString()}${u}`);
    return `${label}\n${parts.join('\n')}`;
  };
  const LABEL_TIP = {
    triangles: 'geometry the GPU rasterizes each frame; high counts tax vertex processing & fill',
    'draw calls': 'estimated, not measured: one per geometry group (or per material when ungrouped); three may merge some, so the GPU can see fewer. High counts are CPU-bound overhead — often the true bottleneck',
    materials: 'distinct material instances; more = more state changes & draw calls',
    textures: 'number of distinct texture images this subject references',
    'tex VRAM': 'estimated GPU memory the textures occupy (w·h·bpp ×1.33 mips); compressed textures use their real mip payloads',
    geometry: 'estimated CPU/GPU bytes of vertex attribute buffers (position, normal, uv…)',
    bones: 'skeleton size; every bone is a per-frame matrix the skinning shader applies',
    'morph targets': 'blend-shape channels; each adds vertex data & per-frame blending',
    instances: 'instanced copies drawn in one call — cheap multiplicity (good)',
    'transparent mats': 'alpha/transmission materials; cause overdraw & back-to-front sorting cost',
    meshes: 'mesh objects rolled into this subject',
  };
  const row = (label, val, tier, key) =>
    `<div class="pll" title="${esc(LABEL_TIP[label] || label)}">${label}</div><div class="plv">${val}</div>${
      tier == null ? '<div></div>' : `<div class="plp" title="${esc(boundsTip(label, key))}">${badge(tier, TIER_SHORT[Math.min(4, tier)], true)}</div>`}`;
  const rows = [
    row('triangles', rec.tris.toLocaleString(), rec.tiers.tris, 'tris'),
    row('draw calls', `≈${rec.draws}`, rec.tiers.draws, 'draws'),
    row('materials', rec.mats.size, rec.tiers.mats, 'mats'),
    row('textures', rec.texs.size, null),
    texRows ? `<div class="pl-texwrap">${texRows}</div>` : '',
    row('tex VRAM', fmtB(rec.texBytes), rec.tiers.texMB, 'texMB'),
    row('geometry', fmtB(rec.attrBytes), null),
    rec.bones ? row('bones', rec.bones, rec.tiers.bones, 'bones') : '',
    rec.morphs ? row('morph targets', rec.morphs, null) : '',
    rec.instances ? row('instances', rec.instances.toLocaleString(), null) : '',
    rec.alpha ? row('transparent mats', rec.alpha, rec.tiers.alpha, 'alpha') : '',
    row('meshes', rec.meshes, null),
  ].join('');
  const worstLabel = { tris: 'triangles', draws: 'draw calls', texMB: 'texture VRAM',
    bones: 'bones', mats: 'materials', alpha: 'transparency' }[rec.worst] || rec.worst;
  const why = `overall = worst category wins (VRChat model)\nthis object's ${TIER_NAMES[rec.rank]} rank is set by ${worstLabel}\nfix the red/orange rows to raise it`;
  const lensTip = { rank: 'overall rank — worst category wins (VRChat model)',
    tris: 'triangle count — GPU vertex/geometry load', draws: 'draw calls — CPU→GPU submit overhead, often the real cost',
    tex: 'texture memory — estimated VRAM the images occupy', mat: 'material cost — a categorical shader-complexity proxy',
    bones: 'skinning — bone count driving per-frame skeletal transforms', alpha: 'transparency — overdraw & sort cost from alpha materials' }[lensMode] ?? '';
  const paren = rec.label.indexOf('  (');
  const nameOnly = paren > 0 ? rec.label.slice(0, paren) : rec.label;
  const libOnly = paren > 0 ? rec.label.slice(paren + 3).replace(/\)$/, '') : '';
  const wbr = (t) => esc(t)
    .replace(/([_./:\-])/g, '$1<wbr>')
    .replace(/([a-z0-9])([A-Z])/g, '$1<wbr>$2');
  const nameHtml = wbr(nameOnly);
  const libHtml = libOnly ? `<span class="pl-lib" title="${esc(libOnly)}">${wbr(libOnly)}</span>` : '';
  return `
  <div class="pl-head">
    <div class="pl-verdict">
      <span title="${esc(why)}" class="pl-rank">${badge(rec.rank, TIER_NAMES[rec.rank], true, why)}</span>
      <div class="pl-verdictsub">
        <span class="pl-mode" title="${esc(lensTip)}">${lensLabel}</span>
        ${rankStr ? `<span class="pl-rankrow" title="this object's position among all ${total} subjects in the scene, ranked by the active lens">${rankStr}</span>` : ''}
      </div>
    </div>
    <b class="pl-name" title="${esc(nameOnly)}">${nameHtml}</b>${libHtml}
  </div>
  <div class="pl-grid">${rows}</div>
  <div class="pl-foot" title="${pinned ? 'click anywhere in the scene to unpin this card' : 'click an object to pin its card so you can hover its rows for detail'}">${pinned ? 'click elsewhere to unpin' : 'click to pin'}</div>`;
}

function castAt(ev) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const rigid = [], skinned = [];
  for (const m of visibleMeshes) (m.isSkinnedMesh ? skinned : rigid).push(m);
  const hits = rigid.length ? ray.intersectObjects(rigid, false) : [];
  const nRigid = hits.length;
  for (const m of skinned) {
    if (!(drawnLayers(m) & ray.layers.mask)) continue;
    if (!meshWorldBox(m, _meshBox) || _meshBox.containsPoint(ray.ray.origin)) continue;
    const pt = ray.ray.intersectBox(_meshBox, _v);
    if (!pt) continue;
    const d = ray.ray.origin.distanceTo(pt);
    if (d >= ray.near && d <= ray.far) hits.push({ distance: d, object: m });
  }
  if (hits.length > nRigid && hits.length > 1) hits.sort((a, b) => a.distance - b.distance);
  for (const h of hits) {
    let root = h.object, shown = true;
    for (; root.parent; root = root.parent) if (!root.visible) shown = false;
    if (root !== scene || !shown || !root.visible) continue;
    let key = null;
    for (let p = h.object; p && !key; p = p.parent) key = meshOwner.get(p) ?? null;
    if (key) return subjects.get(key);
  }
  return null;
}

// the title clips at 2 lines (line-clamp would stop lines flowing round the floats), so '…' is drawn by hand
function dressLoupeName() {
  const nm = loupeEl.querySelector('.pl-name');
  if (!nm || nm.scrollHeight <= nm.clientHeight + 1) return;
  const rng = document.createRange(); rng.selectNodeContents(nm);
  const nb = nm.getBoundingClientRect();
  let last = null;
  for (const r of rng.getClientRects()) {
    if (r.width <= 0) continue;
    if (r.bottom - nb.top > nm.clientHeight + 1) continue;
    if (!last || r.bottom > last.bottom + 2 ||
        (Math.abs(r.bottom - last.bottom) <= 2 && r.right > last.right)) last = r;
  }
  if (!last) return;
  const e = document.createElement('i');
  e.className = 'pl-ell'; e.textContent = '…';
  e.style.left = `${Math.round(last.right - nb.left) + 1}px`;
  e.style.top = `${Math.round(last.top - nb.top)}px`;
  nm.appendChild(e);
}

function onMove(ev) {
  if (!loupeOn || pinned) return;
  const now = performance.now();
  if (now - lastCast < 90) return;
  lastCast = now;
  const rec = castAt(ev);
  setEmphasis(rec);
  if (!rec) { loupeEl.classList.remove('show'); return; }
  loupeEl.innerHTML = loupeHtml(rec);
  dressLoupeName();
  placeLoupe(ev);
  loupeEl.classList.add('show');
}

function placeLoupe(ev) {
  const w = loupeEl.offsetWidth, h = loupeEl.offsetHeight;
  let x = ev.clientX + 16, y = ev.clientY + 16;
  if (x + w > innerWidth - 8) x = ev.clientX - w - 16;
  if (y + h > innerHeight - 8) y = innerHeight - h - 8;
  loupeEl.style.left = `${Math.max(4, x)}px`;
  loupeEl.style.top = `${Math.max(4, y)}px`;
}

function refreshPinned() {
  if (!pinned) return;
  const rec = subjects.get(pinned.key);
  if (rec) {
    pinned = rec; setEmphasis(rec);
    if (loupeEl.matches(':hover')) return;
    const html = loupeHtml(rec);
    if (html !== pinnedHtml) { pinnedHtml = html; loupeEl.innerHTML = html; dressLoupeName(); }
  }
  else { pinned = null; setEmphasis(null); loupeEl.classList.remove('show', 'pinned'); }
}

function onLeave() {
  if (!loupeOn || pinned) return;
  setEmphasis(null);
  loupeEl.classList.remove('show');
}

function onClick(ev) {
  if (!loupeOn) return;
  if (pinned) { pinned = null; setEmphasis(null); loupeEl.classList.remove('show', 'pinned'); return; }
  const rec = castAt(ev);
  if (rec) {
    pinned = rec; setEmphasis(rec); pinnedHtml = loupeHtml(rec); loupeEl.innerHTML = pinnedHtml; dressLoupeName(); placeLoupe(ev);
    loupeEl.classList.add('show', 'pinned');
  }
}

export function setLoupe(onOff) {
  loupeOn = !!onOff;
  pinned = null;
  setEmphasis(null);
  if (!loupeEl) {
    loupeEl = document.createElement('div');
    loupeEl.className = 'perf-loupe';
    document.body.appendChild(loupeEl);
  }
  document.body.classList.toggle('loupe-on', loupeOn);
  if (loupeOn) {
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('click', onClick);
  } else {
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerleave', onLeave);
    canvas.removeEventListener('click', onClick);
    loupeEl.classList.remove('show', 'pinned');
  }
  syncCycle();
  onLoupeChange?.(loupeOn);
}
let onLoupeChange = null;

let tableEl = null;

const lensOf = () => (mode === 'off' ? 'rank' : mode);
const metricOf = (r, lens) => lens === 'tex' ? r.texBytes : lens === 'draws' ? r.draws
  : lens === 'bones' ? r.bones : lens === 'mat' ? r.matCost
  : lens === 'alpha' ? r.alpha : r.tris;
const metricFmt = (r, lens) => lens === 'tex' ? fmtB(r.texBytes) : lens === 'draws' ? `${r.draws} dc`
  : lens === 'bones' ? `${r.bones} bones` : lens === 'alpha' ? `${r.alpha} α`
  : `${(r.tris / 1000).toFixed(r.tris > 9999 ? 0 : 1)}k tri`;

function paintTable() {
  if (!tableEl) return;
  const lens = lensOf();
  const rows = [...subjects.values()]
    .sort((a, b) => (lens === 'rank' ? b.rank - a.rank || b.tris - a.tris : metricOf(b, lens) - metricOf(a, lens)))
    .slice(0, 6);
  tableEl.innerHTML = rows.map((r) =>
    `<div class="ps-row" data-key="${esc(r.key)}">
       <i style="background:${TIERS[MODES[lens].tier?.(r) ?? r.rank]}"></i>
       <span>${esc(r.label)}</span><em>${metricFmt(r, lens)}</em>
     </div>`).join('') || '<div class="ps-row"><span>nothing collected yet</span></div>';
}

function releaseIfIdle() {
  clearTimeout(idleRelease);
  idleRelease = setTimeout(() => {
    idleRelease = null;
    if (!loupeOn && mode === 'off') { forget(); paintTable(); }
  }, 30_000);
}

function flashSubject(key) {
  const rec = subjects.get(key);
  const target = rec?.meshList[0];
  if (!target) return;
  const box = new THREE.BoxHelper(rec.kind === 'entity' ? entities.get(key.slice(2)) ?? target : target, 0xffffff);
  box.userData.perfscopeIgnore = true;
  box.userData.isDebug = box.userData.overlay = true;
  scene.add(box);
  setTimeout(() => { scene.remove(box); box.dispose?.(); }, 1800);
}

function environment() {
  const b = renderer.backend;
  let adapter = null;
  try {
    const gl = renderer.getContext?.();
    const ext = gl?.getExtension?.('WEBGL_debug_renderer_info');
    if (ext) adapter = { vendor: gl.getParameter(ext.UNMASKED_VENDOR_WEBGL), renderer: gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) };
    else if (gl?.getParameter) adapter = { vendor: gl.getParameter(gl.VENDOR), renderer: gl.getParameter(gl.RENDERER) };
    else if (b?.adapter?.info) {
      const i = b.adapter.info;
      adapter = { vendor: i.vendor ?? '', architecture: i.architecture ?? '', device: i.device ?? '', description: i.description ?? '' };
    }
  } catch { }
  return {
    backend: b?.isWebGPUBackend ? 'webgpu' : b?.isWebGLBackend ? 'webgl' : 'unknown',
    adapter,
    userAgent: navigator.userAgent,
    platform: navigator.userAgentData?.platform ?? navigator.platform ?? '',
    devicePixelRatio: globalThis.devicePixelRatio ?? 1,
  };
}

async function quality() {
  try {
    const [{ governorDebug }, { settings }] = await Promise.all([import('../render/governor.js'), import('../settings.js')]);
    const { renderScale, fullDetail, pixelRatio, casterBudget, emitters, grass, detailShed } = governorDebug();
    return { renderScale, particleTier: settings.effective('particles.density'), avatarDetail: settings.effective('avatars.updateRate'), fullDetail, pixelRatio, casterBudget, emitters, grass, detailShed };
  } catch { return null; }
}

/** Per-frame ms → count, fps, nearest-rank p50/p95/p99/max, doubled (25–40 ms) and spikes (> 40 ms). */
export function frameStats(dts) {
  if (!dts.length) return { count: 0 };
  const s = [...dts].sort((a, b) => a - b);
  const at = (p) => +s[Math.max(0, Math.ceil(s.length * p) - 1)].toFixed(2);
  const total = dts.reduce((a, b) => a + b, 0);
  return { count: dts.length, fps: +((dts.length * 1000) / total).toFixed(1),
    frameTimeMs: { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: +s[s.length - 1].toFixed(2) },
    doubled: dts.filter((d) => d > 25 && d <= 40).length, spikes: dts.filter((d) => d > 40).length };
}

// rAF never fires for a hung renderer: past STALL_MS the window ends and the open gap counts as a frame.
const STALL_MS = 5000;
const RECEIPT_SECS = 3;
let sampling = null;
function sampleFrames(secs) {
  if (sampling) return sampling;
  if (document.visibilityState === 'hidden') return Promise.resolve({ refused: 'tab hidden: a hidden tab gets no frames' });
  sampling = new Promise((resolve) => {
    const dts = [], t0 = performance.now();
    let last = 0, done = false;
    const finish = (extra = {}) => {
      if (done) return;
      done = true; sampling = null;
      clearInterval(dog); document.removeEventListener('visibilitychange', onVis);
      resolve(extra.refused ? extra : { windowS: secs, ...frameStats(dts), ...extra });
    };
    const onVis = () => { if (document.visibilityState === 'hidden') finish({ refused: 'tab hidden mid-window' }); };
    const dog = setInterval(() => {
      const gap = performance.now() - (last || t0);
      if (gap > STALL_MS) { dts.push(gap); finish({ stalled: true }); }
    }, 500);
    const tick = (now) => {
      if (done) return;
      if (last) dts.push(now - last);
      last = now;
      if (now - t0 < secs * 1000) requestAnimationFrame(tick); else finish();
    };
    document.addEventListener('visibilitychange', onVis);
    requestAnimationFrame(tick);
  });
  return sampling;
}

/** The receipt a visitor attaches to a bug report: census, environment, quality tier, frame times (#42). */
export async function perfReceipt({ secs = RECEIPT_SECS } = {}) {
  const frames = await sampleFrames(secs);
  if (!subjects.size) collect();
  const info = renderer.info;
  const receipt = {
    kind: 'perfscope-receipt', v: 2, at: new Date().toISOString(),
    // origin + path only: the query carries the join token (?key=, base.js CONFIG.token)
    page: location.origin + location.pathname,
    environment: environment(), quality: await quality(), frames,
    measured: { calls: info?.render?.calls, triangles: info?.render?.triangles,
      geometries: info?.memory?.geometries, textures: info?.memory?.textures },
    estimated: true, thresholds: T,
    subjects: [...subjects.values()]
      .sort((a, b) => b.rank - a.rank || b.tris - a.tris).slice(0, 20)
      .map((r) => ({ label: r.label, kind: r.kind, rank: TIER_NAMES[r.rank], worst: r.worst,
        tris: r.tris, draws: r.draws, mats: r.mats.size, texMB: +(r.texBytes / 1e6).toFixed(1),
        bones: r.bones, meshes: r.meshes, instances: r.instances,
        topTex: [...r.texs].map((t) => ({ b: texBytes(t), w: t.image?.width, h: t.image?.height, raw: !t.isCompressedTexture }))
          .sort((a, b) => b.b - a.b).slice(0, 5)
          .map((x) => `${x.w}x${x.h}${x.raw ? ' raw' : ''} ${(x.b / 1e6).toFixed(1)}MB`) })),
  };
  releaseIfIdle();
  return receipt;
}

async function copyReceipt() {
  const receipt = await perfReceipt();
  const text = JSON.stringify(receipt, null, 1);
  let copied = true;
  try { await navigator.clipboard.writeText(text); } catch { copied = false; console.log(text); }
  return { n: receipt.subjects.length, copied };
}

/** The loupe's numbers for ONE tree (every mesh visible), outside the census. */
export function statsOf(root, label = 'subject') {
  const rec = freshRec(`s:${label}`, 'entity', label);
  root.traverse((o) => { if (o.isMesh || o.isSkinnedMesh) accumulate(rec, o, true); });
  finalize(rec);
  return { rank: rec.rank, rankName: TIER_NAMES[rec.rank], worst: rec.worst, tiers: rec.tiers, tris: rec.tris, draws: rec.draws,
    mats: rec.mats.size, alpha: rec.alpha, bones: rec.bones, texMB: +(rec.texBytes / 1e6).toFixed(2) };
}

export function buildPerfPanel(stack, { toast = console.log } = {}) {
  const modeRow = document.createElement('div');
  modeRow.className = 'row wide';
  const lbl = document.createElement('span');
  lbl.className = 'nm'; lbl.textContent = 'overlay';
  const sel = document.createElement('select');
  sel.dataset.mode = '1';
  for (const [k, m] of Object.entries(MODES)) {
    const o = document.createElement('option');
    o.value = k; o.textContent = m.label;
    sel.appendChild(o);
  }
  sel.value = mode;
  sel.onchange = () => setMode(sel.value);
  onModeChange = () => { sel.value = mode; };
  const selCtl = document.createElement('span'); selCtl.className = 'ctl'; selCtl.appendChild(sel);
  modeRow.append(lbl, selCtl);

  const lb = document.createElement('button');
  lb.classList.add('mode');
  lb.title = 'loupe — hover an object for its cost card; click pins';
  lb.innerHTML = `${fsvg('magnifying-glass', 13)} loupe`;
  lb.onclick = () => setLoupe(!loupeOn);
  lb.classList.toggle('on', loupeOn);
  onLoupeChange = (on) => lb.classList.toggle('on', on);

  const checkRow = (text, checked, title, onchange) => {
    const row = document.createElement('label');
    row.className = 'row wide';
    const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = text;
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = checked; if (title) cb.title = title;
    cb.onchange = () => onchange(cb);
    row.append(nm, cb);
    return { row, cb };
  };
  const { row: olRow } = checkRow('bounds outlines', outlinesOn, '', (cb) => { outlinesOn = cb.checked; if (mode !== 'off') applyTint(); });
  const { row: solRow, cb: solCb } = checkRow('solid colors', solidOn,
    'the conventional cost view (UE/Unity/Godot): flat tier color replaces textures, ground and sky included',
    (cb) => setSolid(cb.checked));
  onSolidChange = () => { solCb.checked = solidOn; };

  const legend = document.createElement('div');
  legend.className = 'ps-legend';
  legend.title = 'viewer-local: nothing here is sent to the world or written to the log';
  legend.innerHTML = TIERS.map((c, i) => `<i style="background:${c}" title="${TIER_NAMES[i]}"></i>`).join('')
    + '<span>cheap → costly · fixed thresholds</span>';

  tableEl = document.createElement('div');
  tableEl.className = 'ps-table';
  tableEl.onclick = (e) => {
    const k = e.target.closest('.ps-row')?.dataset.key;
    if (k) flashSubject(k);
  };

  const btns = document.createElement('div');
  btns.className = 'row btn-row';
  const rescan = document.createElement('button');
  rescan.textContent = 'rescan';
  rescan.onclick = () => { collect(); if (mode !== 'off') applyTint(); paintTable(); refreshPinned(); toast(`perfscope: rescanned (${subjects.size} subjects)`); releaseIfIdle(); };
  const rcpt = document.createElement('button');
  rcpt.textContent = 'copy receipt';
  rcpt.onclick = async () => {
    toast(`perfscope: sampling frames for ${RECEIPT_SECS} s…`);
    const { n, copied } = await copyReceipt();
    toast(`perfscope: receipt ${copied ? 'copied' : 'logged to the console (clipboard refused; /receipt downloads it)'} (${n} subjects)`);
  };
  btns.append(rescan, rcpt);

  const loupeRow = document.createElement('div'); loupeRow.className = 'row btn-row'; loupeRow.appendChild(lb);
  stack.append(modeRow, loupeRow, olRow, solRow, legend, tableEl, btns);
}

/** Full teardown: overlays, loupe listeners, census timer and its references. */
export function perfscopeOff() {
  setMode('off');
  setLoupe(false);
}

/** Idempotent per stack: a plain mount upgrades in place when a grouped `section(parent, title, build)` arrives. */
export function mountPerfPanel(stack, { toast = console.log, section = null } = {}) {
  const cur = stack.__perfMount;
  if (cur?.kind === 'section') return;
  if (section) {
    cur?.el?.remove();
    const box = section(stack, 'performance', (body) => buildPerfPanel(body, { toast })) ?? stack.lastElementChild;
    stack.__perfMount = { kind: 'section', el: box };
    return;
  }
  if (cur) return;
  const el = document.createElement('div');
  const head = document.createElement('div');
  head.className = 'row'; head.style.cssText = 'margin-top:10px;opacity:.75';
  head.textContent = '— perf (viewer-local) —';
  const body = document.createElement('div');
  el.append(head, body); stack.appendChild(el);
  buildPerfPanel(body, { toast });
  stack.__perfMount = { kind: 'plain', el };
}
