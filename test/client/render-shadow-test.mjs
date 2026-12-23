// SHADOWS IN GODOT'S SHAPE: ONE DISK FOR EVERY LIGHT, A CASCADED SUN (client/lib/render/lightrig.js).
//
// R, 12-09: "very pixellated … pop from one pixel to another … some look much more pixellated than others … even at 4096
// they look kinda crummy." Measured on her GPU's twin (RTX 4080, Edge WebGPU, sky-lab): the sun was ONE 92 m map (45 mm
// texels at 2048, 22.5 mm at 4096), filtered by three r186's PCF at its default radius 1, and three's point filter reads
// that radius in cube-direction units, so a lamp's disk was HALF a texel: the blockiest of the three kinds. A caster moving
// 1 cm flipped texel-sized bumps along its shadow edge (the pop). Godot's shape, which this pins:
//   K   every light's PCF disk is 2 texels of its own map (Soft Low, Godot's default quality: quality_radius 2.0)
//   C   the sun is cascaded by default (PSSM, Godot's 4 splits), the cascades tiles of ONE atlas (one sampler; each tile
//       shadows.sunResolution / 2), split as Godot splits, each blended into the next over its last 10% and the last faded
//       from 80 m (no hard lines), its normal bias 2 texels of its own tile and its depth bias Godot's
//       (R 12-09 again, "worse than most": three's 2 CSM cascades left everything 10..100 m in ONE 212 m map of 10 cm texels,
//       its disk scaled to 0.2 texel and its normal bias 21 cm, so far shadows stepped in 10 cm and jumped at 10 m)
//   S   a still world stays still as the view strafes and turns (a bounding sphere per split, snapped to its texels)
//   G   the atlas follows the sun's shadow switch at once
//   F   a lamp's shadow fades in and out as it gains or loses a casting seat (R 12-09, "fade in and out rather than popping")
//   B   the cascades leave the 16-sampler budget room for ultra's 4 shadowed lamps
//   D   every light filters with ONE fixed kernel, no per-pixel noise (R 12-09: "popping around a lot with the avatar idling …
//       a weird hashmark/frosted checker glass"): three r186's 5 Vogel taps rotated by screen-space IGN are made for TAA to
//       average, and there is none here. Castaño's 5×5 (The Witness; Bevy's non-TAA default): 9 bilinear compare taps
//   Z   shadows by the size of the light (render/softshadow.js) cost a world that has none nothing
//   A   a lit face does not shadow itself under that kernel: the bias grows with the slope (R 12-09, banded steps on a
//       lamp-lit wall where the point lamp's cube face meets it at a glance, which the 2-texel disk of the same night began)
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register({ url: 'http://localhost/' });
HTMLCanvasElement.prototype.getContext = function () { const a = new Proxy(function () {}, { get: (_t, k) => (k === 'width' ? 100 : a), apply: () => a, set: () => true }); return new Proxy({}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 100 }) : a), set: () => true }); };
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { suite } from '../gate/suite.ts';
import * as THREE from '../../client/node_modules/three/build/three.module.js';
const HERE = import.meta.dir; const here = (p) => `${HERE}/${p.replace(/^\.\//, '')}`;
plugin({ name: 'core-stub', setup(build) {
  stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+(render\/)?loadwork\.js$/, () => ({ path: here('../stubs/loadwork-stub.mjs') }));
} });
localStorage.setItem('ew-settings', JSON.stringify({ v: 1, set: { tier: 'ultra' } }));   // R's tier: sun atlas 4096, 4 shadowed lamps asked
const { camera, sun, renderer } = await import('../stubs/core-stub.mjs');
camera.fov = 50; camera.aspect = 16 / 9; camera.near = 0.15; camera.far = 20000; camera.updateProjectionMatrix();
camera.position.set(0, 1.6, 3); camera.updateMatrixWorld(true);
const rig = await import('../../client/lib/render/lightrig.js');
const { settings } = await import('../../client/lib/settings.js');

const S = suite('render-shadow');
const check = (name, ok, note) => S.check(name, ok, note);
const near = (a, b, rel = 1e-6) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(b));
let t = 1000; const tick = () => { t += 16; rig.updateRig(t); };
tick();

