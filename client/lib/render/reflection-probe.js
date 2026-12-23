// reflection-probe — inside a `reflection-probe`'s box (componentspec; Godot's ReflectionProbe) metal, glass and polish reflect
// the room instead of the sky. Reflections only: how brightly a matte wall is lit does not change.
//
// Each viewer's own page photographs the room, once, from the middle of its box: what stands still there (static-room.js), lit
// as it stands, with the sky in its windows. Six small pictures, one a frame, then three's blur chain (PMREM). It is taken
// again when the room, its lamps or the hour have changed. Godot's UPDATE_ONCE is this without the last part, which there is
// the maker's to ask for. Not while a headset session presents: what is owed waits for its end.
//
// One texture, in the sky's place. A lit material on WebGL 2 may read 16 and a lamp-lit one already does, so the rooms' pictures
// and the sky's reflection share one atlas, bound where the sky's own map was: no unit more. A world with no probe has none of
// this in its shaders; its first one compiles its lit materials again, once (twin-warm.js:
// ahead, a material a frame).
//
// Per fragment, in the order the boxes win (shared/zone.js reflectionProbesOf), each taking what those before it left, the sky
// the rest. The reflected ray is met with the box's walls (box projection, Lagarde's), so a reflection sits where the thing is.
// Godot leaves that off until asked; a probe here always has a box, and without it a wall two metres away reflects as if it
// were the horizon.
import { THREE, TSL, scene, camera, renderer, sun } from '../core.js';
import { bus, tee } from '../base.js';
import { state, onWorldChange } from '../state.js';
import { envTexture } from './envmap.js';
import { laneBusy } from './loadwork.js';
import { pending, P } from './scheduler.js';
import { ask, spent } from './framebudget.js';
import { warm, P_AMBIENT } from './warmqueue.js';
import { warmTwin } from './twin-warm.js';
import { aimOval } from './ovalspot.js';
import { discardNow } from './discard.js';
import { glowScale } from './lightrig.js';
import { staticSet, signatureOf, moves, touchesRoom } from './static-room.js';
import { foldOfView, reflectionProbesOf } from '../../../shared/zone.js';

/** What one world may ask of a visitor: the probes nearest the view, each one's largest meshes and strongest lamps. */
export const PROBE_BOUNDS = Object.freeze({ probes: 3, meshes: 256, points: 8, spots: 4 });
const FACE = 256, SKIN = 0.05;   // px a side; m past the box that still count as in it (its walls' own faces)
const QUIET_MS = 1500, HOUR_MS = 30000, EASE_MS = 500;
const SETTLE_MS = 60000;   // a world this new may still be waiting for its sky: a changed hour, or a sky painted anew, waits for quiet alone   // the world still for so long; an hour's change waits this long after the last picture; a new picture comes in over this

// the atlas: the sky's PMREM as three makes it from the 512 × 256 sky map, then the rooms'
const SKY = { x: 0, w: 384, h: 512, mip: 7 }, ROOM = { x: 384, w: 3 * FACE, h: 4 * FACE, mip: Math.log2(FACE) };
const W = ROOM.x + ROOM.w * PROBE_BOUNDS.probes, H = ROOM.h;

