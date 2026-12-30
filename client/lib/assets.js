import { keyFromVersion, negotiate, lodFromVersion } from '../../shared/ktx2.js';
import { tierOf, askFor } from './render/lod-policy.js';
import { awaitBodyGate, bodyGateArmed, bodyGateOpen } from './render/body-gate.js';
const BODY_FIRST = CONFIG.params.get('bodyfirst') !== '0';
import { THREE, renderer, camera, scene } from './core.js';
import { report, bus, CONFIG } from './base.js';
import { versionReady } from './version.js';
import { textureAnisotropy, statedAnisotropy } from './render/anisotropy.js';
import { gatherDeviceInputs, graphicsMemoryLimit } from './render/device-class.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { VRMLoaderPlugin, VRMMetaLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { MToonMaterialLoaderPlugin } from '@pixiv/three-vrm-materials-mtoon';
import { MToonNodeMaterial } from '@pixiv/three-vrm-materials-mtoon/nodes';
import { parsePoseAnimation, retargetPoseAnimation } from './avatar/pose-clips.js';
import { CLIP_SLOTS, CLIP_FILES, CLIP_SPEED } from '../../shared/clip-defs.js';
export { CLIP_SLOTS, CLIP_FILES, CLIP_SPEED } from '../../shared/clip-defs.js';
import { cullAsOneBody } from './avatar/body-bounds.js';
import { clone as skeletonClone } from 'three/addons/utils/SkeletonUtils.js';
import { beginWork, enqueue, nextFrame, loadNote } from './render/load-work.js';
import { warm } from './render/warm-queue.js';
import { lightFeatures } from './render/light-features.js';
import { prepareObject } from './render/materials.js';
import { registerFoliage } from './vegetation/foliage.js';
import { setKeeper, discardNow } from './render/discard.js';
import { markDrawBatchSource } from './render/draw-batches.js';
import { libRelOf, modelWord } from '../../shared/eido.js';
import { contactsFromGltf, bodyHalfWidthFromGltf } from '../../shared/contact.js';
import { bodyTagsFromGltf } from '../../shared/body-tags.js';
import { rigPosesOf } from '../../shared/rig-poses.js';

const loads = new Map();
const bytes = { done: 0, total: 0 };
export const bootBytes = () => ({ ...bytes });
export const loadingItems = () => [...loads.values()];
function announce() { bus.emit('loading', loadingItems()); }
export function loadTrack(key, label) { loads.set(key, { label, done: 0, total: 0 }); announce(); }
function loadProgress(key, done, total) {
  const l = loads.get(key);
  if (!l) return;
  if (total && !l.total) bytes.total += total;
  bytes.done += Math.max(0, done - l.done);
  l.done = done; l.total = total;
  announce();
}
export function loadDone(key) { loads.delete(key); announce(); }

let demandActive = 0;
let lastDemandAt = 0;
export const demandState = () => ({ active: demandActive, last: lastDemandAt });
function demandStart() { demandActive++; lastDemandAt = performance.now(); bus.emit('demand'); }
function demandEnd() { demandActive = Math.max(0, demandActive - 1); lastDemandAt = performance.now(); }

const byteCache = new Map();
export function forgetBytes(match) {
  for (const key of [...byteCache.keys()]) {
    if (!key.includes(match)) continue;
    byteCache.delete(key);
    const s = byteSizes.get(key);
    if (s !== undefined) { byteTotal -= s; byteSizes.delete(key); }
  }
}

const BYTE_BUDGET = 128 * 1024 * 1024;
const byteSizes = new Map();
let byteTotal = 0;
function touchBytes(path) {
  const size = byteSizes.get(path);
  if (size === undefined) return;
  byteSizes.delete(path);
  byteSizes.set(path, size);
}
function noteBytes(path, len) {
  const prev = byteSizes.get(path);
  if (prev !== undefined) { byteTotal -= prev; byteSizes.delete(path); }
  byteSizes.set(path, len);
  byteTotal += len;
  while (byteTotal > BYTE_BUDGET && byteSizes.size > 1) {
    const oldest = byteSizes.keys().next().value;
    if (oldest === path) break;
    byteTotal -= byteSizes.get(oldest) ?? 0;
    byteSizes.delete(oldest);
    byteCache.delete(oldest);
  }
}

