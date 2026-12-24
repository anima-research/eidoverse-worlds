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
//   D   every light filters with ONE fixed kernel, no per-pixel noise (R 12-09: "popping around a lot with the avatar idling …
//       a weird hashmark/frosted checker glass"): three r186's 5 Vogel taps rotated by screen-space IGN are made for TAA to
//       average, and there is none here. Castaño's 5×5 (The Witness; Bevy's non-TAA default): 9 bilinear compare taps
//   Z   shadows by the size of the light (render/softshadow.js) cost a world that has none nothing
//   A   a lamp's faces: the six of a cube cover every direction with the filter's border to spare (lampshadows.js)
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
localStorage.setItem('ew-settings', JSON.stringify({ v: 1, set: { tier: 'ultra' } }));   // R's tier: sun atlas 4096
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

// OL
{ // a toon body's skin and outline are two materials of one mesh: in a shadow pass only the skin is drawn
  const skin = { side: 2 }, line = { side: 1, isOutline: true }, pass = { overrideMaterial: { isShadowPassMaterial: true } };
  const drawn = (scene) => { renderer.drew = []; for (const m of [skin, line]) renderer.renderObject({}, scene, {}, {}, m, null, null); const got = renderer.drew.map((a) => a[4]); renderer.drew = null; return got; };
  const shadow = drawn(pass), seen = drawn({ overrideMaterial: null });
  check('OL1 a toon outline is left out of shadow maps, where it would draw the body again and remake its pipeline each time', shadow.length === 1 && shadow[0] === skin, JSON.stringify(shadow));
  check('OL1 …and is drawn in the view', seen.length === 2 && seen[1] === line, JSON.stringify(seen));
}

// K
check('K1 the sun filters over a disk of 2 texels of its own map (Godot Soft Low)', rig.kernelTexels(sun) === 2, rig.kernelTexels(sun));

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

// D: the kernel run on the CPU (shadowfilter.js's own arithmetic, numbers for nodes) over a step edge, with the hardware's
// bilinear compare: weights sum to one, a receiver sliding 1/16 texel at a time moves the result by small even steps (no pop),
// the same place always gives the same value (no noise), and the atlas border holds every texel it reads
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
  check('D4 the sun\'s cascades filter with it (no screen-space noise for a TAA this renderer does not have)', sun.shadow.filterNode === SF.pcf5);
}