// K
const d = rig.rigDebug();
const point = d._slots[0], spot = d._spotSlots[0];
const k = { sun: rig.kernelTexels(sun), point: rig.kernelTexels(point), spot: rig.kernelTexels(spot) };
check('K1 every light type filters over a disk of 2 texels of its own map (Godot Soft Low), the point lamp too', k.sun === 2 && k.point === 2 && k.spot === 2, k);

// C
const res = settings.get('shadows.sunResolution');
check('C0 (setup) ultra: the sun atlas is 4096', res === 4096, { res });
const cs = rig.sunCascades();
check('C1 the sun is cascaded by default: Godot\'s 4 splits, every cascade a tile of ONE map (one sampler)',
  rig.SUN_CASCADES === 4 && cs.length === 4 && rig.sunShadowMaps().length === 1, { cascades: rig.SUN_CASCADES, fitted: cs.length, maps: rig.sunShadowMaps().length });
check('C2 each cascade\'s tile is a quadrant of the atlas: 2048 at 4096', cs.every((c) => c.tile === res / 2), cs.map((c) => c.tile));
const farEnd = Math.min(camera.far, 100);
const ends = rig.splitEnds(4, camera.near, farEnd);
check('C3 the splits end where Godot\'s do: 0.1, 0.2, 0.5 of the 100 m max distance, then the max',
  cs.every((c, i) => near(c.end, ends[i])) && near(ends[0], camera.near + 0.1 * (farEnd - camera.near)) && near(ends[3], 100), { ends: cs.map((c) => c.end), want: ends });
check('C4 no hard line: each split blends over its last 10% (Godot\'s blend_splits), each cascade begins where the one before starts to blend, the last fades out from 80 m (fade_start 0.8)',
  cs.slice(0, 3).every((c, i) => near(c.blendFrom, 0.9 * ends[i]) && near(cs[i + 1].begin, c.blendFrom)) && near(cs[3].blendFrom, 0.8 * farEnd),
  cs.map((c) => [c.begin, c.blendFrom, c.end]));
check('C5 each cascade\'s normal bias is 2 texels of its own tile (Godot\'s directional default), so a far split is not biased as the near one',
  cs.every((c) => near(c.normalBias, 2 * c.texel)) && cs[3].texel > 4 * cs[0].texel, cs.map((c) => [c.normalBias, c.texel]));
const godotBias = (c) => -(0.1 / 100) * (c.width + 20) * 2;
check('C6 each cascade\'s depth bias is Godot\'s: shadow_bias / 100 × (diameter + pancake) × the disk, over its depth span (the lit-face grain without it)',
  cs.every((c) => c.bias < 0) && cs.every((c, i) => near(c.bias * (sun.shadow.shadowNode.cams[i].far - sun.shadow.shadowNode.cams[i].near), godotBias(c))), cs.map((c) => c.bias));
settings.set('shadows.sunResolution', 2048); tick();
const cs2 = rig.sunCascades();
check('C7 at 2048 the tiles are 1024, and their texels and biases follow', cs2.every((c, i) => c.tile === 1024 && near(c.texel, 2 * cs[i].texel, 1e-2) && near(c.normalBias, 2 * c.texel)), cs2.map((c) => [c.tile, c.texel]));
settings.set('shadows.sunResolution', 4096); tick();

// S: a still world stays still while the view moves (Valient's stable cascades): the view strafes 1 cm and turns 0.5°,
// and every cascade keeps its size and moves its grid by whole texels only, so a world point lands on the same texel
const sn = sun.shadow.shadowNode;
const P = [new THREE.Vector3(1.234, 0, -3.21), new THREE.Vector3(-7.7, 0.4, -14.3), new THREE.Vector3(12.5, 0, -41.9), new THREE.Vector3(-30.1, 2, -77.7)];
const texelAt = (i, p) => { const v = p.clone().applyMatrix4(sn.matrices[i]); return [v.x * sn.cols * sn.tile(), v.y * sn.rows * sn.tile()]; };
const w0 = rig.sunCascades().map((c) => c.width), before = P.map((p, i) => texelAt(i, p));   // sunCascades fits first
camera.position.x += 0.01; camera.rotation.y += THREE.MathUtils.degToRad(0.5); camera.updateMatrixWorld(true);
const w1 = rig.sunCascades().map((c) => c.width), after = P.map((p, i) => texelAt(i, p));
const frac = before.map((b, i) => [after[i][0] - b[0], after[i][1] - b[1]].map((d) => Math.abs(d - Math.round(d))));
check('S1 the view strafes 1 cm and turns 0.5°: every cascade keeps its size, and its grid moves by whole texels (a world point keeps its texel)',
  w0.every((w, i) => w === w1[i]) && frac.every((f) => f[0] < 1e-3 && f[1] < 1e-3), { w0, w1, frac });