export async function fetchBytes(path) {
  if (byteCache.has(path)) { touchBytes(path); return byteCache.get(path); }
  byteCache.set(path, (async () => {
    loadTrack(path, path.split('/').pop().split('?')[0]);
    demandStart();
    try {
      let r;
      for (let attempt = 0; ; attempt++) {
        try { r = await fetch(path); } catch (err) { if (attempt >= 2) throw new Error(`fetch ${path}: net`, { cause: err }); r = null; }
        if (r && (r.ok || r.status < 500 || attempt >= 2)) break;
        await new Promise((res) => setTimeout(res, attempt === 0 ? 700 : 1800));
      }
      if (!r.ok) throw new Error(`fetch ${path}: ${r.status}`);
      const total = Number(r.headers.get('content-length') ?? 0);
      if (r.body && total > 200_000) {
        const reader = r.body.getReader();
        const chunks = [];
        let got = 0;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          chunks.push(value);
          got += value.length;
          lastDemandAt = performance.now();
          loadProgress(path, got, total);
        }
        const buf = new Uint8Array(got);
        let o = 0;
        for (const c of chunks) { buf.set(c, o); o += c.length; }
        noteBytes(path, buf.byteLength);
        return buf.buffer;
      }
      const ab = await r.arrayBuffer();
      noteBytes(path, ab.byteLength);
      return ab;
    } catch (err) { byteCache.delete(path); throw err; }
    finally { loadDone(path); demandEnd(); }
  })());
  return byteCache.get(path);
}

const draco = new DRACOLoader().setDecoderPath('/node_modules/three/examples/jsm/libs/draco/gltf/');
const ktx2 = new KTX2Loader()
  .setTranscoderPath('/node_modules/three/examples/jsm/libs/basis/')
  .detectSupport(renderer);
/** Whether this GPU negotiates KTX2 variants: prefetch must warm the SAME cache key demand fetches use. */
export const ktx2Capable = () => !!ktx2.workerConfig;
export const ktx2KeyReady = versionReady.then(keyFromVersion);
/** The running server's geometry-LOD recipe, or null: never ask for a tier the running process didn't declare. */
export const lodRecipeReady = versionReady.then(lodFromVersion);
let ktx2Key = null, lodRecipe = null;
ktx2KeyReady.then((k) => { ktx2Key = k; }).catch(() => {});
lodRecipeReady.then((r) => { lodRecipe = r; }).catch(() => {});
/** Settles once /version answers or fails; never rejects. */
export const negotiationReady = Promise.all([ktx2KeyReady, lodRecipeReady]).then(() => {}, () => {});
/** Can a lod ask cross the wire now (transcoder, running key and recipe, bare .glb)? Nothing is reported asked that couldn't be. */
export const lodNegotiable = (libPath) => resolveLoadRequest(libPath, 'lod').tier === 'lod';
/** The decision seam of a tiered load: tier wish → URL, asked tier, cache key. test/client/lod-loader-child.ts gates it. */
export function resolveLoadRequest(libPath, tier = 'full') {
  const ask = askFor({ libPath: libRelOf(libPath), key: ktx2Key, capable: !!ktx2.workerConfig, recipe: lodRecipe, tier });
  return { url: ask.url, tier: ask.tier, glbKey: ask.tier === 'lod' ? `${libPath}#lod` : libPath };
}
/** Graphics memory against this device's limit: the policy's "device pressure". */
export const gpuPressure = () => (renderer.info?.memory?.total ?? 0) / GPU_BUDGET;
async function negotiated(path, eligible) {
  const key = eligible && ktx2.workerConfig ? await ktx2KeyReady : null;
  return negotiate(path, key);
}
export function makeLoader(vrm = false) {
  const l = new GLTFLoader();
  l.setDRACOLoader(draco);
  l.setKTX2Loader(ktx2);
  if (vrm) {
    l.register((p) => new VRMLoaderPlugin(p, {
      mtoonMaterialPlugin: new MToonMaterialLoaderPlugin(p, { materialType: MToonNodeMaterial }),
      // three-vrm accepts only the VRM Public License by default; accept the one this avatar declares (CC-BY, CC0, ...), which stays on vrm.meta
      metaPlugin: new VRMMetaLoaderPlugin(p, { acceptLicenseUrls: [p.json.extensions?.VRMC_vrm?.meta?.licenseUrl] }),
    }));
  }
  return l;
}

function collectTextures(obj) {
  const seen = new Set();
  const out = [];
  obj.traverse((o) => {
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of mats) {
      for (const v of Object.values(m)) {
        if (v?.isTexture && !seen.has(v)) { seen.add(v); out.push(v); }
      }
    }
  });
  return out;
}
// bytes, not CPU-ms: initTexture returns while the GPU works, so a ms budget would let several 4K maps land in one frame
const TEX_FRAME_BYTES = 16 * 1024 * 1024;
function textureUploadBytes(t) {
  const img = t.image;
  const w = img?.width ?? 0, h = img?.height ?? 0;
  if (t.isCompressedTexture) return t.mipmaps?.reduce((s, m) => s + (m.data?.byteLength ?? 0), 0) || (w * h);
  if (!w || !h) return 4 * 1024 * 1024;
  return w * h * 4 * (t.generateMipmaps === false ? 1 : 1.33);
}
/** three r186 counts every compressed texture as 1 byte, so no limit on them could act. r188 counts them (mrdoob/three.js#35291). */
export function countCompressed(info) {
  const plain = info?._getTextureMemorySize;
  if (plain) info._getTextureMemorySize = (t, ...rest) => (t.isCompressedTexture ? textureUploadBytes(t) : plain.call(info, t, ...rest));
}
countCompressed(renderer.info);
async function primeTextures(obj, work) {
  let spent = 0;
  const aniso = textureAnisotropy(renderer);
  for (const t of collectTextures(obj)) {
    t.anisotropy = aniso;
    const est = textureUploadBytes(t);
    if (spent > 0 && spent + est > TEX_FRAME_BYTES) {
      await work.yield();
      spent = 0;
    }
    try { renderer.initTexture(t); } catch { }
    spent += est;
    await work.tick();
  }
}

