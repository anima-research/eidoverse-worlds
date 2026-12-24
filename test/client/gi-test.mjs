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
  check('K2 the setting turned on: the stored light is fetched once and drawn, and nothing is baked', asked.length === 1 && asked[0].endsWith(bake.slice(7)) && LP.bakes.length === 0 && gridsIn().length === 1 && same(G.giDebug().grid, { id: 'room', counts: [3, 3, 3], lamps: 0 }), d());
  const grid = LP.made[0]; dial(false); await run(50);
  check('D1 …and turned off again it lights nothing at once, but stays in the scene: a light fewer builds every lit material again, in one frame', gridsIn().length === 1 && grid.intensity === 0 && !G.giDebug().grid, G.giDebug());
  dial(true); await run(50); check('D2 …so turned back on it is the same grid, lit', gridsIn()[0] === grid && grid.intensity > 0 && LP.made.length === 1, G.giDebug());
  dial(false); await run(400); check('D3 …and left off, it stays, unlit', gridsIn()[0] === grid && grid.intensity === 0, G.giDebug());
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

  // twin-warm.js waits here for frames that draw the scene, and none comes (a page in the background: its frames are kept till it is back): a new grid stays on its way
  const raf = globalThis.requestAnimationFrame, first = gridsIn()[0]; core.renderer._objects = { get() {} }; const kept = []; globalThis.requestAnimationFrame = (f) => kept.push(f);
  const third = bakeFor(St.state.st, 'room', 0x3000); edit((es) => { es.room['gi-volume'] = { bake: third }; }); await run(50);
  const waiting = G.giDebug().coming === 'room' && gridsIn()[0] === first && !first.disposed, late = LP.made.at(-1); edit((es) => { es.room['gi-volume'] = { bake: next }; }); await run(50);
  globalThis.requestAnimationFrame = raf; for (const f of kept) raf(f); await run(50); delete core.renderer._objects;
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
  check('B2 two hundred lamps in a room: every one is in the bake, each probe\'s picture lit by the 16 strongest where it stands (never more lights than a picture can hold, never one that doesn\'t reach), and the presser is told', lit.length === 16 && lit[15] === 200 && lit[0] > 100 && !lit.includes(9000) && /201 lamps/.test(many.said.say) && /16 strongest there/.test(many.said.say), [lit, many.said]);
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