// ---- the environment every lit material reads while a probe is about ----
const N = PROBE_BOUNDS.probes, arr = (T) => TSL.uniformArray(Array.from({ length: N }, () => new T())).setGroup(TSL.renderGroup);
let rig = null;   // { atlas, pmrem, sky, toBox, half, look, count, node }
/** three's own PMREM read, out of the slab at `x` of the atlas (its cube-to-square map is not exported, so its node is borrowed and only where it reads is changed). */
function slab(atlas, { w, h, mip }, x, dir, level) {
  const stand = new THREE.Texture(); stand.isRenderTargetTexture = true; stand.mapping = THREE.CubeUVReflectionMapping;
  const n = TSL.pmremTexture(stand, dir, level), t = TSL.texture(atlas.texture), read = t.sample.bind(t);
  t.sample = (uv) => read(TSL.vec2(uv.x.mul(w).add(x).div(W), uv.y.mul(h / H)));
  n._texture = t; n._width.value = 1 / w; n._height.value = 1 / h; n._maxMip.value = mip;
  n._generator = { dispose() {} }; n.updateBefore = () => {}; n.updateBeforeType = THREE.NodeUpdateType.NONE;
  return n;
}
class RoomEnvironmentNode extends THREE.TempNode {
  static get type() { return 'RoomEnvironmentNode'; }
  constructor(r) { super('vec3'); this.reflections = r; }
  getCacheKey() { return this.id; }   // what it reads changes; the shader it makes does not
  setup(builder) {
    const { atlas, toBox, half, look, count } = this.reflections, { positionWorld, vec3, vec4, float, int, max, min, clamp, sign, If, Loop, Fn } = TSL;
    const dir = builder.context.getUV(this, builder), level = builder.context.getTextureLevel(this);
    // three asks twice: for the reflection, and at full blur along the normal for the diffuse light. The second also feeds a
    // metal's inner bounces, so a metal (which has no diffuse) takes the room there too; everything else keeps the sky's
    const diffuse = level !== TSL.roughness && level !== TSL.clearcoatRoughness;   // the diffuse one asks at a constant, which arrives wrapped
    return Fn(() => {
      const d = dir.toVar(), room = vec3(0).toVar(), left = float(1).toVar();
      Loop({ start: int(0), end: count, type: 'int', name: 'probe' }, ({ probe: i }) => {
        const m = toBox.element(i), e = half.element(i), p = m.mul(vec4(positionWorld, 1)).xyz.toVar();
        const off = max(p.abs().sub(e.xyz).sub(SKIN), 0).length();
        const w = clamp(float(1).sub(off.div(max(e.w, 0.0001))), 0, 1).mul(look.element(i).x).mul(left).mul(diffuse ? TSL.metalness : 1).toVar();
        If(w.greaterThan(0.001), () => {
          let at = d;
          if (!diffuse) {
            const r = m.mul(vec4(d, 0)).xyz.toVar(), from = clamp(p, e.xyz.negate(), e.xyz).toVar();
            const s = sign(r).add(float(0.5)).sign(), far = s.mul(e.xyz).sub(from).div(s.mul(max(r.abs(), 0.00001)));   // never a division by 0
            at = vec4(from.add(r.mul(min(far.x, min(far.y, far.z)))), 0).mul(m).xyz;   // back to world directions: the box's turn, transposed
          }
          room.addAssign(slab(atlas, ROOM, look.element(i).y.mul(ROOM.w).add(ROOM.x), at, level).mul(w)); left.subAssign(w);
        });
      });
      return slab(atlas, SKY, SKY.x, d, level).mul(left).add(room);
    })();
  }
}
const _at = new THREE.Vector3();
/** A PMREM into its place. Both backends copy memory as it lies, and WebGL's rows run the other way: a short slab hangs from the top there. */
function put(target, { h }, x) { renderer.initRenderTarget(rig.atlas); renderer.copyTextureToTexture(target.texture, rig.atlas.texture, null, _at.set(x, renderer.backend.isWebGLBackend ? H - h : 0, 0)); }
/** `early`: nothing is drawn yet, so nothing needs making again. */
function install(early) {
  const atlas = new THREE.RenderTarget(W, H, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false }); atlas.texture.name = 'reflections';
  // two generators: one keeps its shaders for one size of picture, and the sky's and a room's differ
  rig = { born: performance.now(), atlas, pmrem: new THREE.PMREMGenerator(renderer), rooms: new THREE.PMREMGenerator(renderer), out: null, sky: null, skyVersion: -1, toBox: arr(THREE.Matrix4), half: arr(THREE.Vector4), look: arr(THREE.Vector4), count: TSL.uniform(0, 'int').setGroup(TSL.renderGroup) };
  drawSky();
  const mine = rig, node = new RoomEnvironmentNode(rig), wear = () => { if (rig === mine) { scene.environmentNode = node; rig.worn = true; } };
  if (early) wear(); else void warmTwin({ environmentNode: node }, () => rig === mine).catch(() => {}).then(wear);   // a furnished world: its programs first, or every frame waits for all of them
}
function uninstall() {
  if (!rig) return; scene.environmentNode = null; rig.atlas.dispose(); rig.pmrem.dispose(); rig.rooms.dispose(); rig.out?.dispose(); rig.sky?.dispose(); rig = null;
  held.clear(); job = null; clearProxy();
}
/** The sky's reflection, made as three makes it when nothing stands between (PMREMNode), whenever the sky is painted anew. */
function drawSky() { const env = envTexture(); if (rig.skyVersion === env.pmremVersion) return; rig.skyVersion = env.pmremVersion; const xr = renderer.xr.enabled; renderer.xr.enabled = false; try { rig.sky = rig.pmrem.fromEquirectangular(env, rig.sky); put(rig.sky, SKY, SKY.x); } finally { renderer.xr.enabled = xr; } }