const texPrimeQueue = [];
let texPrimePumping = false;
function queueTexturePrime(tex, level) {
  tex.anisotropy = level;
  texPrimeQueue.push(tex);
  if (texPrimePumping) return;
  texPrimePumping = true;
  (async () => {
    let spent = 0;
    while (texPrimeQueue.length) {
      const t = texPrimeQueue.shift();
      const est = textureUploadBytes(t);
      if (spent > 0 && spent + est > TEX_FRAME_BYTES) {
        await nextFrame();
        spent = 0;
      }
      try { renderer.initTexture(t); } catch { }
      spent += est;
    }
    texPrimePumping = false;
  })();
}

export async function loadVRM(libPath, { priority = 1 } = {}) {
  const t0 = performance.now();
  const pooled = takePooledVrm(libPath);
  if (pooled) {
    loadNote(`vrm ${libPath.split('/').pop()}`, `pool-hit — ${Math.round(performance.now() - t0)}ms`);
    return pooled;
  }
  const work = beginWork(`vrm ${libPath.split('/').pop()}`);
  try {
    work.phase('download');
    const url = await negotiated(libPath, /\.(?:vrm|glb)$/i.test(libPath.split('?')[0]));
    const buf = await fetchBytes(`/library/${url}`);
    work.phase('queued');
    return await enqueue(async () => {
      work.phase('parse');
      const gltf = await new Promise((res, rej) => makeLoader(true).parse(buf, '', res, rej));
      const tagRes = bodyTagsFromGltf(gltf.parser?.json);
      if (!tagRes.ok) {
        if (gltf.scene) VRMUtils.deepDispose?.(gltf.scene);
        throw new Error(`invalid body tags: ${tagRes.error}`);
      }
      if (tagRes.warnings.length) {
        console.warn(`[bodytags] ${libPath.split('/').pop()}: ${tagRes.warnings.join('; ')}`);
      }
      const isVrm = Boolean(gltf.userData.vrm);
      const vrm = gltf.userData.vrm ?? {
        scene: gltf.scene,
        animations: gltf.animations ?? [],
        humanoid: null,
        lookAt: null,
        expressionManager: null,
        springBoneManager: null,
        meta: null,
        update() {},
        userData: {},
      };
      if (!vrm.scene) { throw new Error('body asset has no scene'); }
      // every bone's (and tagged/named node's) rest before anything writes it (avatar.js _rawRest)
      vrm.userData ??= {};
      vrm.userData.bodyTags = tagRes;
      // Map glTF node index -> live Three.js Object3D so Blender-sanitized names (e.g. `Mitten.L` -> `MittenL`,
      // spaces -> `_`, or unnamed nodes) resolve reliably by index instead of Three.js's rewritten `.name`.
      const gltfNodes = new Map();
      if (gltf.parser?.associations) {
        for (const [obj, assoc] of gltf.parser.associations) {
          if (assoc && typeof assoc.nodes === 'number' && !gltfNodes.has(assoc.nodes)) {
            gltfNodes.set(assoc.nodes, obj);
          }
        }
      }
      vrm.userData.gltfNodes = gltfNodes;
      vrm.userData.rawAnimations = gltf.animations ?? [];
      vrm.userData.contactSpecs = contactsFromGltf(gltf.parser?.json);
      vrm.userData.bodyHalfWidth = bodyHalfWidthFromGltf(gltf.parser?.json);
      vrm.userData.rigPoses = rigPosesOf(gltf.animations);
      vrm.userData.boneRest = Object.create(null);
      vrm.scene.traverse((o) => {
        if (o.name && !(o.name in vrm.userData.boneRest)) {
          vrm.userData.boneRest[o.name] = { q: o.quaternion.toArray(), p: o.position.toArray(), s: o.scale.toArray() };
        }
      });
      vrmMeta.set(vrm, { libPath, bytes: buf.byteLength });
      await work.yield();
      work.phase('skeleton');
      let hasSkinned = false;
      vrm.scene.traverse((o) => { if (o.isSkinnedMesh) { hasSkinned = true; o.frustumCulled = false; } });   // cullAsOneBody, below
      if (hasSkinned) VRMUtils.combineSkeletons(vrm.scene);
      if (isVrm) VRMUtils.rotateVRM0(vrm);
      cullAsOneBody(vrm.scene, renderer);
      prepareObject(vrm.scene, { kind: 'body' });
      await work.yield();
      work.phase('textures');
      await primeTextures(vrm.scene, work);
      return vrm;
    }, { lane: 'cpu', priority });
  } finally { work.end(); }
}

