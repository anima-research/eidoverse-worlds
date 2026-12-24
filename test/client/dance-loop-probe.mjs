// gate: lane=browser
// dance-loop-probe — a person's dance goes on, and another person sees it go on: two real clients in an owned scratch
// world. One presses the action bar's dance tile with a real mouse; the clip must come round again on both screens, a
// real step must end it on both, and the tile must stop what it started. Which anims loop is posture-tiles-test.
//   bun test/client/dance-loop-probe.mjs        DANCE_SHOTS=<dir> keeps a picture of each step from each page
import { mkdirSync } from 'node:fs';
import { launchBrowser, ownedWorld, checker } from '../harness/probe-harness.mjs';
import { tryUntil } from '../gate/wait.ts';

const { check, done } = checker();
const SHOTS = process.env.DANCE_SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const world = await ownedWorld({ env: { SKIP_OPT_SWEEP: '1', TRUST_NAMES: '1' }, worlds: ['dance'], owner: 'dancer' });
const { browser } = await launchBrowser();
try {
  const open = async (name, at, camYaw) => {
    const ctx = await browser.newContext({ viewport: { width: 800, height: 500 } });   // software rendering: fewer pixels, more frames
    await ctx.addInitScript(() => { try { localStorage.setItem('ew-cloud-quality', 'off'); } catch {} });
    const pg = await ctx.newPage();
    await pg.goto(`${world.origin}/?world=dance&name=${name}&key=${world.key}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await pg.waitForFunction(() => document.getElementById('splash')?.classList.contains('gone') && !!globalThis.EW?.me?.(), null, { timeout: 120000 });
    await pg.evaluate(async ([at, y]) => { const C = await import('/lib/player/controller.js'); C.myState.pos.set(...at); C.setCamYaw(y); }, [at, camYaw]);
    return pg;
  };
  const dancer = await open('dancer', [0, 0, 0], 0);
  const viewer = await open('viewer', [1.2, 0, 3.5], 0);
  // on each page, every frame: which clip the dancer's body plays there, and how often the dance has come round
  const watch = (pg, who) => pg.evaluate(async (who) => {
    const { getMe } = await import('/lib/player/my-body.js'), { remotes } = await import('/lib/player/remotes.js');
    const w = globalThis.__dance = { slot: null, rounds: 0, last: 0 };
    const f = () => { const av = who === 'me' ? getMe() : remotes.get(who)?.avatar; w.slot = av?.currentSlot ?? null;
      const t = w.slot === 'dance' ? av.current?.time ?? 0 : 0; if (w.slot === 'dance' && t < w.last - 0.5) w.rounds++; w.last = t; requestAnimationFrame(f); };
    f();
  }, who);
  await watch(dancer, 'me'); await watch(viewer, 'dancer');
  const pages = [['dancer', dancer], ['viewer', viewer]];
  const seen = async () => Object.fromEntries(await Promise.all(pages.map(async ([n, pg]) => [n, await pg.evaluate(() => ({ ...globalThis.__dance }))])));
  const both = (what, ok, ms) => tryUntil(what, async () => { const s = await seen(); return ok(s.dancer) && ok(s.viewer) ? s : null; }, { ms });
  const shot = async (step) => { if (SHOTS) for (const [n, pg] of pages) await pg.screenshot({ path: `${SHOTS}/${step}-${n}.png` }); };
  const TILE = '[data-frame="actions"] [data-anim=dance]';
  const lit = (want) => tryUntil(`the tile is ${want ? 'lit' : 'dark'}`, () => dancer.evaluate(([t, w]) => document.querySelector(t).classList.contains('on') === w, [TILE, want]), { ms: 3000 });
  await both('the dancer stands on both screens', (s) => s.slot === 'idle', 60000);
  await dancer.evaluate(async () => (await import('/lib/ui/windows.js')).getFrame('actions').show());

  await dancer.click(TILE);
  const danced = await both('the dance comes round again', (s) => s.rounds >= 1 && s.slot === 'dance', 60000);
  check('D1 one press of the dance tile: the dance is past its clip\'s length and still going, on my screen and on another person\'s, my tile lit',
    danced && await lit(true), JSON.stringify(await seen()));
  await shot('dancing');

  await dancer.keyboard.down('w');
  const walked = await both('walking', (s) => s.slot === 'walk', 15000);
  await shot('walking');
  await dancer.keyboard.up('w');
  const stood = await both('standing', (s) => s.slot === 'idle', 15000);
  check('D2 a step ends it on both screens, and it doesn\'t come back when the step ends', walked && stood && await lit(false), JSON.stringify(await seen()));

  await dancer.click(TILE);
  const again = await both('dancing again', (s) => s.slot === 'dance', 15000);
  await dancer.click(TILE);
  check('D3 pressing the tile again stops it on both screens', again && await both('standing', (s) => s.slot === 'idle', 15000) && await lit(false), JSON.stringify(await seen()));
  await shot('stopped');
} catch (e) { check('probe ran', false, e.message); }
finally { try { await browser.close(); } catch {} try { await world.close(); } catch {} }
done();
