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
  for (const m of ['core', 'base', 'assets', '(render/)?light-gizmo', 'world', 'colliders', 'terrain', 'net', '(player/)?controller', '(ui/)?ui', '(ui/)?windows', 'socket-edit', '(edit/)?inspect', '(xr/)?xr-ask', 'select-outline'])
    stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), () => ({ path: here('../stubs/build-gate-stub.mjs') }));
  // the building realizer (three.js materials and the GPU) behind structure-ui.js is not under test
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

// a click only puts a held thing down in edit mode, so someone who can't enter it is told so and holds nothing
const hHold = stub.hints.length;
await build.holdGhost('@light', 'light');
check('picking a thing to place without build rights holds nothing, and says why', !build.hasGhost() && stub.hints.slice(hHold).some((t: string) => /builder permissions/.test(t)), JSON.stringify({ held: build.hasGhost(), said: stub.hints.slice(hHold) }));

// KeyB routes through toggleBuildMode: for basic, opens read-only mode (NOT full builder mode)
build.toggleBuildMode();
check('KeyB/toggleBuildMode never enters builder mode for basic', build.isBuilding() === false);
check('...and enters read-only inspector mode instead (#161)', build.isReadOnly() === true);
build.toggleBuildMode();
check('...and KeyB again leaves read-only inspector mode', build.isReadOnly() === false && build.isBuilding() === false);

// Spectator cannot open either builder mode or read-only mode
asRole('spectator');
build.toggleBuildMode();
check('spectator cannot enter builder mode or read-only inspector', build.isBuilding() === false && build.isReadOnly() === false);

// Read-only picking (#161): visible objects pick through levelFor + server allowlist; hidden things,
// hidden collider proxies, and things occluded behind a solid visible wall are never picked.
{
  asRole('basic');
  build.setReadOnlyMode(true, { quiet: true });
  stub.entities.clear(); stub.comps.clear(); stub.objectRoots.clear();
  const wall = new stub.THREE.Group(); wall.userData.entityId = 'wall';
  const chair = new stub.THREE.Group(); chair.userData.entityId = 'chair';
  const hiddenGem = new stub.THREE.Group(); hiddenGem.userData.entityId = 'gem'; hiddenGem.visible = false;
  const proxyWall = new stub.THREE.Group(); proxyWall.userData.entityId = 'proxy';
  stub.entities.set('wall', wall); stub.entities.set('chair', chair);
  stub.entities.set('gem', hiddenGem); stub.entities.set('proxy', proxyWall);
  stub.replica.st = { entities: {
    wall: { born: 1, c: { label: 'Wall', mesh: { shape: 'box', size: [4, 3, 0.2] } } },
    chair: { born: 2, c: { label: 'Chair', mesh: { shape: 'box', size: [1, 1, 1] } } },
    gem: { born: 3, c: { label: 'Hidden Gem', hidden: true } },
    proxy: { born: 4, c: { label: 'Secret Wall', hidden: true, mesh: { shape: 'box', size: [2, 2, 0.2] } } },
  } };
  build.setSeePickFilter((id: string) => id === 'wall' || id === 'chair');
  // Hidden object hit (visible=false) is skipped; visible chair picks cleanly
  stub.setRayHits([{ object: hiddenGem, distance: 1 }, { object: chair, distance: 1 }]);
  check('read-only pick skips hidden objects and selects visible thing', build.pickVisibleThing(0, 0) === 'chair');
  // Hidden collider proxy (even if obj.visible were forced true) is rejected by levelFor
  stub.setRayHits([{ object: proxyWall, distance: 1 }]);
  check('read-only pick refuses hidden collider proxy via levelFor', build.pickVisibleThing(0, 0) === null);
  // Solid visible wall in front occludes a thing behind it (nearest visible hit wins)
  stub.setRayHits([{ object: wall, distance: 1 }, { object: chair, distance: 1 }]);
  check('read-only pick stops at nearest visible wall (no picking behind walls)', build.pickVisibleThing(0, 0) === 'wall');
  // Unlisted id rejected by server see allowlist
  build.setSeePickFilter((id: string) => id === 'wall');
  stub.setRayHits([{ object: chair, distance: 1 }]);
  check('read-only pick respects server see allowlist', build.pickVisibleThing(0, 0) === null);
  build.setSeePickFilter(null);
  build.setReadOnlyMode(false, { quiet: true });
}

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