// ---- the VRM instance pool --------------------------------------------------
// VRMs can't share a proto (three-vrm binds specific nodes), so the pool shelves whole instances. The pool owns
// disposal: never deepDispose a pooled body elsewhere (black avatar); only eviction disposes.
const vrmPool = new Map();
const vrmMeta = new WeakMap();
const warmedVrms = new WeakSet();
const VRM_POOL_MAX = 2;
const VRM_POOL_BYTES = 64 * 1024 * 1024;
let vrmPoolBytes = 0;
let vrmPoolCount = 0;
let vrmPoolEvictions = 0;

export const vrmWarmed = (vrm) => warmedVrms.has(vrm);
export const markVrmWarmed = (vrm) => { warmedVrms.add(vrm); };

/** Vendored three-vrm 3.5.2: spring joints guard `delta <= 0`, so the closing update(0) keeps the settled state. */
function resetVrmInstance(vrm) {
  if (vrm.lookAt) { vrm.lookAt.target = null; vrm.lookAt.reset(); }
  vrm.humanoid?.resetNormalizedPose();
  vrm.humanoid?.resetRawPose();
  if (!vrm.humanoid && vrm.userData?.boneRest && vrm.scene) {
    const table = vrm.userData.boneRest;
    vrm.scene.traverse((o) => {
      const r = o.name && table[o.name];
      if (!r) return;
      o.position.fromArray(r.p);
      o.quaternion.fromArray(r.q);
      o.scale.fromArray(r.s);
    });
  }
  vrm.expressionManager?.resetValues();
  vrm.scene.updateMatrixWorld(true);
  vrm.springBoneManager?.reset();
  vrm.update?.(0);
}

function evictOldestPooled(keep = null) {
  let path = null, list = null;
  for (const [p, l] of vrmPool) {
    if (l[0] && (!list || l[0].at < list[0].at)) { path = p; list = l; }
  }
  const oldest = list?.[0];
  if (!oldest || oldest === keep) return false;
  list.shift();
  if (!list.length) vrmPool.delete(path);
  vrmPoolCount--; vrmPoolBytes -= oldest.bytes;
  vrmMeta.delete(oldest.vrm);
  VRMUtils.deepDispose?.(oldest.vrm.scene);
  vrmPoolEvictions++;
  return true;
}

/** Pools INTACT unless its reset throws (evict, never pool a haunted body) or it never came from loadVRM (dispose now). */
export function releaseVRM(vrm) {
  if (!vrm?.scene) return;
  for (const list of vrmPool.values()) {
    if (list.some((e) => e.vrm === vrm)) return;
  }
  vrm.scene.parent?.remove(vrm.scene);
  const meta = vrmMeta.get(vrm);
  if (!meta) { VRMUtils.deepDispose?.(vrm.scene); return; }
  try { resetVrmInstance(vrm); } catch (e) {
    console.warn('[vrmpool] reset failed — evicting instead of pooling', e);
    vrmMeta.delete(vrm);
    VRMUtils.deepDispose?.(vrm.scene);
    vrmPoolEvictions++;
    return;
  }
  let list = vrmPool.get(meta.libPath);
  if (!list) vrmPool.set(meta.libPath, list = []);
  const entry = { vrm, bytes: meta.bytes, at: performance.now() };
  list.push(entry);
  vrmPoolCount++; vrmPoolBytes += entry.bytes;
  while ((vrmPoolCount > VRM_POOL_MAX || vrmPoolBytes > VRM_POOL_BYTES)
    && evictOldestPooled(entry)) { }
}

function takePooledVrm(libPath) {
  const list = vrmPool.get(libPath);
  if (!list?.length) return null;
  const entry = list.pop();
  if (!list.length) vrmPool.delete(libPath);
  vrmPoolCount--; vrmPoolBytes -= entry.bytes;
  try { resetVrmInstance(entry.vrm); } catch (e) {
    console.warn('[vrmpool] take-reset failed — re-parsing instead', e);
    vrmMeta.delete(entry.vrm);
    VRMUtils.deepDispose?.(entry.vrm.scene);
    vrmPoolEvictions++;
    return null;
  }
  return entry.vrm;
}

export const poolStats = () => ({
  instances: vrmPoolCount,
  bytes: vrmPoolBytes,
  budget: { instances: VRM_POOL_MAX, bytes: VRM_POOL_BYTES },
  evictions: vrmPoolEvictions,
  libs: [...vrmPool.entries()].map(([p, l]) => `${p.split('/').pop()}×${l.length}`),
});

export const libLabels = new Map();
/** Library name, else file name; an unnamed old address is "thing", never its hex (shared/eido.js modelWord). */
export const modelName = (model) => modelWord(model, (m) => libLabels.get(m) ?? null);