camera.position.x -= 0.01; camera.rotation.y -= THREE.MathUtils.degToRad(0.5); camera.updateMatrixWorld(true);
camera.rotation.y += THREE.MathUtils.degToRad(40); camera.updateMatrixWorld(true);
check('S2 ...and turned 40°, still the same size (a bounding sphere of the slice, not a box that breathes with the view)', rig.sunCascades().every((c, i) => c.width === w0[i]), rig.sunCascades().map((c) => c.width));
camera.rotation.y -= THREE.MathUtils.degToRad(40); camera.updateMatrixWorld(true);

// G
const maps = rig.sunShadowMaps();
rig.setShadows(false); tick();
check('G1 the shadow switch off: the atlas neither casts nor redraws, at once (a switch, not a fade)', maps.every((s) => s.intensity === 0 && s.autoUpdate === false), maps.map((s) => [s.intensity, s.autoUpdate]));
rig.setShadows(true); tick();
check('G2 ...and on again: it casts and redraws', maps.every((s) => s.intensity === 1 && s.autoUpdate === true), maps.map((s) => [s.intensity, s.autoUpdate]));

// F: a lamp's shadow fades as it gains or loses a casting seat (Unreal's Max Distance Fade Range, Godot's distance_fade_shadow
// fade a shadow rather than cut it): never 0 to 1 in a frame; its slot keeps the lamp until its shadow is gone
const slotOf = (key) => rig.rigDebug()._slots.findIndex((pl) => pl.position.distanceTo(new THREE.Vector3(0.5, 1.2, 1)) < 1e-6);
rig.requestLight('lamp:fade', { authored: true, intensity: 8, range: 10, shadows: true, pos: [0.5, 1.2, 1] });
const seen = []; for (let i = 0; i < 30; i++) { tick(); const k = slotOf(); seen.push(k >= 0 ? rig.rigDebug()._slots[k].shadow.intensity : -1); }
const steps = seen.filter((v) => v >= 0).map((v, i, a) => (i ? v - a[i - 1] : v));
check('F1 a lamp that gains a seat fades its shadow in over FADE_MS: no frame steps it by more than one frame of the fade, and it arrives',
  seen.at(-1) === 1 && Math.max(...steps) <= 16 / rig.FADE_MS + 1e-9 && seen.some((v) => v > 0 && v < 1), { seen: seen.map((v) => +v.toFixed(3)) });
const k0 = slotOf();
rig.updateRequest('lamp:fade', { shadows: false });
const out = []; for (let i = 0; i < 30; i++) { tick(); const pl = rig.rigDebug()._slots[k0]; out.push({ v: pl.shadow.intensity, here: pl.position.distanceTo(new THREE.Vector3(0.5, 1.2, 1)) < 1e-6, i: pl.intensity }); }
const live = out.filter((o) => o.v > 0);
check('F2 ...and losing it, fades it out the same way while the slot keeps lighting that lamp (its shadow stays on the lamp that threw it)',
  out.at(-1).v === 0 && live.length >= Math.floor(rig.FADE_MS / 16) - 1 && live.every((o) => o.here && o.i > 0), { v: out.map((o) => +o.v.toFixed(3)), here: out.map((o) => o.here) });
