// bun test/client/full-detail-test.ts — the resident's "keep full detail" switch (governor.js setFullDetail). While it is on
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
  for (const f of ['^(\\.\\.?/)+(render/)?lightrig\\.js$', '^\\.\\.?/realize/emitters\\.js$', '^\\.\\.?/terrain\\.js$', '^(\\.\\.?/)+(render/)?frameloop\\.js$', '^(\\.\\.?/)+(player/)?remotes\\.js$', '^(\\.\\.?/)+(ui/)?ui\\.js$',
    '^(\\.\\.?/)+(ui/)?statuschips\\.js$', '^\\.\\./core\\.js$', '^\\.\\./assets\\.js$', '^\\.\\./colliders\\.js$', '^(\\.\\.?/)+(render/)?lightgizmo\\.js$', '^\\.\\./world\\.js$',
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
const { modelQuality } = await import('../../client/lib/realize/models.js');
const { bus } = await import('../../client/lib/base.js');
const dbg = () => G.governorDebug();
const sheds = () => (dbg().history as string[]).filter((h) => h.startsWith('−')).length;
const tick = (fps: number) => { G.governPerformance(fps); G.applyPendingPixelRatio(); };
stub.setSystemEvery('autos', 1);   // the shared stub starts cosmetics pre-shed; begin from full rate
// every visible value the ladder moves, as the renderer would see it
const visible = () => ({ slotCap: S.slotCap, casterBudget: S.casterBudget, emitters: S.emitterQuality,
  autos: stub.getSystemEvery('autos'), grass: S.grass, lodShed: modelQuality.shed, pixelRatio: dbg().pixelRatio,
  lodBias: S.lodBias, shadowMap: S.shadowMap });
const FULL = { slotCap: 4, casterBudget: 12, emitters: 'auto', autos: 1, grass: 1, lodShed: false, pixelRatio: 1, lodBias: 1, shadowMap: 2048 };
const same = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);

check('default is off (the governor drives, as upstream)', G.getFullDetail() === false && dbg().fullDetail === false);
check('(setup) the scene starts at full detail', same(visible(), FULL), visible());

// CONTROL: switch off, a long slow stretch walks the whole ladder down — every lever but the lamps (below)
const toasts0 = stub.toasts.length;
for (let i = 0; i < 150; i++) tick(12);
const down = visible();
const moved = Object.keys(FULL).filter((k) => (down as any)[k] !== (FULL as any)[k]);
// the sun's shadow map size is in FULL but is not a lever: the detail lever stops resizing it (a size there and back
// while a model is not drawn leaves it on a destroyed texture; governor-xr has the why); nor is the slot cap (below)
const LEVERED = Object.keys(FULL).filter((k) => k !== 'shadowMap' && k !== 'slotCap');
check('control — off, slow: every lever shed', LEVERED.every((k) => moved.includes(k)), { down, unmoved: LEVERED.filter((k) => !moved.includes(k)) });
check('…and the sun\'s shadow map size is left where it was', (down as any).shadowMap === FULL.shadowMap, { down });
// LOSE FIDELITY BEFORE MEANING (critique 2026-11-25 C.2, §4): three evaluates every light slot on every lit fragment,
// lit or idle (lab 11-23), so lowering the slot cap darkens a lamp and buys no GPU time. The ladder no longer does it.
check('L1 off, slow for 150 s with two lamps lit: the slot cap never drops (no lamp goes dark)', down.slotCap === FULL.slotCap, { slotCap: down.slotCap });
check('L2 …no "lights" rung in the history', !(dbg().history as string[]).some((h) => /lights/.test(h)), (dbg().history as string[]).filter((h) => /lights/.test(h)));
check('L3 …and no "turned a light down" toast', !stub.toasts.slice(toasts0).some((t: any) => /light/.test(t.msg)), stub.toasts.slice(toasts0).map((t: any) => t.msg));

// switching on hands everything back at once — no 5s-smooth streak per notch
G.setFullDetail(true);
G.applyPendingPixelRatio();
check('on: every visible value restored immediately', same(visible(), FULL), visible());
check('on: the renderer got the base pixel ratio', ratios.at(-1) === 1, ratios.slice(-3));
check('on: persisted', mem.get('ew-full-detail') === '1', [...mem]);

// on, slow + dead band: nothing moves
const s0 = sheds();
for (let i = 0; i < 60; i++) tick(12);
check('on, slow for 60s: nothing sheds', sheds() === s0 && same(visible(), FULL), visible());
for (let i = 0; i < 60; i++) tick(40);
check('on, sustained mid fps: no cruise pixel step', sheds() === s0 && dbg().pixelRatio === 1, visible());

// off again: the governor resumes, cruise included
G.setFullDetail(false);
check('off: persisted', mem.get('ew-full-detail') === '0');
for (let i = 0; i < 30; i++) tick(40);
check('control — off, sustained mid fps: the cruise DOES step pixels', dbg().pixelRatio < 1, visible());
G.setFullDetail(true); G.setFullDetail(false); G.applyPendingPixelRatio();

// GRASS SHED, THEN CLEARED: restore() needs a live field, so the switch must reset the budget itself
for (let i = 0; i < 150 && S.grass >= 1; i++) tick(12);
check('(setup) the meadow was thinned', S.grass < 1, visible());
S.hasGrass = false;   // the meadow is cleared while thinned
G.setFullDetail(true);
check('grass cleared while thinned: the budget is back to full, so a regrown meadow is not thin', S.grass === 1, visible());
S.hasGrass = true;
G.setFullDetail(false); G.applyPendingPixelRatio();

// PIXELS SHED, THEN VR: the pixels lever declines in a headset, so the switch must queue the base for after exit
for (let i = 0; i < 150 && dbg().pixelRatio >= 1; i++) tick(12);
check('(setup) the desktop pixel ratio was shed', dbg().pixelRatio < 1, visible());
stub.renderer.xr.isPresenting = true;
const w0 = ratios.length;
G.setFullDetail(true);
G.applyPendingPixelRatio();
check('in a headset: switching on does not resize the headset view', ratios.length === w0, ratios.slice(w0));
stub.renderer.xr.isPresenting = false;
bus.emit('xr:exit-resized'); G.applyPendingPixelRatio();
check('…and after exit the desktop comes back at the base ratio, not the shed one', ratios.at(-1) === 1 && dbg().pixelRatio === 1, { writes: ratios.slice(w0), now: dbg().pixelRatio });

// A CAP LEFT LOWERED (by anything but the ladder: an older build's shed, a tool) still comes back, both ways out
G.setFullDetail(false); G.applyPendingPixelRatio();
for (let i = 0; i < 80; i++) tick(72);                       // smooth: unwind whatever is shed
S.slotCap = 2;
for (let i = 0; i < 40; i++) tick(72);
check('L4 a slot cap left lowered is restored by smooth seconds, a notch at a time, to the full pool', S.slotCap === 4, visible());
S.slotCap = 1;
G.setFullDetail(true);
check('L5 …and "keep full detail" hands it back at once', S.slotCap === 4, visible());
G.setFullDetail(false);
check('L6 the debug surface still reports slotCap (the lab\'s tools read it)', dbg().slotCap === 4, dbg().slotCap);

T.done();