const glbCache = new Map();
export async function loadGLB(libPath, { tier = 'full', beforeCompile = null } = {}) {
  await negotiationReady;
  const req = resolveLoadRequest(libPath, tier);
  tier = req.tier;
  const glbKey = req.glbKey;
  const short = modelName(libPath).slice(0, 28) + (tier === 'lod' ? '·lod' : '');
  loadsInFlight.set(glbKey, (loadsInFlight.get(glbKey) ?? 0) + 1);
  try {
  if (!glbCache.has(glbKey)) {
    // Key the tray by cache key, not truncated label, so distinct libs or tiers track separately.
    const key = `glb:${glbKey}`;
    loadTrack(key, short);
    const p = (async () => {
      const work = beginWork(`glb ${short}`);
      try {
        work.phase('download');
        const buf = await fetchBytes(`/library/${req.url}`);
        if (BODY_FIRST && bodyGateArmed() && !bodyGateOpen()) {
          work.phase('body-first');
          await awaitBodyGate(12000);
        }
        work.phase('queued');
        return await enqueue(async () => {
          work.phase('parse');
          const gltf = await new Promise((res, rej) => makeLoader(false).parse(buf, '', res, rej));
          prepareObject(gltf.scene, { kind: 'model', foliage: false });
          markDrawBatchSource(gltf.scene);
          gltf.scene.userData.glbKey = glbKey;
          gltf.scene.userData.tierServed = tierOf(gltf.parser?.json, lodRecipe);
          gltf.scene.userData.tierAsked = tier;
          await work.yield();
          work.phase('textures');
          await primeTextures(gltf.scene, work);
          return gltf.scene;
        }, { lane: 'cpu', priority: 0 });
      } finally { loadDone(key); work.end(); }
    })();
    p.catch(() => { if (glbCache.get(glbKey) === p) glbCache.delete(glbKey); });
    glbCache.set(glbKey, p);
  }
  const proto = await glbCache.get(glbKey);
  const obj = skeletonClone(proto);
  keepWhenDropped(obj, glbKey);
  registerFoliage(obj);
  const matsBefore = beforeCompile ? [] : null;
  if (matsBefore) obj.traverse((o) => { if (o.isMesh) matsBefore.push(o.material); });
  beforeCompile?.(obj);
  let mutated = false;
  if (matsBefore) {
    let i = 0;
    obj.traverse((o) => { if (o.isMesh && o.material !== matsBefore[i++]) mutated = true; });
    if (i !== matsBefore.length) mutated = true;
  }
  const compileUnculled = (root) => {
    const meshes = [];
    root.traverse((o) => { if (o.isMesh) meshes.push(o); });
    const prev = meshes.map((m) => { const c = m.frustumCulled; m.frustumCulled = false; return c; });
    return renderer.compileAsync(root, camera, scene).catch(() => {})
      .finally(() => { meshes.forEach((m, i) => { m.frustumCulled = prev[i]; }); });
  };
  // all compile paths go through the warm conductor (warm-queue.js): a bare compileAsync starves rAF.
  // Once glbKey is compiled for the current scene/shadow/post state, unmodified clones share the same pipelines (kept alive by the keeper).
  if (mutated) {
    await warm(`compile ${short}`, () => compileUnculled(obj));
    return obj;
  }
  const stateKey = compileStateKey();
  if (compiledLibs.get(glbKey) === stateKey) return obj;
  if (!libCompiles.has(glbKey)) {
    loadTrack(`compile:${glbKey}`, `⚙ ${short}`);
    const p = warm(`compile ${short}`, async (alive) => {
      const meshes = [];
      obj.traverse((o) => { if (o.isMesh) meshes.push(o); });
      let t0 = performance.now();
      for (const mesh of meshes) {
        const culled = mesh.frustumCulled;
        mesh.frustumCulled = false;
        try { await renderer.compileAsync(mesh, camera, scene).catch(() => {}); }
        finally { mesh.frustumCulled = culled; }
        if (performance.now() - t0 >= 4) { await nextFrame(); alive(); t0 = performance.now(); }
      }
    })
      .then(() => { compiledLibs.set(glbKey, stateKey); })
      .finally(() => { libCompiles.delete(glbKey); loadDone(`compile:${glbKey}`); });
    libCompiles.set(glbKey, p);
    await p;
    return obj;
  }
  await libCompiles.get(glbKey).catch(() => {});
  const afterKey = compileStateKey();
  if (compiledLibs.get(glbKey) !== afterKey) {
    await warm(`compile ${short}`, () => compileUnculled(obj));
    compiledLibs.set(glbKey, afterKey);
  }
  return obj;
  } finally {
    const n = (loadsInFlight.get(glbKey) ?? 1) - 1;
    if (n <= 0) loadsInFlight.delete(glbKey); else loadsInFlight.set(glbKey, n);
  }
}
// ---- the keeper: one parked clone per cached model --------------------------------------------------------------
// A dropped clone's discard (render/discard.js) frees its RenderObjects, and with the last of a model's the pipelines
// only they used. Some of those only a drawn frame builds: three r186 compileAsync builds its queued pipelines after a
// transmissive DoubleSide material's back/front pass has put its side back, so the warm can't make them, and a walk back
// built them inside a frame (RTX 4080, #378 review r3). On main the leaked RenderObjects kept them; here the LAST DRAWN
// object let go of, per key, is parked (out of the scene, its RenderObjects kept) until the next drawn one takes its place
// or the proto is evicted. One per key: a loadGLB proto's glbKey (a model's full and lod protos are two), or a session key
// ('@…', e.g. realize/models.js's stand-ins, whose box material lives for the session). One never drawn (a stale or
// refused load, a hidden one, one let go of before a frame) is discarded: only a drawn frame's pipelines need keeping.
const keyOf = new WeakMap();
const drawn = new WeakSet();
const parked = new Map();
/** Let the keeper park `obj` under `key` when it is let go of (render/discard.js discardObject), once a frame drew it. */
export function keepWhenDropped(obj, key) {
  keyOf.set(obj, key);
  obj.traverse((m) => {
    if (!m.isMesh || m.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender) return;
    // not a compile (compileAsync calls it with its queue set: three r186 Renderer._compilationPromises, null in a real
    // frame; renamed, a compile would count: more parking, still one per key) and not a pass with an override material
    // (a shadow map's): the pipelines only a drawn frame builds are the main pass's
    // tagged: draw_batches keeps the mesh batchable. A batched source never draws itself (its batch holds those
    // pipelines), so it never marks the clone drawn; its unbatchable meshes (transparent, transmissive) do
    const probe = function (r, sc) { if (r?._compilationPromises != null || sc?.overrideMaterial) return; drawn.add(obj); delete this.onBeforeRender; };
    probe.keeperProbe = true;
    m.onBeforeRender = probe;
  });
}
setKeeper((root) => {
  const key = keyOf.get(root);
  if (key === undefined) return false;
  if (!drawn.has(root)) {
    if (!parked.has(key) && !libRefs.has(key)) compiledLibs.delete(key);
    return false;
  }
  if (!String(key).startsWith('@') && !glbCache.has(key)) return false;
  const was = parked.get(key);
  if (was === root) return true;
  parked.set(key, root);
  if (was) discardNow(was);
  return true;
});
export const parkedCount = () => parked.size;
export const parkedClones = () => parked.values();
export const isParked = (o) => [...parked.values()].includes(o);
export const wasDrawn = (o) => drawn.has(o);

