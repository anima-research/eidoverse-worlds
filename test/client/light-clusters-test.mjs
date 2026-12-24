// THE LAMPS PAST THE POOL (client/lib/render/cluster-bin.js, cluster-lights.js, light-rig.js writeClusters).
//
// A lamp the pool had no slot for lit nothing (missing-features A6). It is now listed in a grid of the view's cells and lit
// where it reaches. Headless: the grid's arithmetic, and which lamps the rig sends to it. That a pixel is then the same
// colour through either path is render-clusters-check (a browser).
// Each row names the one fault it is here for; each was seen red for it (--mutants lists how).
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register({ url: 'http://localhost/?slots=4' });
HTMLCanvasElement.prototype.getContext = function () { const a = new Proxy(function () {}, { get: (_t, k) => (k === 'width' ? 100 : a), apply: () => a, set: () => true }); return new Proxy({}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : a) }); };
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { suite } from '../gate/suite.ts';
const HERE = import.meta.dir; const here = (p) => `${HERE}/${p.replace(/^\.\//, '')}`;
plugin({ name: 'core-stub', setup(build) {
  stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+(render\/)?load-work\.js$/, () => ({ path: here('../stubs/load-work-stub.mjs') }));
} });
const { THREE, camera } = await import('../stubs/core-stub.mjs');
const { GRID, gridLength, binLights, lampsAt } = await import('../../client/lib/render/cluster-bin.js');
const rig = await import('../../client/lib/render/light-rig.js');
const S = suite('light-clusters');
const check = (name, ok, note) => S.check(name, ok, note);

// ---- the grid ----
const out = new Float32Array(gridLength()), count = new Uint8Array(GRID.nx * GRID.ny * GRID.nz);
let seed = 7; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const persp = (fov, aspect) => { const c = new THREE.PerspectiveCamera(fov, aspect, 0.15, 20000); c.position.set(1, 2.5, 9); c.lookAt(0, 1, 0); c.updateMatrixWorld(true); c.matrixWorldInverse.copy(c.matrixWorld).invert(); return c; };
const flipY = (c) => { c.projectionMatrix.elements[5] *= -1; c.projectionMatrix.elements[9] *= -1; return c; };   // as three flips it to draw into a render target
const ortho = () => { const c = new THREE.OrthographicCamera(-12, 12, 8, -8, 0.1, 80); c.position.set(4, 14, 10); c.lookAt(0, 0, 0); c.updateMatrixWorld(true); c.matrixWorldInverse.copy(c.matrixWorld).invert(); return c; };
// both eyes of a headset as three's XRManager hands them to a render: one ArrayCamera whose own matrices are the eyes'
// union (setProjectionFromUnion: behind and between the eyes, wide enough for both). The grid is built from that camera.
const stereo = () => { const ipd = 0.064, eyes = [-1, 1].map((sgn) => { const e = new THREE.PerspectiveCamera(96, 0.9, 0.15, 20000); e.position.set(1 + sgn * ipd / 2, 2.5, 9); e.rotation.set(-0.15, 0.1, 0); e.updateMatrixWorld(true); e.matrixWorldInverse.copy(e.matrixWorld).invert(); return e; });
  const half = Math.atan(Math.tan((96 / 2) * Math.PI / 180) * 0.9), back = (ipd / 2) / Math.tan(half);   // the union's eye sits `back` behind the pair
  const u = new THREE.PerspectiveCamera(96, 0.9, 0.15 + back, 20000); u.position.set(1, 2.5, 9); u.rotation.set(-0.15, 0.1, 0); u.translateZ(back); u.updateMatrixWorld(true); u.matrixWorldInverse.copy(u.matrixWorld).invert(); u.eyes = eyes; return u; };