// ---- the room as it is photographed ----
// Every light it can have is born with it: three keys every lit program by the lights there are, so one more would build them again
const proxy = { scene: null, meshes: new Map(), points: [], spots: [], hemi: null, ambient: null, sun: null, fill: null, cube: null, target: null, compiled: new Set() };
const plain = new WeakMap();   // a material -> what stands for it: its colour, maps and glow, lit plainly; a few programs, not one for each
function plainOf(src) {
  const basic = src.isMeshBasicMaterial || src.isMeshBasicNodeMaterial, key = !!src.map + '|' + !!src.emissiveMap + '|' + src.colorNode?.uuid + '|' + src.emissiveNode?.uuid;
  let m = plain.get(src);
  if (!m || m.userData.key !== key) {
    m = new (basic ? THREE.MeshBasicNodeMaterial : THREE.MeshLambertNodeMaterial)(); m.name = 'room picture'; m.fog = false; m.userData.key = key; plain.set(src, m);
    if (src.colorNode?.isNode) m.colorNode = src.colorNode; if (src.emissiveNode?.isNode && !basic) m.emissiveNode = src.emissiveNode;
  }
  for (const k of ['map', 'emissiveMap', 'alphaMap', 'alphaTest', 'side', 'vertexColors', 'emissiveIntensity', 'flatShading']) if (k in m && src[k] !== undefined) m[k] = src[k];
  // a metal has no colour of its own to light: as bright as paint it would stand in the picture as a white thing
  if (src.color) m.color.copy(src.color).multiplyScalar(1 - 0.65 * (basic ? 0 : src.metalness ?? 0)); if (src.emissive && m.emissive) m.emissive.copy(src.emissive);
  return m;
}
function clearProxy() { for (const m of proxy.meshes.values()) discardNow(m); proxy.meshes.clear(); proxy.target?.dispose(); proxy.sun?.shadow.dispose(); proxy.compiled.clear(); proxy.scene = proxy.target = proxy.cube = proxy.sun = null; proxy.points = []; proxy.spots = []; }
function makeProxy() {
  const sc = proxy.scene = new THREE.Scene(), add = (l) => { sc.add(l); if (l.target) sc.add(l.target); return l; };
  sc.backgroundNode = TSL.texture(envTexture(), TSL.equirectUV(TSL.positionWorldDirection)).level(0);   // the sky through the windows, as bright as a mirror outdoors shows it
  for (let i = 0; i < PROBE_BOUNDS.points; i++) proxy.points.push(add(new THREE.PointLight(0, 0)));
  for (let i = 0; i < PROBE_BOUNDS.spots; i++) { const l = add(new THREE.SpotLight(0, 0)); aimOval(l, null); proxy.spots.push(l); }   // told round now, so its program has room for an oval later
  proxy.hemi = add(new THREE.HemisphereLight(0, 0, 0)); proxy.ambient = add(new THREE.AmbientLight(0, 0)); proxy.fill = add(new THREE.DirectionalLight(0, 0));
  const s = proxy.sun = add(new THREE.DirectionalLight(0, 0)); s.castShadow = true; s.shadow.mapSize.set(1024, 1024); s.shadow.autoUpdate = false; s.shadow.normalBias = 0.03;
  proxy.target = new THREE.CubeRenderTarget(FACE, { type: THREE.HalfFloatType, generateMipmaps: false }); proxy.cube = new THREE.CubeCamera(0.05, 500, proxy.target);
}
function fillProxy(p, { meshes, lights }) {
  if (!proxy.scene) makeProxy();
  const sc = proxy.scene, want = new Set(meshes);
  for (const [src, m] of proxy.meshes) if (!want.has(src)) { sc.remove(m); discardNow(m); proxy.meshes.delete(src); }
  for (const x of meshes) {
    const mat = Array.isArray(x.material) ? x.material.map(plainOf) : plainOf(x.material); let m = proxy.meshes.get(x);
    if (!m || m.geometry !== x.geometry || !!m.isInstancedMesh !== !!x.isInstancedMesh || (x.isInstancedMesh && m.count !== x.count)) {
      if (m) { sc.remove(m); discardNow(m); }
      m = x.isInstancedMesh ? new THREE.InstancedMesh(x.geometry, mat, x.count) : new THREE.Mesh(x.geometry, mat); m.matrixAutoUpdate = false; m.castShadow = m.receiveShadow = true; proxy.meshes.set(x, m); sc.add(m);
    }
    m.material = mat; if (x.isInstancedMesh) { m.instanceMatrix.copy(x.instanceMatrix); m.instanceMatrix.needsUpdate = true; m.boundingSphere = null; }
    m.matrix.copy(x.matrixWorld); m.matrixWorld.copy(x.matrixWorld);
  }
  const day = glowScale(), byKind = { points: lights.filter((L) => !L.spot), spots: lights.filter((L) => L.spot) };
  for (const kind of ['points', 'spots']) proxy[kind].forEach((l, i) => {
    const L = byKind[kind][i]; l.intensity = L ? L.intensity * (L.dayAware ? day : 1) : 0; if (!L) return;
    l.color.set(L.color); l.distance = L.range; l.decay = L.decay; l.position.copy(L.pos);
    if (L.spot) { l.angle = L.spot.angle; l.penumbra = L.spot.angle > 0 ? clamp01((L.spot.angle - (L.spot.inner ?? 0)) / L.spot.angle) : 0; l.target.position.copy(L.pos).add(L.dir); aimOval(l, L.oval, L.turn); }
  });
  // the lights that are everywhere, as the live scene has them now
  const own = (test) => scene.children.find((l) => l[test] && l !== sun), h = own('isHemisphereLight'), a = own('isAmbientLight'), f = own('isDirectionalLight');
  if (h) { proxy.hemi.color.copy(h.color); proxy.hemi.groundColor.copy(h.groundColor); proxy.hemi.position.copy(h.position); } proxy.hemi.intensity = h?.intensity ?? 0;
  if (a) proxy.ambient.color.copy(a.color); proxy.ambient.intensity = a?.intensity ?? 0;
  if (f) { proxy.fill.color.copy(f.color); proxy.fill.position.copy(f.position); } proxy.fill.intensity = f?.intensity ?? 0;
  const c = _at.set(...p.center), reach = Math.hypot(...p.size) / 2 + 2, cam = proxy.sun.shadow.camera;
  proxy.sun.color.copy(sun.color); proxy.sun.intensity = sun.intensity; proxy.sun.target.position.copy(c); proxy.sun.position.copy(sun.position).sub(sun.target.position).normalize().multiplyScalar(4 * reach).add(c);
  cam.left = cam.bottom = -reach; cam.right = cam.top = reach; cam.near = 0.1; cam.far = 8 * reach; cam.updateProjectionMatrix(); proxy.sun.shadow.needsUpdate = true;
  proxy.cube.position.copy(c); proxy.cube.updateMatrixWorld(true); sc.updateMatrixWorld(true);
  if (proxy.cube.coordinateSystem !== renderer.coordinateSystem) { proxy.cube.coordinateSystem = renderer.coordinateSystem; proxy.cube.updateCoordinateSystem(); }
}
const clamp01 = (x) => Math.min(1, Math.max(0, x));