const compiledLibs = new Map();
const compileStateKey = () => {
  let lights = '';
  for (const c of scene.children ?? []) if (c.isLight) lights += `${c.type}${c.castShadow ? 1 : 0},`;
  return [
    scene.environment?.uuid ?? '',
    scene.environmentNode?.id ?? '',
    scene.fog?.type ?? '',
    scene.fogNode?.id ?? '',
    [...lightFeatures].sort().join(','),
    lights,
    renderer.contextNode?.id ?? '',
    renderer.shadowMap?.enabled ? renderer.shadowMap.type : -1,
  ].join('|');
};
const libCompiles = new Map();
const loadsInFlight = new Map();

const libRefs = new Map();
export function retainGLB(lib) { libRefs.set(lib, (libRefs.get(lib) ?? 0) + 1); }
export function releaseGLB(lib) {
  const n = (libRefs.get(lib) ?? 0) - 1;
  if (n <= 0) libRefs.delete(lib); else libRefs.set(lib, n);
}
// ?gpumb=250 tries another device's limit here
const GPU_BUDGET = (+CONFIG.params.get('gpumb') || graphicsMemoryLimit(gatherDeviceInputs(renderer))) * 1e6;
export async function evictIdleProtos() {
  if ((renderer.info?.memory?.total ?? 0) < GPU_BUDGET) return 0;
  let evicted = 0;
  while ((renderer.info?.memory?.total ?? 0) >= GPU_BUDGET && evictOldestPooled()) evicted++;
  if ((renderer.info?.memory?.total ?? 0) < GPU_BUDGET) return evicted;
  for (const lib of [...glbCache.keys()]) {
    if (await evictProto(lib)) evicted++;
    if ((renderer.info?.memory?.total ?? 0) < GPU_BUDGET) break;
  }
  return evicted;
}
/** Evict one zero-ref proto (its parked clone first): true if it went. Exported for tests. */
export async function evictProto(lib) {
  const promise = glbCache.get(lib);
  if (!promise || libRefs.has(lib) || loadsInFlight.has(lib)) return false;
  const proto = await promise.catch(() => null);
  if (glbCache.get(lib) !== promise || libRefs.has(lib) || loadsInFlight.has(lib)) return false;
  glbCache.delete(lib);
  compiledLibs.delete(lib);
  const kept = parked.get(lib); if (kept) { parked.delete(lib); discardNow(kept); }
  if (proto) {
    const seenMats = new Set();
    proto.traverse((o) => {
      o.geometry?.dispose?.();
      for (const m of Array.isArray(o.material) ? o.material : o.material ? [o.material] : []) {
        if (seenMats.has(m)) continue;
        seenMats.add(m);
        for (const v of Object.values(m)) if (v?.isTexture) v.dispose();
        m.dispose();
      }
    });
  }
  return !!proto;
}
export const protoStats = () => ({
  protos: glbCache.size, referenced: libRefs.size,
  bytesCached: byteSizes.size, byteTotal,
  vrmPool: poolStats(),
});