// Demotion via your-rights while building closes builder mode straight to plain view (never silently enters read-only)
asRole('builder');
build.setBuildMode(true);
const h2 = stub.hints.length;
asRole('basic');
stub.bus.emit('your-rights', (stub.net as any).myRights);
check('demotion (your-rights losing build) closes active builder mode straight to plain view', build.isBuilding() === false && build.isReadOnly() === false);
check('...and tells the user why builder mode closed', stub.hints.slice(h2).some((t: string) => /Builder mode closed/.test(t)), JSON.stringify(stub.hints.slice(h2)));

// Promotion via your-rights while in read-only mode closes read-only cleanly (no split half-edit state)
asRole('basic');
build.setReadOnlyMode(true, { quiet: true });
check('workspaceMode() reports single source of truth ("see")', build.workspaceMode() === 'see');
asRole('builder');
stub.bus.emit('your-rights', (stub.net as any).myRights);
check('promotion while in read-only mode closes read-only cleanly', build.workspaceMode() === null && build.isReadOnly() === false && build.isBuilding() === false);

// Losing inspect while keeping build also closes active builder mode (PROTOCOL §7)
(stub.net as any).myRights = { role: 'custom', permissions: ['build', 'inspect'] };
build.setBuildMode(true);
(stub.net as any).myRights = { role: 'custom', permissions: ['build'] };
stub.bus.emit('your-rights', (stub.net as any).myRights);
check('demotion losing inspect (keeping build) also closes active builder mode', build.isBuilding() === false);

// E-182: Shift+marquee over a child part selects its object root (deduped), never the raw part
{
  asRole('builder');
  build.setBuildMode(true);
  stub.entities.clear(); stub.objectRoots.clear(); stub.setRayHits([]);
  const lamp = new stub.THREE.Group(); lamp.userData.entityId = 'lamp'; lamp.position.set(0, 0, 0);
  const shade = new stub.THREE.Group(); shade.userData.entityId = 'lamp-shade'; shade.position.set(0, 0, 0);
  stub.entities.set('lamp', lamp); stub.entities.set('lamp-shade', shade);
  stub.objectRoots.set('lamp-shade', 'lamp');
  const added: string[][] = [];
  stub.bus.on('edit-select-add', (ids: string[]) => added.push(ids));
  const cx = innerWidth / 2, cy = innerHeight / 2;
  stub.canvas.dispatch('mousedown', { button: 0, altKey: false, shiftKey: true, ctrlKey: false, metaKey: false, clientX: cx - 50, clientY: cy - 50, preventDefault() {} });
  window.dispatchEvent(new MouseEvent('mouseup', { clientX: cx + 50, clientY: cy + 50 }));
  check('E-182 marquee selection resolves object parts to their deduplicated object root',
    added.length === 1 && JSON.stringify(added[0]) === JSON.stringify(['lamp']), JSON.stringify(added));
}

