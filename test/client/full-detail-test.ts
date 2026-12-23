// bun test/client/full-detail-test.ts — the resident's "keep full detail" switch (settings.js quality.fullDetail, applied by governor.js). While it is on
// the governor never sheds a lever and the dead-band cruise never steps pixels; turning it on hands back whatever was
// already shed, at once (a pixel ratio shed before VR entry waits for the exit) — including a grass budget shed before the meadow was
// cleared — and the choice persists. The REAL governor.js runs over test/stubs/full-detail-stub.mjs (lod-client-stub with
// stateful levers), so each restore is asserted on the value it sets, not on the governor's own flags. Controls: the
// same drives with the switch off DO shed, so every "nothing moved" has a subject.
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
import { suite } from "../gate/suite.ts";
const STUB = fileURLToPath(new URL('../stubs/full-detail-stub.mjs', import.meta.url));
plugin({ name: 'full-detail-stub', setup(b) {
  for (const f of ['^(\\.\\.?/)+(render/)?lightrig\\.js$', '^\\.\\.?/realize/emitters\\.js$', '^\\.\\.?/terrain\\.js$', '^(\\.\\.?/)+(render/)?frameloop\\.js$', '^(\\.\\.?/)+(player/)?remotes\\.js$',
    '^(\\.\\.?/)+(ui/)?graphics-notice\\.js$', '^\\.\\./core\\.js$', '^\\.\\./assets\\.js$', '^\\.\\./colliders\\.js$', '^(\\.\\.?/)+(render/)?lightgizmo\\.js$', '^\\.\\./world\\.js$',
    '^(\\.\\.?/)+(render/)?materials\\.js$'])
    stubResolve(b, new RegExp(f), () => ({ path: STUB }));
} });
const mem = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => mem.set(k, String(v)), removeItem: (k: string) => mem.delete(k) };
const T = suite("full-detail");
const check = (n: string, ok: unknown, d?: unknown) => T.check(n, ok, d);

const stub: any = await import(STUB);
const S = stub.state;
const ratios: number[] = [];
stub.renderer.setPixelRatio = (r: number) => { ratios.push(r); };
stub.renderer.xr = { isPresenting: false };
const G: any = await import('../../client/lib/render/governor.js');
const { bus } = await import('../../client/lib/base.js');
const { settings } = await import('../../client/lib/settings.js');
const fullDetail = (on: boolean) => settings.set('quality.fullDetail', on);
const storedFull = () => JSON.parse(mem.get('ew-settings') ?? '{}').set?.['quality.fullDetail'];
const dbg = () => G.governorDebug();
const sheds = () => (dbg().history as string[]).filter((h) => h.startsWith('−')).length;
const tick = (fps: number) => { G.governPerformance(fps); G.applyPendingPixelRatio(); };
stub.setSystemEvery('autos', 1);   // the shared stub starts cosmetics pre-shed; begin from full rate
// every visible value the ladder moves, as the renderer would see it
const visible = () => ({ casterBudget: S.casterBudget, emitters: S.emitterQuality,
  autos: stub.getSystemEvery('autos'), grass: S.grass, lodShed: settings.effective('models.detail') === 'eco', pixelRatio: dbg().pixelRatio,
  lodBias: S.lodBias, shadowMap: S.shadowMap, spotRes: settings.effective('shadows.spotResolution'), lampShed: S.lampShed });
const FULL = { casterBudget: 12, emitters: 'auto', autos: 1, grass: 1, lodShed: false, pixelRatio: 1, lodBias: 1, shadowMap: 2048, spotRes: 1024, lampShed: false };
const same = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);

check('default is off (the governor drives, as upstream)', settings.get('quality.fullDetail') === false && dbg().fullDetail === false);
check('(setup) the scene starts at full detail', same(visible(), FULL), visible());

// CONTROL: switch off, a long slow stretch walks the whole ladder down
const toasts0 = stub.toasts.length;
for (let i = 0; i < 150; i++) tick(12);
const down = visible();
const moved = Object.keys(FULL).filter((k) => (down as any)[k] !== (FULL as any)[k]);
// the sun's shadow map size is in FULL but is not a lever: the detail lever stops resizing it (a size there and back
// while a model is not drawn leaves it on a destroyed texture; governor-xr has the why)
const LEVERED = Object.keys(FULL).filter((k) => k !== 'shadowMap');
check('control — off, slow: every lever shed', LEVERED.every((k) => moved.includes(k)), { down, unmoved: LEVERED.filter((k) => !moved.includes(k)) });
check('…and the sun\'s shadow map size is left where it was', (down as any).shadowMap === FULL.shadowMap, { down });
// LOSE FIDELITY BEFORE MEANING (critique 2026-11-25 C.2, §4): three evaluates every light slot on every lit fragment,
// lit or idle (lab 11-23), so dropping a lamp darkens it and buys no GPU time. The ladder has no lamp lever.
check('L2 off, slow for 150 s: no "lights" rung in the history', !(dbg().history as string[]).some((h) => /lights/.test(h)), (dbg().history as string[]).filter((h) => /lights/.test(h)));
check('L3 …and no "turned a light down" toast', !stub.toasts.slice(toasts0).some((t: any) => /light/.test(t.msg)), stub.toasts.slice(toasts0).map((t: any) => t.msg));

// switching on hands everything back at once — no 5s-smooth streak per notch
fullDetail(true);
G.applyPendingPixelRatio();
check('on: every visible value restored immediately', same(visible(), FULL), visible());
check('on: the renderer got the base pixel ratio', ratios.at(-1) === 1, ratios.slice(-3));
check('on: persisted', storedFull() === true, [...mem]);

