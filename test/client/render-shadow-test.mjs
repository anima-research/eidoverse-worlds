// SHADOWS IN GODOT'S SHAPE: ONE DISK FOR EVERY LIGHT, A CASCADED SUN (client/lib/render/lightrig.js).
//
// R, 12-09: "very pixellated … pop from one pixel to another … some look much more pixellated than others … even at 4096
// they look kinda crummy." Measured on her GPU's twin (RTX 4080, Edge WebGPU, sky-lab): the sun was ONE 92 m map (45 mm
// texels at 2048, 22.5 mm at 4096), filtered by three r186's PCF at its default radius 1, and three's point filter reads
// that radius in cube-direction units, so a lamp's disk was HALF a texel: the blockiest of the three kinds. A caster moving
// 1 cm flipped texel-sized bumps along its shadow edge (the pop). Godot's shape, which this pins:
//   K   every light's PCF disk is 2 texels of its own map (Soft Low, Godot's default quality: quality_radius 2.0)
//   C   the sun is cascaded by default (PSSM), each cascade a quadrant of the atlas (shadows.sunResolution / 2), split as
//       Godot splits (0.1 of max distance 100 m), its disk scaled by Godot's blur_factor so the penumbra is as wide in
//       metres in every cascade, its normal bias 2 texels of the cascade and its depth bias Godot's (grows with the disk)
//   G   the cascades follow the sun's shadow switch
//   B   the cascades leave the 16-sampler budget room for ultra's 4 shadowed lamps
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register({ url: 'http://localhost/' });
HTMLCanvasElement.prototype.getContext = function () { const a = new Proxy(function () {}, { get: (_t, k) => (k === 'width' ? 100 : a), apply: () => a, set: () => true }); return new Proxy({}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 100 }) : a), set: () => true }); };
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { suite } from '../gate/suite.ts';
const HERE = import.meta.dir; const here = (p) => `${HERE}/${p.replace(/^\.\//, '')}`;
plugin({ name: 'core-stub', setup(build) {
  stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+(render\/)?loadwork\.js$/, () => ({ path: here('../stubs/loadwork-stub.mjs') }));
} });
localStorage.setItem('ew-settings', JSON.stringify({ v: 1, set: { tier: 'ultra' } }));   // R's tier: sun atlas 4096, 4 shadowed lamps asked
const { camera, sun } = await import('../stubs/core-stub.mjs');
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
const maps = rig.sunShadowMaps();
const res = settings.get('shadows.sunResolution');
check('C0 (setup) ultra: the sun atlas is 4096', res === 4096, { res });
check('C1 the sun is cascaded by default: 2 cascades (Godot PSSM 2 splits)', rig.SUN_CASCADES === 2 && maps.length === 2, { cascades: rig.SUN_CASCADES, maps: maps.length });
check('C2 each cascade is a quadrant of the atlas: 2048 at 4096', maps.every((s) => s.mapSize.x === res / 2), maps.map((s) => s.mapSize.x));
const csm = sun.shadow.shadowNode;
const farEnd = Math.min(camera.far, 100);
const end0 = camera.near + 0.1 * (farEnd - camera.near);
check('C3 the first split ends where Godot\'s does: 0.1 of the 100 m max distance', near(csm.breaks[0] * farEnd, end0, 1e-4), { break0: csm.breaks[0] * farEnd, want: end0 });
const ends = [end0, farEnd];
check('C4 the far cascade\'s disk is scaled by Godot\'s blur_factor (first split end / its own), the near one keeps 2 texels',
  near(maps[0].radius, 2) && near(maps[1].radius, 2 * ends[0] / ends[1]), maps.map((s) => s.radius));
const tex = (s) => (s.camera.right - s.camera.left) / s.mapSize.x;
check('C5 each cascade\'s normal bias is 2 texels of its own map (Godot\'s directional default)', maps.every((s) => near(s.normalBias, 2 * tex(s))), maps.map((s) => [s.normalBias, 2 * tex(s)]));
const godotBias = (s) => -(0.1 / 100) * (s.camera.right - s.camera.left + 20) * 2 / (s.camera.far - s.camera.near);
check('C6 each cascade\'s depth bias is Godot\'s: shadow_bias / 100 × (diameter + pancake) × the disk, in three\'s depth span (the lit-face grain without it)',
  maps.every((s) => s.bias < 0 && near(s.bias, godotBias(s))), maps.map((s) => [s.bias, godotBias(s)]));
// a resolution change re-sizes the cascades, never the single map's 92 m box
settings.set('shadows.sunResolution', 2048); tick();
check('C7 at 2048 the cascades are 1024, and their biases follow the new texel', maps.every((s) => s.mapSize.x === 1024 && near(s.normalBias, 2 * tex(s))), maps.map((s) => s.mapSize.x));
settings.set('shadows.sunResolution', 4096); tick();

// G
rig.setShadows(false); tick();
check('G1 the shadow switch off: no cascade casts or redraws', maps.every((s) => s.intensity === 0 && s.autoUpdate === false), maps.map((s) => [s.intensity, s.autoUpdate]));
rig.setShadows(true); tick();
check('G2 ...and on again: every cascade casts and redraws', maps.every((s) => s.intensity === 1 && s.autoUpdate === true), maps.map((s) => [s.intensity, s.autoUpdate]));

// B
check('B1 at 16 sampler units the cascades leave room for ultra\'s 4 shadowed lamps', rig.lampShadowFit() === 4 && rig.rigDebug().shadows.castingSlots === 4,
  { fit: rig.lampShadowFit(), units: rig.rigDebug().shadows.textureUnits });

S.done();