// C-9: single drag onto a child mesh of a surface walks up to the root entityId so the dragged thing rests ON the surface
{
  asRole('builder');
  build.setBuildMode(true);
  stub.entities.clear(); stub.comps.clear(); stub.objectRoots.clear();
  const floor = new stub.THREE.Group(); floor.userData.entityId = 'floor';
  const tbl = new stub.THREE.Group(); tbl.userData.entityId = 'tbl';
  const topMesh = new stub.THREE.Mesh();   // child mesh: no userData.entityId of its own
  tbl.add(topMesh);
  const cup = new stub.THREE.Group(); cup.userData.entityId = 'cup'; cup.position.set(0, 0.2, 0); cup.parent = stub.scene;
  const cupMesh = new stub.THREE.Mesh(); cup.add(cupMesh);
  stub.entities.set('floor', floor); stub.entities.set('tbl', tbl); stub.entities.set('cup', cup);
  stub.comps.set('cup', { transform: { pos: [0, 0.2, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } });
  build.setTool('move');
  // mousedown picks cupMesh; aimPoint('cup') skips cupMesh and hits floor at y=0, so grab.y = 0.2 - 0 = 0.2
  stub.setRayHits([
    { object: cupMesh, point: new stub.THREE.Vector3(0, 0.2, 0), face: { normal: new stub.THREE.Vector3(0, 1, 0) } },
    { object: floor, point: new stub.THREE.Vector3(0, 0, 0), face: { normal: new stub.THREE.Vector3(0, 1, 0) } },
  ]);
  stub.canvas.dispatch('mousedown', { button: 0, altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, clientX: 100, clientY: 100, preventDefault() {} });
  // drag past threshold onto topMesh (child mesh of tbl, different from startOnto='floor') at y=0.8: snaps to 0.8 (not 1.0)
  stub.setRayHits([{ object: topMesh, point: new stub.THREE.Vector3(1, 0.8, 0), face: { normal: new stub.THREE.Vector3(0, 1, 0) } }]);
  window.dispatchEvent(new MouseEvent('mousemove', { clientX: 130, clientY: 100 }));
  build.updateBuild();
  const yOntoNew = cup.position.y;
  window.dispatchEvent(new MouseEvent('mouseup', { clientX: 130, clientY: 100 }));
  // drag across the SAME surface it started on (F3): moves horizontally while keeping grab.y offset (zero jump on drag start)
  cup.position.set(0, 0.75, 0);
  stub.comps.set('cup', { transform: { pos: [0, 0.75, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } });
  stub.setRayHits([
    { object: cupMesh, point: new stub.THREE.Vector3(0, 0.75, 0), face: { normal: new stub.THREE.Vector3(0, 1, 0) } },
    { object: topMesh, point: new stub.THREE.Vector3(0, 0.8, 0), face: { normal: new stub.THREE.Vector3(0, 1, 0) } },
  ]);
  stub.canvas.dispatch('mousedown', { button: 0, altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, clientX: 100, clientY: 100, preventDefault() {} });
  stub.setRayHits([{ object: topMesh, point: new stub.THREE.Vector3(0.5, 0.8, 0), face: { normal: new stub.THREE.Vector3(0, 1, 0) } }]);
  window.dispatchEvent(new MouseEvent('mousemove', { clientX: 130, clientY: 100 }));
  build.updateBuild();
  const xSameSurf = cup.position.x, ySameSurf = cup.position.y;
  build.setBuildMode(false);
  check('C-9 single drag onto a child mesh rests ON a new surface without jumping on the same surface (F3)',
    Math.abs(yOntoNew - 0.8) < 1e-6 && Math.abs(xSameSurf - 0.5) < 1e-6 && Math.abs(ySameSurf - 0.75) < 1e-6,
    `yOntoNew=${yOntoNew} (want 0.8), sameSurf=(${xSameSurf},${ySameSurf}) (want 0.5,0.75)`);
}

// #547 R3: basic builder mode drops "read-only view" and never silently no-ops on disallowed actions
{
  const Edits = await import('../../client/lib/edit/writes.js');
  const Sel = await import('../../client/lib/edit/selection.js');
  asRole('basic');
  const hEnter = stub.hints.length;
  build.setReadOnlyMode(true);
  const enterMsg = stub.hints.slice(hEnter).join(' ');
  check('#562 entering inspector says inspector (never "builder mode" or "read-only view")',
    /inspector/.test(enterMsg) && !/builder mode|read-only/i.test(enterMsg), enterMsg);
  // writes.showRefusal uses NO_BUILD_RIGHTS for non-builder build-rights refusals, keeps plain() for non-build rights (/use, /ban) and builders
  const basicRef = Edits.showRefusal('delete chair', { ok: false, refused: { code: 'rights', needs: 'build', reason: 'needs build' } });
  const basicUseRef = Edits.showRefusal('use door', { ok: false, refused: { code: 'rights', reason: 'only owners may use door' } });
  asRole('builder');
  const builderRef = Edits.showRefusal('move chair', { ok: false, refused: { code: 'rights', needs: 'editOthers', reason: 'needs editOthers' } });
  asRole('basic');
  check('#547 R3 showRefusal maps non-builder build-rights refusal to NO_BUILD_RIGHTS while keeping non-build and builder plain()',
    basicRef === Edits.NO_BUILD_RIGHTS && /only owners/.test(basicUseRef) && /editOthers/.test(builderRef), JSON.stringify({ basicRef, basicUseRef, builderRef }));
  // Disallowed shortcuts in inspector mode (Ctrl+Z, KeyG, Delete/X) toast instead of silent no-op (zero doomed writes)
  stub.entities.clear(); stub.comps.clear(); stub.objectRoots.clear();
  const chair = new stub.THREE.Group(); chair.userData.entityId = 'chair';
  stub.entities.set('chair', chair);
  stub.replica.st = { entities: { chair: { born: 1, c: { label: 'Chair', mesh: { shape: 'box', size: [1, 1, 1] } } } } };
  Sel.set(['chair']);
  const hZ = stub.hints.length;
  stub.bus.emit('key', { code: 'KeyZ', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, preventDefault() {} });
  const hG = stub.hints.length;
  stub.bus.emit('key', { code: 'KeyG', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, preventDefault() {} });
  stub.requestsSent.length = 0;
  const hDel = stub.hints.length;
  stub.bus.emit('key', { code: 'Delete', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, preventDefault() {} });
  stub.bus.emit('key', { code: 'KeyX', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, preventDefault() {} });
  for (let i = 0; i < 6; i++) await Promise.resolve();
  const saw = (from: number, to: number) => stub.hints.slice(from, to).some((t: string) => t === Edits.NO_BUILD_RIGHTS);
  check('#547 R3/R4 Ctrl+Z, G, and Delete/X in see mode surface NO_BUILD_RIGHTS locally without sending doomed write requests',
    saw(hZ, hG) && saw(hG, hDel) && saw(hDel, stub.hints.length) && stub.requestsSent.length === 0,
    JSON.stringify({ z: stub.hints.slice(hZ, hG), g: stub.hints.slice(hG, hDel), del: stub.hints.slice(hDel), reqs: stub.requestsSent }));
  // Effective permission (not rank name): a moderator lacking `build` also sends zero write requests on Delete/X
  (stub.net as any).myRights = { role: 'moderator', permissions: ['inspect', 'kick'] };
  stub.requestsSent.length = 0;
  const hModDel = stub.hints.length;
  stub.bus.emit('key', { code: 'Delete', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, preventDefault() {} });
  for (let i = 0; i < 6; i++) await Promise.resolve();
  check('#562 effective-permission gate: moderator lacking build sends zero delete requests in see mode and sees NO_BUILD_RIGHTS',
    stub.requestsSent.length === 0 && saw(hModDel, stub.hints.length),
    JSON.stringify({ reqs: stub.requestsSent, hints: stub.hints.slice(hModDel) }));
  build.setReadOnlyMode(false, { quiet: true });
}

// #161 Option A: touch/narrow viewports allow read-only 'see' inspection (keeping 'edit' desktop/tablet-gated),
// touch tap picks visible objects while touch drag does not, and looking-mode inspectThing() opens 'see' read-only
// with zero writes even for builders/owners.
{
  const Sel = await import('../../client/lib/edit/selection.js');
  const prevMatchMedia = globalThis.matchMedia;
  const prevScreen = globalThis.screen;
  Object.defineProperty(globalThis, 'matchMedia', { configurable: true, writable: true, value: (q: string) => ({ matches: /pointer:\s*coarse/.test(q) }) });
  Object.defineProperty(globalThis, 'screen', { configurable: true, writable: true, value: { width: 390, height: 844 } });
  try {
    asRole('owner');
    check('#161 phone viewport keeps editSurface() and mayEdit() false even for owner', build.editSurface() === false && build.mayEdit() === false);
    check('#161 phone viewport allows read-only maySee() for owner and basic (still refuses spectator)',
      build.maySee() === true && (asRole('basic'), build.maySee() === true) && (asRole('spectator'), build.maySee() === false));
    asRole('owner');
    build.toggleBuildMode();
    check('#161 toggleBuildMode on phone opens read-only "see" mode (never "edit")', build.workspaceMode() === 'see' && build.isBuilding() === false);

    stub.entities.clear(); stub.comps.clear(); stub.objectRoots.clear();
    const lamp = new stub.THREE.Group(); lamp.userData.entityId = 'lamp';
    stub.entities.set('lamp', lamp);
    stub.replica.st = { entities: { lamp: { born: 1, c: { label: 'Lamp', mesh: { shape: 'box', size: [1, 1, 1] } } } } };
    stub.setRayHits([{ object: lamp, distance: 1 }]);
    Sel.clear();
    // Touch drag (> 10px) must NOT select
    stub.canvas.dispatch('touchstart', { touches: [{ identifier: 1, clientX: 100, clientY: 100 }] });
    window.dispatchEvent(Object.assign(new Event('touchmove'), { touches: [{ identifier: 1, clientX: 125, clientY: 100 }] }));
    window.dispatchEvent(Object.assign(new Event('touchend'), { changedTouches: [{ identifier: 1, clientX: 125, clientY: 100 }] }));
    const afterDrag = Sel.selection();
    // Clean touch tap (<= 10px) selects the visible object
    stub.canvas.dispatch('touchstart', { touches: [{ identifier: 2, clientX: 100, clientY: 100 }] });
    window.dispatchEvent(Object.assign(new Event('touchend'), { changedTouches: [{ identifier: 2, clientX: 103, clientY: 102 }] }));
    const afterTap = Sel.selection();
    check('#161 touch tap picks visible object in read-only mode while touch drag ignores it',
      afterDrag.ids.length === 0 && afterTap.ids.length === 1 && afterTap.ids[0] === 'lamp',
      JSON.stringify({ afterDrag, afterTap }));
    build.setReadOnlyMode(false, { quiet: true });
  } finally {
    Object.defineProperty(globalThis, 'matchMedia', { configurable: true, writable: true, value: prevMatchMedia });
    Object.defineProperty(globalThis, 'screen', { configurable: true, writable: true, value: prevScreen });
  }

  // Looking-mode inspectThing(): opens 'see' focused on resolved object-root for basic and builder, refuses hidden/spectator, zero writes on Delete
  stub.entities.clear(); stub.comps.clear(); stub.objectRoots.clear();
  const vase = new stub.THREE.Group(); vase.userData.entityId = 'vase';
  const hidden = new stub.THREE.Group(); hidden.userData.entityId = 'secret'; hidden.visible = false;
  stub.entities.set('vase', vase); stub.entities.set('secret', hidden);
  stub.objectRoots.set('vase-part', 'vase');
  stub.replica.st = { entities: {
    vase: { born: 1, c: { label: 'Vase', mesh: { shape: 'box', size: [1, 1, 1] } } },
    secret: { born: 2, c: { label: 'Secret', hidden: true } },
  } };
  asRole('basic');
  const okBasic = build.inspectThing('vase-part');
  const basicSel = Sel.selection();
  const okHidden = build.inspectThing('secret');
  build.setReadOnlyMode(false, { quiet: true });
  asRole('spectator');
  const okSpec = build.inspectThing('vase');
  asRole('builder');
  let removed = 0;
  build.setRemoveHook(() => { removed++; return true; });
  const okBuilder = build.inspectThing('vase');
  const builderMode = build.workspaceMode();
  stub.bus.emit('key', { code: 'Delete', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, preventDefault() {} });
  build.setRemoveHook(null);
  build.setReadOnlyMode(false, { quiet: true });
  check('#161 inspectThing opens read-only "see" focused on object-root, refuses hidden/spectator, and never deletes for builders in "see" mode',
    okBasic === true && basicSel.ids[0] === 'vase' && okHidden === false && okSpec === false
      && okBuilder === true && builderMode === 'see' && removed === 0,
    JSON.stringify({ okBasic, basicSel, okHidden, okSpec, okBuilder, builderMode, removed }));
}

// the box a selected thing with no outline wears (drawOutlines): not one hidden in my view, and at its place while its model loads
{
  const { toggleMineHidden } = await import('../../client/lib/edit/my-view.js');
  const Sel = await import('../../client/lib/edit/selection.js');
  stub.entities.clear();
  for (const [id, x] of [['seen', 1], ['eyed', 2], ['coming', 3]] as const) { const o = new stub.THREE.Group(); o.userData.entityId = id; o.userData.loading = id === 'coming'; o.position.set(x, 0, 0); stub.entities.set(id, o); }
  asRole('builder'); build.setBuildMode(true); toggleMineHidden('eyed'); Sel.set(['seen', 'eyed', 'coming']);
  const marks = build.selectionMarks(), at = (marks.find((m: any) => m.id === 'coming')?.box as any)?.at;
  check('a selected thing hidden in my view wears no box, and one still loading wears a small one where it stands, not at the origin', marks.map((m: any) => m.id).join() === 'seen,coming' && JSON.stringify(at) === '[3,0,0]', JSON.stringify([marks.map((m: any) => m.id), at]));
  toggleMineHidden('eyed'); build.setBuildMode(false);
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
