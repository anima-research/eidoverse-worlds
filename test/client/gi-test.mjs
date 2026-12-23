// gi-volume's client side without a GPU (client/lib/render/gi.js): the volumes it reads, what a builder's bake sees and stores,
// what a viewer is shown and never builds (no volume, no stored bake, the setting off), and where it says why it is off. The
// light's picture is a real browser's to show.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/gi-test.mjs
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register();
HTMLCanvasElement.prototype.getContext = function () { const a = new Proxy(function () {}, { get: (_t, k) => (k === 'width' ? 100 : a), apply: () => a, set: () => true }); return new Proxy({}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 100 }) : a), set: () => true }); };
import { plugin } from 'bun';
import fs from 'node:fs';
import { stubResolve } from '../harness/stub.ts';
import { suite } from '../gate/suite.ts';
const HERE = import.meta.dir; const here = (p) => `${HERE}/${p.replace(/^\.\//, '')}`;
let gridModuleLoads = 0;   // how often anything asked for three's LightProbeGrid code
plugin({ name: 'gi-stubs', setup(build) {
  stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/gi-core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/gi-base-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+(render\/)?loadwork\.js$/, () => ({ path: here('../stubs/loadwork-stub.mjs') }));
  stubResolve(build, /^(\.\.\/)+shared\/zone\.js$/, (args) => (/[\\/]render[\\/]gi[^\\/]*\.js$/.test(args.importer) ? { path: here('../stubs/gi-zone-count-stub.mjs') } : undefined));   // gi.js's folds, counted
  stubResolve(build, /^three\/addons\/(lighting|tsl\/lighting)\/LightProbeGrid(Node)?\.js$/, () => { gridModuleLoads++; return { path: here('../stubs/lightprobegrid-stub.mjs') }; });
} });
const read = (p) => fs.readFileSync(`${HERE}/../../${p}`, 'utf8');

const S = suite('gi');
const check = (name, ok, note) => S.check(name, ok, note);
const G = await import('../../client/lib/render/gi.js'), GB = await import('../../shared/gibake.js'), SRoom = await import('../../client/lib/render/static-room.js');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const prod = (c) => c[0] * c[1] * c[2];