// ---- which, and when ----
const held = new Map();   // probe id -> { slot, sig, hour, at, from }: its picture, and where in the atlas
let everDrawn = false;   // the world has stood loaded once: its programs exist
let plans = [], job = null, dirtyAt = 0, waited = 0, off = null, lookAt = 0, shots = 0;
const boxOf = (p) => { const b = new THREE.Box3(), q = new THREE.Quaternion(...p.q), h = p.size.map((x) => x / 2), c = new THREE.Vector3(...p.center), v = new THREE.Vector3();
  for (let i = 0; i < 8; i++) b.expandByPoint(v.set(i & 1 ? h[0] : -h[0], i & 2 ? h[1] : -h[1], i & 4 ? h[2] : -h[2]).applyQuaternion(q).add(c)); return b; };
const SHAPES = new Set(['reflection-probe', 'zone', 'disabled']);
const touch = () => { dirtyAt = performance.now(); };
onWorldChange((ev) => {
  if (ev?.type === 'reset') { plans = []; uninstall(); everDrawn = false; }
  if (ev?.type === 'change' && (ev.what === 'pose' || ev.what === 'born') && moves(ev.id)) return;
  const { what, comp: name } = ev ?? {};   // the event names a component (state.js), not a bag
  if (name === 'reflection-probe' || (touchesRoom(ev) && (plans.length || ev.type !== 'change' || what === 'born' || what === 'gone' || what === 'parent' || SHAPES.has(name)))) touch();
});
bus.on?.('lanes-idle', () => { if (plans.length) touch(); });
const anyProbe = (st) => { const es = st?.entities; if (es) for (const id in es) if (es[id]?.['reflection-probe'] !== undefined) return true; return false; };
const _eye = new THREE.Vector3();
/** The probes drawn: the nearest the view, one with a picture holding its place for a metre, in the order they win. */
function nearest() {
  camera.getWorldPosition(_eye);
  const keep = new Set(plans.map((p) => ({ p, d: Math.max(0, p.box.distanceToPoint(_eye) - (held.has(p.id) ? 1 : 0)) })).sort((a, b) => a.d - b.d).slice(0, N).map((x) => x.p.id));
  return plans.filter((p) => keep.has(p.id));
}
const q = (x, n) => Math.round(x * n);
/** The hour as a room sees it, coarse: a sky repainted every second is one picture until it looks different. */
const hourNow = () => { const h = scene.children.find((l) => l.isHemisphereLight), s = sun.position.clone().normalize(); return [q(glowScale(), 10), q(h?.intensity ?? 0, 10), q(sun.intensity, 5), ...s.toArray().map((v) => q(v, 12)), sun.color.getHex() & 0xe0e0e0].join(); };