// on, slow + dead band: nothing moves
const s0 = sheds();
for (let i = 0; i < 60; i++) tick(12);
check('on, slow for 60s: nothing sheds', sheds() === s0 && same(visible(), FULL), visible());
for (let i = 0; i < 60; i++) tick(40);
check('on, sustained mid fps: no cruise pixel step', sheds() === s0 && dbg().pixelRatio === 1, visible());

// off again: the governor resumes, cruise included
fullDetail(false);
check('off: persisted', storedFull() === false, [...mem]);
for (let i = 0; i < 30; i++) tick(40);
check('control — off, sustained mid fps: the cruise DOES step pixels', dbg().pixelRatio < 1, visible());
fullDetail(true); fullDetail(false); G.applyPendingPixelRatio();

// a renderer session pins full detail for this page only (main.js: settings.hold({ 'quality.fullDetail': true }))
{ const wrote = mem.get('ew-settings'); for (let i = 0; i < 30; i++) tick(40);
  const before = dbg().pixelRatio, release = settings.hold({ 'quality.fullDetail': true }), s1 = sheds();
  for (let i = 0; i < 60; i++) tick(12);
  check('held — what was shed is back, nothing sheds, and nothing is written', before < 1 && dbg().pixelRatio === 1 && sheds() === s1 && settings.get('quality.fullDetail') === true && mem.get('ew-settings') === wrote, { before, now: visible(), store: [...mem] });
  release(); G.applyPendingPixelRatio(); }

// a new quality starts from what it says: settings.js forgets its sheds then, and so must the levers kept here
{ for (let i = 0; i < 150; i++) tick(12);
  const was = visible(); settings.set('tier', 'high'); G.applyPendingPixelRatio(); const now = visible(), mine = ['casterBudget', 'autos', 'grass', 'pixelRatio', 'lampShed'] as const;
  check('a new quality tier gives back everything that was shed, not only the rows', mine.every((k) => was[k] !== FULL[k] && now[k] === FULL[k]) && !dbg().detailShed, { was, now, detail: dbg().detailShed });
  settings.set('tier', null); G.applyPendingPixelRatio(); }

// GRASS SHED, THEN CLEARED: restore() needs a live field, so the switch must reset the budget itself
for (let i = 0; i < 150 && S.grass >= 1; i++) tick(12);
check('(setup) the meadow was thinned', S.grass < 1, visible());
S.hasGrass = false;   // the meadow is cleared while thinned
fullDetail(true);
check('grass cleared while thinned: the budget is back to full, so a regrown meadow is not thin', S.grass === 1, visible());
S.hasGrass = true;
fullDetail(false); G.applyPendingPixelRatio();

// PIXELS SHED, THEN VR: the pixels lever declines in a headset, so the switch must queue the base for after exit
for (let i = 0; i < 150 && dbg().pixelRatio >= 1; i++) tick(12);
check('(setup) the desktop pixel ratio was shed', dbg().pixelRatio < 1, visible());
stub.renderer.xr.isPresenting = true;
const w0 = ratios.length;
fullDetail(true);
G.applyPendingPixelRatio();
check('in a headset: switching on does not resize the headset view', ratios.length === w0, ratios.slice(w0));
stub.renderer.xr.isPresenting = false;
bus.emit('xr:exit-resized'); G.applyPendingPixelRatio();
check('…and after exit the desktop comes back at the base ratio, not the shed one', ratios.at(-1) === 1 && dbg().pixelRatio === 1, { writes: ratios.slice(w0), now: dbg().pixelRatio });

fullDetail(true); fullDetail(false); G.applyPendingPixelRatio();

// THE LAMP-SHADOW RUNG (research note 12-07: shadow-map resolution first, then every lamp shadow off at once, damped).
// It is the ladder's last rung, so it goes only after every rung above it is at its floor.
{ const lampHist = () => (dbg().history as string[]).filter((h) => /lampshadows/.test(h));
  let n = 0; for (; n < 300 && !S.lampShed; n++) tick(12);
  check('LR1 slow: the spots\' shadow maps step down to 512 before every lamp shadow goes, all at once', S.lampShed === true && lampHist().length >= 1
    && (dbg().history as string[]).findIndex((h) => /shadowmaps/.test(h)) < (dbg().history as string[]).findIndex((h) => /lampshadows/.test(h)) && settings.effective('shadows.spotResolution') === 512, { n, hist: dbg().history });
  // damped: smooth frames would restore it after 5 s; the rung waits 20 s from its last change
  let k = 0; for (; k < 60 && S.lampShed; k++) tick(60);
  check('LR2 smooth again: the lamp shadows come back, but not within 20 s of going', !S.lampShed && k >= 19, { k });
  // and not off again within 20 s of coming back, though the rungs above it are still at their floors
  let j = 0; for (; j < 60 && !S.lampShed; j++) tick(12);
  check('LR3 slow again at once: they go off again, but not within 20 s of coming back', S.lampShed && j >= 19, { j });
  fullDetail(true);
  check('LR3b "keep full detail" brings them back at once, inside the 20 s', S.lampShed === false, visible());
  fullDetail(false); G.applyPendingPixelRatio();
  // a count the viewer chose is theirs
  settings.set('shadows.lampCount', 2);
  for (let i = 0; i < 300; i++) tick(12);
  check('LR4 the viewer set shadowed lamps: a long slow stretch never switches lamp shadows off', S.lampShed === false, { hist: lampHist() });
  settings.set('shadows.lampCount', null); }

T.done();
