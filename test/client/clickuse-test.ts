// clickuse-test.ts — the mouse on things while holding one (R 10-17 20:26, live in the gym): right-clicking the crate she held
// still offered "pick up" beside "put down", and right-clicking the desk while holding a crate offered nothing to put it on.
// Headless, through the real client/lib/player/clickuse.js: every module it reaches that owns a renderer, the DOM or the network is
// a stand-in served from this file (a bun plugin's virtual namespace); three and shared/ are real, so thingAt and aimPoint
// raycast real meshes.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/clickuse-test.ts
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
import { suite } from "../gate/suite.ts";
const THREE_PATH = fileURLToPath(new URL('../../client/node_modules/three/build/three.module.js', import.meta.url));
const OBJECTS_PATH = fileURLToPath(new URL('../../shared/protocol/objects.js', import.meta.url));
const STUBS: Record<string, string> = {
  core: `import * as THREE from ${JSON.stringify(THREE_PATH)}; export { THREE };
    export const camera = new THREE.PerspectiveCamera(60, 1, 0.05, 100); camera.position.set(0, 1.6, 0); camera.lookAt(0, 0.4, -3); camera.updateMatrixWorld(true);
    const L = {}; export const canvas = { style: {}, addEventListener: (k, f) => { (L[k] ??= []).push(f); }, getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }), _fire: (k, e) => { for (const f of L[k] ?? []) f(e); } };
    globalThis.__cu.core = { THREE, camera, canvas };`,
  'edit/myview': `export const outOfMyView = () => false;`,
  world: `import { rootOf } from ${JSON.stringify(OBJECTS_PATH)};
    export const entities = new Map(); export const bags = {}; export const bagOf = (id) => bags[id]; export const socketsOn = () => [];
    export const objectOfId = (id) => rootOf((k) => bags[k], String(id)); globalThis.__cu.world = { entities, bags };`,
  'edit/fieldpanels': `export const menus = []; export function contextMenu(x, y, items, pick) { menus.push({ items, pick }); } export function closeContextMenu() {} globalThis.__cu.panels = { menus };`,
  'ui/ui': `export const flashHint = () => {};`,
  'xr/xrask': `export const xrActive = () => false;`,
  'ui/plainwords': `export const nameOf = (id) => id; export const plain = (w) => w;`,
  thingphysics: `export const held = []; export const calls = [];
    export const physicsApi = { mine: () => held.slice(), grabbable: (id) => (id === 'crate' || id === 'ball' ? { enabled: true } : null), inReach: () => true, whereFromMe: () => null,
      grab: (id) => calls.push(['grab', id]), put: (id, at) => calls.push(['put', id, at]), throw: () => calls.push(['throw']), punt: () => {}, canPunt: () => true, canPutAt: () => true };
    globalThis.__cu.tp = { held, calls };`,
  // the real ui/useprompt.js (the E prompt) is imported below, beside the stand-in clickuse.js gets: these are its other imports
  'up/world': `import { rootOf } from ${JSON.stringify(OBJECTS_PATH)}; export const entities = globalThis.__cu.world.entities; export const bagOf = (id) => globalThis.__cu.world.bags[id]; export const bags = () => Object.entries(globalThis.__cu.world.bags);
    export const objectOfId = (id) => rootOf((k) => globalThis.__cu.world.bags[k], String(id));`,
  'up/base': `export const bus = { on: () => {}, emit: () => {} };`,
  'up/actions': `export const register = () => {};`,
  'up/net': `export const sendRequest = () => {};`,
  'up/tp': `export const requestWithBody = async () => ({ ok: true });`,
  'up/input': `export const usePrompt = () => 'E';`,
  'up/markup': `export const html = (s, ...v) => s.reduce((a, x, i) => a + x + (i < v.length ? v[i] : ''), '');`,
  'ui/useprompt': `export const actionsOf = (id) => { const b = globalThis.__cu.world.bags[id]; return b?.openable ? [{ action: 'open', verb: 'open' }] : (b?.offers ?? []).map((action) => ({ action, verb: action })); }; export const useThing = (id, action) => globalThis.__cu.tp.calls.push(['use', id, action]);`,
  localbody: `export const trySitOn = () => {};`,
  controller: `export const walkTo = async () => 'arrived'; export const clampToBounds = (x, z) => [x, z];`,
};
plugin({
  name: 'clickuse-stubs',
  setup(b) {
    stubResolve(b, new RegExp(`^\\.\\.?/(${Object.keys(STUBS).join('|')})\\.js$`), (a) => (a.importer.endsWith('clickuse.js') ? { path: a.path.replace(/^\.\.?\//, '').slice(0, -3), namespace: 'cu-stub' } : undefined));
    const UP: Record<string, string> = { '../core.js': 'core', '../world.js': 'up/world', '../edit/myview.js': 'edit/myview', '../base.js': 'up/base', './actions.js': 'up/actions', '../xr/xrask.js': 'xr/xrask',
      '../net.js': 'up/net', '../thingphysics.js': 'up/tp', './ui.js': 'ui/ui', './markup.js': 'up/markup', './plainwords.js': 'ui/plainwords', '../player/input.js': 'up/input' };
    stubResolve(b, /^\.\.?\/[\w/]+\.js$/, (a) => (/ui\/useprompt\.js$/.test(a.importer.replace(/\\/g, '/')) && UP[a.path] ? { path: UP[a.path], namespace: 'cu-stub' } : undefined));
    b.onLoad({ filter: /.*/, namespace: 'cu-stub' }, (a) => ({ contents: STUBS[a.path], loader: 'js' }));
  },
});
(globalThis as any).__cu = {};
(globalThis as any).document ??= { pointerLockElement: null };
const winL: Record<string, Function[]> = {}; (globalThis as any).addEventListener = (k: string, f: Function) => { (winL[k] ??= []).push(f); };

const S = suite("clickuse");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

const cu: any = await import('../../client/lib/player/clickuse.js');
const { core, world, panels, tp } = (globalThis as any).__cu;
const { THREE } = core;
cu.initClickUse({ editing: () => false, busy: () => false, myPos: () => new THREE.Vector3(0, 0, 0) });
const scene = new THREE.Scene();
const thing = (id: string, size: number[], at: number[], bag: any) => { const m = new THREE.Mesh(new THREE.BoxGeometry(...size)); m.position.set(...at); m.userData.entityId = id; scene.add(m); m.updateMatrixWorld(true); world.entities.set(id, m); world.bags[id] = bag; return m; };
// a desk 3 m ahead (nothing to pick up or use: a surface), and the crate (held below) on the floor 3 m to the right, out of the click's line
thing('desk', [1.6, 0.8, 0.8], [0, 0.4, -3], { label: 'desk' });
thing('crate', [0.5, 0.5, 0.5], [3, 0.25, 0], { label: 'crate', physics: { kind: 'dynamic' } });
const keys = (offers: any[]) => offers.map((o) => o.k);
const click = (b: number, x = 50, y = 50) => { core.canvas._fire('mousedown', { button: b, clientX: x, clientY: y }); for (const f of winL.mouseup ?? []) f({ button: b, clientX: x, clientY: y }); };

// ---- holding the crate, its own menu: put down and throw, never "pick up"
tp.held.splice(0, Infinity, 'crate');
const own = keys(cu.offersOf('crate'));
check('holding the crate, its menu offers put down and throw', own.includes('put') && own.includes('throw'), JSON.stringify(own));
check('holding the crate, its menu does not offer to pick it up', !own.includes('grab'), JSON.stringify(own));

// ---- holding the crate, a right-click on the desk: put the crate on the desk, where the click landed
panels.menus.length = 0; click(2);
const menu = panels.menus.at(-1)?.items?.map((i: any) => i.k) ?? null;
check('holding the crate, right-clicking the desk offers to put it on the desk', !!menu && menu.includes('puton'), JSON.stringify(menu));
// ---- …and a left-click on the desk sets it down on the desk's top
tp.calls.length = 0; click(0); await new Promise((r) => setImmediate(r));
const put = tp.calls.find((c: any[]) => c[0] === 'put');
check('holding the crate, left-clicking the desk puts it down there, on its top', !!put && put[1] === 'crate' && Math.abs(put[2][0]) < 0.8 && Math.abs(put[2][1] + 3) < 0.4, JSON.stringify(tp.calls));

// ---- holding the crate, a left-click on another thing to pick up still picks it up (its own first use); the menu offers put-on (pick up is the left click's first use, never a menu item while a thing is held)
thing('ball', [0.3, 0.3, 0.3], [0, 0.8, -2], { label: 'ball' });   // in the line of the click, in front of the desk
tp.calls.length = 0; click(0); await new Promise((r) => setImmediate(r));
check('holding the crate, left-clicking a ball picks the ball up (its own first use)', JSON.stringify(tp.calls) === '[["grab","ball"]]', JSON.stringify(tp.calls));
panels.menus.length = 0; click(2); const bm = panels.menus.at(-1)?.items?.map((i: any) => i.k) ?? null;
check('holding the crate, right-clicking the ball offers to put the crate on it', !!bm && bm[0] === 'puton', JSON.stringify(bm));
scene.remove(world.entities.get('ball')); world.entities.delete('ball'); delete world.bags.ball;

// ---- holding nothing, the desk offers nothing (a click on it is not a thing's use) and the crate offers pick up
tp.held.splice(0, Infinity); panels.menus.length = 0; click(2);
check('holding nothing, a right-click on the desk opens no menu', panels.menus.length === 0, JSON.stringify(panels.menus));
check('holding nothing, the crate offers pick up', keys(cu.offersOf('crate')).includes('grab'));

// ---- #161 looking-mode right-click Inspect: plain visible things offer read-only inspect, interactive things list it after actions, left-click stays quiet, spectator omits it
{
  const inspected: string[] = [];
  let allowInspect = true;
  cu.initClickUse({
    editing: () => false, busy: () => false, myPos: () => new THREE.Vector3(0, 0, 0),
    canInspect: () => allowInspect,
    pickInspect: () => 'desk',
    inspect: (id: string) => inspected.push(id),
  });
  panels.menus.length = 0; tp.calls.length = 0;
  click(0);
  check('#161 left-click on plain desk still does nothing (no accidental inspect)', inspected.length === 0 && tp.calls.length === 0);
  click(2);
  const deskMenuEntry = panels.menus.at(-1);
  const deskMenu = deskMenuEntry?.items?.map((i: any) => i.k) ?? null;
  deskMenuEntry?.pick?.('inspect');
  check('#161 right-click on plain decorative desk offers read-only inspect and invokes hooks.inspect',
    JSON.stringify(deskMenu) === '["inspect"]' && JSON.stringify(inspected) === '["desk"]' && tp.calls.length === 0,
    JSON.stringify({ deskMenu, inspected, calls: tp.calls }));
  // Interactive crate right-click offers grab first and inspect second
  world.entities.get('crate').position.set(0, 0.8, -2); world.entities.get('crate').updateMatrixWorld(true);
  panels.menus.length = 0; click(2);
  const crateMenu = panels.menus.at(-1)?.items?.map((i: any) => i.k) ?? null;
  check('#161 right-click on interactive crate offers grab first and inspect after',
    !!crateMenu && crateMenu[0] === 'grab' && crateMenu.includes('inspect'), JSON.stringify(crateMenu));
  // Spectator (canInspect: false) sees no inspect entry on desk or crate
  allowInspect = false;
  world.entities.get('crate').position.set(3, 0.25, 0); world.entities.get('crate').updateMatrixWorld(true);
  panels.menus.length = 0; click(2);
  check('#161 spectator right-click on plain desk opens no inspect menu', panels.menus.length === 0, JSON.stringify(panels.menus));
  cu.initClickUse({ editing: () => false, busy: () => false, myPos: () => new THREE.Vector3(0, 0, 0) });
}

// ---- a door built as an object root at its hinge with its leaf as a part (no root of its own): the click lands on the leaf's
// mesh and goes to the door, which offers open; a leaf with its own root stays an object of its own
for (const id of ['desk', 'crate']) { scene.remove(world.entities.get(id)); world.entities.delete(id); delete world.bags[id]; }
const door = new THREE.Group(); door.position.set(-0.5, 0, -3); door.userData.entityId = 'door'; scene.add(door);
world.entities.set('door', door); world.bags.door = { label: 'door', openable: {}, 'object-root': {} };
const leaf = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 0.1)); leaf.position.set(0.5, 1, 0); leaf.userData.entityId = 'door-leaf'; door.add(leaf);
world.entities.set('door-leaf', leaf); world.bags['door-leaf'] = { parent: { to: 'door' } };
scene.updateMatrixWorld(true);
check('a click on a part goes to its object: the leaf\'s mesh gives the door', cu.thingAt(50, 50) === 'door', cu.thingAt(50, 50));
check('…and its menu is the door\'s: open', keys(cu.offersOf(cu.thingAt(50, 50) ?? 'none')).includes('use:open'), JSON.stringify(keys(cu.offersOf(cu.thingAt(50, 50) ?? 'none'))));
world.bags['door-leaf'] = { parent: { to: 'door' }, 'object-root': {} };
check('control: the same leaf with a root of its own is an object of its own', cu.thingAt(50, 50) === 'door-leaf', cu.thingAt(50, 50));
world.bags['door-leaf'] = { parent: { to: 'door' } };

// ---- the E prompt (the real ui/useprompt.js) measures reach to the object's shape, its parts included: a swing whose
// root is the beam 3 m up, with its seat a part hanging 2.5 m below, is in reach of someone standing beside the seat
const UPm: any = await import('../../client/lib/ui/useprompt.js');
// ---- a thing whose host says what a click on this spot of it asks for (player/spots.js; a book: its right page turns on)
{ const { onSpot } = await import('../../client/lib/player/spots.js');
  for (const id of ['door', 'door-leaf']) world.entities.get(id)?.parent?.remove(world.entities.get(id));
  const ball = new THREE.Group(); ball.position.set(0, 0.4, -3); ball.userData.entityId = 'ball'; scene.add(ball); world.entities.set('ball', ball); world.bags.ball = { label: 'tome', offers: ['next', 'close', 'prev'], book: {}, 'object-root': {} };
  for (const side of ['left', 'right']) { const m = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.1)); m.position.x = side === 'left' ? -0.3 : 0.3; m.userData.side = side; ball.add(m); } scene.updateMatrixWorld(true);
  onSpot('book', (_id: string, hit: any) => ({ left: 'prev', right: 'next' } as any)[hit.object.userData.side] ?? null);
  const at = async (x: number, button = 0) => { const n = tp.calls.length; click(button, x); for (let i = 0; i < 8; i++) await Promise.resolve(); return tp.calls.slice(n).map((c: any) => c.join(' ')).join(); };
  const right = await at(55), left = await at(45); await at(55, 2);
  check('a click asks for what its spot does, ahead of picking the thing up; the menu puts that first and keeps the rest', right === 'use ball next' && left === 'use ball prev' && panels.menus.at(-1)?.items?.map((o: any) => o.k).join() === 'use:next,grab,use:close,use:prev', JSON.stringify({ right, left, menu: panels.menus.at(-1)?.items?.map((o: any) => o.k) }));
  ball.removeFromParent(); world.entities.delete('ball'); delete world.bags.ball; }