const scatter = (n) => { const L = new Float32Array(n * 4); for (let i = 0; i < n; i++) L.set([(rnd() - 0.5) * 30, rnd() * 5, (rnd() - 0.5) * 30, 2 + rnd() * 8], i * 4); return L; };
const reach = (L, i, p) => Math.hypot(L[i * 4] - p[0], L[i * 4 + 1] - p[1], L[i * 4 + 2] - p[2]) <= L[i * 4 + 3];
// every lamp that reaches a point must be in the list of that point's cell: a lamp left out is a dark block on screen
function missed(cam, L, n, points) {
  const v = cam.matrixWorldInverse.elements, P = cam.projectionMatrix.elements; binLights(out, count, v, P, cam.near, L, n);
  let miss = 0, listed = 0, cells = 0;
  for (const p of points) { const list = lampsAt(out, v, P, cam.near, p); cells++; listed += list.length; for (let i = 0; i < n; i++) if (reach(L, i, p) && !list.includes(i)) miss++; }
  return { miss, mean: listed / cells };
}
// points a camera draws: inside its picture, past its near plane
const seenBy = (cam, k) => { const pts = [], v = new THREE.Vector3(); for (let tries = 0; pts.length < k && tries < 100000; tries++) { v.set((rnd() - 0.5) * 30, rnd() * 5, (rnd() - 0.5) * 30); const d = v.clone().applyMatrix4(cam.matrixWorldInverse), c = d.clone().applyMatrix4(cam.projectionMatrix); if (-d.z > cam.near && Math.abs(c.x) <= 1 && Math.abs(c.y) <= 1) pts.push(v.toArray()); } return pts; };
console.log('THE GRID — a point finds every lamp that reaches it, and few that do not');
{
  const L = scatter(24);
  for (const [name, cam] of [['a level view', persp(55, 16 / 9)], ['a view drawn into a render target (y flipped)', flipY(persp(70, 1))], ['an orthographic view', ortho()]]) {
    const pts = seenBy(cam, 400), r = missed(cam, L, 24, pts);
    check(`CB1 ${name}: no lamp that reaches a point is missing from its cell`, r.miss === 0 && pts.length === 400, `${r.miss} missing over ${pts.length} points`);
  }
  const u = stereo(); let miss = 0;
  let seen = 0;
  for (const e of u.eyes) { const pts = seenBy(e, 400); seen += pts.length; miss += missed(u, L, 24, pts).miss; }
  check('CB1 a headset: what either eye sees finds its lamps in the grid built from the pair’s union camera', miss === 0 && seen === 800, `${miss} missing over ${seen} points`);
  const r = missed(persp(55, 16 / 9), L, 24, seenBy(persp(55, 16 / 9), 400));
  check('CB3 a cell lists a few of the 24 scattered lamps, not all of them (it culls)', r.mean < 8, `mean ${r.mean.toFixed(1)} per cell`);
}
{
  const cam = persp(55, 16 / 9), L = new Float32Array(40 * 4); for (let i = 0; i < 40; i++) L.set([0, 1, 0, 6], i * 4);
  const dropped = binLights(out, count, cam.matrixWorldInverse.elements, cam.projectionMatrix.elements, cam.near, L, 40);
  const list = lampsAt(out, cam.matrixWorldInverse.elements, cam.projectionMatrix.elements, cam.near, [0, 1, 0]);
  check('CB4 a full cell keeps the first of the list (the rig writes best first) and counts what it turned away', list.length === GRID.per && list.every((v, i) => v === i) && dropped > 0, `${list.length} listed, first ${list.slice(0, 3)}, dropped ${dropped}`);
}
{
  // the grid is 311 KB: sent to the card when a lamp or the drawing camera changed, and not otherwise
  const { makeClusterLights } = await import('../../client/lib/render/cluster-lights.js'), { TSL } = await import('../stubs/core-stub.mjs');
  const u = (value) => ({ value, setGroup() { return this; } }), C = makeClusterLights(THREE, { ...TSL, uniform: u, renderGroup: {} }, {});
  let sent = 0; const renderer = { _textures: { updateTexture() { sent++; } } }, draw = (camera) => { sent = 0; C.node.updateBefore({ camera, renderer }); return sent; };
  const cam = persp(55, 16 / 9), other = persp(80, 1), lamp = { pos: new THREE.Vector3(0, 1, 0), color: new THREE.Color(1, 0.3, 0.1), intensity: 12, range: 6, decay: 2, spot: null };
  C.write([lamp]); const got = { first: draw(cam) };
  C.write([lamp]); got.still = draw(cam); got.otherCamera = draw(other); got.back = draw(cam);
  cam.position.x += 0.01; cam.updateMatrixWorld(true); cam.matrixWorldInverse.copy(cam.matrixWorld).invert(); got.walked = draw(cam);
  lamp.intensity = 11; C.write([lamp]); got.dimmed = draw(cam); C.write([lamp, lamp]); got.oneMore = draw(cam); C.write([]); got.none = draw(cam); C.write([lamp, lamp]); got.again = draw(cam);
  check('CB5 the grid goes to the card when a lamp or the drawing camera changed, and never otherwise', JSON.stringify(got) === JSON.stringify({ first: 1, still: 0, otherCamera: 1, back: 1, walked: 1, dimmed: 1, oneMore: 1, none: 0, again: 1 }), JSON.stringify(got));
}