const vrmaCache = new Map();
const fileOf = (slot) => (Object.hasOwn(CLIP_FILES, slot) ? CLIP_FILES[slot] : slot);
const vrmaSha = new Map();
export function vrmaShaLoaded(file) { return vrmaSha.get(file) ?? null; }
// ?v=<mtime> from /animations: the only invalidation reaching caches we don't control
// lazy: a top-level fetch would gate the module graph
let clipRoster = null;
function clipPath(file) {
  clipRoster ??= fetch('/animations', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`animations ${r.status}`))))
    .then((list) => new Map(list.map((e) => [e.name, e.path])))
    .catch((e) => {
      console.warn('[clips] roster unavailable — clips load unversioned, and a changed clip may serve stale', e);
      return new Map();
    });
  return clipRoster.then((m) => m.get(file) ?? `eidoverse/assets/animations/${file}.vrma`);
}

// by file, not by slot: fly and soar are one file
export function vrmaBytes(slot) {
  const file = fileOf(slot);
  if (!vrmaCache.has(file)) {
    const p = clipPath(file).then((rel) => fetchBytes(`/library/${rel}`));
    vrmaCache.set(file, p);
    p.catch(() => vrmaCache.delete(file));   // the next ask tries again
    p.then(async (buf) => {
      const d = await crypto.subtle.digest('SHA-256', buf);
      vrmaSha.set(file, [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join(''));
    }).catch(() => { });
  }
  return vrmaCache.get(file);
}

const vrmaAnimCache = new Map();
function vrmaAnimation(slot, priority = 1) {
  const file = fileOf(slot);
  if (!vrmaAnimCache.has(file)) {
    const p = (async () => {
      const buf = await vrmaBytes(file);
      const work = beginWork(`vrma ${file}`);
      try {
        work.phase('queued');
        return await enqueue(async () => {
          work.phase('parse');
          return parsePoseAnimation(buf);
        }, { lane: 'cpu', priority });
      } finally { work.end(); }
    })();
    p.catch(() => vrmaAnimCache.delete(file));
    vrmaAnimCache.set(file, p);
  }
  return vrmaAnimCache.get(file);
}

export async function clipFor(vrm, slot, { priority = 1 } = {}) {
  return retargetPoseAnimation(await vrmaAnimation(slot, priority), vrm);
}

/** A flat colour with a little noise in it. `userData.paint(hex)` gives it another colour with the same noise. */
export function noiseTexture(hex, scale = 0.22) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  const base = new THREE.Color();
  const img = ctx.createImageData(64, 64);
  const noise = Float32Array.from({ length: 64 * 64 }, () => 1 - scale + Math.random() * scale * 2);
  const tex = new THREE.CanvasTexture(c);
  tex.userData.paint = (colour) => {
    base.set(colour);
    noise.forEach((n, i) => { for (const [k, v] of [base.r, base.g, base.b].entries()) img.data[i * 4 + k] = Math.min(255, v * 255 * n); img.data[i * 4 + 3] = 255; });
    ctx.putImageData(img, 0, 0); tex.needsUpdate = true;
  };
  tex.userData.paint(hex);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

// ============================================================================
// The eidoverse module host
// ============================================================================
// Toolkit modules are written for Deno and read files SYNCHRONOUSLY: prime an in-memory file system for those reads

const denoFiles = new Map();
const textDecoder = new TextDecoder();

/** Paths are library-relative ("eidoverse/sky_system.js"); optional -extras files may be absent. */
export async function primeFiles(paths, { concurrency = 6 } = {}) {
  const missing = [];
  const q = paths.filter((p) => !denoFiles.has(p));
  await Promise.all(Array.from({ length: Math.min(concurrency, q.length) }, async () => {
    while (q.length) {
      const p = q.shift();
      try {
        const url = await negotiated(p, /\.(png|jpe?g)$/i.test(p));
        const buf = await fetchBytes(`/library/${url}`);
        denoFiles.set(p, new Uint8Array(buf));
      } catch (e) { missing.push(p); }
    }
  }));
  if (missing.length) console.warn('[host] not primed:', missing.join(', '));
  return missing;
}

export async function listLibrary(dir) {
  try {
    const r = await fetch(`/library-list?dir=${encodeURIComponent(dir)}`);
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

const normDeno = (p) => String(p).replace(/^\.?\//, '');

globalThis.Deno = {
  readFileSync(p) {
    const f = denoFiles.get(normDeno(p));
    if (!f) throw new Error(`[host] not primed: ${p}`);
    return f;
  },
  readTextFileSync(p) {
    return textDecoder.decode(globalThis.Deno.readFileSync(p));
  },
  async readFile(p) { return globalThis.Deno.readFileSync(p); },
  async readTextFile(p) { return globalThis.Deno.readTextFileSync(p); },
  writeFileSync() {}, writeTextFileSync() {},
  async writeFile() {}, async writeTextFile() {},
  mkdirSync() {}, statSync() { throw new Error('[host] statSync unsupported'); },
  env: {
    get: (k) => globalThis.__ewEnv?.[k],
    set: (k, v) => { (globalThis.__ewEnv ??= {})[k] = v; },
    has: (k) => globalThis.__ewEnv?.[k] !== undefined,
  },
  Command: class { constructor() { throw new Error('[host] no subprocesses in a browser'); } },
  build: { os: 'browser' },
};

const imageTexCache = new WeakMap();
const KTX2_MAGIC = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];
globalThis.loadImageTexture = async (bytes, opts = {}) => {
  const cacheable = typeof bytes === 'object' && bytes !== null;
  // opts.anisotropy: the most this image wants, under the viewer's dial (render/anisotropy.js). Unstated is 1, as before
  // the dial: a sprite or a sky gains nothing from it, so a caller opts in. The cache keys on the level that uploads.
  const aniso = textureAnisotropy(renderer, statedAnisotropy(opts.anisotropy) ?? 1);
  const key = `${opts.srgb ? 's' : 'l'}:${opts.flipY !== false ? 'f' : 'n'}:a${aniso}`;
  if (cacheable) {
    const hit = imageTexCache.get(bytes)?.get(key);
    if (hit) return hit;
  }
  const p = (async () => {
    const u8 = bytes instanceof Uint8Array ? bytes
      : bytes instanceof ArrayBuffer ? new Uint8Array(bytes)
        : new Uint8Array(bytes);
    if (u8.length >= 12 && KTX2_MAGIC.every((v, i) => u8[i] === v)) {
      // Flip and colorSpace were baked at encode (server --ktx2-img): don't override colorSpace here.
      // ktx2.parse DETACHES its buffer, so pass a copy: readFileSync returns the same Uint8Array per path.
      const tex = await new Promise((res, rej) => ktx2.parse(u8.slice().buffer, res, rej));
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      if (cacheable) {
        tex.userData.ewShared = true;
        tex.dispose = () => {};
      }
      queueTexturePrime(tex, aniso);
      return tex;
    }
    const bitmap = await createImageBitmap(new Blob([u8]), {
      colorSpaceConversion: 'none',
      imageOrientation: opts.flipY !== false ? 'flipY' : 'none',
    });
    const tex = new THREE.Texture(bitmap);
    tex.colorSpace = opts.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.flipY = false;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    if (cacheable) {
      tex.userData.ewShared = true;
      tex.dispose = () => {};
    }
    queueTexturePrime(tex, aniso);
    return tex;
  })();
  if (cacheable) {
    let per = imageTexCache.get(bytes);
    if (!per) imageTexCache.set(bytes, per = new Map());
    per.set(key, p);
    p.catch(() => per.delete(key));
  }
  return p;
};

globalThis.GLTFLoader = GLTFLoader;
globalThis.DRACOLoader = DRACOLoader;
globalThis.KTX2Loader = ktx2;

/** GLB bytes → scene, for toolkit modules that load their own meshes. */
globalThis.loadGLBBytes = async (bytes) => {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const gltf = await new Promise((res, rej) =>
    makeLoader(false).parse(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength), '', res, rej));
  return gltf.scene;
};

const eidoModules = new Map();
/** Eval-load a toolkit module by name ("terrain.js"); concurrent callers share one fetch. */
export function loadEidoModule(name) {
  if (!eidoModules.has(name)) {
    const p = (async () => {
      const r = await fetch(`/library/eidoverse/${name}`);
      if (!r.ok) {
        const e = new Error(`module ${name}: ${r.status}`);
        e.status = r.status;
        throw e;
      }
      const src = await r.text();
      denoFiles.set(`eidoverse/${name}`, new TextEncoder().encode(src));
      (0, eval)(src);
    })();
    eidoModules.set(name, p);
    // Keep 404 cached (optional -extras absent on this server); evict transient network/5xx errors so retries can re-fetch.
    p.catch((e) => { if (e?.status !== 404 && eidoModules.get(name) === p) eidoModules.delete(name); });
  }
  return eidoModules.get(name);
}

export { VRMUtils, skeletonClone };