{
  // the fold shape (shared/zone.js foldOfView): a 6 × 3 × 9 m room whose host hangs 10 m along x from a parent
  const room = (gi, zone = { shape: 'box', size: [6, 3, 9] }, extra = {}) => ({ entities: {
    hall: { c: { transform: { pos: [10, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, ...extra.hall } },
    room: { c: { transform: { pos: [0, 1.5, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, parent: { to: 'hall' }, zone, 'gi-volume': gi, ...extra.room } } } });

  const v = GB.giVolumesOf(room({ energy: 2 }));
  check('G1 a thing with a box zone and gi-volume is one volume: its world centre, the zone\'s size, the fields read (absent: energy 1, spacing 1.5, bounces 1)',
    v.length === 1 && v[0].id === 'room' && same(v[0].center, [10, 1.5, 0]) && same(v[0].size, [6, 3, 9]) && v[0].energy === 2 && v[0].spacing === 1.5 && v[0].bounces === 1, v);
  check('G1 …no zone, a sphere zone, a global zone or a switched-off host: no volume',
    GB.giVolumesOf(room({}, null)).length === 0 && GB.giVolumesOf(room({}, { shape: 'sphere', radius: 2 })).length === 0
    && GB.giVolumesOf(room({}, { shape: 'box', size: [6, 3, 9], global: true })).length === 0 && GB.giVolumesOf(room({}, undefined, { hall: { disabled: true } })).length === 0,
    [GB.giVolumesOf(room({}, null)), GB.giVolumesOf(room({}, undefined, { hall: { disabled: true } }))]);
  check('G1 …and a box zone with no gi-volume is no volume either', GB.giVolumesOf(room(undefined)).length === 0, GB.giVolumesOf(room(undefined)));

  const counts = G.probeCounts(v[0]);
  check('G2 the grid fills the zone: probes on its faces, spacing apart (6 × 3 × 9 m at 1.5 m: 5 × 3 × 7)', same(counts, [5, 3, 7]), counts);
  const big = G.probeCounts({ size: [30, 6, 30], spacing: 0.5 });
  check('G4 past 1,000 probes the spacing widens, never under 2 a side', prod(big) <= 1000 && prod(big) > 700 && big.every((n) => n >= 2), big);
  const wild = GB.giVolumesOf(room({ spacing: 0.01, bounces: 9, energy: 99 }))[0];
  check('G6 a value past the registry\'s range reads at its bound (spacing ≥ 0.25 m, bounces ≤ 2, energy ≤ 16)', wild?.spacing === 0.25 && wild?.bounces === 2 && wild?.energy === 16, wild);
  // three fades a grid from its outermost probes; a room's floor, walls and ceiling ARE its zone's faces (or just past them):
  // a hard edge there dropped the bounce off every surface it was for (render-lab 11-09: luma off 45.4, low 45.9; fade 0: 57)
  check('G6 …the edge fades over one probe cell past the zone (a surface on or just past its faces keeps its bounce), plus the zone\'s blend (Unity Volume blend)',
    Math.abs(G.falloffOf(v[0], counts) - 1.5) < 1e-9 && Math.abs(G.falloffOf({ ...v[0], blend: 2 }, counts) - 3.5) < 1e-9, G.falloffOf(v[0], counts));

  const st = G.bakeSteps(105, 1);
  check('G7 the bake is ranged, one probe a step: every probe direct (pass 0), then every probe again per bounce (pass 1), each pass from 0',
    st.length === 210 && st.every((s) => s.count === 1) && same(st[0], { start: 0, count: 1, pass: 0 }) && same(st[104], { start: 104, count: 1, pass: 0 }) && same(st[105], { start: 0, count: 1, pass: 1 }) && same(st[209], { start: 104, count: 1, pass: 1 }), [st.length, st[0], st[105]]);
  check('G7 …no bounces: one pass', G.bakeSteps(8, 0).length === 8 && G.bakeSteps(8, 0).every((s) => s.pass === 0), G.bakeSteps(8, 0).length);

  const SR = await import('../../client/lib/settings.js');
  check('G8 the setting is gi.enabled: off on every tier (a visitor opts in until it is measured on real devices), and no post effect (a grid is a light)',
    SR.TIERS.every((t) => SR.makeSettings({ urlTier: t }).get('gi.enabled') === false) && !SR.SETTINGS['gi.enabled'].showIf, SR.SETTINGS['gi.enabled']);
  check('G8 …its label is not SSIL\'s "bounce light" (two Video rows with one name)', new Set(Object.values(SR.SETTINGS).map((r) => r.label)).size === Object.keys(SR.SETTINGS).length, SR.SETTINGS['gi.enabled'].label);

  const T = SRoom.touchesRoom, comp = (c) => T({ type: 'change', what: 'comp', comp: c, id: 'x' });
  check('G9 what may change how a still room looks (its reflections follow it): a reset, a zone, a light, a model, a switch-off, a thing born, gone or moved; not a sound or the chat',
    T({ type: 'reset' }) && T({ type: 'hydrated' }) && ['zone', 'light', 'model', 'mesh', 'disabled', 'hidden', 'shader:oak'].every(comp) && ['born', 'gone', 'pose'].every((what) => T({ type: 'change', what, id: 'cup' })) && !comp('sound') && !T({ type: 'world', key: 'chat' }), '');

  check('G9 support: three\'s grid bakes with a WebGPURenderer (either backend); on WebGL 2 it needs float colour targets; otherwise a reason, never a throw',
    typeof G.giSupport?.({ isWebGPURenderer: false }) === 'string' && G.giSupport({ isWebGPURenderer: true, backend: { isWebGPUBackend: true } }) === null
    && /EXT_color_buffer_float/.test(G.giSupport({ isWebGPURenderer: true, backend: { isWebGLBackend: true, extensions: { has: () => false } } }) ?? '')
    && G.giSupport({ isWebGPURenderer: true, backend: { isWebGLBackend: true, extensions: { has: (n) => n === 'EXT_color_buffer_float' } } }) === null && typeof G.giSupport(null) === 'string',
    [G.giSupport?.({ isWebGPURenderer: false }), G.giSupport?.({ isWebGPURenderer: true, backend: { isWebGLBackend: true, extensions: { has: () => false } } })]);
}

// ---- the frame loop, against three's grid stand-in (test/stubs/lightprobegrid-stub.mjs) ----
const core = await import('../stubs/gi-core-stub.mjs'), St = await import('../../client/lib/state.js'), FB = await import('../../client/lib/render/framebudget.js'), LP = await import('../stubs/lightprobegrid-stub.mjs');
const LR = await import('../../client/lib/render/lightrig.js');
{ // G11: what a bake lights the room with
  LR.requestLight('complight:lamp', { authored: true, pos: [1, 2, 3], intensity: 40, range: 8, decay: 2, dayAware: true, color: 0xffaa00 });
  LR.requestLight('complight:noon', { authored: true, pos: [0, 2, 0], intensity: 10, range: 6, decay: 2, dayAware: false });
  LR.requestLight('complight:spot', { authored: true, pos: [0, 3, 0], q: [Math.SQRT1_2, 0, 0, Math.SQRT1_2], intensity: 20, range: 9, decay: 2, spot: { angle: 0.5, inner: 0.25 } });
  LR.requestLight('lamp:body:0', { pos: [0, 1, 0], intensity: 9, dayAware: true });   // an inferred lamp: a body, not the room
  const wl = typeof LR.worldLights === 'function' ? LR.worldLights() : [];
  const by = (k) => wl.find((l) => l.key === k);
  check('G11 the proxy\'s lights are every placed light the rig was asked for, slotted or not (lightrig worldLights): the authored requests, not inferred lamps',
    same(wl.map((l) => l.key).sort(), ['complight:lamp', 'complight:noon', 'complight:spot']) && same(by('complight:lamp')?.pos?.toArray?.(), [1, 2, 3]) && by('complight:lamp')?.intensity === 40 && by('complight:lamp')?.range === 8 && by('complight:lamp')?.decay === 2,
    wl.map((l) => [l.key, l.pos?.toArray?.(), l.intensity]));
  const sd = by('complight:spot')?.dir;
  check('G11 …a spot with its cone and the way it shines (its host\'s -Z; a parked one by its folded q)', by('complight:spot')?.spot?.angle === 0.5 && !!sd && Math.abs(sd.x) < 1e-6 && Math.abs(sd.y - 1) < 1e-6 && Math.abs(sd.z) < 1e-6 && by('complight:lamp')?.dir == null,
    [by('complight:spot')?.spot, sd?.toArray?.()]);
  check('G11 …and whether each dims by day (light.daytime)', by('complight:lamp')?.dayAware === true && by('complight:noon')?.dayAware === false, wl.map((l) => [l.key, l.dayAware]));
  for (const k of ['complight:lamp', 'complight:noon', 'complight:spot', 'lamp:body:0']) LR.releaseLight(k);
}

const added = [], removed = [];
const inScene = new Set();   // what the live scene holds now (the rows below count grids in it)
core.scene.add = (o) => { added.push(o); inScene.add(o); };
core.scene.remove = (o) => { removed.push(o); inScene.delete(o); };
const roomMeshes = new Map(), T3 = core.THREE;
const box = (x, y, z, size = 0.5, mat) => { const w = new T3.Scene(), g = new T3.Group(); w.add(g); const m = new T3.Mesh(new T3.BoxGeometry(size, size, size), mat ?? new T3.MeshStandardMaterial()); m.position.set(x, y, z); g.add(m); return g; };
roomMeshes.set('walls', box(0, 1.5, 0, 3));
let objectReads = 0;
SRoom.setRoomObjects(() => { objectReads++; return roomMeshes; });
core.renderer.isWebGPURenderer = true;
core.renderer.backend = { isWebGPUBackend: true };
const regs = [];   // what gi.js registers with three's node library (G12), and how many bake steps had run by then
core.renderer.library = { addLight: (nodeClass, lightClass) => regs.push({ nodeClass, lightClass, bakesBefore: LP.bakes.length }) };
let now = 1e6; performance.now = () => now;
let perFrame = null;   // a row's own work each frame, before the bake's step (another lane's ask, a look at the scene)
const run = async (frames) => { for (let i = 0; i < frames; i++) { now += 20; FB.tick(now); perFrame?.(); G.updateGi(); await new Promise((r) => setImmediate(r)); } };
const giRoom = (gi, things = {}) => ({ entities: { walls: { pos: [0, 0, 0] }, room: { pos: [0, 1.5, 0], zone: { shape: 'box', size: [3, 3, 3] }, ...(gi ? { 'gi-volume': gi } : {}) }, ...things } });   // things: more entities beside the room
const { settings } = await import('../../client/lib/settings.js'), dial = (on) => settings.set('gi.enabled', on);
const Z = await import('../../shared/zone.js'), { sha256Bytes } = await import('../../shared/protocol/hash.js'), { tryUntil } = await import('../gate/wait.ts');
const BUS = await import('../stubs/gi-base-stub.mjs'), LW = await import('../stubs/loadwork-stub.mjs');
const fresh = async () => { St.reset(); await run(20); LP.bakes.length = LP.made.length = added.length = removed.length = asked.length = 0; for (const k of [...roomMeshes.keys()]) if (k !== 'walls') roomMeshes.delete(k); };
const edit = (fn) => { const nx = structuredClone(St.state.st); fn(nx.entities); St.applyView(nx); };
const gridsIn = () => [...inScene].filter((o) => o.isLightProbeGrid);
// the server's store: address -> bytes; `down`: it answers 503
const store = new Map(), asked = []; let down = false;
globalThis.fetch = async (u) => { asked.push(String(u)); const b = store.get(String(u).split('/').at(-1)); return down ? new Response('restarting', { status: 503 }) : b ? new Response(b) : new Response('', { status: 404 }); };
const keep = (bytes, name = `sha256:${sha256Bytes(bytes)}`) => { store.set(name.slice(7), bytes); return name; };
/** A bake of volume `id` in `view`, as its button would store it, every light value `fill`. */
const bakeFor = (view, id = 'room', fill = 0x3800) => { const fold = Z.foldOfView(view), vol = GB.giVolumesOf(fold).find((x) => x.id === id), counts = G.probeCounts(vol);
  return keep(GB.encodeBake({ counts, settings: GB.settingsOf(vol), listed: GB.listFor(vol, GB.roomThings(fold, vol), new Set()), sh: new Uint16Array(prod(counts) * 27).fill(fill) })); };
/** The button: {said, wrote: [[address, dry]]}, stepped until it answers. `may`: what the world says to the dry run. */
const press = async (id = 'room', may = { ok: true }) => {
  let said = null; const wrote = [];
  void G.bakeVolume(id, { write: async (b, more) => { wrote.push([b, more?.dry === true]); return more?.dry ? may : { ok: true }; }, upload: async (bytes) => keep(bytes) }).then((r) => { said = r; });
  for (let i = 0; i < 4000 && !said; i++) await run(1);
  return { said, wrote };
};
const proxyOf = () => LP.bakes.at(-1)?.children ?? [], inBake = (g) => proxyOf().some((m) => m.isMesh && m.geometry === g.children[0].geometry);
{ // the read-back the real card gives (gigrid.js coefficientsOf): every row marked with its number
  core.renderer.getRenderTarget ??= () => null; core.renderer.setRenderTarget ??= () => {};
  core.renderer.readRenderTargetPixelsAsync = async (_rt, _x, _y, w, h) => { const px = new Uint16Array(w * h * 4), nx = w / 7; for (let r = 0; r < h; r++) for (let x = 0; x < w; x++) { px[(r * w + x) * 4] = 0x3800; if (x >= 6 * nx) px[(r * w + x) * 4 + 3] = T3.DataUtils.toHalfFloat(r + 1); } return px; };
}

{ // ---- the world/viewer split: nothing stored, nothing built and nothing paid (main's picture exactly)
  const lamp = { lamp: { pos: [0, 2, 0], light: { intensity: 20 } } }, none = () => gridModuleLoads === 0 && LP.made.length === 0 && LP.bakes.length === 0 && objectReads === 0 && added.length === 0 && asked.length === 0;
  const d = () => ({ loads: gridModuleLoads, made: LP.made.length, bakes: LP.bakes.length, objectReads, added: added.length, asked, dbg: G.giDebug() });
  dial(true); St.hydrate(giRoom(null, lamp)); await run(200);
  check('G14 a world with no gi-volume builds nothing: three\'s grid code never loads, nothing is fetched, baked or read, nothing joins the scene', none(), d());
  await fresh(); St.hydrate(giRoom({}, lamp)); await run(300);
  check('G14 …nor one whose volume nobody has baked, however long a viewer with the setting on stays: only a press bakes', none() && G.bakeStatus('room').is === 'none', d());
  await fresh(); dial(false); const bake = bakeFor(giRoom({}, lamp)); St.hydrate(giRoom({ bake }, lamp)); await run(200);
  check('G14 …nor a viewer with the setting off, where one is stored', none(), d());
  dial(true); await run(50);
  check('K2 the setting turned on: the stored light is fetched once and drawn, and nothing is baked', asked.length === 1 && asked[0].endsWith(bake.slice(7)) && LP.bakes.length === 0 && gridsIn().length === 1 && same(G.giDebug().grid, { id: 'room', counts: [3, 3, 3] }), d());
  const grid = LP.made[0]; dial(false); await run(50);
  check('D1 …and turned off again it lights nothing at once, but stays in the scene: a light fewer builds every lit material again, in one frame', gridsIn().length === 1 && grid.intensity === 0 && !G.giDebug().grid, G.giDebug());
  dial(true); await run(50); check('D2 …so turned back on it is the same grid, lit', gridsIn()[0] === grid && grid.intensity > 0 && LP.made.length === 1, G.giDebug());
  dial(false); await run(50); const clock = performance.now; performance.now = () => clock.call(performance) + 16000; await run(200); performance.now = clock;
  check('D3 …and left off, it leaves the scene once the programs without it are made, and is freed', gridsIn().length === 0 && grid.disposed === true, G.giDebug());
  dial(true);
}

{ // ---- an out of date bake is still drawn (docs/design/STORED-GI-BAKE.md), one that can't stand in the box is not
  const lampAt = (intensity) => ({ lamp: { pos: [0, 2, 0], light: { kind: 'point', color: 0xffffff, intensity, range: 6, decay: 2 } }, walls: { pos: [0, 0, 0], mesh: { shape: 'box', size: [3, 3, 3] } } });
  const status = async () => { G.bakeStatus('room'); await run(60); return G.bakeStatus('room'); };
  await fresh(); const bake = bakeFor(giRoom({}, lampAt(20))); St.hydrate(giRoom({ bake }, lampAt(20))); await run(50);
  const g0 = gridsIn()[0], fine = await status(), builds = () => LP.made.length;
  edit((es) => { es.lamp.light = { ...es.lamp.light, intensity: 0 }; }); await run(300); const old = await status();
  check('K3 a lamp turned down in front of a viewer: the old light goes on being drawn, the card says out of date, and nobody bakes', fine.is === 'baked' && old.is === 'stale' && gridsIn()[0] === g0 && LP.bakes.length === 0 && builds() === 1, [fine, old, builds()]);
  const heard = BUS.emitted.filter(([t]) => t === 'gi-status').length; edit((es) => { es.lamp.light = { ...es.lamp.light, intensity: 20 }; }); const again = await status();
  check('K3 …turned back up it is up to date again, and the card is told to look', again.is === 'baked' && BUS.emitted.filter(([t]) => t === 'gi-status').length > heard, again);
  const lit = () => gridsIn()[0]?.intensity / LR.glowScale(), was = lit(); edit((es) => { es.room['gi-volume'] = { bake, energy: 3 }; }); await run(50);
  check('K7 a change of energy is drawn over the light that is there, with no new grid', Math.abs(was - 1) < 1e-6 && Math.abs(lit() - 3) < 1e-6 && builds() === 1, [was, lit(), builds()]);
  edit((es) => { es.room['gi-volume'] = { bake, spacing: 1, bounces: 2 }; }); await run(50); const finer = await status();
  check('K8 other probe spacing or bounces: out of date, and still drawn at the probe counts it was baked with', finer.is === 'stale' && /settings/.test(finer.why) && gridsIn()[0] === g0 && same(G.giDebug().grid.counts, [3, 3, 3]), finer);
  // a volume nudged (cold read 11-27, A9): a grid is a Light, so one leaving and one joining recompiles every lit material
  edit((es) => { es.room['gi-volume'] = { bake }; es.room.pos = [0.3, 1.5, 0]; }); await run(50);
  check('N1 a volume moved 30 cm takes its light with it: the same grid, standing at its new centre', gridsIn()[0] === g0 && builds() === 1 && Math.abs(-g0.userData.toLocal.elements[12] - 0.3) < 1e-9, -g0.userData.toLocal.elements[12]);
  edit((es) => { es.room.zone = { shape: 'box', size: [6, 3, 3] }; }); await run(50); const wide = await status();
  check('K9 its box resized: the old light would be stretched over the wrong places, so it is not drawn, and the card says why', wide.is === 'refused' && /resized/.test(wide.why) && !G.giDebug().grid && g0.intensity === 0, wide);
  const next = bakeFor(St.state.st, 'room', 0x3400); edit((es) => { es.room['gi-volume'] = { bake: next }; }); await run(50);
  check('K9 …until it is baked again', gridsIn().length === 1 && gridsIn()[0] !== g0 && (await status()).is === 'baked', G.giDebug());

  // twin-warm.js waits here for frames that draw the scene, and none comes: a new grid stays on its way
  const raf = globalThis.requestAnimationFrame, first = gridsIn()[0]; core.renderer._objects = { get() {} }; globalThis.requestAnimationFrame = () => 0;
  const third = bakeFor(St.state.st, 'room', 0x3000); edit((es) => { es.room['gi-volume'] = { bake: third }; }); await run(50);
  const waiting = G.giDebug().coming === 'room' && gridsIn()[0] === first && !first.disposed, late = LP.made.at(-1); edit((es) => { es.room['gi-volume'] = { bake: next }; }); await run(50);
  delete core.renderer._objects; globalThis.requestAnimationFrame = raf;
  check('K6 a new bake\'s grid waits for its shaders while the old one lights the room; taken back meanwhile, it is freed and never joins', waiting && late.disposed && gridsIn().length === 1 && gridsIn()[0] === first && G.giDebug().coming === null, [waiting, late.disposed, gridsIn().length]);

  await fresh(); store.set('b'.repeat(64), store.get(bake.slice(7))); St.hydrate(giRoom({ bake: `sha256:${'b'.repeat(64)}` }, lampAt(20))); await run(50); const forged = await status();
  check('K4 a file that is not the one its address names is not drawn, and the card says so', gridsIn().length === 0 && forged.is === 'refused' && /not the one it names/.test(forged.why), forged);
  await fresh(); down = true; const later = bakeFor(giRoom({}, lampAt(20)), 'room', 0x2c00); St.hydrate(giRoom({ bake: later }, lampAt(20))); await run(50);
  const dark = gridsIn().length === 0; down = false; now += 31000; await run(50);
  check('K7 a server that was down when the stored light was asked for is asked again', dark && gridsIn().length === 1, [dark, gridsIn().length, asked.length]);
}

{ // ---- the button
  const { emitted } = BUS;
  await fresh(); dial(false); LR.setDayness(0.966);
  LR.requestLight('complight:bulb', { authored: true, pos: [0, 2, 0], intensity: 10, range: 5, decay: 2, dayAware: true, bakeMode: 'dynamic' });
  LR.requestLight('complight:flicker', { authored: true, pos: [1, 2, 0], intensity: 90, range: 5, decay: 2, bakeMode: 'disabled' });
  const lamp = (x, intensity, bakeMode) => ({ pos: [x, 2, 0], light: { kind: 'point', color: 0xffd9a0, intensity, range: 5, decay: 2, ...(bakeMode ? { bakeMode } : {}) } });
  St.hydrate(giRoom({ energy: 2 }, { bulb: lamp(0, 10), flicker: lamp(1, 90, 'disabled') })); await run(50);
  let mid = null; perFrame = () => { if (LP.bakes.length === 27) mid ??= G.bakeStatus('room'); }; const { said, wrote } = await press(); perFrame = null;
  check('K10 the button bakes a probe a frame, direct then one bounce, uploads, and writes the address, with the presser\'s own setting off; it says so, and that they won\'t see it', said?.ok && /3 × 3 × 3/.test(said.say) && /Global illumination is off/.test(said.say)
    && same(LP.bakes.map((b) => `${b.pass}:${b.start}`), [0, 1].flatMap((ps) => [...Array(27).keys()].map((i) => `${ps}:${i}`))) && LP.bakes.every((b) => b.count === 1 && b.cubemapSize === 16) && same(wrote.map(([, dry]) => dry), [true, false]) && store.has(wrote[1][0].slice(7)) && gridsIn().length === 0, [said, wrote, LP.bakes.length]);
  check('K10 …the card says baking, and how far, while it runs, and is told to look', mid?.is === 'baking' && mid.done === 0.5 && emitted.some(([t]) => t === 'gi-status'), mid);
  const file = GB.readBake(store.get(wrote[1][0].slice(7)), wrote[1][0]).bake;
  check('K10 …and what it stored is up to date with the room it was made in', !!file && GB.bakeStanding(Z.foldOfView({ entities: { ...St.state.st.entities, room: { ...St.state.st.entities.room, 'gi-volume': { bake: wrote[1][0], energy: 2 } } } }), 'room', { bake: file }).is === 'baked', file?.listed);
  check('G14 …baked from a proxy, never the live scene: the room\'s meshes copied at their world matrices', LP.bakes.every((b) => b.scene !== core.scene && b.scene?.isScene) && inBake(roomMeshes.get('walls')), '');
  // three's bounce pass lights the proxy with a copy of the grid AT THE GRID'S OWN INTENSITY (LightProbeGrid._updateBounceGrid)
  check('G13 a bake step runs with the grid at 1, whatever the hour and the volume\'s energy (the bounce pass reads it, and energy is × the finished bake)', LR.glowScale() < 0.01 && LP.bakes.every((x) => x.intensity === 1), [...new Set(LP.bakes.map((x) => x.intensity))]);
  const pl = proxyOf().filter((o) => o.isLight), pm = proxyOf().filter((o) => o.isMesh);
  check('K11 a lamp whose bakeMode is disabled is not in the bake; the other is', pl.length === 1 && pl[0].intensity === 10, pl.map((l) => l.intensity));
  // G16 pins TODAY'S behaviour: lamp light reaches every probe through furniture during the bake itself. Turning bake shadows on must move this row on purpose
  check('G16 today no light in a bake casts a shadow and no mesh in it does (light leaks through furniture)', pl[0]?.isPointLight && pl.every((l) => l.castShadow === false) && pm.length > 0 && pm.every((m) => m.castShadow === false), pm.map((m) => m.castShadow));
  LR.releaseLight('complight:flicker');
  dial(true); edit((es) => { es.room['gi-volume'] = { bake: wrote[1][0], energy: 2 }; }); await run(50);
  check('G13 …and the stored grid is shown dimmed by day, × its energy', Math.abs(gridsIn()[0]?.intensity - 2 * LR.glowScale()) < 1e-12, gridsIn()[0]?.intensity);
  LR.setDayness(null);

  LP.bakes.length = 0; let copies = [], freed = 0; perFrame = () => { if (!copies.length && LP.bakes.length) { copies = proxyOf().filter((o) => o.isMesh); for (const m of copies) m.addEventListener('dispose', () => freed++); } };
  await press(); perFrame = null;
  check('N3 the bake\'s copies are let go of with it (three keeps what it made for each on the shared geometry until told)', copies.length > 0 && freed === copies.length, [copies.length, freed]);
  LP.bakes.length = 0; const refused = await press('room', { ok: false, refused: { reason: 'you may not build here' } });
  check('K5 it asks the world first: refused, it bakes nothing, uploads nothing, and says why', !refused.said.ok && refused.said.say === 'you may not build here' && refused.wrote.length === 1 && refused.wrote[0][1] === true && LP.bakes.length === 0, refused);
  LW.lanes.busy = true; const early = await press(); LW.lanes.busy = false;
  check('P1 not while the room is still loading', !early.said.ok && /loading/.test(early.said.say) && early.wrote.length === 0, early);
  core.renderer.xr.isPresenting = true; const vr = await press(); core.renderer.xr.isPresenting = false;
  check('H1 nor in a headset', !vr.said?.ok && /VR/.test(vr.said?.say) && LP.bakes.length === 0, vr);
  let held = 0, going = 0; perFrame = () => { const n = LP.bakes.length; if (n >= 10 && held < 40) { if (!held++) going = n; core.renderer.xr.isPresenting = true; if (n !== going) going = -1; } else core.renderer.xr.isPresenting = false; };
  const paused = await press(); perFrame = null;
  check('H1 …a session that begins mid-bake holds it, and it goes on where it stood once the session ends', paused.said.ok && going === 10 && held === 40 && LP.bakes.length === 54, [paused.said, going, held, LP.bakes.length]);
  LP.bakes.length = 0; let hogged = 0; perFrame = () => { if (LP.bakes.length >= 10 && hogged < 40) { hogged++; FB.ask('hog', { gpu: true }); if (LP.bakes.length > 10) hogged = 1e9; } };
  const shared = await press(); perFrame = null;
  check('P7 a bake step goes through the shared frame budget: while another lane holds each frame\'s gpu unit no step runs, and the bake finishes after', shared.said.ok && hogged === 40 && LP.bakes.length === 54, [hogged, LP.bakes.length]);
  let cut = false; perFrame = () => { if (LP.bakes.length >= 64 && !cut) { cut = true; edit((es) => { es.bulb.light = { ...es.bulb.light, intensity: 3 }; }); } };
  const during = await press(); perFrame = null; const kept0 = GB.readBake(store.get(during.wrote[1]?.[0].slice(7)) ?? new Uint8Array(), during.wrote[1]?.[0]);
  edit((es) => { es.room['gi-volume'] = { bake: during.wrote[1]?.[0], energy: 2 }; }); await run(50);
  check('K12 a lamp changed while the bake runs: what was baked is stored, and reads as out of date', during.said.ok && cut && GB.bakeStanding(Z.foldOfView(St.state.st), 'room', kept0).is === 'stale', [during.said, cut, kept0.error]);
  LP.failNext.n = 1; const broke = await press(), kept = gridsIn().length;
  check('G15 a bake step that throws says so, and the light that is there stays', !broke.said.ok && /stub bake failure/.test(broke.said.say) && kept === 1 && G.bakeStatus('room')?.is !== 'baking', [broke.said, kept]);
  LR.releaseLight('complight:bulb');
}

{
  // fix A (render-lab 11-23): three r186's LightProbeGridNode keeps the grid's box, resolution, intensity and falloff in the
  // PER-OBJECT uniform group, and three refreshes that group for a material with no nodes of its own (every glTF model's plain
  // MeshStandardMaterial) only when the object, its material or its geometry changes (NodeMaterialObserver.needsRefresh). gi.js
  // dims the grid by day every frame, so a model first drawn by day kept the day's 0.0012 at night (23 of 25 model meshes;
  // night frame luma 40.86 after a day preview, 45.55 without). The render group is three's own place for a light's values.
  const groupsOf = (n) => Object.fromEntries(LP.GRID_UNIFORMS.map((k) => [k, n?.[k]?.group]));
  const Node = G.sharedGridNode?.(LP.LightProbeGridNode, 'the group given'), n = Node ? new Node({ isLightProbeGrid: true }) : null;
  check('G12 the grid\'s light node is three\'s, with every uniform three keeps per object (the box, the resolution, the intensity, the falloff) moved to the group it is given',
    !!n && n instanceof LP.LightProbeGridNode && LP.GRID_UNIFORMS.every((k) => n[k].group === 'the group given'), groupsOf(n));
  const r = regs[0], madeNode = r ? new r.nodeClass({ isLightProbeGrid: true }) : null;
  check('G12 …and gi.js registers it for three\'s LightProbeGrid with the RENDER group, once, before the first bake step (three\'s bake registers its own only when none is), however many bakes follow',
    regs.length === 1 && r.lightClass === LP.LightProbeGrid && r.bakesBefore === 0 && LP.GRID_UNIFORMS.every((k) => madeNode[k].group === core.TSL.renderGroup),
    [regs.length, r?.bakesBefore, groupsOf(madeNode)]);
}

{ // ---- what a bake sees (static-room.js): what stands still
  await fresh();
  const glass = box(0.5, 0.5, 0.5, 0.5, new T3.MeshStandardMaterial({ transparent: true, opacity: 0.3 })), skin = box(-0.5, 0.5, -0.5), bulb = box(0, 2, 0, 0.2), mug = box(0.5, 1, 0.5, 0.2);
  skin.children[0].isSkinnedMesh = true; bulb.children[0].userData.isGizmo = true;
  for (const [k, o] of Object.entries({ glass, skin, bulb, mug })) roomMeshes.set(k, o);
  St.hydrate(giRoom({ bounces: 0 }, { mug: { pos: [0, 0, 0], grabbable: {} } })); await run(20); await press();
  check('R3 the bake leaves out editor gizmos, transparent and skinned meshes, and what can be carried', proxyOf().filter((o) => o.isMesh).length === 1 && inBake(roomMeshes.get('walls')), proxyOf().length);

  await fresh();
  const table = box(0.8, 0.4, 0.8), cup = box(0, 0.5, 0), shelf = box(0.2, 0.2, 0);
  table.add(cup); table.add(shelf);
  roomMeshes.set('table', table); roomMeshes.set('cup', cup); roomMeshes.set('shelf', shelf);
  St.hydrate(giRoom({ bounces: 0 }, { table: { pos: [0.8, 0, 0.8] }, cup: { pos: [0, 0.5, 0], parent: { to: 'table' }, grabbable: {} }, shelf: { pos: [0.2, 0.2, 0], parent: { to: 'table' } } }));
  await run(20); await press();
  check('M1 a grabbable cup that hangs under a static table is no part of the bake; the table and a static shelf under it are', !inBake(cup) && inBake(table) && inBake(shelf), [inBake(cup), inBake(table), inBake(shelf)]);

  await fresh();
  const house = box(0, 1.5, 0, 2.9), door = box(0, 1, 1.4, 0.8), sign = box(0, 0.3, 0.1, 0.2), fan = box(0, 2.5, 0, 0.6), crate = box(-1, 0.3, -1);
  door.name = 'Door'; fan.name = 'Fan'; house.add(door); house.add(fan); door.add(sign);   // a socket that rides a part goes into the part's node (models.js execMount)
  roomMeshes.set('house', house); roomMeshes.set('crate', crate); roomMeshes.set('sign', sign);
  St.hydrate(giRoom({ bounces: 0 }, { house: { pos: [0, 0, 0], openable: { open: false, part: 'Door' }, 'motion:fan': { type: 'spin', node: 'Fan' } }, crate: { pos: [-1, 0, -1], openable: { open: false } }, sign: { pos: [0, 1.3, 1.5], parent: { to: 'house' }, socket: { part: 'Door' } } }));
  await run(20); await press();
  check('M2 a house whose door is an openable part and whose fan a motion slot\'s node keeps its walls in the bake and leaves out only the door, the sign on it and the fan; a crate that opens whole stays out whole',
    inBake(house) && ![door, sign, fan, crate].some(inBake), [house, door, sign, fan, crate].map(inBake));
}

{ // ---- bounds (cold read 11-27, A1 A3 A4): each lamp in a bake is a real three light in every proxy material's shader
  await fresh();
  for (let i = 0; i < 200; i++) LR.requestLight(`complight:h${String(i).padStart(3, '0')}`, { authored: true, pos: [(i % 10) * 0.1 - 0.5, 2, 0], intensity: 1 + i, range: 6, decay: 2 });
  LR.requestLight('complight:far', { authored: true, pos: [0, 2, 7], intensity: 500, range: 9, decay: 2 });   // in range of the room, 5.5 m past its wall
  LR.requestLight('complight:away', { authored: true, pos: [0, 2.5, 30], intensity: 9000, range: 3, decay: 2 });   // 28 m past the wall, its reach 3 m
  St.hydrate(giRoom({ bounces: 0 })); await run(20); const many = await press();
  const lit = proxyOf().filter((o) => o.isLight).map((l) => l.intensity).sort((a, b) => a - b);
  check('B2 two hundred lamps in a room: the 16 strongest at the volume are baked, not a bright one far past the wall nor one that doesn\'t reach, and the presser is told', lit.length === 16 && lit[0] === 185 && lit[15] === 200 && /16 strongest/.test(many.said.say), [lit, many.said]);
  for (let i = 0; i < 200; i++) LR.releaseLight(`complight:h${String(i).padStart(3, '0')}`);
  LR.releaseLight('complight:far'); LR.releaseLight('complight:away');

  await fresh();
  for (let i = 0; i < 600; i++) roomMeshes.set(`c${i}`, box(-1.2 + (i % 25) * 0.1, 0.1 + Math.floor(i / 25) * 0.1, 1, 0.05));
  St.hydrate(giRoom({ bounces: 0 })); await run(20); await press(); const pm = proxyOf().filter((o) => o.isMesh);
  check('B3 six hundred static meshes in a room: the 256 largest are baked (each step draws them into six cube faces), the walls among them', pm.length === 256 && inBake(roomMeshes.get('walls')), pm.length);
}

{ // ---- which volume: one live grid a viewer, the one nearest the view
  const look = (x, y, z) => { core.camera.position.set(x, y, z); core.camera.updateMatrixWorld(true); };
  const vol = (x, size = [3, 3, 3]) => ({ pos: [x, 1.5, 0], zone: { shape: 'box', size }, 'gi-volume': { bounces: 0 } }), at = () => G.giDebug().grid?.id;
  const world = async (vols) => { await fresh(); const view = { entities: { walls: { pos: [0, 0, 0] }, ...vols } }; for (const id of Object.keys(vols)) if (vols[id]['gi-volume'].bounces === 0) view.entities[id] = { ...vols[id], 'gi-volume': { bounces: 0, bake: bakeFor(view, id) } }; St.hydrate(view); await run(60); };
  look(0.5, 1.6, 0); await world({ v0: { ...vol(0), 'gi-volume': {} }, v1: vol(10), v2: vol(20) }); const first = at(), one = gridsIn().length, before = gridsIn()[0];
  look(20.2, 1.6, 0.4); await run(60);
  check('B1 three volumes, the nearest not baked: the nearest baked one is shown, and only it; the view walks into another room and that one takes its place, the first freed', first === 'v1' && one === 1 && at() === 'v2' && gridsIn().length === 1 && before.disposed, [first, one, at(), gridsIn().length]);
  look(1, 1.6, 0); await world({ a: vol(1.5), b: vol(4.5) }); const start = at(); look(3.2, 1.6, 0); await run(60); const door = at(); look(4.6, 1.6, 0); await run(60);
  check('S2 two rooms side by side: a step through the door keeps the first room\'s grid (it holds its ground for a metre); a step further swaps it', start === 'a' && door === 'a' && at() === 'b', [start, door, at()]);
  look(0, 1.6, 0); await world({ hall: vol(0, [20, 10, 20]), room: vol(0) });
  check('S3 a room inside a hall, the view in the room: the room\'s grid (the smallest box the view stands in)', at() === 'room', at());
}

{ // ---- what a world pays (cold read 11-27, A10): foldOfView is 8 ms at 10k things and 39 ms at 50k (bun)
  const ZC = await import('../stubs/gi-zone-count-stub.mjs');
  await fresh(); dial(true); const f0 = ZC.folds.n, p0 = G.giDebug().replans;
  St.hydrate(giRoom(null)); await run(50); dial(false); await run(50); St.hydrate(giRoom({})); await run(50);
  check('A1 a world with no gi-volume, or a viewer with the setting off, reads no fold', G.giDebug().replans - p0 >= 2 && ZC.folds.n === f0, { folds: ZC.folds.n - f0, replans: G.giDebug().replans - p0 });
  dial(true); St.hydrate(giRoom({ bake: bakeFor(giRoom({})) }, { hall: { pos: [0, 0, 0] }, lamp: { pos: [0, 2, 0], light: { intensity: 20 } } })); await run(50); const f1 = ZC.folds.n;
  edit((es) => { es.lamp.pos = [1, 2, 0]; es.lamp.light = { intensity: 5 }; }); BUS.bus.emit('lanes-idle'); await run(50); const f2 = ZC.folds.n;
  edit((es) => { es.room.parent = { to: 'hall' }; }); await run(50); edit((es) => { es.hall.pos = [2, 0, 0]; }); await run(50);
  check('A1 …and with one shown, an edit to the room reads none either; a move of what the volume hangs under moves its light', f2 === f1 && Math.abs(-gridsIn()[0].userData.toLocal.elements[12] - 2) < 1e-9, [f2 - f1, gridsIn()[0]?.userData.toLocal.elements[12]]);
}

{

  // ---- (A13) gi.js moves five of three's PRIVATE fields to the render group (fix A): a three upgrade that renames one must not
  // pass silently
  const three = read('client/node_modules/three/examples/jsm/tsl/lighting/LightProbeGridNode.js'), names = G.GRID_UNIFORMS ?? [];
  const made = (k) => new RegExp(`this\\.${k} = uniform\\(`).test(three);
  check('W2 three\'s own LightProbeGridNode.js (this install) makes each uniform gi.js moves to the render group, under the private names gi.js reads',
    names.length === 5 && names.every(made) && same(names, LP.GRID_UNIFORMS), { names, missing: names.filter((k) => !made(k)) });
  class Renamed { constructor() { for (const k of ['_min', '_max', '_resolution', '_intensity', '_fade']) this[k] = { setGroup() { return this; } }; } }
  check('W2 …and should a three upgrade rename one, gridNodeProblem names it (replan turns GI off with that reason); three\'s node as it is has none',
    /_falloff/.test(G.gridNodeProblem?.(Renamed) ?? '') && G.gridNodeProblem?.(LP.LightProbeGridNode) === null, G.gridNodeProblem?.(Renamed));
  // ---- the volume's box (cold read 11-27, A7 A8): a turned host turns its zone; a volume with no extent on a side is no grid
  const r4 = (x) => Math.round(x * 1e4) / 1e4, spans = (v) => G.worldBox(v).getSize(new T3.Vector3()).toArray().map(r4);
  const one = (q, scale = [1, 1, 1], size = [6, 3, 9]) => GB.giVolumesOf({ entities: { room: { c: { transform: { pos: [0, 1.5, 0], q, scale }, zone: { shape: 'box', size }, 'gi-volume': {} } } } })[0];
  const s90 = spans(one([0, Math.SQRT1_2, 0, Math.SQRT1_2])), s45 = spans(one([0, Math.sin(Math.PI / 8), 0, Math.cos(Math.PI / 8)]));
  check('V1 a room turned a quarter about y is looked for where it is (9 × 3 × 6 in world axes); turned 45°, in the world box that holds it ((6 + 9)/√2 a side)',
    same(s90, [9, 3, 6]) && same(s45, [r4(15 / Math.SQRT2), 3, r4(15 / Math.SQRT2)]), [s90, s45]);

  const hung = GB.giVolumesOf({ entities: { hall: { c: { transform: { pos: [0, 0, 0], q: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [1, 1, 1] } } },
    room: { c: { transform: { pos: [2, 1.5, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, parent: { to: 'hall' }, zone: { shape: 'box', size: [6, 3, 9] }, 'gi-volume': {} } } } })[0];
  check('V1 …and so is a room hung from a turned parent (its world pose: centre and box)', same(spans(hung), [9, 3, 6]) && same(hung?.center.map(r4), [0, 1.5, -2]), hung);
  check('V2 a volume with no extent on a side (its host scaled flat, or a zone 0 m tall) has no grid (three divides by the grid\'s extent in every lit shader)',
    G.probeCounts(one([0, 0, 0, 1], [1, 0, 1])) === null && G.probeCounts(one([0, 0, 0, 1], [1, 1, 1], [6, 0, 9])) === null && G.probeCounts(one([0, 0, 0, 1])) !== null, '');
}

{ // builder mode: every gi-volume's box drawn on its host (Godot's VoxelGI box, Unity's probe volume gizmo), coloured by where its bake stands
  const settles = (pred, ms = 30000) => tryUntil('a gi outline state', async () => { await run(1); return pred() ? true : undefined; }, { ms, step: 1 }).then(Boolean);
  const host = new T3.Group(), lines = () => host.children.filter((o) => o.userData?.giOutline), shows = (s) => settles(() => lines()[0]?.userData.giOutline === s, 5000), lamp = { lamp: { pos: [0, 2.5, 0], light: { intensity: 20 } } };
  await fresh(); dial(false); roomMeshes.set('room', host); St.hydrate(giRoom({ bounces: 0 }, lamp)); await run(50);
  check('O1 out of builder mode no outline is drawn', lines().length === 0, lines().length);
  BUS.bus.emit('build-mode', true);
  await settles(() => lines().length === 1);

  const o = lines()[0], bb = o ? new T3.Box3().setFromBufferAttribute(o.geometry.attributes.position) : null;
  check('O1 in builder mode the volume\'s host wears one outline: its zone\'s box (3 × 3 × 3 m about the host\'s origin), a gizmo, never picked; depth-tested, with a copy at 0.3 drawn only where a wall hides it (R 12-09: dim behind walls)', lines().length === 1 && !!bb && same(bb.min.toArray(), [-1.5, -1.5, -1.5]) && same(bb.max.toArray(), [1.5, 1.5, 1.5])
    && o.userData.isGizmo === true && (() => { host.updateMatrixWorld(true); const hits = new T3.Raycaster(new T3.Vector3(1.5, 1.5, 5), new T3.Vector3(0, 0, -1)).intersectObject(host, true); return hits.length === 0; })()
    && o.material.depthTest === true && (() => { const b = o.children.find((c) => c.userData?.giBehind); return !!b && b.geometry === o.geometry && b.material.depthTest === true && b.material.depthFunc === T3.GreaterDepth && Math.abs(b.material.opacity / o.material.opacity - 0.3) < 1e-9; })(),
    [lines().length, bb?.min?.toArray(), bb?.max?.toArray(), o?.material.depthTest, o?.children.map((c) => [c.material?.depthFunc, c.material?.opacity])]);
  check('O2 the box says where the bake stands, whatever the builder\'s own setting: not baked', lines()[0].userData.giOutline === 'none', lines()[0].userData.giOutline);
  const bake = bakeFor(St.state.st); edit((es) => { es.room['gi-volume'] = { bounces: 0, bake }; }); const ok = await shows('baked');
  edit((es) => { es.lamp.light = { intensity: 40 }; });
  check('O2 …then baked, and out of date after an edit', ok && await shows('stale'), [ok, lines()[0]?.userData.giOutline]);
  edit((es) => { es.room.zone = { shape: 'box', size: [4, 3, 3] }; });
  await settles(() => { const l = lines()[0]; return !!l && new T3.Box3().setFromBufferAttribute(l.geometry.attributes.position).max.x === 2; });
  check('O3 resizing the zone redraws the outline at the new size (one outline, not two)', lines().length === 1 && new T3.Box3().setFromBufferAttribute(lines()[0].geometry.attributes.position).max.x === 2, lines().length);
  BUS.bus.emit('build-mode', false);
  check('O1 …and leaving builder mode takes it away', await settles(() => lines().length === 0), lines().length);

  const lay = read('client/lib/edit/layout.js'), bld = read('client/lib/edit/build.js');
  check('O5 Create ▸ GI volume (the editor loads only render/gioutline.js, never the bake) writes a thing with a box zone of GI_PLACE\'s size, standing where the camera looks, and a gi-volume',
    /label: 'GI volume',\s*run: \(\) => createAtLook\(\{ zone: \{ shape: 'box', size: \[\.\.\.GI_PLACE\.size\] \}, 'gi-volume': \{\}, label: GI_PLACE\.label \}, \{ what: 'create GI volume', yOffset: GI_PLACE\.size\[1\] \/ 2 \}/.test(lay)
      && same((await import('../../client/lib/render/gioutline.js')).GI_PLACE.size, [6, 3, 6]) && /from '\.\.\/render\/gioutline\.js'/.test(lay) && !/render\/gi\.js'/.test(lay + bld), '');
}

check('G10 the frame loop steps it, hands it the world\'s objects, and EW.gi reads giDebug (main.js)', /registerSystem\('gi', updateGi\)/.test(read('client/main.js')) && /setRoomObjects\(\(\) => entities\)/.test(read('client/main.js')) && /\bgi: giDebug\b/.test(read('client/main.js')), '');
{ // where GI can't run it is off, and says why where the lead's capture rig looks (giDebug)
  await fresh(); dial(true); core.renderer.backend = { isWebGLBackend: true, extensions: { has: () => false } };
  St.hydrate(giRoom({ bake: bakeFor(giRoom({})) })); await run(50); const no = await press();
  check('G15 on a backend that can\'t draw it (WebGL 2 without float targets) no grid is built, giDebug says why, and the button does too',
    LP.made.length === 0 && /EXT_color_buffer_float/.test(G.giDebug().off ?? '') && /EXT_color_buffer_float/.test(no.said.say), [G.giDebug(), no.said]);
}

S.done();
