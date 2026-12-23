// WHICH LAMPS CAST, AND HOW MANY AT ONCE (client/lib/render/lightrig.js: the casting slots, assign, casterTuning).
//
// The world owns the look: a light casts only when its author asked (light.shadows, absent = no; Godot's
// Light3D.shadow_enabled, Filament's castShadows). The viewer owns the cost: `ew-lamp-shadows` (1 / 2 / 4 / 8, read at
// boot) is how many point slots are BORN casting (castShadow is pipeline shape: never toggled). When more lights ask
// than there are casting slots, the best-ranked askers win, by the pool's own ranking (rankOf), swapping with whoever
// holds a casting slot without asking; the rest light without casting. A casting slot draws only for a holder that
// asked. Its depth tuning follows its holder: the avatar's chest lamp keeps its dial (map 256, normalBias 8 texels at
// 12 m, bias -0.0005: a bulb inside a ribcage), a world lamp casts with bias -0.00002 and normalBias 1.5 texels at
// min(3 m, its range) (LAB.md 11-04: the chest lamp's -0.0005 at near 0.03 floated every contact shadow ~12 cm off
// the floor, a chair leg visibly hovering).
//
// lightrig reads the preference at module scope, so each N runs as a child (`--case <name>`, shadow-fade-test's house
// pattern); the child prints its rows and the parent counts them.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { suite } from '../gate/suite.ts';
GlobalRegistrator.register();
HTMLCanvasElement.prototype.getContext = function () { const a = new Proxy(function () {}, { get: (_t, k) => (k === 'width' ? 100 : a), apply: () => a, set: () => true }); return new Proxy({}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 100 }) : a), set: () => true }); };
const HERE = import.meta.dir; const here = (p) => `${HERE}/${p.replace(/^\.\//, '')}`;
const ARGV = process.argv.slice(2);
const argOf = (f) => { const i = ARGV.indexOf(f); return i < 0 ? null : ARGV[i + 1]; };
const CASE = argOf('--case');

// the cases: the stored preference each boots with, and the N it must give
const CASES = {
  default: { stored: null, n: 1 },   // absent: today's one casting slot (LAMP_SHADOWS_DEFAULT)
  bad: { stored: '3', n: 1 },        // not a choice: the default
  n1: { stored: '1', n: 1 },
  n2: { stored: '2', n: 2 },
  n4: { stored: '4', n: 4, units: 32 },
  n8: { stored: '8', n: 8, units: 32 },   // every one of the 8 default slots, on a context that binds them all
  // the dial's fit: each casting map is a sampler in every lit material, beside the sun's cascade atlas (one sampler, sunatlas.js),
  // the environment, three's reflectance table, the cloud noise, the cluster grid, ambient occlusion (6) and a fully mapped
  // material (6): 16 units leave 4, which is 2 cubes and 2 spots
  n8at16: { stored: '8', n: 2, units: 16 },
  n8unread: { stored: '8', n: 2 },                        // the context's limit unreadable: 16, both APIs' minimum
  n8override: { stored: '8', n: 8, url: '?texunits=64' },   // the lab's override lets it overflow on purpose
  // no spot can cast and no grid: 5 cubes; without this viewer's ambient occlusion 6; with the grid 4
  n8nospot: { stored: '8', n: 5, units: 16, url: '?spotshadows=0&clusters=0' },
  n8noao: { stored: '8', n: 6, units: 16, url: '?spotshadows=0&clusters=0', set: { 'shadows.lampCount': 8, 'post.ao': 0 } },
  n4gi: { stored: '4', n: 1, units: 16, set: { 'shadows.lampCount': 4, 'gi.enabled': true }, gi: [true, true] },
  n4gilater: { stored: '4', n: 2, units: 16, gi: [false, true] },
  n4aolater: { stored: '4', n: 3, units: 16, set: { 'shadows.lampCount': 4, 'post.ao': 0 }, aoLater: true },   // off at boot: the lamps took its unit
  n8grid: { stored: '8', n: 4, units: 16, url: '?spotshadows=0' },
  spot1: { stored: null, n: 1, spots: true },   // spots: one dial over both kinds, at today's default
  spot2: { stored: '2', n: 2, spots: true },
  spot1on: { stored: null, n: 1, spots: 'on', url: '?spotshadows=1' },    // the A/B override: born casting-shaped at the default
  spotload: { stored: null, n: 1, spots: 'load' },   // a world that arrives with a casting spot, switched off
  spot1off: { stored: null, n: 1, spots: 'off', url: '?spotshadows=0' },  // the A/B override: no spot ever casts
  // the pools go by the quality tier; a count a page stored while they were rows (12-21) is read by nothing; the lab's switches win
  pools: { stored: null, n: 1, set: { tier: 'low', 'lights.lampCount': 16, 'lights.spotCount': 4, 'shadows.lampUpdates': 8, 'shadows.sunDistance': 200 }, pools: [4, 2, 200, 1] },
  poolsurl: { stored: null, n: 1, set: { tier: 'low' }, url: '?slots=12&spots=4&shadowbudget=8', pools: [12, 4, 100, 8], held: true },
};
// the full scenario runs at these; the others only check the boot shape
const FULL = ['n1', 'n2', 'n4'];