// ---- the rig ----
camera.fov = 52; camera.aspect = 16 / 9; camera.near = 0.1; camera.far = 500; camera.updateProjectionMatrix();
const aim = (pos, target) => { camera.position.set(...pos); camera.lookAt(...target); camera.updateMatrixWorld(true); };
let t = 1000; const tick = (ms = 700) => { t += ms; rig.updateRig(t); };
const D = () => rig.rigDebug(), lit = (k) => D().requests.find((r) => r.key === k)?.lit ?? null;
const slotLevel = (k) => { const d = D(), r = d.requests.find((x) => x.key === k); return r && r.slot >= 0 ? d.slotState[r.slot].intensity : null; };
console.log('THE RIG — 4 slots, 7 lamps in a row away from the eye, one spot');
aim([0, 1.5, 3], [0, 1.5, -20]);
const ROW = [0, 1, 2, 3, 4, 5, 6].map((i) => `row:${i}`);
ROW.forEach((k, i) => rig.requestLight(k, { authored: true, intensity: 12, range: 6, pos: [0, 2, -2 - 3 * i] }));
for (let i = 0; i < 3; i++) tick();
{
  const d = D(), pool = ROW.filter((k) => lit(k) === 'pool'), grid = ROW.filter((k) => lit(k) === 'grid');
  check('CR1 the lamps past the pool are lit from the grid, not dark', pool.length === 4 && grid.length === 3, `pool ${pool} grid ${grid}`);
  check('CR2 no lamp is in the pool and the grid in one frame (it would be lit twice)', d.clusters.keys.every((k) => lit(k) === 'grid') && d.clusters.lamps === 3, JSON.stringify(d.clusters.keys));
  check('CR3 the grid’s list is best first: nearest of the rest', d.clusters.keys.join() === 'row:4,row:5,row:6', d.clusters.keys.join());
}
rig.requestLight('far-important', { authored: true, keep: true, intensity: 12, range: 6, pos: [0, 2, -60] });
rig.requestLight('lamp-spot', { authored: true, intensity: 20, range: 8, pos: [1, 3, -6], spot: { angle: 0.5, inner: 0.3 } });
rig.requestLight('lamp-spot2', { authored: true, intensity: 20, range: 8, pos: [1, 3, -9], spot: { angle: 0.5, inner: 0.3 } });
rig.requestLight('lamp-spot3', { authored: true, intensity: 20, range: 8, pos: [1, 3, -30], spot: { angle: 0.5, inner: 0.3 } });
for (let i = 0; i < 3; i++) tick();
{
  check('CR4 an important lamp takes a pool slot; the lamp it displaced goes on from the grid', lit('far-important') === 'pool' && lit('row:3') === 'grid', `${lit('far-important')} ${lit('row:3')}`);
  check('CR5 a spot past the 2 spot slots is lit from the grid', lit('lamp-spot3') === 'grid' && lit('lamp-spot') === 'pool', `${lit('lamp-spot')} ${lit('lamp-spot2')} ${lit('lamp-spot3')}`);
}
// the eye walks to the far end and turns back: the pool changes hands, frame by frame
aim([0, 1.5, -22], [0, 1.5, 20]);
{
  const dim = [], arrived = new Set();
  for (let f = 0; f < 30; f++) { tick(16);
    for (const k of ROW) { const how = lit(k);
      if (how === 'pool') { arrived.add(k); if (slotLevel(k) !== 12) dim.push(`${k}@${f}:${slotLevel(k)}`); } } }
  check('CR7 a lamp that comes to the pool from the grid is at full from its first frame there (no fade through dark)', arrived.size > 0 && dim.length === 0, `${[...arrived]} dim: ${dim.slice(0, 6).join(' ')}`);
}
rig.requestLight('new', { authored: true, keep: true, intensity: 12, range: 6, pos: [0, 2, -20] }); tick(16);
check('CR8 a lamp switched on in a pool slot still fades in', slotLevel('new') !== null && slotLevel('new') < 12, `level ${slotLevel('new')}`);