UPm.initUsePrompt({ myPos: () => new THREE.Vector3(0, 0, 0), camera: core.camera, editing: () => false, busy: () => false });
for (const id of ['door', 'door-leaf']) { world.entities.get(id)?.parent?.remove(world.entities.get(id)); world.entities.delete(id); delete world.bags[id]; }
const swing = new THREE.Group(); swing.position.set(0, 3, -1.5); swing.userData.entityId = 'swing'; scene.add(swing);
world.entities.set('swing', swing); world.bags.swing = { reactions: { push: { kind: 'script', script: 'push' } }, 'object-root': {} };
const seat = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.1, 0.4)); seat.position.set(0, -2.5, 0); seat.userData.entityId = 'swing-seat'; swing.add(seat);
world.entities.set('swing-seat', seat); world.bags['swing-seat'] = { parent: { to: 'swing' } };
scene.updateMatrixWorld(true);
check('the E prompt offers the high swing whose seat hangs within reach', UPm.usable()?.id === 'swing', JSON.stringify(UPm.usable()));
world.bags['swing-seat'] = { parent: { to: 'swing' }, 'object-root': {} };
check('control: the same seat as an object of its own doesn\'t bring the swing into reach', UPm.usable() === null, JSON.stringify(UPm.usable()));
world.bags['swing-seat'] = { parent: { to: 'swing' } };
swing.remove(seat); scene.updateMatrixWorld(true);
check('control: the same swing with no seat below is out of reach', UPm.usable() === null, JSON.stringify(UPm.usable()));
{ const src = 'store/pdfs/0123456789abcdef.pdf', offers = (book: any, more: any = {}) => { world.bags.tome = { label: 'tome', book: { src, pages: 9, ...book }, ...more }; return UPm.actionsOf('tome').map((a: any) => a.action).join(); };
  const shut = offers({}), first = offers({ open: true, page: 1 }), mid = offers({ open: true, page: 4 }), last = offers({ open: true, page: 8 }), own = offers({ open: true, page: 4 }, { reactions: { next: { kind: 'script', script: 'x' } } }), none = offers({ pages: 0 });
  check('E reads a book through and shuts it: open, then on, at its last page close; what it can\'t do now isn\'t offered, and a reaction of the same name stands once',
    shut === 'open' && first === 'next,close,last' && mid === 'next,close,prev,first,last' && last === 'close,prev,first' && own.split(',').filter((a) => a === 'next').length === 1 && none === '', JSON.stringify({ shut, first, mid, last, own, none })); delete world.bags.tome; }