// A: a point lamp's six faces as they are drawn (the cameras lampshadows.js renders with), against the shader's rule for which face a
// ray falls on (its largest coordinate). Real three's math, no card
{ const T3 = await import('three/webgpu'), { makeLampShadows, faceTexels, faceTan } = await import('../../client/lib/render/lampshadows.js'), { makePlaces } = await import('../../client/lib/render/shadowplaces.js');
  const L = makeLampShadows(), faces = [], r = { xr: {}, getRenderTarget: () => null, setRenderTarget() {}, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0, getMRT: () => null, setMRT() {}, getRenderObjectFunction: () => null, setRenderObjectFunction() {}, _textures: { updateRenderTarget() {} },
    render: (sc, cam) => { cam.matrixWorldInverse.copy(cam.matrixWorld).invert(); faces.push({ m: cam.projectionMatrix.clone().multiply(cam.matrixWorldInverse), v: L.target.viewport.clone(), clear: r.autoClear }); } };
  L.resize(r, 1024, { near: 1, far: 16 }); const places = makePlaces({ near: 1, far: 16 }), draw = (p, angle) => { faces.length = 0; p.want = { pos: new T3.Vector3(1, 2, 3), q: new T3.Quaternion(), angle, far: 9, bias: 0, normalBias: 0, mask: 1 }; L.draw(r, new T3.Scene(), new T3.PerspectiveCamera(), [p]); return faces.slice(); };
  const six = draw(places[0], 0), n = faceTexels(1024, places[0], false), rows = []; let worst = Infinity, wrong = 0;
  for (let i = 0; i < 4000; i++) { const a = i * 2.39996, y = 1 - 2 * (i + 0.5) / 4000, h = Math.sqrt(1 - y * y), l = [h * Math.cos(a), y, h * Math.sin(a)], m = l.map(Math.abs);
    // the shader's rule (project() in lampshadows.js), in numbers
    const ax = m[0] >= m[1] && m[0] >= m[2] ? 0 : m[1] >= m[2] ? 1 : 2, s = l[ax] < 0 ? -1 : 1, z = m[ax], [x, up] = ax === 0 ? [l[2] * s, l[1]] : ax === 1 ? [l[0] * s, l[2]] : [-l[0] * s, l[1]], f = ax * 2 + (s < 0 ? 1 : 0), tan = faceTan(0, n);
    const at = [(x / (z * tan) * 0.5 + 0.5) * n, (-up / (z * tan) * 0.5 + 0.5) * n];
    const c = new T3.Vector3(1 + l[0] * 3, 2 + l[1] * 3, 3 + l[2] * 3).applyMatrix4(six[f].m), drawn = [(c.x * 0.5 + 0.5) * n, (-c.y * 0.5 + 0.5) * n];
    if (Math.hypot(at[0] - drawn[0], at[1] - drawn[1]) > 0.01) wrong++; worst = Math.min(worst, at[0], at[1], n - at[0], n - at[1]); }
  check('A1 every direction from a point lamp is read where it was drawn, and never nearer the edge of its face than the filter reaches', six.length === 6 && wrong === 0 && worst >= SF.REACH_TEXELS && worst < 4, { wrong, worst });
  const boxes = six.map((f) => f.v.toArray()), apart = boxes.every((a, i) => boxes.every((b, j) => i === j || a[0] + a[2] <= b[0] || b[0] + b[2] <= a[0] || a[1] + a[3] <= b[1] || b[1] + b[3] <= a[1]));
  const far = draw(places[6], 0.5);
  check('A2 the six faces lie apart in the layer, and only the first clears it; a smaller square is wiped in place, never cleared with its layer', apart && six.map((f) => +f.clear).join('') === '100000' && far.length === 2 && far.every((f) => !f.clear && f.v.toArray().join() === '256,256,256,256'), { boxes, far: far.map((f) => [f.v.toArray(), f.clear]) }); }

// Z: a light's size (render/softshadow.js). The promise: a world without one keeps the programs and the look it had
const LF = await import('../../client/lib/render/lightfeatures.js');
const held = () => [...LF.lightFeatures].sort().join(), lampAt = (size, shadows) => { rig.requestLight('lamp:big', { keep: true, intensity: 8, range: 10, pos: [0.5, 1.2, 1], size, shadows }); for (let i = 0; i < 3; i++) tick(); return { held: held() }; };
renderer.backend.isWebGLBackend = false;
const none = held(), dark = lampAt(0.3, false), plain = lampAt(0, true), big = lampAt(0.3, true);
settings.set('shadows.soft', false); const off = held(); renderer.backend.isWebGLBackend = true; settings.set('shadows.soft', null); const gl = held();
rig.releaseLight('lamp:big'); for (let i = 0; i < 3; i++) tick();
check('Z1 only a lamp that has a size and casts puts the soft filter in the lit programs; the viewer\'s setting takes it out again; on WebGL 2 never',
  gl === '' && none === '' && dark.held === '' && plain.held === '' && big.held === 'soft-lamp' && off === '', { gl, none, dark, plain, big, off });

// K: the pictures spotlights shine through (render/cookies.js)
{ const K = await import('../../client/lib/render/cookies.js'), all = Array.from({ length: K.COOKIES + 1 }, (_, i) => `p${i}`), warn = console.warn; let lamps = new Set(all), said = 0;
  K.setCookieSource(() => new Promise(() => {})); K.setCookieUsers(() => lamps); console.warn = () => { said++; };
  for (let f = 0; f < 3; f++) for (const p of all) K.cookieLayer(p);
  const last = all.at(-1), full = last in K.cookieDebug().layers; lamps = new Set(all.slice(1)); K.cookieLayer(last); console.warn = warn;
  check('K1 one picture more than there is room for is left out, said once, and shown as soon as a lamp lets go of another', !full && said === 1 && last in K.cookieDebug().layers, { full, said, layers: Object.keys(K.cookieDebug().layers).length }); }

S.done();
