// WHICH LAMPS THROW SHADOWS, AND WHAT THE REST DO (client/lib/render/shadow-places.js, light-rig.js, lamp-shadows.js).
//
// R, 12-23, in a closed room of three shadowed spots: "this strange effect where the light doesn't shine through the wall at some
// angles, but rotate just a bit and it does". Two lamps could cast at once and the view chose which. What this pins:
//   P   who has a map goes by how near a lamp's light is, never by which way the viewer looks; a lamp keeps its place until another
//       is clearly nearer; the lamps past the near places have smaller maps, and one that changes size is never without one
//   L   a lamp that asks for shadows is not seen lit without one: dark until its map is drawn, and dark where there is no place
//   A   a lamp that did not ask never casts, whoever stands nearer; an emissive avatar's lamp asks, an emissive prop's does not
//   V   the viewer's switch, the governor's rung, and the two settings, live
//   E   what counts as an emitter
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register({ url: 'http://localhost/' });
HTMLCanvasElement.prototype.getContext = function () { const a = new Proxy(function () {}, { get: (_t, k) => (k === 'width' ? 100 : a), apply: () => a, set: () => true }); return new Proxy({}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 100 }) : a), set: () => true }); };
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { suite } from "../gate/suite.ts";
const HERE = import.meta.dir; const here = (p) => `${HERE}/${p.replace(/^\.\//, '')}`;
plugin({ name: 'core-stub', setup(build) {
  stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+(render\/)?load-work\.js$/, () => ({ path: here('../stubs/load-work-stub.mjs') }));
} });
localStorage.setItem('ew-settings', JSON.stringify({ v: 1, set: { tier: 'high' } }));
const { THREE, camera, renderer, scene, sun } = await import('../stubs/core-stub.mjs');
const rig = await import('../../client/lib/render/light-rig.js');
const { settings } = await import('../../client/lib/settings.js');
const { placesFor, makePlaces, seatLamps, arrive, STAY_M, FAR_PLACES } = await import('../../client/lib/render/shadow-places.js');

const S = suite("lamp-slot-policy");
const check = (name, ok, note) => S.check(name, ok, note);

// ---- P: the policy alone ----
{ const got = [0, 1, 2, 3, 5, 8, 9].map((n) => { const r = placesFor(n, 8); return [r.near, r.far]; });
  check('P1 the texture has room for the lamps there are, by doublings, and the smaller places only when they do not all fit', JSON.stringify(got) === JSON.stringify([[0, 0], [1, 0], [2, 0], [4, 0], [8, 0], [8, 0], [8, FAR_PLACES]]), got); }
{ // 40 lamps in a row, a viewer who walks the length of it: every step a frame
  const lamps = Array.from({ length: 40 }, (_, i) => ({ key: `l${String(i).padStart(2, '0')}`, x: i * 4, s: { place: null, next: null, leaving: false } })), places = makePlaces({ near: 8, far: FAR_PLACES });
  let bad = 0, doubled = 0, gone = 0, moves = 0;
  const frame = (at) => { seatLamps(lamps.map((l) => ({ s: l.s, tier: 1, gap: Math.abs(l.x - at) - 3, key: l.key })), places);
    for (const l of lamps) { if (l.s.leaving && l.s.place) { l.s.place.lamp = null; l.s.place = null; } if (l.s.next) { l.s.next.drawn = {}; const had = !!l.s.place; arrive(l.s); if (had) moves++; } }
    const held = lamps.map((l) => l.s.place).filter(Boolean); if (new Set(held).size !== held.length || held.some((p) => !lamps.some((l) => l.s === p.lamp))) doubled++; };
  for (let i = 0; i < 6; i++) frame(0);
  const first = lamps.slice(0, 8).every((l) => l.s.place?.near), second = lamps.slice(8, 23).every((l) => l.s.place && !l.s.place.near), rest = lamps.slice(23).every((l) => !l.s.place);
  check('P2 the 8 nearest have whole layers, the next 15 the smaller squares (one is kept empty to move through), the rest none', first && second && rest, lamps.map((l) => (l.s.place ? (l.s.place.near ? 'N' : 'f') : '-')).join(''));
  for (let at = 0; at <= 156; at += 0.25) { const had = lamps.map((l) => !!l.s.place); frame(at); frame(at);
    lamps.forEach((l, i) => { const d = Math.abs(l.x - at); if (d < 24 && !l.s.place) bad++; if (d < 6 && !l.s.place?.near) bad++; if (had[i] && !l.s.place && d < 30) gone++; }); }
  check('P3 walking past 40 lamps: the near ones always have a map, those about you a sharp one, and no place is ever held twice', bad === 0 && doubled === 0 && gone === 0 && moves > 20, { bad, doubled, gone, moves });
  for (let i = 0; i < 40; i++) frame(79.4);   // nine lamps stand within 16.6 m of here, two of them about as far for the eighth place
  const snap = () => lamps.map((l) => places.indexOf(l.s.place)).join(), was = snap(); for (const at of [80.6, 79.4, 80.6, 79.4, 80.6]) { frame(at); frame(at); frame(at); }
  check('P4 ...and a step to and fro changes nothing: a lamp keeps its place until another is clearly nearer', snap() === was, { was, now: snap() });
}