rig.updateRequest('lamp:fade', { shadows: true }); for (let i = 0; i < 30; i++) tick();
const k1 = slotOf();
// eight important lamps arrive: the lamp loses its light slot too, and a lamp that casts nothing takes the slot
for (let j = 0; j < 8; j++) rig.requestLight(`lamp:crowd:${j}`, { keep: true, intensity: 8, range: 10, pos: [-3 + j, 1, -2] });
const gone = []; for (let i = 0; i < 40; i++) { tick(); const pl = rig.rigDebug()._slots[k1]; gone.push({ v: pl.shadow.intensity, here: pl.position.distanceTo(new THREE.Vector3(0.5, 1.2, 1)) < 1e-6 }); }
check('F3 ...and crowded out of its light slot by lamps that cast nothing, the slot keeps that lamp until its shadow has faded: no other lamp ever wears the fading shadow',
  k1 >= 0 && gone.at(-1).v === 0 && !gone.at(-1).here && gone.filter((o) => o.v > 0).every((o) => o.here) && gone.filter((o) => o.v > 0).length >= Math.floor(rig.FADE_MS / 16) - 1,
  { k1, v: gone.map((o) => +o.v.toFixed(3)), here: gone.map((o) => o.here) });
for (let j = 0; j < 8; j++) rig.releaseLight(`lamp:crowd:${j}`);
rig.releaseLight('lamp:fade'); for (let i = 0; i < 30; i++) tick();
// the lamp itself goes (released, its light gone in a frame): its shadow goes with it, never left fading on the lamp
// that takes its slot (the 11-23 lantern that shadowed its own light, casting-slot-test)
rig.requestLight('lamp:gone', { keep: true, intensity: 8, range: 10, shadows: true, pos: [0.5, 1.2, 1] });
for (let j = 0; j < 8; j++) rig.requestLight(`lamp:wait:${j}`, { authored: true, intensity: 8, range: 10, pos: [-3 + j, 1, -6 - j] });
for (let i = 0; i < 30; i++) tick();
const kg = slotOf();
rig.releaseLight('lamp:gone'); tick();
const pg = rig.rigDebug()._slots[kg];
check('F4 a lamp released while its shadow is up: the shadow goes with it the same frame, and the lamp that takes its slot casts nothing',
  kg >= 0 && pg.shadow.intensity === 0 && !(pg.position.distanceTo(new THREE.Vector3(0.5, 1.2, 1)) < 1e-6), { kg, intensity: pg.shadow.intensity });
for (let j = 0; j < 8; j++) rig.releaseLight(`lamp:wait:${j}`); for (let i = 0; i < 30; i++) tick();

