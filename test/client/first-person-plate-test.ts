// first person hides your own nameplate (owner, 10-01: "make it invisible in first-person mode"). Drives the REAL
// controller.js (against test/stubs/posture-tiles-stub.mjs, as posture-tiles-test does): the wheel zooms through into first
// person, updateMe → updateFollowCamera marks the body (firstPersonView), and the body's ownPlateHidden — what
// avatar.js update() reads for the plate, its mark, the typing pill and the bubble — follows it back out again.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/first-person-plate-test.ts
import { fileURLToPath } from "node:url";
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
plugin({
  name: 'fp-plate-stubs',
  setup(b) {
    // controller.js gets the posture-tiles world; avatar.js (and what it pulls in) the core stub the plate tests use
    stubResolve(b, /^(\.\.?\/)+core\.js$/, (a) => ({ path: here(a.importer.replace(/\\/g, '/').endsWith('/controller.js') ? '../stubs/posture-tiles-stub.mjs' : '../stubs/core-stub.mjs') }));
    for (const m of ['base', 'terrain', 'colliders', '(ui/)?chat', '(ui/)?ui', 'arrival-hold']) {
      stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), (a) => (/\/(controller|input)\.js$/.test(a.importer.replace(/\\/g, '/')) ? { path: here('../stubs/posture-tiles-stub.mjs') } : undefined));
    }
    stubResolve(b, /^(\.\.?\/)+assets\.js$/, () => ({ path: here('../stubs/assets-stub.mjs') }));
    stubResolve(b, /^(\.\.?\/)+(render\/)?load-work\.js$/, () => ({ path: here('../stubs/load-work-stub.mjs') }));
  },
});
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { suite } from "../gate/suite.ts";
GlobalRegistrator.register();
globalThis.fetch = (() => new Promise(() => {})) as any;   // avatar.js's gesture defs ask the server; there is none here

const stub: any = await import('../stubs/posture-tiles-stub.mjs');
const ctl: any = await import('../../client/lib/player/controller.js');
const { Avatar } = await import('../../client/lib/avatar/avatar.js');
const { THREE, canvas } = stub;

const S = suite("firstperson-plate");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

// a body with the real Avatar's ownPlateHidden, and just enough of the rest for updateMe
const me: any = Object.assign(Object.create(Avatar.prototype), {
  root: new THREE.Object3D(), vrm: { scene: { visible: true } }, wingEffort: 0, pitch: 0,
  setClip() {}, update() {}, headWorldPosition: (v: any) => v.set(0, 1.5, 0),
});
const wheel = (deltaY: number) => canvas.dispatchEvent(new WheelEvent('wheel', { deltaY, cancelable: true }));
const tick = () => ctl.updateMe(1 / 60, me);

tick();
check('third person (the starting camera): your own plate shows', me.ownPlateHidden === false && ctl.firstPerson === false,
  `hidden ${me.ownPlateHidden} fp ${ctl.firstPerson}`);
wheel(-5000); tick();
check('wheel all the way in → first person: your own plate is hidden', ctl.firstPerson === true && me.ownPlateHidden === true,
  `hidden ${me.ownPlateHidden} fp ${ctl.firstPerson}`);
check('...and so is the body (the old rule, unchanged)', me.vrm.scene.visible === false);
wheel(5000); tick();
check('wheel back out → third person: it shows again', ctl.firstPerson === false && me.ownPlateHidden === false,
  `hidden ${me.ownPlateHidden} fp ${ctl.firstPerson}`);
me.hideLabel = true; tick();
check('presenting in VR (xr.js hideLabel) still hides it in third person', me.ownPlateHidden === true);

// R 12-24: her own view swayed with the sitting animation. The head sways 3 cm all along here; the eye comes to rest near it and
// stays there, goes where the body goes, and moves again only when the pose changes.
{ let t = 0, y = 0.8; const { camera } = stub, m = ctl.myState;
  me.headWorldPosition = (v: any) => v.set(0.03 * Math.sin(t * 2), y, 0.03 * Math.cos(t * 3)).applyQuaternion(me.root.quaternion).add(me.root.position);
  const run = (s: number) => { const at: any[] = []; for (let i = 0; i < s * 60; i++) { t += 1 / 60; tick(); at.push(camera.position.clone().sub(m.pos)); } return at; };
  const spread = (at: any[]) => Math.max(...at.map((p) => p.distanceTo(at[0])));
  wheel(-5000); ctl.setPosture('sit'); run(1.5);
  const sit = run(3); m.pos.x += 3; run(1.2); const moved = run(1);
  y = 0.3; ctl.setPosture('lie'); run(1.5); const lie = run(3);
  const r = { sitting: spread(sit), eye: sit[0].y - y, carried: moved[0].distanceTo(sit[0]), lying: spread(lie), lieEye: lie[0].y };
  check('first person, sitting or lying: the view is still while the head sways, goes along with the body, and settles again when the pose changes',
    r.sitting < 1e-3 && r.lying < 1e-3 && r.carried < 2e-3 && Math.abs(sit[0].y - 0.86) < 0.01 && Math.abs(r.lieEye - 0.36) < 0.01, JSON.stringify(r)); }

S.done();
