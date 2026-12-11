// The render census (client/lib/render/render.js) counts renderer.render() calls per XR animation frame.
// renderCensusTick() runs only while presenting (xr/xr.js updateXR), so a count kept on the DESKTOP piled up between
// sessions and the first VR tick folded all of it into `max`: the first [xr:rec] line of every session read
// max=12928 / 8712 / 299461, then 8-9 (BUG-HUNT 09-27). Real render.js; core.js stubbed with a renderer we steer.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/render-census-test.mjs
// Mutations (each must go red): count every render, not only while presenting; renderCensusReset keeps maxPerFrame
// or foreign; xr.js drops the reset after setSession or the tail at session end.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { plugin } from 'bun';
import { readFileSync } from 'node:fs';
import { stubResolve } from '../harness/stub.ts';
import { suite } from '../gate/suite.ts';
const S = suite('render-census');
GlobalRegistrator.register();
const HERE = import.meta.dir; const here = (p) => `${HERE}/${p}`;
plugin({ name: 'core-stub', setup(build) {
  stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
  stubResolve(build, /^(\.\.?\/)+(render\/)?loadwork\.js$/, () => ({ path: here('../stubs/loadwork-stub.mjs') }));
} });
const { renderer, camera } = await import('../stubs/core-stub.mjs');
renderer.render = () => {}; renderer.getRenderTarget = () => null;   // installed before render.js wraps it
const xr = renderer.xr;
const R = await import('../../client/lib/render/render.js');

const desktop = (n) => { xr.isPresenting = false; for (let i = 0; i < n; i++) renderer.render(null, camera); };
const vrFrame = (n) => { xr.isPresenting = true; for (let i = 0; i < n; i++) renderer.render(null, camera); R.renderCensusTick(); };
const enter = () => { xr.isPresenting = true; R.renderCensusReset?.(); };
const other = { type: 'OrthographicCamera' };   // not the main pass's camera: the census records it as foreign

desktop(5000);                       // an evening on the desktop
enter();
S.check('a session starts with no foreign camera carried over', R.renderCensusPeek() === null);
vrFrame(3);
S.check('the first VR line counts only that frame (3), not the desktop renders before it', R.renderCensusTake().max === 3, JSON.stringify(R.renderCensus));
vrFrame(2); vrFrame(9); vrFrame(4);
S.check('later lines report the busiest frame since the last line (9)', R.renderCensusTake().max === 9);
// a session that ends after an unreported busy frame and mid-frame, then desktop, then a new session
vrFrame(7); xr.isPresenting = true; renderer.render(null, other); renderer.render(null, camera);
desktop(800);
S.check('(the last session did leave a foreign camera behind, so the next check means something)', R.renderCensusPeek() !== null);
enter();
S.check("a new session doesn't inherit the last one's foreign camera", R.renderCensusPeek() === null, JSON.stringify(R.renderCensusPeek()));
vrFrame(2);
S.check("a second session's first line is its own frame (2): neither the desktop nor the last session's half-frame", R.renderCensusTake().max === 2, JSON.stringify(R.renderCensus));
S.check('the desktop never counts while not presenting', (() => { R.renderCensusTake(); desktop(50); xr.isPresenting = true; R.renderCensusTick(); return R.renderCensusTake().max === 0; })());
// The real caller: xr.js must reset when a session starts and report the tail when it ends. Entering XR can't run here,
// so these bind the call sites by source (weaker than running it; they catch a call dropped or moved).
{ const src = readFileSync(`${HERE}/../../client/lib/xr/xr.js`, 'utf8');
  const i = src.indexOf('await renderer.xr.setSession(session);'), j = src.indexOf('renderCensusReset()', i);
  S.check('xr.js resets the census right after setSession resolves (source binding)', i > 0 && j > i && j - i < 400 && !src.slice(i + 39, j).includes('await'), JSON.stringify({ i, j }));
  const e = src.indexOf("tee('[xr] session end — teardown begins')"), k = src.indexOf('renderCensusTake()', e);
  S.check('xr.js reports the census tail as a session ends (source binding)', e > 0 && k > e && k - e < 500, JSON.stringify({ e, k })); }
S.done();