{ // ---- a static lamp (light.bakeMode): its own light is traced into the probes (gidirect.js), and it is undrawn only where that bake is shown
  // Each row seen red (12-23). R1: sees() answering true; the lamp's own thing shadowing it; the cone left out of reach(). R2: one basis
  // term's sign. R3: TAPS 1. S1: every lamp baked whole, not only static ones in the box. S2: lampsNow not asked again after a change;
  // clear() not telling the rig. L1: glass let in; dark faces given texels. L2: the second look at edges off. L3: the half texel
  // left out. L4: the mesh's own material not put back. S4: a changed thing not looked at again; a bake not holding the lightmap off.
  const D = await import('../../client/lib/render/gidirect.js'), V = (x, y, z) => new T3.Vector3(x, y, z), I = new T3.Matrix4();
  const wall = new T3.Mesh(new T3.BoxGeometry(0.1, 4, 4)); wall.position.set(0.5, 0, 0); wall.updateMatrixWorld(true);
  const room = D.roomTriangles([wall], I), L = (over = {}, own) => D.lampsIn([{ pos: V(2, 0, 0), color: 0xffffff, intensity: 8, range: 10, decay: 2, spot: null, dir: null, ...over }], I, () => own ?? null)[0];
  const win = (d) => (1 - (d / 10) ** 4) ** 2, near = (a, b) => Math.abs(a - b) < 1e-6 * Math.max(1, Math.abs(b));
  const spot = L({ spot: { angle: 0.3, inner: 0.1 }, dir: V(-1, 0, 0) });
  check('R1 a lamp lights a point by its colour × intensity × three\'s own falloff and range window × how the surface faces it; nothing through a wall, unless the wall is the lamp\'s own thing; nothing outside a spot\'s cone or on a surface facing away',
    L().rgb[0] === 8 && near(D.lit(room, L(), V(1, 0, 0), null), win(1)) && near(D.lit(room, L(), V(1, 0, 0), V(0.6, 0.8, 0)), win(1) * 0.6) && D.lit(room, L(), V(-1, 0, 0), null) === 0 && near(D.lit(room, L({}, new Set([0])), V(-1, 0, 0), null), win(3) / 9)
    && D.lit(room, L(), V(1, 0, 0), V(-1, 0, 0)) === 0 && D.lit(room, L({ range: 0.9 }), V(1, 0, 0), null) === 0 && near(D.lit(room, spot, V(1, 0, 0), null), win(1)) && D.lit(room, spot, V(1.5, 1.5, 0), null) === 0,
    [D.lit(room, L(), V(1, 0, 0), null), D.lit(room, L(), V(-1, 0, 0), null), D.lit(room, L({}, new Set([0])), V(-1, 0, 0), null), D.lit(room, spot, V(1, 0, 0), null)]);
  const ovalBeam = (oval) => L({ spot: { angle: 0.5, inner: 0.4 }, dir: V(-1, 0, 0), turn: new T3.Quaternion().setFromAxisAngle(V(0, 1, 0), Math.PI / 2), oval }), across = (o) => D.lit(room, ovalBeam(o), V(1, 0, 0.3), null), upright = (o) => D.lit(room, ovalBeam(o), V(1, 0.3, 0), null);
  check('R1 …an oval spot (scaled uneven in X and Y) is baked as wide as its round cone on one side and narrower on the other', across(null) > 0.5 && upright(null) > 0.5 && across([1, 0.25]) === across(null) && upright([1, 0.25]) === 0 && across([0.25, 1]) === 0, [across(null), upright(null), across([1, 0.25]), upright([1, 0.25]), across([0.25, 1])]);
  // a 2 × 2 × 2 grid over a 2 m box; the lamp far off along +x, so every tap sees it from one direction
  const sh = new Float32Array(8 * 27), far = D.lampsIn([{ pos: V(40, 0, 0), color: 0xff0000, intensity: 1600, range: 0, decay: 2, spot: null, dir: null }], I)[0];
  for (let i = 0; i < 8; i++) D.addLampsToProbe(sh, i, { size: [2, 2, 2], counts: [2, 2, 2] }, [far], null);
  const E = (i, n) => new T3.SphericalHarmonics3().fromArray(Array.from(sh.subarray(i * 27, i * 27 + 27))).getIrradianceAt(n, V(0, 0, 0));
  const toward = E(0, V(1, 0, 0)), away = E(0, V(-1, 0, 0)), side = E(0, V(0, 1, 0));
  check('R2 in a probe the lamp\'s light arrives from the lamp: a surface facing it reads what the lamp gives there (within the 7% nine coefficients allow), one facing away or side-on a sixteenth to a tenth, in the lamp\'s colour',
    Math.abs(toward.x - 1) < 0.09 && away.x < 0.08 && away.x >= 0 && side.x < 0.12 && toward.y === 0 && toward.z === 0, [toward.toArray(), away.toArray(), side.toArray()]);
  // a narrow spot straight down between the probes of a coarse grid: a point read alone would miss it
  const beam = D.lampsIn([{ pos: V(0, 0.9, 0), color: 0xffffff, intensity: 10, range: 0, decay: 2, spot: { angle: 0.2, inner: 0.1 }, dir: V(0, -1, 0) }], I)[0], sh2 = new Float32Array(8 * 27);
  for (let i = 0; i < 8; i++) D.addLampsToProbe(sh2, i, { size: [1, 2, 1], counts: [2, 2, 2] }, [beam], null);
  check('R3 a probe stands for the cell round it: a narrow beam that falls between probes still lights them', sh2.subarray(0, 27).some((v) => v > 0), Array.from(sh2.subarray(0, 3)));

  await fresh(); dial(false); core.renderer.backend = { isWebGPUBackend: true };
  roomMeshes.get('walls').userData.entityId = 'walls';   // as realize/models.js marks a thing's object
  const wallsMesh = roomMeshes.get('walls').children[0], wallsOwn = wallsMesh.material;
  const lampE = (x, bakeMode) => ({ pos: [x, 2, 0], light: { kind: 'point', color: 0xffffff, intensity: 10, range: 5, decay: 2, ...(bakeMode ? { bakeMode } : {}) } });
  const ask = (k, x, bakeMode) => LR.requestLight(`complight:${k}`, { authored: true, pos: [x, 2, 0], intensity: 10, range: 5, decay: 2, bakeMode });
  ask('fixed', 1, 'static'); ask('live', -1, 'dynamic'); ask('porch', 4, 'static');   // porch: static, standing outside the 3 m box, its light reaching in
  const world = (gi, fixedAt = 1) => giRoom(gi, { walls: { pos: [0, 0, 0], mesh: { shape: 'box', size: [3, 3, 3] } }, fixed: lampE(fixedAt, 'static'), live: lampE(-1), porch: lampE(4, 'static') });
  St.hydrate(world({})); await run(50); const first = await press(); if (!first.said?.ok) console.log('S1 press', first.said); const file = GB.readBake(store.get(first.wrote[1][0].slice(7)), first.wrote[1][0]).bake;
  const hashOf = (id) => GB.roomThings(Z.foldOfView(St.state.st), GB.giVolumesOf(Z.foldOfView(St.state.st))[0]).find((t) => t.id === id)?.hash;
  check('S1 the button bakes a static lamp whole and says so: the file names it, and only it (not a dynamic lamp, nor a static one standing outside the box); every lamp is still in the proxy for its bounce',
    first.said?.ok && /1 static lamp whole/.test(first.said.say) && same(file?.direct, [hashOf('fixed')]) && proxyOf().filter((o) => o.isLight).length === 3, [first.said, file?.direct]);
  const shown = async (gi, fixedAt) => { St.applyView(world(gi, fixedAt)); await run(60); return ['fixed', 'live', 'porch'].map((k) => LR.lampBaked(`complight:${k}`)).join(); };
  const baked = { bake: first.wrote[1][0] }, say = { off: await shown(baked) }; dial(true);
  say.on = await shown(baked); say.lamps = G.giDebug().grid?.lamps; say.moved = await shown(baked, 0.5); say.back = await shown(baked, 1);
  say.unbaked = await shown({}); say.again = await shown(baked); dial(false); await run(60); say.offAgain = ['fixed'].map((k) => LR.lampBaked(`complight:${k}`)).join();
  check('S2 a viewer shown that bake does not draw the lamp it holds; with the setting off, the bake gone, or the lamp moved since, the lamp is drawn live (nobody stands unlit), and put back it is undrawn again',
    same(say, { off: 'false,false,false', on: 'true,false,false', lamps: 1, moved: 'false,false,false', back: 'true,false,false', unbaked: 'false,false,false', again: 'true,false,false', offAgain: 'false' }), say);
  // ---- the lightmap the same bake lays over still, flat-faced meshes (gilightmap.js)
  const M = await import('../../client/lib/render/gilightmap.js'), LMF = await import('../../shared/gilightmap.js');
  const slab = (w, hgt, d, x, y, z) => { const m = new T3.Mesh(new T3.BoxGeometry(w, hgt, d), new T3.MeshStandardMaterial()); m.position.set(x, y, z); m.updateMatrixWorld(true); return m; };
  // a 4 × 3 × 4 m box about the origin: a floor whose top is the box's bottom face, a lamp 2 m above its middle, a small slab between them, and a ball
  const floor = slab(4, 0.1, 4, 0, -1.55, 0), shade = slab(1, 0.1, 1, 0, -0.5, 0), ball = new T3.Mesh(new T3.SphereGeometry(0.4, 24, 16), new T3.MeshStandardMaterial()); ball.updateMatrixWorld(true);
  const glass = slab(1, 1, 1, 1, 0, 1); glass.material.transparent = true;
  const found = [floor, shade, ball, glass].filter(M.mappable).map((mesh, nth) => ({ mesh, thing: `${nth}`.repeat(16), nth })), plan = M.layout(found, I, [4, 3, 4]);
  const rm = D.roomTriangles([floor, shade], I), bulb = D.lampsIn([{ pos: V(0, 0.5, 0), color: 0xffffff, intensity: 8, range: 0, decay: 2, spot: null, dir: null }], I)[0];
  const work = M.light(plan, rm, [bulb], null); let step; while (!(step = work.next()).done);
  const top = plan.meshes[0].charts.find((c) => c.n[1] > 0.9), under = plan.meshes[0].charts.find((c) => c.n[1] < -0.9), rgbAt = (c, x, z) => { const cu = x * c.u[0] + z * c.u[2], cv = x * c.v[0] + z * c.v[2], tx = Math.round(((cu - c.min[0]) / (c.max[0] - c.min[0])) * (c.size[0] - 1)), ty = Math.round(((cv - c.min[1]) / (c.max[1] - c.min[1])) * (c.size[1] - 1)); return LMF.unpackRGB9E5(step.value[(c.at[1] + ty) * plan.width + c.at[0] + tx], [0, 0, 0])[0]; };
  const want = (x, z) => { const d = Math.hypot(x, 2, z); return (8 / (d * d)) * (2 / d); };
  check('L1 a still mesh of flat faces is laid out a face a chart at 20 texels a metre; a ball and a sheet of glass are not (the probes light them); a face wholly outside the box takes no texels',
    plan.meshes.length === 2 && plan.density === 20 && same(top.size, [81, 81]) && under.dark === true && !under.at && plan.meshes[1].charts.every((c) => !c.dark) && plan.width === 128 && plan.height < 128, [plan.width, plan.height, plan.meshes.length, top.size]);
  check('L2 a texel holds what the lamp gives its place, by distance and by how the face leans; in the slab\'s shadow it holds nothing, and the shadow\'s edge is graded, not a step',
    Math.abs(rgbAt(top, 1.5, 0) / want(1.5, 0) - 1) < 0.01 && Math.abs(rgbAt(top, -1, 1.5) / want(-1, 1.5) - 1) < 0.01 && rgbAt(top, 0, 0) === 0 && rgbAt(top, 0.5, 0.5) === 0
    && [0.9, 0.95, 1.0, 1.05, 1.1].map((x) => rgbAt(top, x, 0) / want(x, 0)).some((f) => f > 0.1 && f < 0.9), [rgbAt(top, 1.5, 0), want(1.5, 0), [0.9, 0.95, 1.0, 1.05, 1.1].map((x) => +(rgbAt(top, x, 0) / want(x, 0)).toFixed(2))]);
  const uv = M.cornersOf(plan.meshes[0], plan), geo = M.geometryWith(floor.geometry, uv), inTop = (t) => [0, 1, 2].every((k) => { const u = (uv[t * 6 + k * 2] / 65535) * plan.width, v = (uv[t * 6 + k * 2 + 1] / 65535) * plan.height; return u >= top.at[0] + 0.45 && u <= top.at[0] + top.size[0] - 0.45 && v >= top.at[1] + 0.45 && v <= top.at[1] + top.size[1] - 0.45; });
  check('L3 each corner of a face is stored half a texel inside its chart (the filter never reads the next face\'s light), a dark face\'s on the one dark texel; the mesh is then drawn corner by corner with those as its second UVs, and a mesh of another triangle count is left alone',
    top.tris.every(inTop) && under.tris.every((t) => [0, 1, 2].every((k) => Math.abs((uv[t * 6 + k * 2] / 65535) * plan.width - plan.dark[0] - 1) < 0.01)) && geo?.attributes.uv1?.count === 36 && geo.index === null && geo.attributes.position.count === 36 && M.geometryWith(ball.geometry, uv) === null, [geo?.attributes.uv1?.count]);
  const shownMap = M.makeShown({ width: plan.width, height: plan.height, texels: step.value }), own = { geo: floor.geometry, mat: floor.material };
  const n1 = shownMap.sync([{ mesh: floor, uv }]), worn = floor.material !== own.mat && floor.material.lightMap === shownMap.tex && floor.material.userData.giLightmap === true && !!floor.geometry.attributes.uv1 && own.mat.lightMap == null;
  shownMap.intensity(0.25); const dim = floor.material.lightMapIntensity; const paint = new T3.MeshStandardMaterial({ color: 0xff0000 }); floor.material = paint; shownMap.sync([{ mesh: floor, uv }]);
  const repainted = floor.material !== paint && floor.material.color.getHex() === 0xff0000 && floor.material.lightMap === shownMap.tex; shownMap.sync([]);
  check('L4 a shown lightmap puts a copy of the mesh\'s own material and geometry on it, dimmed with the volume\'s energy and the day; a material someone has since put on the mesh is copied anew; no longer wanted, the mesh has its own back',
    n1 === 1 && worn && dim === 0.25 && repainted && floor.material === paint && floor.geometry === own.geo && shownMap.count() === 0, [n1, worn, dim, repainted]);
  shownMap.free();

  // through the button and a viewer: the room's box of walls (a 3 m cube on the volume's faces)
  const mapFile = file?.lightmap && LMF.decodeLightmap(store.get(file.lightmap.slice(7)));
  check('S3 the same press lays a lightmap over the room\'s still, flat-faced meshes and stores it as a second file the bake names; the presser is told its size',
    /^sha256:[0-9a-f]{64}$/.test(file?.lightmap ?? '') && mapFile?.meshes?.length === 1 && mapFile.meshes[0].thing === hashOf('walls') && mapFile.meshes[0].uv.length === 72 && /lightmap on 1 still thing/.test(first.said.say), [file?.lightmap, first.said?.say, mapFile?.error]);
  dial(true); St.applyView(world(baked)); await run(120); const on = [G.giDebug().lightmap?.on, wallsMesh.material !== wallsOwn && wallsMesh.material.userData.giLightmap === true];
  edit((es) => { es.walls.pos = [0, 0, 0.5]; }); await run(120); const movedOff = [G.giDebug().lightmap?.on, wallsMesh.material === wallsOwn];
  edit((es) => { es.walls.pos = [0, 0, 0]; }); await run(120); const backOn = G.giDebug().lightmap?.on;
  LP.bakes.length = 0; const again = await press(); const proxyMats = proxyOf().filter((o) => o.isMesh).map((m) => m.material === wallsOwn); await run(120);
  const afterBake = G.giDebug().lightmap?.on; dial(false); await run(60); const dark = [wallsMesh.material !== wallsOwn, wallsMesh.material.lightMapIntensity, LR.lampBaked('complight:fixed')]; dial(true); await run(60); const lightAgain = wallsMesh.material.lightMapIntensity > 0 && LR.lampBaked('complight:fixed'); dial(false); await run(60);
  check('S4 a viewer shown the bake has the lightmap on the meshes it was made for; a thing moved since gets its own material back (the probes light it) and the lightmap again when it is put back; with the setting off the mesh keeps its lightmapped copy at no light (taking it off would rebuild its program) while the lamp is drawn live, and switched on again both are back at once',
    same([on, movedOff, backOn, afterBake, dark, lightAgain], [[1, true], [0, true], 1, 1, [true, 0, false], true]), [on, movedOff, backOn, afterBake, dark, lightAgain]);
  check('S4 …and a bake pressed while a lightmap is shown sees the room\'s own materials, never the lightmapped copies', again.said?.ok && proxyMats.length > 0 && proxyMats.every(Boolean), [again.said, proxyMats]);
  // the probes' light node, asked to build for a material (three's builder): a lightmapped copy must not take the probes' light as well
  const GG = await import('../../client/lib/render/gigrid.js'), U = core.TSL.uniform, Node = GG.localGridNode(class { constructor(l) { this.light = l; for (const k of G.GRID_UNIFORMS) this[k] = U(0); } }, core.TSL.renderGroup);
  const builds = (material) => { let n = 0; new Node({ texture: {}, falloff: 0, userData: {} }).setup({ material, context: { irradiance: { addAssign: () => { n++; } } } }); return n; };
  check('S5 a mesh that wears the lightmap is not lit by the probes as well (its texels hold what they would give); every other material is', builds({ userData: { giLightmap: true } }) === 0 && builds({ userData: {} }) === 1 && builds({}) === 1, [builds({ userData: { giLightmap: true } }), builds({})]);
  for (const k of ['fixed', 'live', 'porch']) LR.releaseLight(`complight:${k}`);
  // S6: the whole bake used to be dimmed by day, a lamp that burns by day (light.daytime full) with it, while the rig no longer drew that lamp
  dial(true); const noon = {};
  for (const [name, others] of [['alone', []], ['beside one that dims', ['dusk']]]) {
    await fresh(); const day = (k, x, full) => { LR.requestLight(`complight:${k}`, { authored: true, pos: [x, 2, 0], intensity: 10, range: 5, decay: 2, bakeMode: 'static', dayAware: !full }); const e = lampE(x, 'static'); return { ...e, light: { ...e.light, ...(full ? { daytime: 'full' } : {}) } }; };
    const lamps = { always: day('always', 1, true), ...Object.fromEntries(others.map((k) => [k, day(k, -1, false)])) }; St.hydrate(giRoom({}, lamps)); await run(50); const p = await press();
    LR.setDayness(1); edit((es) => { es.room['gi-volume'] = { bake: p.wrote[1]?.[0] }; }); await run(60);
    noon[name] = Object.fromEntries(Object.keys(lamps).map((k) => [k, LR.lampBaked(`complight:${k}`) ? gridsIn()[0].intensity : 'live'])); LR.setDayness(null); for (const k in lamps) LR.releaseLight(`complight:${k}`);
  }
  dial(false);
  check('S6 at noon a static lamp that burns by day is lit: its bake is not dimmed where every lamp in it burns by day, and beside a lamp that dims it is drawn live', same(noon, { alone: { always: 1 }, 'beside one that dims': { always: 'live', dusk: 0 } }), noon);
}

S.done();