// ---- the rig ----
let t = 1000, passes = 0; const maps = []; renderer.render = (sc, cam) => { passes++; maps.push(cam); };
const frame = (ms = 16) => { t += ms; rig.updateRig(t); scene.onBeforeRender(renderer, scene, camera, null); };
const settle = () => { for (let i = 0; i < 40; i++) frame(); };
const D = () => rig.rigDebug(), sh = () => D().shadows, want = (k) => sh().wantsShadows.find((w) => w.key === k), cast = (k) => want(k)?.casting === true, lit = (k) => rig.litBy(k);
const aim = (pos, at) => { camera.position.set(...pos); camera.lookAt(...at); camera.updateMatrixWorld(true); camera.matrixWorldInverse.copy(camera.matrixWorld).invert(); };
const down = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], spot = (k, pos, x = {}) => rig.requestLight(k, { authored: true, intensity: 70, range: 9, shadows: true, pos, q: down, spot: { angle: 0.5, inner: 0.3 }, ...x });
const point = (k, pos, x = {}) => rig.requestLight(k, { authored: true, intensity: 20, range: 6, shadows: true, pos, ...x });
camera.aspect = 16 / 9; camera.updateProjectionMatrix();

settle(); const shape = () => D()._slots.concat(D()._spotSlots).map((l) => `${l.id}:${l.castShadow}`).join(), born = shape();
check('L0 no lamp asks: no map is drawn, and the texture is one texel', passes === 0 && sh().texture.px === 1 && sh().near === 0 && D()._slots.every((l) => !l.castShadow), sh().texture);

// R's room, from outside, all the way round
const ROOM = ['red', 'green', 'blue']; spot('red', [-2, 2.9, -1.8]); spot('green', [-1, 2.9, -2.4]); spot('blue', [2, 2.9, -1.8]);
aim([5.5, 1.7, -4.5], [0, 1, -2]);
{ let naked = 0; const seen = []; for (let i = 0; i < 30; i++) { frame(); for (const k of ROOM) { const w = want(k); seen.push(w.light); if (lit(k) && w.light > 0 && !(w.casting && w.shade === 1)) naked++; } }
  check('L1 three shadowed lamps come on: none is ever lit without its shadow, and all are lit in the end', naked === 0 && seen[0] === 0 && ROOM.every((k) => cast(k) && lit(k) === 'grid'), { naked, w: ROOM.map(want) }); }
settings.set('shadows.lampCount', 2); settle();   // two whole layers for three lamps: a rule that looked at the view would pass them about
{ const before = JSON.stringify(sh().places.map((p) => p.holder)); let bad = 0; const drew = passes;
  for (let i = 0; i < 48; i++) { const a = i / 48 * Math.PI * 2; aim([5.5, 1.7, -4.5], [5.5 + Math.cos(a), 1.6, -4.5 + Math.sin(a)]); frame(700); frame(); if (!ROOM.every((k) => cast(k) && want(k).shade === 1)) bad++; }
  check('P5 the viewer turns all the way round outside a room of three shadowed lamps: every one casts at every angle, in the place it had, and none is drawn again', sh().near === 2 && bad === 0 && JSON.stringify(sh().places.map((p) => p.holder)) === before && passes === drew, { bad, passes: passes - drew }); }
settings.set('shadows.lampCount', null); settle();
check('P6 lamps that come, cast and go change no light in the scene: no program is made again', shape() === born, { born, now: shape() });

