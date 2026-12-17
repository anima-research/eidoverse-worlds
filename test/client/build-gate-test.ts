// Build mode's rights gate (rung 3), against the real client/lib/edit/build.js: who may enter (mayEdit), that every
// entry point is gated at the setBuildMode chokepoint, and that leaving never is.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/build-gate-test.ts
import * as R from '../../shared/protocol/roles.js';
import { fileURLToPath } from "node:url";
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
plugin({ name: 'build-gate-stubs', setup(b) {
  for (const m of ['core', 'base', 'assets', '(render/)?lightgizmo', 'world', 'colliders', 'terrain', 'net', '(player/)?controller', '(ui/)?ui', '(ui/)?windows', 'socketedit', '(edit/)?inspect', '(xr/)?xrask'])
    stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), () => ({ path: here('../stubs/build-gate-stub.mjs') }));
  // the building realizer (three.js materials and the GPU) behind structure_ui.js is not under test
  stubResolve(b, /^\.\.?\/realize\/structure\.js$/, () => ({ path: here('../stubs/build-gate-stub.mjs') }));
} });

import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register();

const stub = await import('../stubs/build-gate-stub.mjs');
const build = await import('../../client/lib/edit/build.js');

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail?: string) => {
  if (ok) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  else { fail++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`); }
};
// a server says permissions with the role (recut B1 dropped the role-only fallback): fake what it really sends
const asRole = (role: any) => { (stub.net as any).myRights = role === undefined ? undefined : { role, permissions: Object.entries(R.roleDef({}, role)?.can ?? {}).filter(([, v]) => v).map(([k]) => k) }; };

console.log('BUILD GATE — who may enter build mode');

// PERMISSIVE WHEN UNKNOWN. net.myRights has no declaration in net.js's object
// literal; it lands at the snapshot or a live grant, so it is undefined for the
// whole pre-snapshot window. Denying there would make a build click vanish on a
// slow join. generate.js (`net.myRights?.gen !== false`) is the same idiom.
asRole(undefined);
check('rights not yet known: permitted (pre-snapshot, matches generate.js)', build.mayEdit() === true);
asRole('builder');
check('builder: permitted', build.mayEdit() === true);
asRole('owner');
check('owner: permitted', build.mayEdit() === true);
asRole('basic');
check('basic: refused', build.mayEdit() === false);
asRole('spectator');
check('spectator: refused', build.mayEdit() === false);
asRole('moderator');
check('moderator (its permissions carry build): permitted', build.mayEdit() === true, JSON.stringify((stub.net as any).myRights));
// the permission decides, never the role name (build.js mayEdit); build needs inspect too (PROTOCOL §7)
(stub.net as any).myRights = { role: 'custom', permissions: ['build', 'inspect'] };
check('an unknown role with build and inspect: permitted', build.mayEdit() === true);
(stub.net as any).myRights = { role: 'custom', permissions: ['build'] };
check('build without inspect: refused', build.mayEdit() === false);
(stub.net as any).myRights = { role: 'moderator', permissions: ['kick'] };
check('a moderator whose permissions lack build: refused', build.mayEdit() === false);

console.log('\nBUILD GATE — the gate is applied at the chokepoint, not the keybind');

// Every entry point funnels through setBuildMode: toggleBuildMode, the dock
// action, KeyB, and the two quiet callers (holdGhost, armSocketPlacement).
asRole('basic');
build.setBuildMode(false);                       // settle
const h0 = stub.hints.length;
build.setBuildMode(true);
check('a basic-role participant cannot ENTER build mode', build.isBuilding() === false, `isBuilding=${build.isBuilding()}`);
check('...and is told why, out loud', stub.hints.slice(h0).some((t: string) => /build rights/.test(t)), JSON.stringify(stub.hints.slice(h0)));

// the quiet callers are gated too — "I picked a thing to place" is build intent
const h1 = stub.hints.length;
build.setBuildMode(true, { quiet: true });
check('a quiet caller (holdGhost/armSocketPlacement) is gated too', build.isBuilding() === false);
check('...but quietly, as asked', stub.hints.length === h1, JSON.stringify(stub.hints.slice(h1)));

// KeyB routes through toggleBuildMode -> setBuildMode
build.toggleBuildMode();
check('KeyB/toggleBuildMode is gated by the same chokepoint', build.isBuilding() === false);

console.log('\nBUILD GATE — leaving is never gated');

// A client demoted MID-SESSION must not be trapped in build mode.
asRole('builder');
build.setBuildMode(true);
check('a builder enters', build.isBuilding() === true);
asRole('basic');                              // demoted while editing
build.setBuildMode(false);
check('demoted mid-session: LEAVING still works (never trapped)', build.isBuilding() === false);
build.setBuildMode(true);
check('...and cannot re-enter afterwards', build.isBuilding() === false);

// Demotion via your-rights while building closes builder mode and says why
asRole('builder');
build.setBuildMode(true);
const h2 = stub.hints.length;
asRole('basic');
stub.bus.emit('your-rights', (stub.net as any).myRights);
check('demotion (your-rights losing build) closes active builder mode', build.isBuilding() === false);
check('...and tells the user why builder mode closed', stub.hints.slice(h2).some((t: string) => /Builder mode closed/.test(t)), JSON.stringify(stub.hints.slice(h2)));

// Losing inspect while keeping build also closes active builder mode (PROTOCOL §7)
(stub.net as any).myRights = { role: 'custom', permissions: ['build', 'inspect'] };
build.setBuildMode(true);
(stub.net as any).myRights = { role: 'custom', permissions: ['build'] };
stub.bus.emit('your-rights', (stub.net as any).myRights);
check('demotion losing inspect (keeping build) also closes active builder mode', build.isBuilding() === false);

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