// ---- Item 7 (#555): right-clicking a 3D remote person opens the person menu unless a closer usable prop is in front
{
  const opened: [string, number, number][] = [];
  let personHit: { id: string; distance: number } | null = { id: 'sunny', distance: 2.0 };
  cu.initClickUse({
    editing: () => false,
    busy: () => false,
    myPos: () => new THREE.Vector3(0, 0, 0),
    personAt: () => personHit,
    openPersonMenu: (who: string, x: number, y: number) => opened.push([who, x, y]),
  });
  panels.menus.length = 0;
  click(2);
  const openedSolo = opened.length === 1 && opened[0][0] === 'sunny' && panels.menus.length === 0;
  // A closer usable prop (on the center ray at z=-2, distance ~2.1) wins over a person behind it (distance 4.0)
  thing('ball', [0.4, 0.4, 0.4], [0, 0.8, -2], { label: 'ball' });
  personHit = { id: 'sunny', distance: 4.0 };
  opened.length = 0; panels.menus.length = 0;
  click(2);
  const propWon = opened.length === 0 && panels.menus.length === 1;
  scene.remove(world.entities.get('ball')); world.entities.delete('ball'); delete world.bags.ball;
  check('right-clicking a 3D remote person opens the person menu, while a closer usable prop still wins',
    openedSolo && propWon, JSON.stringify({ openedSolo, propWon, opened, menus: panels.menus.length }));
}

S.done();
