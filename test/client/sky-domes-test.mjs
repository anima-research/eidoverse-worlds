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

console.log('the live domes held out of the scene (sky_baked.js)');
{
  const parent = new THREE.Group(); scene.add(parent);
  const other = new THREE.Group(); scene.add(other);
  const domes = [new THREE.Mesh(), new THREE.Mesh()];
  parent.add(domes[0]); other.add(domes[1]);
  const api = { _internals: { sky: { domes } } };
  const home = () => domes[0].parent === parent && domes[1].parent === other;

  const held = sb.holdLiveDomes(api);
  check('a hold takes every live dome out of the scene', held === true && domes.every((d) => !d.parent) && sb.liveDomesHeld(),
    { held, parents: domes.map((d) => d.parent?.uuid ?? null), flag: sb.liveDomesHeld() });
  check('holding twice is a no-op', sb.holdLiveDomes(api) === false && domes.every((d) => !d.parent));
  sb.releaseLiveDomes();
  check('release puts every dome back, each under its own parent', home() && !sb.liveDomesHeld(),
    { parents: domes.map((d) => d.parent === parent ? 'parent' : d.parent === other ? 'other' : d.parent?.type ?? null) });
  sb.releaseLiveDomes();
  check('…exactly once (a second release adds nothing)', parent.children.length === 1 && other.children.length === 1,
    { parent: parent.children.length, other: other.children.length });

  sb.holdLiveDomes(api); sb.detachBakedDome();
  check('a teardown while held restores them, so the disposal pass finds them', home() && !sb.liveDomesHeld());

  sb.holdLiveDomes(api);
  const taken = sb.takeHeldDomes();
  check('taking the held domes hands them back without re-adding them', taken.length === 2 && taken.every((d) => domes.includes(d))
    && domes.every((d) => !d.parent) && !sb.liveDomesHeld(), { taken: taken.length });
  parent.add(domes[0]); other.add(domes[1]);

  parent.remove(domes[0]); other.remove(domes[1]);
  check('nothing live to hold: the hold declines', sb.holdLiveDomes(api) === false && !sb.liveDomesHeld());
  parent.removeFromParent(); other.removeFromParent();
}

console.log('the stand-in gradient announces itself (sky_interim.js)');
{
  const told = () => events.filter(([ev]) => ev === 'sky-interim').map(([, v]) => v);
  events.length = 0;
  si.hideInterimSky();
  check('hiding a gradient never shown says nothing', told().length === 0, told());
  const zen = new THREE.Vector3(0.1, 0.2, 0.6), hor = new THREE.Vector3(0.7, 0.7, 0.8);
  si.showInterimSky({ zenith: { value: zen }, horizon: { value: hor } });
  const mesh = si.interimSkyObject();
  check('show puts the gradient in the scene and announces true', si.interimSkyShown() && mesh?.parent === scene
    && JSON.stringify(told()) === '[true]', told());
  si.showInterimSky({ zenith: { value: zen }, horizon: { value: hor } });
  check('…once (a second show while up says nothing more)', JSON.stringify(told()) === '[true]', told());
  si.hideInterimSky();
  check('hide takes it out and announces false', !si.interimSkyShown() && !mesh.parent && JSON.stringify(told()) === '[true,false]', told());
  si.hideInterimSky();
  check('…once (a second hide says nothing more)', JSON.stringify(told()) === '[true,false]', told());
}

S.done();