// D: the kernel run on the CPU (shadowfilter.js's own arithmetic, numbers for nodes) over a step edge, with the hardware's
// bilinear compare: weights sum to one, a receiver sliding 1/16 texel at a time moves the result by small even steps (no pop),
// the same place always gives the same value (no noise), and the atlas border holds every texel it reads
const { sharpOf } = await import('../../client/lib/render/softshadow.js');
const SF = await import('../../client/lib/render/shadowfilter.js').catch((e) => ({ err: String(e) }));
const num = (v) => ({ v, add: (b) => num(v + (b.v ?? b)), sub: (b) => num(v - (b.v ?? b)), mul: (b) => num(v * (b.v ?? b)), div: (b) => num(v / (b.v ?? b)), floor: () => num(Math.floor(v)), x: undefined });
const vec = (x, y) => ({ x: num(x), y: num(y) });
const edgeAt = 10.3;   // texels left of edgeAt are occluded
const occ = (cx) => (cx < edgeAt ? 0 : 1);
const bilinear = (x, y) => { const fx = x - 0.5, i = Math.floor(fx), a = fx - i; return (1 - a) * occ(i + 0.5) + a * occ(i + 1.5); };   // compare then blend, per axis (y is uniform here)
const run = (x, y) => SF.taps5(vec(x, y), num).reduce((s, [w, tx, ty]) => s + w.v * bilinear(tx.v, ty.v), 0) / 144;
if (SF.err) check('D0 shadowfilter.js loads', false, SF.err);
else {
  const sums = []; for (let s = 0; s < 1; s += 1 / 32) sums.push(SF.taps5(vec(7 + s, 3.25), num).reduce((a, [w]) => a + w.v, 0) / 144);
  const xs = []; for (let x = 7; x <= 14; x += 1 / 16) xs.push(x);
  const vals = xs.map((x) => run(x, 5.5)), steps = vals.slice(1).map((v, i) => v - vals[i]);
  check('D1 Castaño\'s 5×5: its weights sum to one wherever the receiver falls in its texel', sums.every((v) => Math.abs(v - 1) < 1e-9), sums.slice(0, 4));
  check('D2 a receiver sliding across a shadow edge 1/16 texel at a time: the shadow moves in small steps of one sign, no step larger than a sixteenth of the tent can make (no pop), across texel boundaries too',
    steps.every((d) => d >= -1e-12) && Math.max(...steps) <= 1 / 16 / 2 + 1e-9 && vals[0] === 0 && vals.at(-1) === 1, { max: Math.max(...steps), first: vals[0], last: vals.at(-1) });
  let reach = 0; for (let s = 0; s < 1; s += 1 / 64) for (const [, tx] of SF.taps5(vec(20 + s, 20), num)) { const c0 = Math.floor(tx.v - 0.5) + 0.5; reach = Math.max(reach, Math.abs(c0 - 20 - s), Math.abs(c0 + 1 - 20 - s)); }
  check('D3 the kernel reads no texel further than its footprint, and each cascade tile\'s border is that wide (no read across into the next cascade)',
    reach <= SF.FOOTPRINT_TEXELS && sn.viewports.every((v) => Math.abs(v.x % 1 - SF.FOOTPRINT_TEXELS / sn.tile()) < 1e-9), { reach, footprint: SF.FOOTPRINT_TEXELS, inset: sn.viewports[0].x % 1, want: SF.FOOTPRINT_TEXELS / sn.tile() });
  check('D4 the sun\'s cascades, the spots and the point lamps all filter with it (no screen-space noise for a TAA this renderer does not have)',
    sun.shadow.filterNode === SF.pcf5 && sharpOf.get(spot.shadow.filterNode) === SF.pcf5 && sharpOf.get(point.shadow.filterNode) === SF.pointPcf5,
    { sun: sun.shadow.filterNode?.name ?? typeof sun.shadow.filterNode, spot: typeof spot.shadow.filterNode, point: typeof point.shadow.filterNode });
  // A
  check('A1 the lamps\' depth bias grows with the slope by the kernel\'s reach (spot: a bias node; point: the reach its filter applies)',
    typeof spot.shadow.biasNode === 'object' && spot.shadow.biasNode !== null && point.shadow.kernelReach === SF.REACH_TEXELS, { spot: typeof spot.shadow.biasNode, point: point.shadow.kernelReach });
}

// Z: a light's size (render/softshadow.js). The promise: a world without one keeps the programs and the look it had
const LF = await import('../../client/lib/render/lightfeatures.js');
const held = () => [...LF.lightFeatures].sort().join(), lampAt = (size, shadows) => { rig.requestLight('lamp:big', { keep: true, intensity: 8, range: 10, pos: [0.5, 1.2, 1], size, shadows }); for (let i = 0; i < 3; i++) tick(); return { held: held(), sizes: rig.rigDebug()._slots.map((l) => l.shadow?.softSize ?? 0).filter(Boolean) }; };
renderer.backend.isWebGLBackend = false;
const none = held(), dark = lampAt(0.3, false), plain = lampAt(0, true), big = lampAt(0.3, true);
settings.set('shadows.soft', false); const off = held(); renderer.backend.isWebGLBackend = true; settings.set('shadows.soft', null); const gl = held();
rig.releaseLight('lamp:big'); for (let i = 0; i < 3; i++) tick();
check('Z1 only a lamp that has a size and casts puts the soft filter in the lit programs; its slot draws that size; the viewer\'s setting takes it out again; on WebGL 2 never',
  gl === '' && none === '' && dark.held === '' && plain.held === '' && big.held === 'soft-point' && big.sizes.join() === '0.3' && !dark.sizes.length && off === '', { gl, none, dark, plain, big, off });

// B
check('B1 at 16 sampler units the cascades leave room for 2 shadowed lamps beside 2 spots', rig.lampShadowFit() === 2 && rig.rigDebug().shadows.castingSlots === 2,
  { fit: rig.lampShadowFit(), units: rig.rigDebug().shadows.textureUnits });

S.done();