function replan(early) {
  dirtyAt = 0;
  plans = off || !anyProbe(state.st) ? [] : reflectionProbesOf(foldOfView(state.st)).map((p) => ({ ...p, box: boxOf(p) }));
  if (!plans.length) { uninstall(); return; }
  if (!rig) install(early);
  for (const h of held.values()) h.look = true;   // its room may have changed: compared before it is photographed again
}
/** The next probe that owes a picture, begun. */
function nextShot(now) {
  const near = nearest(), ids = new Set(near.map((p) => p.id)), hour = hourNow();
  for (const p of near) {
    const h = held.get(p.id), fresh = now - rig.born < SETTLE_MS, late = h && (h.hour !== hour || (fresh && h.sky !== rig.skyVersion)) && now - h.at > (fresh ? QUIET_MS : HOUR_MS);
    if (h && !h.look && !late) continue;
    const set = staticSet([p.box], { meshes: PROBE_BOUNDS.meshes, lights: PROBE_BOUNDS.points + PROBE_BOUNDS.spots }), sig = JSON.stringify([p.center, p.q, p.size, signatureOf(set)]);
    if (h) { h.look = false; if (h.sig === sig && !late) continue; }
    let slot = h?.slot ?? [...Array(N).keys()].find((i) => ![...held.values()].some((x) => x.slot === i));
    if (slot === undefined) { const [gone, x] = [...held].find(([id]) => !ids.has(id)); held.delete(gone); slot = x.slot; }
    fillProxy(p, set); job = { p, slot, sig, hour, sky: rig.skyVersion, step: 'warm' }; void compile(job); return;
  }
}
/** Its programs first, a kind a frame through the warm queue, so no face waits for one. */
async function compile(j) {
  const kinds = [];
  for (const m of proxy.meshes.values()) for (const mat of [].concat(m.material)) { const k = `${mat.uuid}|${mat.version}|${Object.keys(m.geometry.attributes)}|${!!m.isInstancedMesh}`; if (!proxy.compiled.has(k)) { proxy.compiled.add(k); kinds.push(m); } }
  for (const m of kinds) await warm('reflection probe', async () => {
    if (job !== j) return; const rt = renderer.getRenderTarget(); let done;
    renderer.setRenderTarget(proxy.target, 0); try { done = renderer.compileAsync(m, proxy.cube.children[0], proxy.scene); } finally { renderer.setRenderTarget(rt); } await done;
  }, { p: P_AMBIENT });
  // the blur chain's own shaders: three makes them for a size of picture when it first meets one, inside the frame that needs them
  const r = rig?.rooms; if (job !== j || !r) return;
  r._setSizeFromTexture(proxy.target.texture); rig.out ??= r._allocateTarget(false); r._init(rig.out);
  await warm('reflection probe', async () => { if (rig?.rooms === r) await r.compileCubemapShader(); }, { p: P_AMBIENT });
  for (const m of ['_ggxMaterial', '_blurMaterial']) await warm('reflection probe', async () => { if (rig?.rooms === r && r[m]) await r._compileMaterial(r[m]); }, { p: P_AMBIENT });
  if (job === j) j.step = 0;
}
function stepShot() {
  if (job.step === 'warm') return;
  const g = ask('reflection probe', { gpu: true, waited }); if (!g) { waited++; return; } waited = 0;
  const t0 = performance.now(), rt = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), xr = renderer.xr.enabled, clear = renderer.autoClear;
  try {
    renderer.xr.enabled = false; renderer.autoClear = true;
    if (job.step < 6) { renderer.setRenderTarget(proxy.target, job.step); renderer.render(proxy.scene, proxy.cube.children[job.step]); job.step++; }
    else {
      proxy.target.texture.needsPMREMUpdate = true; rig.out = rig.rooms.fromCubemap(proxy.target.texture, rig.out); put(rig.out, ROOM, ROOM.x + ROOM.w * job.slot);
      const h = held.get(job.p.id); held.set(job.p.id, { slot: job.slot, sig: job.sig, hour: job.hour, sky: job.sky, at: t0, from: h?.from ?? t0, look: false }); job = null; shots++;
    }
  } catch (e) { fail(e); } finally { renderer.setRenderTarget(rt, face); renderer.xr.enabled = xr; renderer.autoClear = clear; spent('reflection probe', performance.now() - t0, null, g); }
}
function fail(e) { off = String(e?.message ?? e).slice(0, 300); tee(`[probe] reflections indoors failed, off on this page: ${off}`); plans = []; uninstall(); }

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), ONE = new THREE.Vector3(1, 1, 1);
/** The boxes into the shader, by the order they win. */
function write(now) {
  let n = 0;
  for (const p of plans) {
    const h = held.get(p.id); if (!h) continue;
    rig.toBox.array[n].copy(_m.compose(_at.set(...p.center), _q.set(...p.q).normalize(), ONE).invert());
    rig.half.array[n].set(p.size[0] / 2, p.size[1] / 2, p.size[2] / 2, p.blend); rig.look.array[n].set(p.weight * clamp01((now - h.from) / EASE_MS), h.slot, 0, 0); n++;
  }
  rig.count.value = n;
}
/** The frame loop's step, after the sky's and the lamps'. */
export function updateReflectionProbes() {
  if (globalThis.__gpuLost?.fired || renderer.initialized === false) return;
  const now = performance.now(), quiet = !laneBusy() && pending(P.FAR) === 0 && state.hydrated;
  try {
    // the shaders are made with it from the start in a world that has one; a change to a room waits for quiet
    if (dirtyAt && (now - dirtyAt > QUIET_MS && quiet || (!rig && !everDrawn && state.hydrated && anyProbe(state.st)))) { const early = !quiet || now - dirtyAt <= QUIET_MS; replan(early && !everDrawn); if (early && plans.length) touch(); }
    if (quiet) everDrawn = true;
    if (!rig) return;
    drawSky();
    if (renderer.xr?.isPresenting !== true) { if (job) stepShot(); else if (quiet && !dirtyAt && now - lookAt > 500) { lookAt = now; nextShot(now); } }
    if (rig) write(now);
  } catch (e) { fail(e); }
}
export const reflectionProbeDebug = () => ({ off, installed: !!rig?.worn, shots, probes: plans.map((p) => p.id), shown: rig ? rig.look.array.slice(0, rig.count.value).map((v) => +v.x.toFixed(2)) : [], held: Object.fromEntries([...held].map(([id, h]) => [id, { slot: h.slot }])),
  taking: job && [job.p.id, job.step], atlas: rig ? [W, H] : null, proxy: { meshes: proxy.meshes.size } });