{ // ---- PK: while a shown bake holds lamps (render/gi.js setBakedLamps), the pool is as many slots as there are live lamps ----
  for (const r of rig.rigDebug().requests) rig.releaseLight(r.key);
  let T = 9e6; const turn = () => new Promise((r) => setImmediate(r)), go = async (ms) => { rig.updateRig(T += ms); await turn(); rig.updateRig(T += 16); };
  const live = () => rig.rigDebug().slotsLive.join(), inScene = () => rig.rigDebug()._slots.map((l) => (l.parent ? 1 : 0)).join(''), slot = (k) => rig.rigDebug().requests.find((r) => r.key === k)?.slot;
  for (let i = 0; i < 6; i++) rig.requestLight(`complight:pk${i}`, { authored: true, intensity: 12, range: 8, pos: [i - 3, 2, -4] });
  await go(700); const all = [live(), inScene()], last = rig.rigDebug().requests.find((r) => r.slot === 3).key;   // the lamp in the slot that will be parked first
  rig.setBakedLamps(new Set(rig.rigDebug().requests.map((r) => r.key).filter((k) => k !== last))); await go(16); await go(rig.PARK_AFTER_MS - 1000); const soon = live();
  await go(1500); const parked = [live(), inScene(), slot(last)];
  rig.requestLight('lamp:body:pk', { intensity: 9, range: 6, pos: [0, 1, -3] }); rig.updateRig(T += 16); const waiting = rig.litBy('lamp:body:pk'); await go(16); await go(rig.PARK_AFTER_MS + 1000);
  const arrived = [live(), inScene(), rig.litBy('lamp:body:pk')];
  rig.setBakedLamps(null); await go(16); await go(rig.PARK_AFTER_MS + 1000); const dark = [live(), inScene(), rig.rigDebug().requests.filter((r) => r.lit).length];
  rig.rigDebug().holdPools(true); await go(16); const held = [live(), inScene()];
  check('PK1 a bake that holds five of six lamps leaves a pool of one slot, the rest out of the scene, but only after the pool has needed fewer for PARK_AFTER_MS; the live lamp keeps a slot that is still there',
    JSON.stringify([all, soon, parked]) === JSON.stringify([['4,2', '1111'], '4,2', ['1,0', '1000', 0]]), JSON.stringify([all, soon, parked]));
  check('PK2 a parked slot is not put back while the page lives (putting a light back froze the room): a lamp that arrives, and every lamp when the bake goes dark, is lit at once by the cluster grid or the slot that is left; the lab\'s switch brings them all back',
    waiting === 'grid' && JSON.stringify([arrived, dark, held]) === JSON.stringify([['1,0', '1000', 'grid'], ['1,0', '1000', 7], ['4,2', '1111']]), JSON.stringify([waiting, arrived, dark, held]));
  for (const r of rig.rigDebug().requests) rig.releaseLight(r.key);
}

if (process.argv.includes('--mutants')) console.log(`MUTANTS (each seen red, 12-22):
  CB1 flipped   clusterbin.js: y0/y1 from the (cy - rr)/(cy + rr) pair only, not all four → 0 lamps in a render target's cells
  CB1 (all four) binLights: the slice range from half the lamp's reach → lamps missing in every camera, the headset's union among them
  CB3           binLights: tile range forced to the whole picture → mean 24 per cell
  CB4           binLights: a full cell overwrites its last slot instead of dropping → the list no longer starts 0,1,2
  CB5           clusterlights.js: the test for a changed camera or lamp left out (as it was) → still: 1; left without the lamps → dimmed: 0
  CR1           lightrig.js: writeClusters not called from updateRig → grid empty, 3 lamps dark
  CR2           writeClusters: the _litAtFrame test removed → pool lamps in the grid too
  CR3 CR4       _ranked left in request order → the list starts with row:0
  CR5           _ranked built without _spotRanked → lamp-spot3 dark
  CR7           handOver: the clusters branch removed → the arriving lamp at 0 and fading in
  CR8           handOver: gain 1 for every arrival → level 12
  12-23: PK1 fitPools: the PARK_AFTER_MS wait removed → soon: 1,0;  assign: poolN() put back to N_SLOTS in the free-slot loop → the live lamp on a parked slot
  PK2 fitPools: the pool grows when it needs more (as it did until the freeze was measured) → arrived: 2,0;  _baked === null wanting every slot → dark: 4,2`);
S.done();