// ---- the child: one boot, measured ----
if (CASE) {
  plugin({ name: 'core-stub', setup(build) {
    stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));   // + a stand-in PointShadowNode
    stubResolve(build, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
    stubResolve(build, /^(\.\.?\/)+(render\/)?warmqueue\.js$/, () => ({ path: here('../stubs/lod-client-stub.mjs') }));   // warmDepth resolves at once
  } });
  const C = CASES[CASE];
  if (C.url) globalThis.happyDOM?.setURL?.(`http://localhost/${C.url}`);   // before the stub reads CONFIG.params
  localStorage.removeItem('ew-shadows');   // the viewer's switch: absent = on
  if (C.stored == null) localStorage.removeItem('ew-lamp-shadows'); else localStorage.setItem('ew-lamp-shadows', C.stored);
  if (C.set) localStorage.setItem('ew-settings', JSON.stringify({ v: 1, set: C.set }));
  const { THREE, camera, renderer, sun } = await import('../stubs/core-stub.mjs');
  // the context's fragment texture units, as WebGL 2 reports them (MAX_TEXTURE_IMAGE_UNITS = 0x8872); absent: unreadable
  if (C.units) renderer.backend = { isWebGLBackend: true, gl: { MAX_TEXTURE_IMAGE_UNITS: 0x8872, getParameter: (k) => (k === 0x8872 ? C.units : 0) } };
  const rig = await import('../../client/lib/render/lightrig.js');
  const room = await import("../../client/lib/render/textureroom.js");
  const rows = [];
  const check = (name, ok, note = '') => rows.push([name, Boolean(ok), typeof note === 'string' ? note : JSON.stringify(note)]);
  const out = () => console.log(`__RESULT__${JSON.stringify(rows)}`);
  const N = C.n;

  camera.position.set(0, 1.6, 0); camera.updateMatrixWorld(true);   // looking down -Z
  let t = 1000;
  // 700 ms a frame: past the 600 ms re-rank and the 150 ms hand-over in one step, so two frames settle a swap
  const tick = (n = 2) => { for (let i = 0; i < n; i++) rig.updateRig(t += 700); };
  const d = () => rig.rigDebug();
  const bornShape = d()._slots.map((pl) => pl.castShadow).join(',');
  const shape = () => d()._slots.map((pl) => pl.castShadow).join(',');
  const slotOf = (k) => (d().requests.find((r) => r.key === k) || {}).slot ?? -1;
  const lit = (k) => slotOf(k) >= 0 && (d().slotState[slotOf(k)] || {}).intensity > 0;
  const casts = (k) => Boolean((d().shadows.wantsShadows.find((w) => w.key === k) || {}).casting);
  const castRows = () => d().shadows.slots ?? [];   // one row per casting slot
  const rowOf = (k) => castRows().find((s) => s.holder === k) || null;
  const drawingHolders = () => castRows().filter((s) => s.drawing).map((s) => s.holder);

  // the tunings, as numbers (the derivations in the header)
  const MAP = 256;
  const WORLD = { bias: -0.00002, normalBias: (range) => 1.5 * (2 * Math.min(3, range)) / MAP };
  const BODY = { bias: -0.0005, normalBias: 8 * (2 * 12) / MAP };
  const near = (a, b) => Number.isFinite(a) && Math.abs(a - b) < 1e-5;   // rigDebug rounds normalBias to 5 decimals

  console.log(`BOOT — ew-lamp-shadows ${C.stored ?? '(absent)'}: ${N} casting slot(s)`);
  const born = d()._slots.map((pl) => pl.castShadow);
  check(`born: slots 0..${N - 1} cast and the rest do not (pipeline shape)`, born.every((c, i) => c === (i < N)), born.join(','));
  // born drawn (casting-slot-test has the why): a casting slot draws only for a holder that asked, so a slot first drawn
  // when its first asker arrives after the world's models breaks every later frame on a real GPU (three r186 recreates
  // the depth texture at a map's first render). More casting slots than askers is the common case here: EVERY one of
  // them asks three for its one draw at birth, not only slot 0.
  const bornAsk = d()._slots.slice(0, N).map((pl) => pl.shadow.needsUpdate === true);
  check(`born drawn: each of the ${N} casting slot(s) asks three for one draw at birth, before any light`, bornAsk.length === N && bornAsk.every(Boolean), bornAsk.join(','));
  // three r186 pins ~0.8 GB of NodeBuilders per rebuild for a stock point shadow (pointshadow.js, point-shadow-leak-test):
  // every casting slot needs the lean node, not only slot 0
  const leanOn = d()._slots.slice(0, N).map((pl) => pl.shadow.shadowNode?.constructor?.name === 'LeanPointShadowNode' && pl.shadow.shadowNode.light === pl);
  check(`each of the ${N} casting slot(s) takes the lean point shadow (pointshadow.js)`, leanOn.length === N && leanOn.every(Boolean), leanOn.join(','));
  check(`one row per casting slot in rigDebug().shadows.slots`, castRows().length === N, castRows().length);
  check('lampShadowCount() reads the stored choice back', rig.lampShadowCount?.() === (+C.stored || 1) || (C.stored === '3' && rig.lampShadowCount?.() === 1), rig.lampShadowCount?.());
  if (C.pools || CASE === 'default') {   // read once at boot, but for the last, which a change of tier reaches live
    const got = () => [d()._slots.length, d()._spotSlots.length, sun.shadow.shadowNode?.maxFar, rig.shadowUpdateBudget()], want = C.pools ?? [8, 2, 100, 2], { settings } = await import('../../client/lib/settings.js');
    check(`P1 lamps lit at once, spotlights and lamp shadow updates are the tier's (or the address's), the sun's shadow distance its row's (${want})`, JSON.stringify(got()) === JSON.stringify(want), got());
    settings.set('tier', 'ultra'); check(`P2 …and lamp shadow updates follow a change of tier at once${C.held ? ', but for the address\'s' : ''}`, got()[3] === (C.held ? 8 : 4), got()); settings.set('tier', null);
    check('P3 …none of the three is a setting, so none is stored', !Object.keys((await import('../../client/lib/settings.js')).SETTINGS).some((k) => k.startsWith('lights.') || k === 'shadows.lampUpdates'));
  }
  if (C.gi) {   // room for bounce light: counted in when it was on at boot, else only where a unit is spare
    check(`F2 bounce light ${C.set ? 'on at boot' : 'switched on later'}, ${N} casting slot(s) on ${C.units} units: ${C.gi[0] ? 'there is room for it' : 'no room until a reload, rather than a model that is not drawn'}`, room.roomForGi() === C.gi[0], room.roomForGi());
  }
  if (C.aoLater) {   // an effect switched on after boot with no unit spare waits, and says so, rather than one sampler too many in every lit material
    const { settings } = await import('../../client/lib/settings.js');
    check('F3 no unit spare: ambient occlusion off waits for nothing', room.awaitsReload('post.ao') === false && room.roomForAo() === false, room.roomForAo());
    settings.set('post.ao', 100); check('F3 …switched on, it waits for a reload', room.awaitsReload('post.ao') === true);
    settings.set('gi.enabled', true); check('F3 …and so does bounce light', room.awaitsReload('gi.enabled') === true);
    settings.set('post.enabled', false); check('F3 …post effects off: occlusion waits for nothing again', room.awaitsReload('post.ao') === false);
  }
  if (C.stored === '8') {
    const units = C.url?.includes('texunits=64') ? 64 : C.units ?? 16;
    check(`F1 dial 8 asked, ${units} texture units${C.url ? ` (${C.url})` : ''}: ${N} casting point slot(s), what fits beside the sun, the environment, the cloud noise and a fully mapped material`,
      d().shadows.castingSlots === N && d().shadows.lampShadowFit === N && d().shadows.textureUnits === units && d().shadows.lampShadowsAsked === 8, { castingSlots: d().shadows.castingSlots, fit: d().shadows.lampShadowFit, units: d().shadows.textureUnits });
  }

  if (C.spots) {
    // SPOT CASTERS: a spot is one map against a cube's six, so one dial ("shadowed lamps") counts both kinds and a spot
    // goes first within a tier; a lamp whose light reaches the view comes before the tiers, and the tiers before the
    // kind (an authored world light outranks the inferred chest lamp, the rule the point slots already had). Godot: omni and spot share one atlas; shadow_normal_bias 1.0 texel for
    // both (OmniLight3D.xml:29, SpotLight3D.xml:20).
    const NS = Math.min(2, N);   // the spot pool is 2 (?spots default)
    const spotRows = () => d().shadows.spotSlots ?? [];
    const spotRow = (k) => spotRows().find((r) => r.holder === k) || null;
    const spotCasts = (k) => Boolean(spotRow(k)?.drawing);
    // Spot slots are shaped by what the world holds, at any dial: a casting-shaped spot slot puts a shadow lookup in every
    // lit material while no spot casts (cold read 2026-11-28, S7-1), so a world with no spot that asks pays nothing; one
    // that arrives with one has its slot casting-shaped as the world declares it, before the lamp is ever on; a casting
    // spot added later converts a slot once (render-tiers LAB.md, "s7 spot slots, revised"). ?spotshadows=1 is the A/B.
    const bornSpots = C.spots === 'on' ? NS : 0;
    const conversions = () => d().shadows.spotShaped ?? null;   // each shaping after birth: {slot, key, at, frame}
    // the lights' pipeline shape (three's LightsNode cache key: each light's id and castShadow, in scene order)
    const rigShape = () => [...d()._slots, ...(d()._spotSlots ?? [])].map((l) => +l.castShadow).join('');
    const PARENT_SHAPE = '1'.repeat(N) + '0'.repeat(d()._slots.length - N) + '0'.repeat((d()._spotSlots ?? []).length);   // hep/shadow-cache at this dial
    const down = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
    const spotAt = (key, pos, shadows, angle = 0.6, extra = {}) => rig.requestLight(key, { authored: true, intensity: 30, range: 6, shadows, pos, q: down, spot: { angle, inner: angle * 0.6 }, ...extra });
    if (C.spots === 'load') {
      // the world arrives with a casting spot that is switched off: models.js declares it (light.shadows on a spot) and
      // makes no request; nothing has drawn yet
      rig.declareSpotCaster?.('complight:lamp');
      const c0 = conversions() ?? [];
      check('L1 a world loaded with a casting spot (switched off): a spot slot is casting-shaped before the first frame', d().shadows.castingSpots === 1 && d()._spotSlots?.[0]?.castShadow === true && c0.length === 1 && c0[0].frame === 0, { c: c0, castingSpots: d().shadows.castingSpots });
      check('L1b ...and that slot asks three for its one draw at birth', d()._spotSlots?.[0]?.shadow.needsUpdate === true);
      tick(3);
      const before = rigShape();
      spotAt('complight:lamp', [0, 3, -4], true);   // switched on
      tick();
      check('L2 switched on later it casts, and the lights\' shape does not change: nothing recompiles when the lamp turns on', spotCasts('complight:lamp') && rigShape() === before && (conversions() ?? []).length === 1, { c: conversions(), before, now: rigShape() });
      out();
      process.exit(0);
    }
    check(`S1 born: ${bornSpots} spot slot(s) casting-shaped at dial ${N} (rigDebug castingSpots)`, d().shadows.castingSpots === bornSpots && spotRows().length === bornSpots, d().shadows.castingSpots);
    if (!bornSpots) {
      check(`W1 a world with no spot that asks, dial ${N}: the lights' shape is the parent branch's (${N} casting point slot(s), no casting-shaped spot)`, rigShape() === PARENT_SHAPE, { shape: rigShape(), PARENT_SHAPE });
      check('W1b ...and no spot slot asks three for a draw: nothing is drawn for spot slots', (d()._spotSlots ?? []).every((sl) => !sl.castShadow && sl.shadow.needsUpdate !== true), (d()._spotSlots ?? []).map((sl) => [sl.castShadow, sl.shadow.needsUpdate]));
    }
    spotAt('spot:plain', [2, 3, -4], false);
    tick();
    const shape0 = rigShape();
    check('P2 a lit spot that does not ask converts nothing', d().spots.some((x) => x.intensity > 0) && (conversions()?.length ?? 0) === 0 && d().shadows.castingSpots === bornSpots, { c: conversions(), shape: shape0 });
    rig.releaseLight('spot:plain');
    tick();
    if (C.spots === 'off') {
      const g = new THREE.Group(); g.position.set(0, 1, -2);
      g.add(new THREE.Mesh(new THREE.SphereGeometry(0.1), new THREE.MeshStandardMaterial({ emissive: 0xffffff, emissiveIntensity: 2 }))); g.updateMatrixWorld(true);
      const body = rig.attachLamps(g, 'body:me', { shadows: true })[0].key;
      spotAt('spot:desk', [0, 3, -4], true);
      tick();
      check('O1 ?spotshadows=0: a spot that asks converts nothing and lights without casting', d().shadows.castingSpots === 0 && (conversions()?.length ?? 0) === 0 && d().spots.some((x) => x.intensity > 0), { c: conversions(), spots: d().spots });
      check('O2 ...and the chest lamp keeps the one shadow', casts(body), rowOf(body));
      out();
      process.exit(0);
    }
    // mid-session: a builder adds a casting spot, switched off (models.js declares it; no request yet)
    rig.declareSpotCaster?.('spot:desk');
    const conv = bornSpots ? 0 : 1;   // shapings expected from here on
    {
      const c = conversions() ?? [];
      if (!bornSpots) check('E1 a casting spot added mid-session (switched off) converts one spot slot at the add, once, counted with when', c.length === 1 && c[0].slot === 0 && c[0].key === 'spot:desk' && c[0].frame > 0 && Number.isFinite(c[0].at) && d().shadows.castingSpots === 1 && d()._spotSlots?.[0]?.castShadow === true, c);
      else check('E1 born casting-shaped (?spotshadows=1): adding a casting spot converts nothing', c.length === 0, c);
    }
    const shapeAdded = rigShape();
    spotAt('spot:desk', [0, 3, -4], true);   // switched on
    tick();
    check('S2 a world spot that asks casts', spotCasts('spot:desk'), spotRows());
    check('E2 ...and switching it on changed no shape: the one conversion was at the add', rigShape() === shapeAdded && (conversions() ?? []).length === conv, { c: conversions(), shapeAdded, now: rigShape() });
    tick(3);
    check('E2b ...and later re-ranks convert nothing more', (conversions() ?? []).length === conv, conversions());
    const g = new THREE.Group(); g.position.set(0, 1, -2);
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.1), new THREE.MeshStandardMaterial({ emissive: 0xffffff, emissiveIntensity: 2 }));
    g.add(m); g.updateMatrixWorld(true);
    const body = rig.attachLamps(g, 'body:me', { shadows: true })[0].key;
    tick();
    if (N === 1) {
      check('S3 one shadowed lamp, a world spot that asks and the avatar\'s chest lamp: the spot casts (authored outranks inferred)', spotCasts('spot:desk') && !casts(body), { spot: spotRows(), body: rowOf(body) });
      check('S3b ...and the chest lamp still lights, without casting', lit(body), slotOf(body));
    } else {
      check('S3 two shadowed lamps: the spot and the chest lamp both cast', spotCasts('spot:desk') && casts(body), { spot: spotRows(), body: rowOf(body) });
    }
    rig.updateRequest('spot:desk', { shadows: false });
    tick();
    check('S4 the spot stops asking: the chest lamp casts again, the spot slot draws nothing', casts(body) && !spotCasts('spot:desk') && !spotRows().some((r) => r.drawing), { spot: spotRows(), body: rowOf(body) });
    check('P4 ...the converted slot stays casting-shaped (never flipped back within the page)', d()._spotSlots?.[0]?.castShadow === true && (conversions() ?? []).length === conv, { c: conversions(), shape: rigShape() });
    rig.updateRequest('spot:desk', { shadows: true });
    rig.requestLight('complight:pt', { authored: true, intensity: 30, range: 6, shadows: true, pos: [1, 2, -3] });
    tick();
    if (N === 1) check('S5 an authored point and an authored spot both ask, one shadowed lamp: the spot (one map against six)', spotCasts('spot:desk') && !casts('complight:pt'), { spot: spotRows(), pt: rowOf('complight:pt') });
    else check('S5 two shadowed lamps, an authored point and spot ask: both cast, the chest lamp (inferred) not', spotCasts('spot:desk') && casts('complight:pt') && !casts(body), { spot: spotRows(), pt: rowOf('complight:pt'), body: rowOf(body) });
    rig.updateRequest('complight:pt', { keep: true });
    tick();
    check('S6 a keep (important) point outranks the authored spot: the tier comes first', casts('complight:pt') && (N > 1 || !spotCasts('spot:desk')), { spot: spotRows(), pt: rowOf('complight:pt') });
    rig.updateRequest('complight:pt', { pos: [0, 2, 12] });   // 12 m behind the eye, range 6: its light reaches nothing in view
    tick();
    check('S6b ...moved where its light reaches nothing in view, the spot in view casts instead: reach comes before the tier', spotCasts('spot:desk') && (N > 1 || !casts('complight:pt')), { spot: spotRows(), pt: rowOf('complight:pt') });
    rig.updateRequest('complight:pt', { keep: false, pos: [1, 2, -3] }); rig.updateRequest('spot:desk', { pos: [0, 3, 12] });
    tick();
    check('S6c an authored point in view outranks an authored spot whose light reaches nothing in view', casts('complight:pt') && (N > 1 || !spotCasts('spot:desk')), { spot: spotRows(), pt: rowOf('complight:pt') });
    rig.releaseLight('complight:pt'); rig.updateRequest('spot:desk', { pos: [0, 3, -4] });
    tick();
    rig.requestLight('complight:edge', { authored: true, keep: true, intensity: 30, range: 6, shadows: true, pos: [-3, 1.6, -3] });   // outside the frame's left edge, its light reaching in
    tick();
    check('S6d an important point just outside the frame whose light reaches into it still outranks the authored spot in view', casts('complight:edge') && (N > 1 || !spotCasts('spot:desk')), { spot: spotRows(), edge: rowOf('complight:edge') });
    rig.releaseLight('complight:edge');
    tick();
    const sr = spotRow('spot:desk');
    const n = 1024, tex = 1.5 * (2 * Math.min(3, 6) * Math.tan(0.6)) / n;
    check('S7 the spot is tuned as a world lamp in texels: bias -0.00002, normalBias 1.5 texels at min(3 m, range), medium\'s 1024 map (shadows.spotResolution)', sr && sr.bias === -0.00002 && near(sr.normalBias, tex) && sr.map === 1024, { sr, tex });
    check('S7b ...near 0.03 (three\'s spot default 0.5 clips a lamp\'s own shade)', sr?.near === 0.03, sr);
    { const before = spotCasts('spot:desk');
      rig.shedLampShadows(true); tick(); const atShed = spotCasts('spot:desk');
      rig.releaseLight('spot:desk'); tick(); spotAt('spot:desk', [0, 3, -4], true); tick(); const reseated = spotCasts('spot:desk'), seat = spotRow('spot:desk')?.slot;
      rig.shedLampShadows(false); tick();
      check('S7c the governor\'s lamp rung: a casting spot stops at once, stays off when re-seated while shed, and casts again after', before && !atShed && !reseated && seat != null && seat >= 0 && spotCasts('spot:desk'), { before, atShed, reseated, seat, after: spotRow('spot:desk') }); }
    spotAt('spot:two', [-1, 3, -4], true);
    tick();
    check(`P5 a second spot that asks: ${NS} spot(s) cast, ${bornSpots ? 'no conversion' : NS > 1 ? 'one more conversion, for its own slot' : 'still one conversion (the dial allows one)'}`, spotRows().filter((r) => r.drawing).length === NS && d().shadows.castingSpots === NS
      && (conversions() ?? []).length === (bornSpots ? 0 : NS), { rows: spotRows(), c: conversions() });
    rig.releaseLight('spot:two');
    tick();
    // a spot that did not ask, seated in the casting spot slot, and one that asks in the other: they trade places
    rig.releaseLight('spot:desk'); rig.releaseOwner('body:me'); tick();
    spotAt('spot:quiet', [0, 3, -3.5], false, 0.6, { intensity: 60 });   // the brighter: ranked (and seated) first
    tick();
    spotAt('spot:asker', [1, 3, -5], true);
    tick();
    check('S8 a spot that asks takes the casting spot slot from one that did not; both stay lit', spotCasts('spot:asker') && !spotCasts('spot:quiet')
      && d().spots.filter((x) => x.intensity > 0).length === 2, { rows: spotRows(), spots: d().spots.map((x) => x.intensity) });
    rig.setShadowRes(4096);
    check('S9 the resolution dial sizes the spot map too (4096: 1024)', spotRow('spot:asker')?.map === 1024, spotRow('spot:asker'));
    rig.setShadowRes(2048);
    // the caster budget's reach rule: a thing in a casting spot's range is in shadow reach
    rig.releaseLight('spot:quiet'); rig.releaseLight('spot:asker'); tick();
    spotAt('spot:far', [150, 3, 0], true);
    tick();
    const big = new THREE.Group(); big.position.set(0, 1, 150); big.add(new THREE.Mesh(new THREE.SphereGeometry(2), new THREE.MeshStandardMaterial())); big.updateMatrixWorld(true);
    rig.registerCaster('far-big', big);   // reached by nothing, larger, registered first: it wins unless reach ranks first
    const thing = new THREE.Group(); thing.position.set(150.3, 1, 0); thing.add(new THREE.Mesh(new THREE.SphereGeometry(0.2), new THREE.MeshStandardMaterial())); thing.updateMatrixWorld(true);
    rig.registerCaster('by-spot', thing);
    rig.setCasterBudget(1);
    for (let i = 0; i < 12; i++) { rig.updateRig(t += 301); for (let j = 0; j < 4; j++) await Promise.resolve(); }
    const on = rig.rigDebug().casterList.filter((c) => c.casting).map((c) => c.id);
    check('S10 a thing by a casting spot (outside the sun\'s box) is in shadow reach and takes the one caster place', on.includes('by-spot') && !on.includes('far-big'), on);
    out();
    process.exit(0);
  }
  check('LAMP_SHADOW_CHOICES are 1, 2, 4, 8', JSON.stringify(rig.LAMP_SHADOW_CHOICES) === '[1,2,4,8]', rig.LAMP_SHADOW_CHOICES);
  check('an idle casting slot draws nothing (no holder asked)', castRows().length === N && castRows().every((s) => !s.drawing), castRows());
  { // a resize while no slot draws (nobody asked yet) asks EVERY casting slot for its draw in that frame, not only slot 0:
    // three refreshes a classic material's bind group only in the frame mapSize changes (shadow-fade's resize case)
    const slotsN = d()._slots.slice(0, N), held = slotsN.map((pl) => pl.shadow.needsUpdate);
    slotsN.forEach((pl) => { pl.shadow.needsUpdate = false; });
    rig.setShadowRes(4096);
    const asked = slotsN.map((pl) => pl.shadow.needsUpdate === true);
    rig.setShadowRes(2048);
    slotsN.forEach((pl, i) => { pl.shadow.needsUpdate = held[i]; });
    check(`a resolution change with no light asking asks each of the ${N} casting slot(s) to redraw in that frame`, asked.every(Boolean), asked.join(','));
  }

  if (!FULL.includes(CASE)) { check('castShadow never flipped on any slot', shape() === bornShape); out(); process.exit(0); }

  console.log('THE ROOM — three lamps that did not ask arrive first and take the low slots');
  const plain = ['complight:sconce0', 'complight:sconce1', 'complight:sconce2'];
  plain.forEach((k, i) => rig.requestLight(k, { authored: true, intensity: 10, range: 6, pos: [i - 1, 2, -1.2] }));
  tick();
  check('the non-askers hold slots 0..2 (the setup)', plain.map(slotOf).sort().join(',') === '0,1,2', plain.map(slotOf));
  check('...and no casting slot draws for them', drawingHolders().length === 0, castRows());

  console.log(`${N + 1} WORLD LAMPS ASK (light.shadows), ranked A0 best`);
  const ask = Array.from({ length: N + 1 }, (_, i) => `complight:asker${i}`);
  // the same brightness, farther each: A0 ranks first
  ask.forEach((k, i) => rig.requestLight(k, { authored: true, intensity: 20, range: 9, shadows: true, pos: [0.3 * i, 1.5, -3 - 0.5 * i] }));
  tick();
  check(`the ${N} best-ranked askers each hold a casting slot`, ask.slice(0, N).every((k) => slotOf(k) >= 0 && slotOf(k) < N), ask.map(slotOf));
  check('...and each casts', ask.slice(0, N).every(casts), ask.map(casts));
  check(`the asker past ${N} lights without casting`, lit(ask[N]) && !casts(ask[N]) && slotOf(ask[N]) >= N, { slot: slotOf(ask[N]), casts: casts(ask[N]) });
  check('every casting slot that draws is held by an asker', drawingHolders().length === N && drawingHolders().every((k) => ask.includes(k)), drawingHolders());
  check('the non-askers they swapped with are still lit, and do not cast', plain.every(lit) && plain.every((k) => !rowOf(k)?.drawing), plain.map((k) => [slotOf(k), lit(k)]));

  console.log('THE WORLD TUNING — a world lamp casts with its own bias, not the chest lamp\'s');
  const w0 = rowOf(ask[0]);
  check('a casting world lamp has depth bias -0.00002', !!w0 && near(w0.bias, WORLD.bias), w0);
  check('...and normalBias 1.5 texels at min(3 m, its range)', !!w0 && near(w0.normalBias, WORLD.normalBias(9)), { got: w0?.normalBias, want: WORLD.normalBias(9) });
  rig.updateRequest(ask[0], { range: 2 });   // models.js re-syncs a changed light in place: the same request
  tick();
  check('...a range re-synced in place below 3 m re-derives it (the same holder, a new basis)', near(rowOf(ask[0])?.normalBias, WORLD.normalBias(2)), { got: rowOf(ask[0])?.normalBias, want: WORLD.normalBias(2) });
  rig.updateRequest(ask[0], { range: 9 });
  tick();

  console.log('AN ASKER THAT OUTRANKS A CASTING INCUMBENT TAKES ITS SLOT');
  const lastCaster = ask[N - 1];
  const lastSlot = slotOf(lastCaster);
  rig.requestLight('complight:bright', { authored: true, intensity: 80, range: 9, shadows: true, pos: [0, 1.5, -2] });
  tick();
  check('the newcomer casts', casts('complight:bright') && slotOf('complight:bright') < N, slotOf('complight:bright'));
  check(`the worst-ranked of the ${N} (A${N - 1}) gave up its casting slot`, !casts(lastCaster), { slot: slotOf(lastCaster), was: lastSlot });
  check('...and still lights', lit(lastCaster), slotOf(lastCaster));
  check('the askers ranked above it keep casting', ask.slice(0, N - 1).every(casts), ask.map(casts));
  rig.releaseLight('complight:bright');
  tick();
  check('the newcomer gone, A' + (N - 1) + ' casts again', casts(lastCaster), slotOf(lastCaster));
  // an asker already lit in a non-casting slot climbs past the last casting one: they TRADE slots, so neither goes dark
  // even in a full pool (at 4 casting slots every slot is taken)
  const climber = ask[N], climbFrom = slotOf(climber), passed = slotOf(lastCaster);
  rig.updateRequest(climber, { intensity: 200, pos: [0.3 * N, 1.5, -3 - 0.5 * N] });   // a re-placed light re-ranks
  tick(1);   // ONE frame: a swap that dropped the incumbent would leave it dark here, re-seated only by the next re-rank
  check(`an asker lit elsewhere that climbs past A${N - 1} takes its casting slot, and A${N - 1} takes the climber's in the same frame`, slotOf(climber) === passed && slotOf(lastCaster) === climbFrom && casts(climber) && !casts(lastCaster) && lit(lastCaster),
    { climber: [climbFrom, slotOf(climber)], passed: [passed, slotOf(lastCaster)], full: d().requests.filter((r) => r.slot >= 0).length });
  rig.releaseLight(climber);
  tick();
  rig.requestLight(climber, { authored: true, intensity: 20, range: 9, shadows: true, pos: [0.3 * N, 1.5, -3 - 0.5 * N] });
  tick();

  console.log('THE VIEWER\'S SWITCH COMPOSES WITH IT');
  rig.setShadows(false);
  check('setShadows(false): no casting slot draws', drawingHolders().length === 0, castRows());
  rig.reassertShadowPref();
  check('reassertShadowPref keeps them off', drawingHolders().length === 0);
  rig.setShadows(true);
  check(`setShadows(true): the ${N} askers draw again`, drawingHolders().length === N && ask.slice(0, N).every(casts), drawingHolders());
  check('...and only askers', drawingHolders().every((k) => ask.includes(k)));
  // the governor's last rung (governor.js 'lampshadows'): every lamp shadow at once, the sun's left to the viewer's switch
  const { sun: rigSun } = await import('../stubs/core-stub.mjs');
  rig.shedLampShadows(true); tick();
  const drawingAtShed = drawingHolders().length;
  // every asker leaves and comes back while shed: each casting slot is re-seated through the per-frame gate
  for (const k of ask) rig.releaseLight(k); tick();
  ask.forEach((k, i) => rig.requestLight(k, { authored: true, intensity: 20, range: 9, shadows: true, pos: [0.3 * i, 1.5, -3 - 0.5 * i] })); tick();
  check('shedLampShadows(true): no lamp draws a shadow, a frame later too, nor the askers re-seated in casting slots meanwhile; the sun keeps its own', drawingAtShed === 0 && drawingHolders().length === 0 && ask.slice(0, N).every((k) => slotOf(k) >= 0 && slotOf(k) < N) && rig.lampShadowsShed() === true && rigSun.shadow.intensity === 1, { drawingAtShed, drawing: drawingHolders(), slots: ask.map(slotOf), sun: rigSun.shadow.intensity });
  rig.shedLampShadows(false); tick();
  check(`shedLampShadows(false): the ${N} askers draw again`, drawingHolders().length === N && ask.slice(0, N).every(casts), drawingHolders());

  console.log('THE SHADOW RESOLUTION DIAL — every casting slot follows it');
  rig.setShadowRes(1024);
  const maps = () => d()._slots.slice(0, N).map((pl) => pl.shadow.mapSize.x);
  check('setShadowRes(1024): every casting slot\'s map is 128', maps().every((m) => m === 128), maps());
  tick();
  const w1024 = rowOf(ask[0]);
  check('...and a world lamp\'s normalBias follows the map (1.5 texels)', !!w1024 && near(w1024.normalBias, 1.5 * 6 / 128), w1024);
  rig.setShadowRes(2048);
  check('setShadowRes(2048): back to 256', maps().every((m) => m === MAP), maps());
  tick();

  console.log('THE CHEST LAMP — its own tuning in whichever casting slot it holds, and the tuning follows the holder');
  for (const k of ask.slice(1)) rig.releaseLight(k);
  // a glowing body 1.2 m ahead: avatar.js's call shape
  const g = new THREE.Group();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.02, 0, 0, 0, 0.02, 0], 3));
  const m = new THREE.MeshBasicMaterial(); m.emissive = new THREE.Color(1, 0.85, 0.6); m.emissiveIntensity = 3;
  g.add(new THREE.Mesh(geo, m)); g.position.set(0, 1.4, -1.2); g.updateMatrixWorld(true);
  const body = rig.attachLamps(g, 'body:mythos:1', { shadows: true })[0].key;
  tick();
  // an authored world lamp ranks before an inferred one (the pool's tiers), so with one casting slot A0 keeps it
  if (N === 1) {
    check('one casting slot: the world asker (authored tier) keeps it; the chest lamp lights without casting', casts(ask[0]) && !casts(body) && lit(body), { a0: slotOf(ask[0]), body: slotOf(body) });
  } else {
    check(`${N} casting slots: the world asker and the chest lamp both cast`, casts(ask[0]) && casts(body), { a0: slotOf(ask[0]), body: slotOf(body) });
    const b = rowOf(body);
    check('...the chest lamp with its own dial (bias -0.0005, normalBias 8 texels at 12 m)', !!b && near(b.bias, BODY.bias) && near(b.normalBias, BODY.normalBias), b);
    check('...the world lamp beside it with the world tuning', near(rowOf(ask[0])?.bias, WORLD.bias) && near(rowOf(ask[0])?.normalBias, WORLD.normalBias(9)), rowOf(ask[0]));
  }
  const a0slot = slotOf(ask[0]);
  rig.releaseLight(ask[0]);
  tick();
  const bAlone = rowOf(body);
  check('the world lamp gone, the chest lamp casts', casts(body), slotOf(body));
  check('...with its own dial', !!bAlone && near(bAlone.bias, BODY.bias) && near(bAlone.normalBias, BODY.normalBias), bAlone);
  if (N === 1) check('...in the slot the world lamp held, re-tuned for it (the tuning followed the holder)', slotOf(body) === a0slot, { body: slotOf(body), was: a0slot });
  check('lampShadowState() reports the chest dial', near(rig.lampShadowState().bias, BODY.bias) && near(rig.lampShadowState().normalBias, BODY.normalBias), rig.lampShadowState());
  // a world asker comes back, ranked above the chest lamp (authored)
  rig.requestLight('complight:stove', { authored: true, intensity: 30, range: 14, shadows: true, pos: [0.5, 0.6, -2.5] });
  tick();
  const stove = rowOf('complight:stove');
  check('a world asker returns and casts with the world tuning (range 14: the 3 m basis)', casts('complight:stove') && !!stove && near(stove.bias, WORLD.bias) && near(stove.normalBias, WORLD.normalBias(14)), stove);
  if (N === 1) {
    check('...in the chest lamp\'s old slot (a swap), and the chest lamp no longer casts', slotOf('complight:stove') === a0slot && !casts(body) && lit(body), { stove: slotOf('complight:stove'), body: slotOf(body) });
    check('lampShadowState() still reports the chest dial while a world lamp holds the slot', near(rig.lampShadowState().bias, BODY.bias) && near(rig.lampShadowState().normalBias, BODY.normalBias), rig.lampShadowState());
  } else {
    check('...and the chest lamp keeps casting with its dial', casts(body) && near(rowOf(body)?.normalBias, BODY.normalBias) && near(rowOf(body)?.bias, BODY.bias), rowOf(body));
  }
  // the chest dial is live (setLampShadow): it reaches the chest lamp wherever it is, never a world lamp
  rig.setLampShadow({ texels: 4 });
  tick();
  const half = 4 * 24 / MAP;
  if (N > 1) check('setLampShadow({texels: 4}) re-tunes the chest lamp\'s slot', near(rowOf(body)?.normalBias, half), rowOf(body));
  check('...and not the world lamp\'s', near(rowOf('complight:stove')?.normalBias, WORLD.normalBias(14)), rowOf('complight:stove'));
  rig.setLampShadow({ texels: 8 });
  for (const k of [...plain, 'complight:stove']) rig.releaseLight(k);
  rig.releaseOwner('body:mythos:1');
  tick();

  console.log('THE CASTER BUDGET — a thing a casting lamp reaches is in shadow reach, whichever casting slot that lamp holds');
  // 150 m out: outside the sun's shadow box (±46 m across the sun, which the stub puts straight overhead)
  rig.requestLight('complight:far-a', { authored: true, intensity: 40, range: 5, shadows: true, pos: [150, 1, 0] });
  rig.requestLight('complight:far-b', { authored: true, intensity: 20, range: 5, shadows: true, pos: [-150, 1, 0] });
  tick();
  const thing = (id, pos, r) => { const o = new THREE.Group(); o.position.set(...pos); o.add(new THREE.Mesh(new THREE.SphereGeometry(r), new THREE.MeshStandardMaterial())); o.updateMatrixWorld(true); rig.registerCaster(id, o); };
  thing('far-big', [0, 1, 150], 2);         // reached by nothing: registered first, so it wins a tie
  thing('by-b', [-150.5, 1, 0], 0.3);       // within lamp B's range
  rig.setCasterBudget(1);
  const settle = async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); };
  for (let i = 0; i < 12; i++) { rig.updateRig(t += 301); await settle(); }
  const on = rig.rigDebug().casterList.filter((c) => c.casting).map((c) => c.id);
  check(`lamp B ranks second: ${N > 1 ? 'it casts' : 'it lights without casting'} (the setup)`, casts('complight:far-b') === (N > 1), { a: casts('complight:far-a'), b: casts('complight:far-b') });
  if (N > 1) check('a thing by the second casting lamp is in shadow reach and takes the one caster place', on.includes('by-b') && !on.includes('far-big'), on);
  else check('with one casting slot it is in no shadow map\'s reach and ranks with the unreached', !on.includes('by-b'), on);

  check('castShadow never flipped on any slot', shape() === bornShape, `${bornShape} -> ${shape()}`);
  out();
  process.exit(0);
}

// ---- the parent: every case, as a child process ----
const S = suite('lamp-cast');
for (const name of Object.keys(CASES)) {
  const p = Bun.spawnSync([process.execPath, import.meta.path, '--case', name], { stdout: 'pipe', stderr: 'pipe' });
  const text = p.stdout.toString();
  const line = text.split('\n').find((l) => l.startsWith('__RESULT__'));
  if (!line || p.exitCode !== 0) { S.check(`case ${name} ran`, false, `exit ${p.exitCode}: ${(text + p.stderr.toString()).slice(-1500)}`); continue; }
  for (const [what, ok, note] of JSON.parse(line.slice('__RESULT__'.length))) S.check(`[${name}] ${what}`, ok, note);
}
S.done();
