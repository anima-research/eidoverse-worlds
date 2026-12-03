// sky-domes-test — the REAL client/lib/sky/sky_baked.js live-dome hold and the REAL sky_interim.js gradient, the two
// neighbours sky-lifecycle-test fakes. Only their own neighbours are fakes: core.js (a real three scene and camera, a
// renderer that is never drawn with), base.js (a recording bus), warmqueue.js and framebudget.js.
//
//   bun test/client/sky-domes-test.mjs
import { fileURLToPath } from 'node:url';
import { mock } from 'bun:test';
import { suite } from '../gate/suite.ts';

const S = suite('sky-domes');
const check = (n, ok, d) => S.check(n, ok, d);
const THREE = await import('three');
const TSL = await import('three/tsl');
const lib = (f) => fileURLToPath(new URL(`../../client/lib/${f}`, import.meta.url));

const events = [];
const bus = { on: () => () => {}, emit: (ev, v) => events.push([ev, v]) };
const scene = new THREE.Scene();
const renderer = { getRenderTarget: () => null, setRenderTarget() {}, render() {} };
mock.module(lib('core.js'), () => ({ THREE, TSL, scene, renderer, camera: new THREE.PerspectiveCamera() }));
mock.module(lib('base.js'), () => ({ bus, tee() {}, CONFIG: { params: new URLSearchParams('') } }));
mock.module(lib('render/warmqueue.js'), () => ({ warm: async (_n, fn) => fn(), P_AMBIENT: 0 }));
mock.module(lib('render/framebudget.js'), () => ({ ask: () => true, spent() {}, turn() {} }));

const sb = await import('../../client/lib/sky/sky_baked.js');
const si = await import('../../client/lib/sky/sky_interim.js');

console.log('In a headset, sky_baked.js hides the live cloud domes until the baked sky is ready.');
{
  const parent = new THREE.Group(); scene.add(parent);
  const other = new THREE.Group(); scene.add(other);
  const domes = [new THREE.Mesh(), new THREE.Mesh()];
  parent.add(domes[0]); other.add(domes[1]);
  const api = { _internals: { sky: { domes } } };
  const home = () => domes[0].parent === parent && domes[1].parent === other;

  const held = sb.holdLiveDomes(api);
  check('A hold removes every live cloud dome from the scene', held === true && domes.every((d) => !d.parent) && sb.liveDomesHeld(),
    { held, parents: domes.map((d) => d.parent?.uuid ?? null), flag: sb.liveDomesHeld() });
  check('Holding the cloud domes again has no further effect', sb.holdLiveDomes(api) === false && domes.every((d) => !d.parent));
  sb.releaseLiveDomes();
  check('A release puts each cloud dome back under its old parent object', home() && !sb.liveDomesHeld(),
    { parents: domes.map((d) => d.parent === parent ? 'parent' : d.parent === other ? 'other' : d.parent?.type ?? null) });
  sb.releaseLiveDomes();
  check('After a second release, each cloud dome is still in the scene only once', parent.children.length === 1 && other.children.length === 1,
    { parent: parent.children.length, other: other.children.length });

  sb.holdLiveDomes(api); sb.detachBakedDome();
  check('Tearing down the sky returns any held cloud domes, so the teardown can dispose of them', home() && !sb.liveDomesHeld());

  sb.holdLiveDomes(api);
  const taken = sb.takeHeldDomes();
  check('Taking the held cloud domes returns them without adding them to the scene', taken.length === 2 && domes.every((d) => taken.includes(d))
    && domes.every((d) => !d.parent) && !sb.liveDomesHeld(), { taken: taken.length, distinct: new Set(taken).size });
  parent.add(domes[0]); other.add(domes[1]);

  parent.remove(domes[0]); other.remove(domes[1]);
  check('When no live cloud dome is in the scene, there is nothing to hold, and the hold does nothing', sb.holdLiveDomes(api) === false && !sb.liveDomesHeld());
  parent.removeFromParent(); other.removeFromParent();
}

console.log('The stand-in gradient sky in sky_interim.js announces when it shows and hides.');
{
  const told = () => events.filter(([ev]) => ev === 'sky-interim').map(([, v]) => v);
  events.length = 0;
  si.hideInterimSky();
  check('Hiding the gradient before it was ever shown sends no event', told().length === 0, told());
  const zen = new THREE.Vector3(0.1, 0.2, 0.6), hor = new THREE.Vector3(0.7, 0.7, 0.8);
  si.showInterimSky({ zenith: { value: zen }, horizon: { value: hor } });
  const mesh = si.interimSkyObject();
  check('Showing the gradient adds it to the scene and sends the event true', si.interimSkyShown() && mesh?.parent === scene
    && JSON.stringify(told()) === '[true]', told());
  si.showInterimSky({ zenith: { value: zen }, horizon: { value: hor } });
  check('Showing the gradient again sends no second event', JSON.stringify(told()) === '[true]', told());
  si.hideInterimSky();
  check('Hiding the gradient removes it from the scene and sends the event false', !si.interimSkyShown() && !mesh.parent && JSON.stringify(told()) === '[true,false]', told());
  si.hideInterimSky();
  check('Hiding the gradient again sends no second event', JSON.stringify(told()) === '[true,false]', told());
}

S.done();
