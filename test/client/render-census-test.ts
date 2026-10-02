// render-census-test: the render census (render/render.js) counts renderer.render() calls per XR animation frame.
// renderCensusTick() runs only while presenting (xr.js updateXR), so a count kept on the DESKTOP piled up between
// sessions and the first VR tick folded all of it into `max`: the first [xr:rec] line of every session read
// max=12928 / 8712 / 299461, then 8-9 (BUG-HUNT 09-27). Real render.js; core.js swapped for a renderer whose
// presenting flag the test flips.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/render-census-test.ts
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register();
import { mock } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { suite } from '../gate/suite.ts';
const { check, done } = suite('render-census');
const THREE = await import('../../client/node_modules/three/build/three.module.js');
const TSL = await import('../../client/node_modules/three/build/three.tsl.js');   // warmqueue/materials import TSL from core.js
const base = fileURLToPath(new URL('../../client/lib/', import.meta.url));
const xr = { isPresenting: false, enabled: false };
const renderer: any = { xr, render() {}, getRenderTarget: () => null, info: { render: { calls: 0 }, memory: {} }, capabilities: {}, extensions: { get: () => null }, getContext: () => null, shadowMap: {}, setPixelRatio() {}, getPixelRatio: () => 1 };
const camera = new THREE.PerspectiveCamera();
mock.module(base + 'core.js', () => ({   // core.js's surface, with a renderer we steer
  THREE, TSL, renderer, camera, scene: new THREE.Scene(), canvas: document.createElement('canvas'), report() {},
  sun: new THREE.DirectionalLight(), ground: new THREE.Mesh(), hemi: new THREE.HemisphereLight(), grid: new THREE.Group(), BASE_PIXEL_RATIO: 1,
}));
const R: any = await import('../../client/lib/render/render.js');

const desktop = (n: number) => { xr.isPresenting = false; for (let i = 0; i < n; i++) renderer.render(null, camera); };
const vrFrame = (n: number) => { xr.isPresenting = true; for (let i = 0; i < n; i++) renderer.render(null, camera); R.renderCensusTick(); };
const enter = () => { xr.isPresenting = true; R.renderCensusReset?.(); };   // what xr.js does once setSession resolves

desktop(5000);                       // an evening on the desktop
enter();
vrFrame(3); R.renderCensusTake();
// a session that ends after an unreported busy frame and mid-frame, then desktop, then a new session
vrFrame(7); xr.isPresenting = true; renderer.render(null, camera); renderer.render(null, camera);
desktop(800);
check('(control) the last session did leave a foreign camera behind', R.renderCensusPeek() !== null);
enter();
check("a new session doesn't inherit the last one's foreign camera", R.renderCensusPeek() === null, R.renderCensusPeek());
vrFrame(2);
check("a second session's first line is its own frame (2): neither the desktop nor the last session's half-frame", R.renderCensusTake().max === 2, R.renderCensus);
R.renderCensusTake(); desktop(50); xr.isPresenting = true; R.renderCensusTick();
check('the desktop never counts while not presenting', R.renderCensusTake().max === 0, R.renderCensus);
// The real caller: xr.js must reset when a session starts and report the tail as it ends. Entering XR can't run in this
// suite, so these bind the call sites by source (weaker than running it; they do catch a call dropped or moved).
{ const src = await Bun.file(new URL('../../client/lib/xr/xr.js', import.meta.url)).text();
  const i = src.indexOf('await renderer.xr.setSession(session);'), j = src.indexOf('renderCensusReset()', i);
  check('xr.js resets the census right after setSession resolves (source binding)', i > 0 && j > i && j - i < 400 && !src.slice(i + 39, j).includes('await'), { i, j });
  const e = src.indexOf("tee('[xr] session end — teardown begins')"), k = src.indexOf('renderCensusTake()', e);
  check('xr.js reports the census tail as a session ends (source binding)', e > 0 && k > e && k - e < 500, { e, k }); }
done();