// more than there is room for: 8 + 16 places, 30 lamps. The last are dark, not unshadowed
aim([0, 1.6, 0], [0, 1.6, -1]);
for (const k of ROOM) rig.releaseLight(k);
const ROW = Array.from({ length: 30 }, (_, i) => `row:${String(i).padStart(2, '0')}`); ROW.forEach((k, i) => point(k, [0, 2, -4 - 5 * i]));
settle(); settle();
{ const c = ROW.map(cast), l = ROW.map((k) => lit(k) !== null);
  check('L2 30 shadowed lamps on High: 8 whole maps and 15 smaller, and the 7 furthest are dark rather than shining through walls', c.slice(0, 23).every(Boolean) && !c.slice(23).some(Boolean) && !l.slice(23).some(Boolean) && sh().places.filter((p) => p.near && p.drawing).length === 8, { near: sh().places.filter((p) => p.near).map((p) => p.holder), lit: l.map(Number).join('') });
  aim([0, 1.6, -148], [0, 1.6, -200]); const steps = []; let last = ROW.map((k) => want(k).light), jump = 0, naked = 0;
  for (let i = 0; i < 160; i++) { frame(); const now = ROW.map((k) => want(k).light); now.forEach((v, j) => { if (last[j] - v > 16 / rig.FADE_MS + 0.01) jump++; if (v > 0 && !(want(ROW[j]).casting)) naked++; }); last = now; }
  check('L3 ...walk to the other end: those left behind fade out, those ahead come on with their shadows, and none is seen without one on the way', jump === 0 && naked === 0 && ROW.slice(7).every(cast) && !ROW.slice(0, 7).some((k) => lit(k)), { jump, naked, c: ROW.map((k) => +cast(k)).join('') }); }
for (const k of ROW) rig.releaseLight(k); settle();
check('L4 the last shadowed lamp gone, the texture is given back', sh().texture.px === 1, sh().texture);

// a lamp that is already lit, and is told to cast, and to stop
aim([0, 1.6, 4], [0, 1.6, 0]); point('desk', [0, 2, 0], { shadows: false }); settle();
{ const how = lit('desk'); rig.updateRequest('desk', { shadows: true }); const on = []; for (let i = 0; i < 40; i++) { frame(); on.push([want('desk').light, want('desk').shade, lit('desk') !== null]); }
  rig.updateRequest('desk', { shadows: false }); const off = []; for (let i = 0; i < 40; i++) { frame(); const r = D().shadows.places.find((p) => p.holder === 'desk'); off.push([!!r, lit('desk')]); }
  const steps = on.map((v, i) => v[1] - (on[i - 1]?.[1] ?? 0));
  check('L5 shadows switched on for a lamp that is lit: it goes on shining and its shadow fades in; switched off, the shadow fades before the lamp goes back to the pool', how === 'pool' && on.every((v) => v[0] === 1 && v[2]) && on.at(-1)[1] === 1 && Math.max(...steps) <= 16 / rig.FADE_MS + 0.01
    && off[5][0] && off[5][1] === 'grid' && !off.at(-1)[0] && off.at(-1)[1] === 'pool' && off.every((v) => v[1]), { how, on: on.map((v) => v[1]).filter((_, i) => i % 5 === 0), off: [off[5], off.at(-1)] }); }
rig.releaseLight('desk');

// ---- A: who asks ----
function glowing(name, pos, glow = 3) {
  const g = new THREE.Group(), geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.02, 0, 0, 0, 0.02, 0], 3));
  const m = new THREE.MeshBasicMaterial(); m.emissive = new THREE.Color(1, 0.85, 0.6); m.emissiveIntensity = glow;
  const mesh = new THREE.Mesh(geo, m); mesh.name = name; g.add(mesh); g.position.set(...pos); g.updateMatrixWorld(true); return g;
}
{ const prop = rig.attachLamps(glowing('lantern', [0, 1, 3.4]), 'entity:lantern-1')[0].key, body = rig.attachLamps(glowing('lampglass', [0, 1.47, 1]), 'body:mythos:1', { shadows: true })[0].key; settle();
  const b = sh().places.find((p) => p.holder === body);
  check('A1 an avatar\'s lamp asks for shadows and casts; a glowing prop, five times nearer, is lit and does not', cast(body) && !want(prop) && lit(prop) === 'pool', { body: want(body), prop: lit(prop) });
  check('A2 the body\'s lamp has its own dial (bias -0.0005, 8 texels of 256 at 12 m) and draws every layer; a world lamp has 1.5 texels of its map and leaves bodies out', b.bias === -0.0005 && b.normalBias === 0.75 && b.casterMask === 0xFFFFFFFF, b);
  point('stove', [1, 1, 1]); settle(); const w = sh().places.find((p) => p.holder === 'stove');
  check('A2b ...the world lamp', w.bias === -0.00002 && Math.abs(w.normalBias - 1.5 * 6 / (w.map - 6)) < 1e-4 && w.casterMask === rig.POINT_CASTER_MASK && w.map === Math.floor(2048 / 3), w);
  // no room at all: a body's lamp shines on without a shadow, as a lamp of the world would not
  for (let i = 0; i < 24; i++) point(`full:${i}`, [0.1 * i, 1, 2]); settle(); settle();
  check('A3 crowded out by the world\'s lamps, a body\'s lamp is lit without its shadow', !cast(body) && lit(body) === 'grid' && want(body).light === 1, want(body));
  for (let i = 0; i < 24; i++) rig.releaseLight(`full:${i}`); rig.releaseLight('stove'); rig.releaseOwner('entity:lantern-1'); rig.releaseOwner('body:mythos:1'); settle(); }

// ---- V: the viewer's switches ----
spot('a', [-1, 3, 0]); point('b', [1, 2, 0]); settle();
{ const row = () => [cast('a'), cast('b'), lit('a') !== null, lit('b') !== null, sun.shadow.intensity === 1];
  const on = row(); rig.setShadows(false); frame(); const off = row(); rig.setShadows(true); settle(); const back = row(); rig.shedLampShadows(true); frame(); const shed = row(); rig.shedLampShadows(false); settle();
  check('V1 shadows switched off: every lamp shines on without one at once, and has it again after; the governor\'s rung does the same and leaves the sun\'s', JSON.stringify([on, off, back, shed, row()]) === JSON.stringify([[true, true, true, true, true], [false, false, true, true, false], [true, true, true, true, true], [false, false, true, true, true], [true, true, true, true, true]]), [on, off, back, shed, row()]); }
{ for (let i = 0; i < 4; i++) point(`c${i}`, [i, 2, -3]); settle(); const eight = [sh().near, sh().far, sh().places.filter((p) => p.drawing).length];
  settings.set('shadows.lampCount', 2); settle(); settle(); const two = [sh().near, sh().far, sh().places.filter((p) => p.drawing).length, sh().places.filter((p) => p.near).map((p) => p.holder)];
  settings.set('shadows.spotResolution', 512); const at = passes; frame(); const once = passes - at; settle();
  const small = sh().texture.px, all = ['a', 'b', 'c0', 'c1', 'c2', 'c3'].every(cast);
  check('V2 the number of shadowed lamps and the size of their maps change live; a new size draws every map in that one frame, past the budget, for a lamp is reading each', eight.join() === '8,0,6' && two[0] === 2 && two[1] === FAR_PLACES && two[2] === 6 && small === 512 && all && once >= 5 * 6 + 1, { eight, two, once, small, all });
  settings.set('shadows.lampCount', null); settings.set('shadows.spotResolution', null); for (const k of ['a', 'b', 'c0', 'c1', 'c2', 'c3']) rig.releaseLight(k); settle(); }

// ---- E: an MToon body's unlit trick (emissive ≈ white and an emissive MAP at strength 1) is not a lamp; a flat emissive colour with no map is; a map driven above strength 1 is
{ const toon = glowing('toon', [0, 1, -1.2], 1); toon.children[0].material.emissiveMap = new THREE.Texture(); toon.children[0].material.emissive.set(1, 1, 1);
  const hot = glowing('hot', [0, 1, -1.4], 2); hot.children[0].material.emissiveMap = new THREE.Texture();
  const n = [toon, glowing('flat', [0, 1, -1.3], 1), hot].map((g, i) => rig.attachLamps(g, `body:e${i}:1`).length);
  check('E1 an emissive-map body at strength 1 gets no lamp; a flat emissive colour does, and a map driven above strength 1', n.join() === '0,1,1', n); }

S.done();
